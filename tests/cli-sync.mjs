#!/usr/bin/env node
/**
 * GraphCraft CLI ↔ 真实 Electron 应用同步端到端测试。
 *
 * 覆盖：
 * - 本地 socket/管道端点权限、token 拒绝、命令白名单、绑定路径限制；
 * - CLI 写元素/字段/值 → UI 实时出现且先落盘再返回新 rev；
 * - UI 改动 → CLI 立即读到；交错操作两边不丢；
 * - CLI 写入进入撤销历史（Ctrl+Z 可回退）；拖拽 transient 与 CLI 写入并发等待不丢数据；
 * - 应用打开时外部直接改文件：合法同步并提示、非法忽略并提示且不覆盖文件；
 * - 应用关闭后 CLI 文件模式修改 → 重启应用加载最新内容；打开别的文件时 CLI 走文件模式。
 *
 * 运行：npm run build && node tests/cli-sync.mjs
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'dist-cli', 'graphcraft.mjs');
const tempRoot = path.join(root, '.tmp', 'cli-sync');
const userDataDir = path.join(tempRoot, 'user-data');
const projectPath = path.join(tempRoot, 'sync-project.json');
const otherProjectPath = path.join(tempRoot, 'other-project.json');
const runtimeDir = path.join(userDataDir, 'runtime');
const endpointFile = path.join(runtimeDir, 'cli-endpoint.json');

fs.rmSync(tempRoot, { recursive: true, force: true });
fs.mkdirSync(userDataDir, { recursive: true });
assert.ok(fs.existsSync(cli), `找不到 CLI 产物 ${cli}，请先运行 npm run build`);

const results = [];
let app = null;
let page = null;
let appLogs = '';
let rendererErrors = [];
let failureSeq = 0;

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  if (ok) console.log(`  ✓ ${name}${detail ? ` — ${detail}` : ''}`);
  else console.error(`  ✗ ${name}${detail ? `\n      ${String(detail).replace(/\n/g, '\n      ')}` : ''}`);
}

async function check(name, fn) {
  try {
    const detail = await fn();
    record(name, true, typeof detail === 'string' ? detail : undefined);
    return true;
  } catch (error) {
    failureSeq += 1;
    const detail = error instanceof Error ? error.stack || error.message : String(error);
    record(name, false, detail);
    if (page) {
      await page
        .screenshot({ path: path.join(tempRoot, `fail-${String(failureSeq).padStart(2, '0')}.png`) })
        .catch(() => undefined);
    }
    return false;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, description, timeoutMs = 12000, intervalMs = 80) {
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
  throw new Error(`等待超时：${description}${lastError ? `（最后错误：${lastError instanceof Error ? lastError.message : String(lastError)}）` : ''}`);
}

function baseEnv(extra = {}) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.GRAPHCRAFT_PROJECT;
  delete env.GRAPHCRAFT_ENDPOINT_FILE;
  env.GRAPHCRAFT_USER_DATA_DIR = userDataDir;
  return { ...env, ...extra };
}

function runCli(args, { expectExit = 0, env = {}, timeout = 30000, input } = {}) {
  // CLI 默认输出已改为人读文本；机器契约用例显式进入 JSON 模式。
  const result = spawnSync(process.execPath, [cli, ...args, '--format', 'json'], {
    cwd: tempRoot,
    env: baseEnv(env),
    encoding: 'utf8',
    input,
    timeout,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  assert.equal(
    result.status,
    expectExit,
    `CLI ${args.join(' ')} 退出码应为 ${expectExit}，实际 ${result.status}\nstdout: ${result.stdout}\nstderr: ${result.stderr}`,
  );
  if (expectExit === 0) {
    const parsed = JSON.parse(result.stdout.trim());
    assert.equal(parsed.ok, true);
    return parsed;
  }
  assert.equal(String(result.stdout).trim(), '', '失败时 stdout 应为空');
  const parsed = JSON.parse(result.stderr.trim());
  assert.equal(parsed.ok, false);
  return { parsed, status: result.status };
}

function spawnCli(args, { env = [] } = {}) {
  const child = spawn(process.execPath, [cli, ...args, '--format', 'json'], {
    cwd: tempRoot,
    env: baseEnv(Object.fromEntries(env)),
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const done = new Promise((resolve) => {
    child.once('close', (code) => resolve({ code, stdout, stderr }));
  });
  return { child, done };
}

function readProject() {
  return JSON.parse(fs.readFileSync(projectPath, 'utf8'));
}

function writeProjectAtomic(text) {
  const tmp = `${projectPath}.test-${process.pid}-${Date.now()}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, projectPath);
}

async function waitForFile(predicate, description, timeoutMs = 10000) {
  return waitFor(async () => {
    try {
      const file = readProject();
      return (await predicate(file)) ? file : null;
    } catch {
      return null;
    }
  }, description, timeoutMs);
}

async function sidebarNames() {
  return page
    .locator('[data-testid="sidebar-item"]')
    .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-element-name')));
}

async function waitSidebarHas(name, timeoutMs = 8000) {
  return waitFor(async () => (await sidebarNames()).includes(name), `侧栏出现「${name}」`, timeoutMs);
}

async function waitSidebarLacks(name, timeoutMs = 8000) {
  return waitFor(async () => !(await sidebarNames()).includes(name), `侧栏移除「${name}」`, timeoutMs);
}

async function waitToast(contains, description, timeoutMs = 10000) {
  return waitFor(async () => {
    const locator = page.locator('.toast-message');
    if ((await locator.count()) === 0) return false;
    const text = await locator.last().innerText().catch(() => '');
    return text.includes(contains) ? text : false;
  }, description ?? `出现提示「${contains}」`, timeoutMs);
}

async function storedProjectPath() {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem('recipe-loom:project:v3');
    if (!raw) return null;
    try {
      return JSON.parse(raw).projectPath ?? null;
    } catch {
      return null;
    }
  });
}

function logProcess(child, label) {
  child.stdout?.on('data', (chunk) => { appLogs += `[${label} stdout] ${chunk}`; });
  child.stderr?.on('data', (chunk) => { appLogs += `[${label} stderr] ${chunk}`; });
}

async function launchApp(label) {
  rendererErrors = [];
  app = await electron.launch({
    args: [root, '--no-sandbox'],
    cwd: root,
    env: baseEnv({ GRAPHCRAFT_HEADLESS: '1' }),
    timeout: 40000,
  });
  logProcess(app.process(), label);
  page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(10000);
  page.on('pageerror', (error) => {
    rendererErrors.push(`pageerror: ${error.message}`);
    console.error(`[${label} pageerror] ${error.message}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error') {
      rendererErrors.push(`console: ${message.text()}`);
      console.error(`[${label} console] ${message.text()}`);
    }
  });
  await page.waitForSelector('.topbar', { timeout: 30000 });
  await page.waitForSelector('.app', { timeout: 30000 });
  await page.waitForTimeout(500);
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) win.setContentSize(1440, 900);
  });
  await page.waitForTimeout(350);
  await installDialogStub();
}

async function installDialogStub() {
  await app.evaluate(
    ({ dialog }, paths) => {
      globalThis.__qaOpenProjectPath = paths.projectPath;
      const lastOptions = (args) => args[args.length - 1] ?? {};
      dialog.showOpenDialog = async (...args) => {
        const options = lastOptions(args);
        if (String(options.title ?? '').includes('打开 GraphCraft 工程')) {
          const target = globalThis.__qaOpenProjectPath;
          return target ? { canceled: false, filePaths: [target] } : { canceled: true };
        }
        return { canceled: true };
      };
    },
    { projectPath },
  );
}

async function openProjectInApp() {
  await page.locator('[aria-label="打开"]').click();
  await waitFor(async () => (await storedProjectPath()) === projectPath, '应用打开工程并记录 projectPath', 15000);
  await page.waitForTimeout(250);
}

async function openTypeInRail(typeName) {
  const sidebar = page.locator('[data-testid="sidebar"]');
  if ((await sidebar.count()) > 0) {
    const current = await sidebar.first().getAttribute('data-current-type');
    if (current === typeName) return;
  }
  await page.locator(`[data-testid="rail-kind"][data-rail-kind="${typeName}"]`).click();
  await page.locator('[data-testid="sidebar"]').waitFor({ timeout: 8000 });
  await waitFor(
    async () => (await page.locator('[data-testid="sidebar"]').first().getAttribute('data-current-type')) === typeName,
    `左栏切到「${typeName}」`,
  );
  await page.waitForTimeout(150);
}

async function closeApp() {
  if (!app) return;
  await app.close().catch(() => undefined);
  app = null;
  page = null;
  await sleep(200);
}

function sendRawSocket(endpoint, payloadText, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer = '';
    const socket = net.createConnection({ path: endpoint.socketPath });
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error('raw socket timeout')), timeoutMs);
    socket.once('connect', () => socket.write(payloadText));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (buffer.includes('\n')) finish(null, buffer.trim());
    });
    socket.once('end', () => finish(null, buffer.trim()));
    socket.once('error', (error) => finish(error));
  });
}

/* ── 测试开始 ─────────────────────────────────────────────── */

