/**
 * 左栏资源库的排列 / 分组：
 * 顺序与分组属于界面组织方式，不写进配方文档；单独保存在本地存储里，
 * 切换标签页、打开其它文件或撤销画布操作都不会打乱它。
 */
export type LibraryKind = 'items' | 'recipes' | 'buildings';

/** 左栏常驻按钮的顺序：物品、配方、建筑。 */
export const LIBRARY_KINDS: LibraryKind[] = ['items', 'recipes', 'buildings'];

export interface LibraryGroup {
  id: string;
  name: string;
}

export interface KindLayout {
  /** 全部条目的规范顺序（分组内成员也按这个顺序排列）。 */
  order: string[];
  /** 组定义，按显示顺序排列。 */
  groups: LibraryGroup[];
  /** 条目 id → 所属组 id；没有记录或为 null 表示未分组。 */
  membership: Record<string, string | null>;
}

export type LibraryLayout = Record<LibraryKind, KindLayout>;

const STORAGE_KEY = 'recipe-loom:library:v1';
const MAX_GROUPS = 80;
const MAX_NAME = 40;

function newGroupId(): string {
  return `lg_${Math.random().toString(36).slice(2, 10)}`;
}

export function emptyKindLayout(): KindLayout {
  return { order: [], groups: [], membership: {} };
}

export function createEmptyLibraryLayout(): LibraryLayout {
  return {
    items: emptyKindLayout(),
    recipes: emptyKindLayout(),
    buildings: emptyKindLayout(),
  };
}

export function sanitizeGroupName(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

/** 去掉已经不存在的条目 / 分组，并把新出现的条目补到未分组末尾。 */
export function normalizeKindLayout(layout: KindLayout, validIds: string[]): KindLayout {
  const valid = new Set(validIds);
  const seen = new Set<string>();
  const order: string[] = [];
  for (const id of [...layout.order, ...validIds]) {
    if (!valid.has(id) || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
  }
  const groups: LibraryGroup[] = [];
  const groupIds = new Set<string>();
  for (const group of layout.groups) {
    if (!group || typeof group.id !== 'string' || groupIds.has(group.id)) continue;
    if (groups.length >= MAX_GROUPS) break;
    groupIds.add(group.id);
    groups.push({ id: group.id, name: sanitizeGroupName(group.name || '') || '未命名分组' });
  }
  const membership: Record<string, string | null> = {};
  for (const id of order) {
    const groupId = layout.membership?.[id] ?? null;
    membership[id] = groupId && groupIds.has(groupId) ? groupId : null;
  }
  return { order, groups, membership };
}

export function normalizeLayout(layout: LibraryLayout, ids: Record<LibraryKind, string[]>): LibraryLayout {
  return {
    items: normalizeKindLayout(layout.items ?? emptyKindLayout(), ids.items),
    recipes: normalizeKindLayout(layout.recipes ?? emptyKindLayout(), ids.recipes),
    buildings: normalizeKindLayout(layout.buildings ?? emptyKindLayout(), ids.buildings),
  };
}

function sanitizeKind(raw: unknown): KindLayout {
  if (!raw || typeof raw !== 'object') return emptyKindLayout();
  const candidate = raw as Partial<KindLayout>;
  const order = Array.isArray(candidate.order)
    ? candidate.order.filter((id): id is string => typeof id === 'string')
    : [];
  const groups = Array.isArray(candidate.groups)
    ? candidate.groups.filter(
        (group): group is LibraryGroup =>
          Boolean(group) && typeof group.id === 'string' && typeof group.name === 'string',
      )
    : [];
  const membership: Record<string, string | null> = {};
  if (candidate.membership && typeof candidate.membership === 'object') {
    for (const [id, groupId] of Object.entries(candidate.membership)) {
      membership[id] = typeof groupId === 'string' ? groupId : null;
    }
  }
  return { order, groups, membership };
}

export function loadLibraryLayout(): LibraryLayout {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createEmptyLibraryLayout();
    const parsed = JSON.parse(raw) as Partial<Record<LibraryKind, unknown>>;
    return {
      items: sanitizeKind(parsed.items),
      recipes: sanitizeKind(parsed.recipes),
      buildings: sanitizeKind(parsed.buildings),
    };
  } catch {
    return createEmptyLibraryLayout();
  }
}

export function saveLibraryLayout(layout: LibraryLayout): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
  } catch {
    // 存储不可用时只影响左栏分组记忆，不影响编辑。
  }
}

