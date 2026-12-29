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
function makeManager({ shutdownWaitMs } = {}) {
  external.length = 0;
  return createProjectFileManager({
    userDataDir,
    onExternalChange: (change) => external.push(change),
    beforeRename: async () => {
      if (beforeRenameHook) await beforeRenameHook();
    },
    ...(shutdownWaitMs ? { shutdownWaitMs } : {}),
  });
}

/** 递归列出目录中的旁路锁与临时文件，用于收尾断言。 */
function listArtifacts(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...listArtifacts(full));
    else if (entry.name.endsWith('.tmp') || entry.name.endsWith('.graphcraft.lock')) found.push(full);
  }
  return found;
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
  await manager.dispose();
  // 同 userData 新实例：authorized 与 lastBoundPath 已持久化
  manager = makeManager();
  const restored = await manager.restore(projectA);
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal(restored.text, '{"name":"A"}');
  const notLast = await manager.restore(projectB);
  assert.equal(notLast.ok, false);
  assert.equal(notLast.code, 'NOT_LAST_BOUND');
  await manager.dispose();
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
  await manager.dispose();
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
  await manager.dispose();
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

await check('F3：只读目录可打开/只读，保存返回 READ_ONLY 且不改文件（仅在 OS 真正禁止写入时断言）', async () => {
  await manager?.dispose();
  const roDir = path.join(root, 'readonly-dir');
  const roProject = path.join(roDir, 'ro.json');
  const probe = path.join(roDir, '.write-probe');
  let originalMode = 0o755;
  let projectMode = 0o644;
  try {
    fs.mkdirSync(roDir, { recursive: true });
    fs.writeFileSync(roProject, '{"name":"只读工程"}', 'utf8');
    originalMode = fs.statSync(roDir).mode & 0o777;
    projectMode = fs.statSync(roProject).mode & 0o777;
    fs.chmodSync(roProject, 0o444);
    fs.chmodSync(roDir, 0o555);
    // Windows / root 下 chmod 555 的目录仍可能允许创建文件：先用可清理探针确认 OS 是否真正强制执行只读目录。
    let enforcedReadOnly = false;
    try {
      const handle = fs.openSync(probe, 'wx');
      fs.closeSync(handle);
    } catch (error) {
      if (error && ['EACCES', 'EPERM', 'EROFS'].includes(error.code)) enforcedReadOnly = true;
      else throw error;
    }
    try { fs.unlinkSync(probe); } catch { /* 探针未创建或删除失败：由 finally 的 rmSync 兜底清理 */ }
    if (!enforcedReadOnly) {
      console.log('  - F3：当前平台 / 身份下 chmod 555 目录仍可写（目录只读策略未被 OS 强制执行），跳过目录阻断断言');
      return;
    }
    manager = makeManager();
    manager.authorizePath(roProject); // 授权文件写在 userData，不写只读目录
    const staged = await manager.stageBind(roProject, manager.issueBindToken(roProject));
    assert.equal(staged.ok, true, JSON.stringify(staged));
    assert.equal(staged.lockSkipped, true, '只读目录应走无锁只读回退');
    assert.equal(staged.text, '{"name":"只读工程"}');
    assert.deepEqual(fs.readdirSync(roDir), ['ro.json'], '只读目录读取不得创建锁文件');
    const committed = await manager.commitStagedBind(staged.stageId);
    assert.equal(committed.ok, true, JSON.stringify(committed));
    const saveResult = await manager.save(new TextEncoder().encode('{"name":"写不进去"}'), roProject);
    assert.equal(saveResult.ok, false);
    assert.equal(saveResult.error, 'READ_ONLY');
    assert.equal(fs.readFileSync(roProject, 'utf8'), '{"name":"只读工程"}');
    assert.deepEqual(fs.readdirSync(roDir), ['ro.json'], '只读目录保存被拒后不得遗留锁或临时文件');
  } finally {
    await manager?.dispose();
    // 恢复权限各自独立 try/catch：恢复失败不得阻止删除临时目录，避免残留 readonly-dir。
    try { fs.chmodSync(roProject, projectMode || 0o644); } catch { /* 忽略 */ }
    try { fs.chmodSync(roDir, originalMode || 0o755); } catch { /* 忽略 */ }
    try { fs.rmSync(roDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
});

await check('F3b：只读目标文件走确定的无锁只读回退；读取不建锁，保存返回 READ_ONLY 且无残留', async () => {
  await manager?.dispose();
  const roTargetDir = path.join(root, 'readonly-target-dir');
  const roTarget = path.join(roTargetDir, 'readonly-target.json');
  let targetMode = 0o644;
  try {
    fs.mkdirSync(roTargetDir, { recursive: true });
    fs.writeFileSync(roTarget, '{"name":"只读目标"}', 'utf8');
    targetMode = fs.statSync(roTarget).mode & 0o777;
    fs.chmodSync(roTarget, 0o444);
    assert.equal(fs.statSync(roTarget).mode & 0o222, 0, '前提：只读目标文件没有写权限位');
    // 以 OS 实际 access 结果确认该文件确实不可写（Windows 只读属性 / 非 root POSIX 生效；root POSIX 可写则跳过）。
    let enforcedReadOnly = false;
    try {
      fs.accessSync(roTarget, fs.constants.W_OK);
    } catch (error) {
      if (error && ['EACCES', 'EPERM', 'EROFS'].includes(error.code)) enforcedReadOnly = true;
      else throw error;
    }
    if (!enforcedReadOnly) {
      console.log('  - F3b：当前平台 / 身份下 chmod 444 目标文件仍可写（只读策略未被 OS 强制执行），跳过只读文件断言');
      return;
    }
    manager = makeManager();
    manager.authorizePath(roTarget);
    const staged = await manager.stageBind(roTarget, manager.issueBindToken(roTarget));
    assert.equal(staged.ok, true, JSON.stringify(staged));
    assert.equal(staged.lockSkipped, true, '只读目标文件应走无锁只读回退');
    assert.equal(staged.text, '{"name":"只读目标"}');
    assert.deepEqual(fs.readdirSync(roTargetDir), ['readonly-target.json'], '只读目标文件不得创建锁文件');
    const committed = await manager.commitStagedBind(staged.stageId);
    assert.equal(committed.ok, true, JSON.stringify(committed));
    const read = await manager.readPathLocked(roTarget);
    assert.equal(read.ok, true, JSON.stringify(read));
    assert.equal(read.lockSkipped, true, '只读目标文件读取不应创建旁路锁');
    assert.equal(read.text, '{"name":"只读目标"}');
    const saveResult = await manager.save(new TextEncoder().encode('{"name":"写不进去"}'), roTarget);
    assert.equal(saveResult.ok, false);
    assert.equal(saveResult.error, 'READ_ONLY');
    assert.equal(fs.readFileSync(roTarget, 'utf8'), '{"name":"只读目标"}');
    assert.deepEqual(fs.readdirSync(roTargetDir), ['readonly-target.json'], '只读目标目录不得遗留锁或临时文件');
  } finally {
    await manager?.dispose();
    // 恢复权限失败不阻止清理临时目录，避免残留 readonly-target-dir。
    try { fs.chmodSync(roTarget, targetMode || 0o644); } catch { /* 忽略 */ }
    try { fs.rmSync(roTargetDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
});

await check('F3c：目录仅有只读属性但实际可写（Windows / root）应正常加锁并保存，不误判 READ_ONLY', async () => {
  await manager?.dispose();
  const attrDir = path.join(root, 'attr-readonly-dir');
  const attrFile = path.join(attrDir, 'writable.json');
  const probe = path.join(attrDir, '.write-probe');
  let dirMode = 0o755;
  try {
    fs.mkdirSync(attrDir, { recursive: true });
    fs.writeFileSync(attrFile, '{"name":"可写工程"}', 'utf8');
    dirMode = fs.statSync(attrDir).mode & 0o777;
    fs.chmodSync(attrDir, 0o555);
    // 探针判断目录是否实际仍可写；只有 OS 仍允许写入时才验证「不把只读属性误判为只读」。
    let actuallyWritable = false;
    try {
      const handle = fs.openSync(probe, 'wx');
      fs.closeSync(handle);
      actuallyWritable = true;
    } catch (error) {
      if (!error || !['EACCES', 'EPERM', 'EROFS'].includes(error.code)) throw error;
    }
    try { fs.unlinkSync(probe); } catch { /* 探针未创建或由 finally 清理 */ }
    if (!actuallyWritable) {
      console.log('  - F3c：当前平台 / 身份下 chmod 555 目录确实不可写，跳过「只读属性但可写」补充验证');
      return;
    }
    manager = makeManager();
    manager.authorizePath(attrFile);
    const staged = await manager.stageBind(attrFile, manager.issueBindToken(attrFile));
    assert.equal(staged.ok, true, JSON.stringify(staged));
    assert.equal(staged.lockSkipped, false, '实际可写的目录应正常获取旁路锁，不能按 mode 位误判只读');
    const committed = await manager.commitStagedBind(staged.stageId);
    assert.equal(committed.ok, true, JSON.stringify(committed));
    const saved = await manager.save(new TextEncoder().encode('{"name":"保存成功"}'), attrFile);
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(fs.readFileSync(attrFile, 'utf8'), '{"name":"保存成功"}');
    assert.ok(!fs.existsSync(`${attrFile}.graphcraft.lock`), '保存后应释放旁路锁');
  } finally {
    await manager?.dispose();
    try { fs.chmodSync(attrDir, dirMode || 0o755); } catch { /* 忽略 */ }
    try { fs.rmSync(attrDir, { recursive: true, force: true }); } catch { /* 忽略 */ }
  }
});

await check('F4：两阶段绑定解析失败取消后旧绑定保持；暂存期间文件变化提交返回 STAGE_STALE', async () => {
  await manager.dispose();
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
  await manager.dispose();
  manager = makeManager();
  const restored = await manager.restore(projectB);
  assert.equal(restored.ok, true, JSON.stringify(restored));
  assert.equal(manager.getLastBoundPath(), projectB);
});

await check('F5：launch 临时授权不落盘；取消 / 提交失败清理，提交成功才持久，不误删原授权或当前绑定', async () => {
  const launchBad = path.join(root, 'launch-bad.json');
  const launchGood = path.join(root, 'launch-good.json');
  const launchDefault = path.join(root, 'launch-default.json');
  const launchOtherBad = path.join(root, 'launch-other-bad.json');
  const launchStale = path.join(root, 'launch-stale.json');
  fs.writeFileSync(launchBad, '{"name":"bad"}');
  fs.writeFileSync(launchGood, '{"name":"good"}');
  fs.writeFileSync(launchDefault, '{"name":"default"}');
  fs.writeFileSync(launchOtherBad, '{"name":"other"}');
  fs.writeFileSync(launchStale, '{"name":"stale"}');
  const authFile = path.join(userDataDir, 'runtime', 'authorized-files.json');
  const readAuth = () => JSON.parse(fs.readFileSync(authFile, 'utf8'));
  const hasPath = (list, target) =>
    Array.isArray(list) && list.some((item) => typeof item === 'string' && path.resolve(item) === path.resolve(target));
  assert.equal(manager.getBoundPath(), projectB);
  assert.equal(hasPath(readAuth().paths, projectA), true, '前置：projectA 已被持久授权');

  // 不带 options 仍沿用原行为：立即持久写入授权文件。
  assert.equal(manager.authorizePath(launchDefault), true);
  assert.equal(hasPath(readAuth().paths, launchDefault), true, '默认授权仍持久化');

  // launch 临时授权：仅进程内，不写 authorized-files.json，不视为持久授权；stageBind 可消费。
  assert.equal(manager.authorizePath(launchBad, { persist: false }), true);
  assert.equal(manager.isAuthorized(launchBad), false, '临时授权不得暴露为持久授权');
  assert.equal(hasPath(readAuth().paths, launchBad), false, '临时授权不得写入授权文件');
  // 已授权路径再以临时方式授权，不改变其持久状态；后续取消也不得误删。
  assert.equal(manager.authorizePath(projectA, { persist: false }), true);
  assert.equal(manager.isAuthorized(projectA), true);
  const badStage = await manager.stageBind(launchBad, manager.issueBindToken(launchBad));
  assert.equal(badStage.ok, true, JSON.stringify(badStage));
  assert.equal(manager.getBoundPath(), projectB, '暂存不得改变当前绑定');
  manager.cancelStagedBind(badStage.stageId);
  assert.equal(manager.isAuthorized(launchBad), false, '取消后临时授权应清理');
  const afterCancel = readAuth();
  assert.equal(hasPath(afterCancel.paths, launchBad), false, '取消后授权文件仍不含失败路径');
  assert.equal(hasPath(afterCancel.paths, projectA), true, '原已授权路径不得被误删');
  assert.equal(path.resolve(afterCancel.lastBoundPath), path.resolve(projectB), 'lastBoundPath 不得受取消影响');
  assert.equal(manager.getBoundPath(), projectB);
  // 临时授权清理后，新令牌也不能绕过授权进入 stageBind。
  const retryStage = await manager.stageBind(launchBad, manager.issueBindToken(launchBad));
  assert.equal(retryStage.ok, false);
  assert.equal(retryStage.code, 'UNAUTHORIZED_PATH', '取消后不应保留可用临时授权');

  // commit STAGE_STALE 失败：临时授权清理，旧绑定不变。
  assert.equal(manager.authorizePath(launchStale, { persist: false }), true);
  const staleStage = await manager.stageBind(launchStale, manager.issueBindToken(launchStale));
  assert.equal(staleStage.ok, true, JSON.stringify(staleStage));
  fs.writeFileSync(launchStale, '{"name":"changed during stage"}');
  const staleCommit = await manager.commitStagedBind(staleStage.stageId);
  assert.equal(staleCommit.ok, false);
  assert.equal(staleCommit.code, 'STAGE_STALE');
  assert.equal(manager.isAuthorized(launchStale), false, '提交失败应清理临时授权');
  assert.equal(hasPath(readAuth().paths, launchStale), false, '提交失败不得持久授权');
  assert.equal(manager.getBoundPath(), projectB);
  // 失败后渲染层仍可能调用 cancelBind：必须幂等，不能误删其他授权。
  assert.deepEqual(manager.cancelStagedBind(staleStage.stageId), { ok: true });

  // 合法 launch 临时授权：stageBind + commit 成功后才转持久授权并写入文件。
  assert.equal(manager.authorizePath(launchGood, { persist: false }), true);
  assert.equal(hasPath(readAuth().paths, launchGood), false, '提交前不得写入授权文件');
  const goodStage = await manager.stageBind(launchGood, manager.issueBindToken(launchGood));
  assert.equal(goodStage.ok, true, JSON.stringify(goodStage));
  const committed = await manager.commitStagedBind(goodStage.stageId);
  assert.equal(committed.ok, true, JSON.stringify(committed));
  assert.equal(manager.getBoundPath(), launchGood);
  assert.equal(manager.isAuthorized(launchGood), true, '提交成功后应转为持久授权');
  const afterCommit = readAuth();
  assert.equal(hasPath(afterCommit.paths, launchGood), true, '提交成功后授权文件应包含该路径');
  assert.equal(path.resolve(afterCommit.lastBoundPath), path.resolve(launchGood));
  assert.equal(hasPath(afterCommit.paths, launchBad), false, '失败路径不得进入授权文件');
  assert.equal(hasPath(afterCommit.paths, launchStale), false, 'STAGE_STALE 路径不得进入授权文件');

  // 再次取消其他 launch 临时授权：不误删当前 / 上次绑定路径及其持久授权。
  assert.equal(manager.authorizePath(launchOtherBad, { persist: false }), true);
  const otherStage = await manager.stageBind(launchOtherBad, manager.issueBindToken(launchOtherBad));
  assert.equal(otherStage.ok, true, JSON.stringify(otherStage));
  manager.cancelStagedBind(otherStage.stageId);
  assert.equal(manager.getBoundPath(), launchGood, '取消其他临时授权不得影响当前绑定');
  assert.equal(manager.getLastBoundPath(), launchGood);
  assert.equal(manager.isAuthorized(launchGood), true, '已提交的 launch 路径保持持久授权');
  assert.equal(manager.isAuthorized(launchOtherBad), false);
  const finalAuth = readAuth();
  assert.equal(hasPath(finalAuth.paths, launchOtherBad), false);
  assert.equal(hasPath(finalAuth.paths, launchGood), true);
  assert.equal(path.resolve(finalAuth.lastBoundPath), path.resolve(launchGood));
});

await check('关闭收尾：shutdown 等待在途与排队保存完成并释放旁路锁；退出后拒绝新保存且无锁残留', async () => {
  await manager?.dispose();
  manager = makeManager();
  manager.authorizePath(projectB);
  let bound = await manager.bind(projectB, manager.issueBindToken(projectB));
  assert.equal(bound.ok, true, JSON.stringify(bound));

  const lockPath = `${projectB}.graphcraft.lock`;
  const firstText = '{"name":"关闭前第一次保存"}';
  const secondText = '{"name":"关闭前第二次保存"}';
  let releaseRename = () => {};
  let notifyRenameReached = () => {};
  const renameGate = new Promise((resolve) => { releaseRename = resolve; });
  const renameReached = new Promise((resolve) => { notifyRenameReached = resolve; });
  let firstSave;
  let secondSave;
  let shutdownPromise;
  try {
    beforeRenameHook = async () => {
      notifyRenameReached();
      await renameGate;
    };
    firstSave = manager.save(Buffer.from(firstText, 'utf8'), projectB);
    await renameReached;
    assert.ok(fs.existsSync(lockPath), '在途保存应持有旁路锁');
    secondSave = manager.save(Buffer.from(secondText, 'utf8'), projectB);
    await Promise.resolve();

    let shutdownSettled = false;
    shutdownPromise = manager.shutdown().then(
      (value) => { shutdownSettled = true; return value; },
      (error) => { shutdownSettled = true; throw error; },
    );
    await sleep(80);
    assert.equal(shutdownSettled, false, 'shutdown 必须等待在途 / 排队的保存完成，不能提前返回');
    assert.ok(fs.existsSync(lockPath), '等待期间在途保存仍持有旁路锁');
    assert.notEqual(fs.readFileSync(projectB, 'utf8'), firstText, '在途保存未放行前不得提前落盘');
    const duringShutdown = await manager.save(Buffer.from('{"name":"退出期间不应写入"}', 'utf8'), projectB);
    assert.equal(duringShutdown.ok, false, JSON.stringify(duringShutdown));
    assert.equal(duringShutdown.error, 'SHUTDOWN', '退出收尾期间不接受新保存，不重新排队建锁');

    releaseRename();
    const [firstResult, secondResult] = await Promise.all([firstSave, secondSave]);
    assert.equal(firstResult.ok, true, JSON.stringify(firstResult));
    assert.equal(secondResult.ok, true, JSON.stringify(secondResult));
    const shutdownResult = await shutdownPromise;
    assert.equal(shutdownResult.ok, true, JSON.stringify(shutdownResult));
    assert.equal(fs.readFileSync(projectB, 'utf8'), secondText, '排队中的第二次保存也必须落盘');
    assert.ok(!fs.existsSync(lockPath), 'shutdown 完成后不得残留旁路锁');
    assert.equal(manager.getBoundPath(), null, 'shutdown 完成后应重置绑定状态');

    const afterShutdown = await manager.save(Buffer.from('{"name":"退出后不应写入"}', 'utf8'), projectB);
    assert.equal(afterShutdown.ok, false, JSON.stringify(afterShutdown));
    assert.equal(afterShutdown.error, 'SHUTDOWN');
    assert.equal(fs.readFileSync(projectB, 'utf8'), secondText);
    assert.ok(!fs.existsSync(lockPath), '被拒绝的保存不得重新创建锁文件');
    const shutdownAgain = manager.shutdown();
    assert.equal(shutdownAgain, manager.shutdown(), '并发 / 重复 shutdown() 应复用同一次收尾');
    const [againA, againB] = await Promise.all([shutdownAgain, manager.shutdown()]);
    assert.equal(againA.ok, true, JSON.stringify(againA));
    assert.equal(againA.locksRemaining, 0);
    assert.equal(againB.ok, true, JSON.stringify(againB));
    assert.ok(!fs.existsSync(lockPath), '并发 / 重复调用 shutdown 必须幂等且无锁残留');

    // 新实例（模拟下次启动）可正常重新获得锁并保存。
    manager = makeManager();
    bound = await manager.bind(projectB, manager.issueBindToken(projectB));
    assert.equal(bound.ok, true, JSON.stringify(bound));
    const reopened = await manager.save(Buffer.from('{"name":"重新打开后保存"}', 'utf8'), projectB);
    assert.equal(reopened.ok, true, JSON.stringify(reopened));
    assert.equal(fs.readFileSync(projectB, 'utf8'), '{"name":"重新打开后保存"}');
    assert.ok(!fs.existsSync(lockPath), '正常释放后不得残留旁路锁');
  } finally {
    beforeRenameHook = null;
    releaseRename();
    await Promise.allSettled([firstSave, secondSave, shutdownPromise]);
  }
});

await check('关闭收尾 P1-1：stageBind 等锁期间 shutdown 不提前完成，取得锁后立即释放并以 SHUTDOWN 拒绝', async () => {
  await manager?.dispose();
  manager = null;
  const contendProject = path.join(root, 'shutdown-contend.json');
  fs.writeFileSync(contendProject, '{"name":"争用前"}', 'utf8');
  const lockPath = `${contendProject}.graphcraft.lock`;
  let holder = null;
  let waiter = null;
  let releaseRename = () => {};
  let notifyRename = () => {};
  let holderSave;
  let waiterStage;
  let waiterShutdown;
  try {
    holder = makeManager();
    holder.authorizePath(contendProject);
    const holderBound = await holder.bind(contendProject, holder.issueBindToken(contendProject));
    assert.equal(holderBound.ok, true, JSON.stringify(holderBound));
    const renameGate = new Promise((resolve) => { releaseRename = resolve; });
    const renameReached = new Promise((resolve) => { notifyRename = resolve; });
    beforeRenameHook = async () => {
      notifyRename();
      await renameGate;
    };
    holderSave = holder.save(Buffer.from('{"name":"持有者保存"}', 'utf8'), contendProject);
    await renameReached;
    assert.ok(fs.existsSync(lockPath), '前置：持有者保存应持有旁路锁');

    waiter = makeManager();
    waiter.authorizePath(contendProject);
    waiterStage = waiter.stageBind(contendProject, waiter.issueBindToken(contendProject));
    await sleep(80); // 让 waiter 进入等待旁路锁状态
    const shutdownRaw = waiter.shutdown();
    assert.equal(shutdownRaw, waiter.shutdown(), '并发 / 重复 shutdown() 应复用同一次收尾');
    let shutdownSettled = false;
    waiterShutdown = shutdownRaw.then(
      (value) => { shutdownSettled = true; return value; },
      (error) => { shutdownSettled = true; throw error; },
    );
    await sleep(120);
    assert.equal(shutdownSettled, false, 'waiter 的 shutdown 必须等待其取锁操作（pendingOps）结束，不能提前返回');
    assert.ok(fs.existsSync(lockPath), '等待期间锁仍由 holder 持有');

    releaseRename();
    const holderResult = await holderSave;
    assert.equal(holderResult.ok, true, JSON.stringify(holderResult));
    const stageResult = await waiterStage;
    assert.equal(stageResult.ok, false, JSON.stringify(stageResult));
    assert.equal(stageResult.code, 'SHUTDOWN', '关闭开始后才取得的锁应被立即释放并拒绝');
    const shutdownResult = await waiterShutdown;
    assert.equal(shutdownResult.ok, true, JSON.stringify(shutdownResult));
    assert.equal(shutdownResult.locksRemaining, 0);
    assert.ok(!fs.existsSync(lockPath), 'shutdown 完成后不得残留旁路锁');
    assert.equal(fs.readFileSync(contendProject, 'utf8'), '{"name":"持有者保存"}');
  } finally {
    beforeRenameHook = null;
    releaseRename();
    await Promise.allSettled([holderSave, waiterStage, waiterShutdown]);
    await waiter?.dispose();
    await holder?.dispose();
  }
});

await check('关闭收尾 P1-1：readPathLocked 等锁期间 shutdown 不提前完成，取得锁后立即释放并返回 SHUTDOWN', async () => {
  await manager?.dispose();
  manager = null;
  const readProject = path.join(root, 'shutdown-read.json');
  fs.writeFileSync(readProject, '{"name":"只读争用前"}', 'utf8');
  const lockPath = `${readProject}.graphcraft.lock`;
  let holder = null;
  let waiter = null;
  let releaseRename = () => {};
  let notifyRename = () => {};
  let holderSave;
  let waiterRead;
  let waiterShutdown;
  try {
    holder = makeManager();
    holder.authorizePath(readProject);
    const holderBound = await holder.bind(readProject, holder.issueBindToken(readProject));
    assert.equal(holderBound.ok, true, JSON.stringify(holderBound));
    const renameGate = new Promise((resolve) => { releaseRename = resolve; });
    const renameReached = new Promise((resolve) => { notifyRename = resolve; });
    beforeRenameHook = async () => {
      notifyRename();
      await renameGate;
    };
    holderSave = holder.save(Buffer.from('{"name":"持有者保存"}', 'utf8'), readProject);
    await renameReached;
    assert.ok(fs.existsSync(lockPath), '前置：持有者保存应持有旁路锁');

    waiter = makeManager();
    waiterRead = waiter.readPathLocked(readProject);
    await sleep(80); // 让 waiter 进入等待旁路锁状态
    const shutdownRaw = waiter.shutdown();
    assert.equal(shutdownRaw, waiter.shutdown(), '并发 / 重复 shutdown() 应复用同一次收尾');
    let shutdownSettled = false;
    waiterShutdown = shutdownRaw.then(
      (value) => { shutdownSettled = true; return value; },
      (error) => { shutdownSettled = true; throw error; },
    );
    await sleep(120);
    assert.equal(shutdownSettled, false, 'waiter 的 shutdown 必须等待 readPathLocked 的取锁操作结束，不能提前返回');
    assert.ok(fs.existsSync(lockPath), '等待期间锁仍由 holder 持有');

    releaseRename();
    const holderResult = await holderSave;
    assert.equal(holderResult.ok, true, JSON.stringify(holderResult));
    const readResult = await waiterRead;
    assert.equal(readResult.ok, false, JSON.stringify(readResult));
    assert.equal(readResult.code, 'SHUTDOWN', '关闭开始后才取得的锁应被立即释放并拒绝');
    const shutdownResult = await waiterShutdown;
    assert.equal(shutdownResult.ok, true, JSON.stringify(shutdownResult));
    assert.equal(shutdownResult.locksRemaining, 0);
    assert.ok(!fs.existsSync(lockPath), 'shutdown 完成后不得残留旁路锁');
    assert.equal(fs.readFileSync(readProject, 'utf8'), '{"name":"持有者保存"}');
  } finally {
    beforeRenameHook = null;
    releaseRename();
    await Promise.allSettled([holderSave, waiterRead, waiterShutdown]);
    await waiter?.dispose();
    await holder?.dispose();
  }
});

await check('关闭收尾：dispose() 在途保存场景下等待落盘并释放锁', async () => {
  await manager?.dispose();
  manager = null;
  const disposeProject = path.join(root, 'shutdown-dispose.json');
  fs.writeFileSync(disposeProject, '{"name":"dispose 前"}', 'utf8');
  const lockPath = `${disposeProject}.graphcraft.lock`;
  let disposeManager = null;
  let releaseRename = () => {};
  let notifyRename = () => {};
  let savePromise;
  let disposePromise;
  try {
    disposeManager = makeManager();
    disposeManager.authorizePath(disposeProject);
    const bound = await disposeManager.bind(disposeProject, disposeManager.issueBindToken(disposeProject));
    assert.equal(bound.ok, true, JSON.stringify(bound));
    const renameGate = new Promise((resolve) => { releaseRename = resolve; });
    const renameReached = new Promise((resolve) => { notifyRename = resolve; });
    beforeRenameHook = async () => {
      notifyRename();
      await renameGate;
    };
    savePromise = disposeManager.save(Buffer.from('{"name":"dispose 时保存"}', 'utf8'), disposeProject);
    await renameReached;
    let disposeSettled = false;
    disposePromise = disposeManager.dispose().then(
      (value) => { disposeSettled = true; return value; },
      (error) => { disposeSettled = true; throw error; },
    );
    await sleep(80);
    assert.equal(disposeSettled, false, 'dispose() 必须等待在途保存完成');
    assert.ok(fs.existsSync(lockPath), '等待期间在途保存仍持有旁路锁');
    releaseRename();
    const saveResult = await savePromise;
    assert.equal(saveResult.ok, true, JSON.stringify(saveResult));
    const disposeResult = await disposePromise;
    assert.equal(disposeResult.ok, true, JSON.stringify(disposeResult));
    assert.equal(disposeResult.locksRemaining, 0);
    assert.equal(fs.readFileSync(disposeProject, 'utf8'), '{"name":"dispose 时保存"}');
    assert.ok(!fs.existsSync(lockPath), 'dispose() 完成后不得残留旁路锁');
  } finally {
    beforeRenameHook = null;
    releaseRename();
    await Promise.allSettled([savePromise, disposePromise]);
    await disposeManager?.dispose();
  }
});

await check('关闭收尾 P1-2/P1-3：超时强制释放后，迟到的旧保存 release 不得误删新持有者的锁', async () => {
  await manager?.dispose();
  manager = null;
  const timeoutProject = path.join(root, 'shutdown-timeout.json');
  fs.writeFileSync(timeoutProject, '{"name":"超时前"}', 'utf8');
  const lockPath = `${timeoutProject}.graphcraft.lock`;
  let oldManager = null;
  let freshManager = null;
  let releaseOld = () => {};
  let notifyOld = () => {};
  let releaseFresh = () => {};
  let notifyFresh = () => {};
  let oldSave;
  let freshSave;
  try {
    oldManager = makeManager({ shutdownWaitMs: 80 });
    oldManager.authorizePath(timeoutProject);
    const oldBound = await oldManager.bind(timeoutProject, oldManager.issueBindToken(timeoutProject));
    assert.equal(oldBound.ok, true, JSON.stringify(oldBound));
    const oldGate = new Promise((resolve) => { releaseOld = resolve; });
    const oldReached = new Promise((resolve) => { notifyOld = resolve; });
    beforeRenameHook = async () => {
      notifyOld();
      await oldGate;
    };
    oldSave = oldManager.save(Buffer.from('{"name":"超时旧保存"}', 'utf8'), timeoutProject);
    await oldReached;
    assert.ok(fs.existsSync(lockPath), '前置：旧保存应持有旁路锁');

    const oldShutdownExited = await oldManager.shutdown().then(
      () => ({ rejected: false }),
      (error) => ({ rejected: true, error }),
    );
    assert.equal(oldShutdownExited.rejected, true, '超时后 shutdown 应以错误结束而不是假装成功');
    assert.equal(oldShutdownExited.error.code, 'SHUTDOWN_TIMEOUT');
    assert.ok(!fs.existsSync(lockPath), '超时后应同步兜底移除本进程持有的锁');

    // 旧保存仍卡在自己的 rename gate（其锁对象已被强制释放）；此时新 manager 在旧保存尚未结束时取得同一路径的新锁。
    const freshGate = new Promise((resolve) => { releaseFresh = resolve; });
    const freshReached = new Promise((resolve) => { notifyFresh = resolve; });
    beforeRenameHook = async () => {
      notifyFresh();
      await freshGate;
    };
    freshManager = makeManager();
    freshManager.authorizePath(timeoutProject);
    const freshBound = await freshManager.bind(timeoutProject, freshManager.issueBindToken(timeoutProject));
    assert.equal(freshBound.ok, true, JSON.stringify(freshBound));
    freshSave = freshManager.save(Buffer.from('{"name":"新持有者保存"}', 'utf8'), timeoutProject);
    await freshReached;
    assert.ok(fs.existsSync(lockPath), '新持有者应持有新的锁');
    const freshLock = fs.readFileSync(lockPath, 'utf8');

    // 放行旧保存：它完成 rename 后执行迟到的异步 release；旧 release 发现已被强制释放，不得触碰新锁。
    releaseOld();
    const oldResult = await oldSave;
    assert.equal(oldResult.ok, true, JSON.stringify(oldResult));
    assert.equal(fs.existsSync(lockPath), true, '旧保存迟到的 release 不得删除新持有者的锁');
    assert.equal(fs.readFileSync(lockPath, 'utf8'), freshLock, '新持有者的锁内容必须保持不变');

    // 放行新保存：磁盘已被旧保存改名，rename 前 CAS 拒绝覆盖并正常释放新锁，最终无锁残留。
    releaseFresh();
    const freshResult = await freshSave;
    assert.equal(freshResult.ok, false, JSON.stringify(freshResult));
    assert.equal(freshResult.error, 'EXTERNAL_CONFLICT');
    assert.ok(!fs.existsSync(lockPath), '新持有者释放后不得残留旁路锁');
    assert.equal(fs.readFileSync(timeoutProject, 'utf8'), '{"name":"超时旧保存"}');
  } finally {
    beforeRenameHook = null;
    releaseOld();
    releaseFresh();
    await Promise.allSettled([oldSave, freshSave]);
    await freshManager?.dispose();
  }
});

await check('关闭收尾：所有用例结束后工作目录无 *.graphcraft.lock 与 *.tmp 残留', async () => {
  await manager?.dispose();
  const leftovers = listArtifacts(root);
  assert.deepEqual(leftovers, [], `不应残留锁或临时文件：${leftovers.join(', ')}`);
});

fs.rmSync(root, { recursive: true, force: true });
const failed = results.filter((item) => !item.ok);
console.log(`\nproject-file: ${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) process.exitCode = 1;
