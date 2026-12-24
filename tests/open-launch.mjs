#!/usr/bin/env node
/**
 * Electron 端到端回归：启动参数 / 第二实例打开工程（修复「无论打开什么都打开示例」）。
 *
 * 真实 Electron + Playwright，隔离 GRAPHCRAFT_USER_DATA_DIR / GRAPHCRAFT_HEADLESS=1：
 * 1. 先在应用内打开示例文件并保存本地存档（上次停在示例：projectPath=null）；
 * 2. 退出后以 `electron <appRoot> alpha.json` 启动 → 自动打开 alpha（非示例），标题 / localStorage / projectPath 正确；
 * 3. 运行中再启动第二实例 `electron <appRoot> beta.json` → 原窗口切到 beta，窗口数仍为 1；
 * 4. 运行中带 alpha.json 再启动第二实例 → 原窗口切回 alpha；
 * 5. 第二实例传入非法 JSON 启动文件 → 提示打开失败、保持 alpha 与旧绑定不被破坏；
 * 6. 关闭后不带参数重启 → 恢复上次的 alpha。
 *
 * 运行前需 `npm run build`。结束后清理子进程、userData 与临时工程文件。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createJiti } from 'jiti';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const electronBinary = require('electron');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const jiti = createJiti(import.meta.url);
const documentMod = await jiti.import('../src/loom/document.ts');
const serializeMod = await jiti.import('../src/loom/serialize.ts');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, description, timeoutMs = 15000, intervalMs = 120) {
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

function toPosix(value) {
  return String(value ?? '').replace(/\\/g, '/');
}
function samePath(actual, expected) {
  return typeof actual === 'string' && toPosix(actual).toLowerCase() === toPosix(expected).toLowerCase();
}

function readAuthorizedPaths() {
  const authFile = path.join(userDataDir, 'runtime', 'authorized-files.json');
  const raw = JSON.parse(fs.readFileSync(authFile, 'utf8'));
  return Array.isArray(raw.paths) ? raw.paths.map((item) => path.resolve(String(item))) : [];
}
function authorizedHas(target) {
  return readAuthorizedPaths().some((item) => samePath(item, target));
}

function buildProject({ docName, sheetName, typeName, elementName, value }) {
  const blank = serializeMod.createBlankProject();
  let snapshot = blank.snapshot;
  const view = structuredClone(blank.view);
  const sheetId = snapshot.layout.sheets[0].id;
  snapshot = documentMod.renameSheet(snapshot, sheetId, sheetName);
  snapshot = documentMod.createEnumType(snapshot, {
    name: typeName,
    primary: false,
    cardFields: ['说明', '数量'],
    fields: [
      { name: '说明', type: 'string', multiline: false, default: '' },
      { name: '数量', type: 'integer', step: 1, default: 1 },
    ],
  }).state;
  snapshot = documentMod.addElement(snapshot, typeName, elementName).state;
  snapshot = documentMod.setFieldValue(snapshot, { type: typeName, name: elementName }, '说明', `来自 ${docName}`).state;
  snapshot = documentMod.setFieldValue(snapshot, { type: typeName, name: elementName }, '数量', value).state;
  snapshot = documentMod.setElementVisible(snapshot, sheetId, { type: typeName, name: elementName }, true, { x: 180, y: 160 }).state;
  snapshot = { ...snapshot, doc: { ...snapshot.doc, name: docName } };
  return { snapshot, view };
}

fs.mkdirSync(path.join(root, '.tmp'), { recursive: true });
const tempDir = fs.mkdtempSync(path.join(root, '.tmp', 'open-launch-'));
const userDataDir = path.join(tempDir, 'user-data');
const alphaPath = path.join(tempDir, 'alpha.json');
const betaPath = path.join(tempDir, 'beta.json');
const brokenPath = path.join(tempDir, 'broken.json');
// 显式构造并写出，避免依赖对象键顺序。
{
  const alpha = buildProject({ docName: 'Alpha 计划', sheetName: 'Alpha 页', typeName: '甲型', elementName: '甲一', value: 11 });
  fs.writeFileSync(alphaPath, serializeMod.serializeProject(alpha.snapshot, alpha.view, true));
  const beta = buildProject({ docName: 'Beta 蓝图', sheetName: 'Beta 页', typeName: '乙型', elementName: '乙一', value: 22 });
  fs.writeFileSync(betaPath, serializeMod.serializeProject(beta.snapshot, beta.view, true));
  fs.writeFileSync(brokenPath, '{"name":"坏工程", 这不是合法 JSON');
}

const ALPHA = { filePath: alphaPath, docName: 'Alpha 计划', sheetName: 'Alpha 页', typeName: '甲型', elementName: '甲一', otherType: '乙型', value: 11 };
const BETA = { filePath: betaPath, docName: 'Beta 蓝图', sheetName: 'Beta 页', typeName: '乙型', elementName: '乙一', otherType: '甲型', value: 22 };

const activeChildren = new Set();
const results = [];
const pageErrors = [];
let app = null;
let page = null;
let currentStage = '启动';

function envForApp() {
  const env = { ...process.env, GRAPHCRAFT_USER_DATA_DIR: userDataDir, GRAPHCRAFT_HEADLESS: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

async function launchMain(extraArgs = []) {
  const launched = await electron.launch({
    args: [root, '--no-sandbox', ...extraArgs],
    cwd: root,
    env: envForApp(),
    timeout: 40000,
  });
  const win = await launched.firstWindow({ timeout: 30000 });
  win.setDefaultTimeout(10000);
  win.on('pageerror', (error) => {
    pageErrors.push(error.message);
    console.error('[pageerror]', error.message);
  });
  win.on('console', (message) => {
    if (message.type() === 'error') console.error('[console.error]', message.text());
  });
  await win.waitForSelector('.topbar', { timeout: 30000 });
  await sleep(700);
  return { app: launched, page: win };
}

async function snapshotState(targetPage) {
  return targetPage.evaluate(() => {
    const raw = localStorage.getItem('recipe-loom:project:v3');
    let record = null;
    try {
      record = raw ? JSON.parse(raw) : null;
    } catch {
      record = null;
    }
    const file = record && record.file && typeof record.file === 'object' ? record.file : null;
    const sheets = file && file.editor && Array.isArray(file.editor.sheets) ? file.editor.sheets : [];
    return {
      title: document.querySelector('.project-name-text')?.textContent?.trim() ?? '',
      fileName: file?.name ?? null,
      projectPath: record?.projectPath ?? null,
      typeKeys: file && file.types && typeof file.types === 'object' ? Object.keys(file.types) : [],
      sheetNames: sheets.map((sheet) => sheet?.name ?? ''),
      types: file && file.types && typeof file.types === 'object' ? file.types : {},
      hasSampleRecipe: Boolean(file?.types?.['配方']?.['铁矿开采']),
    };
  });
}

async function waitForProject(expected, timeoutMs = 18000) {
  let last = null;
  await waitFor(async () => {
    last = await snapshotState(page);
    if (!last || last.title !== expected.docName || last.fileName !== expected.docName) return false;
    if (!samePath(last.projectPath, expected.filePath)) return false;
    if (!last.typeKeys.includes(expected.typeName)) return false;
    if (last.typeKeys.includes(expected.otherType)) return false;
    if (!last.sheetNames.includes(expected.sheetName)) return false;
    const element = last.types?.[expected.typeName]?.[expected.elementName];
    const note = element?.['说明'];
    const noteOk =
      note === `来自 ${expected.docName}` ||
      (note && typeof note === 'object' && note['zh-CN'] === `来自 ${expected.docName}`);
    return Boolean(element && noteOk && element['数量'] === expected.value);
  }, `打开 ${expected.docName}（${path.basename(expected.filePath)}）`, timeoutMs);
  return last;
}

async function windowCount() {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
}

async function runSecondInstance(filePath) {
  const child = spawn(electronBinary, [root, '--no-sandbox', filePath], {
    cwd: root,
    env: envForApp(),
    stdio: 'ignore',
    windowsHide: true,
  });
  activeChildren.add(child);
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* 忽略 */ }
        reject(new Error(`第二实例未在 20s 内退出：${path.basename(filePath)}`));
      }, 20000);
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  } finally {
    activeChildren.delete(child);
  }
}

