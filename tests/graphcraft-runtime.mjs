import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url, { interopDefault: true });
const runtime = await jiti.import('../src/application/runtime/graphCraftRuntime.ts');

const app = await runtime.createGraphCraftRuntime();
assert.ok(app.ctx.graphcraftEditorSession);
assert.ok(app.ctx.graphcraftHistory);
assert.ok(app.ctx.graphcraftProjectStore);
assert.ok(app.ctx.graphcraftCommands);

const command = { id: 'test-command', execute: (session) => session.setProjectPath('memory://test') };
const disposeCommand = app.ctx.graphcraftCommands.register(command);
assert.equal(await app.ctx.graphcraftCommands.execute('test-command', app.ctx.graphcraftEditorSession), true);
assert.equal(app.ctx.graphcraftEditorSession.getState().projectPath, 'memory://test');
assert.equal(app.ctx.graphcraftCommands.list().length, 1);
disposeCommand();
assert.equal(app.ctx.graphcraftCommands.get('test-command'), undefined);

const first = app.ctx.graphcraftEditorSession.getSnapshot();
const second = { ...first, layout: { ...first.layout } };
app.ctx.graphcraftEditorSession.commitMutation(() => second);
assert.equal(app.ctx.graphcraftHistory.canUndo, true);
assert.equal(app.ctx.graphcraftHistory.undo(), true);
assert.equal(app.ctx.graphcraftHistory.redo(), true);

assert.strictEqual(app.plugins.list(), app.plugins.list(), 'plugin snapshots are stable until change');
assert.equal(app.plugins.list().length, 6);
assert.ok(app.plugins.list().every((item) => item.status === 'active'));
let updates = 0;
const unsubscribe = app.plugins.subscribe(() => { updates += 1; });
await assert.rejects(() => app.plugins.setEnabled('graphcraft.editor-session', false), /核心插件/);
await assert.rejects(() => app.plugins.reload('graphcraft.history'), /核心插件/);
await assert.rejects(() => app.plugins.setEnabled('missing', true), /未知插件/);
await app.plugins.setEnabled('graphcraft.png-export', false);
assert.equal(app.ctx.get('graphcraftPngExport'), undefined);
assert.equal(app.plugins.list().find((item) => item.id === 'graphcraft.png-export').status, 'disabled');
await app.plugins.setEnabled('graphcraft.png-export', true);
assert.ok(app.ctx.get('graphcraftPngExport'));
assert.ok(app.ctx.get('graphcraftAutosave'));
await app.plugins.reload('graphcraft.png-export');
assert.ok(app.ctx.get('graphcraftPngExport'));
await Promise.all([
  app.plugins.setEnabled('graphcraft.png-export', false),
  app.plugins.setEnabled('graphcraft.png-export', true),
]);
assert.equal(app.plugins.list().find((item) => item.id === 'graphcraft.png-export').status, 'active');
assert.ok(updates >= 8);
unsubscribe();

const session = app.ctx.graphcraftEditorSession;
const retainedState = session.getState();
assert.strictEqual(session.getState(), retainedState);
let resetNotifications = 0;
const stop = session.subscribe(() => { resetNotifications += 1; });
session.reset(first);
assert.equal(resetNotifications, 1, 'reset publishes once');
stop();
await app.dispose();
await app.dispose();
assert.equal(app.fiber.state, 4);
assert.equal(app.ctx.get('graphcraftEditorSession'), undefined);
assert.equal(app.ctx.get('graphcraftPngExport'), undefined);
assert.equal(app.ctx.get('graphcraftAutosave'), undefined);
assert.ok(app.plugins.list().every((item) => item.status === 'disabled'));
await assert.rejects(() => app.plugins.setEnabled('graphcraft.png-export', true), /宿主已关闭/);
console.log('graphcraft-runtime: all assertions passed');