// 先通过 CLI 初始化工程并加一个可编辑的整数字段（应用尚未启动 → 文件模式）。
runCli(['init', projectPath]);
runCli(['field', 'add', '物品', JSON.stringify({ name: '数量', type: 'integer', min: 0, max: 99, step: 1, default: 0 }), '--project', projectPath]);

console.log('▶ 启动真实 Electron 应用与本地桥');
await launchApp('first');

await check('本地 UI 端点：runtime 目录 0700 / endpoint 0600 / 无 TCP 端口字段', async () => {
  const endpoint = await waitFor(() => {
    try { return JSON.parse(fs.readFileSync(endpointFile, 'utf8')); } catch { return null; }
  }, 'runtime/cli-endpoint.json 生成');
  assert.equal(endpoint.version, 1);
  assert.equal(typeof endpoint.pid, 'number');
  assert.equal(typeof endpoint.socketPath, 'string');
  assert.ok(endpoint.socketPath.length > 0);
  assert.ok(typeof endpoint.token === 'string' && endpoint.token.length >= 32);
  assert.equal(endpoint.appVersion, '1.0.5');
  assert.ok(!('port' in endpoint), '端点文件不应包含 TCP 端口');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(runtimeDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(endpointFile).mode & 0o777, 0o600);
    assert.match(endpoint.socketPath, /^(\/|\\\\.\\pipe\\)/);
  } else {
    assert.match(endpoint.socketPath, /^\\\\\.\\pipe\\/);
  }
  // 主进程活动句柄中不得有 TCP Server（只允许 Unix socket / named pipe）。
  const servers = await app.evaluate(() => {
    const handles = typeof process._getActiveHandles === 'function' ? process._getActiveHandles() : [];
    return handles
      .filter((handle) => handle && typeof handle.address === 'function' && typeof handle.listen === 'function')
      .map((handle) => {
        try { return handle.address(); } catch { return null; }
      });
  });
  for (const address of servers) {
    if (address && typeof address === 'object' && typeof address.port === 'number') {
      throw new Error(`发现 TCP 监听端口：${JSON.stringify(address)}`);
    }
  }
  return `socket=${endpoint.socketPath} mode=${process.platform === 'win32' ? 'pipe' : '0700/0600'}`;
});

