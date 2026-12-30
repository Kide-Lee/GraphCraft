/**
 * loom E2E 共享 harness。
 *
 * - 每套件一个显式 `ctx`：独立 temp / userData / assets / seed 副本 / 截图与结果。
 * - `ctx.app` / `ctx.page` 是可替换属性；所有 helper 每次通过 `ctx.page.locator` 取用，
 *   绝不缓存 page 或 locator，因而同一套件内可以关闭、重启用不同 page。
 * - RendererErrors 在同一套件内跨 relaunch 累计；每套末尾都跑共享守卫（canonical 只计一次）。
 * - 只有 docs-css（且未传 --no-docs）把终稿写到 docs/screenshots；其余截图都进套件 temp。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { _electron as electron } from 'playwright-core';
import {
  ROOT, FIXTURES_DIR, DOCS_SCREENSHOTS_DIR, SUITE_BY_ID, SECTION_BY_ID,
  GUARD_SECTION_ID, GUARD_TITLE, GUARD_CHECK_NAME, GUARD_CANONICAL_ID, FIXTURE_META_FILE,
} from './manifest.mjs';

export const BUILTIN_TYPE_NAMES = ['物品', '配方', '建筑'];
const GUARD_SECTION = { id: GUARD_SECTION_ID, title: GUARD_TITLE, checks: [GUARD_CHECK_NAME], requires: [] };
const ROOT_FOR_PLACEHOLDER = '__LOOM_REPO_ROOT__';
const TEMP_FOR_PLACEHOLDER = '__LOOM_SUITE_TEMP__';
const ASSETS_FOR_PLACEHOLDER = '__LOOM_ASSETS_DIR__';

/** LOOM_PROFILE=1|true 时记录逐 check 墙钟耗时并打印（只在 result.json 的 results 条目里新增 ms 字段）。 */
function parseProfile(raw = process.env.LOOM_PROFILE) {
  return raw === '1' || raw === 'true';
}

/**
 * 窗口策略（自动化 e2e）：
 * - show：`--show` / `LOOM_SHOW=1`，沿用原逻辑：窗口可见且聚焦（GRAPHCRAFT_HEADLESS=0）。
 * - hidden：`LOOM_HIDDEN=1`，旧行为：渲染器加载但窗口完全不显示。
 * - inactive：默认。headless 启动（GRAPHCRAFT_HEADLESS=1）后再由 harness 调
 *   `BrowserWindow.showInactive()` 把窗口映射到显示上但不抢焦点：Chromium 合成器持续出帧，
 *   真实 rAF 恢复（实测约 120fps，随显示器刷新率）；隐藏窗口的真实 rAF 会被节流到约 1fps，而 Playwright 的 click 可操作性
 *   稳定检查要等两个真实帧（每个 click 约 2s），映射后降到约 20ms。
 * 环境变量非法/空值一律按未设置处理（默认 inactive）。
 */
function parseWindowMode(show) {
  if (show) return 'show';
  const truthy = (value) => value === '1' || value === 'true';
  if (truthy(process.env.LOOM_HIDDEN)) return 'hidden';
  return 'inactive';
}

function parseSuiteOptions(meta) {
  const argValue = (flag) => {
    const index = process.argv.indexOf(flag);
    if (index < 0) return null;
    const values = [];
    for (let i = index + 1; i < process.argv.length && !process.argv[i].startsWith('--'); i += 1) values.push(process.argv[i]);
    return values;
  };
  const onlyFromArg = argValue('--only');
  const onlyRaw = process.env.LOOM_ONLY ?? (onlyFromArg ? onlyFromArg.join(',') : null);
  let enabledSections = null;
  if (onlyRaw) {
    const ids = [...new Set(String(onlyRaw).split(/[,\s]+/).filter(Boolean).map(Number))];
    const own = new Set(meta.sections.map((section) => section.id));
    const invalid = ids.filter((id) => !own.has(id));
    if (invalid.length) throw new Error(`段落 ${invalid.join(', ')} 不属于套件 ${meta.id}（--only 只能在本套内选择）`);
    enabledSections = new Set(ids);
  }
  return {
    show: process.argv.includes('--show') || process.env.LOOM_SHOW === '1',
    updateFixtures: process.argv.includes('--update-fixtures') || process.env.LOOM_UPDATE_FIXTURES === '1',
    noDocs: process.argv.includes('--no-docs') || process.env.LOOM_NO_DOCS === '1',
    json: process.argv.includes('--json'),
    profile: parseProfile(),
    windowMode: parseWindowMode(process.argv.includes('--show') || process.env.LOOM_SHOW === '1'),
    enabledSections,
  };
}

function pathVariants(p) {
  const value = String(p);
  return [...new Set([value, value.replaceAll('\\', '/'), value.replaceAll('/', '\\')])];
}

function encodePlaceholders(value, ctx) {
  if (typeof value === 'string') {
    let out = value;
    const pairs = [
      [ctx.assetsDir, ASSETS_FOR_PLACEHOLDER],
      [ctx.tempRoot, TEMP_FOR_PLACEHOLDER],
      [ROOT, ROOT_FOR_PLACEHOLDER],
    ];
    for (const [from, token] of pairs) {
      for (const variant of pathVariants(from)) out = out.replaceAll(variant, token);
    }
    return out;
  }
  if (Array.isArray(value)) return value.map((entry) => encodePlaceholders(entry, ctx));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, encodePlaceholders(entry, ctx)]));
  }
  return value;
}

function decodePlaceholders(value, ctx) {
  if (typeof value === 'string') {
    return value
      .replaceAll(ASSETS_FOR_PLACEHOLDER, ctx.assetsDir)
      .replaceAll(TEMP_FOR_PLACEHOLDER, ctx.tempRoot)
      .replaceAll(ROOT_FOR_PLACEHOLDER, ctx.root);
  }
  if (Array.isArray(value)) return value.map((entry) => decodePlaceholders(entry, ctx));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, decodePlaceholders(entry, ctx)]));
  }
  return value;
}

