import type { RecipeDoc, Sheet, Viewport } from '../types';
import { boundsOfDoc, fitViewport, parseProjectFile, parseSheet } from './model';
import { createSampleDoc } from '../data/sample';

const STORAGE_KEY = 'recipe-loom:project:v1';

export interface StoredProject {
  doc: RecipeDoc;
  viewport: Viewport;
  savedAt: number;
}

export interface InitialProject {
  doc: RecipeDoc;
  viewport: Viewport;
  savedAt: number | null;
  fromStorage: boolean;
  sidebarOpen?: boolean;
  /** 多标签页：旧存档只有一页 */
  sheets: Sheet[];
  activeSheetId: string;
}

const sheetId = () => `s_${Math.random().toString(36).slice(2, 10)}`;

export function loadInitialProject(): InitialProject {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const record = JSON.parse(raw) as Record<string, unknown>;
      const parsed = parseProjectFile(record);
      let viewport = parsed.viewport ?? { x: 0, y: 0, zoom: 1 };
      if (parsed.migratedFromRecipeOnly) {
        // 旧存档没有物品卡片，卡片尺寸和布局都变了：按新布局重新适应一次视野。
        viewport = fitViewport(
          boundsOfDoc(parsed.doc),
          window.innerWidth,
          window.innerHeight,
          false,
          parsed.sidebarOpen ?? window.innerWidth >= 920,
        );
      }
      const allRecipeIds = parsed.doc.recipes.map((recipe) => recipe.id);
      const sheets: Sheet[] = Array.isArray(record.sheets)
        ? (record.sheets as unknown[])
            .map((entry, index) => parseSheet(entry, index, allRecipeIds))
            .filter((sheet): sheet is Sheet => sheet !== null)
        : [];
      // 所有页共用一份文档：顶层 recipes / items 是唯一的数据源。
      const baseDoc = parsed.doc;
      if (sheets.length === 0) {
        const sheet: Sheet = {
          id: sheetId(),
          name: '配方页 1',
          recipePositions: Object.fromEntries(
            baseDoc.recipes.map((recipe) => [recipe.id, { x: recipe.x, y: recipe.y }]),
          ),
          itemPositions: Object.fromEntries(
            baseDoc.items.map((item) => [item.key, { x: item.x, y: item.y }]),
          ),
          visibleRecipes: baseDoc.recipes
            .filter((recipe) => !recipe.hidden)
            .map((recipe) => recipe.id),
          viewport,
        };
        sheets.push(sheet);
      }
      const activeSheetId =
        typeof record.activeSheetId === 'string' && sheets.some((sheet) => sheet.id === record.activeSheetId)
          ? record.activeSheetId
          : sheets[0].id;
      const active = sheets.find((sheet) => sheet.id === activeSheetId)!;
      // 把当前页的位置 / 显隐关系套到共用文档上。
      const visibleSet = new Set(active.visibleRecipes);
      const activeDoc: RecipeDoc = {
        ...baseDoc,
        recipes: baseDoc.recipes.map((recipe) => {
          const position = active.recipePositions[recipe.id];
          return {
            ...recipe,
            ...(position ? { x: position.x, y: position.y } : {}),
            hidden: !visibleSet.has(recipe.id),
          };
        }),
        items: baseDoc.items.map((item) => {
          const position = active.itemPositions[item.key];
          return position ? { ...item, x: position.x, y: position.y } : item;
        }),
      };
      return {
        doc: activeDoc,
        viewport: active.viewport,
        savedAt: typeof record.savedAt === 'number' ? record.savedAt : Date.now(),
        fromStorage: true,
        sidebarOpen: parsed.sidebarOpen,
        sheets,
        activeSheetId,
      };
    }
  } catch (error) {
    console.warn('[recipe-loom] 无法读取本地存档，将加载示例画布。', error);
  }
  const doc = createSampleDoc();
  const viewport = { x: 0, y: 0, zoom: 1 };
  return {
    doc,
    viewport,
    savedAt: null,
    fromStorage: false,
    sheets: [
      {
        id: sheetId(),
        name: '配方页 1',
        recipePositions: Object.fromEntries(
          doc.recipes.map((recipe) => [recipe.id, { x: recipe.x, y: recipe.y }]),
        ),
        itemPositions: Object.fromEntries(
          doc.items.map((item) => [item.key, { x: item.x, y: item.y }]),
        ),
        visibleRecipes: doc.recipes.filter((recipe) => !recipe.hidden).map((recipe) => recipe.id),
        viewport,
      },
    ],
    activeSheetId: '',
  };
}

export function saveProject(
  doc: RecipeDoc,
  viewport: Viewport,
  sidebarOpen: boolean,
  sheets: Sheet[] = [],
  activeSheetId = '',
): void {
  const payload = {
    app: 'recipe-loom',
    version: 1,
    savedAt: Date.now(),
    name: doc.name,
    recipes: doc.recipes,
    edges: doc.edges,
    items: doc.items,
    buildings: doc.buildings,
    groups: doc.groups ?? [],
    viewport,
    sidebarOpen,
    sheets,
    activeSheetId,
  };
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
}

export function clearStoredProject(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 存储不可用时忽略即可。
  }
}