await check('渲染层安全边界：无 require/process；未绑定/未授权路径不可写；raw socket 错 token 被拒绝', async () => {
  const globals = await page.evaluate(() => ({
    require: typeof window.require,
    process: typeof window.process,
    projectSave: typeof window.graphCraft?.project?.save,
    projectBind: typeof window.graphCraft?.project?.bind,
    cliOnRequest: typeof window.graphCraft?.cliBridge?.onRequest,
    cliMessages: typeof window.graphCraft?.cliBridge?.onExternalChange,
  }));
  assert.equal(globals.require, 'undefined');
  assert.equal(globals.process, 'undefined');
  assert.equal(globals.projectSave, 'function');
  assert.equal(globals.projectBind, 'function');
  assert.equal(globals.cliOnRequest, 'function');
  assert.equal(globals.cliMessages, 'undefined');
  // 未绑定工程时 save 必须拒绝
  const unbound = await page.evaluate(() => window.graphCraft.project.save(new Uint8Array([1, 2, 3])));
  assert.equal(unbound.ok, false);
  assert.equal(unbound.error, 'NOT_BOUND');
  // 未授权的任意路径绑定必须拒绝，且不创建文件
  const evilPath = `${projectPath}.evil`;
  const bound = await page.evaluate((target) => window.graphCraft.project.bind(target, 'invalid-token'), evilPath);
  assert.equal(bound.ok, false);
  assert.ok(!fs.existsSync(evilPath));
  // raw socket 错误 token 被拒绝（不写任何内容）
  const endpoint = JSON.parse(fs.readFileSync(endpointFile, 'utf8'));
  const raw = await sendRawSocket(endpoint, JSON.stringify({ token: 'wrong-token', action: 'describe', projectPath }) + '\n');
  const parsed = JSON.parse(raw);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.error.code, 'UNAUTHORIZED');
  // 超大请求被拒绝
  const huge = await sendRawSocket(endpoint, JSON.stringify({ token: endpoint.token, action: 'describe', projectPath, pad: 'x'.repeat(24 * 1024 * 1024 + 100) }) + '\n');
  const hugeParsed = JSON.parse(huge);
  assert.equal(hugeParsed.ok, false);
  assert.match(hugeParsed.error.message, /过大|BAD_REQUEST/);
  return 'token/大小/未授权路径均拒绝';
});