export function createContext(meta, rawOptions = null) {
  const options = rawOptions ?? parseSuiteOptions(meta);
  const tempRoot = path.join(ROOT, '.tmp', 'loom-smoke', meta.id);
  const shotsDir = path.join(tempRoot, 'shots');
  const docsWrites = Boolean(meta.docs) && !options.noDocs;
  const finalShotsDir = docsWrites ? DOCS_SCREENSHOTS_DIR : shotsDir;
  const ctx = {
    suiteId: meta.id,
    meta,
    root: ROOT,
    repoRoot: ROOT,
    fixturesDir: FIXTURES_DIR,
    docsRepoDir: DOCS_SCREENSHOTS_DIR,
    tempRoot,
    shotsDir,
    seedDir: path.join(tempRoot, 'seed'),
    userDataDir: path.join(tempRoot, 'user-data'),
    assetsDir: path.join(tempRoot, 'assets'),
    exportGraftPath: path.join(tempRoot, 'export-v2.graft'),
    exportJsonPath: path.join(tempRoot, 'export-v2.json'),
    exportPngPath: path.join(tempRoot, 'export-v2.png'),
    legacyFixture: path.join(ROOT, 'tests', 'fixtures', 'v1-legacy.json'),
    screenshotsDir: finalShotsDir,
    finalShotsDir,
    docsWrites,
    options,
    vars: {},
    app: null,
    page: null,
    appLogs: '',
    rendererErrors: [],
    results: [],
    failureSeq: 0,
    currentSection: null,
    currentCanonicalId: null,
    pendingFixtures: [],
    fatalError: null,
    elapsedMs: 0,
  };

  ctx.prepare = () => {
    fs.rmSync(tempRoot, { recursive: true, force: true });
    fs.mkdirSync(ctx.userDataDir, { recursive: true });
    fs.mkdirSync(path.join(ctx.assetsDir, 'art'), { recursive: true });
    fs.mkdirSync(ctx.shotsDir, { recursive: true });
    fs.mkdirSync(ctx.seedDir, { recursive: true });
    fs.writeFileSync(path.join(ctx.assetsDir, 'art', 'icon.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
    fs.writeFileSync(path.join(ctx.assetsDir, 'chosen.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
    if (docsWrites) fs.mkdirSync(DOCS_SCREENSHOTS_DIR, { recursive: true });
  };

  ctx.record = (name, ok, detail, profile) => {
    const entry = {
      suiteId: meta.id,
      sectionId: ctx.currentSection?.id ?? null,
      canonicalId: ctx.currentCanonicalId,
      name,
      ok: Boolean(ok),
    };
    if (detail !== undefined) entry.detail = detail;
    if (options.profile && profile && typeof profile.wallMs === 'number') entry.ms = profile.wallMs;
    ctx.results.push(entry);
    if (ok) {
      console.log(`  ✓ ${name}`);
    } else {
      ctx.failureSeq += 1;
      console.error(`  ✗ ${name}${detail ? `\n      ${String(detail).replace(/\n/g, '\n      ')}` : ''}`);
    }
  };

  ctx.check = async (name, fn) => {
    const section = ctx.currentSection;
    if (!section) {
      ctx.currentCanonicalId = `${meta.id}/unregistered`;
      ctx.record(`[无当前段落] ${name}`, false, 'check() 必须在 runSection() 内调用');
      return false;
    }
    const index = section.checks.indexOf(name);
    const canonicalId = section.id === GUARD_SECTION_ID
      ? GUARD_CANONICAL_ID
      : (index >= 0 ? `${meta.id}/s${section.id}/c${index + 1}` : `${meta.id}/unregistered`);
    const previousCanonical = ctx.currentCanonicalId;
    ctx.currentCanonicalId = canonicalId;
    const startedAtCheck = Date.now();
    try {
      if (index < 0) throw new Error(`manifest 中段落 ${section.id} 缺少此 check 名称，请同步 manifest 与套件源码`);
      const detail = await fn();
      ctx.record(name, true, typeof detail === 'string' ? detail : undefined, { wallMs: Date.now() - startedAtCheck });
      return true;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      ctx.record(name, false, detail, { wallMs: Date.now() - startedAtCheck });
      if (ctx.page) {
        const slug = name
          .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 48) || 'check';
        await ctx.page
          .screenshot({ path: path.join(tempRoot, `fail-${String(ctx.failureSeq).padStart(2, '0')}-${slug}.png`), timeout: 15000 })
          .catch(() => undefined);
      }
      return false;
    } finally {
      ctx.currentCanonicalId = previousCanonical;
    }
  };

  /** 按 manifest 的 section id 运行一段；未启用（--only）时直接跳过，不打印不计数。 */
  ctx.runSection = async (id, title, fn) => {
    if (options.enabledSections && !options.enabledSections.has(id)) return false;
    const section = SECTION_BY_ID.get(id);
    if (!section) throw new Error(`manifest 中没有段落 ${id}`);
    if (section.title !== title) throw new Error(`段落 ${id} 标题与 manifest 不一致：源码「${title}」 manifest「${section.title}」`);
    if (!meta.sections.some((candidate) => candidate.id === id)) throw new Error(`段落 ${id} 不属于套件 ${meta.id}`);
    if (ctx.currentSection) throw new Error('不支持嵌套 runSection');
    ctx.currentSection = section;
    console.log(`\n▶ ${title}`);
    let ok = true;
    try {
      await fn();
    } catch (error) {
      ok = false;
      const detail = error instanceof Error ? error.stack || error.message : String(error);
      ctx.record(`[段落中断] ${title}`, false, detail);
      if (ctx.page) {
        ctx.failureSeq += 1;
        await ctx.page
          .screenshot({ path: path.join(tempRoot, `fail-section-${ctx.failureSeq}.png`), timeout: 15000 })
          .catch(() => undefined);
      }
    } finally {
      ctx.currentSection = null;
      ctx.currentCanonicalId = null;
    }
    return ok;
  };

  ctx.runGuard = async () => {
    // 段落 23 是共享守卫，不属于 manifest 的显式 SECTIONS（也不属于任何套件）；
    // 它始终在每个套件末尾执行一次，canonical 统计只计一份。
    const section = GUARD_SECTION;
    if (ctx.currentSection) throw new Error('runGuard 必须在非 section 上下文调用');
    ctx.currentSection = section;
    console.log(`\n▶ ${section.title}`);
    try {
      await ctx.check(GUARD_CHECK_NAME, async () => {
        assert.deepEqual(ctx.rendererErrors, [], `渲染层出现错误：\n${ctx.rendererErrors.join('\n')}`);
      });
    } finally {
      ctx.currentSection = null;
      ctx.currentCanonicalId = null;
    }
  };

  ctx.failedResults = () => ctx.results.filter((result) => !result.ok);
  ctx.allOk = () => ctx.results.length > 0 && ctx.failedResults().length === 0;

  /** 从仓库模板复制并替换占位符/路径到套件 temp；返回副本路径，绝不返回仓库模板。 */
  ctx.materializeFixture = (fileName) => {
    const template = path.join(FIXTURES_DIR, fileName);
    if (!fs.existsSync(template)) {
      throw new Error(`缺少种子模板 tests/fixtures/loom/${fileName}。请先运行生产链：npm run test:e2e -- --update-fixtures`);
    }
    const parsed = JSON.parse(fs.readFileSync(template, 'utf8'));
    const materialized = decodePlaceholders(parsed, ctx);
    const target = path.join(ctx.seedDir, fileName);
    fs.mkdirSync(ctx.seedDir, { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(materialized, null, 2)}\n`);
    const metaSource = path.join(FIXTURES_DIR, FIXTURE_META_FILE);
    if (fs.existsSync(metaSource)) fs.copyFileSync(metaSource, path.join(ctx.seedDir, FIXTURE_META_FILE));
    console.log(`  · 种子副本 ${path.relative(ROOT, target)}（写到套件 temp，经真实打开工程 UI 打开）`);
    return target;
  };

  ctx.readFixtureMeta = () => {
    const metaPath = path.join(FIXTURES_DIR, FIXTURE_META_FILE);
    if (!fs.existsSync(metaPath)) return {};
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  };

  /**
   * 在真实流程到达某个状态时抓取 storedRecord().file 到内存；只有整套（含 guard）全部通过、
   * 且显式 --update-fixtures 时，runSuiteModule 才把它写到仓库 tests/fixtures/loom。
   */
  ctx.captureFixture = async (fileName, extra = {}) => {
    if (!options.updateFixtures) {
      console.log(`  · [fixture] 未启用 --update-fixtures：不写 after-* 模板（${fileName}）`);
      return;
    }
    if (options.enabledSections) throw new Error('--update-fixtures 必须整套运行，不能与 --only 同用');
    const record = await ctx.storedRecord();
    if (!record?.file) throw new Error(`抓取 ${fileName} 失败：storedRecord().file 不存在`);
    ctx.pendingFixtures.push({ fileName, file: encodePlaceholders(record.file, ctx), metaPatch: extra.metaPatch ?? null });
    console.log(`  · [fixture] 已从真实 storedRecord().file 暂存 ${fileName}，待 guard 通过后落盘`);
  };

  ctx.commitFixtures = () => {
    if (!options.updateFixtures || ctx.pendingFixtures.length === 0) return;
    if (!ctx.allOk()) {
      console.error('  · [fixture] 存在失败检查，不写入仓库种子（保持旧模板）');
      return;
    }
    fs.mkdirSync(FIXTURES_DIR, { recursive: true });
    let meta = {};
    const metaPath = path.join(FIXTURES_DIR, FIXTURE_META_FILE);
    if (fs.existsSync(metaPath)) meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    for (const pending of ctx.pendingFixtures) {
      const target = path.join(FIXTURES_DIR, pending.fileName);
      fs.writeFileSync(target, `${JSON.stringify(pending.file, null, 2)}\n`);
      console.log(`  · [fixture] 已写仓库种子 tests/fixtures/loom/${pending.fileName}`);
      if (pending.metaPatch) Object.assign(meta, pending.metaPatch);
    }
    if (Object.keys(meta).length > 0) fs.writeFileSync(metaPath, `${JSON.stringify(meta, null, 2)}\n`);
    ctx.pendingFixtures = [];
  };

  const RESOURCE_BIG_TYPES = BUILTIN_TYPE_NAMES;
  ctx.BUILTIN_TYPE_NAMES = [...BUILTIN_TYPE_NAMES];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, description, timeoutMs = 15000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${description}${lastError ? `（最后错误：${lastError.message}）` : ''}`);
}

async function storedRecord() {
  return ctx.page.evaluate(() => {
    const raw = window.localStorage.getItem('recipe-loom:project:v3');
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  });
}

async function storedFile() {
  const record = await storedRecord();
  return record?.file ?? null;
}

/** 等待自动保存（420ms 防抖）后的文件快照满足条件，并返回快照。 */
async function waitForFile(predicate, description, timeoutMs = 8000) {
  return waitFor(
    async () => {
      const file = await storedFile();
      if (!file) return null;
      return (await predicate(file)) ? file : null;
    },
    `本地自动保存：${description}`,
    timeoutMs,
  );
}

/**
 * 等两帧真实渲染落定（默认 inactive 映射窗口后约 2 帧≈16ms）。
 * 隐藏窗口（LOOM_HIDDEN=1）的 rAF 被节流到 ~1fps，此时最多回退到旧固定等待时长，
 * 保证旧模式下不会比原来更慢。调用方必须给出旧固定等待时长作为有界上限。
 */
async function waitForNextPaint(legacyFallbackMs = 100) {
  if (!ctx.page) {
    await sleep(legacyFallbackMs);
    return;
  }
  const frames = ctx.page
    .evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
        }),
    )
    .catch(() => undefined);
  let timer = null;
  const fallback = new Promise((resolve) => {
    timer = setTimeout(resolve, legacyFallbackMs);
  });
  try {
    await Promise.race([frames, fallback]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/** 画布卡片/表格位置签名；拖拽/连线进行中返回 null（视为尚未落定）。 */
async function canvasLayoutSignature() {
  return ctx.page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="canvas"]');
    if (!canvas) return null;
    if (canvas.classList.contains('is-card-dragging') || canvas.classList.contains('is-connecting')) return null;
    if (canvas.querySelector('[data-testid="element-card"].is-dragging')) return null;
    const boxes = Array.from(canvas.querySelectorAll('[data-testid="element-card"], [data-testid="loom-table"]')).map(
      (element) => {
        const rect = element.getBoundingClientRect();
        return `${element.getAttribute('data-testid')}:${Math.round(rect.x * 10)},${Math.round(rect.y * 10)},${Math.round(rect.width * 10)},${Math.round(rect.height * 10)}`;
      },
    );
    return boxes.join('|');
  });
}

/** 等画布布局连续两次采样一致（且没有进行中的卡片拖拽/连线），再等两帧渲染。 */
async function waitForCanvasLayoutStable(description, timeoutMs = 5000, legacyFallbackMs = 100) {
  let previous = null;
  await waitFor(
    async () => {
      const signature = await canvasLayoutSignature();
      if (signature === null) {
        previous = null;
        return false;
      }
      if (previous !== null && signature === previous) return true;
      previous = signature;
      return false;
    },
    description,
    timeoutMs,
    20,
  );
  await waitForNextPaint(legacyFallbackMs);
}

/** 等某个元素 boundingBox 连续两次采样一致（布局提交完成），再等两帧渲染。 */
async function waitForStableLocatorBox(locator, description, timeoutMs = 5000, legacyFallbackMs = 100) {
  let previous = null;
  await waitFor(
    async () => {
      const box = await locator.boundingBox();
      if (!box) return false;
      if (
        previous &&
        Math.abs(box.x - previous.x) < 0.01 &&
        Math.abs(box.y - previous.y) < 0.01 &&
        Math.abs(box.width - previous.width) < 0.01 &&
        Math.abs(box.height - previous.height) < 0.01
      ) {
        return true;
      }
      previous = box;
      return false;
    },
    description,
    timeoutMs,
    20,
  );
  await waitForNextPaint(legacyFallbackMs);
}

/** 等目标子树内所有有限 CSS 动画/过渡跑完（无限循环动画忽略）。 */
async function waitForFiniteAnimationsFinished(locator, description, timeoutMs = 5000) {
  // 先过两帧，确保刚挂载元素触发的动画/过渡已经开始，避免在旧渲染上提前通过（隐藏窗口回退到旧 80ms）。
  await waitForNextPaint(80);
  await waitFor(
    () =>
      locator.evaluate((element) =>
        element.getAnimations({ subtree: true }).every((animation) => {
          const timing = animation.effect?.getTiming?.();
          if (timing?.iterations === Infinity) return true;
          return animation.playState === 'finished' || animation.playState === 'idle';
        }),
      ),
    description,
    timeoutMs,
    25,
  );
}

/** 元素字段值；不存在时抛错，方便断言。 */
function fieldValue(file, typeName, elementName, fieldName) {
  const element = file?.types?.[typeName]?.[elementName];
  if (!element) throw new Error(`导出数据中没有 ${typeName}「${elementName}」`);
  return element[fieldName];
}

/* ── Electron 启动 / 原生对话框 stub ───────────────────────── */

function launchEnv() {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  env.GRAPHCRAFT_USER_DATA_DIR = ctx.userDataDir;
  // 默认（windowMode=inactive）用 GRAPHCRAFT_HEADLESS=1 启动（主进程跳过 win.show()），再由 launchApp
  // 在窗口渲染后调用 showInactive() 映射窗口、不抢焦点，让渲染器持续出帧；LOOM_HIDDEN=1 才是窗口完全
  // 不显示的旧隐藏路径；加 --show（GRAPHCRAFT_HEADLESS=0）恢复可见且聚焦的窗口。
  env.GRAPHCRAFT_HEADLESS = ctx.options.windowMode === 'show' ? '0' : '1';
  return env;
}

/**
 * 在主进程里替换原生对话框：
 * - showSaveDialog 使用 __qa.savePath；
 * - showOpenDialog 按 openDirectory / 打开工程 / 选择文件 分别返回 __qa 里的路径。
 * 只是测试替身，不改变应用正常运行时行为。
 */
async function installDialogStub() {
  await ctx.app.evaluate(
    ({ dialog }, paths) => {
      globalThis.__qaDialog = {
        savePath: paths.exportJson,
        openProjectPath: paths.exportJson,
        pickFilePath: paths.pickedFile,
        pickDirPath: paths.assetsDir,
        calls: [],
      };
      const lastOptions = (args) => args[args.length - 1] ?? {};
      dialog.showSaveDialog = async (...args) => {
        const options = lastOptions(args);
        globalThis.__qaDialog.calls.push({
          kind: 'save',
          title: options.title,
          defaultPath: options.defaultPath,
          filters: options.filters,
        });
        const target = globalThis.__qaDialog.savePath;
        if (!target) return { canceled: true };
        return { canceled: false, filePath: target };
      };
      dialog.showOpenDialog = async (...args) => {
        const options = lastOptions(args);
        const properties = Array.isArray(options.properties) ? options.properties : [];
        globalThis.__qaDialog.calls.push({
          kind: 'open',
          title: options.title,
          properties,
          defaultPath: options.defaultPath,
          filters: options.filters,
        });
        if (properties.includes('openDirectory')) {
          const target = globalThis.__qaDialog.pickDirPath;
          return target ? { canceled: false, filePaths: [target] } : { canceled: true };
        }
        const title = String(options.title ?? '');
        const target = title.includes('打开 GraphCraft 工程')
          ? globalThis.__qaDialog.openProjectPath
          : globalThis.__qaDialog.pickFilePath;
        return target ? { canceled: false, filePaths: [target] } : { canceled: true };
      };
    },
    {
      exportJson: ctx.exportJsonPath,
      pickedFile: path.join(ctx.assetsDir, 'chosen.png'),
      assetsDir: ctx.assetsDir,
    },
  );
}

async function setDialogPaths(patch) {
  await ctx.app.evaluate((_electron, next) => {
    Object.assign(globalThis.__qaDialog, next);
  }, patch);
}

async function getDialogCalls() {
  return ctx.app.evaluate(() => globalThis.__qaDialog?.calls ?? []);
}

function logProcess(child, label) {
  child.stdout?.on('data', (chunk) => {
    ctx.appLogs += `[${label} stdout] ${chunk}`;
  });
  child.stderr?.on('data', (chunk) => {
    ctx.appLogs += `[${label} stderr] ${chunk}`;
  });
}

async function launchApp(label) {
  ctx.app = await electron.launch({
    args: [ctx.root, '--no-sandbox'],
    cwd: ctx.root,
    env: launchEnv(),
    timeout: 40000,
  });
  logProcess(ctx.app.process(), label);
  ctx.page = await ctx.app.firstWindow({ timeout: 30000 });
  ctx.page.setDefaultTimeout(8000);
  ctx.page.on('pageerror', (error) => {
    ctx.rendererErrors.push(`[${label} pageerror] ${error.message}`);
    console.error(`[${label} pageerror] ${error.message}`);
  });
  ctx.page.on('console', (message) => {
    if (message.type() === 'error') {
      ctx.rendererErrors.push(`[${label} console] ${message.text()}`);
      console.error(`[${label} console] ${message.text()}`);
    }
  });
  await ctx.page.waitForSelector('.topbar', { timeout: 30000 });
  if (ctx.options.windowMode === 'inactive') {
    // 窗口已渲染出首帧（.topbar）后映射到显示上但不抢焦点：隐藏窗口的真实 rAF 被节流到 ~1fps，
    // Playwright 的可操作性稳定检查要等两个真实帧（每个 click ~2s）；映射后实测约 120fps（随刷新率）。不改主进程代码。
    const mapped = await ctx.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (!win || win.isDestroyed()) return false;
      if (win.isVisible()) return true;
      win.showInactive();
      return true;
    });
    if (mapped) console.log(`  · [window] 已映射窗口（showInactive，不抢焦点）以便渲染器持续出帧`);
    await waitFor(
      () =>
        ctx.app.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0];
          return Boolean(win && !win.isDestroyed() && win.isVisible());
        }),
      '窗口映射完成（isVisible 且未销毁）',
      4000,
      20,
    );
    // 等映射后的真实渲染帧（隐藏窗口的 rAF 只有在映射生效后才会恢复高帧率；最多回退 400ms）。
    await waitForNextPaint(400);
  } else {
    // 隐藏窗口 rAF 被节流、--show 由主进程显示；非默认窗口模式保留原启动缓冲（等第一帧就绪）。
    await ctx.page.waitForTimeout(400);
  }
  // 映射/首帧就绪后再改窗口尺寸；过早 setContentSize 会被首次 show 的窗口管理覆盖。
  await ctx.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(1440, 900);
  });
  await waitFor(
    async () => {
      const size = await ctx.page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
      return size.width === 1440 && size.height === 900;
    },
    '窗口内容视口稳定为 1440×900',
    5000,
    20,
  );
  await waitForNextPaint(500);
  await installDialogStub();
}

