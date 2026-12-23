#!/usr/bin/env node
/** CLI 桥宿主一致性回归（纯模型，不启动 Electron）：工程切换 / 稳定落盘 / 回滚安全。 */
import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url, { interopDefault: true });
const hostMod = await jiti.import('../src/application/cliHost.ts');
const revMod = await jiti.import('../src/application/commands/rev.ts');
const serialize = await jiti.import('../src/loom/serialize.ts');
const runtimeMod = await jiti.import('../src/application/runtime/graphCraftRuntime.ts');

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.error(`  ✗ ${name}\n      ${error instanceof Error ? error.stack || error.message : String(error)}`);
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.error(`  ✗ ${name}\n      ${error instanceof Error ? error.stack || error.message : String(error)}`);
  }
}

function makeState(project) {
  return { snapshot: project.snapshot, view: project.view, pathNow: '/tmp/A.json', transient: false, epoch: 1 };
}

function makeHost(state, overrides = {}) {
  const undo = [];
  const history = [];
  const deps = {
    getSnapshot: () => state.snapshot,
    getView: () => state.view,
    getProjectPath: () => state.pathNow,
    getProjectEpoch: () => state.epoch,
    hasTransient: () => state.transient,
    applySnapshot: (next) => {
      history.push(state.snapshot);
      state.snapshot = next;
    },
    undoLast: () => {
      undo.push(state.snapshot);
      const prev = history.pop();
      if (!prev) return false;
      state.snapshot = prev;
      return true;
    },
    flush: async () => ({ ok: true, snapshot: state.snapshot, view: state.view, projectPath: state.pathNow }),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
    ...overrides,
  };
  return { host: hostMod.createCliHost(deps), undo, history, deps };
}

const blankA = serialize.createBlankProject();
const blankB = serialize.createBlankProject();

await checkAsync('A5：transient 等待期间切到工程 B → 返回 NOT_OWNER，CLI 修改不写入 B', async () => {
  const state = makeState(blankA);
  state.transient = true;
  const { host, history } = makeHost(state);
  const pending = host.handle('exec', {
    ops: [{ command: 'element.add', args: { type: '物品', name: 'A的CLI写入' } }],
    mode: 'single',
    expectedProjectPath: '/tmp/A.json',
    expectedEpoch: 1,
  });
  await new Promise((resolve) => setTimeout(resolve, 15));
  state.snapshot = blankB.snapshot;
  state.view = blankB.view;
  state.pathNow = '/tmp/B.json';
  state.epoch = 2;
  state.transient = false;
  const response = await pending;
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'NOT_OWNER');
  assert.equal(history.length, 0, '不得提交任何快照');
  assert.equal(state.snapshot, blankB.snapshot, '工程 B 状态保持不变');
  assert.ok(!state.snapshot.doc.types.find((t) => t.name === '物品')?.elements['A的CLI写入']);
});

await checkAsync('A5：绑定 epoch 不匹配直接拒绝（不等待、不提交）', async () => {
  const state = makeState(blankA);
  const { host, history } = makeHost(state);
  const response = await host.handle('exec', {
    ops: [{ command: 'element.add', args: { type: '物品', name: '不应写入' } }],
    mode: 'single',
    expectedProjectPath: '/tmp/A.json',
    expectedEpoch: 99,
  });
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'NOT_OWNER');
  assert.equal(history.length, 0);
  assert.ok(!state.snapshot.doc.types.find((t) => t.name === '物品')?.elements['不应写入']);
});