async function toastIncludes(text, description, timeoutMs = 9000) {
  await waitFor(async () => {
    const messages = await page.locator('.toast-message').allTextContents();
    return messages.some((message) => message.includes(text));
  }, description, timeoutMs, 100);
}

try {
  /* 0. 准备：无启动文件启动，在应用内打开示例文件（模拟上次停在示例、projectPath=null）。 */
  currentStage = '预置「上次打开示例文件」状态';
  ({ app, page } = await launchMain([]));
  await page.locator('[aria-label="更多操作"]').click();
  await page.locator('.topbar-menu-from-left').waitFor({ timeout: 5000 });
  const menuOpen = page.getByRole('menuitem', { name: /打开工程文件…/ });
  assert.equal(await menuOpen.count(), 1, 'More 菜单应有一个「打开工程文件…」菜单项');
  assert.equal(await page.locator('[data-testid="menu-open-project"]').count(), 1);
  assert.equal((await menuOpen.first().textContent())?.includes('打开工程文件…'), true);
  // 保留并实际走「打开示例文件」旧入口。
  await page.getByRole('menuitem', { name: /打开示例文件/ }).click();
  await waitFor(async () => {
    const state = await snapshotState(page);
    return state.projectPath === null && state.hasSampleRecipe === true;
  }, '应用内打开示例并写入本地存档（projectPath=null）', 12000);
  await page.waitForTimeout(900); // 等自动保存/localStorage 稳定
  results.push({ name: '预置：应用内打开示例文件（projectPath=null）', ok: true });
  console.log('  ✓ 预置：应用内打开示例文件（projectPath=null），More 菜单含「打开工程文件…」');
  await app.close();
  app = null;
  page = null;
  await sleep(600);

  /* 1. 带启动文件 alpha.json 启动：修复前会打开恢复的示例；修复后应打开 alpha。 */
  currentStage = '启动参数 alpha.json';
  ({ app, page } = await launchMain([alphaPath]));
  const alphaState = await waitForProject(ALPHA);
  assert.equal(await windowCount(), 1);
  assert.equal(await page.locator('[data-element-type="甲型"][data-element-name="甲一"]').count() > 0, true, '画布应显示 alpha 的自定义卡片');
  assert.equal(alphaState.hasSampleRecipe, false, '不应仍是示例工程');
  assert.equal(authorizedHas(alphaPath), true, '合法启动参数提交成功后授权列表应包含 alpha');
  results.push({ name: '启动参数打开 alpha（覆盖上次示例存档）', ok: true });
  console.log(`  ✓ 启动参数打开 alpha：title=${alphaState.title} projectPath=${alphaState.projectPath}`);

  /* 2. 运行中第二实例带 beta.json：原窗口切到 beta，不新开窗口。 */
  currentStage = '第二实例 beta.json';
  const firstWindowHandle = page;
  await runSecondInstance(betaPath);
  const betaState = await waitForProject(BETA);
  assert.equal(page.isClosed(), false, '第二实例后原窗口应保持打开');
  assert.equal(firstWindowHandle === page, true);
  assert.equal(await windowCount(), 1, '第二实例不应新开窗口');
  assert.equal(betaState.hasSampleRecipe, false);
  assert.equal(authorizedHas(betaPath), true, '合法第二实例提交后授权列表应包含 beta');
  results.push({ name: '第二实例 beta 在原窗口切换并保持单窗口', ok: true });
  console.log(`  ✓ 第二实例 beta：原窗口切到 title=${betaState.title} projectPath=${betaState.projectPath}，窗口数=1`);

  /* 3. 再次第二实例带 alpha.json：按序回到 alpha。 */
  currentStage = '第二实例 alpha.json';
  await runSecondInstance(alphaPath);
  const alphaAgain = await waitForProject(ALPHA);
  assert.equal(await windowCount(), 1);
  results.push({ name: '第二实例 alpha 切回 alpha', ok: true });
  console.log(`  ✓ 第二实例 alpha：title=${alphaAgain.title} projectPath=${alphaAgain.projectPath}`);

  /* 4. 第二实例传入非法 JSON 工程：提示打开失败，保持当前 alpha 与旧绑定不被破坏。 */
  currentStage = '第二实例 broken.json（非法内容）';
  await runSecondInstance(brokenPath);
  await toastIncludes('打开失败', '非法启动文件应提示打开失败');
  await sleep(500);
  const afterBroken = await snapshotState(page);
  assert.equal(afterBroken.title, ALPHA.docName, '非法启动文件失败后应保持当前 alpha');
  assert.equal(afterBroken.fileName, ALPHA.docName);
  assert.equal(samePath(afterBroken.projectPath, alphaPath), true, '非法启动文件失败后 projectPath 应仍为 alpha');
  assert.equal(afterBroken.types?.['甲型']?.['甲一']?.['数量'], ALPHA.value);
  assert.equal(await windowCount(), 1);
  const authAfterBroken = readAuthorizedPaths();
  assert.equal(
    authAfterBroken.some((item) => samePath(item, brokenPath)),
    false,
    `非法启动文件 broken.json 不得写入 authorized-files.json：${JSON.stringify(authAfterBroken)}`,
  );
  assert.equal(
    authAfterBroken.every((item) => samePath(item, alphaPath) || samePath(item, betaPath)),
    true,
    `授权列表不应带出其他不相关路径：${JSON.stringify(authAfterBroken)}`,
  );
  assert.equal(authAfterBroken.some((item) => samePath(item, alphaPath)), true);
  assert.equal(authAfterBroken.some((item) => samePath(item, betaPath)), true);
  results.push({ name: '非法启动文件失败提示且保持当前工程/绑定', ok: true });
  console.log(`  ✓ 非法启动 JSON：提示打开失败，当前 alpha / projectPath 保持不变；authorized-files 仅含合法路径 ${JSON.stringify(authAfterBroken.map((item) => path.basename(item)))}`);

  /* 5. 关闭后不带参数重启：从本地存档恢复上次的 alpha，而不是示例。 */
  currentStage = '无参数重启恢复 alpha';
  await app.close();
  app = null;
  page = null;
  await sleep(600);
  ({ app, page } = await launchMain([]));
  const restored = await waitForProject(ALPHA);
  assert.equal(await windowCount(), 1);
  results.push({ name: '无参数重启恢复上次 alpha', ok: true });
  console.log(`  ✓ 无参数重启恢复：title=${restored.title} projectPath=${restored.projectPath}`);

  currentStage = '页面运行期间无未捕获异常';
  assert.deepEqual(pageErrors, [], `渲染层出现未捕获异常：${pageErrors.join(' | ')}`);
  results.push({ name: '页面运行期间无未捕获异常', ok: true });
  console.log('  ✓ 页面运行期间无未捕获异常');
} catch (error) {
  console.error(`\n  ✗ [${currentStage}] ${error?.stack || error}`);
  results.push({ name: currentStage, ok: false });
} finally {
  if (app) {
    await app.close().catch(() => undefined);
    app = null;
    page = null;
  }
  for (const child of activeChildren) {
    try { child.kill(); } catch { /* 忽略 */ }
  }
  activeChildren.clear();
  await sleep(300);
  fs.rmSync(tempDir, { recursive: true, force: true });
}

const failed = results.filter((entry) => !entry.ok);
console.log(`\nopen-launch: ${results.length - failed.length} 通过 / ${failed.length} 失败 / 共 ${results.length}`);
if (failed.length > 0) {
  console.error('失败项：' + failed.map((entry) => entry.name).join('; '));
  process.exit(1);
}