async function closeApp() {
  if (!ctx.app) return;
  await ctx.app.close().catch(() => undefined);
  ctx.app = null;
  ctx.page = null;
}

/* ── DOM 操作小工具 ───────────────────────────────────────── */

const sel = (value) => value;

function card(type, name) {
  return ctx.page.locator(
    `[data-testid="element-card"][data-element-type="${type}"][data-element-name="${name}"]`,
  );
}

function sidebarItem(type, name) {
  return ctx.page.locator(
    `[data-testid="sidebar-item"][data-element-type="${type}"][data-element-name="${name}"]`,
  );
}

function inspectorField(name) {
  return ctx.page.locator(`[data-testid="inspector-field"][data-field-name="${name}"]`);
}

function settingsFieldRow(name) {
  return ctx.page.locator(`[data-testid="settings-field-row"][data-field-name="${name}"]`);
}

function sheetTab(name) {
  return ctx.page.locator('.sheet-tab').filter({ has: ctx.page.locator('.sheet-tab-main', { hasText: new RegExp(`^${name}$`) }) });
}

async function currentSheetName() {
  return (await ctx.page.locator('.sheet-tab.is-active .sheet-tab-main').innerText()).trim();
}

async function sheetTabLocator(name) {
  const tabs = ctx.page.locator('.sheet-tab');
  const count = await tabs.count();
  for (let index = 0; index < count; index += 1) {
    const text = (await tabs.nth(index).locator('.sheet-tab-main').innerText()).trim();
    if (text === name) return tabs.nth(index);
  }
  throw new Error(`找不到标签页「${name}」，当前标签：${
    (await tabs.allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim()).join(' / ')
  }`);
}

