import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';

/**
 * 「捏起卡片拖动排序」共用的交互内核：
 *
 * 1. 按下后越过阈值才开始拖动，普通点击不受影响；
 * 2. 拖动时原位置变成一块等高的占位（虚线空隙），卡片本体由调用方渲染成跟随指针的幽灵；
 * 3. 指针跨过相邻卡片中线时占位换位，其余卡片用 FLIP 位移补间，出现「被挤开让位」的效果；
 * 4. 松手时把最终顺序交给 onCommit，取消或未移动则不改动任何数据。
 */
export interface LiftDragState {
  id: string;
  /** 指针在视口中的位置 */
  point: { x: number; y: number };
  /** 按下点相对卡片左上角的偏移：幽灵卡片用同样的偏移跟随指针，像被捏住一角 */
  grab: { x: number; y: number };
  /** 卡片尺寸：幽灵卡片按原尺寸渲染 */
  size: { width: number; height: number };
}

interface LiftReorderOptions {
  /** 当前显示顺序（唯一数据源） */
  ids: string[];
  axis: 'x' | 'y';
  containerRef: RefObject<HTMLElement | null>;
  /** 参与排序的元素选择器 */
  itemSelector: string;
  /** 元素上记录 id 的属性名，例如 data-library-entry-id */
  dataAttribute: string;
  /** 落在这些子元素上时不要开始拖动（按钮、输入框等） */
  ignoreSelector?: string;
  /** 越过多少像素才算拖动 */
  threshold?: number;
  onCommit: (orderedIds: string[]) => void;
  /**
   * 拖出列表、落到外部目标上时放弃排序，改为交给外部处理。
   * 例如左栏卡片拖到左侧的分类按钮上 = 移动到该分类。
   */
  externalDrop?: {
    /** 外部目标选择器（只匹配可投放的、带值的元素） */
    selector: string;
    /** 外部目标上记录值的属性名 */
    dataAttribute: string;
    onDrop: (draggedId: string, value: string) => void;
  };
}

interface DragSession {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  grab: { x: number; y: number };
  size: { width: number; height: number };
  active: boolean;
  element: HTMLElement;
}

function clampIndex(index: number, length: number): number {
  return Math.max(0, Math.min(length, index));
}

/** 把 draggedId 插到 list（不含它自己）的第 index 位。 */
export function insertAt(list: string[], index: number, draggedId: string): string[] {
  const next = [...list];
  next.splice(clampIndex(index, next.length), 0, draggedId);
  return next;
}

