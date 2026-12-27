#!/usr/bin/env node
/**
 * loom E2E 增量运行器。
 *
 *   node tests/e2e/loom/run.mjs --list [--json]          仅列 manifest，不构建不启动 Electron
 *   npm run test:e2e -- table-width --only 13           只跑 table-width 的 13（自动闭包到 8）
 *   npm run test:e2e -- --changed src/loom/theme.ts     按改动选套件（自动取 git 改动=省略路径）
 *   npm run test:e2e -- --all --no-build                全量（启用全部阶段时 canonical=82）
 *   npm run test:e2e -- --update-fixtures               串行生产链刷新四份仓库 fixtures
 *
 * 退出码：0 全通过 / 无 E2E 关联；1 构建或测试失败；2 用法、选择、未知套件或段落错误。
 * 默认 --all / 多套件并发执行独立子进程 worker pool：默认并发度按核数自适应（上限 8，含内存保护），
 * 启动顺序按套件估算耗时的 LPT（长任务先启动），但输出 / 汇总 / JSON 仍按选择顺序；
 * --jobs 1 完全串行原序；--update-fixtures 的生产者链始终 --jobs 1 串行原序。单套件内所有 Electron check 仍串行。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn, spawnSync } from 'node:child_process';
import {
  ROOT, SUITES, SUITE_BY_ID, SECTIONS, SECTION_BY_ID, PRODUCER_CHAIN,
  SOURCE_RULES, TOTAL_EXPLICIT, TOTAL_CANONICAL, GUARD_CANONICAL_ID,
  FIXTURES_DIR, FIXTURE_META_FILE, defaultJobs, mapChangedPath, buildManifestPublic,
  canonicalIdsFor, closureFor, globToRegExp, expandSuiteList,
  SUITE_SECONDS, orderForLaunch,
} from './manifest.mjs';

const SUITE_DIR = path.join(ROOT, 'tests', 'e2e', 'loom', 'suites');
const ALL_IDS = SUITES.map((suite) => suite.id);
const PRODUCERS = new Set(PRODUCER_CHAIN);

const USAGE = `GraphCraft · loom E2E 增量运行器

用法：
  npm run test:e2e -- --all [--jobs N] [--show] [--no-docs] [--no-build] [--json]
  npm run test:e2e -- <suite> [<suite> ...] [--jobs N] [--no-build] [--show] [--no-docs]
  npm run test:e2e -- <suite> --only <sectionId...>          段落级 + requires 自动闭包
  npm run test:e2e -- --changed <paths...>                   按源码 / fixture 映射自动选套件
  npm run test:e2e -- --changed                               自动取 git 工作树改动
  npm run test:e2e -- --update-fixtures                       串行刷新生产者链四份 fixtures（写仓库）
  npm run test:e2e -- --list [--json]                         只看 manifest；不构建、不启动 Electron
  npm run test:e2e -- --self-check [--json]                   静态自检（canonical=82、段落覆盖、映射）

选项：
  --all                     全量 10 套件（81 显式检查 + 1 共享渲染守卫 = 82 canonical）
  --jobs N, --concurrency N 套件级并发度；默认按核数自适应、上限 8，含内存保护
                            （min(min(8, max(2, 核数-2)), max(2, floor(总内存GB/2)))；本机默认 ${defaultJobs()}）；
                            jobs>1 时按估算耗时 LPT 启动（长套件先跑），输出 / 汇总仍按选择顺序；
                            --jobs 1 完全串行原序回退（资源受限 / 排障）
  --no-build                跳过 npm run build（需自行确保 dist 最新）
  --show                    透传 --show（GRAPHCRAFT_HEADLESS=0，窗口可见且聚焦；默认映射窗口但不抢焦点）
  --no-docs                 docs-css 也写套件 temp（不写 docs/screenshots），仍校验全部截图
  --changed <paths...>      路径命中取套件并集；未知 / 公共源码保守全量；明确文档 / 本地缓存无关联
  --only <ids...>          仅所选套件内有效；自动带 requires；段落 23 是共享守卫，始终自动尾附
  --update-fixtures         仅生产者按 boot-builder → sample-drag → table-width → refs-copy 串行执行；
                            与 --all 同用时生产者先跑并写种子，再串行跑其余套件；也可对单独生产者套件直传
  --json                    机器可读输出（stdout 只有 JSON）
  --list                    列出套件 / 段落 / checks / 种子 / docs 写目标
  --self-check              静态自检
  --help, -h                打印本用法（exit 0）

常用：
  npm run test:e2e -- --all --no-build
  node tests/loom-smoke.mjs                         兼容入口：假定 dist 已构建，等价 --all --no-build
  npm run test:e2e -- table-width --only 13         自动带段 8（列宽依赖段 8 写出的列序）
  npm run test:e2e -- --changed src/loom/components/TableCard.tsx

不带任何参数只打印用法并退出 2（避免误跑全量）。`;

const HELP_FLAGS = new Set(['--help', '-h']);
const VALUE_FLAGS = new Set(['--jobs', '--concurrency', '--changed', '--only']);
const BOOL_FLAGS = new Set([
  '--list', '--json', '--all', '--no-build', '--show', '--no-docs', '--update-fixtures', '--self-check',
]);

function usageError(message) {
  const error = new Error(message);
  error.usage = true;
  throw error;
}

function parseArgs(argv) {
  const options = {
    all: false, list: false, json: false, noBuild: false, show: false, noDocs: false,
    updateFixtures: false, selfCheck: false, help: false, jobs: null, jobsExplicit: false,
    changed: false, changedPaths: [], only: [], suites: [],
  };
  if (argv.length === 0) usageError('缺少参数；见下方用法（不会默认跑全量）');
  for (let i = 0; i < argv.length; i += 1) {
    let arg = argv[i];
    let inlineValue = null;
    if (arg.startsWith('--') && arg.includes('=')) {
      const at = arg.indexOf('=');
      inlineValue = arg.slice(at + 1);
      arg = arg.slice(0, at);
    }
    if (HELP_FLAGS.has(arg)) { options.help = true; continue; }
    if (arg === '--jobs' || arg === '--concurrency') {
      const value = inlineValue ?? argv[++i];
      if (value === undefined || !/^\d+$/.test(String(value)) || Number(value) < 1) usageError(`${arg} 需要 >= 1 的整数`);
      options.jobs = Number(value);
      options.jobsExplicit = true;
      continue;
    }
    if (arg === '--changed' || arg === '--only') {
      const values = [];
      if (inlineValue !== null && inlineValue !== '') values.push(inlineValue);
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) values.push(argv[++i]);
      if (arg === '--changed') {
        options.changed = true;
        options.changedPaths.push(...values);
      } else {
        if (values.length === 0) usageError('--only 需要段落 id（空格或逗号分隔）');
        for (const value of values.flatMap((entry) => String(entry).split(','))) {
          if (!/^\d+$/.test(value) || !SECTION_BY_ID.has(Number(value)) && Number(value) !== 23) usageError(`--only 未知段落：${value}`);
          options.only.push(Number(value));
        }
      }
      continue;
    }
    if (BOOL_FLAGS.has(arg)) {
      if (inlineValue !== null) usageError(`${arg} 不接受值`);
      const key = {
        '--list': 'list', '--json': 'json', '--all': 'all', '--no-build': 'noBuild', '--show': 'show',
        '--no-docs': 'noDocs', '--update-fixtures': 'updateFixtures', '--self-check': 'selfCheck',
      }[arg];
      options[key] = true;
      continue;
    }
    if (arg.startsWith('-')) usageError(`未知选项：${arg}`);
    options.suites.push(arg);
  }
  return options;
}

function usageAndExit(message) {
  if (message) console.error(`错误：${message}\n`);
  console.error(USAGE);
  process.exitCode = 2;
}

function runGit(args) {
  const result = spawnSync('git', ['-c', 'core.quotePath=false', ...args], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} 失败：${(result.stderr || result.error?.message || '').trim()}`);
  return result.stdout || '';
}

function autoChangedPaths() {
  const changed = new Set();
  for (const line of runGit(['status', '--porcelain', '--untracked-files=all']).split(/\r?\n/)) {
    if (!line.trim()) continue;
    let file = line.slice(3).trim();
    if (file.includes(' -> ')) file = file.split(' -> ').pop();
    if (file.startsWith('"') && file.endsWith('"')) {
      try { file = JSON.parse(file); } catch { /* keep raw */ }
    }
    if (file) changed.add(file);
  }
  for (const file of runGit(['diff', '--name-only']).split(/\r?\n/)) if (file.trim()) changed.add(file.trim());
  for (const file of runGit(['diff', '--cached', '--name-only']).split(/\r?\n/)) if (file.trim()) changed.add(file.trim());
  return [...changed];
}