async function switchSheet(name) {
  const tab = await sheetTabLocator(name);
  await tab.locator('.sheet-tab-main').click();
  await waitFor(async () => (await currentSheetName()) === name, `切换到标签页「${name}」`, 4000);
  await ctx.page.waitForTimeout(180);
}

function sheetFromFile(file, name) {
  return file?.editor?.sheets?.find((sheet) => sheet.name === name) ?? null;
}

function tableFromFile(file, sheetName, enumType) {
  const sheet = sheetFromFile(file, sheetName);
  return sheet?.tables?.find((table) => table.enumType === enumType) ?? null;
}

async function waitToast(contains, description, timeoutMs = 15000) {
  return waitFor(
    async () => {
      const locator = ctx.page.locator('.toast-message');
      if ((await locator.count()) === 0) return false;
      const text = await locator.last().innerText().catch(() => '');
      return text.includes(contains) ? text : false;
    },
    description ?? `出现提示「${contains}」`,
    timeoutMs,
  );
}

async function loadExampleProject() {
  await ctx.page.locator('[aria-label="更多操作"]').click();
  await ctx.page.getByRole('menuitem', { name: /打开示例文件/ }).click();
  await waitToast('已载入示例工程', '载入示例工程提示');
  await waitFor(async () => (await ctx.page.locator('.project-name-text').innerText()).trim() === '精密装配 · 示例', '示例工程标题');
  await waitFor(
    async () => {
      const state = await ctx.page.evaluate(() => ({
        sidebarOpen: Boolean(document.querySelector('.app')?.classList.contains('sidebar-open')),
        cards: document.querySelectorAll('[data-testid="element-card"]').length,
        arrows: document.querySelectorAll('[data-testid="reference-arrow"]').length,
        empty: document.querySelectorAll('.empty-state').length,
      }));
      return !state.sidebarOpen && state.cards === 27 && state.arrows > 0 && state.empty === 0;
    },
    '示例工程画布落定（27 张卡片 / 引用箭头 / 左栏默认收起）',
    8000,
    20,
  );
  await waitForNextPaint(450);
}

async function waitForAppReady() {
  await ctx.page.waitForSelector('.topbar', { timeout: 30000 });
  await ctx.page.waitForSelector('.app', { timeout: 30000 });
  await waitFor(
    async () =>
      ctx.page.evaluate(() => {
        const name = document.querySelector('.project-name-text')?.textContent?.trim() ?? '';
        const fontsReady = !document.fonts || document.fonts.status === 'loaded';
        return Boolean(name) &&
          document.title === `${name} · GraphCraft` &&
          Boolean(document.querySelector('[data-testid="canvas"]')) &&
          fontsReady;
      }),
    '应用首屏就绪（项目名 / 文档标题 / 画布已挂载）',
    8000,
    20,
  );
  await waitForNextPaint(250);
}

const RESOURCE_BIG_SET = new Set(RESOURCE_BIG_TYPES);

async function railIsExpanded() {
  return (await ctx.page.locator('[data-testid="rail-back"]').count()) > 0;
}

async function currentRailMode() {
  const nav = ctx.page.locator('.library-rail-categories[data-rail-mode]');
  if ((await nav.count()) === 0) return null;
  return nav.first().getAttribute('data-rail-mode');
}

async function waitForRailCollapsed(description = '收起 Rail') {
  await waitFor(async () => !(await railIsExpanded()), description, 4000);
  await waitForNextPaint(120);
}