export function useLiftReorder({
  ids,
  axis,
  containerRef,
  itemSelector,
  dataAttribute,
  ignoreSelector,
  threshold = 5,
  onCommit,
  externalDrop,
}: LiftReorderOptions) {
  const [drag, setDrag] = useState<LiftDragState | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  /** 指针当前停在的外部投放目标（值是目标上的 dataAttribute） */
  const [externalTarget, setExternalTarget] = useState<string | null>(null);
  const sessionRef = useRef<DragSession | null>(null);
  const idsRef = useRef(ids);
  idsRef.current = ids;
  const dropIndexRef = useRef<number | null>(null);
  dropIndexRef.current = dropIndex;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;
  const cleanupRef = useRef<(() => void) | null>(null);
  const suppressClickRef = useRef(false);
  const positionsRef = useRef<Map<string, number>>(new Map());
  const externalTargetRef = useRef<string | null>(null);

  useEffect(() => () => cleanupRef.current?.(), []);

  /** 读取元素在容器中的布局位置：先把进行中的 FLIP transform 摘掉再测量。 */
  const measure = (element: HTMLElement): { start: number; size: number } => {
    const saved = element.style.transform;
    const savedTransition = element.style.transition;
    element.style.transform = 'none';
    element.style.transition = 'none';
    const rect = element.getBoundingClientRect();
    element.style.transform = saved;
    element.style.transition = savedTransition;
    return axis === 'y'
      ? { start: rect.top, size: rect.height }
      : { start: rect.left, size: rect.width };
  };

  const itemsInContainer = (): HTMLElement[] => {
    const container = containerRef.current;
    if (!container) return [];
    return Array.from(container.querySelectorAll<HTMLElement>(itemSelector));
  };

  /** 指针当前落在「其余卡片」中的插入序号。 */
  const indexAt = (clientX: number, clientY: number, draggedId: string): number => {
    const center = axis === 'y' ? clientY : clientX;
    let index = 0;
    for (const element of itemsInContainer()) {
      if (element.getAttribute(dataAttribute) === draggedId) continue;
      const { start, size } = measure(element);
      if (center > start + size / 2) index += 1;
    }
    return index;
  };

  /** 指针下方的外部投放目标；没有命中返回 null。 */
  const externalTargetAt = (clientX: number, clientY: number): string | null => {
    if (!externalDrop) return null;
    const element = document.elementFromPoint(clientX, clientY) as HTMLElement | null;
    const target = element?.closest<HTMLElement>(externalDrop.selector);
    return target?.getAttribute(externalDrop.dataAttribute) ?? null;
  };
  const setExternal = (value: string | null) => {
    externalTargetRef.current = value;
    setExternalTarget(value);
  };

  const startDrag = (id: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    const target = event.target as Element | null;
    if (ignoreSelector && target?.closest(ignoreSelector)) return;
    cleanupRef.current?.();
    const element = event.currentTarget;
    const rect = element.getBoundingClientRect();
    const session: DragSession = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      grab: { x: event.clientX - rect.left, y: event.clientY - rect.top },
      size: { width: rect.width, height: rect.height },
      active: false,
      element,
    };
    sessionRef.current = session;

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== session.pointerId) return;
      if (!session.active) {
        if (Math.hypot(ev.clientX - session.startX, ev.clientY - session.startY) < threshold) return;
        session.active = true;
        try {
          session.element.setPointerCapture(ev.pointerId);
        } catch {
          // 指针捕获不可用时 window 监听仍然有效。
        }
        // 每次拖动都重新建立基线，避免沿用上一次拖动残留的位置。
        positionsRef.current = new Map();
        setDrag({ id, point: { x: ev.clientX, y: ev.clientY }, grab: session.grab, size: session.size });
        setDropIndex(clampIndex(indexAt(ev.clientX, ev.clientY, id), idsRef.current.length - 1));
      }
      setDrag((current) => (current ? { ...current, point: { x: ev.clientX, y: ev.clientY } } : current));
      autoScroll(ev);
      const external = externalTargetAt(ev.clientX, ev.clientY);
      setExternal(external);
      // 停在外部投放目标上时保持占位不动，避免列表在「移动分类」时来回跳。
      if (!external) setDropIndex(indexAt(ev.clientX, ev.clientY, id));
    };

    /** 拖到列表边缘时自动滚动，方便排长列表。 */
    const autoScroll = (ev: PointerEvent) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const edge = 30;
      const step = 12;
      if (axis === 'y') {
        if (ev.clientY < rect.top + edge) container.scrollTop -= step;
        else if (ev.clientY > rect.bottom - edge) container.scrollTop += step;
      } else {
        if (ev.clientX < rect.left + edge) container.scrollLeft -= step;
        else if (ev.clientX > rect.right - edge) container.scrollLeft += step;
      }
    };

    const finish = () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
      sessionRef.current = null;
      try {
        session.element.releasePointerCapture(session.pointerId);
      } catch {
        // 浏览器可能已经释放。
      }
      if (session.active) {
        const external = externalTargetRef.current;
        if (external !== null && externalDrop) {
          externalDrop.onDrop(session.id, external);
        } else {
          const index = dropIndexRef.current ?? idsRef.current.indexOf(session.id);
          const rest = idsRef.current.filter((entry) => entry !== session.id);
          onCommitRef.current(insertAt(rest, index, session.id));
        }
        suppressClickRef.current = true;
        window.setTimeout(() => {
          suppressClickRef.current = false;
        }, 80);
      }
      setDrag(null);
      setDropIndex(null);
      setExternal(null);
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== session.pointerId) return;
      finish();
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== session.pointerId) return;
      finish();
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
    };
    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const dragId = drag?.id ?? null;
  const displayIds = useMemo(() => {
    if (!dragId || dropIndex === null) return ids;
    let index = dropIndex;
    // dropIndex 是「不含拖动卡片」的位置；若它落在原位置之后，指针换算时已经排除了自己。
    const rest = ids.filter((id) => id !== dragId);
    index = clampIndex(index, rest.length);
    return insertAt(rest, index, dragId);
  }, [ids, dragId, dropIndex]);

  /**
   * FLIP：每次占位换位后，把每张卡片从旧位置平滑移到新位置。
   * 拖动中的占位卡不参与动画，避免它自己「滑走」。
   */
  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const elements = itemsInContainer();
    const next = new Map<string, number>();
    const moved: { element: HTMLElement; delta: number }[] = [];
    for (const element of elements) {
      const id = element.getAttribute(dataAttribute);
      if (!id) continue;
      // 先清掉上一轮 FLIP 留下的内联位移，保证测到的是真实布局位置。
      element.style.transition = '';
      element.style.transform = '';
      const { start } = measure(element);
      next.set(id, start);
      const previous = positionsRef.current.get(id);
      if (previous !== undefined && Math.abs(previous - start) > 0.5) {
        moved.push({ element, delta: previous - start });
      }
    }
    positionsRef.current = next;
    if (moved.length === 0) return;
    for (const { element, delta } of moved) {
      element.style.transition = 'none';
      element.style.transform = `translate${axis === 'y' ? 'Y' : 'X'}(${delta}px)`;
    }
    let frame = 0;
    frame = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        for (const { element } of moved) {
          element.style.transition = '';
          element.style.transform = '';
        }
      });
    });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
    };
    // displayIds 变化即代表占位换位；拖动开始 / 结束时也重新测量一次基线。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayIds, drag?.id]);

  /** 是否刚刚完成一次拖动：用于吞掉紧随其后的 click。 */
  const shouldSuppressClick = () => suppressClickRef.current;

  return {
    drag,
    dropIndex,
    externalTarget,
    displayIds,
    startDrag,
    shouldSuppressClick,
  };
}
