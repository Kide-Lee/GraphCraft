import assert from 'node:assert/strict';
import { createJiti } from 'jiti';
const jiti = createJiti(import.meta.url);
const { createViewRuntime, vanillaView } = await jiti.import('../src/application/viewRuntime.ts');

const root = {
  textContent: '',
  listeners: new Map(),
  addEventListener(name, listener) { this.listeners.set(name, listener); },
  removeEventListener(name) { this.listeners.delete(name); },
};

const runtime = createViewRuntime({ count: 0 });
const seen = [];
const unsubscribe = runtime.subscribe((state, previous) => seen.push([state.count, previous.count]));
const disposeView = runtime.mount(root, vanillaView((element, state) => {
  element.textContent = String(state.count);
}));
assert.equal(root.textContent, '0');
runtime.setState((state) => ({ count: state.count + 1 }));
assert.equal(root.textContent, '1');
assert.deepEqual(seen, [[1, 0]]);
disposeView();
runtime.setState({ count: 2 });
assert.equal(root.textContent, '1');
unsubscribe();
runtime.dispose();
assert.throws(() => runtime.getState() && runtime.setState({ count: 3 }), /已销毁/);
console.log('view-runtime: all assertions passed');
