#!/usr/bin/env node
/**
 * GraphCraft 增量端到端回归：关闭应用后不残留 <file>.graphcraft.lock / .tmp，且最后的编辑已落盘。
 *
 * 背景：窗口关闭握手完成后页面卸载又无条件 saveNow，will-quit 不等待在途保存也不释放锁。
 * 本脚本用真实 Electron + 真实关闭按钮验证两条路径：
 *   1) immediate-edit：真实 UI 编辑（Ctrl+D 复制卡片）后不等 420ms autosave 防抖，立即点击关闭；
 *   2) idle-close：真实 UI 编辑，等 autosave 落盘并空闲后再关闭。
 * 断言：主进程完全退出、工程文件包含编辑、工程目录无 .graphcraft.lock 与 .tmp。
 *
 * 用法（独立脚本，不注册进 loom E2E manifest，不随 --all 运行）：
 *   node tests/e2e/loom/suites/close-lock.mjs [--no-build] [--keep]
 *   CLOSE_LOCK_TMP=<dir> 可指定临时根（默认 os.tmpdir()/graphcraft-close-lock-e2e）。
 *
 * 说明：主进程固定从 appRoot/dist 加载渲染层。部分受限沙箱中仓库 dist/ 与 node_modules/ 不可写，
 * 因此脚本默认用 Vite 把当前渲染层构建到系统临时目录（--configLoader native 避免写 node_modules/.vite-temp），
 * 并把当前工作树的 electron/ 源码与 package.json 复制到临时 app 目录，再用真实 Electron 启动。
 * 这样验证的是当前工作树的 electron 修复 + 当前 src 构建，不依赖仓库里可能过期的 dist；不写仓库业务目录。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createContext } from '../harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const ARGS = new Set(process.argv.slice(2));
const NO_BUILD = ARGS.has('--no-build');
const KEEP = ARGS.has('--keep');
const TMP_ROOT = process.env.CLOSE_LOCK_TMP || path.join(os.tmpdir(), 'graphcraft-close-lock-e2e');
const CTX_TMP = path.join(TMP_ROOT, 'ctx');
const APP_DIR = path.join(TMP_ROOT, 'app');
const PROJECTS_DIR = path.join(TMP_ROOT, 'projects');

function tail(text, lines = 30) {
  return String(text || '').split(/\r?\n/).slice(-lines).join('\n');
}

function prepareTempApp() {
  const viteBin = path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!NO_BUILD) {
    fs.rmSync(APP_DIR, { recursive: true, force: true });
    // stdio 'inherit'：某些 Windows 受限沙箱禁止 child_process 用 pipe 捕获子进程输出（spawn EPERM）。
    const built = spawnSync(
      process.execPath,
      [viteBin, 'build', '--configLoader', 'native', '--outDir', path.join(APP_DIR, 'dist'), '--emptyOutDir'],
      { cwd: REPO_ROOT, stdio: 'inherit', timeout: 180000 },
    );
    if (built.error || built.status !== 0) {
      throw new Error(`渲染层构建失败（exit ${built.status}${built.signal ? `, signal ${built.signal}` : ''}${built.error ? `, error ${built.error.message}` : ''}）`);
    }
  }
  assert.ok(fs.existsSync(path.join(APP_DIR, 'dist', 'index.html')), '临时 app 缺少 dist/index.html（需要先构建，去掉 --no-build）');
  // 主进程只使用 Electron 内置模块与本地 cjs，不需要 node_modules。
  fs.cpSync(path.join(REPO_ROOT, 'electron'), path.join(APP_DIR, 'electron'), { recursive: true });
  fs.copyFileSync(path.join(REPO_ROOT, 'package.json'), path.join(APP_DIR, 'package.json'));
  const icon = path.join(REPO_ROOT, 'build', 'icon.png');
  if (fs.existsSync(icon)) {
    fs.mkdirSync(path.join(APP_DIR, 'build'), { recursive: true });
    fs.copyFileSync(icon, path.join(APP_DIR, 'build', 'icon.png'));
  }
  // 确认临时 app 用的是当前工作树的修复源码，而不是缓存/旧副本。
  for (const name of ['main.cjs', 'projectFile.cjs', 'preload.cjs']) {
    const live = fs.readFileSync(path.join(REPO_ROOT, 'electron', name));
    const copy = fs.readFileSync(path.join(APP_DIR, 'electron', name));
    assert.ok(live.equals(copy), `临时 app 的 electron/${name} 与工作树不一致`);
  }
}

const ctx = createContext({ id: 'close-lock', docs: false, sections: [] });
ctx.tempRoot = CTX_TMP;
ctx.shotsDir = path.join(TMP_ROOT, 'shots');
ctx.seedDir = path.join(TMP_ROOT, 'seed');
ctx.userDataDir = path.join(TMP_ROOT, 'user-data');
ctx.assetsDir = path.join(TMP_ROOT, 'assets');
ctx.exportGraftPath = path.join(TMP_ROOT, 'export-v2.graft');
ctx.exportJsonPath = path.join(TMP_ROOT, 'export-v2.json');
ctx.exportPngPath = path.join(TMP_ROOT, 'export-v2.png');

async function waitAutosaveIdle(description, timeoutMs = 8000) {
  await ctx.waitFor(
    async () => {
      const className = await ctx.page.locator('.save-state').getAttribute('class').catch(() => null);
      return Boolean(className && className.split(/\s+/).includes('save-saved'));
    },
    description,
    timeoutMs,
    50,
  );
}

function readDiskRecipeNames(projectPath) {
  try {
    const onDisk = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
    return new Set(Object.keys(onDisk.types?.['配方'] ?? {}));
  } catch {
    return null;
  }
}

function listResidue(projectDir) {
  const files = fs.readdirSync(projectDir);
  return {
    files,
    locks: files.filter((name) => name.endsWith('.graphcraft.lock')),
    tmps: files.filter((name) => name.endsWith('.tmp')),
  };
}

async function closeAndWaitExit(label) {
  const app = ctx.app;
  assert.ok(app, 'Electron app 不存在');
  const proc = app.process();
  const closed = new Promise((resolve) => app.once('close', () => resolve({ via: 'app-close' })));
  const exited = new Promise((resolve) => {
    if (proc.exitCode !== null) resolve({ code: proc.exitCode, signal: proc.signalCode ?? null });
    else proc.once('exit', (code, signal) => resolve({ code, signal }));
  });
  const closeButton = ctx.page.locator('.window-controls [aria-label="关闭"]');
  await closeButton.waitFor({ state: 'visible', timeout: 5000 });
  const clickedAt = Date.now();
  await closeButton.click();
  const first = await Promise.race([
    closed,
    exited.then((result) => ({ via: 'process-exit', ...result })),
    new Promise((resolve) => setTimeout(() => resolve({ via: 'timeout-closed' }), 45000)),
  ]);
  if (first.via === 'timeout-closed') {
    try { proc.kill(); } catch { /* 忽略 */ }
    try { await app.close(); } catch { /* 忽略 */ }
    ctx.app = null;
    ctx.page = null;
    throw new Error(`[${label}] 点击关闭后 45s 内应用未退出（关闭握手可能被保存失败弹窗或挂起阻塞）。\n主进程日志尾部：\n${tail(ctx.appLogs)}`);
  }
  let exitResult;
  if (first.via === 'process-exit') {
    exitResult = { code: first.code, signal: first.signal };
  } else {
    exitResult = await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 15000)),
    ]);
    if (exitResult.timeout) {
      try { proc.kill(); } catch { /* 忽略 */ }
      ctx.app = null;
      ctx.page = null;
      throw new Error(`[${label}] 应用 close 事件已触发，但 Electron 进程 15s 内未完全退出。\n主进程日志尾部：\n${tail(ctx.appLogs)}`);
    }
  }
  ctx.app = null;
  ctx.page = null;
  return { clickedAt, exitCode: exitResult.code, exitSignal: exitResult.signal };
}