await checkAsync('A3：保存期间 UI 又有提交 → 循环 flush，直到落盘快照 = 当前快照，返回匹配 rev', async () => {
  const state = makeState(blankA);
  let disk = null;
  let flushCount = 0;
  let releaseFirst;
  let firstStarted;
  const firstGate = new Promise((resolve) => { firstStarted = resolve; });
  const { host, deps } = makeHost(state, {
    flush: async () => {
      const captured = state.snapshot;
      const capturedView = state.view;
      flushCount += 1;
      if (flushCount === 1) {
        firstStarted();
        await new Promise((resolve) => { releaseFirst = resolve; });
      }
      disk = { snapshot: captured, view: capturedView };
      return { ok: true, snapshot: captured, view: capturedView, projectPath: state.pathNow };
    },
  });
  const pending = host.handle('exec', {
    ops: [{ command: 'element.add', args: { type: '物品', name: 'CLI元素' } }],
    mode: 'single',
    expectedProjectPath: '/tmp/A.json',
    expectedEpoch: 1,
  });
  await firstGate;
  // 模拟 CLI flush 等待磁盘期间用户又改名
  state.snapshot = { ...state.snapshot, doc: { ...state.snapshot.doc, name: 'UI同时改名' } };
  releaseFirst();
  const response = await pending;
  assert.equal(response.ok, true, JSON.stringify(response));
  assert.ok(flushCount >= 2, `应继续 flush 最新状态，实际次数 ${flushCount}`);
  assert.ok(disk.snapshot === state.snapshot, '最终落盘快照应等于当前快照');
  assert.equal(disk.snapshot.doc.name, 'UI同时改名');
  assert.ok(disk.snapshot.doc.types.find((t) => t.name === '物品')?.elements['CLI元素']);
  assert.equal(response.rev, revMod.projectRev(state.snapshot, state.view));
  assert.equal(response.rev, revMod.projectRev(disk.snapshot, disk.view));
  assert.ok(deps);
});

await checkAsync('A4：保存失败且期间有用户编辑 → 不 blind undo；无法恢复时明确报错并保留编辑', async () => {
  const state = makeState(blankA);
  let flushCount = 0;
  let firstStarted;
  let releaseFirst;
  const firstGate = new Promise((resolve) => { firstStarted = resolve; });
  const { host, undo, history } = makeHost(state, {
    flush: async () => {
      flushCount += 1;
      if (flushCount === 1) {
        firstStarted();
        await new Promise((resolve) => { releaseFirst = resolve; });
      }
      return { ok: false, reason: 'simulated-write-failed' };
    },
  });
  const pending = host.handle('exec', {
    ops: [{ command: 'element.add', args: { type: '物品', name: 'CLI元素' } }],
    mode: 'single',
    expectedProjectPath: '/tmp/A.json',
    expectedEpoch: 1,
  });
  await firstGate;
  // 用户编辑（不是通过 CLI 的 applySnapshot，但会替换当前快照）
  state.snapshot = { ...state.snapshot, doc: { ...state.snapshot.doc, name: 'UI用户改名' } };
  releaseFirst();
  const response = await pending;
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'IO_ERROR');
  assert.equal(response.error.details.rollbackSkipped, true);
  assert.equal(response.error.details.applied, true);
  assert.equal(undo.length, 0, '不得调用 undoLast（会误撤销用户改动）');
  assert.ok(history.length === 1, 'CLI 提交保留在历史中');
  assert.equal(state.snapshot.doc.name, 'UI用户改名');
  assert.ok(state.snapshot.doc.types.find((t) => t.name === '物品')?.elements['CLI元素'], 'CLI 修改仍保留在内存');
});

await checkAsync('A4：保存失败且无并发编辑 → 安全回滚本次 CLI 提交并报错', async () => {
  const state = makeState(blankA);
  let flushCount = 0;
  const { host, undo } = makeHost(state, {
    flush: async () => {
      flushCount += 1;
      return { ok: false, reason: 'simulated-write-failed' };
    },
  });
  const before = state.snapshot;
  const response = await host.handle('exec', {
    ops: [{ command: 'element.add', args: { type: '物品', name: '回滚元素' } }],
    mode: 'single',
    expectedProjectPath: '/tmp/A.json',
    expectedEpoch: 1,
  });
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'IO_ERROR');
  assert.equal(response.error.details.rolledBack, true);
  assert.equal(state.snapshot, before, '无并发编辑时回滚到 CLI 提交前快照');
  assert.ok(undo.length === 1, 'undoLast 只调用一次');
  assert.ok(flushCount >= 2, '回滚后尝试把回滚快照写回/恢复');
});

await checkAsync('describe 不触发保存，返回当前 rev / 工程 / epoch', async () => {
  const state = makeState(blankA);
  const { host } = makeHost(state);
  const response = await host.handle('describe', {});
  assert.equal(response.ok, true);
  assert.equal(response.data.projectPath, '/tmp/A.json');
  assert.equal(response.data.epoch, 1);
  assert.equal(response.rev, revMod.projectRev(state.snapshot, state.view));
});

