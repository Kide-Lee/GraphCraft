#!/usr/bin/env node
/**
 * 保存安全性与外部冲突的 Electron 端到端回归（真实应用 + CLI）：
 * 覆盖 A1 关闭窗口前 flush、A2 切换工程前 flush、A6 有待落盘编辑时外部改动不静默覆盖、
 * A7 主进程保存 CAS（外部新内容存在时不覆盖）。
 *
 * 运行：npm run build && node tests/cli-safety.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist-cli', 'graphcraft.mjs');
const tempRoot = path.join(root, '.tmp', 'cli-safety');
const userDataDir = path.join(tempRoot, 'user-data');
const projectPath = path.join(tempRoot, 'project.json');
fs.rmSync(tempRoot, { recursive: true, force: true });
fs.mkdirSync(userDataDir, { recursive: true });
const jiti = createJiti(import.meta.url, { interopDefault: true });
const sample = await jiti.import('../src/loom/sample.ts');
const serialize = await jiti.import('../src/loom/serialize.ts');
const project = sample.createSampleProject();
fs.writeFileSync(projectPath, serialize.serializeProject(project.snapshot, project.view, true));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.GRAPHCRAFT_PROJECT;
env.GRAPHCRAFT_USER_DATA_DIR = userDataDir;
env.GRAPHCRAFT_HEADLESS = '1';

function cliRun(args) {
  // CLI 默认输出已改为人读文本；机器契约用例显式进入 JSON 模式。
  const result = spawnSync(process.execPath, [cli, ...args, '--format', 'json'], { cwd: tempRoot, env, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`CLI ${args.join(' ')} failed: ${result.stderr}`);
  return JSON.parse(result.stdout);
}
cliRun(['field', 'add', '物品', JSON.stringify({ name: '数量', type: 'integer', min: 0, max: 999, step: 1, default: 0 }), '--project', projectPath]);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let app = null;
let page = null;
const results = [];

async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
  } catch (error) {
    results.push({ name, ok: false });
    console.error(`  ✗ ${name}\n      ${error instanceof Error ? error.stack || error.message : String(error)}`);
    if (page) await page.screenshot({ path: path.join(tempRoot, `fail-${results.length}.png`) }).catch(() => undefined);
  }
}

async function waitFor(predicate, description, timeoutMs = 12000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(80);
  }
  throw new Error(`等待超时：${description}${lastError ? `（${lastError.message}）` : ''}`);
}

function readProject() {
  return JSON.parse(fs.readFileSync(projectPath, 'utf8'));
}

async function launchApp(label) {
  app = await electron.launch({ args: [root, '--no-sandbox'], cwd: root, env, timeout: 40000 });
  page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(10000);
  await page.waitForSelector('.app', { timeout: 30000 });
  await page.waitForTimeout(500);
  await app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] });
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
  }, projectPath);
  await page.waitForTimeout(150);
  void label;
}

async function openProjectUI() {
  await page.locator('[aria-label="打开"]').click();
  await waitFor(async () => {
    const p = await page.evaluate(() => {
      const raw = window.localStorage.getItem('recipe-loom:project:v3');
      try { return raw ? JSON.parse(raw).projectPath : null; } catch { return null; }
    });
    return p === projectPath;
  }, '打开工程并记录 projectPath', 15000);
  await page.waitForTimeout(300);
}

async function ensureTypeSidebar(typeName = '物品') {
  const sidebar = page.locator('[data-testid="sidebar"]');
  if ((await sidebar.count()) > 0) {
    const current = await sidebar.first().getAttribute('data-current-type');
    if (current === typeName) return;
    if (await page.locator('[data-testid="rail-back"]').count()) {
      await page.locator('[data-testid="rail-back"]').click();
      await page.waitForTimeout(160);
    }
  }
  if (await page.locator('[data-testid="rail-back"]').count()) {
    await page.locator('[data-testid="rail-back"]').click();
    await page.waitForTimeout(160);
  }
  const rail = page.locator(`[data-testid="rail-kind"][data-rail-kind="${typeName}"]`);
  if ((await rail.count()) > 0) await rail.click();
  await page.locator('[data-testid="sidebar"]').first().waitFor({ timeout: 8000 });
  await waitFor(
    async () => (await page.locator('[data-testid="sidebar"]').first().getAttribute('data-current-type')) === typeName,
    `左栏切到「${typeName}」`,
  );
}

async function openItemSidebarAndSelect(name) {
  await ensureTypeSidebar('物品');
  await page.locator('[data-testid="sidebar-item"] .sidebar-item-main').first().waitFor({ timeout: 8000 });
  const item = name
    ? page.locator(`[data-testid="sidebar-item"][data-element-name="${name}"] .sidebar-item-main`)
    : page.locator('[data-testid="sidebar-item"] .sidebar-item-main').first();
  await item.click();
  const elementName = name ?? (await page.locator('[data-testid="sidebar-item"]').first().getAttribute('data-element-name'));
  await page.locator('[data-testid="inspector-field"][data-field-name="数量"] [data-testid="field-integer"]').waitFor({ timeout: 8000 });
  return elementName;
}

async function setQuantity(value) {
  const input = page.locator('[data-testid="inspector-field"][data-field-name="数量"] [data-testid="field-integer"]');
  await input.fill(String(value));
  await input.press('Enter');
}

async function closeApp() {
  if (!app) return;
  await app.close().catch(() => undefined);
  app = null;
  page = null;
  await sleep(200);
}

let elementName = '铁矿石';

/* ── A1：关闭窗口前 flush（不等 420ms debounce） ───────────── */
await launchApp('A1');
await openProjectUI();
elementName = await openItemSidebarAndSelect('铁矿石');
await check('B9：打开工程后无编辑不自动改写绑定文件（mtime/内容不变）', async () => {
  const before = fs.statSync(projectPath).mtimeMs;
  const beforeText = fs.readFileSync(projectPath, 'utf8');
  await sleep(800);
  assert.equal(fs.statSync(projectPath).mtimeMs, before, '无编辑打开后不应重写绑定文件');
  assert.equal(fs.readFileSync(projectPath, 'utf8'), beforeText);
  return 'mtime 不变';
});