async function waitForSidebarType(typeName) {
  await ctx.page.locator('[data-testid="sidebar"]').waitFor({ timeout: 5000 });
  await waitFor(
    async () => (await ctx.page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === typeName,
    `左栏切换到「${typeName}」`,
    5000,
  );
  await waitForNextPaint(120);
}

/** 展开枚举 Rail：收起/切回后点「枚举」，等新建类型按钮出现。 */
async function openEnumRail() {
  if (await railIsExpanded()) {
    if ((await currentRailMode()) === 'enum') {
      await ctx.page.locator('[data-testid="rail-new-type"]').waitFor({ timeout: 5000 });
      await waitForNextPaint(100);
      return;
    }
    // 资源库大类展开 → 先返回四个常驻按钮，再进入枚举列表。
    await ctx.page.locator('[data-testid="rail-back"]').click();
    await waitForRailCollapsed('从资源库大类返回常驻按钮');
  }
  await ctx.page.locator('[data-testid="rail-kind"][data-rail-kind="枚举"]').click();
  await ctx.page.locator('[data-testid="rail-new-type"]').waitFor({ timeout: 5000 });
  await waitForNextPaint(100);
}

/**
 * 打开左栏类型：物品/配方/建筑走资源库大类；自定义类型走枚举列表。
 * 资源大类打开后不再自动打开设置：点击即展开 Sidebar（没有未分类元素时不渲染未分类条目）。
 */
async function openTypeFromRail(typeName) {
  if (RESOURCE_BIG_SET.has(typeName)) {
    if (await railIsExpanded()) {
      await ctx.page.locator('[data-testid="rail-back"]').click();
      await waitForRailCollapsed();
    }
    await ctx.page.locator(`[data-testid="rail-kind"][data-rail-kind="${typeName}"]`).click();
    await waitFor(
      async () => (await ctx.page.locator('[data-testid="sidebar"]').count()) > 0,
      `打开「${typeName}」后出现侧栏`,
      8000,
    );
    await waitForSidebarType(typeName);
    await ctx.page.locator('.library-rail-categories[data-rail-mode="resource"]').waitFor({ timeout: 5000 });
    return;
  }
  await openEnumRail();
  const option = ctx.page.locator(`[data-testid="rail-type"][data-enum-type="${typeName}"]`);
  if ((await option.count()) === 0) {
    const available = await railTypeNames();
    throw new Error(`枚举 Rail 中没有自定义类型「${typeName}」，可用：${available.join(' / ')}`);
  }
  await option.click();
  await waitForSidebarType(typeName);
}

async function collapseSidebar() {
  if (!(await railIsExpanded())) return;
  await ctx.page.locator('[data-testid="rail-back"]').click();
  await waitForRailCollapsed();
}

/** 当前检查器标题（h2）的文字；没有标题时抛出可读错误。 */
async function selectedElementName() {
  const title = ctx.page.locator('[data-testid="element-name"]');
  await title.waitFor({ timeout: 5000 });
  return (await title.innerText()).trim();
}

async function addElementFromSidebar() {
  const before = await ctx.page.locator('[data-testid="sidebar-item"]').count();
  await ctx.page.locator('[data-testid="sidebar-add"]').click();
  await ctx.page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
  await waitFor(async () => (await ctx.page.locator('[data-testid="sidebar-item"]').count()) === before + 1, '侧栏新增一个元素');
  await ctx.page.locator('[data-testid="element-name"]').waitFor({ timeout: 5000 });
  return (await ctx.page.locator('[data-testid="element-name"]').innerText()).trim();
}

async function createNamedElement(typeName, elementName, { visible = true } = {}) {
  await openTypeFromRail(typeName);
  let name = await addElementFromSidebar();
  await renameSelectedElement(elementName);
  if (visible) await toggleSidebarVisibility(typeName, elementName);
  await waitForFile((file) => Boolean(file.types[typeName]?.[elementName]), `元素 ${typeName}/${elementName} 自动保存`);
  return name;
}

/** 点标题旁的笔按钮进入编辑，输入新名后 Enter 提交，并等标题更新。 */
async function renameSelectedElement(nextName) {
  const title = ctx.page.locator('[data-testid="element-name"]');
  await title.waitFor({ timeout: 5000 });
  if ((await ctx.page.locator('[data-testid="element-name-input"]').count()) === 0) {
    await ctx.page.locator('[data-testid="element-name-edit"]').click();
  }
  const input = ctx.page.locator('[data-testid="element-name-input"]');
  await input.waitFor({ timeout: 5000 });
  await input.fill(nextName);
  await input.press('Enter');
  await waitFor(
    async () =>
      (await ctx.page.locator('[data-testid="element-name-input"]').count()) === 0 &&
      (await title.count()) === 1 &&
      (await title.innerText()).trim() === nextName,
    `检查器标题重命名为「${nextName}」`,
    5000,
  );
  await waitForNextPaint(120);
}

async function selectSidebarElement(type, name) {
  const item = sidebarItem(type, name);
  await item.locator('.sidebar-item-main').click();
  await waitFor(
    async () => {
      const className = await item.getAttribute('class');
      if (!className || !className.split(/\s+/).includes('is-selected')) return false;
      const title = ctx.page.locator('[data-testid="element-name"]');
      if ((await title.count()) !== 1) return false;
      return (await title.innerText()).trim() === name;
    },
    `侧栏选择 ${type}/${name} 后检查器同步显示`,
    5000,
    15,
  );
  await waitForNextPaint(150);
}

async function toggleSidebarVisibility(type, name) {
  const item = sidebarItem(type, name);
  const toggle = item.locator('[data-testid="sidebar-toggle-visible"]');
  const before = await toggle.getAttribute('aria-pressed');
  await toggle.click();
  await waitFor(
    async () => {
      const after = await toggle.getAttribute('aria-pressed');
      if (after === null) return false;
      return before === 'true' ? after === 'false' : after === 'true';
    },
    `切换 ${type}/${name} 的可见性（aria-pressed 翻转）`,
    5000,
    15,
  );
  await waitForNextPaint(200);
}

/** 点击画布空白处（页面 1 底部偏中间，卡片 / 底栏之外）。 */
async function clickCanvasBlank(x = 720, y = 780) {
  await ctx.page.mouse.click(x, y);
  // 空白点击不保证落在空白（缩放/视图变化后该点可能压到卡片、toast 或箭头），应用也不保证它一定清空全部选中；
  // 这里只等点击后的两帧渲染落定（隐藏窗口回退旧 120ms），不新增“选中已清空”的更强语义断言。
  await waitForNextPaint(120);
}

async function dragBox(from, dx, dy) {
  await ctx.page.mouse.move(from.x + from.width / 2, from.y + 12);
  await ctx.page.mouse.down();
  await ctx.page.mouse.move(from.x + from.width / 2 + dx / 2, from.y + 12 + dy / 2, { steps: 5 });
  await ctx.page.mouse.move(from.x + from.width / 2 + dx, from.y + 12 + dy, { steps: 8 });
  await ctx.page.mouse.up();
  await waitForCanvasLayoutStable('卡片拖拽释放后拖拽状态清除且布局落定', 5000, 250);
}

/** 模拟真实拖动滑动条到某个值（React 的 value tracker 会忽略直接赋值，需要原生 setter + input 事件）。 */
async function moveDecimalSlider(slider, value) {
  await slider.evaluate((element, next) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(element, String(next));
    element.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  // 调用方随后都用 waitForFile 等真实落盘（420ms 防抖）；这里只保证本次 input 事件已提交并渲染一帧。
  await waitForNextPaint(90);
}

async function rightDrag(fromLocator, toLocator) {
  const from = await fromLocator.boundingBox();
  const to = await toLocator.boundingBox();
  if (!from || !to) throw new Error('右键拖拽的起点或终点不可见');
  const sx = from.x + from.width / 2;
  const sy = from.y + from.height / 2;
  const tx = to.x + to.width / 2;
  const ty = to.y + to.height / 2;
  await ctx.page.mouse.move(sx, sy);
  await ctx.page.mouse.down({ button: 'right' });
  await ctx.page.mouse.move(sx + 8, sy + 8, { steps: 4 });
  await ctx.page.mouse.move(tx, ty, { steps: 12 });
  await ctx.page.mouse.up({ button: 'right' });
  await waitFor(
    () =>
      ctx.page.evaluate(() => {
        const canvas = document.querySelector('[data-testid="canvas"]');
        if (!canvas) return false;
        return !canvas.classList.contains('is-connecting') && !document.querySelector('.loom-connect-svg');
      }),
    '右键拖拽释放后连线预览状态清除',
    4000,
    15,
  );
  await waitForNextPaint(250);
  // 有多个候选时会弹出 reference-chooser；选择第一个候选，让拖拽语义生效。
  if ((await ctx.page.locator('[data-testid="reference-chooser"]').count()) > 0) {
    await ctx.page.locator('[data-testid="reference-option"]').first().click();
    await waitFor(
      async () => (await ctx.page.locator('[data-testid="reference-chooser"]').count()) === 0,
      '选择引用写入候选后选择器关闭',
      4000,
      15,
    );
    await waitForNextPaint(200);
  }
}

async function takeScreenshot(name, dir = ctx.screenshotsDir) {
  const target = path.join(dir, name);
  // 并发 / GPU 合成繁忙时 Chromium 截图偶发超过 Playwright 默认 8s；这是截图调用抖动，不是断言失败。
  // 给足 30s 超时，并对超时错误重试一次；随后仍执行与原来完全相同的文件大小 / PNG 签名 / 1440×900 断言。
  try {
    await ctx.page.screenshot({ path: target, timeout: 30000 });
  } catch (error) {
    if (error?.name !== 'TimeoutError' && !/timeout/i.test(String(error?.message ?? ''))) throw error;
    console.warn(`  [screenshot] ${name} 截图超时，重试一次（不改断言；原错误：${error.message}）`);
    await ctx.page.screenshot({ path: target, timeout: 30000 });
  }
  const bytes = fs.readFileSync(target);
  assert.ok(bytes.length > 10000, `截图 ${name} 太小`);
  assert.equal(bytes.toString('ascii', 1, 4), 'PNG', `截图 ${name} 不是 PNG`);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  assert.deepEqual([width, height], [1440, 900], `截图 ${name} 尺寸应为 1440×900`);
  return target;
}

/* ── 枚举顺序 / 自适应表格列宽的测量工具 ───────────────────── */

async function openEnumTypeFromRail(typeName) {
  await openEnumRail();
  const option = ctx.page.locator(`[data-testid="rail-type"][data-enum-type="${typeName}"]`);
  if ((await option.count()) === 0) {
    const available = await railTypeNames();
    throw new Error(`枚举 Rail 中没有自定义类型「${typeName}」，可用：${available.join(' / ')}`);
  }
  await option.click();
  await waitForSidebarType(typeName);
}

async function railTypeNames() {
  return ctx.page
    .locator('[data-testid="rail-type"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-enum-type')));
}