await check('UI 打开工程 → 应用绑定文件，CLI describe owner=true', async () => {
  await openProjectInApp();
  const endpoint = JSON.parse(fs.readFileSync(endpointFile, 'utf8'));
  const owner = JSON.parse(await sendRawSocket(endpoint, JSON.stringify({ token: endpoint.token, action: 'describe', projectPath }) + '\n'));
  assert.equal(owner.ok, true);
  assert.equal(owner.data.owner, true);
  assert.equal(owner.data.projectPath.replace(/\\/g, '/'), projectPath.replace(/\\/g, '/'));
  assert.equal(owner.data.app, 'graphcraft');
  assert.match(owner.data.rev, /^[0-9a-f]{16}$/);
  await openTypeInRail('物品');
  assert.equal(await page.locator('[data-testid="sidebar"]').count(), 1);
  // B4：历史授权路径不能无令牌重绑（即使该路径正是当前文件）。
  const rebind = await page.evaluate((target) => window.graphCraft.project.bind(target, 'expired-or-reused-token'), projectPath);
  assert.equal(rebind.ok, false);
  assert.equal(rebind.code, 'BIND_TOKEN');
  return `rev=${owner.data.rev}`;
});

await check('CLI 写元素 → UI 实时出现，且返回时文件已原子落盘；新 rev 可用于下一次写入', async () => {
  const add = runCli(['element', 'add', '物品', '铁矿石', '--project', projectPath]);
  assert.match(add.rev, /^[0-9a-f]{16}$/);
  const disk = readProject();
  assert.ok(disk.types['物品']['铁矿石'], 'CLI 返回前文件必须已包含新元素');
  assert.equal(runCli(['summary', '--project', projectPath]).rev, add.rev);
  await waitSidebarHas('铁矿石');
  // CLI 字段 + 值写入
  const field = runCli(['field', 'add', '物品', JSON.stringify({ name: '特性', type: 'enum', source: 'inline', multiple: true, options: ['可堆叠', '可熔炼'], default: [] }), '--project', projectPath]);
  const value = runCli(['value', 'set', '物品', '铁矿石', '特性', JSON.stringify(['可堆叠']), '--project', projectPath, '--if-rev', field.rev]);
  assert.deepEqual(value.data.value, ['可堆叠']);
  const diskAfter = readProject();
  assert.deepEqual(diskAfter.types['物品']['铁矿石']['特性'], ['可堆叠']);
  // UI：选中元素后检查器出现 CLI 新增的字段
  await page.locator('[data-testid="sidebar-item"][data-element-name="铁矿石"] .sidebar-item-main').click();
  await waitFor(async () => (await page.locator('[data-testid="inspector-field"]').count()) > 0, '检查器出现');
  await page.locator('[data-testid="inspector-field"][data-field-name="特性"]').waitFor({ timeout: 8000 });
  await page.locator('[data-testid="inspector-field"][data-field-name="数量"]').waitFor({ timeout: 8000 });
  return `rev=${value.rev}`;
});

