import assert from 'node:assert/strict';
import { createJiti } from 'jiti';

const jiti = createJiti(import.meta.url);
const { EditorController } = await jiti.import('../src/application/editorController.ts');
const { createBlankEditorSnapshot } = await jiti.import('../src/loom/document.ts');
const seed = () => createBlankEditorSnapshot();
const named = (state, name) => ({ ...state, doc: { ...state.doc, name } });
let passed = 0;
function check(name, action) {
  action();
  passed++;
  console.log(`PASS ${name}`);
}

check('commit/undo/redo and no-op identity', () => {
  const first = seed();
  const editor = new EditorController(first);
  assert.equal(editor.commitSnapshot(first), false);
  assert.equal(editor.canUndo, false);
  editor.commitSnapshot(named(first, 'next'));
  assert.equal(editor.canUndo, true);
  assert.equal(editor.undo(), true);
  assert.equal(editor.getSnapshot().doc, first.doc);
  assert.equal(editor.canRedo, true);
  editor.redo();
  assert.equal(editor.getSnapshot().doc.name, 'next');
  assert.equal(editor.canRedo, false);
});

check('same key coalesces with rolling 900ms window, exact boundary separates', () => {
  let now = 0;
  const editor = new EditorController(seed(), { now: () => now });
  editor.commitSnapshot(named(editor.getSnapshot(), 'a'), { historyKey: 'name' });
  now = 899;
  editor.commitSnapshot(named(editor.getSnapshot(), 'b'), { historyKey: 'name' });
  assert.equal(editor.historyLength, 1);
  now = 1799;
  editor.commitSnapshot(named(editor.getSnapshot(), 'c'), { historyKey: 'name' });
  assert.equal(editor.historyLength, 2);
  editor.undo();
  assert.equal(editor.getSnapshot().doc.name, 'b');
});

check('different and absent history keys separate edits', () => {
  const editor = new EditorController(seed(), { now: () => 0 });
  for (const [name, key] of [['a', 'a'], ['b', 'b'], ['c', undefined], ['d', 'b']]) {
    editor.commitSnapshot(named(editor.getSnapshot(), name), { historyKey: key });
  }
  assert.equal(editor.historyLength, 4);
});

check('new edit after undo clears redo and does not coalesce across undo', () => {
  const editor = new EditorController(seed(), { now: () => 0 });
  editor.commitSnapshot(named(editor.getSnapshot(), 'a'), { historyKey: 'name' });
  editor.undo();
  editor.commitSnapshot(named(editor.getSnapshot(), 'b'), { historyKey: 'name' });
  assert.equal(editor.canRedo, false);
  assert.equal(editor.historyLength, 1);
});

check('history is capped at 100 snapshots', () => {
  const editor = new EditorController(seed());
  for (let i = 0; i < 120; i++) editor.commitSnapshot(named(editor.getSnapshot(), String(i)));
  assert.equal(editor.historyLength, 100);
  for (let i = 0; i < 100; i++) assert.equal(editor.undo(), true);
  assert.equal(editor.getSnapshot().doc.name, '19');
  assert.equal(editor.undo(), false);
});

check('transient updates publish immediately but finish creates one undo entry', () => {
  const first = seed();
  const editor = new EditorController(first);
  editor.beginTransient();
  editor.setTransient(named(editor.getSnapshot(), 'preview 1'));
  editor.beginTransient(); // 重入不覆盖最初手势起点
  editor.setTransient(named(editor.getSnapshot(), 'preview 2'));
  assert.equal(editor.historyLength, 0);
  assert.equal(editor.getState().snapshot.doc.name, 'preview 2');
  const beforeEnd = editor.getState();
  assert.equal(editor.endTransient(), true);
  assert.notEqual(editor.getState(), beforeEnd); // 只有历史变化也必须触发 React 订阅
  assert.equal(editor.getState().canUndo, true);
  assert.equal(editor.historyLength, 1);
  assert.equal(editor.endTransient(), false);
  editor.undo();
  assert.equal(editor.getSnapshot().doc, first.doc);
  editor.redo();
  assert.equal(editor.getSnapshot().doc.name, 'preview 2');
});