/** 当前资源库大类下的小类列表（key / label / count / kind）。 */
async function railSubcategories() {
  return ctx.page.locator('[data-testid="rail-subcategory"]').evaluateAll((elements) =>
    elements.map((element) => ({
      key: element.getAttribute('data-subcategory-key'),
      kind: element.getAttribute('data-subcategory-kind'),
      label: (element.querySelector('.library-rail-category-name')?.textContent ?? '').trim(),
      count: Number((element.querySelector('.library-rail-count')?.textContent ?? '').trim()),
    })),
  );
}

async function selectSubcategory(key) {
  const button = ctx.page.locator(`[data-testid="rail-subcategory"][data-subcategory-key="${key}"]`);
  const before = await button.getAttribute('aria-pressed');
  await button.click();
  await waitFor(
    async () => {
      const after = await button.getAttribute('aria-pressed');
      if (after === null) return false;
      // 所有小类（真实小类与未分类）统一切换语义：未选中→选中（展开列表），已选中→取消选中（收起列表）。
      return before === 'true' ? after === 'false' : after === 'true';
    },
    `小类「${key}」选中态切换`,
    5000,
    15,
  );
  await waitForNextPaint(150);
}

/** 侧栏头部纯文本（类型 / 小类 / 数量），压缩空白便于断言。 */
async function sidebarHeaderText() {
  return (await ctx.page.locator('.sidebar-list-head').innerText()).replace(/\s+/g, ' ').trim();
}

async function selectRailTypeByKind(typeName) {
  await openTypeFromRail(typeName);
}

/**
 * 找一个画布空白点（elementFromPoint 不能落在卡片 / 表格 / 浮动菜单 / 提示 / 侧栏 / 检查器上）。
 * prefer 存在时返回离 prefer 最近的空白点。
 */
async function findBlankPoint(prefer) {
  const point = await ctx.page.evaluate((preferCoords) => {
    const canvas = document.querySelector('[data-testid="canvas"]');
    if (!(canvas instanceof HTMLElement)) return null;
    const rect = canvas.getBoundingClientRect();
    const blockedSelector = [
      '[data-loom-card]',
      '[data-loom-table]',
      '[data-loom-floating]',
      '.toast',
      '.multi-action-bar',
      '.canvas-hint',
      '.empty-state',
      '.library-rail',
      '[data-testid="sidebar"]',
      '[data-testid="inspector"]',
      '.bottom-bar',
    ].join(',');
    const isBlank = (x, y) => {
      const element = document.elementFromPoint(x, y);
      if (!element || !canvas.contains(element)) return false;
      return !element.closest(blockedSelector);
    };
    const minX = rect.left + 24;
    const maxX = rect.right - 24;
    const minY = rect.top + 84;
    const maxY = rect.bottom - 72;
    const candidates = [];
    for (let y = minY; y <= maxY; y += 24) {
      for (let x = minX; x <= maxX; x += 24) {
        if (isBlank(x, y)) candidates.push({ x: Math.round(x), y: Math.round(y) });
      }
    }
    if (!candidates.length) return null;
    if (preferCoords) {
      candidates.sort(
        (a, b) =>
          Math.hypot(a.x - preferCoords.x, a.y - preferCoords.y) -
          Math.hypot(b.x - preferCoords.x, b.y - preferCoords.y),
      );
    }
    return candidates[0];
  }, prefer ?? null);
  if (!point) throw new Error('画布上找不到可用的空白位置');
  return point;
}

async function closeCreateMenuIfOpen() {
  if ((await ctx.page.locator('[data-testid="create-menu"]').count()) > 0) {
    await ctx.page.keyboard.press('Escape');
    await ctx.page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 3000 });
    await waitForNextPaint(80);
  }
}

/** 在空白处右键并等待创建菜单；返回右键点坐标。 */
async function openCreateMenuAtBlank(prefer) {
  await closeCreateMenuIfOpen();
  const point = await findBlankPoint(prefer);
  await ctx.page.mouse.click(point.x, point.y, { button: 'right' });
  const menu = ctx.page.locator('[data-testid="create-menu"]');
  await menu.waitFor({ timeout: 5000 });
  // 菜单带 loomMenuIn 0.14s 入场动画；等其 finished 再到稳定终态（后续 click 也需要它已稳定）。
  await waitForFiniteAnimationsFinished(menu, '创建菜单入场动画结束');
  return point;
}

/**
 * 展开右键创建菜单的一级项对应的二级子菜单。
 * 一级项 hover 与 click 均可展开/切换（实现同时支持两种方式）：优先 hover，
 * 若二级选项未出现再 click 一级项。kind: 'card' | 'table' | 'shape'。
 */
async function openCreateSubmenu(kind) {
  const trigger = ctx.page.locator(`[data-testid="create-menu-${kind}"]`);
  await trigger.waitFor({ state: 'visible', timeout: 5000 });
  await trigger.hover();
  const optionTestId =
    kind === 'card' ? 'create-card-option' : kind === 'table' ? 'create-table-option' : 'create-shape-option';
  const option = ctx.page.locator(`[data-testid="${optionTestId}"]:visible`).first();
  try {
    await option.waitFor({ state: 'visible', timeout: 1200 });
  } catch {
    await trigger.click();
    await option.waitFor({ state: 'visible', timeout: 3000 });
  }
}

async function rightClickCreateCard(typeName, prefer) {
  const before = await ctx.page.locator('[data-testid="element-card"]').count();
  const point = await openCreateMenuAtBlank(prefer);
  await openCreateSubmenu('card');
  await ctx.page.locator(`[data-testid="create-card-option"][data-create-type="${typeName}"]:visible`).click();
  await ctx.page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 5000 });
  await waitFor(
    async () => (await ctx.page.locator('[data-testid="element-card"]').count()) === before + 1,
    `右键新建「${typeName}」卡片`,
    5000,
    15,
  );
  await waitForCanvasLayoutStable(`右键新建「${typeName}」卡片布局落定`, 5000, 250);
  return point;
}

async function rightClickCreateTable(typeName, prefer) {
  const point = await openCreateMenuAtBlank(prefer);
  const before = await ctx.page.locator('[data-testid="loom-table"]').count();
  await openCreateSubmenu('table');
  await ctx.page.locator(`[data-testid="create-table-option"][data-create-type="${typeName}"]:visible`).click();
  await ctx.page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 5000 });
  await waitFor(
    async () => (await ctx.page.locator('[data-testid="loom-table"]').count()) === before + 1,
    `右键新建「${typeName}」表格`,
    5000,
  );
  const table = ctx.page.locator('[data-testid="loom-table"]').nth(before);
  await table.waitFor({ state: 'visible', timeout: 5000 });
  await waitForStableLocatorBox(table, `右键新建「${typeName}」表格布局落定`, 5000, 250);
  return { point, table };
}