await check('用户 UI 改动 → CLI 立即通过桥读到（含未落盘修改）', async () => {
  const input = page.locator('[data-testid="inspector-field"][data-field-name="数量"] [data-testid="field-integer"]');
  await input.waitFor({ timeout: 8000 });
  await input.fill('7');
  await input.press('Enter');
  const got = runCli(['element', 'get', '物品', '铁矿石', '--project', projectPath]);
  assert.equal(got.data.values['数量'], 7);
  // 通过 UI 侧栏新增元素 → 立刻 CLI 可见
  const before = await sidebarNames();
  await page.locator('[data-testid="sidebar-add"]').click();
  await waitFor(async () => (await sidebarNames()).length === before.length + 1, '侧栏新增元素');
  const createdName = (await page.locator('[data-testid="element-name"]').innerText()).trim();
  assert.ok(createdName && !before.includes(createdName), `新元素名称应不同于已有：${createdName}`);
  const list = runCli(['element', 'list', '物品', '--project', projectPath]);
  assert.ok(list.data.elements.some((item) => item.name === createdName), 'CLI 应立即读到 UI 新增元素');
  const renamed = runCli(['element', 'rename', '物品', createdName, '桌面新增元素', '--project', projectPath]);
  assert.equal(renamed.data.to, '桌面新增元素');
  await waitSidebarHas('桌面新增元素');
  await waitForFile((file) => Boolean(file.types['物品']['桌面新增元素']), 'UI 新增元素落盘');
  return `UI新增=${createdName} → 桌面新增元素`;
});

await check('CLI 写入进入 EditorController 撤销历史：Ctrl+Z 回退 CLI 元素', async () => {
  const added = runCli(['element', 'add', '物品', '可撤销元素', '--project', projectPath]);
  await waitSidebarHas('可撤销元素');
  assert.ok(readProject().types['物品']['可撤销元素']);
  // 让焦点离开可编辑控件再按 Ctrl+Z
  await page.locator('[data-testid="sidebar-item"][data-element-name="铁矿石"] .sidebar-item-main').click();
  await page.keyboard.press('Control+z');
  await waitSidebarLacks('可撤销元素');
  const list = runCli(['element', 'list', '物品', '--project', projectPath]);
  assert.ok(!list.data.elements.some((item) => item.name === '可撤销元素'), '撤销后 CLI 不应再读到该元素');
  await waitForFile((file) => !file.types['物品']['可撤销元素'], '撤销 CLI 改动落盘');
  return `被撤销 rev=${added.rev}`;
});

await check('并发保护：--if-rev 过期返回退出码 4，不丢已有改动；校验失败不写文件', async () => {
  const before = readProject();
  const staleRev = '0000000000000000';
  const add = spawnSync(process.execPath, [cli, 'element', 'add', '物品', '冲突元素', '--project', projectPath, '--if-rev', staleRev, '--json'], {
    cwd: tempRoot, env: baseEnv(), encoding: 'utf8',
  });
  assert.equal(add.status, 4, `stale if-rev 应退出 4，实际 ${add.status} stderr=${add.stderr}`);
  assert.ok(!JSON.parse(fs.readFileSync(projectPath, 'utf8')).types['物品']['冲突元素']);
  assert.deepEqual(readProject(), before);
  const bad = spawnSync(process.execPath, [cli, 'value', 'set', '物品', '铁矿石', '数量', '"bad"', '--project', projectPath, '--json'], {
    cwd: tempRoot, env: baseEnv(), encoding: 'utf8',
  });
  assert.equal(bad.status, 3, `校验失败应退出 3，实际 ${bad.status}`);
  assert.deepEqual(readProject(), before);
  assert.ok(await sidebarNames().then((names) => !names.includes('冲突元素')));
  return 'CONFLICT=4 / VALIDATION=3';
});

