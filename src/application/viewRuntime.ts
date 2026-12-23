/**
 * 与视图框架无关的运行时状态桥。
 *
 * 这是 GraphCraft 的最小 Cordis 风格垂直切片：状态由运行时持有，视图只通过
 * subscribe/getState 观察，不拥有可写镜像。每次挂载都返回 disposer，确保卸载时
 * 订阅和 DOM 副作用可逆。该模块不依赖 React、Electron 或 Cordis。
 */

export type StateUpdater<State> = State | ((current: State) => State);
export type StateListener<State> = (state: State, previous: State) => void;

export interface ViewMount<State> {
  mount(runtime: ViewRuntime<State>, root: HTMLElement): () => void;
}

export class ViewRuntime<State> {
  private state: State;
  private readonly listeners = new Set<StateListener<State>>();
  private disposed = false;

  constructor(initial: State) {
    this.state = initial;
  }

  getState(): State {
    return this.state;
  }

  setState(updater: StateUpdater<State>): boolean {
    this.assertActive();
    const previous = this.state;
    const next = typeof updater === 'function'
      ? (updater as (current: State) => State)(previous)
      : updater;
    if (Object.is(previous, next)) return false;
    this.state = next;
    for (const listener of [...this.listeners]) listener(next, previous);
    return true;
  }

  subscribe(listener: StateListener<State>): () => void {
    this.assertActive();
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  mount(root: HTMLElement, view: ViewMount<State>): () => void {
    this.assertActive();
    const disposeView = view.mount(this, root);
    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      disposeView();
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('ViewRuntime 已销毁');
  }
}

export function createViewRuntime<State>(initial: State): ViewRuntime<State> {
  return new ViewRuntime(initial);
}

/**
 * 创建一个最小 vanilla DOM 视图。render 返回可选清理器；状态变化只触发该视图
 * 的 render，不会复制状态。适合在不引入 React 的页面、插件预览和测试中使用。
 */
export function vanillaView<State>(
  render: (root: HTMLElement, state: State) => void | (() => void),
): ViewMount<State> {
  return {
    mount(runtime, root) {
      let cleanup = render(root, runtime.getState());
      const unsubscribe = runtime.subscribe((state) => {
        if (cleanup) cleanup();
        cleanup = render(root, state);
      });
      return () => {
        unsubscribe();
        if (cleanup) cleanup();
        cleanup = undefined;
      };
    },
  };
}
