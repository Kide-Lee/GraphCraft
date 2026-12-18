import type {
  AnchorPoint,
  BuildingCard,
  GroupKind,
  LoomGroup,
  Sheet,
  Edge,
  ItemCard,
  ItemStack,
  NodeSide,
  Recipe,
  RecipeDoc,
  Viewport,
} from '../types';

/** ── 几何常量：DOM 卡片与 SVG 连线共用同一套坐标 ─────────────────── */
export const CARD_W = 200;
export const RECIPE_CARD_H = 108;
export const ITEM_CARD_W = 112;
export const ITEM_CARD_H = 56;
export const LANE_GAP = 48;
export const ITEM_STACK_GAP = 72;
export const RECIPE_ROW_GAP = 180;
export const LAYOUT_ORIGIN = 64;
export const ZOOM_MIN = 0.2;
export const ZOOM_MAX = 2.4;

export const PANEL_W = 352;
export const SIDEBAR_W = 280;
/** 画布左侧常驻的资源库分类按钮列宽度；展开左栏时，左栏位于这列按钮的右侧。 */
export const LIBRARY_RAIL_W = 68;
export const LIBRARY_RAIL_GAP = 10;

export const BUILDING_COLORS = [
  { name: '青柠', value: '#c8f36b' },
  { name: '天青', value: '#7dd3fc' },
  { name: '琥珀', value: '#ffb454' },
  { name: '珊瑚', value: '#ff8a7a' },
  { name: '莓红', value: '#ff7e9d' },
  { name: '鸢尾', value: '#b49bff' },
  { name: '薄荷', value: '#6fe3c1' },
  { name: '蜜桃', value: '#ffa45c' },
] as const;

/** 为示例 / 常见建筑指定稳定的配色；其它建筑用名称哈希落到同一组调色板。 */
const CURATED_BUILDING_COLORS: Record<string, string> = {
  采矿机: '#7dd3fc',
  熔炼炉: '#ffa45c',
  拉丝机: '#ffc66d',
  高炉: '#ff7e9d',
  组装机: '#b49bff',
  蚀刻机: '#6fe3c1',
  装配中心: '#c8f36b',
  未指定建筑: '#94a3b8',
};

export const ITEM_COLORS = [
  '#7dd3fc',
  '#ffc66d',
  '#f5a3c7',
  '#b7a4ff',
  '#72e0bd',
  '#ffa184',
  '#e3e27c',
  '#8fb2ff',
  '#ff9bd2',
  '#75d6d0',
];