async function clickTableCorner(table, { shift = false } = {}) {
  const box = await table.locator('[data-testid="table-corner"]').boundingBox();
  if (!box) throw new Error('表格标题角不可见');
  const x = box.x + Math.min(48, box.width / 2);
  const y = box.y + box.height / 2;
  const before = await table.getAttribute('data-selected');
  if (shift) await ctx.page.keyboard.down('Shift');
  await ctx.page.mouse.click(x, y);
  if (shift) await ctx.page.keyboard.up('Shift');
  await waitFor(
    async () => {
      const after = await table.getAttribute('data-selected');
      if (after === null) return false;
      // Shift 单击是 toggle；普通单击是 replace（目标始终为选中）。
      if (shift) return before === 'true' ? after === 'false' : after === 'true';
      return after === 'true';
    },
    `点击表格标题角后选中态落定（shift=${shift}）`,
    4000,
    15,
  );
  await waitForNextPaint(200);
}

async function shiftClickCard(target) {
  const box = await target.boundingBox();
  if (!box) throw new Error('卡片不可见');
  await ctx.page.keyboard.down('Shift');
  await ctx.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await ctx.page.keyboard.up('Shift');
  await ctx.page.waitForTimeout(200);
}

async function dragTableCorner(table, dx, dy) {
  const origin = await table.boundingBox();
  const box = await table.locator('[data-testid="table-corner"]').boundingBox();
  if (!box) throw new Error('表格标题角不可见');
  const sx = box.x + Math.min(48, box.width / 2);
  const sy = box.y + box.height / 2;
  await ctx.page.mouse.move(sx, sy);
  await ctx.page.mouse.down();
  await ctx.page.mouse.move(sx + dx / 2, sy + dy / 2, { steps: 5 });
  await ctx.page.mouse.move(sx + dx, sy + dy, { steps: 8 });
  await ctx.page.mouse.up();
  await waitFor(
    async () => {
      if (!origin) return true;
      const now = await table.boundingBox();
      if (!now) return false;
      return Math.abs(now.x - origin.x) > 0.5 || Math.abs(now.y - origin.y) > 0.5;
    },
    '表格拖拽位移已提交',
    4000,
    15,
  );
  await waitForCanvasLayoutStable('表格拖拽释放后布局落定', 5000, 300);
}

async function sidebarNames() {
  return ctx.page
    .locator('[data-testid="sidebar-item"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-element-name')));
}

/**
 * 通过「打开」stub 打开工程，并等待真实 UI 的打开成功信号。
 * 注意：打开只是 resetToProject + setProjectPath + toast，不会立即触发自动保存，
 * 因此 localStorage 的 projectPath 不能作为唯一完成条件（无编辑的种子尤其如此）。
 * 可观察信号：document.title 切为 `<stem> · GraphCraft`，或出现 toast `已打开「<stem>」`；
 * 若自动保存已把 projectPath 绑定为该路径也可作为快速路径。
 */
async function openProjectFromDialog(filePath, description) {
  const absolutePath = path.resolve(filePath);
  const stem = path.parse(absolutePath).name;
  const expectedTitle = `${stem} · GraphCraft`;
  await setDialogPaths({ openProjectPath: absolutePath });
  await ctx.page.locator('[aria-label="打开"]').click();
  try {
    await waitFor(
      async () => {
        if ((await ctx.page.title()) === expectedTitle) return true;
        const toasts = await ctx.page.locator('.toast-message').allInnerTexts().catch(() => []);
        if (toasts.some((text) => text.includes(`已打开「${stem}」`))) return true;
        return (await storedRecord())?.projectPath === absolutePath;
      },
      description,
      12000,
      100,
    );
  } catch (error) {
    const title = await ctx.page.title().catch(() => '');
    const toasts = await ctx.page.locator('.toast-message').allInnerTexts().catch(() => []);
    const savedPath = (await storedRecord().catch(() => null))?.projectPath ?? null;
    throw new Error(
      `${error.message}\n  打开诊断：title=${JSON.stringify(title)}（期望 ${JSON.stringify(expectedTitle)}）；`
      + `toast=${JSON.stringify(toasts)}；stored projectPath=${JSON.stringify(savedPath)}（期望 ${JSON.stringify(absolutePath)}）；`
      + `fileExists=${fs.existsSync(absolutePath)}`,
    );
  }
  // 打开成功以标题 / toast / projectPath 之一为准；Title 由 React effect 在工程状态提交后写入，
  // 所以再等标题与项目名一致、画布布局连续两帧稳定（旧实现是固定 220ms）。
  await waitFor(
    async () => (await ctx.page.title()) === expectedTitle,
    `${description}：文档标题落定`,
    6000,
    20,
  );
  await waitForCanvasLayoutStable(`${description}：打开后画布内容落定`, 6000, 220);
}

/**
 * 读取表格真实布局（不依赖画布缩放）：
 * 根 / 表头 / 单元格宽度取 computed width（CSS px）；left 用屏幕坐标除以世界缩放归一化。
 */
async function readTableMetrics(table) {
  return table.evaluate((root) => {
    const cssWidth = (element) => {
      const value = Number.parseFloat(getComputedStyle(element).width);
      return Number.isFinite(value) ? value : element.getBoundingClientRect().width;
    };
    const rootRect = root.getBoundingClientRect();
    const rootWidth = cssWidth(root);
    const scale = rootWidth > 0 && rootRect.width > 0 ? rootRect.width / rootWidth : 1;
    const normLeft = (element) => (element.getBoundingClientRect().left - rootRect.left) / (scale || 1);
    const headers = Array.from(root.querySelectorAll('[data-testid="table-col-header"]')).map((element) => ({
      col: element.getAttribute('data-col'),
      width: cssWidth(element),
      left: normLeft(element),
    }));
    const firstRow = root.querySelector('[data-testid="table-row"]');
    const cells = firstRow
      ? Array.from(firstRow.querySelectorAll('[data-testid="table-cell"]')).map((element) => ({
          col: element.getAttribute('data-col'),
          type: element.getAttribute('data-field-type'),
          width: cssWidth(element),
          left: normLeft(element),
        }))
      : [];
    const rowHead = firstRow?.querySelector('[data-testid="table-row-head"]');
    return {
      width: rootWidth,
      height: cssWidth(root) > 0 ? Number.parseFloat(getComputedStyle(root).height) : 0,
      headers,
      cells,
      rowHeadWidth: rowHead ? cssWidth(rowHead) : null,
      rowHeads: Array.from(root.querySelectorAll('[data-testid="table-row-head"]')).map((element) =>
        element.getAttribute('data-row'),
      ),
    };
  });
}

/* ── 左栏设置面板操作 ─────────────────────────────────────── */

async function addFieldInSettings(name, type) {
  await ctx.page.locator('[data-testid="settings-add-field"]').click();
  await ctx.page.locator('[data-testid="new-field-name"]').fill(name);
  await ctx.page.locator('[data-testid="new-field-type"]').selectOption(type);
  await ctx.page.locator('[data-testid="new-field-confirm"]').click();
  await settingsFieldRow(name).waitFor({ timeout: 5000 });
  await waitForNextPaint(80);
}