await checkAsync('F5：超时取消/截止时间过期 → 渲染层在提交前放弃（不提交、不改状态）', async () => {
  const state = makeState(blankA);
  state.transient = true;
  const { host, history } = makeHost(state);
  let cancelled = false;
  const pending = host.handle(
    'exec',
    {
      ops: [{ command: 'element.add', args: { type: '物品', name: '不应提交' } }],
      mode: 'single',
      expectedProjectPath: '/tmp/A.json',
      expectedEpoch: 1,
    },
    { requestId: 1, isCancelled: () => cancelled },
  );
  await new Promise((resolve) => setTimeout(resolve, 15));
  cancelled = true;
  state.transient = false;
  const response = await pending;
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'CANCELLED');
  assert.equal(history.length, 0, '取消后不得提交');
  assert.ok(!state.snapshot.doc.types.find((t) => t.name === '物品')?.elements['不应提交']);
  // 已过 deadline 同样放弃
  const state2 = makeState(blankA);
  const { host: host2, history: history2 } = makeHost(state2);
  const expired = await host2.handle(
    'exec',
    { ops: [{ command: 'element.add', args: { type: '物品', name: '过期请求' } }], mode: 'single' },
    { deadline: Date.now() - 1 },
  );
  assert.equal(expired.ok, false);
  assert.equal(expired.error.code, 'CANCELLED');
  assert.equal(history2.length, 0);
});

await checkAsync('F6：暂停（外部冲突）期间 saveNow 不解除 pause 且拒绝写盘；markClean 后恢复保存', async () => {
  const blank = serialize.createBlankProject();
  const runtime = await runtimeMod.createGraphCraftRuntime({
    initial: blank.snapshot,
    initialView: blank.view,
    projectPath: '/tmp/pause-test.json',
  });
  try {
    const writes = [];
    runtime.ctx.graphcraftProjectStore.provideImplementation({
      load: () => null,
      save: () => ({ ok: true, savedAt: Date.now() }),
    });
    runtime.ctx.graphcraftAutosave.setFileWriter(async (snap, view, projectPath) => {
      writes.push({ name: snap.doc.name, projectPath });
      return { ok: true };
    });
    const session = runtime.ctx.graphcraftEditorSession;
    const autosave = runtime.ctx.graphcraftAutosave;
    session.runMutation(() => ({ ...blank.snapshot, doc: { ...blank.snapshot.doc, name: 'pending-edit' } }));
    autosave.pause();
    assert.equal(autosave.hasPendingTimer(), false, 'pause 应取消 debounce 定时器');
    const blocked = await autosave.saveNow();
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'paused-external-conflict');
    assert.equal(writes.length, 0, 'pause 期间不得写盘');
    assert.equal(autosave.hasUnsavedChanges(), true, '暂停拒绝写盘后仍为未保存');
    // 处理完冲突后 markClean 解除 pause 并可继续保存
    autosave.markClean({ persistLocal: false });
    assert.equal(autosave.hasUnsavedChanges(), false);
    session.runMutation(() => ({ ...session.getSnapshot(), doc: { ...session.getSnapshot().doc, name: 'after-conflict' } }));
    const ok = await autosave.saveNow();
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(writes.length, 1);
    assert.equal(writes[0].name, 'after-conflict');
  } finally {
    await runtime.dispose();
  }
});

await checkAsync('A1/F8：关闭前 flush 失败由渲染层返回 IO_ERROR（主进程据此阻止关闭）', async () => {
  const state = makeState(blankA);
  const { host } = makeHost(state, {
    flush: async () => ({ ok: false, reason: 'simulated-write-failed' }),
  });
  const response = await host.handle('flush', {});
  assert.equal(response.ok, false);
  assert.equal(response.error.code, 'IO_ERROR');
  assert.match(response.error.message, /保存工程文件失败/);
  // 正常 flush 返回 ok 与当前 rev
  const stateOk = makeState(blankA);
  const { host: okHost } = makeHost(stateOk);
  const ok = await okHost.handle('flush', {});
  assert.equal(ok.ok, true);
  assert.equal(ok.rev, revMod.projectRev(stateOk.snapshot, stateOk.view));
});

const failed = results.filter((item) => !item.ok);
console.log(`\ncli-host: ${results.length - failed.length}/${results.length} 通过`);
if (failed.length > 0) process.exitCode = 1;