await check('拖拽 transient 与 CLI 写入并发：CLI 等待手势结束，两边改动都不丢', async () => {
  // 让铁矿石显示为卡片
  runCli(['layout', 'visibility', '物品', 'true', '--element', '铁矿石', '--project', projectPath]);
  const card = page.locator('[data-testid="element-card"][data-element-type="物品"][data-element-name="铁矿石"]');
  await card.waitFor({ timeout: 8000 });
  await page.waitForTimeout(150);
  const box = await card.boundingBox();
  assert.ok(box, '卡片应有几何位置');
  const beforeFile = readProject();
  const beforePos = beforeFile.editor.sheets[0].positions['物品']?.['铁矿石'] ?? null;
  const startX = box.x + Math.min(40, box.width / 2);
  const startY = box.y + Math.min(20, box.height / 2);
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 120, startY + 70, { steps: 8 });
  await page.waitForTimeout(120);
  // 保持拖拽不松开，发起 CLI 写入
  const pending = spawnCli(['element', 'add', '物品', '拖拽并发元素', '--project', projectPath]);
  const race = await Promise.race([
    pending.done.then((result) => ({ done: true, result })),
    sleep(350).then(() => ({ done: false })),
  ]);
  assert.equal(race.done, false, 'transient 手势期间 CLI 不应立即完成（应等待或 BUSY）');
  await page.mouse.up();
  const result = await pending.done;
  assert.equal(result.code, 0, `鼠标松开后 CLI 应成功：stdout=${result.stdout} stderr=${result.stderr}`);
  await waitSidebarHas('拖拽并发元素');
  await waitForFile(
    (file) => {
      const pos = file.editor.sheets[0].positions['物品']?.['铁矿石'];
      return Boolean(file.types['物品']['拖拽并发元素']) && pos && beforePos && (pos.x !== beforePos.x || pos.y !== beforePos.y);
    },
    '拖拽位置与 CLI 新元素同时落盘',
  );
  const finalFile = readProject();
  assert.ok(finalFile.types['物品']['拖拽并发元素']);
  const pos = finalFile.editor.sheets[0].positions['物品']['铁矿石'];
  assert.ok(beforePos && (pos.x !== beforePos.x || pos.y !== beforePos.y), '拖拽位置应已改变');
  return `卡片 x ${beforePos.x}→${pos.x}, y ${beforePos.y}→${pos.y}`;
});

await check('交错操作：CLI 增、UI 增、CLI 增，两侧改动都在；打开别的文件时 CLI 走文件模式', async () => {
  runCli(['element', 'add', '物品', '交错A', '--project', projectPath]);
  await waitSidebarHas('交错A');
  await page.locator('[data-testid="sidebar-add"]').click();
  await waitFor(async () => (await sidebarNames()).includes('新元素') || (await sidebarNames()).length >= 5, 'UI 新增交错元素');
  const uiName = (await page.locator('[data-testid="element-name"]').innerText()).trim();
  runCli(['element', 'add', '物品', '交错B', '--project', projectPath]);
  await waitSidebarHas('交错B');
  const names = await sidebarNames();
  assert.ok(names.includes('交错A') && names.includes('交错B') && names.includes(uiName), `最终侧栏应包含三边改动：${names.join(' / ')}`);
  const list = runCli(['element', 'list', '物品', '--project', projectPath]);
  for (const expected of ['交错A', uiName, '交错B']) {
    assert.ok(list.data.elements.some((item) => item.name === expected), `CLI 应读到 ${expected}`);
  }
  // 另一个文件：应用打开的是主工程 → CLI 回退文件模式，不影响应用当前文档
  runCli(['init', otherProjectPath]);
  const beforeSummary = runCli(['summary', '--project', projectPath]);
  const other = runCli(['element', 'add', '物品', '其他工程元素', '--project', otherProjectPath]);
  assert.equal(other.data.name, '其他工程元素');
  assert.ok(JSON.parse(fs.readFileSync(otherProjectPath, 'utf8')).types['物品']['其他工程元素']);
  assert.equal(runCli(['summary', '--project', projectPath]).rev, beforeSummary.rev);
  assert.ok(!(await sidebarNames()).includes('其他工程元素'), '其他工程写入不应出现在应用当前文档');
  return `包含 UI 新增「${uiName}」`;
});