async function fillSettingsNumber(fieldName, testId, value) {
  const row = settingsFieldRow(fieldName);
  const input = row.locator(`[data-testid="${testId}"]`);
  await input.fill(String(value));
  await waitFor(
    async () => (await input.inputValue()) === String(value),
    `设置项 ${fieldName}/${testId} 填入 ${value}`,
    3000,
    15,
  );
  await waitForNextPaint(60);
}
  Object.assign(ctx, { waitFor, storedRecord, storedFile, waitForFile, fieldValue, launchEnv, installDialogStub, setDialogPaths, getDialogCalls, logProcess, launchApp, closeApp, card, sidebarItem, inspectorField, settingsFieldRow, sheetTab, currentSheetName, sheetTabLocator, switchSheet, sheetFromFile, tableFromFile, waitToast, loadExampleProject, waitForAppReady, railIsExpanded, currentRailMode, waitForRailCollapsed, waitForSidebarType, openEnumRail, openTypeFromRail, collapseSidebar, selectedElementName, addElementFromSidebar, createNamedElement, renameSelectedElement, selectSidebarElement, toggleSidebarVisibility, clickCanvasBlank, dragBox, moveDecimalSlider, rightDrag, takeScreenshot, openEnumTypeFromRail, railTypeNames, railSubcategories, selectSubcategory, sidebarHeaderText, selectRailTypeByKind, findBlankPoint, closeCreateMenuIfOpen, openCreateMenuAtBlank, openCreateSubmenu, rightClickCreateCard, rightClickCreateTable, clickTableCorner, shiftClickCard, dragTableCorner, sidebarNames, openProjectFromDialog, readTableMetrics, addFieldInSettings, fillSettingsNumber, sleep, sel, RESOURCE_BIG_SET });

  return ctx;
}

export function isMain(metaUrl) {
  if (!process.argv[1]) return false;
  return pathToFileURL(path.resolve(process.argv[1])).href === metaUrl;
}

/** 套件子进程入口：准备环境 → 跑套件 → 共享渲染守卫 → 关闭 Electron → 汇总 / 退出码。 */
export async function runSuiteModule(suiteMeta, run) {
  const startedAt = Date.now();
  let ctx;
  let fatal = null;
  let restoreOutput = null;
  try {
    const info = SUITE_BY_ID.get(suiteMeta.id);
    if (!info) throw new Error(`未知套件 ${suiteMeta.id}`);
    ctx = createContext(info);
    ctx.prepare();
    // 增量写 run.log：即使 Electron / guard / 进程异常挂起，已执行的日志也已落盘、不随缓冲丢失。
    const logPath = path.join(ctx.tempRoot, 'run.log');
    const originalStdoutWrite = process.stdout.write;
    const originalStderrWrite = process.stderr.write;
    const tee = (original) => function teed(chunk, ...args) {
      try { fs.appendFileSync(logPath, chunk); } catch { /* 日志不应影响测试流程 */ }
      return original.call(this, chunk, ...args);
    };
    process.stdout.write = tee(originalStdoutWrite);
    process.stderr.write = tee(originalStderrWrite);
    restoreOutput = () => {
      process.stdout.write = originalStdoutWrite;
      process.stderr.write = originalStderrWrite;
      restoreOutput = null;
    };
    try {
      await run(ctx);
    } catch (error) {
      fatal = error;
      console.error('\n测试脚本异常终止：', error);
      if (ctx.page) {
        await ctx.page.screenshot({ path: path.join(ctx.tempRoot, 'fatal.png'), timeout: 15000 }).catch(() => undefined);
      }
      ctx.results.push({
        suiteId: info.id,
        sectionId: null,
        canonicalId: `${info.id}/fatal`,
        name: '[致命错误] 测试脚本异常终止',
        ok: false,
        detail: error?.stack || String(error),
      });
    }
    if (!fatal) {
      try {
        await ctx.runGuard();
      } catch (error) {
        fatal = error;
        console.error('\n共享渲染守卫异常终止：', error);
        ctx.results.push({
          suiteId: info.id,
          sectionId: GUARD_SECTION_ID,
          canonicalId: GUARD_CANONICAL_ID,
          name: '[共享渲染守卫异常终止]',
          ok: false,
          detail: error?.stack || String(error),
        });
      }
    }
  } catch (setupError) {
    fatal = fatal ?? setupError;
    console.error('\nharness 初始化失败：', setupError);
    if (ctx) {
      ctx.results.push({
        suiteId: suiteMeta.id,
        sectionId: null,
        canonicalId: `${suiteMeta.id}/harness-error`,
        name: '[harness 初始化失败]',
        ok: false,
        detail: setupError?.stack || String(setupError),
      });
    }
  }
  if (!ctx) {
    process.exitCode = 1;
    return;
  }
  // 无论成功 / 段落中断 / fatal / guard 异常，都必须关 Electron、写 result.json、设退出码。
  try {
    await ctx.closeApp();
  } catch (error) {
    console.error('[关闭 Electron 失败]', error);
    ctx.results.push({
      suiteId: suiteMeta.id,
      sectionId: null,
      canonicalId: `${suiteMeta.id}/close-error`,
      name: '[关闭 Electron 失败]',
      ok: false,
      detail: error?.stack || String(error),
    });
  }
  if (ctx.options.updateFixtures) {
    try {
      ctx.commitFixtures();
    } catch (error) {
      console.error('[fixture 更新失败]', error);
      ctx.results.push({
        suiteId: suiteMeta.id,
        sectionId: null,
        canonicalId: `${suiteMeta.id}/fixture-error`,
        name: '[fixture 更新失败]',
        ok: false,
        detail: error?.stack || String(error),
      });
    }
  }
  const info = SUITE_BY_ID.get(suiteMeta.id);
  ctx.elapsedMs = Date.now() - startedAt;
  ctx.fatalError = fatal ? String(fatal?.stack || fatal) : null;
  const failed = ctx.failedResults();
  const passed = ctx.results.length - failed.length;
  const summary = {
    suiteId: info.id,
    elapsedMs: ctx.elapsedMs,
    passed,
    failed: failed.length,
    total: ctx.results.length,
    canonicalPassed: ctx.results.filter((r) => r.ok).length,
    docsWrites: ctx.docsWrites,
    options: {
      show: ctx.options.show,
      updateFixtures: ctx.options.updateFixtures,
      noDocs: ctx.options.noDocs,
      only: ctx.options.enabledSections ? [...ctx.options.enabledSections] : null,
      windowMode: ctx.options.windowMode,
      profile: ctx.options.profile,
    },
    ...(ctx.options.profile
      ? {
        profile: {
          checkMsTotal: ctx.results.reduce((sum, result) => sum + (typeof result.ms === 'number' ? result.ms : 0), 0),
        },
      }
      : {}),
    fatalError: ctx.fatalError,
    results: ctx.results,
  };
  try {
    fs.writeFileSync(path.join(ctx.tempRoot, 'result.json'), `${JSON.stringify(summary, null, 2)}\n`);
  } catch (error) {
    console.error('写 result.json 失败：', error);
    process.exitCode = 1;
  }
  if (ctx.options.json) {
    process.stdout.write(`${JSON.stringify(summary)}\n`);
  } else {
    if (ctx.options.profile) {
      console.log('\n逐 check 墙钟耗时（LOOM_PROFILE=1，单位 ms）：');
      for (const result of ctx.results) {
        if (typeof result.ms !== 'number') continue;
        console.log(`  ${String(result.ms).padStart(7)}  ${result.ok ? '✓' : '✗'}  [s${result.sectionId ?? '-'}] ${result.name}`);
      }
      console.log(`  合计 check ${summary.profile.checkMsTotal} ms / 套件总 ${ctx.elapsedMs} ms（其余为启动/段落开销）`);
    }
    console.log('\n════════════════════════════════════════════════════════');
    console.log(`GraphCraft v2 E2E · ${info.id}：${passed} 通过 / ${failed.length} 失败 / 共 ${ctx.results.length}（${(ctx.elapsedMs / 1000).toFixed(1)}s）`);
    console.log('════════════════════════════════════════════════════════');
    if (failed.length > 0) {
      console.error('\n失败清单：');
      for (const [index, result] of failed.entries()) {
        console.error(`\n${index + 1}. ${result.name}`);
        if (result.detail) console.error(`   ${String(result.detail).replace(/\n/g, '\n   ')}`);
      }
      if (ctx.appLogs.trim()) {
        console.error('\n主进程日志（尾部）：');
        console.error(ctx.appLogs.split('\n').slice(-40).join('\n'));
      }
      console.error(`\n失败截图目录：${ctx.tempRoot}`);
    } else {
      console.log(`\n全部检查通过。失败截图/中间截图目录：${ctx.tempRoot}`);
    }
    if (ctx.docsWrites && info.id === 'docs-css') console.log('docs-css：终稿截图写入 docs/screenshots（未传 --no-docs）。');
    else if (info.id === 'docs-css') console.log('docs-css：--no-docs，终稿截图改写到套件 temp，仍执行全部校验。');
  }
  if (restoreOutput) restoreOutput();
  process.exitCode = failed.length > 0 ? 1 : 0;
}