async function runScene(scene, mode) {
  const projectDir = path.join(PROJECTS_DIR, scene);
  fs.rmSync(projectDir, { recursive: true, force: true });
  fs.mkdirSync(projectDir, { recursive: true });
  const projectPath = path.join(projectDir, `${scene}.graft`);
  fs.copyFileSync(ctx.seedPath, projectPath);
  const before = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
  const beforeNames = new Set(Object.keys(before.types['配方'] ?? {}));
  assert.ok(beforeNames.has('铜矿开采'), '种子应包含 配方/铜矿开采 卡片');

  const userDataDir = path.join(TMP_ROOT, `user-data-${scene}`);
  fs.rmSync(userDataDir, { recursive: true, force: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  ctx.userDataDir = userDataDir;

  console.log(`\n▶ [${scene}] mode=${mode} · 工程 ${projectPath}`);
  // 用真实 Electron 启动“当前 electron 修复源码 + 当前渲染层构建”的临时 app。
  ctx.root = APP_DIR;
  try {
    await ctx.launchApp(scene);
  } finally {
    ctx.root = REPO_ROOT;
  }
  await ctx.waitForAppReady();
  await ctx.openProjectFromDialog(projectPath, `打开 ${scene}.graft 预置工程`);
  await ctx.switchSheet('配方图');
  await ctx.collapseSidebar();
  await waitAutosaveIdle('打开工程后 autosave 空闲');
  const record = await ctx.storedRecord();
  const normalize = (value) => path.resolve(String(value ?? '')).replaceAll('\\', '/').toLowerCase();
  assert.equal(normalize(record?.projectPath), normalize(projectPath), '打开后工程应已绑定到展示层');
  const baselineResidue = listResidue(projectDir);
  assert.deepEqual(baselineResidue.locks, [], '打开并空闲后工程目录不应有锁残留（基线）');
  assert.deepEqual(baselineResidue.tmps, [], '打开并空闲后工程目录不应有 .tmp（基线）');

  const card = ctx.card('配方', '铜矿开采');
  await card.waitFor({ state: 'visible', timeout: 8000 });
  await card.click();
  await ctx.page.keyboard.press('Control+d');
  const editedAt = Date.now();

  if (mode === 'idle') {
    await ctx.waitFor(
      () => {
        const names = readDiskRecipeNames(projectPath);
        return Boolean(names && names.size === beforeNames.size + 1);
      },
      '编辑后 autosave 写入磁盘',
      8000,
      50,
    );
    await waitAutosaveIdle('编辑后 autosave 进入 saved 并空闲');
    await ctx.sleep(300); // 再越过 420ms 防抖窗口，确认无待触发定时器
  }

  const close = await closeAndWaitExit(scene);
  const editToCloseMs = close.clickedAt - editedAt;
  console.log(`  · 编辑→点击关闭按钮耗时 ≈${editToCloseMs}ms（autosave 防抖 420ms）；退出码 ${close.exitCode}${close.exitSignal ? ` signal ${close.exitSignal}` : ''}`);

  // 进程退出后再检查磁盘。
  const residue = listResidue(projectDir);
  assert.equal(
    fs.existsSync(`${projectPath}.graphcraft.lock`),
    false,
    `关闭后不应残留 ${path.basename(projectPath)}.graphcraft.lock；目录内容：${JSON.stringify(residue.files)}`,
  );
  assert.deepEqual(residue.locks, [], `关闭后工程目录不应有 *.graphcraft.lock；目录内容：${JSON.stringify(residue.files)}`);
  assert.deepEqual(residue.tmps, [], `关闭后工程目录不应有 *.tmp；目录内容：${JSON.stringify(residue.files)}`);

  const disk = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
  const afterNames = Object.keys(disk.types['配方'] ?? {});
  const added = afterNames.filter((name) => !beforeNames.has(name));
  assert.equal(added.length, 1, `关闭前最后一次编辑应已落盘：期望新增 1 个配方元素，实际新增 ${JSON.stringify(added)}（元素数 ${beforeNames.size}→${afterNames.length}）`);
  assert.equal(afterNames.length, beforeNames.size + 1, '磁盘工程应恰好多出被复制的配方元素');
  assert.equal(close.exitCode, 0, `应用应正常退出（退出码 0），实际 ${close.exitCode}`);
  if (mode === 'immediate' && editToCloseMs >= 420) {
    console.warn(`  ⚠ 编辑→关闭耗时 ${editToCloseMs}ms 已超过 420ms 防抖窗口，本轮“立即关闭”场景严格性下降`);
  }
  console.log(`  ✓ [${scene}] 编辑元素 ${JSON.stringify(added[0])} 已写入磁盘；工程目录仅有 ${JSON.stringify(residue.files)}；无 .graphcraft.lock / .tmp`);
  return { scene, mode, editToCloseMs, exitCode: close.exitCode, added, files: residue.files };
}

let failure = null;
let summaries = [];
try {
  // 需要构建时清空临时根；--no-build 复用 TMP_ROOT 下已有 app/dist。ctx.prepare 只清 CTX_TMP 子目录。
  if (!NO_BUILD) fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  ctx.prepare();
  prepareTempApp();
  ctx.seedPath = ctx.materializeFixture('after-09-refs.json');
  console.log(`临时 app（真实 Electron appRoot）：${APP_DIR}`);
  console.log(`临时工程/用户数据根：${TMP_ROOT}（不写仓库业务目录）`);

  summaries.push(await runScene('immediate-edit-close', 'immediate'));
  summaries.push(await runScene('idle-close', 'idle'));
} catch (error) {
  failure = error;
  console.error('\n✗ 关闭锁回归验证失败：', error?.stack || error);
  if (ctx.appLogs?.trim()) console.error(`\n主进程日志尾部：\n${tail(ctx.appLogs, 40)}`);
} finally {
  if (ctx.app) {
    try { await ctx.closeApp(); } catch { /* 忽略 */ }
  }
}

if (failure) {
  console.error(`\n失败现场保留：${TMP_ROOT}`);
  process.exitCode = 1;
} else {
  console.log('\n════════ 关闭锁回归场景汇总 ════════');
  for (const item of summaries) {
    console.log(`  ✓ ${item.scene} (${item.mode})：编辑→关闭 ${item.editToCloseMs}ms；退出码 ${item.exitCode}；新增 ${JSON.stringify(item.added)}；目录 ${JSON.stringify(item.files)}`);
  }
  console.log('  两条路径均通过：编辑已保存、主进程正常退出、无 .graphcraft.lock / .tmp 残留。');
  if (KEEP) console.log(`  临时目录保留：${TMP_ROOT}`);
  else {
    try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
  }
}