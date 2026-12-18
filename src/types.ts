export type StackKind = 'input' | 'output';
export type NodeSide = 'top' | 'right' | 'bottom' | 'left';

/** 自由出入点：相对卡片左上角的坐标，可位于卡片任意一条边上 */
export interface AnchorPoint {
  x: number;
  y: number;
  side: NodeSide;
}

export interface ItemStack {
  id: string;
  item: string;
  /** 每批次的用量或产量 */
  amount: number;
}

/** 建筑 / 配方卡片 */
export interface Recipe {
  id: string;
  title: string;
  building: string;
  /** 每批耗时（秒） */
  duration: number;
  inputs: ItemStack[];
  outputs: ItemStack[];
  note?: string;
  /** 隐藏的配方仍在左侧列表中，只是不显示在画布上 */
  hidden?: boolean;
  x: number;
  y: number;
}

/** 物品卡片：根据所有配方里的原料与产物自动生成 */
export interface ItemCard {
  key: string;
  name: string;
  x: number;
  y: number;
  /** 手动隐藏后，卡片和与它相连的物料线不显示 */
  hidden?: boolean;
  /** 在左栏手动添加：即使没有任何配方引用，也会作为独立卡片保留 */
  manual?: boolean;
  /** 自定义配色（十六进制）；未设置时按物品名哈希 */
  color?: string;
  /** 自定义图标；未设置时用默认盒子图标 */
  icon?: string;
}

/** 建筑卡片（左栏资源库中的建筑）：配方通过建筑名称归属 */
export interface BuildingCard {
  key: string;
  name: string;
  /** 隐藏建筑会一起隐藏属于它的全部配方卡片 */
  hidden?: boolean;
  /** 在左栏手动添加：即使暂无配方使用，也保留在建筑列表中 */
  manual?: boolean;
  /** 自定义配色（十六进制）；未设置时按建筑名哈希 */
  color?: string;
  /** 自定义图标；未设置时按建筑名推断 */
  icon?: string;
}

/**
 * 有向连线：
 * - 产出连线：配方卡片 → 物品卡片（sourceStackId 指向配方产物行）
 * - 消耗连线：物品卡片 → 配方卡片（targetStackId 指向配方原料行）
 */
export interface Edge {
  id: string;
  sourceNodeId: string;
  sourceStackId: string;
  targetNodeId: string;
  targetStackId: string;
  /** 拖动出入点后记录；不填时按两张卡片的相对方位自动计算 */
  sourceAnchor?: AnchorPoint;
  targetAnchor?: AnchorPoint;
}

/** 分组目标：配方卡片、物品卡片或建筑。 */
export type GroupKind = 'recipe' | 'item' | 'building';

/**
 * 统一分组：可以同时装下配方、物品与建筑三类成员。
 * - 配方成员用 recipe.id
 * - 物品成员用 item.key（归一化后的物料名）
 * - 建筑成员用 building.key
 * 同组成员一起显示 / 隐藏、一起拖动（画布上的卡片成员）。
 */
export interface LoomGroup {
  id: string;
  name: string;
  color?: string;
  hidden?: boolean;
  recipes?: string[];
  items?: string[];
  buildings?: string[];
}

export interface RecipeDoc {
  name: string;
  recipes: Recipe[];
  edges: Edge[];
  items: ItemCard[];
  buildings: BuildingCard[];
  /** 统一分组（可选，旧存档没有这个字段） */
  groups?: LoomGroup[];
}

/**
 * 一个标签页（工作表）：所有页共用同一套配方、物品与建筑，
 * 但每一页可以有自己的「配方摆放位置」与「显示的配方集合」。
 */
export interface Sheet {
  id: string;
  name: string;
  /** 这一页里配方卡片的左上角位置（配方 id → 坐标） */
  recipePositions: Record<string, { x: number; y: number }>;
  /** 这一页里物品卡片的左上角位置（物品 key → 坐标） */
  itemPositions: Record<string, { x: number; y: number }>;
  /**
   * 这一页**显示**的配方 id 列表（包含式）。
   * 只有出现在这里的配方才会出现在这一页；新加的配方由当前页自动收录。
   */
  visibleRecipes: string[];
  viewport: Viewport;
}

export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export interface ProjectFile {
  app: 'recipe-loom';
  version: 1;
  exportedAt: string;
  name: string;
  recipes: Recipe[];
  edges: Edge[];
  items?: ItemCard[];
  buildings?: BuildingCard[];
  viewport?: Viewport;
  sidebarOpen?: boolean;
}

export interface StackDraft {
  key: string;
  item: string;
  amount: string;
}

export interface RecipeDraft {
  title: string;
  building: string;
  duration: string;
  note: string;
  inputs: StackDraft[];
  outputs: StackDraft[];
}