await check('A1：编辑后立即关闭窗口（主进程 close 拦截 flush），编辑不丢失', async () => {
  await setQuantity(11);
  // 不等待防抖，直接从主进程关闭窗口
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.close(); });
  await new Promise((resolve) => {
    const proc = app.process();
    if (proc.exitCode !== null) return resolve();
    proc.once('exit', resolve);
    setTimeout(resolve, 8000);
  });
  await app.close().catch(() => undefined);
  app = null; page = null;
  await sleep(150);
  const disk = readProject();
  assert.equal(disk.types['物品'][elementName]['数量'], 11, '关闭窗口前必须把 debounce 中的编辑落盘');
  return '磁盘值=11';
});

/* ── A2：切换工程前强制保存（新建空白 / 载入示例） ─────────── */
await launchApp('A2');
await openProjectUI();
await openItemSidebarAndSelect('铁矿石');
await check('A2：编辑后立即载入示例工程，旧工程未落盘编辑先保存且不丢失', async () => {
  await setQuantity(22);
  // 立即切换工程（菜单 → 打开示例文件）；不等待防抖
  await page.locator('[aria-label="更多操作"]').click();
  await page.getByRole('menuitem', { name: /打开示例文件/ }).click();
  await waitFor(async () => {
    const toast = page.locator('.toast-message');
    if ((await toast.count()) === 0) return false;
    return (await toast.last().innerText()).includes('已载入示例工程');
  }, '载入示例工程完成', 12000);
  const disk = readProject();
  assert.equal(disk.types['物品'][elementName]['数量'], 22, '切换前必须把旧工程未落盘编辑保存到旧文件');
  // 旧文件之外的新工程为示例（路径已解绑）；重新打开旧工程后应读到 22
  await openProjectUI();
  const reopened = await openItemSidebarAndSelect('铁矿石');
  assert.equal(reopened, '铁矿石');
  const value = await page.locator('[data-testid="inspector-field"][data-field-name="数量"] [data-testid="field-integer"]').inputValue();
  assert.equal(value, '22');
  return '旧文件值=22';
});