check('empty transient is no-op; completed gesture clears redo', () => {
  const editor = new EditorController(seed());
  editor.beginTransient();
  assert.equal(editor.endTransient(), false);
  editor.commitSnapshot(named(editor.getSnapshot(), 'a'));
  editor.undo();
  editor.beginTransient();
  editor.setTransient(named(editor.getSnapshot(), 'b'));
  editor.endTransient();
  assert.equal(editor.canRedo, false);
});

check('reset clears history, gesture and coalescing even for same snapshot', () => {
  const editor = new EditorController(seed(), { now: () => 0 });
  editor.commitSnapshot(named(editor.getSnapshot(), 'a'), { historyKey: 'name' });
  editor.beginTransient();
  const current = editor.getSnapshot();
  const before = editor.getState();
  editor.reset(current);
  assert.notEqual(editor.getState(), before);
  assert.equal(editor.canUndo, false);
  assert.equal(editor.canRedo, false);
  assert.equal(editor.hasTransient, false);
  editor.commitSnapshot(named(current, 'b'), { historyKey: 'name' });
  assert.equal(editor.historyLength, 1);
});

check('mutation reads latest snapshot, supports result and prepare, exceptions are atomic', () => {
  const editor = new EditorController(seed());
  editor.runMutation(previous => named(previous, 'a'));
  editor.runMutation(previous => {
    assert.equal(previous.doc.name, 'a');
    return { state: named(previous, 'b'), created: [{ type: 'T', name: 'N' }] };
  }, { prepare: (next, created) => named(next, next.doc.name + created[0].name) });
  assert.equal(editor.getSnapshot().doc.name, 'bN');
  const before = editor.getState();
  assert.throws(() => editor.runMutation(() => { throw new Error('invalid'); }));
  assert.throws(() => editor.runMutation(previous => named(previous, 'not committed'), {
    prepare: () => { throw new Error('layout failed'); },
  }));
  assert.equal(editor.getState(), before);
});

check('subscriptions are stable, synchronous and removable', () => {
  const editor = new EditorController(seed());
  assert.equal(editor.getState(), editor.getState());
  let calls = 0;
  const remove = editor.subscribe(() => {
    calls++;
    assert.equal(editor.getState().snapshot, editor.getSnapshot());
  });
  editor.commitSnapshot(named(editor.getSnapshot(), 'a'));
  assert.equal(calls, 1);
  remove();
  editor.undo();
  assert.equal(calls, 1);
});

check('UI replacement is not history; undo preserves latest UI', () => {
  const editor = new EditorController(seed());
  editor.commitSnapshot(named(editor.getSnapshot(), 'a'));
  const current = editor.getSnapshot();
  editor.replaceSnapshot({ ...current, layout: { ...current.layout, ui: {
    ...current.layout.ui, sidebarOpen: true, activeType: 'missing',
  } } });
  assert.equal(editor.historyLength, 1);
  editor.undo();
  assert.equal(editor.getSnapshot().layout.ui.sidebarOpen, true);
  assert.notEqual(editor.getSnapshot().layout.ui.activeType, 'missing');
});

check('mapHistory transforms both undo and redo without adding entries', () => {
  const editor = new EditorController(seed());
  editor.commitSnapshot(named(editor.getSnapshot(), 'a'));
  editor.commitSnapshot(named(editor.getSnapshot(), 'b'));
  editor.undo();
  editor.mapHistory(state => named(state, state.doc.name + ':rebased'));
  editor.redo();
  assert.equal(editor.getSnapshot().doc.name, 'b:rebased');
  editor.undo();
  editor.undo();
  assert.ok(editor.getSnapshot().doc.name.endsWith(':rebased'));
});

console.log(`EditorController: ${passed}/${passed} passed`);
