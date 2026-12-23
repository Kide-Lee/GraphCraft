#!/usr/bin/env node
/** 主进程工程文件管理（projectFile.cjs）单元测试：令牌绑定 / 启动恢复 / 升级确认 / CAS / 锁。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createProjectFileManager } = require('../electron/projectFile.cjs');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    console.error(`  ✗ ${name}\n      ${error instanceof Error ? error.stack || error.message : String(error)}`);
  }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'graphcraft-project-file-'));
const userDataDir = path.join(root, 'user-data');
fs.mkdirSync(userDataDir, { recursive: true });
const projectA = path.join(root, 'a.json');
const projectB = path.join(root, 'b.json');
const projectC = path.join(root, 'c.json');
fs.writeFileSync(projectA, '{"name":"A"}', 'utf8');
fs.writeFileSync(projectB, '{"name":"B"}', 'utf8');
fs.writeFileSync(projectC, '{"name":"C"}', 'utf8');

let manager = null;
const external = [];
let beforeRenameHook = null;
function makeManager() {
  external.length = 0;
  return createProjectFileManager({
    userDataDir,
    onExternalChange: (change) => external.push(change),
    beforeRename: async () => {
      if (beforeRenameHook) await beforeRenameHook();
    },
  });
}

await check('B4：bind 必须携带一次性令牌；历史授权路径无令牌不能重绑', async () => {
  manager = makeManager();
  manager.authorizePath(projectA);
  manager.authorizePath(projectB);
  const noToken = await manager.bind(projectB, '');
  assert.equal(noToken.ok, false);
  assert.equal(noToken.code, 'BIND_TOKEN');
  const token = manager.issueBindToken(projectA);
  const bound = await manager.bind(projectA, token);
  assert.equal(bound.ok, true, JSON.stringify(bound));
  assert.equal(bound.text, '{"name":"A"}');
  assert.equal(bound.epoch, 1);
  assert.match(bound.hash, /^[0-9a-f]{64}$/);
  // 同一个令牌只能使用一次
  const reused = await manager.bind(projectA, token);
  assert.equal(reused.ok, false);
  assert.equal(reused.code, 'BIND_TOKEN');
  // 历史授权路径 projectB 不因在授权列表里就能绑定
  const other = await manager.bind(projectB, manager.issueBindToken(projectA));
  assert.equal(other.ok, false);
  assert.equal(other.code, 'BIND_TOKEN');
});

await check('B2/B4：新实例恢复只允许 lastBoundPath；授权缺失时 restore 拒绝，allowRestore（用户确认）后可恢复', async () => {
  manager.dispose();
  // 同 userData 新实例：authorized 与 lastBoundPath 已持久化
  manager = makeManager();
  const restored = await manager.restore(projectA);
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal(restored.text, '{"name":"A"}');
  const notLast = await manager.restore(projectB);
  assert.equal(notLast.ok, false);
  assert.equal(notLast.code, 'NOT_LAST_BOUND');
  manager.dispose();
  // 模拟升级：删除授权文件（keep localStorage projectPath），恢复先被拒绝；用户确认 allowRestore 后可恢复
  fs.rmSync(path.join(userDataDir, 'runtime', 'authorized-files.json'), { force: true });
  manager = makeManager();
  const needsAuth = await manager.restore(projectC);
  assert.equal(needsAuth.ok, false);
  assert.equal(needsAuth.code, 'UNAUTHORIZED_PATH');
  assert.equal(manager.allowRestore(projectC), true);
  const afterConfirm = await manager.restore(projectC);
  assert.equal(afterConfirm.ok, true, JSON.stringify(afterConfirm));
  assert.equal(afterConfirm.text, '{"name":"C"}');
});

await check('A7/B6：保存带旁路锁 + 磁盘 hash CAS；外部新内容未被观察时返回 EXTERNAL_CONFLICT 且不覆盖', async () => {
  manager.dispose();
  manager = makeManager();
  manager.authorizePath(projectB);
  const bound = await manager.bind(projectB, manager.issueBindToken(projectB));
  assert.equal(bound.ok, true);
  // 外部直接替换文件（非协作）
  const externalText = '{"name":"外部新内容"}';
  const tmp = `${projectB}.ext.tmp`;
  fs.writeFileSync(tmp, externalText, 'utf8');
  fs.renameSync(tmp, projectB);
  const conflict = await manager.save(new TextEncoder().encode('{"name":"our-write"}'), projectB);
  assert.equal(conflict.ok, false);
  assert.equal(conflict.error, 'EXTERNAL_CONFLICT');
  assert.equal(conflict.conflict, true);
  assert.equal(fs.readFileSync(projectB, 'utf8'), externalText, 'CAS 冲突不得覆盖外部内容');
  await sleep(200); // 让 watcher 发出外部变更事件
  assert.ok(external.some((change) => change.text === externalText), '应发出外部变更通知');
  // 渲染层尚未确认外部事件前，旧基线保存仍必须被拒绝（watcher 观察不等于渲染层已采纳）
  const stale = await manager.save(new TextEncoder().encode('{"name":"stale-again"}'), projectB);
  assert.equal(stale.ok, false);
  assert.equal(stale.error, 'EXTERNAL_CONFLICT');
  assert.equal(fs.readFileSync(projectB, 'utf8'), externalText);
  const ack = await manager.acknowledgeChange(conflict.diskHash ?? (external.find((change) => change.hash)?.hash));
  assert.equal(ack.ok, true, JSON.stringify(ack));
});

await check('A7/B6：保存到非当前绑定路径被拒绝（PROJECT_MISMATCH）；正常保存在锁内原子写入', async () => {
  // 当前绑定 projectB（外部内容已观察）；尝试带 projectA 路径保存
  const mismatch = await manager.save(new TextEncoder().encode('{"x":1}'), projectA);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.error, 'PROJECT_MISMATCH');
  const ok = await manager.save(new TextEncoder().encode('{"name":"正常写入"}'), projectB);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(fs.readFileSync(projectB, 'utf8'), '{"name":"正常写入"}');
  assert.ok(!fs.existsSync(`${projectB}.graphcraft.lock`), '保存后应释放旁路锁');
});

await check('F1：in-flight 保存期间外部写入 → rename 前二次 hash 校验拒绝，外部内容不被覆盖', async () => {
  // 绑定 projectB 被拒绝？当前仍绑定 projectB（已确认正常写入）；使用独立文件 projectC 避免状态干扰
  manager.dispose();
  manager = makeManager();
  manager.authorizePath(projectC);
  const bound = await manager.bind(projectC, manager.issueBindToken(projectC));
  assert.equal(bound.ok, true, JSON.stringify(bound));
  const beforeExternal = '{"name":"in-flight-external"}';
  beforeRenameHook = async () => {
    beforeRenameHook = null;
    const tmp = `${projectC}.inflight.tmp`;
    fs.writeFileSync(tmp, beforeExternal, 'utf8');
    fs.renameSync(tmp, projectC);
  };
  const result = await manager.save(new TextEncoder().encode('{"name":"in-flight-ours"}'), projectC);
  beforeRenameHook = null;
  assert.equal(result.ok, false, JSON.stringify(result));
  assert.equal(result.error, 'EXTERNAL_CONFLICT');
  assert.equal(fs.readFileSync(projectC, 'utf8'), beforeExternal, 'rename 前校验必须拒绝覆盖 in-flight 外部写入');
  assert.ok(!fs.existsSync(`${projectC}.graphcraft.lock`), '冲突后应释放旁路锁');
});

await check('F3：只读目录可打开/只读，保存返回 READ_ONLY 且不改文件（锁不可创建时读回退）', async () => {
  manager.dispose();
  const roDir = path.join(root, 'readonly-dir');
  fs.mkdirSync(roDir, { recursive: true });
  const roProject = path.join(roDir, 'ro.json');
  fs.writeFileSync(roProject, '{"name":"只读工程"}', 'utf8');
  const originalMode = fs.statSync(roDir).mode & 0o777;
  const projectMode = fs.statSync(roProject).mode & 0o777;
  fs.chmodSync(roProject, 0o444);
  fs.chmodSync(roDir, 0o555);
  try {
    manager = makeManager();
    manager.authorizePath(roProject); // 授权文件写在 userData，不写只读目录
    const staged = await manager.stageBind(roProject, manager.issueBindToken(roProject));
    assert.equal(staged.ok, true, JSON.stringify(staged));
    assert.equal(staged.lockSkipped, true, '只读目录应走无锁只读回退');
    assert.equal(staged.text, '{"name":"只读工程"}');
    const committed = await manager.commitStagedBind(staged.stageId);
    assert.equal(committed.ok, true, JSON.stringify(committed));
    const saveResult = await manager.save(new TextEncoder().encode('{"name":"写不进去"}'), roProject);
    assert.equal(saveResult.ok, false);
    assert.equal(saveResult.error, 'READ_ONLY');
    assert.equal(fs.readFileSync(roProject, 'utf8'), '{"name":"只读工程"}');
  } finally {
    fs.chmodSync(roDir, originalMode || 0o755);
    fs.chmodSync(roProject, projectMode || 0o644);
  }
});

await check('F4：两阶段绑定解析失败取消后旧绑定保持；暂存期间文件变化提交返回 STAGE_STALE', async () => {
  manager.dispose();
  manager = makeManager();
  manager.authorizePath(projectA);
  const boundA = await manager.bind(projectA, manager.issueBindToken(projectA));
  assert.equal(boundA.ok, true);
  const epochA = manager.getEpoch();
  // 暂存 projectB（不是提交）→ 取消后仍绑定 A
  manager.authorizePath(projectB);
  const staleStage = await manager.stageBind(projectB, manager.issueBindToken(projectB));
  assert.equal(staleStage.ok, true, JSON.stringify(staleStage));
  assert.equal(manager.getBoundPath(), projectA, '暂存阶段不得改变当前绑定');
  manager.cancelStagedBind(staleStage.stageId);
  assert.equal(manager.getBoundPath(), projectA);
  assert.equal(manager.getEpoch(), epochA);
  // 暂存期间外部修改 projectB → commit 返回 STAGE_STALE，仍绑定 A
  const stage2 = await manager.stageBind(projectB, manager.issueBindToken(projectB));
  assert.equal(stage2.ok, true);
  const tmp = `${projectB}.changed.tmp`;
  fs.writeFileSync(tmp, '{"name":"B changed during stage"}', 'utf8');
  fs.renameSync(tmp, projectB);
  const commit = await manager.commitStagedBind(stage2.stageId);
  assert.equal(commit.ok, false);
  assert.equal(commit.code, 'STAGE_STALE');
  assert.equal(manager.getBoundPath(), projectA, '提交失败必须保持旧绑定');
  // 正常暂存+提交才切到 B
  const stage3 = await manager.stageBind(projectB, manager.issueBindToken(projectB));
  assert.equal(stage3.ok, true);
  const commit3 = await manager.commitStagedBind(stage3.stageId);
  assert.equal(commit3.ok, true, JSON.stringify(commit3));
  assert.equal(manager.getBoundPath(), projectB);
});

await check('A5：bind/unbind 递增 epoch；unbind(keepLastBound) 保留 lastBoundPath，下次仍可恢复', async () => {
  const before = manager.getEpoch();
  await manager.unbind(true);
  assert.ok(manager.getEpoch() > before, 'unbind 应递增 epoch');
  manager.dispose();
  manager = makeManager();
  const restored = await manager.restore(projectB);
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal(manager.getLastBoundPath(), projectB);
});

manager?.dispose();
fs.rmSync(root, { recursive: true, force: true });
const failed = results.filter((item) => !item.ok);
console.log(`\nproject-file: ${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) process.exitCode = 1;