/** ── 基础工具 ───────────────────────────────────────────────────── */
export function uid(prefix = 'id'): string {
  const raw =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 10)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}_${raw}`;
}

export function normalizeItem(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

export function normalizeBuilding(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
}

export function formatNumber(value: number, digits = 2): string {
  if (!Number.isFinite(value)) return '—';
  const factor = 10 ** digits;
  const rounded = Math.round((value + Number.EPSILON) * factor) / factor;
  return rounded.toLocaleString('zh-CN', { maximumFractionDigits: digits });
}

export function batchesPerMinute(recipe: Pick<Recipe, 'duration'>): number {
  return recipe.duration > 0 ? 60 / recipe.duration : 0;
}

export function stackRate(recipe: Pick<Recipe, 'duration'>, amount: number): number {
  return Number.isFinite(amount) ? amount * batchesPerMinute(recipe) : 0;
}

/** 从文档里取建筑 / 物品的自定义配色与图标（没有自定义时返回 undefined）。 */
export function buildingOverride(
  doc: Pick<RecipeDoc, 'buildings'> | null | undefined,
  building: string,
): { color?: string; icon?: string } {
  const key = buildingKey(building);
  const entry = (doc?.buildings ?? []).find((building2) => building2.key === key);
  return { color: entry?.color, icon: entry?.icon };
}

export function itemOverride(
  doc: Pick<RecipeDoc, 'items'> | null | undefined,
  itemKey: string,
): { color?: string; icon?: string } {
  const entry = (doc?.items ?? []).find((item) => item.key === itemKey);
  return { color: entry?.color, icon: entry?.icon };
}

export function itemColor(name: string, override?: string): string {
  if (override) return override;
  const key = name.trim();
  if (!key) return '#7b8496';
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return ITEM_COLORS[Math.abs(hash) % ITEM_COLORS.length];
}

export function cardHeight(_recipe?: Pick<Recipe, 'inputs' | 'outputs'>): number {
  return RECIPE_CARD_H;
}

/** 同一个生产建筑永远得到同一个配色；未填写或未指定建筑使用中性灰蓝。 */
export function buildingColor(building: string, override?: string): string {
  if (override) return override;
  const key = normalizeBuilding(building);
  if (!key) return CURATED_BUILDING_COLORS['未指定建筑'];
  const curated = CURATED_BUILDING_COLORS[key];
  if (curated) return curated;
  let hash = 2166136261;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return BUILDING_COLORS[Math.abs(hash) % BUILDING_COLORS.length].value;
}

export function itemNodeId(key: string): string {
  return `item:${key}`;
}

export function isItemNodeId(nodeId: string): boolean {
  return nodeId.startsWith('item:');
}

/** 未填写建筑时归入「未指定建筑」，与 buildingColor 的处理保持一致。 */
export function buildingLabel(name: string): string {
  return name.trim() || '未指定建筑';
}

export function buildingKey(name: string): string {
  return normalizeBuilding(buildingLabel(name));
}

export function findBuilding(doc: RecipeDoc, name: string): BuildingCard | undefined {
  const key = buildingKey(name);
  return (doc.buildings ?? []).find((building) => building.key === key);
}

export function isBuildingHidden(doc: RecipeDoc, name: string): boolean {
  const building = findBuilding(doc, name);
  if (!building) return false;
  return building.hidden === true || isInHiddenGroup(doc, 'building', building.key);
}

export function isRecipeVisible(recipe: Recipe, doc: RecipeDoc): boolean {
  if (recipe.hidden || isBuildingHidden(doc, recipe.building)) return false;
  if (isInHiddenGroup(doc, 'recipe', recipe.id)) return false;
  return true;
}

export function recipeUsesItem(recipe: Recipe, key: string): boolean {
  return [...recipe.inputs, ...recipe.outputs].some((stack) => normalizeItem(stack.item) === key);
}

export function itemHasVisibleUsage(doc: RecipeDoc, key: string): boolean {
  return doc.recipes.some((recipe) => isRecipeVisible(recipe, doc) && recipeUsesItem(recipe, key));
}

/**
 * 物品卡片是否可见：手动添加的独立物品卡片只要没被隐藏就始终可见；
 * 配方自动生成的物品卡片还需要被至少一个可见配方使用。
 */
export function isItemCardVisible(doc: RecipeDoc, item: ItemCard): boolean {
  if (item.hidden === true) return false;
  if (isInHiddenGroup(doc, 'item', item.key)) return false;
  return item.manual === true || itemHasVisibleUsage(doc, item.key);
}

/* ── 分组 ───────────────────────────────────────────────────────── */
export function groupMembers(group: LoomGroup, kind: GroupKind): string[] {
  if (kind === 'recipe') return group.recipes ?? [];
  if (kind === 'item') return group.items ?? [];
  return group.buildings ?? [];
}

/** 找出某个成员所属的全部分组。 */
export function groupsOf(doc: RecipeDoc, kind: GroupKind, id: string): LoomGroup[] {
  return (doc.groups ?? []).filter((group) => groupMembers(group, kind).includes(id));
}

/** 成员是否落在一个被隐藏的分组里。 */
export function isInHiddenGroup(doc: RecipeDoc, kind: GroupKind, id: string): boolean {
  return groupsOf(doc, kind, id).some((group) => group.hidden === true);
}

/** 收集某个成员的全部同类同伴（含自己），用于整体拖动与整体显隐。 */
export function groupSiblings(doc: RecipeDoc, kind: GroupKind, id: string): string[] {
  const result = new Set<string>([id]);
  for (const group of groupsOf(doc, kind, id)) {
    for (const member of groupMembers(group, kind)) result.add(member);
  }
  return [...result];
}

/** 新建一个分组。 */
export function makeGroup(
  name: string,
  members: { recipes?: string[]; items?: string[]; buildings?: string[] } = {},
): LoomGroup {
  return {
    id: uid('g'),
    name: name.trim() || '未命名分组',
    recipes: members.recipes ?? [],
    items: members.items ?? [],
    buildings: members.buildings ?? [],
  };
}

export function collectItemNames(doc: RecipeDoc): string[] {
  return doc.items.map((item) => item.name);
}

export function collectBuildings(doc: RecipeDoc): string[] {
  return (doc.buildings ?? []).map((building) => building.name);
}

export function docStats(doc: RecipeDoc): { recipes: number; items: number; edges: number; buildings: number } {
  const visibleRecipeCount = doc.recipes.filter((recipe) => isRecipeVisible(recipe, doc)).length;
  return {
    recipes: visibleRecipeCount,
    items: visibleItemCards(doc).length,
    edges: doc.edges.filter((edge) => edgeVisible(edge, doc)).length,
    buildings: (doc.buildings ?? []).length,
  };
}

/** 当前应显示在画布上的物品卡片（配方自动物品 + 手动添加且未隐藏的独立物品）。 */
export function visibleItemCards(doc: RecipeDoc): ItemCard[] {
  return doc.items.filter((item) => isItemCardVisible(doc, item));
}

export function edgeVisible(edge: Edge, doc: RecipeDoc): boolean {
  const visibleRecipeIds = new Set(
    doc.recipes.filter((recipe) => isRecipeVisible(recipe, doc)).map((recipe) => recipe.id),
  );
  const visibleItemIds = new Set(
    doc.items.filter((item) => isItemCardVisible(doc, item)).map((item) => itemNodeId(item.key)),
  );
  const nodeVisible = (nodeId: string) =>
    isItemNodeId(nodeId) ? visibleItemIds.has(nodeId) : visibleRecipeIds.has(nodeId);
  return nodeVisible(edge.sourceNodeId) && nodeVisible(edge.targetNodeId);
}

/** ── 自由出入点 ─────────────────────────────────────────────────── */
const ANCHOR_INSET = 14;

function clampValue(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function nodeNormal(side: NodeSide): { x: number; y: number } {
  switch (side) {
    case 'top':
      return { x: 0, y: -1 };
    case 'right':
      return { x: 1, y: 0 };
    case 'bottom':
      return { x: 0, y: 1 };
    default:
      return { x: -1, y: 0 };
  }
}

export interface NodeBox {
  id: string;
  kind: 'recipe' | 'item';
  x: number;
  y: number;
  w: number;
  h: number;
  recipe?: Recipe;
  item?: ItemCard;
}

export function getNodeBox(doc: RecipeDoc, nodeId: string): NodeBox | null {
  if (isItemNodeId(nodeId)) {
    const item = doc.items.find((entry) => itemNodeId(entry.key) === nodeId);
    if (!item) return null;
    return { id: nodeId, kind: 'item', x: item.x, y: item.y, w: ITEM_CARD_W, h: ITEM_CARD_H, item };
  }
  const recipe = doc.recipes.find((entry) => entry.id === nodeId);
  if (!recipe) return null;
  return { id: nodeId, kind: 'recipe', x: recipe.x, y: recipe.y, w: CARD_W, h: RECIPE_CARD_H, recipe };
}

export function getVisibleNodeBoxes(doc: RecipeDoc): NodeBox[] {
  const boxes: NodeBox[] = [];
  for (const recipe of doc.recipes) {
    if (!isRecipeVisible(recipe, doc)) continue;
    boxes.push({ id: recipe.id, kind: 'recipe', x: recipe.x, y: recipe.y, w: CARD_W, h: RECIPE_CARD_H, recipe });
  }
  for (const item of visibleItemCards(doc)) {
    boxes.push({ id: itemNodeId(item.key), kind: 'item', x: item.x, y: item.y, w: ITEM_CARD_W, h: ITEM_CARD_H, item });
  }
  return boxes;
}

/** 把指针位置吸附到卡片四条边里最近的一条边上。 */
export function nearestAnchorOnBox(box: NodeBox, worldPoint: { x: number; y: number }): AnchorPoint {
  const localX = clampValue(worldPoint.x - box.x, 0, box.w);
  const localY = clampValue(worldPoint.y - box.y, 0, box.h);
  const candidates: { anchor: AnchorPoint; distance: number }[] = [
    {
      anchor: { x: 0, y: clampValue(localY, ANCHOR_INSET, box.h - ANCHOR_INSET), side: 'left' },
      distance: localX,
    },
    {
      anchor: { x: box.w, y: clampValue(localY, ANCHOR_INSET, box.h - ANCHOR_INSET), side: 'right' },
      distance: box.w - localX,
    },
    {
      anchor: { x: clampValue(localX, ANCHOR_INSET, box.w - ANCHOR_INSET), y: 0, side: 'top' },
      distance: localY,
    },
    {
      anchor: { x: clampValue(localX, ANCHOR_INSET, box.w - ANCHOR_INSET), y: box.h, side: 'bottom' },
      distance: box.h - localY,
    },
  ];
  let best = candidates[0];
  for (const candidate of candidates) {
    if (candidate.distance < best.distance - 0.001) best = candidate;
  }
  return { ...best.anchor };
}

function rayAnchor(box: NodeBox, dx: number, dy: number): AnchorPoint {
  const halfW = box.w / 2;
  const halfH = box.h / 2;
  const tX = Math.abs(dx) > 0.0001 ? halfW / Math.abs(dx) : Infinity;
  const tY = Math.abs(dy) > 0.0001 ? halfH / Math.abs(dy) : Infinity;
  if (tX <= tY) {
    return {
      x: dx >= 0 ? box.w : 0,
      y: clampValue(halfH + dy * tX, ANCHOR_INSET, box.h - ANCHOR_INSET),
      side: dx >= 0 ? 'right' : 'left',
    };
  }
  return {
    x: clampValue(halfW + dx * tY, ANCHOR_INSET, box.w - ANCHOR_INSET),
    y: dy >= 0 ? box.h : 0,
    side: dy >= 0 ? 'bottom' : 'top',
  };
}

/** 默认出入点：从源卡片中心朝目标卡片中心连线，与各自边框的交点。 */
export function defaultAnchorsBetweenBoxes(
  sourceBox: NodeBox,
  targetBox: NodeBox,
): { source: AnchorPoint; target: AnchorPoint } {
  const dx = targetBox.x + targetBox.w / 2 - (sourceBox.x + sourceBox.w / 2);
  const dy = targetBox.y + targetBox.h / 2 - (sourceBox.y + sourceBox.h / 2);
  if (Math.abs(dx) < 0.001 && Math.abs(dy) < 0.001) {
    return {
      source: { x: sourceBox.w, y: sourceBox.h / 2, side: 'right' },
      target: { x: 0, y: targetBox.h / 2, side: 'left' },
    };
  }
  return { source: rayAnchor(sourceBox, dx, dy), target: rayAnchor(targetBox, -dx, -dy) };
}

export function resolveEdgeAnchors(edge: Edge, doc: RecipeDoc): { source: AnchorPoint; target: AnchorPoint } | null {
  const sourceBox = getNodeBox(doc, edge.sourceNodeId);
  const targetBox = getNodeBox(doc, edge.targetNodeId);
  if (!sourceBox || !targetBox) return null;
  const defaults = defaultAnchorsBetweenBoxes(sourceBox, targetBox);
  return {
    source: edge.sourceAnchor ? { ...edge.sourceAnchor } : defaults.source,
    target: edge.targetAnchor ? { ...edge.targetAnchor } : defaults.target,
  };
}

/** ── 连线几何 ───────────────────────────────────────────────────── */
export interface EdgeGeometry {
  edge: Edge;
  sourceBox: NodeBox;
  targetBox: NodeBox;
  edgeKind: 'produce' | 'consume';
  itemKey: string;
  itemName: string;
  color: string;
  amount: number;
  rate: number;
  labelText: string;
  /** 两侧间距足够，可以一直显示标签；间距很窄的连线只在悬停或选中时显示标签 */
  wideLabel: boolean;
  path: string;
  midX: number;
  midY: number;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  arrowPoints: string;
}

export function edgeGeometry(edge: Edge, doc: RecipeDoc): EdgeGeometry | null {
  const sourceBox = getNodeBox(doc, edge.sourceNodeId);
  const targetBox = getNodeBox(doc, edge.targetNodeId);
  if (!sourceBox || !targetBox) return null;

  const produce = sourceBox.kind === 'recipe' && targetBox.kind === 'item';
  const consume = sourceBox.kind === 'item' && targetBox.kind === 'recipe';
  if (!produce && !consume) return null;

  let recipe: Recipe;
  let stack: ItemStack;
  let item: ItemCard;
  if (produce) {
    recipe = sourceBox.recipe!;
    const found = recipe.outputs.find((entry) => entry.id === edge.sourceStackId);
    if (!found) return null;
    stack = found;
    item = targetBox.item!;
  } else {
    recipe = targetBox.recipe!;
    const found = recipe.inputs.find((entry) => entry.id === edge.targetStackId);
    if (!found) return null;
    stack = found;
    item = sourceBox.item!;
  }
  if (normalizeItem(stack.item) !== item.key) return null;

  const anchors = resolveEdgeAnchors(edge, doc);
  if (!anchors) return null;
  const start = { x: sourceBox.x + anchors.source.x, y: sourceBox.y + anchors.source.y };
  const end = { x: targetBox.x + anchors.target.x, y: targetBox.y + anchors.target.y };
  const trim = 20;
  const tipDistance = 10;
  // 所有连线都用从出入点自然延伸的三次贝塞尔曲线；
  // 不再为了绕开中间卡片而突然向上折出硬直角。
  const startNormal = nodeNormal(anchors.source.side);
  const endNormal = nodeNormal(anchors.target.side);
  const distance = Math.hypot(end.x - start.x, end.y - start.y);
  const offset = Math.max(28, Math.min(150, distance * 0.42));
  const cp1x = start.x + startNormal.x * offset;
  const cp1y = start.y + startNormal.y * offset;
  const cp2x = end.x + endNormal.x * offset;
  const cp2y = end.y + endNormal.y * offset;
  const angle = Math.atan2(end.y - cp2y, end.x - cp2x);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const pathEndX = end.x - trim * cos;
  const pathEndY = end.y - trim * sin;
  const path = `M ${round(start.x)} ${round(start.y)} C ${round(cp1x)} ${round(cp1y)}, ${round(cp2x)} ${round(cp2y)}, ${round(pathEndX)} ${round(pathEndY)}`;
  const midX = (start.x + 3 * cp1x + 3 * cp2x + pathEndX) / 8;
  const midY = (start.y + 3 * cp1y + 3 * cp2y + pathEndY) / 8;
  const labelBox = { x: midX - 56, y: midY - 16, w: 112, h: 32 };
  const labelOverlapsCard = getVisibleNodeBoxes(doc).some(
    (box) =>
      box.id !== sourceBox.id &&
      box.id !== targetBox.id &&
      rectsOverlap(labelBox, { x: box.x, y: box.y, w: box.w, h: box.h }, 0),
  );

  const tipX = end.x - tipDistance * cos;
  const tipY = end.y - tipDistance * sin;
  const baseX = tipX - 8 * cos;
  const baseY = tipY - 8 * sin;
  const half = 4.2;
  const arrowPoints = [
    `${round(tipX)},${round(tipY)}`,
    `${round(baseX - sin * half)},${round(baseY + cos * half)}`,
    `${round(baseX + sin * half)},${round(baseY - cos * half)}`,
  ].join(' ');

  const itemName = item.name || stack.item.trim() || '未命名物料';
  const amount = stack.amount;
  const rate = stackRate(recipe, amount);
  const color = itemColor(itemName);
  const labelText = produce ? `${formatNumber(rate)}/分` : `×${formatNumber(amount)}/批`;

  return {
    edge,
    sourceBox,
    targetBox,
    edgeKind: produce ? 'produce' : 'consume',
    itemKey: item.key,
    itemName,
    color,
    amount,
    rate,
    labelText,
    wideLabel: Math.abs(end.x - start.x) >= 140 && !labelOverlapsCard,
    path,
    midX,
    midY,
    startX: start.x,
    startY: start.y,
    endX: end.x,
    endY: end.y,
    arrowPoints,
  };
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}

/** ── 自动生成物品卡片、建筑条目与物料连线 ─────────────────────── */
/**
 * 根据配方中的原料 / 产物 / 建筑，自动补齐物品卡片、建筑条目，生成「配方 → 物品」和「物品 → 配方」连线，
 * 同时删除已经不再被任何配方使用的自动物品 / 自动建筑与连线。手动添加的独立物品、建筑，
 * 以及已有物品的位置、出入点和隐藏状态都会保留。
 */
export function syncGraph(doc: RecipeDoc): RecipeDoc {
  const previousEdges = new Map(doc.edges.map((edge) => [edge.id, edge]));

  const itemNames = new Map<string, string>();
  const buildingNames = new Map<string, string>();
  for (const recipe of doc.recipes) {
    for (const stack of [...recipe.inputs, ...recipe.outputs]) {
      const key = normalizeItem(stack.item);
      if (!key) continue;
      if (!itemNames.has(key)) itemNames.set(key, stack.item.trim());
    }
    const key = buildingKey(recipe.building);
    if (!buildingNames.has(key)) buildingNames.set(key, buildingLabel(recipe.building));
  }

  const items: ItemCard[] = [];
  const newKeys: string[] = [];
  for (const previous of doc.items) {
    if (previous.manual === true || itemNames.has(previous.key)) {
      items.push({
        ...previous,
        name: previous.name || itemNames.get(previous.key) || previous.key,
      });
    }
  }
  const keptItemKeys = new Set(items.map((item) => item.key));
  for (const [key, fallbackName] of itemNames) {
    if (keptItemKeys.has(key)) continue;
    items.push({ key, name: fallbackName, x: LAYOUT_ORIGIN, y: LAYOUT_ORIGIN });
    newKeys.push(key);
  }

  const buildings: BuildingCard[] = [];
  for (const previous of doc.buildings ?? []) {
    if (previous.manual === true || buildingNames.has(previous.key)) {
      buildings.push({
        ...previous,
        name: previous.name || buildingNames.get(previous.key) || previous.key,
      });
    }
  }
  const keptBuildingKeys = new Set(buildings.map((building) => building.key));
  for (const [key, fallbackName] of buildingNames) {
    if (keptBuildingKeys.has(key)) continue;
    buildings.push({ key, name: fallbackName, manual: false });
  }

  const edges: Edge[] = [];
  for (const recipe of doc.recipes) {
    for (const stack of recipe.outputs) {
      const key = normalizeItem(stack.item);
      if (!key) continue;
      const id = `pe:${recipe.id}:${stack.id}`;
      const edge: Edge = {
        id,
        sourceNodeId: recipe.id,
        sourceStackId: stack.id,
        targetNodeId: itemNodeId(key),
        targetStackId: '',
      };
      const previous = previousEdges.get(id);
      if (previous) {
        if (
          previous.sourceNodeId === edge.sourceNodeId &&
          previous.sourceStackId === edge.sourceStackId &&
          previous.sourceAnchor
        ) {
          edge.sourceAnchor = { ...previous.sourceAnchor };
        }
        if (previous.targetNodeId === edge.targetNodeId && previous.targetAnchor) {
          edge.targetAnchor = { ...previous.targetAnchor };
        }
      }
      edges.push(edge);
    }
    for (const stack of recipe.inputs) {
      const key = normalizeItem(stack.item);
      if (!key) continue;
      const id = `ce:${recipe.id}:${stack.id}`;
      const edge: Edge = {
        id,
        sourceNodeId: itemNodeId(key),
        sourceStackId: '',
        targetNodeId: recipe.id,
        targetStackId: stack.id,
      };
      const previous = previousEdges.get(id);
      if (previous) {
        if (previous.sourceNodeId === edge.sourceNodeId && previous.sourceAnchor) {
          edge.sourceAnchor = { ...previous.sourceAnchor };
        }
        if (
          previous.targetNodeId === edge.targetNodeId &&
          previous.targetStackId === edge.targetStackId &&
          previous.targetAnchor
        ) {
          edge.targetAnchor = { ...previous.targetAnchor };
        }
      }
      edges.push(edge);
    }
  }

  // 分组按现存成员清理：成员被删除后自动从组里移除，空组丢弃。
  const recipeIdSet = new Set(doc.recipes.map((recipe) => recipe.id));
  const itemKeySet = new Set(items.map((item) => item.key));
  const buildingKeySet = new Set(buildings.map((building) => building.key));
  const groups: LoomGroup[] = [];
  for (const group of doc.groups ?? []) {
    const next: LoomGroup = {
      ...group,
      recipes: (group.recipes ?? []).filter((id) => recipeIdSet.has(id)),
      items: (group.items ?? []).filter((key) => itemKeySet.has(key)),
      buildings: (group.buildings ?? []).filter((key) => buildingKeySet.has(key)),
    };
    if (next.recipes!.length + next.items!.length + next.buildings!.length > 0) groups.push(next);
  }

  const working: RecipeDoc = { name: doc.name, recipes: doc.recipes, edges, items, buildings, groups };
  for (const key of newKeys) {
    const item = working.items.find((entry) => entry.key === key);
    if (!item) continue;
    const connectedProduce = working.edges.find((edge) => edge.targetNodeId === itemNodeId(key));
    const connectedConsume = working.edges.find((edge) => edge.sourceNodeId === itemNodeId(key));
    const recipeId = connectedProduce?.sourceNodeId ?? connectedConsume?.targetNodeId;
    const recipe = working.recipes.find((entry) => entry.id === recipeId);
    let desired = { x: LAYOUT_ORIGIN, y: LAYOUT_ORIGIN };
    if (recipe) {
      desired = connectedProduce
        ? {
            x: recipe.x + CARD_W + LANE_GAP,
            y: recipe.y + (RECIPE_CARD_H - ITEM_CARD_H) / 2,
          }
        : {
            x: recipe.x - ITEM_CARD_W - LANE_GAP,
            y: recipe.y + (RECIPE_CARD_H - ITEM_CARD_H) / 2,
          };
    }
    const placed = findFreePosition(working, desired, { w: ITEM_CARD_W, h: ITEM_CARD_H });
    item.x = placed.x;
    item.y = placed.y;
  }
  return working;
}

/**
 * ── 自动布局 ─────────────────────────────────────────────────────
 *
 * 目标按优先级：
 *  1. 连线尽量不交叉；
 *  2. 同一条线上的元素水平居中（物品卡片居中于它的产出 / 使用配方）；
 *  3. 整体紧凑、列内纵向不重叠。
 *
 * 做法：
 *  - 环检测：先用 Tarjan 找出强连通分量，把每个环缩成一个点再分层，
 *    这样有循环配方的图也能得到稳定的层级（旧算法在环上会把层级推成满列）。
 *  - 分层：按缩环后的 DAG 做最长路径分层。
 *  - 排序：对每一层做重心法（barycenter）多轮上下扫描，
 *    降低相邻层之间的连线交叉数。
 *  - 定位：列间距固定；每张卡片在列内的纵向位置由相邻层的重心决定，
 *    物品卡片放在两列之间的车道里，纵向居中于它的配方。
 */
export interface LayoutResult {
  recipePositions: Record<string, { x: number; y: number }>;
  itemPositions: Record<string, { x: number; y: number }>;
  columns: number;
}

/** 一轮上下扫描的重心排序。adjacency 是「配方 → 相邻配方」的邻接表。 */
function orderLayersByBarycenter(
  layers: string[][],
  adjacency: Map<string, Set<string>>,
  layerOf: Map<string, number>,
  indexInLayer: Map<string, number>,
  sweeps = 8,
): void {
  const reindex = () => {
    layers.forEach((layer) => layer.forEach((id, index) => indexInLayer.set(id, index)));
  };
  reindex();

  for (let sweep = 0; sweep < sweeps; sweep += 1) {
    const forward = sweep % 2 === 0;
    const order = layers.map((_, index) => index);
    const targets = forward ? order.slice(1) : order.slice(0, -1).reverse();
    for (const layerIndex of targets) {
      const layer = layers[layerIndex];
      if (layer.length <= 1) continue;
      const neighborLayer = forward ? layerIndex - 1 : layerIndex + 1;
      const weights = new Map<string, number>();
      for (const id of layer) {
        const adjacent = [...(adjacency.get(id) ?? [])].filter(
          (other) => layerOf.get(other) === neighborLayer && indexInLayer.has(other),
        );
        weights.set(
          id,
          adjacent.length > 0
            ? adjacent.reduce((sum, other) => sum + (indexInLayer.get(other) ?? 0), 0) / adjacent.length
            : (indexInLayer.get(id) ?? 0),
        );
      }
      const previous = new Map(layer.map((id) => [id, indexInLayer.get(id) ?? 0]));
      layer.sort(
        (a, b) =>
          (weights.get(a) ?? 0) - (weights.get(b) ?? 0) ||
          (previous.get(a) ?? 0) - (previous.get(b) ?? 0),
      );
      layer.forEach((id, index) => indexInLayer.set(id, index));
    }
  }
}

/**
 * 统计一次布局的连线交叉数（只用相邻列之间的连线近似）。
 * 用于在多个候选排序里挑最好的一个。
 */
function countCrossings(
  layers: string[][],
  adjacency: Map<string, Set<string>>,
  layerOf: Map<string, number>,
  indexInLayer: Map<string, number>,
): number {
  let crossings = 0;
  const segments: { layer: number; from: number; to: number }[] = [];
  for (const [source, targets] of adjacency) {
    const sourceLayer = layerOf.get(source);
    if (sourceLayer === undefined) continue;
    for (const target of targets) {
      const targetLayer = layerOf.get(target);
      if (targetLayer === undefined) continue;
      if (targetLayer !== sourceLayer + 1) continue;
      segments.push({
        layer: sourceLayer,
        from: indexInLayer.get(source) ?? 0,
        to: indexInLayer.get(target) ?? 0,
      });
    }
  }
  segments.sort((a, b) => a.layer - b.layer || a.from - b.from || a.to - b.to);
  for (let i = 0; i < segments.length; i += 1) {
    for (let j = i + 1; j < segments.length; j += 1) {
      if (segments[i].layer !== segments[j].layer) continue;
      if ((segments[i].from - segments[j].from) * (segments[i].to - segments[j].to) < 0) crossings += 1;
    }
  }
  return crossings;
}

export function computeLayout(doc: RecipeDoc): LayoutResult {
  const recipes = doc.recipes;
  const recipePositions: Record<string, { x: number; y: number }> = {};
  const itemPositions: Record<string, { x: number; y: number }> = {};
  if (recipes.length === 0) return { recipePositions, itemPositions, columns: 0 };

  const recipeIds = new Set(recipes.map((recipe) => recipe.id));

  /* 1. 物料供需关系：产出配方 → 使用配方 */
  const producers = new Map<string, Set<string>>();
  const consumers = new Map<string, Set<string>>();
  for (const edge of doc.edges) {
    if (isItemNodeId(edge.sourceNodeId) && !isItemNodeId(edge.targetNodeId)) {
      const key = edge.sourceNodeId.slice(5);
      if (!consumers.has(key)) consumers.set(key, new Set());
      consumers.get(key)!.add(edge.targetNodeId);
    } else if (!isItemNodeId(edge.sourceNodeId) && isItemNodeId(edge.targetNodeId)) {
      const key = edge.targetNodeId.slice(5);
      if (!producers.has(key)) producers.set(key, new Set());
      producers.get(key)!.add(edge.sourceNodeId);
    }
  }

  // 相邻配方（无向），用于排序时的重心计算。
  const adjacency = new Map<string, Set<string>>();
  for (const id of recipeIds) adjacency.set(id, new Set());
  const flow = new Map<string, Set<string>>();
  for (const id of recipeIds) flow.set(id, new Set());
  for (const key of new Set([...producers.keys(), ...consumers.keys()])) {
    for (const producer of producers.get(key) ?? []) {
      for (const consumer of consumers.get(key) ?? []) {
        if (producer === consumer || !recipeIds.has(producer) || !recipeIds.has(consumer)) continue;
        flow.get(producer)!.add(consumer);
      }
    }
  }
  for (const [source, targets] of flow) {
    for (const target of targets) {
      adjacency.get(source)!.add(target);
      adjacency.get(target)!.add(source);
    }
  }

  /* 2. Tarjan 求强连通分量：每个环缩成一个点后再分层，环不会把层级撑满。 */
  let indexCounter = 0;
  const indexOf = new Map<string, number>();
  const lowLink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const componentOf = new Map<string, number>();
  let componentCount = 0;
  const strongConnect = (id: string): void => {
    indexOf.set(id, indexCounter);
    lowLink.set(id, indexCounter);
    indexCounter += 1;
    stack.push(id);
    onStack.add(id);
    for (const next of flow.get(id) ?? []) {
      if (!indexOf.has(next)) {
        strongConnect(next);
        lowLink.set(id, Math.min(lowLink.get(id)!, lowLink.get(next)!));
      } else if (onStack.has(next)) {
        lowLink.set(id, Math.min(lowLink.get(id)!, indexOf.get(next)!));
      }
    }
    if (lowLink.get(id) === indexOf.get(id)) {
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        componentOf.set(member, componentCount);
      } while (member !== id);
      componentCount += 1;
    }
  };
  for (const recipe of recipes) if (!indexOf.has(recipe.id)) strongConnect(recipe.id);

  /* 3. 在缩环后的图上做最长路径分层。 */
  const componentMembers = new Map<number, string[]>();
  for (const recipe of recipes) {
    const component = componentOf.get(recipe.id)!;
    if (!componentMembers.has(component)) componentMembers.set(component, []);
    componentMembers.get(component)!.push(recipe.id);
  }
  const componentFlow = new Map<number, Set<number>>();
  for (let i = 0; i < componentCount; i += 1) componentFlow.set(i, new Set());
  for (const [source, targets] of flow) {
    const from = componentOf.get(source)!;
    for (const target of targets) {
      const to = componentOf.get(target)!;
      if (from !== to) componentFlow.get(from)!.add(to);
    }
  }

  const componentLevel = new Map<number, number>();
  const levelOfComponent = (component: number): number => {
    const cached = componentLevel.get(component);
    if (cached !== undefined) return cached;
    componentLevel.set(component, 0); // 防御：缩环后不应再有环，这里只防意外递归。
    let level = 0;
    for (let i = 0; i < componentCount; i += 1) {
      for (const [from, targets] of componentFlow) {
        if (!targets.has(component)) continue;
        level = Math.max(level, levelOfComponent(from) + 1);
      }
    }
    componentLevel.set(component, level);
    return level;
  };
  for (let i = 0; i < componentCount; i += 1) levelOfComponent(i);

  const rawLevel = new Map<string, number>();
  for (const recipe of recipes) {
    rawLevel.set(recipe.id, componentLevel.get(componentOf.get(recipe.id)!) ?? 0);
  }
  // 同一强连通分量内的成员默认同层，导致它们叠在一起：环内按原有位置再拉平一档。
  const maxRaw = Math.max(...rawLevel.values());
  const level = new Map<string, number>();
  for (const [component, members] of componentMembers) {
    const base = componentLevel.get(component) ?? 0;
    if (members.length === 1) {
      level.set(members[0], base);
      continue;
    }
    const ordered = members
      .map((id) => recipes.find((recipe) => recipe.id === id)!)
      .sort((a, b) => a.y - b.y || a.x - b.x || a.title.localeCompare(b.title));
    ordered.forEach((recipe, offset) => level.set(recipe.id, base + offset));
  }
  const maxLevel = Math.max(maxRaw, ...level.values());

  /* 4. 按层级分列，并用重心法排序减少交叉。 */
  const usesFlow = [...flow.values()].some((targets) => targets.size > 0);
  let layers: string[][];
  if (!usesFlow) {
    // 没有任何供需关系：按原有位置大致排成方阵。
    const cols = Math.max(1, Math.ceil(Math.sqrt(recipes.length * 1.4)));
    const sorted = [...recipes].sort(
      (a, b) => a.y - b.y || a.x - b.x || a.title.localeCompare(b.title),
    );
    layers = Array.from({ length: cols }, () => []);
    sorted.forEach((recipe, index) => layers[index % cols].push(recipe.id));
    layers.forEach((layer, index) => layer.forEach((id) => level.set(id, index)));
  } else {
    layers = Array.from({ length: maxLevel + 1 }, () => []);
    for (const recipe of recipes) layers[level.get(recipe.id) ?? 0].push(recipe.id);
    layers = layers.filter((layer) => layer.length > 0);
    layers.forEach((layer) =>
      layer.sort((a, b) => {
        const recipeA = recipes.find((recipe) => recipe.id === a)!;
        const recipeB = recipes.find((recipe) => recipe.id === b)!;
        return recipeA.y - recipeB.y || recipeA.x - recipeB.x || recipeA.title.localeCompare(recipeB.title);
      }),
    );
  }

  const layerOf = new Map<string, number>();
  const indexInLayer = new Map<string, number>();
  const syncLayerOf = () =>
    layers.forEach((layer, layerIndex) => layer.forEach((id) => layerOf.set(id, layerIndex)));
  syncLayerOf();

  if (usesFlow) {
    orderLayersByBarycenter(layers, adjacency, layerOf, indexInLayer, 8);
    syncLayerOf();
    // 重心法可能落到局部最优：再用「每个环内的旋转」做几轮整体评估，取交叉最少的排列。
    let bestCrossings = countCrossings(layers, flow, layerOf, indexInLayer);
    const baseline = layers.map((layer) => [...layer]);
    for (let attempt = 0; attempt < 3 && bestCrossings > 0; attempt += 1) {
      const candidate = layers.map((layer) => {
        if (layer.length < 2) return [...layer];
        const shift = (attempt + 1) % layer.length;
        return [...layer.slice(shift), ...layer.slice(0, shift)];
      });
      const candidateLayerOf = new Map(layerOf);
      const candidateIndex = new Map<string, number>();
      candidate.forEach((layer, layerIndex) =>
        layer.forEach((id, index) => {
          candidateLayerOf.set(id, layerIndex);
          candidateIndex.set(id, index);
        }),
      );
      const crossings = countCrossings(candidate, flow, candidateLayerOf, candidateIndex);
      if (crossings < bestCrossings) {
        bestCrossings = crossings;
        layers = candidate;
      }
    }
    if (layers !== baseline) syncLayerOf();
    layers.forEach((layer) =>
      layer.forEach((id, index) => indexInLayer.set(id, index)),
    );
  }

  const columns = layers.length;

  /* 5. 列与车道的横向坐标。 */
  const itemLane = new Map<string, number>();
  const lanesUsed = new Set<number>();
  for (const item of doc.items) {
    const prodCols = [...(producers.get(item.key) ?? [])]
      .map((id) => layerOf.get(id))
      .filter((value): value is number => value !== undefined);
    const conCols = [...(consumers.get(item.key) ?? [])]
      .map((id) => layerOf.get(id))
      .filter((value): value is number => value !== undefined);
    let lane: number;
    if (prodCols.length > 0) lane = Math.max(...prodCols);
    else if (conCols.length > 0) lane = Math.min(...conCols) - 1;
    else lane = columns - 1;
    lane = clampValue(lane, -1, columns - 1);
    itemLane.set(item.key, lane);
    lanesUsed.add(lane);
  }

  const laneX: Record<number, number> = {};
  const columnX: number[] = [];
  let cursor = LAYOUT_ORIGIN;
  if (lanesUsed.has(-1)) {
    laneX[-1] = cursor;
    cursor += ITEM_CARD_W + LANE_GAP;
  }
  for (let layerIndex = 0; layerIndex < columns; layerIndex += 1) {
    columnX[layerIndex] = cursor;
    cursor += CARD_W + LANE_GAP;
    if (lanesUsed.has(layerIndex)) {
      laneX[layerIndex] = cursor;
      cursor += ITEM_CARD_W + LANE_GAP;
    }
  }

  /* 6. 列内纵向位置：由相邻层重心决定，同层按顺序排开且不重叠。 */
  const recipeById = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  const centerY = new Map<string, number>();
  const defaultCenter = RECIPE_CARD_H / 2;

  const placeLayer = (layerIndex: number, desired: number[]) => {
    const layer = layers[layerIndex];
    const order = layer.map((id, index) => ({ id, desired: desired[index] }));
    order.sort((a, b) => a.desired - b.desired || a.id.localeCompare(b.id));
    const resolved: number[] = [];
    order.forEach((entry, index) => {
      const minCenter =
        index === 0 ? entry.desired : resolved[index - 1] + RECIPE_CARD_H + RECIPE_ROW_GAP;
      resolved.push(Math.max(entry.desired, minCenter));
    });
    // 整体回移到期望的重心位置上，避免整列单调下坠。
    const meanDesired = order.reduce((sum, entry) => sum + entry.desired, 0) / order.length;
    const meanResolved = resolved.reduce((sum, value) => sum + value, 0) / resolved.length;
    const shift = meanDesired - meanResolved;
    order.forEach((entry, index) => centerY.set(entry.id, resolved[index] + shift));
  };

  // 初始：按原有纵向位置。
  layers.forEach((layer, layerIndex) => {
    placeLayer(
      layerIndex,
      layer.map((id) => recipeById.get(id)!.y + defaultCenter),
    );
  });
  // 多轮上下扫描：每层的期望位置取相邻层的平均值，让同一条线尽量水平。
  for (let sweep = 0; sweep < 6; sweep += 1) {
    const forward = sweep % 2 === 0;
    const indexes = layers.map((_, index) => index);
    const targets = forward ? indexes.slice(1) : indexes.slice(0, -1).reverse();
    for (const layerIndex of targets) {
      const layer = layers[layerIndex];
      const desired = layer.map((id) => {
        const adjacent = [...(adjacency.get(id) ?? [])].filter((other) => centerY.has(other));
        if (adjacent.length === 0) return centerY.get(id) ?? defaultCenter;
        return (
          adjacent.reduce((sum, other) => sum + (centerY.get(other) ?? defaultCenter), 0) /
          adjacent.length
        );
      });
      placeLayer(layerIndex, desired);
    }
  }

  // 统一平移到 LAYOUT_ORIGIN，避免负数坐标。
  let minTop = Infinity;
  for (const [id, center] of centerY) {
    if (!recipeById.has(id)) continue;
    minTop = Math.min(minTop, center - RECIPE_CARD_H / 2);
  }
  const verticalShift = Number.isFinite(minTop) ? LAYOUT_ORIGIN - minTop : 0;
  for (const [id, center] of centerY) {
    if (!recipeById.has(id)) continue;
    recipePositions[id] = {
      x: columnX[layerOf.get(id) ?? 0],
      y: Math.round(center + verticalShift - RECIPE_CARD_H / 2),
    };
  }

  /* 7. 物品卡片：放在车道里，纵向居中于相关配方。 */
  for (const lane of lanesUsed) {
    const laneItems = doc.items.filter((item) => itemLane.get(item.key) === lane);
    if (laneItems.length === 0) continue;
    const desired = laneItems.map((item) => {
      const connected = new Set([
        ...(producers.get(item.key) ?? []),
        ...(consumers.get(item.key) ?? []),
      ]);
      const centers = [...connected]
        .map((id) => recipePositions[id]?.y)
        .filter((value): value is number => value !== undefined)
        .map((y) => y + RECIPE_CARD_H / 2);
      if (centers.length === 0) return LAYOUT_ORIGIN + defaultCenter;
      return centers.reduce((sum, value) => sum + value, 0) / centers.length;
    });
    const order = laneItems.map((item, index) => ({ item, desired: desired[index] }));
    order.sort((a, b) => a.desired - b.desired || a.item.name.localeCompare(b.item.name));
    const resolved: number[] = [];
    order.forEach((entry, index) => {
      const minCenter =
        index === 0 ? entry.desired : resolved[index - 1] + ITEM_CARD_H + ITEM_STACK_GAP;
      resolved.push(Math.max(entry.desired, minCenter));
    });
    const meanDesired = order.reduce((sum, entry) => sum + entry.desired, 0) / order.length;
    const meanResolved = resolved.reduce((sum, value) => sum + value, 0) / resolved.length;
    const shift = meanDesired - meanResolved;
    order.forEach((entry, index) => {
      itemPositions[entry.item.key] = {
        x: laneX[lane],
        y: Math.round(resolved[index] + shift - ITEM_CARD_H / 2),
      };
    });
  }

  return { recipePositions, itemPositions, columns };
}

export function applyLayout(doc: RecipeDoc): { doc: RecipeDoc; columns: number } {
  if (doc.recipes.length === 0) return { doc, columns: 0 };
  const { recipePositions, itemPositions, columns } = computeLayout(doc);
  return {
    columns,
    doc: {
      ...doc,
      recipes: doc.recipes.map((recipe) => {
        const position = recipePositions[recipe.id];
        return position ? { ...recipe, x: position.x, y: position.y } : recipe;
      }),
      items: doc.items.map((item) => {
        const position = itemPositions[item.key];
        return position ? { ...item, x: position.x, y: position.y } : item;
      }),
    },
  };
}

/** ── 视口、边界与落点 ───────────────────────────────────────────── */
export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export function boundsOfRecipes(recipes: Recipe[]): Bounds | null {
  if (recipes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const recipe of recipes) {
    minX = Math.min(minX, recipe.x);
    minY = Math.min(minY, recipe.y);
    maxX = Math.max(maxX, recipe.x + CARD_W);
    maxY = Math.max(maxY, recipe.y + RECIPE_CARD_H);
  }
  return { minX, minY, maxX, maxY };
}

export function boundsOfNodes(doc: RecipeDoc): Bounds | null {
  const boxes = getVisibleNodeBoxes(doc);
  if (boxes.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const box of boxes) {
    minX = Math.min(minX, box.x);
    minY = Math.min(minY, box.y);
    maxX = Math.max(maxX, box.x + box.w);
    maxY = Math.max(maxY, box.y + box.h);
  }
  return { minX, minY, maxX, maxY };
}

/** 可见卡片与连线标签的完整包围盒，用于「适应视图」。 */
export function boundsOfDoc(doc: RecipeDoc): Bounds | null {
  const base = boundsOfNodes(doc);
  if (!base) return null;
  let { minX, minY, maxX, maxY } = base;
  for (const edge of doc.edges) {
    if (!edgeVisible(edge, doc)) continue;
    const geometry = edgeGeometry(edge, doc);
    if (!geometry) continue;
    minX = Math.min(minX, geometry.midX - 42);
    maxX = Math.max(maxX, geometry.midX + 42);
    minY = Math.min(minY, geometry.midY - 16);
    maxY = Math.max(maxY, geometry.midY + 16);
  }
  return { minX, minY, maxX, maxY };
}

export function clampZoom(zoom: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

export function fitViewport(
  bounds: Bounds | null,
  windowWidth: number,
  windowHeight: number,
  panelOpen: boolean,
  sidebarOpen = false,
): Viewport {
  if (!bounds) return { x: 0, y: 0, zoom: 1 };
  const narrow = windowWidth < 920;
  const top = narrow ? 138 : 136;
  const left = narrow ? 16 : sidebarOpen ? SIDEBAR_W + LIBRARY_RAIL_W + 30 : 20;
  const right = narrow ? 16 : panelOpen ? PANEL_W + 16 + 32 : 28;
  const bottom = narrow ? 112 : 164;
  const availableW = Math.max(240, windowWidth - left - right);
  const availableH = Math.max(200, windowHeight - top - bottom);
  const boundsW = Math.max(1, bounds.maxX - bounds.minX);
  const boundsH = Math.max(1, bounds.maxY - bounds.minY);
  const zoom = Math.min(1, Math.min(availableW / boundsW, availableH / boundsH));
  const finalZoom = clampZoom(zoom);
  return {
    x: Math.round(left + (availableW - boundsW * finalZoom) / 2 - bounds.minX * finalZoom),
    y: Math.round(top + (availableH - boundsH * finalZoom) / 2 - bounds.minY * finalZoom),
    zoom: Math.round(finalZoom * 100) / 100,
  };
}

export function viewportCenterWorld(
  viewport: Viewport,
  windowWidth: number,
  windowHeight: number,
  panelOpen: boolean,
  sidebarOpen = false,
): { x: number; y: number } {
  const narrow = windowWidth < 920;
  const panelW = panelOpen && !narrow ? PANEL_W + 32 : 0;
  const sidebarW = sidebarOpen && !narrow ? SIDEBAR_W + LIBRARY_RAIL_W + LIBRARY_RAIL_GAP : 0;
  const screenCenterX = sidebarW + (windowWidth - sidebarW - panelW) / 2;
  const screenCenterY =
    narrow && panelOpen
      ? Math.max(165, Math.min(windowHeight * 0.22, 200))
      : 136 + (windowHeight - 136 - 164) / 2;
  return {
    x: (screenCenterX - viewport.x) / viewport.zoom,
    y: (screenCenterY - viewport.y) / viewport.zoom,
  };
}

export function centerOnNode(
  recipe: Recipe,
  viewport: Viewport,
  windowWidth: number,
  windowHeight: number,
  panelOpen: boolean,
  sidebarOpen = false,
): Viewport {
  const narrow = windowWidth < 920;
  const sidebarW = sidebarOpen && !narrow ? SIDEBAR_W + LIBRARY_RAIL_W + LIBRARY_RAIL_GAP : 0;
  const usableW = narrow ? windowWidth : windowWidth - sidebarW - (panelOpen ? PANEL_W + 32 : 0);
  const zoom = Math.max(viewport.zoom, narrow ? 0.62 : 0.82);
  const centerX = sidebarW + usableW / 2;
  const centerY =
    narrow && panelOpen
      ? Math.max(165, Math.min(windowHeight * 0.22, 200))
      : 136 + (windowHeight - 136 - 164) / 2;
  return {
    x: Math.round(centerX - (recipe.x + CARD_W / 2) * zoom),
    y: Math.round(centerY - (recipe.y + RECIPE_CARD_H / 2) * zoom),
    zoom,
  };
}

export function centerOnItem(
  item: ItemCard,
  viewport: Viewport,
  windowWidth: number,
  windowHeight: number,
  panelOpen: boolean,
  sidebarOpen = false,
): Viewport {
  const narrow = windowWidth < 920;
  const sidebarW = sidebarOpen && !narrow ? SIDEBAR_W + LIBRARY_RAIL_W + LIBRARY_RAIL_GAP : 0;
  const usableW = narrow ? windowWidth : windowWidth - sidebarW - (panelOpen ? PANEL_W + 32 : 0);
  const zoom = Math.max(viewport.zoom, narrow ? 0.62 : 0.82);
  const centerX = sidebarW + usableW / 2;
  const centerY =
    narrow && panelOpen
      ? Math.max(165, Math.min(windowHeight * 0.22, 200))
      : 136 + (windowHeight - 136 - 164) / 2;
  return {
    x: Math.round(centerX - (item.x + ITEM_CARD_W / 2) * zoom),
    y: Math.round(centerY - (item.y + ITEM_CARD_H / 2) * zoom),
    zoom,
  };
}

function rectsOverlap(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
  margin: number,
): boolean {
  return (
    a.x < b.x + b.w + margin &&
    a.x + a.w + margin > b.x &&
    a.y < b.y + b.h + margin &&
    a.y + a.h + margin > b.y
  );
}

/** 在期望位置附近寻找不与现有配方 / 物品卡片重叠的落点。 */
export function findFreePosition(
  doc: RecipeDoc,
  desired: { x: number; y: number },
  size: { w: number; h: number },
): { x: number; y: number } {
  const margin = 16;
  const obstacles = [
    ...doc.recipes.map((recipe) => ({ x: recipe.x, y: recipe.y, w: CARD_W, h: RECIPE_CARD_H })),
    ...doc.items.map((item) => ({ x: item.x, y: item.y, w: ITEM_CARD_W, h: ITEM_CARD_H })),
  ];
  const collides = (x: number, y: number) => {
    const test = { x, y, w: size.w, h: size.h };
    return obstacles.some((obstacle) => rectsOverlap(test, obstacle, margin));
  };
  if (!collides(desired.x, desired.y)) return desired;
  const stepX = size.w + 32;
  const stepY = Math.max(size.h, 96) + 32;
  for (let ring = 1; ring <= 10; ring += 1) {
    for (let dy = -ring; dy <= ring; dy += 1) {
      for (let dx = -ring; dx <= ring; dx += 1) {
        if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
        const candidate = { x: desired.x + dx * stepX, y: desired.y + dy * stepY };
        if (!collides(candidate.x, candidate.y)) return candidate;
      }
    }
  }
  return { x: desired.x + stepX * 11, y: desired.y + stepY * 11 };
}

/** ── 导入 / 存储校验 ─────────────────────────────────────────────── */
function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** 校验导入的十六进制颜色；不合法时返回 undefined（回落到自动配色）。 */
export function parseColor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return /^#[0-9a-f]{6}$/i.test(trimmed) ? trimmed.toLowerCase() : undefined;
}

/**
 * 校验导入的图标名。
 * 这里维护一份名字白名单（而不是从 Icon.tsx 导入），
 * 避免 model 与组件层互相引用造成循环依赖。
 */
const KNOWN_ICON_NAMES = new Set([
  'plus', 'close', 'trash', 'copy', 'fit', 'layout', 'link', 'undo', 'redo',
  'download', 'upload', 'more', 'help', 'search', 'chevronDown', 'chevronLeft',
  'book', 'minus', 'check', 'info', 'image', 'fileJson', 'sparkles', 'arrowRight',
  'arrowDown', 'flame', 'gear', 'pickaxe', 'flask', 'roller', 'factory', 'map',
  'keyboard', 'mouse', 'eye', 'eyeOff', 'sun', 'moon', 'box', 'anvil', 'bolt',
  'brick', 'saw', 'droplet', 'leaf', 'wheat', 'diamond', 'star', 'bell', 'cog',
  'crate', 'truck', 'tower', 'windmill', 'battery', 'chip', 'pipe', 'tank', 'tool',
]);

export function parseIconName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return KNOWN_ICON_NAMES.has(trimmed) ? trimmed : undefined;
}

function parseStacks(raw: unknown, kind: 'input' | 'output', usedIds: Set<string>): ItemStack[] {
  if (!Array.isArray(raw)) return [];
  const stacks: ItemStack[] = [];
  raw.slice(0, 40).forEach((entry) => {
    const record = asRecord(entry);
    if (!record) return;
    const item = typeof record.item === 'string' ? record.item.trim().slice(0, 80) : '';
    const amount = finiteOr(record.amount, 1);
    let id =
      typeof record.id === 'string' && record.id.length > 0
        ? record.id.slice(0, 80)
        : uid(kind === 'input' ? 'i' : 'o');
    if (usedIds.has(id)) id = uid(kind === 'input' ? 'i' : 'o');
    usedIds.add(id);
    stacks.push({ id, item, amount: amount > 0 ? Math.min(1_000_000, amount) : 1 });
  });
  return stacks;
}

function parseAnchor(raw: unknown, box: NodeBox): AnchorPoint | undefined {
  const anchor = asRecord(raw);
  if (!anchor) return undefined;
  const x = finiteOr(anchor.x, NaN);
  const y = finiteOr(anchor.y, NaN);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  // 统一吸附到卡片边缘，避免旧数据或损坏文件把出入点放在卡片内部。
  return nearestAnchorOnBox(box, { x: box.x + x, y: box.y + y });
}

/**
 * 解析一个标签页。
 * 新版标签页只保存位置 / 隐藏关系；旧版标签页存的是整份 doc，这里做迁移。
 */
export function parseSheet(raw: unknown, index: number, allRecipeIds: string[] = []): Sheet | null {
  const record = asRecord(raw);
  if (!record) return null;
  const id = typeof record.id === 'string' && record.id ? record.id : uid('s');
  const name =
    (typeof record.name === 'string' ? record.name.trim().slice(0, 40) : '') || `配方页 ${index + 1}`;
  const viewport = record.viewport
    ? parseProjectFileViewport(record.viewport)
    : { x: 0, y: 0, zoom: 1 };

  // 旧版：每页存了整份 doc —— 用它的配方位置与隐藏状态迁移过来。
  const legacyDoc = asRecord(record.doc);
  if (legacyDoc) {
    try {
      const parsed = parseProjectFile(legacyDoc);
      const recipePositions: Record<string, { x: number; y: number }> = {};
      const itemPositions: Record<string, { x: number; y: number }> = {};
      const visibleRecipes: string[] = [];
      for (const recipe of parsed.doc.recipes) {
        recipePositions[recipe.id] = { x: recipe.x, y: recipe.y };
        if (!recipe.hidden) visibleRecipes.push(recipe.id);
      }
      for (const item of parsed.doc.items) itemPositions[item.key] = { x: item.x, y: item.y };
      return { id, name, recipePositions, itemPositions, visibleRecipes, viewport };
    } catch {
      return null;
    }
  }

  const parsePositions = (value: unknown) => {
    const positions: Record<string, { x: number; y: number }> = {};
    const entries = asRecord(value);
    if (!entries) return positions;
    for (const [key, position] of Object.entries(entries)) {
      const point = asRecord(position);
      if (!point) continue;
      positions[key] = {
        x: Math.max(-1_000_000, Math.min(1_000_000, finiteOr(point.x, LAYOUT_ORIGIN))),
        y: Math.max(-1_000_000, Math.min(1_000_000, finiteOr(point.y, LAYOUT_ORIGIN))),
      };
    }
    return positions;
  };

  return {
    id,
    name,
    recipePositions: parsePositions(record.recipePositions),
    itemPositions: parsePositions(record.itemPositions),
    // 新版只认「显示了什么」；旧版记的是「隐藏了什么」，在这里反向迁移。
    visibleRecipes: Array.isArray(record.visibleRecipes)
      ? record.visibleRecipes.filter((entry): entry is string => typeof entry === 'string').slice(0, 300)
      : Array.isArray(record.hiddenRecipes)
        ? allRecipeIds.filter(
            (id) => !(record.hiddenRecipes as unknown[]).includes(id),
          )
        : allRecipeIds,
    viewport,
  };
}

function parseProjectFileViewport(raw: unknown): Viewport {
  const record = asRecord(raw);
  if (!record) return { x: 0, y: 0, zoom: 1 };
  const zoom = clampZoom(finiteOr(record.zoom, 1));
  return { x: finiteOr(record.x, 0), y: finiteOr(record.y, 0), zoom };
}

export function parseProjectFile(raw: unknown): {
  doc: RecipeDoc;
  viewport?: Viewport;
  sidebarOpen?: boolean;
  /** 旧版没有 items 的备份：已重建物品卡片与连线，并按新卡片尺寸重新自动布局 */
  migratedFromRecipeOnly?: boolean;
} {
  const record = asRecord(raw);
  if (!record) throw new Error('文件内容不是有效的配方网备份');
  if (record.version !== undefined && record.version !== 1) throw new Error('不支持的备份版本，当前仅支持版本 1');
  if (!Array.isArray(record.recipes) || !Array.isArray(record.edges)) {
    throw new Error('备份中缺少配方或连线数据');
  }
  if (record.recipes.length > 300) throw new Error('配方数量超过 300 个，无法导入');
  if (record.edges.length > 2000) throw new Error('连线数量超过 2000 条，无法导入');
  if (Array.isArray(record.buildings) && record.buildings.length > 400) {
    throw new Error('建筑数量超过 400 个，无法导入');
  }

  const usedRecipeIds = new Set<string>();
  const recipes: Recipe[] = [];
  record.recipes.forEach((entry) => {
    const r = asRecord(entry);
    if (!r) return;
    let id = typeof r.id === 'string' && r.id.length > 0 ? r.id.slice(0, 100) : uid('r');
    if (usedRecipeIds.has(id)) id = uid('r');
    usedRecipeIds.add(id);
    const usedStackIds = new Set<string>();
    const inputs = parseStacks(r.inputs, 'input', usedStackIds);
    const outputs = parseStacks(r.outputs, 'output', usedStackIds);
    const duration = finiteOr(r.duration, 1);
    recipes.push({
      id,
      title: (typeof r.title === 'string' ? r.title.trim().slice(0, 120) : '') || '未命名配方',
      building: (typeof r.building === 'string' ? r.building.trim().slice(0, 80) : '') || '未指定建筑',
      duration: duration > 0 ? Math.min(86400, duration) : 1,
      inputs,
      outputs,
      note: typeof r.note === 'string' ? r.note.slice(0, 2000) : '',
      hidden: r.hidden === true,
      x: Math.max(-1_000_000, Math.min(1_000_000, finiteOr(r.x, 0))),
      y: Math.max(-1_000_000, Math.min(1_000_000, finiteOr(r.y, 0))),
    });
  });

  const rawItems: ItemCard[] = [];
  if (Array.isArray(record.items)) {
    const seenItemKeys = new Set<string>();
    record.items.slice(0, 400).forEach((entry) => {
      const item = asRecord(entry);
      if (!item) return;
      const name = typeof item.name === 'string' ? item.name.trim().slice(0, 80) : '';
      const key = normalizeItem(typeof item.key === 'string' ? item.key : name);
      if (!key || seenItemKeys.has(key)) return;
      seenItemKeys.add(key);
      const color = parseColor(item.color);
      const icon = parseIconName(item.icon);
      rawItems.push({
        key,
        name: name || key,
        x: Math.max(-1_000_000, Math.min(1_000_000, finiteOr(item.x, LAYOUT_ORIGIN))),
        y: Math.max(-1_000_000, Math.min(1_000_000, finiteOr(item.y, LAYOUT_ORIGIN))),
        ...(item.hidden === true ? { hidden: true } : {}),
        ...(item.manual === true ? { manual: true } : {}),
        ...(color ? { color } : {}),
        ...(icon ? { icon } : {}),
      });
    });
  }

  const rawBuildings: BuildingCard[] = [];
  if (Array.isArray(record.buildings)) {
    const seenBuildingKeys = new Set<string>();
    record.buildings.slice(0, 400).forEach((entry) => {
      const building = asRecord(entry);
      if (!building) return;
      const name = typeof building.name === 'string' ? building.name.trim().slice(0, 80) : '';
      if (!name) return;
      const key = buildingKey(name);
      if (seenBuildingKeys.has(key)) return;
      seenBuildingKeys.add(key);
      const color = parseColor(building.color);
      const icon = parseIconName(building.icon);
      rawBuildings.push({
        key,
        name,
        ...(building.hidden === true ? { hidden: true } : {}),
        ...(building.manual === true ? { manual: true } : {}),
        ...(color ? { color } : {}),
        ...(icon ? { icon } : {}),
      });
    });
  }

  const rawGroups: LoomGroup[] = [];
  if (Array.isArray(record.groups)) {
    const seenGroupIds = new Set<string>();
    record.groups.slice(0, 200).forEach((entry) => {
      const group = asRecord(entry);
      if (!group) return;
      const id = typeof group.id === 'string' && group.id ? group.id : uid('g');
      if (seenGroupIds.has(id)) return;
      seenGroupIds.add(id);
      const pick = (value: unknown, limit: number) =>
        Array.isArray(value)
          ? value.filter((member): member is string => typeof member === 'string').slice(0, limit)
          : [];
      const color = parseColor(group.color);
      rawGroups.push({
        id,
        name:
          (typeof group.name === 'string' ? group.name.trim().slice(0, 60) : '') || '未命名分组',
        ...(color ? { color } : {}),
        ...(group.hidden === true ? { hidden: true } : {}),
        recipes: pick(group.recipes, 1000),
        items: pick(group.items, 1000),
        buildings: pick(group.buildings, 400),
      });
    });
  }

  const legacy = !Array.isArray(record.items);
  let doc = syncGraph({
    name: '未命名画布',
    recipes,
    edges: [],
    items: legacy ? [] : rawItems,
    buildings: legacy ? [] : rawBuildings,
    groups: legacy ? [] : rawGroups,
  });
  if (legacy) doc = applyLayout(doc).doc;

  if (!legacy) {
    // 已保存的新版备份：恢复连线上已有的自由出入点。
    const rawEdges = new Map<string, Record<string, unknown>>();
    record.edges.forEach((entry) => {
      const e = asRecord(entry);
      if (e && typeof e.id === 'string') rawEdges.set(e.id, e);
    });
    doc = {
      ...doc,
      edges: doc.edges.map((edge) => {
        const rawEdge = rawEdges.get(edge.id);
        if (!rawEdge) return edge;
        if (rawEdge.sourceNodeId !== edge.sourceNodeId || rawEdge.targetNodeId !== edge.targetNodeId) {
          return edge;
        }
        const sourceBox = getNodeBox(doc, edge.sourceNodeId);
        const targetBox = getNodeBox(doc, edge.targetNodeId);
        if (!sourceBox || !targetBox) return edge;
        const sourceAnchor = parseAnchor(rawEdge.sourceAnchor, sourceBox);
        const targetAnchor = parseAnchor(rawEdge.targetAnchor, targetBox);
        return {
          ...edge,
          ...(sourceAnchor ? { sourceAnchor } : {}),
          ...(targetAnchor ? { targetAnchor } : {}),
        };
      }),
    };
  }

  const name = (typeof record.name === 'string' ? record.name.trim().slice(0, 80) : '') || '导入的配方网';
  doc = { ...doc, name };
  let viewport: Viewport | undefined;
  const rawViewport = asRecord(record.viewport);
  if (rawViewport) {
    const zoom = finiteOr(rawViewport.zoom, 1);
    viewport = { x: finiteOr(rawViewport.x, 0), y: finiteOr(rawViewport.y, 0), zoom: clampZoom(zoom) };
  }
  return {
    doc,
    viewport,
    sidebarOpen: typeof record.sidebarOpen === 'boolean' ? record.sidebarOpen : undefined,
    migratedFromRecipeOnly: legacy,
  };
}

export function makeBlankDoc(name = '未命名画布'): RecipeDoc {
  return { name, recipes: [], edges: [], items: [], buildings: [] };
}