await check('外部直接改文件（合法）：应用同步到 UI 并提示，文件保持合法', async () => {
  await sleep(900); // 等上一轮自动保存完全落盘
  // 在副本上用 CLI 文件模式生成合法改动（应用当前绑定主工程，副本不是当前工程 → 文件模式）
  const copyPath = path.join(tempRoot, 'external-copy.json');
  fs.copyFileSync(projectPath, copyPath);
  runCli(['element', 'add', '物品', '外部元素', '--project', copyPath]);
  const externalText = fs.readFileSync(copyPath, 'utf8');
  writeProjectAtomic(externalText);
  const toast = await waitToast('已同步外部文件改动', '外部合法改动同步提示', 12000);
  await waitSidebarHas('外部元素');
  assert.ok(toast.includes('已同步'));
  await waitForFile((file) => Boolean(file.types['物品']['外部元素']), '外部改动应用后文件保持合法');
  return 'UI 已同步并提示';
});

await check('外部直接改文件（非法）：忽略并提示，不覆盖外部内容；随后合法内容可恢复同步', async () => {
  await sleep(900);
  const invalidText = '{ not valid json ][' + Date.now();
  const beforeNames = await sidebarNames();
  writeProjectAtomic(invalidText);
  await waitToast('外部文件内容无效', '外部非法内容提示', 12000);
  await sleep(900);
  assert.equal(fs.readFileSync(projectPath, 'utf8'), invalidText, '非法外部内容不应被应用覆盖');
  assert.deepEqual(await sidebarNames(), beforeNames, '非法外部内容不应改动当前文档');
  // 写入新的合法内容（带新元素）→ 应恢复同步
  const copyPath = path.join(tempRoot, 'external-copy-2.json');
  fs.copyFileSync(projectPath.replace(/sync-project\.json$/, 'external-copy.json'), copyPath);
  runCli(['element', 'add', '物品', '外部元素二', '--project', copyPath]);
  writeProjectAtomic(fs.readFileSync(copyPath, 'utf8'));
  await waitToast('已同步外部文件改动', '恢复外部合法内容同步提示', 12000);
  await waitSidebarHas('外部元素二');
  await waitForFile((file) => Boolean(file.types['物品']['外部元素二']), '恢复后文件合法');
  return '非法忽略 / 合法恢复';
});

await check('应用关闭后 CLI 文件模式修改 → 重启应用优先加载文件最新内容', async () => {
  await sleep(900);
  await closeApp();
  await waitFor(() => !fs.existsSync(endpointFile), '应用关闭后清理端点文件', 8000).catch(() => undefined);
  const offline = runCli(['element', 'add', '物品', '离线CLI元素', '--project', projectPath]);
  assert.match(offline.rev, /^[0-9a-f]{16}$/);
  assert.ok(!fs.existsSync(endpointFile), '应用关闭时不应有端点文件（CLI 文件模式）');
  assert.ok(readProject().types['物品']['离线CLI元素']);
  await launchApp('restart');
  await waitFor(async () => (await storedProjectPath()) === projectPath, '重启后恢复 projectPath', 12000);
  await openTypeInRail('物品').catch(async () => {
    if ((await page.locator('[data-testid="sidebar"]').count()) === 0) {
      await page.locator('[data-testid="rail-kind"][data-rail-kind="物品"]').click().catch(() => undefined);
      await page.locator('[data-testid="sidebar"]').waitFor({ timeout: 8000 });
    }
  });
  await waitSidebarHas('离线CLI元素', 12000);
  const summary = runCli(['summary', '--project', projectPath]);
  assert.equal(summary.data.valid ?? true, true);
  assert.ok(readProject().types['物品']['离线CLI元素']);
  const endpoint = await waitFor(() => {
    try { return JSON.parse(fs.readFileSync(endpointFile, 'utf8')); } catch { return null; }
  }, '重启后重新生成端点');
  assert.notEqual(endpoint.pid, undefined);
  return `重启加载 rev=${summary.rev}`;
});