export interface LibrarySection {
  /** null 表示「未分组」区。 */
  group: LibraryGroup | null;
  ids: string[];
}

/** 把某个分类的条目按组展开：先是各个组，最后是未分组。 */
export function sectionsOf(layout: KindLayout): LibrarySection[] {
  const members = (groupId: string | null) =>
    layout.order.filter((id) => (layout.membership[id] ?? null) === groupId);
  const sections: LibrarySection[] = layout.groups.map((group) => ({
    group,
    ids: members(group.id),
  }));
  sections.push({ group: null, ids: members(null) });
  return sections;
}

/** 把条目拖到另一个条目前 / 后：位置移动，并跟随目标所属的分组。 */
export function placeItem(
  current: KindLayout,
  draggedId: string,
  targetId: string,
  position: 'before' | 'after',
): KindLayout {
  if (draggedId === targetId) return current;
  if (!current.order.includes(draggedId) || !current.order.includes(targetId)) return current;
  const order = current.order.filter((id) => id !== draggedId);
  const targetIndex = order.indexOf(targetId);
  order.splice(position === 'before' ? targetIndex : targetIndex + 1, 0, draggedId);
  return {
    ...current,
    order,
    membership: { ...current.membership, [draggedId]: current.membership[targetId] ?? null },
  };
}

/** 把条目放进指定分组（groupId 为 null 时移回未分组），放在该组末尾。 */
export function assignToGroup(current: KindLayout, id: string, groupId: string | null): KindLayout {
  if (!current.order.includes(id)) return current;
  const validGroup = groupId && current.groups.some((group) => group.id === groupId) ? groupId : null;
  if ((current.membership[id] ?? null) === validGroup) return current;
  const order = current.order.filter((entry) => entry !== id);
  let insertAt = order.length;
  if (validGroup) {
    for (let index = order.length - 1; index >= 0; index -= 1) {
      if (current.membership[order[index]] === validGroup) {
        insertAt = index + 1;
        break;
      }
    }
    if (insertAt === order.length) {
      const groupIndex = current.groups.findIndex((group) => group.id === validGroup);
      for (let index = 0; index < order.length; index += 1) {
        const owner = current.membership[order[index]];
        const ownerIndex = owner ? current.groups.findIndex((group) => group.id === owner) : -1;
        if (ownerIndex > groupIndex) {
          insertAt = index;
          break;
        }
      }
    }
  }
  order.splice(insertAt, 0, id);
  return { ...current, order, membership: { ...current.membership, [id]: validGroup } };
}

export function createGroup(current: KindLayout, name: string): { layout: KindLayout; groupId: string } {
  const groupId = newGroupId();
  const cleanName = sanitizeGroupName(name) || `分组 ${current.groups.length + 1}`;
  return {
    layout: { ...current, groups: [...current.groups, { id: groupId, name: cleanName }] },
    groupId,
  };
}

export function renameGroup(current: KindLayout, groupId: string, name: string): KindLayout {
  const cleanName = sanitizeGroupName(name);
  if (!cleanName) return current;
  return {
    ...current,
    groups: current.groups.map((group) => (group.id === groupId ? { ...group, name: cleanName } : group)),
  };
}

/** 删除分组：组内成员保留，回到未分组区。 */
export function removeGroup(current: KindLayout, groupId: string): KindLayout {
  const membership: Record<string, string | null> = {};
  for (const [id, owner] of Object.entries(current.membership)) {
    membership[id] = owner === groupId ? null : owner;
  }
  return {
    ...current,
    groups: current.groups.filter((group) => group.id !== groupId),
    membership,
  };
}

/** 拖动分组标题：调整组顺序（不影响成员）。 */
export function moveGroup(
  current: KindLayout,
  groupId: string,
  targetGroupId: string,
  position: 'before' | 'after',
): KindLayout {
  if (groupId === targetGroupId) return current;
  if (!current.groups.some((group) => group.id === groupId)) return current;
  const dragged = current.groups.find((group) => group.id === groupId)!;
  const rest = current.groups.filter((group) => group.id !== groupId);
  const targetIndex = rest.findIndex((group) => group.id === targetGroupId);
  if (targetIndex < 0) return current;
  rest.splice(position === 'before' ? targetIndex : targetIndex + 1, 0, dragged);
  return { ...current, groups: rest };
}