function printList(jsonMode) {
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(buildManifestPublic(), null, 2)}\n`);
    return;
  }
  console.log(`GraphCraft · loom E2E manifest（canonical ${TOTAL_CANONICAL} = 显式 ${TOTAL_EXPLICIT} + 共享渲染守卫 1）`);
  console.log(`根目录：${ROOT}`);
  console.log(`fixtures：tests/fixtures/loom/（${FIXTURES_DIR}）\n`);
  console.log('套件                段落         checks  局部含守卫  种子                      产出                    docs');
  for (const suite of SUITES) {
    console.log(
      `${suite.id.padEnd(22)} ${suite.sectionIds.join(',').padEnd(12)} ${String(suite.checkCount).padStart(4)}  ${String(suite.localCount).padStart(8)}    `
      + `${(suite.seed ?? '(无)').padEnd(24)} ${(suite.produces ?? '—').padEnd(23)} ${suite.docs ? '写 docs' : 'temp'}`,
    );
  }
  console.log('\n段落 requires：');
  for (const section of SECTIONS) console.log(`  ${section.id}: ${section.title}${section.requires.length ? `  [requires: ${section.requires.join(',')}]` : ''}`);
  console.log('\n默认并发度（本机）：', defaultJobs(), '；--jobs 1 为串行回退。');
  console.log('耗时权重（LPT 启动顺序，秒）：', Object.entries(SUITE_SECONDS).map(([id, sec]) => `${id}=${sec}`).join(', '));
  console.log('LPT 启动顺序（本机默认并发）：', orderForLaunch(SUITES.map((suite) => suite.id), { jobs: defaultJobs() }).join(' → '));
  console.log('生产链（--update-fixtures 始终串行）：', PRODUCER_CHAIN.join(' → '));
  console.log('详细映射：加 --json 查看 sourceRules。');
}

function walkFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(path.relative(ROOT, full).replaceAll('\\', '/'));
  }
  return out;
}

function selfCheck(jsonMode) {
  const errors = [];
  const notes = [];
  const fail = (message) => errors.push(message);
  if (SUITES.length !== 10) fail(`套件数应为 10，实际 ${SUITES.length}`);
  if (TOTAL_EXPLICIT !== 81) fail(`显式 checks 应为 81，实际 ${TOTAL_EXPLICIT}`);
  if (TOTAL_CANONICAL !== 82) fail(`canonical 应为 82，实际 ${TOTAL_CANONICAL}`);
  if (new Set(ALL_IDS).size !== SUITES.length) fail('套件 id 不唯一');
  if (SECTIONS.length !== 22 || new Set(SECTIONS.map((s) => s.id)).size !== 22) fail('显式段落应恰为 1–22 且唯一');
  if (SECTIONS.some((s) => s.id === 23)) fail('段落 23（共享守卫）不应属于任何显式套件');
  if (SECTION_BY_ID.has(23)) fail('段落 23 不应在显式 SECTIONS 中');
  const seenSections = new Map();
  for (const section of SECTIONS) {
    if (!section.checks.length) fail(`段落 ${section.id} 没有 checks`);
    for (const req of section.requires) {
      if (!SECTION_BY_ID.has(req)) fail(`段落 ${section.id} 的 requires ${req} 不存在`);
      if (req === section.id) fail(`段落 ${section.id} 依赖自身`);
    }
  }
  for (const suite of SUITES) {
    const suiteFile = path.join(SUITE_DIR, `${suite.id}.mjs`);
    if (!fs.existsSync(suiteFile)) fail(`缺少套件文件 ${path.relative(ROOT, suiteFile)}`);
    if (suite.checkCount !== suite.sections.reduce((n, s) => n + s.checks.length, 0)) fail(`${suite.id} checkCount 汇总不一致`);
    for (const section of suite.sections) {
      if (seenSections.has(section.id)) fail(`段落 ${section.id} 重复属于 ${seenSections.get(section.id)} 与 ${suite.id}`);
      seenSections.set(section.id, suite.id);
      for (const req of section.requires) {
        if (!suite.sectionIds.includes(req)) fail(`${suite.id} 段落 ${section.id} 的 requires ${req} 不在同套件（--only 闭包必须同套）`);
      }
    }
    if (/\bawait section\(/.test(fs.existsSync(suiteFile) ? fs.readFileSync(suiteFile, 'utf8') : '')) fail(`${suite.id} 仍有未迁移的 await section(`);
  }
  for (const section of SECTIONS) if (!seenSections.has(section.id)) fail(`段落 ${section.id} 不属于任何套件`);
  // 耗时权重：覆盖全部 10 套件且为正；与 suite.estimatedSec 一致。
  for (const suite of SUITES) {
    if (!(Number.isFinite(suite.estimatedSec) && suite.estimatedSec > 0)) fail(`${suite.id} 缺少为正的耗时权重 estimatedSec`);
    if (SUITE_SECONDS[suite.id] !== suite.estimatedSec) fail(`SUITE_SECONDS[${suite.id}] 与 estimatedSec 不一致`);
  }
  for (const [id, sec] of Object.entries(SUITE_SECONDS)) {
    if (!SUITE_BY_ID.has(id)) fail(`SUITE_SECONDS 含未知套件 ${id}`);
    if (!(Number.isFinite(sec) && sec > 0)) fail(`SUITE_SECONDS[${id}] 应为正数`);
  }
  // LPT：输出是输入的排列、按估算耗时降序且同值稳定（未知 id 权重按 0 处理，用于验证稳定性）。
  const lptInput = [...ALL_IDS].reverse();
  const lptOrder = orderForLaunch(lptInput, { jobs: 8 });
  if (lptOrder.length !== lptInput.length || [...lptOrder].sort().join(',') !== [...ALL_IDS].sort().join(',')) {
    fail('LPT 顺序不是输入套件的排列');
  }
  for (let i = 1; i < lptOrder.length; i += 1) {
    const prev = SUITE_BY_ID.get(lptOrder[i - 1])?.estimatedSec ?? 0;
    const cur = SUITE_BY_ID.get(lptOrder[i])?.estimatedSec ?? 0;
    if (prev < cur) fail(`LPT 顺序未按估算耗时降序：${lptOrder[i - 1]}(${prev}) 在 ${lptOrder[i]}(${cur}) 之前`);
  }
  const tieOrder = orderForLaunch(['unknown-z', 'refs-copy', 'unknown-a'], { jobs: 8 });
  if (tieOrder.join(',') !== 'refs-copy,unknown-z,unknown-a') fail(`LPT 同值稳定性错误：${tieOrder.join(',')}`);
  const originalOrder = ['refs-copy', 'boot-builder', 'docs-css', 'table-width'];
  if (orderForLaunch(originalOrder, { jobs: 1 }).join(',') !== originalOrder.join(',')) fail('--jobs 1 必须保持选择原序');
  if (orderForLaunch(originalOrder, { jobs: 8, serial: true }).join(',') !== originalOrder.join(',')) {
    fail('串行 / --update-fixtures 模式必须保持选择原序');
  }
  const fixtureSelection = resolveSelection({ all: true, updateFixtures: true, jobs: 8, jobsExplicit: true, suites: [], changed: false, changedPaths: [], only: [] });
  if (fixtureSelection.jobs !== 1) fail('--update-fixtures 必须强制 jobs=1');
  if (fixtureSelection.effective.join(',') !== [...PRODUCER_CHAIN, ...ALL_IDS.filter((id) => !PRODUCER_CHAIN.includes(id))].join(',')) {
    fail(`--all --update-fixtures 套件顺序应为生产者链在前、其余按 manifest 顺序：${fixtureSelection.effective.join(',')}`);
  }
  // manifest 与真实套件源码中的段落 / check 名称 / 顺序核对。
  if (fs.existsSync(SUITE_DIR)) {
    for (const suite of SUITES) {
      const file = path.join(SUITE_DIR, `${suite.id}.mjs`);
      if (!fs.existsSync(file)) continue;
      const src = fs.readFileSync(file, 'utf8').split(/\r?\n/);
      const found = [];
      let current = null;
      for (const raw of src) {
        const line = raw.trim();
        const sm = line.match(/^await runSection\((\d+),\s*'(.*)',\s*async/);
        if (sm) { current = { id: Number(sm[1]), title: sm[2], checks: [] }; found.push(current); continue; }
        if (current && /^await ctx\.captureFixture\(|^await ctx\.captureFixture/.test(line)) { current = null; continue; }
        const cm = line.match(/^await check\('(.*)',\s*async/);
        if (cm && current) current.checks.push(cm[1]);
      }
      const expected = suite.sections.map((s) => ({ id: s.id, title: s.title, checks: s.checks }));
      if (JSON.stringify(found) !== JSON.stringify(expected)) {
        const detail = found.map((s) => `${s.id}:${s.checks.length}`).join(',');
        fail(`${suite.id}.mjs 的段落/check 与 manifest 不一致（源码 ${detail}；manifest ${suite.sectionIds.join(',')}）`);
      }
    }
  }
  // 静态源码映射：所有现有 src/electron 文件均有一条规则命中；特定规则 glob 必须真实有匹配（fixture 在生成前可暂缺）。
  for (const dir of ['src', 'electron']) {
    for (const file of walkFiles(path.join(ROOT, dir))) {
      if (!SOURCE_RULES.some((rule) => rule.globs.some((glob) => globToRegExp(glob).test(file)))) fail(`E2E 源码映射遗漏：${file}`);
    }
  }
  for (const rule of SOURCE_RULES) {
    if (rule.id === 'unknown' || rule.id.startsWith('ignore.')) continue;
    const hasLiteralFixture = rule.globs.some((glob) => glob.startsWith('tests/fixtures/loom/'));
    let matched = false;
    for (const glob of rule.globs) {
      const candidates = new Set();
      if (glob.startsWith('tests/fixtures/loom')) {
        for (const file of walkFiles(path.join(ROOT, 'tests', 'fixtures', 'loom'))) candidates.add(file);
      }
      for (const dir of ['src', 'electron']) for (const file of walkFiles(path.join(ROOT, dir))) candidates.add(file);
      for (const file of ['package.json', 'package-lock.json', 'index.html', 'vite.config.ts', 'vite.config.js', 'tsconfig.json']) {
        if (fs.existsSync(path.join(ROOT, file))) candidates.add(file);
      }
      for (const name of fs.existsSync(path.join(ROOT, 'public')) ? walkFiles(path.join(ROOT, 'public')) : []) candidates.add(name);
      if ([...candidates].some((file) => globToRegExp(glob).test(file))) { matched = true; break; }
    }
    if (!matched) {
      if (hasLiteralFixture) notes.push(`fixture 模板尚未生成：${rule.id}`);
      else fail(`sourceRules ${rule.id} 的 glob 没有匹配任何真实文件：${rule.globs.join(', ')}`);
    }
  }
  for (const id of ALL_IDS) {
    if (!fs.existsSync(path.join(FIXTURES_DIR, `${id}.mjs`)) && SUITE_BY_ID.get(id)?.seed) {
      if (!fs.existsSync(path.join(FIXTURES_DIR, SUITE_BY_ID.get(id).seed))) notes.push(`${id} 种子 ${SUITE_BY_ID.get(id).seed} 尚未生成`);
    }
  }
  if (!fs.existsSync(path.join(FIXTURES_DIR, FIXTURE_META_FILE))) notes.push('seeds.meta.json 尚未由 sample-drag --update-fixtures 生成');
  const report = { ok: errors.length === 0, totalExplicit: TOTAL_EXPLICIT, guard: 1, canonical: TOTAL_CANONICAL, suites: SUITES.length, errors, notes };
  if (jsonMode) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    console.log(`loom E2E 静态自检：${report.ok ? '通过' : '失败'}（显式 ${TOTAL_EXPLICIT} + 共享守卫 1 = ${TOTAL_CANONICAL} canonical；10 套件）`);
    for (const issue of errors) console.log(`  ✗ ${issue}`);
    for (const note of notes) console.log(`  · ${note}`);
  }
  process.exitCode = report.ok ? 0 : 1;
}

function resolveSelection(options, jobsInfo) {
  const selected = new Set();
  for (const id of options.suites) {
    if (!SUITE_BY_ID.has(id)) usageError(`未知套件：${id}（有效：${ALL_IDS.join(', ')}）`);
    selected.add(id);
  }
  if (options.all) for (const id of ALL_IDS) selected.add(id);
  let changedReport = [];
  if (options.changed) {
    if (options.all || options.suites.length > 0) usageError('--changed 不能与 --all 或显式套件名同时使用');
    if (options.changedPaths.length > 0 && options.updateFixtures) {
      // allowed: mapping decides producers; fixtures flag applies to selected producers
    }
    let paths = options.changedPaths;
    let auto = false;
    if (paths.length === 0) {
      try {
        paths = autoChangedPaths();
        auto = true;
      } catch (error) {
        console.error(`[changed] 自动获取 git 改动失败：${error.message}；保守全量`);
        paths = ['<auto-git-failed>'];
      }
    }
    if (paths.length === 0) console.error('[changed] 当前没有 git 改动（无自动映射套件）。');
    const union = new Set();
    for (const file of paths) {
      const hit = mapChangedPath(file);
      changedReport.push({ ...hit, auto });
      for (const id of hit.suites) union.add(id);
      const tail = hit.suites.length === 0 ? '无 E2E 关联' : hit.suites.length === ALL_IDS.length ? `全量（${hit.reason}）` : hit.suites.join(', ');
      console.error(`[changed]${auto ? ' (git)' : ''} ${hit.path} → ${tail}  [${hit.ruleId}]`);
    }
    for (const id of union) selected.add(id);
  }
  if (options.changed && selected.size === 0) return { empty: true, changedReport, jobs: 1 };
  let onlyEnabled = null;
  let effective = ALL_IDS.filter((id) => selected.has(id));
  if (options.only.length > 0) {
    if (options.updateFixtures) usageError('--only 不能与 --update-fixtures 同用（种子更新必须整套执行）');
    const requested = [...new Set(options.only)];
    const withoutGuard = requested.filter((id) => id !== 23);
    if (withoutGuard.length === 0 && requested.includes(23)) usageError('段落 23 是共享渲染守卫，始终自动尾附，不能单独 --only');
    let closure;
    try { closure = closureFor(withoutGuard); } catch (error) { usageError(error.message); }
    onlyEnabled = new Set(closure);
    const owners = new Set();
    for (const sectionId of closure) {
      const owner = SUITES.find((suite) => suite.sections.some((s) => s.id === sectionId));
      if (owner) owners.add(owner.id);
    }
    const hasSelection = options.all || options.suites.length > 0 || options.changed;
    if (!hasSelection) {
      effective = ALL_IDS.filter((id) => owners.has(id));
      if (effective.length === 0) usageError('--only 无法找到所属套件');
      console.error(`[only] 未指定套件，按段落归属运行：${effective.join(', ')}；显式写法：run.mjs ${effective.join(' ')} --only ${withoutGuard.join(' ')}`);
    } else if (options.all && !options.changed && options.suites.length === 0) {
      effective = ALL_IDS.filter((id) => owners.has(id));
    } else {
      for (const sectionId of requested.filter((id) => id !== 23)) {
        if (!effective.some((suiteId) => SUITE_BY_ID.get(suiteId).sectionIds.includes(sectionId))) {
          const owner = SUITES.filter((suite) => suite.sectionIds.includes(sectionId)).map((suite) => suite.id).join(', ');
          usageError(`--only ${sectionId} 不属于所选套件（${effective.join(', ') || '空'}）；它属于 ${owner}`);
        }
      }
      for (const sectionId of closure) {
        if (!effective.some((suiteId) => SUITE_BY_ID.get(suiteId).sectionIds.includes(sectionId))) {
          const owner = SUITES.filter((suite) => suite.sectionIds.includes(sectionId)).map((suite) => suite.id).join(', ');
          usageError(`--only 需要前置段落 ${sectionId}，但套件 ${owner} 不在所选套件内（--only 只能闭包同套件）`);
        }
      }
      effective = effective.filter((suiteId) => SUITE_BY_ID.get(suiteId).sectionIds.some((id) => closure.includes(id)));
      for (const suiteId of effective) {
        if (!SUITE_BY_ID.get(suiteId).sectionIds.some((id) => closure.includes(id))) usageError(`套件 ${suiteId} 不包含 --only 选择的任何段落`);
      }
    }
    console.error(`[only] 请求段落 ${requested.join(',')} → 闭包 ${closure.join(',')}（含自动 requires）；套件 ${effective.join(', ')}；guard 始终附加`);
  }
  if (options.updateFixtures) {
    if (options.suites.length === 0 && !options.all && !options.changed) {
      effective = [...PRODUCER_CHAIN];
      console.error(`[fixtures] 未指定套件：运行生产者链 ${PRODUCER_CHAIN.join(' → ')}（串行）`);
    } else if (!effective.some((id) => PRODUCERS.has(id))) {
      usageError('--update-fixtures 没有选中任何生产者套件（boot-builder / sample-drag / table-width / refs-copy）');
    } else {
      // 生产者链必须串行且按输入→输出的拓扑顺序优先；非生产者排在其后。
      effective = [
        ...PRODUCER_CHAIN.filter((id) => effective.includes(id)),
        ...ALL_IDS.filter((id) => effective.includes(id) && !PRODUCERS.has(id)),
      ];
    }
  }
  if (effective.length === 0) usageError('没有选中任何套件（有效：--all 或套件名）');
  const jobs = options.updateFixtures ? 1 : (options.jobs ?? defaultJobs());
  return { empty: false, changedReport, effective, onlyEnabled, jobs };
}

function buildOnce(jsonMode) {
  // 单个 shell 命令字符串（不用 shell:true + args 数组，避免 Node 24 DEP0190）；
  // Windows 下由 cmd.exe 解析 npm.cmd，POSIX 下由 sh 解析 npm。
  const built = spawnSync('npm run build', {
    cwd: ROOT, env: process.env, shell: process.platform === 'win32',
    stdio: jsonMode ? ['ignore', 'pipe', 'pipe'] : 'inherit', encoding: 'utf8', windowsHide: true,
  });
  if (built.error) {
    if (jsonMode) console.error(built.error.message);
    else console.error('构建调用失败：', built.error);
    return false;
  }
  if (built.status !== 0) {
    if (jsonMode) {
      process.stderr.write(built.stdout || '');
      process.stderr.write(built.stderr || '');
    }
    console.error(`构建失败（exit ${built.status}）；未启动 Electron。`);
    return false;
  }
  return true;
}

function runSuiteProcess(suiteId, envExtra) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const script = path.join(SUITE_DIR, `${suiteId}.mjs`);
    let child;
    try {
      child = spawn(process.execPath, [script], {
        cwd: ROOT, env: envExtra, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
    } catch (error) {
      resolve({ suiteId, exitCode: 1, elapsedMs: Date.now() - startedAt, stdout: '', stderr: `spawn error: ${error.message}`, result: null });
      return;
    }
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => {
      resolve({ suiteId, exitCode: 1, elapsedMs: Date.now() - startedAt, stdout, stderr: `${stderr}\nspawn error: ${error.message}`, result: null });
    });
    child.on('close', (code, signal) => {
      let result = null;
      const resultPath = path.join(ROOT, '.tmp', 'loom-smoke', suiteId, 'result.json');
      try {
        if (fs.existsSync(resultPath)) result = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
      } catch (error) {
        stderr += `\n读取 result.json 失败：${error.message}`;
      }
      resolve({ suiteId, exitCode: code ?? 1, signal: signal || null, elapsedMs: Date.now() - startedAt, stdout, stderr, result });
    });
  });
}

function canonicalAggregate(runs, effective, onlyEnabled) {
  const expectedIds = [];
  const seenExpected = new Set();
  for (const suiteId of effective) {
    const enabled = onlyEnabled
      ? new Set(SUITE_BY_ID.get(suiteId).sectionIds.filter((id) => onlyEnabled.has(id)))
      : null;
    for (const id of canonicalIdsFor(suiteId, enabled)) {
      if (!seenExpected.has(id)) { seenExpected.add(id); expectedIds.push(id); }
    }
  }
  const occurrences = new Map();
  for (const run of runs) {
    for (const entry of run.result?.results ?? []) {
      if (!entry.canonicalId) continue;
      const current = occurrences.get(entry.canonicalId) ?? { ok: true, count: 0, name: entry.name, suites: new Set() };
      current.ok = current.ok && Boolean(entry.ok);
      current.count += 1;
      current.name = entry.name;
      current.suites.add(run.suiteId);
      occurrences.set(entry.canonicalId, current);
    }
  }
  const entries = expectedIds.map((id) => {
    const occ = occurrences.get(id);
    return { id, ok: Boolean(occ?.ok), missing: !occ, count: occ?.count ?? 0, name: occ?.name ?? null };
  });
  const passed = entries.filter((entry) => entry.ok).length;
  return { passed, failed: entries.length - passed, total: entries.length, entries };
}

async function runSuites(options, selection, startedOverall) {
  const jobs = selection.jobs;
  const jsonMode = options.json;
  const effective = selection.effective;
  if (!options.noBuild) {
    const ok = buildOnce(jsonMode);
    if (!ok) {
      if (jsonMode) process.stdout.write(`${JSON.stringify({ ok: false, phase: 'build', suites: [], canonical: { passed: 0, failed: 0, total: 0 } }, null, 2)}\n`);
      process.exitCode = 1;
      return;
    }
  }
  if (!jsonMode) {
    console.log(`\n▶ loom E2E：${effective.join(', ')}`);
    console.log(`  并发 ${jobs}${jobs === 1 ? '（串行；--jobs 1 或 --update-fixtures 生产者链）' : `（worker pool；默认本机 ${defaultJobs()}，--jobs N 可调）`}；每个套件独立子进程 / userData / temp；套件内 check 串行。`);
    if (jobs > 1 && !options.updateFixtures) {
      console.log(`  LPT 启动顺序：${orderForLaunch(effective, { jobs, serial: options.updateFixtures }).join(' → ')}（输出 / 汇总仍按选择顺序）`);
    }
    if (options.show) console.log('  --show：GRAPHCRAFT_HEADLESS=0，会出现可见 Electron 窗口。');
    if (options.noDocs) console.log('  --no-docs：docs-css 截图写套件 temp，不写 docs/screenshots。');
  }
  const envBase = { ...process.env };
  delete envBase.LOOM_ONLY;
  delete envBase.LOOM_UPDATE_FIXTURES;
  delete envBase.LOOM_SHOW;
  delete envBase.LOOM_NO_DOCS;
  if (options.show) envBase.LOOM_SHOW = '1';
  if (options.noDocs) envBase.LOOM_NO_DOCS = '1';
  if (options.updateFixtures) envBase.LOOM_UPDATE_FIXTURES = '1';
  const tasks = effective.map((suiteId) => ({
    suiteId,
    env: selection.onlyEnabled
      ? { ...envBase, LOOM_ONLY: SUITE_BY_ID.get(suiteId).sectionIds.filter((id) => selection.onlyEnabled.has(id)).join(',') }
      : { ...envBase },
  }));
  // LPT 只决定 worker pool 的启动顺序；tasks / buffered / runs / 输出编号仍按选择顺序（effective 下标）。
  const launchOrder = orderForLaunch(effective, { jobs, serial: options.updateFixtures });
  const indexBySuite = new Map(effective.map((suiteId, index) => [suiteId, index]));
  const launchIndexes = launchOrder.map((suiteId) => indexBySuite.get(suiteId));
  const buffered = new Map();
  let nextToLaunch = 0;
  let nextToFlush = 0;
  let active = 0;
  let completed = 0;
  const runs = [];
  const resultsByIndex = new Array(tasks.length);
  const flush = () => {
    while (nextToFlush < tasks.length && buffered.has(nextToFlush)) {
      const { index, run } = buffered.get(nextToFlush);
      buffered.delete(nextToFlush);
      nextToFlush += 1;
      runs[index] = run;
      if (!jsonMode) {
        console.log(`\n━━━━━━━━ [${index + 1}/${tasks.length}] ${run.suiteId} · exit ${run.exitCode} · ${(run.elapsedMs / 1000).toFixed(1)}s ━━━━━━━━`);
        if (run.stdout) process.stdout.write(run.stdout.endsWith('\n') ? run.stdout : `${run.stdout}\n`);
        if (run.stderr) process.stderr.write(run.stderr.endsWith('\n') ? run.stderr : `${run.stderr}\n`);
        if (!run.result) {
          console.error(`[runner] ${run.suiteId} 未产生 .tmp/loom-smoke/${run.suiteId}/result.json（exit ${run.exitCode}${run.signal ? `, signal ${run.signal}` : ''}）`);
        }
      }
    }
  };
  await new Promise((resolve) => {
    const launchMore = () => {
      while (active < jobs && nextToLaunch < launchIndexes.length) {
        const index = launchIndexes[nextToLaunch];
        const task = tasks[index];
        nextToLaunch += 1;
        active += 1;
        runSuiteProcess(task.suiteId, task.env).then((run) => {
          active -= 1;
          completed += 1;
          resultsByIndex[index] = run;
          buffered.set(index, { index, run });
          flush();
          if (completed === tasks.length) resolve();
          else launchMore();
        });
      }
    };
    launchMore();
  });
  // 所有结果已按选择顺序 flush/进入 runs；若 JSON 模式 runs 同样有值。
  const orderedRuns = resultsByIndex.filter(Boolean);
  const canonical = canonicalAggregate(orderedRuns, effective, selection.onlyEnabled);
  const failedSuites = orderedRuns.filter((run) => run.exitCode !== 0 || !run.result || (run.result.failed ?? 1) > 0).map((run) => run.suiteId);
  const overallOk = failedSuites.length === 0 && canonical.failed === 0;
  const elapsedMs = Date.now() - startedOverall;
  const summary = {
    ok: overallOk,
    elapsedMs,
    jobs,
    jobsSource: options.updateFixtures ? 'forced-serial-producers' : options.jobsExplicit ? '--jobs' : 'default',
    defaultJobs: defaultJobs(),
    built: !options.noBuild,
    show: options.show,
    noDocs: options.noDocs,
    updateFixtures: options.updateFixtures,
    launchOrder,
    only: selection.onlyEnabled ? [...selection.onlyEnabled] : null,
    suites: orderedRuns.map((run) => ({
      id: run.suiteId,
      title: SUITE_BY_ID.get(run.suiteId).title,
      exitCode: run.exitCode,
      elapsedMs: run.elapsedMs,
      passed: run.result?.passed ?? 0,
      failed: run.result?.failed ?? 0,
      total: run.result?.total ?? 0,
      fatalError: run.result?.fatalError ?? (run.result ? null : 'runner: 缺少 result.json'),
    })),
    canonical: {
      passed: canonical.passed, failed: canonical.failed, total: canonical.total,
      explicitTotalAll: TOTAL_EXPLICIT, guardCanonicalId: GUARD_CANONICAL_ID,
      fullMode: effective.length === SUITES.length && !selection.onlyEnabled,
    },
    failedSuites,
    changed: selection.changedReport,
    failures: orderedRuns.flatMap((run) => (run.result?.results ?? []).filter((entry) => !entry.ok).map((entry) => ({
      suiteId: run.suiteId, canonicalId: entry.canonicalId, name: entry.name, detail: entry.detail ?? null,
    }))),
  };
  if (jsonMode) {
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  } else {
    console.log('\n════════════════════════ loom E2E 汇总 ════════════════════════');
    for (const run of orderedRuns) {
      const res = run.result;
      const mark = run.exitCode === 0 && res && res.failed === 0 ? '✓' : '✗';
      console.log(`  ${mark} ${run.suiteId.padEnd(23)} 本套 ${String(res?.passed ?? 0).padStart(2)}/${String(res?.total ?? 0).padEnd(2)}（含本套共享守卫） 失败 ${res?.failed ?? '?'}  ${(run.elapsedMs / 1000).toFixed(1)}s`);
    }
    console.log(`\n  canonical（按 id 去重）：${canonical.passed} 通过 / ${canonical.failed} 失败 / 共 ${canonical.total}`
      + (summary.canonical.fullMode ? `（全量 = 显式 ${TOTAL_EXPLICIT} + 共享渲染守卫 1 = ${TOTAL_CANONICAL}）` : '（部分运行：所选显式 + 共享守卫 1）'));
    console.log(`  套件级并发 ${jobs}${options.updateFixtures ? '（--update-fixtures 强制串行）' : options.jobsExplicit ? '（--jobs）' : `（默认，本机自动 ${defaultJobs()}）`}；总耗时 ${(elapsedMs / 1000).toFixed(1)}s${options.noBuild ? '；--no-build（未构建）' : '；含一次构建'}。`);
    if (failedSuites.length) console.error(`  失败套件：${failedSuites.join(', ')}`); else console.log('  结果：全部通过。');
    if (options.noDocs) console.log('  docs-css：--no-docs，docs/screenshots 未写入。');
  }
  process.exitCode = overallOk ? 0 : 1;
}

async function main() {
  const startedOverall = Date.now();
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error.usage) { usageAndExit(error.message); return; }
    throw error;
  }
  if (options.help) { console.log(USAGE); process.exitCode = 0; return; }
  if (options.selfCheck) { selfCheck(options.json); return; }
  if (options.list) {
    if (options.suites.length || options.all || options.changed || options.only.length || options.updateFixtures) {
      usageError('--list 只读 manifest，不接受套件 / --only / --changed / --update-fixtures 选择参数');
    }
    printList(options.json);
    process.exitCode = 0;
    return;
  }
  const selection = resolveSelection(options, null);
  if (selection.empty) {
    console.log('没有 E2E 关联套件（文档 / 本地缓存类改动）；未构建、未启动 Electron。');
    if (options.json) process.stdout.write(`${JSON.stringify({ ok: true, suites: [], canonical: { passed: 0, failed: 0, total: 0 }, changed: selection.changedReport }, null, 2)}\n`);
    process.exitCode = 0;
    return;
  }
  await runSuites(options, selection, startedOverall);
}

try {
  await main();
} catch (error) {
  if (error.usage) {
    usageAndExit(error.message);
  } else {
    console.error('loom E2E runner 异常：', error);
    process.exitCode = 1;
  }
}