/* ── A7：主进程保存 CAS（外部新内容未被观察时不覆盖） ──────── */
await check('A7：外部写入新内容后立即调用 save，CAS 拒绝覆盖返回 EXTERNAL_CONFLICT', async () => {
  const external = readProject();
  external.types['物品'][elementName]['数量'] = 88;
  external.types['物品']['外部新元素'] = { ...external.types['物品'][elementName], 数量: 5 };
  const externalText = JSON.stringify(external, null, 2);
  const tmp = `${projectPath}.ext-${Date.now()}.tmp`;
  fs.writeFileSync(tmp, externalText);
  fs.renameSync(tmp, projectPath);
  // 立即从渲染层直接调用 save（绕过 UI 自动保存）尝试写入不同内容；此时主进程尚未观察外部新 hash。
  const ours = JSON.parse(externalText);
  ours.types['物品'][elementName]['数量'] = 33;
  const result = await page.evaluate(async (text) => {
    const bytes = new TextEncoder().encode(text);
    return window.graphCraft.project.save(bytes, undefined);
  }, JSON.stringify(ours, null, 2));
  assert.equal(result.ok, false, `CAS 应拒绝覆盖外部新内容，实际 ${JSON.stringify(result)}`);
  assert.equal(result.error, 'EXTERNAL_CONFLICT');
  assert.equal(result.conflict, true);
  // 外部内容必须仍在磁盘上
  const disk = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
  assert.equal(disk.types['物品'][elementName]['数量'], 88);
  assert.ok(disk.types['物品']['外部新元素']);
  // 等待 watcher 通知并按外部版本同步到 UI
  await waitFor(async () => {
    const toast = page.locator('.toast-message');
    if ((await toast.count()) === 0) return false;
    const texts = await toast.allInnerTexts();
    return texts.some((t) => t.includes('已同步外部文件改动') || t.includes('外部文件已变化'));
  }, '外部内容同步提示', 12000).catch(() => undefined);
  await page.waitForTimeout(400);
  const onDisk = readProject();
  assert.equal(onDisk.types['物品'][elementName]['数量'], 88, '应用不得把外部 88 覆盖回旧值');
  return 'CAS 返回 EXTERNAL_CONFLICT，磁盘保持外部内容';
});

/* ── A6：有待落盘 UI 编辑时外部合法改动：不静默覆盖，载入外部版本 + 可撤销恢复 ── */
await check('A6：有待落盘编辑时外部写入合法改动 → 停止自动保存覆盖，载入外部版本并给出可撤销路径', async () => {
  // 重新打开工程拿到干净绑定（外部元素已在磁盘）
  await page.locator('[aria-label="打开"]').click().catch(() => undefined);
  await page.waitForTimeout(500);
  // 用 UI 选择元素并修改（debounce 中）
  await ensureTypeSidebar('物品');
  await page.locator(`[data-testid="sidebar-item"][data-element-name="${elementName}"] .sidebar-item-main`).click();
  await setQuantity(42);
  // 立即外部写入合法内容（77 + 外部新元素2）
  const external = readProject();
  external.types['物品'][elementName]['数量'] = 77;
  external.types['物品']['外部新元素2'] = { ...external.types['物品'][elementName], 数量: 6 };
  const tmp = `${projectPath}.ext2-${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(external, null, 2));
  fs.renameSync(tmp, projectPath);
  const toast = await waitFor(async () => {
    const loc = page.locator('.toast-message');
    if ((await loc.count()) === 0) return false;
    const texts = await loc.allInnerTexts();
    return texts.find((t) => t.includes('外部文件已变化，已载入外部版本')) ?? null;
  }, '外部冲突提示（Ctrl+Z 可恢复）', 12000);
  assert.ok(toast.includes('Ctrl+Z'), '提示应说明用户修改可恢复');
  await page.waitForTimeout(700);
  const disk = JSON.parse(fs.readFileSync(projectPath, 'utf8'));
  assert.equal(disk.types['物品'][elementName]['数量'], 77, '不得用待落盘编辑 42 静默覆盖外部 77');
  assert.ok(disk.types['物品']['外部新元素2']);
  // 用户改动保留在撤销历史：Ctrl+Z 可恢复为 42
  await page.locator('[data-testid="sidebar-item"][data-element-name="铁矿石"] .sidebar-item-main').click().catch(() => undefined);
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(400);
  const list = cliRun(['element', 'list', '物品', '--project', projectPath]);
  const restored = list.data.elements.find((item) => item.name === elementName);
  assert.equal(restored?.values?.['数量'], 42, 'Ctrl+Z 应恢复冲突前的用户编辑 42');
  // 撤销后的恢复值随后续自动保存落盘（F8：确认 Ctrl+Z 恢复后磁盘也更新为 42）
  await waitFor(() => readProject().types['物品'][elementName]['数量'] === 42, 'Ctrl+Z 恢复的 42 落盘', 6000);
  return '外部 77 保留，Ctrl+Z 恢复 42 且落盘';
});

await closeApp();
const failed = results.filter((item) => !item.ok);
console.log(`\nCLI 保存安全性测试：${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) {
  console.error('失败记录：', failed.map((item) => item.name).join(' / '));
  process.exitCode = 1;
}