await check('B7：应用绑定文件时 init --force 被拒绝（FILE_IN_USE），文件不被覆盖', async () => {
  const before = fs.readFileSync(projectPath, 'utf8');
  const forced = spawnSync(process.execPath, [cli, 'init', projectPath, '--force', '--json'], {
    cwd: tempRoot, env: baseEnv(), encoding: 'utf8',
  });
  assert.equal(forced.status, 5, `init --force 应退出 5，实际 ${forced.status} stderr=${forced.stderr}`);
  const err = JSON.parse(forced.stderr.trim());
  assert.equal(err.ok, false);
  assert.equal(err.error.code, 'FILE_IN_USE');
  assert.equal(fs.readFileSync(projectPath, 'utf8'), before);
  return 'FILE_IN_USE';
});

await check('桥白名单与命令参数校验：非白名单命令 / 未知参数 / token 错误均拒绝', async () => {
  const endpoint = JSON.parse(fs.readFileSync(endpointFile, 'utf8'));
  const badCommand = JSON.parse(await sendRawSocket(endpoint, JSON.stringify({
    token: endpoint.token,
    action: 'exec',
    projectPath,
    ops: [{ command: 'evil.exec', args: {} }],
  }) + '\n'));
  assert.equal(badCommand.ok, false);
  assert.equal(badCommand.error.code, 'BAD_REQUEST');
  const badArgs = JSON.parse(await sendRawSocket(endpoint, JSON.stringify({
    token: endpoint.token,
    action: 'exec',
    projectPath,
    ops: [{ command: 'element.add', args: { type: '物品', name: '不应写入', extra: 1 } }],
  }) + '\n'));
  assert.equal(badArgs.ok, false);
  assert.ok(['BAD_REQUEST', 'USAGE_ERROR', 'VALIDATION_ERROR'].includes(badArgs.error.code), `参数错误码：${badArgs.error.code}`);
  assert.ok(!readProject().types['物品']['不应写入']);
  const badToken = JSON.parse(await sendRawSocket(endpoint, JSON.stringify({
    token: 'nope', action: 'exec', projectPath, ops: [{ command: 'element.add', args: { type: '物品', name: '不应写入' } }],
  }) + '\n'));
  assert.equal(badToken.error.code, 'UNAUTHORIZED');
  // CLI 侧未知命令也退出 2
  const cliBad = spawnSync(process.execPath, [cli, 'no-such', '--project', projectPath, '--json'], { cwd: tempRoot, env: baseEnv(), encoding: 'utf8' });
  assert.equal(cliBad.status, 2);
  return '白名单/参数/鉴权拒绝';
});

await check('启动时绑定文件不合法：回退 localStorage 并提示，不覆盖原文件', async () => {
  await sleep(900);
  await closeApp();
  const corruptText = '{ 损坏的工程文件 ' + Date.now();
  fs.writeFileSync(projectPath, corruptText, 'utf8');
  await launchApp('corrupt-restore');
  const toast = await waitToast('已回退到本机存档', '启动回退本机存档提示', 15000);
  assert.ok(toast.includes('已回退到本机存档'));
  // 回退载入 localStorage：仍能看到上次保存的元素
  await openTypeInRail('物品').catch(() => undefined);
  await waitSidebarHas('离线CLI元素', 10000);
  await sleep(900);
  assert.equal(fs.readFileSync(projectPath, 'utf8'), corruptText, '回退时不得覆盖非法工程文件');
  return '已回退本机存档并提示';
});

await check('渲染层无未捕获错误；CLI 文件/同步测试期间无 pageerror', async () => {
  await sleep(300);
  assert.deepEqual(rendererErrors, [], `渲染层错误：${rendererErrors.join(' | ')}`);
  return '无 pageerror/console error';
});

await closeApp();

const failed = results.filter((item) => !item.ok);
console.log(`\nCLI ↔ Electron 同步测试：${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) {
  console.error('\n应用日志尾部：\n' + appLogs.slice(-6000));
  fs.writeFileSync(path.join(tempRoot, 'app-logs.txt'), appLogs, 'utf8');
  process.exitCode = 1;
}
