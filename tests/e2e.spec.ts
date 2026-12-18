import { expect, test } from './fixtures';
import type { Page } from '@playwright/test';
import { CARD_W, ITEM_CARD_W, LANE_GAP } from '../src/lib/model';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function openFresh(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);
  await expect(page.locator('.edge-handle')).toHaveCount(38);
  await expect(page.locator('.recipe-sidebar')).toBeVisible();
  await expect(page.locator('.sidebar-item')).toHaveCount(9);
}

async function counts(page: Page): Promise<{ recipes: number; items: number; edges: number }> {
  return {
    recipes: await page.locator('.recipe-node').count(),
    items: await page.locator('.item-node').count(),
    edges: await page.locator('.edge-group').count(),
  };
}

async function storedDoc(page: Page) {
  await page.waitForTimeout(430);
  return page.evaluate(() => JSON.parse(localStorage.getItem('recipe-loom:project:v1') ?? 'null'));
}

function sidebarItem(page: Page, id: string) {
  return page.locator(`.sidebar-item[data-sidebar-recipe-id="${id}"]`);
}

function recipeNode(page: Page, id: string) {
  return page.locator(`.recipe-node[data-node-id="${id}"]`);
}

async function accentOf(page: Page, id: string): Promise<string> {
  return recipeNode(page, id).evaluate((el) => (el as HTMLElement).style.getPropertyValue('--accent').trim().toLowerCase());
}

async function dragBetween(page: Page, fromX: number, fromY: number, toX: number, toY: number, steps = 12): Promise<void> {
  await page.mouse.move(fromX, fromY);
  await page.mouse.down();
  await page.mouse.move(toX, toY, { steps });
  await page.mouse.up();
}

async function boxCenter(locator: ReturnType<Page['locator']>): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('找不到目标元素');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test('首次打开：配方卡片 + 物品卡片 + 自动连线、同建筑同色、字体清晰度', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await openFresh(page);

  // 建筑卡片只保留必要信息，不再重复列出原料与产物
  const moduleCard = recipeNode(page, 'r_module');
  await expect(moduleCard).toContainText('装配中心');
  await expect(moduleCard).toContainText('机械组件装配');
  await expect(moduleCard).toContainText('每批 8 秒');
  await expect(moduleCard).toContainText('7.5 批/分');
  const moduleText = await moduleCard.innerText();
  expect(moduleText).not.toContain('钢锭');
  expect(moduleText).not.toContain('齿轮');
  expect(moduleText).not.toContain('电路板');
  expect(moduleText).not.toContain('原料');
  expect(moduleText).not.toContain('产物');
  await expect(page.locator('.node-row')).toHaveCount(0);
  await expect(page.locator('.port')).toHaveCount(0);

  // 每个物品都有独立卡片
  for (const name of ['铁矿石', '铜矿石', '煤炭', '铁板', '铜线', '钢锭', '齿轮', '电路板', '机械组件']) {
    await expect(page.locator(`.item-node[data-item-key="${name}"]`)).toBeVisible();
  }
  await expect(page.locator('.item-node[data-item-key="铁矿石"]')).toContainText('铁矿石');

  // 同建筑同配色
  const ironOre = await accentOf(page, 'r_iron_ore');
  expect(await accentOf(page, 'r_copper_ore')).toBe(ironOre);
  expect(await accentOf(page, 'r_coal')).toBe(ironOre);
  const plate = await accentOf(page, 'r_iron_plate');
  const steel = await accentOf(page, 'r_steel');
  const gear = await accentOf(page, 'r_gear');
  expect(new Set([ironOre, plate, steel, gear]).size).toBe(4);
  // 蚀刻机与组装机是不同建筑，不再共用紫色
  expect(await accentOf(page, 'r_circuit')).not.toBe(gear);
  const sidebarAccent = await sidebarItem(page, 'r_coal').evaluate((el) => (el as HTMLElement).style.getPropertyValue('--accent').trim().toLowerCase());
  expect(sidebarAccent).toBe(ironOre);

  // 可见节点互不重叠，也不被侧栏/工具条/小地图遮挡
  const layoutReport = await page.evaluate(() => {
    const rect = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    const overlaps = (a: ReturnType<typeof rect>, b: ReturnType<typeof rect>) =>
      a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
    const cards = Array.from(document.querySelectorAll<HTMLElement>('.recipe-node, .item-node')).map(rect);
    const chrome = ['.recipe-sidebar', '.canvas-tools', '.minimap', '.bottom-dock']
      .map((sel) => document.querySelector(sel))
      .filter((el): el is Element => el !== null)
      .map(rect);
    let cardPairs = 0;
    let chromePairs = 0;
    for (let i = 0; i < cards.length; i += 1) {
      for (let j = i + 1; j < cards.length; j += 1) if (overlaps(cards[i], cards[j])) cardPairs += 1;
      for (const c of chrome) if (overlaps(cards[i], c)) chromePairs += 1;
    }
    return { cardPairs, chromePairs };
  });
  expect(layoutReport.cardPairs).toBe(0);
  expect(layoutReport.chromePairs).toBe(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // 不再强制 GPU 合成缩放文字：不会出现 3D 变换 / will-change 导致的整层模糊
  const crisp = await page.evaluate(() => ({
    worldWillChange: getComputedStyle(document.querySelector('.world')!).willChange,
    nodeWillChange: getComputedStyle(document.querySelector('.recipe-node')!).willChange,
    nodeTransform: getComputedStyle(document.querySelector('.recipe-node')!).transform,
    itemTransform: getComputedStyle(document.querySelector('.item-node')!).transform,
  }));
  expect(crisp.worldWillChange).toBe('auto');
  expect(crisp.nodeWillChange).toBe('auto');
  expect(crisp.nodeTransform.startsWith('matrix(')).toBe(true);
  expect(crisp.itemTransform.startsWith('matrix(')).toBe(true);
  const zoom = parseInt((await page.locator('.zoom-readout').innerText()).replace('%', ''), 10);
  // 间距放大后自适应缩放会变小，这里只要求仍在清晰可读的范围内。
  expect(zoom).toBeGreaterThanOrEqual(65);

  await expect(page.locator('.project-name-input')).toHaveValue('精密装配 · 示例');
  await expect(page.locator('.save-state')).toContainText('已保存');
  expect(pageErrors).toEqual([]);
});

test('底栏与顶栏布局：侧栏开关在居中底栏里，画布上重复的添加按钮已移除', async ({ page }) => {
  await openFresh(page);
  // 顶栏不再有侧栏开关
  await expect(page.locator('.topbar .sidebar-toggle')).toHaveCount(0);
  await expect(page.locator('.bottom-bar-sidebar')).toHaveCount(1);
  await expect(page.locator('.bottom-bar-sidebar')).toContainText('配方');
  await expect(page.locator('.bottom-bar-count')).toHaveText('9');
  await expect(page.locator('.add-recipe-btn')).toHaveCount(0);
  await expect(page.locator('.canvas-tools .btn-primary')).toHaveCount(0);
  await expect(page.locator('.canvas-tools .tool-group')).toBeVisible();
  await expect(page.locator('.canvas-tools .tool-btn')).toHaveCount(3);
  await expect(page.getByRole('button', { name: '自动连接同名物料' })).toHaveCount(0);
  await expect(page.locator('.sidebar-add')).toBeVisible();

  // 底栏水平居中，且是透明容器（由内部胶囊承担外观）
  const layout = await page.evaluate(() => {
    const bar = document.querySelector('.bottom-bar')!.getBoundingClientRect();
    return {
      center: bar.left + bar.width / 2,
      width: window.innerWidth,
      flex: getComputedStyle(document.querySelector('.bottom-bar')!).display,
      background: getComputedStyle(document.querySelector('.bottom-bar')!).backgroundColor,
      capsules: document.querySelectorAll('.bottom-bar-sidebar, .bottom-bar .tool-group, .bottom-bar .bottom-dock').length,
    };
  });
  expect(Math.abs(layout.center - layout.width / 2)).toBeLessThan(2);
  expect(layout.background).toBe('rgba(0, 0, 0, 0)');
  expect(layout.capsules).toBe(3);

  await page.locator('.bottom-bar-sidebar').click();
  await expect(page.locator('.recipe-sidebar')).toHaveCount(0);
  await expect(page.locator('.bottom-bar-sidebar')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('.bottom-bar-sidebar').click();
  await expect(page.locator('.recipe-sidebar')).toBeVisible();
});

test('浅色主题：可切换、可持久化，检查器与 PNG 导出正常', async ({ page }) => {
  await openFresh(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const toggle = page.locator('.theme-toggle');
  await expect(toggle).toHaveAttribute('aria-label', '切换到浅色主题');
  await toggle.click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(toggle).toHaveAttribute('aria-label', '切换到深色主题');
  await expect.poll(async () => page.evaluate(() => localStorage.getItem('recipe-loom:theme'))).toBe('light');

  const colors = await page.evaluate(() => ({
    canvas: getComputedStyle(document.querySelector('.canvas-root')!).backgroundColor,
    title: getComputedStyle(document.querySelector('.node-title')!).color,
    sidebar: getComputedStyle(document.querySelector('.recipe-sidebar')!).backgroundImage,
  }));
  expect(colors.canvas).toBe('rgb(244, 242, 237)');
  expect(colors.title).toBe('rgb(24, 34, 49)');
  expect(colors.sidebar).toContain('linear-gradient');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('.theme-toggle')).toHaveAttribute('aria-label', '切换到深色主题');
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);

  await sidebarItem(page, 'r_gear').locator('.sidebar-item-main').click();
  const titleInput = page.locator('.inspector-panel input.input-name');
  await expect(titleInput).toBeVisible();
  expect(await titleInput.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(27, 38, 52)');
  expect(await titleInput.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(255, 255, 255, 0.72)');
  await page.locator('.panel-close').click();

  await page.getByRole('button', { name: '导出' }).click();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /PNG 高清图/ }).click();
  const download = await downloadPromise;
  const filePath = await download.path();
  const buffer = fs.readFileSync(filePath);
  expect(buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(buffer.length).toBeGreaterThan(50_000);
  await expect(page.locator('.toast-message')).toContainText('PNG 高清图已导出');

  await page.locator('.theme-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('.theme-toggle')).toHaveAttribute('aria-label', '切换到浅色主题');
  await expect.poll(async () => page.evaluate(() => localStorage.getItem('recipe-loom:theme'))).toBe('dark');
});

test('没有保存过偏好时，浅色主题跟随系统设置', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('.theme-toggle')).toHaveAttribute('aria-label', '切换到深色主题');
  expect(await page.evaluate(() => localStorage.getItem('recipe-loom:theme'))).toBe('light');
});

test('左侧配方栏：搜索、隐藏/显示、物品卡片联动与持久化', async ({ page }) => {
  await openFresh(page);
  const search = page.locator('.sidebar-search input');
  await search.fill('齿轮');
  await expect(page.locator('.sidebar-item')).toHaveCount(2);
  await expect(page.locator('.sidebar-list-count')).toContainText('2 / 9');
  await search.fill('齿轮加工');
  await expect(page.locator('.sidebar-item')).toHaveCount(1);
  await search.fill('完全不存在的配方');
  await expect(page.locator('.sidebar-empty')).toContainText('没有找到匹配的配方');
  await page.locator('.sidebar-search').getByRole('button', { name: '清空搜索' }).click();
  await expect(page.locator('.sidebar-item')).toHaveCount(9);

  const iron = sidebarItem(page, 'r_iron_ore');
  await iron.getByRole('button', { name: '隐藏配方「铁矿开采」' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(8);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(18);
  await expect(recipeNode(page, 'r_iron_ore')).toHaveCount(0);
  await expect(iron).toHaveClass(/is-hidden/);
  await expect(iron).toContainText('已隐藏');
  await expect(iron.getByRole('button', { name: '显示配方「铁矿开采」' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.sidebar-list-count')).toContainText('8 个显示中');
  await expect(page.locator('.sidebar-list-count')).toContainText('1 个已隐藏');
  await expect(page.locator('.toast-message')).toContainText('已隐藏「铁矿开采」');

  const storedHidden = await storedDoc(page);
  expect(storedHidden.recipes).toHaveLength(9);
  expect(storedHidden.items).toHaveLength(9);
  expect(storedHidden.recipes.find((r: { id: string }) => r.id === 'r_iron_ore').hidden).toBe(true);
  expect(storedHidden.sidebarOpen).toBe(true);

  await page.reload();
  await expect(page.locator('.recipe-node')).toHaveCount(8);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(18);
  await expect(page.locator('.recipe-sidebar')).toBeVisible();
  await expect(sidebarItem(page, 'r_iron_ore')).toContainText('已隐藏');

  await sidebarItem(page, 'r_iron_ore').locator('.sidebar-item-main').click();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);
  await expect(sidebarItem(page, 'r_iron_ore')).not.toHaveClass(/is-hidden/);
  await expect(page.locator('.inspector-panel input.input-name')).toHaveValue('铁矿开采');
  await expect(recipeNode(page, 'r_iron_ore')).toHaveClass(/is-selected/);

  // 隐藏终端配方：只被它使用的「机械组件」物品卡片也会一起隐藏
  await sidebarItem(page, 'r_module').getByRole('button', { name: '隐藏配方「机械组件装配」' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(8);
  await expect(page.locator('.item-node')).toHaveCount(8);
  await expect(page.locator('.edge-group')).toHaveCount(15);
  await expect(page.locator('.item-node[data-item-key="机械组件"]')).toHaveCount(0);
  await expect(page.locator('.inspector-panel input.input-name')).toHaveValue('铁矿开采');
  await sidebarItem(page, 'r_module').getByRole('button', { name: '显示配方「机械组件装配」' }).click();
  await expect(page.locator('.item-node[data-item-key="机械组件"]')).toBeVisible();
  await expect(page.locator('.edge-group')).toHaveCount(19);

  // 收起 / 展开
  await page.locator('.sidebar-collapse').click();
  await expect(page.locator('.recipe-sidebar')).toHaveCount(0);
  await expect(page.locator('.bottom-bar-sidebar')).toHaveAttribute('aria-pressed', 'false');
  await page.locator('.bottom-bar-sidebar').click();
  await expect(page.locator('.recipe-sidebar')).toBeVisible();
  await expect(page.locator('.sidebar-item')).toHaveCount(9);
  // 左侧栏浮在画布上：工具条让到浮层右侧，但画布内容本身不动（见新用例）。
});

test('全部隐藏：空状态提示与「显示全部配方」', async ({ page }) => {
  await openFresh(page);
  const ids = ['r_iron_ore', 'r_copper_ore', 'r_coal', 'r_iron_plate', 'r_copper_wire', 'r_steel', 'r_gear', 'r_circuit', 'r_module'];
  for (const id of ids) {
    await sidebarItem(page, id).locator('.sidebar-action').first().click();
  }
  await expect(page.locator('.recipe-node')).toHaveCount(0);
  await expect(page.locator('.item-node')).toHaveCount(0);
  await expect(page.locator('.edge-group')).toHaveCount(0);
  await expect(page.locator('.edge-handle')).toHaveCount(0);
  await expect(page.locator('.sidebar-item')).toHaveCount(9);
  await expect(page.locator('.sidebar-list-count')).toContainText('0 个显示中');
  await expect(page.locator('.sidebar-list-count')).toContainText('9 个已隐藏');
  const empty = page.locator('.empty-state');
  await expect(empty).toBeVisible();
  await expect(empty).toContainText('画布上的配方都已隐藏');
  await expect(page.locator('.minimap')).toHaveCount(0);
  await empty.getByRole('button', { name: '显示全部配方' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);
  await expect(page.locator('.empty-state')).toHaveCount(0);
  await expect(page.locator('.toast-message')).toContainText('已显示全部 9 个配方');
});

test('从左侧栏添加配方：自动生成物品卡片与连线，编辑/重命名/删除物料同步更新', async ({ page }) => {
  await openFresh(page);
  await page.locator('.sidebar-add').click();
  const dialog = page.locator('.add-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('input.input-name')).toBeFocused();
  await expect(dialog.locator('.swatches')).toHaveCount(0);
  await expect(dialog.locator('input[type="checkbox"]')).toHaveCount(0);
  await expect(dialog.locator('.auto-graph-note')).toContainText('保存后自动生成物品卡片并连线');
  await expect(dialog.locator('.palette-note')).toContainText('同建筑共用配色');

  await dialog.locator('input.input-name').fill('合金锻造');
  await dialog.getByPlaceholder('例如：熔炼炉').fill('锻造台');
  await dialog.getByLabel('每批耗时，单位秒').fill('2');
  await dialog.getByLabel('原料 1 名称').fill('钢锭');
  await dialog.getByLabel('原料 1 每批数量').fill('2');
  await dialog.getByLabel('产物 1 名称').fill('合金锭');
  await dialog.getByLabel('产物 1 每批数量').fill('1');
  await dialog.getByRole('button', { name: '添加到画布' }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.recipe-node')).toHaveCount(10);
  await expect(page.locator('.item-node')).toHaveCount(10);
  await expect(page.locator('.edge-group')).toHaveCount(21);
  const node = page.locator('.recipe-node', { hasText: '合金锻造' });
  await expect(node).toHaveClass(/is-selected/);
  await expect(node).toContainText('锻造台');
  await expect(node).toContainText('每批 2 秒');
  await expect(node).toContainText('30 批/分');
  expect(await node.innerText()).not.toContain('钢锭');
  await expect(page.locator('.item-node[data-item-key="合金锭"]')).toBeVisible();
  await expect(page.locator('.item-node[data-item-key="钢锭"]')).toBeVisible();
  await expect(page.locator('.inspector-panel')).toBeVisible();
  await expect(page.locator('.toast-message')).toContainText('已添加「合金锻造」');
  await expect(page.locator('.toast-message')).toContainText('已生成物品卡片并自动连线');
  await expect(page.locator('.sidebar-item').last()).toContainText('合金锻造');

  await page.locator('.inspector-panel input.input-name').fill('合金精炼');
  await expect(page.locator('.recipe-node', { hasText: '合金精炼' })).toBeVisible();
  await expect(page.locator('.sidebar-item').last()).toContainText('合金精炼');
  await page.locator('.inspector-panel').getByLabel('每批耗时，单位秒').fill('5');
  await expect(page.locator('.recipe-node', { hasText: '合金精炼' })).toContainText('每批 5 秒');
  await expect(page.locator('.recipe-node', { hasText: '合金精炼' })).toContainText('12 批/分');

  // 新增原料行并输入新物品：自动生成新的物品卡片与消耗连线
  const inputSection = page.locator('.inspector-panel .stack-section[data-kind="input"]');
  const outputSection = page.locator('.inspector-panel .stack-section[data-kind="output"]');
  await inputSection.getByRole('button', { name: '添加原料' }).click();
  await expect(inputSection.locator('.stack-edit-row')).toHaveCount(2);
  const newInput = inputSection.locator('.stack-edit-row').last().locator('.stack-item-input');
  await expect(newInput).toBeFocused();
  await newInput.fill('煤炭');
  await expect(page.locator('.edge-group')).toHaveCount(22);
  await expect(page.locator('.item-node')).toHaveCount(10);
  // 改名成一个不存在的物品：旧卡片保留给其它配方，新建对应卡片
  await newInput.fill('木炭');
  await expect(page.locator('.item-node[data-item-key="木炭"]')).toBeVisible();
  await expect(page.locator('.edge-group')).toHaveCount(22);
  await expect(page.locator('.item-node')).toHaveCount(11);
  // 删除这一行：新的物品卡片和连线一起消失
  await inputSection.locator('.stack-edit-row').last().getByRole('button').click();
  await expect(inputSection.locator('.stack-edit-row')).toHaveCount(1);
  await expect(page.locator('.edge-group')).toHaveCount(21);
  await expect(page.locator('.item-node[data-item-key="木炭"]')).toHaveCount(0);
  await expect(page.locator('.item-node')).toHaveCount(10);

  // 修改产物名称同样会同步物品卡片
  const outputInput = outputSection.locator('.stack-edit-row').first().locator('.stack-item-input');
  await outputInput.fill('合金块');
  await expect(page.locator('.item-node[data-item-key="合金块"]')).toBeVisible();
  await expect(page.locator('.item-node[data-item-key="合金锭"]')).toHaveCount(0);
  await expect(page.locator('.item-node')).toHaveCount(10);
  await expect(page.locator('.edge-group')).toHaveCount(21);

  const stored = await storedDoc(page);
  expect(stored.recipes).toHaveLength(10);
  expect(stored.items).toHaveLength(10);
  expect(stored.edges).toHaveLength(21);
  const savedRecipe = stored.recipes.find((r: { title: string }) => r.title === '合金精炼');
  expect(savedRecipe).toBeTruthy();
  expect(savedRecipe.duration).toBe(5);
  expect(savedRecipe.inputs).toHaveLength(1);
  expect(savedRecipe.color).toBeUndefined();
  expect(stored.edges.some((e: { sourceNodeId: string }) => e.sourceNodeId.startsWith('item:'))).toBe(true);

  await page.reload();
  await expect(page.locator('.recipe-node')).toHaveCount(10);
  await expect(page.locator('.item-node')).toHaveCount(10);
  await expect(page.locator('.edge-group')).toHaveCount(21);
  await expect(page.locator('.recipe-node', { hasText: '合金精炼' })).toContainText('每批 5 秒');
  await expect(page.locator('.item-node[data-item-key="合金块"]')).toBeVisible();
  await expect(page.locator('.sidebar-item')).toHaveCount(10);
});

test('添加配方弹窗：校验与取消', async ({ page }) => {
  await openFresh(page);
  await page.locator('.sidebar-add').click();
  const dialog = page.locator('.add-dialog');
  await dialog.getByRole('button', { name: '添加到画布' }).click();
  await expect(dialog.locator('.field-error').first()).toContainText('给配方起个名字');
  await expect(dialog.locator('.field-error').last()).toContainText('至少填写一个产物名称');
  await dialog.locator('input.input-name').fill('只有标题');
  await dialog.getByRole('button', { name: '添加到画布' }).click();
  await expect(dialog.locator('.field-error').last()).toContainText('至少填写一个产物名称');
  await dialog.getByLabel('产物 1 名称').fill('测试产物');
  await dialog.getByLabel('产物 1 每批数量').fill('0');
  await dialog.getByRole('button', { name: '添加到画布' }).click();
  await expect(dialog.locator('.field-error').last()).toContainText('需要大于 0');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await counts(page)).toEqual({ recipes: 9, items: 9, edges: 19 });
});

test('同建筑共用配色：检查器随建筑换色，不能单独给某张卡片改色', async ({ page }) => {
  await openFresh(page);
  const coal = sidebarItem(page, 'r_coal');
  await coal.locator('.sidebar-item-main').click();
  const inspector = page.locator('.inspector-panel');
  await expect(inspector).toBeVisible();
  await expect(inspector.locator('.swatches')).toHaveCount(0);
  await expect(inspector.locator('.palette-note')).toContainText('同建筑共用配色');
  await expect(inspector.locator('.palette-note')).toContainText('采矿机 · 3 个配方使用这一配色');
  const miningColor = await accentOf(page, 'r_coal');
  expect(await accentOf(page, 'r_iron_ore')).toBe(miningColor);
  const steelColor = await accentOf(page, 'r_steel');

  await inspector.locator('.field-grow input').fill('高炉');
  await expect.poll(async () => accentOf(page, 'r_coal')).toBe(steelColor);
  await expect(inspector.locator('.palette-note')).toContainText('高炉 · 2 个配方使用这一配色');
  await expect.poll(async () =>
    sidebarItem(page, 'r_coal').evaluate((el) => (el as HTMLElement).style.getPropertyValue('--accent').trim().toLowerCase()),
  ).toBe(steelColor);

  // 撤销改回采矿机后，采矿机三张卡片恢复同色
  await page.locator('.canvas-tools .tool-btn[aria-label="撤销"]').click();
  await expect.poll(async () => accentOf(page, 'r_coal')).toBe(miningColor);
  await expect.poll(async () => accentOf(page, 'r_iron_ore')).toBe(miningColor);
  await expect.poll(async () => accentOf(page, 'r_iron_plate')).not.toBe(miningColor);
});

test('自由出入点：拖动连线端点到卡片任意一边，撤销与刷新后保持', async ({ page }) => {
  await openFresh(page);
  await storedDoc(page);
  const edgeId = 'pe:r_coal:o_coal';
  const handleSel = `.edge-handle-source[data-edge-id="${edgeId}"]`;
  const handle = page.locator(handleSel);
  const pathSel = `[id="loom-edge-path-${edgeId}"]`;
  const card = recipeNode(page, 'r_coal');
  const beforeCenter = await boxCenter(handle);
  const beforePath = await page.locator(pathSel).getAttribute('d');
  const cardBox = await card.boundingBox();
  if (!cardBox) throw new Error('找不到卡片');
  expect(Math.abs(beforeCenter.x - (cardBox.x + cardBox.width))).toBeLessThan(3);

  // 把连线的起点从卡片右边缘拖到上边缘
  await dragBetween(page, beforeCenter.x, beforeCenter.y, cardBox.x + cardBox.width / 2, cardBox.y + 1, 14);
  await expect.poll(async () => Math.abs((await boxCenter(handle)).y - cardBox.y)).toBeLessThan(4);
  const afterCenter = await boxCenter(handle);
  expect(Math.abs(afterCenter.x - (cardBox.x + cardBox.width))).toBeGreaterThan(20);
  expect(await page.locator(pathSel).getAttribute('d')).not.toBe(beforePath);
  const savedTop = await storedDoc(page);
  const savedEdge = savedTop.edges.find((e: { id: string }) => e.id === edgeId);
  expect(savedEdge.sourceAnchor.side).toBe('top');
  expect(savedEdge.sourceAnchor.y).toBe(0);

  // 撤销：连线和出入点回到右侧
  await page.keyboard.press('Control+z');
  await expect.poll(async () => Math.round((await boxCenter(handle)).x)).toBe(Math.round(beforeCenter.x));
  await storedDoc(page);
  const savedUndone = await page.evaluate(() => JSON.parse(localStorage.getItem('recipe-loom:project:v1') ?? 'null'));
  const undoneEdge = savedUndone.edges.find((e: { id: string }) => e.id === edgeId);
  expect(undoneEdge.sourceAnchor).toBeUndefined();

  // 再拖一次并刷新，验证保存 / 导入时自由出入点不会丢失
  await dragBetween(page, beforeCenter.x, beforeCenter.y, cardBox.x + 24, cardBox.y + 2, 14);
  await expect.poll(async () => Math.abs((await boxCenter(handle)).y - cardBox.y)).toBeLessThan(4);
  await storedDoc(page);
  await page.reload();
  await expect(recipeNode(page, 'r_coal')).toBeVisible();
  await expect.poll(async () => Math.abs((await boxCenter(page.locator(handleSel))).y - (await card.boundingBox())!.y)).toBeLessThan(4);
  const savedAfterReload = await page.evaluate(() => JSON.parse(localStorage.getItem('recipe-loom:project:v1') ?? 'null'));
  const reloadedEdge = savedAfterReload.edges.find((e: { id: string }) => e.id === edgeId);
  expect(reloadedEdge.sourceAnchor.side).toBe('top');
  expect(savedAfterReload.items).toHaveLength(9);
});

test('物品卡片可拖动并打开物品详情，拖动不改变连线数量', async ({ page }) => {
  await openFresh(page);
  const item = page.locator('.item-node[data-item-key="铁矿石"]');
  const beforeTransform = await item.evaluate((el) => (el as HTMLElement).style.transform);
  const beforeBox = await item.boundingBox();
  if (!beforeBox) throw new Error('找不到物品卡片');
  await dragBetween(page, beforeBox.x + beforeBox.width / 2, beforeBox.y + beforeBox.height / 2, beforeBox.x + beforeBox.width / 2 + 44, beforeBox.y + beforeBox.height / 2 + 30, 8);
  const afterTransform = await item.evaluate((el) => (el as HTMLElement).style.transform);
  expect(afterTransform).not.toBe(beforeTransform);
  expect(await counts(page)).toEqual({ recipes: 9, items: 9, edges: 19 });
  await expect(page.locator('.item-panel')).toBeVisible();
  await expect(page.locator('.item-panel')).toContainText('物品卡片');
  await expect(page.locator('.item-panel')).toContainText('铁矿石');
  const stored = await storedDoc(page);
  const moved = stored.items.find((it: { key: string }) => it.key === '铁矿石');
  expect(moved.x).not.toBe(0);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => item.evaluate((el) => (el as HTMLElement).style.transform)).toBe(beforeTransform);
});

test('点击连线查看详情；短连线标签只在选中时出现，Esc 关闭', async ({ page }) => {
  await openFresh(page);
  const edgeId = 'pe:r_iron_ore:o_iron_ore';
  const labelSel = `.edge-label[data-edge-id="${edgeId}"]`;
  await expect(page.locator(labelSel)).toHaveCount(0);
  await page.locator(`.edge-hit[data-edge-id="${edgeId}"]`).dispatchEvent('pointerdown', { button: 0 });
  await expect(page.locator('.edge-panel')).toBeVisible();
  await expect(page.locator('.edge-panel')).toContainText('连线详情');
  await expect(page.locator('.edge-panel .material-hero')).toContainText('铁矿石');
  await expect(page.locator('.edge-panel')).toContainText('产出连线');
  await expect(page.locator('.edge-panel')).toContainText('铁矿开采');
  await expect(page.locator(labelSel)).toBeVisible();
  await expect(page.locator(labelSel)).toContainText('30/分');
  // 连线随配方自动生成，不应被单独删除
  await page.keyboard.press('Delete');
  await expect(page.locator('.edge-group')).toHaveCount(19);
  await page.keyboard.press('Escape');
  await expect(page.locator('.edge-panel')).toHaveCount(0);
  await expect(page.locator(labelSel)).toHaveCount(0);
});

test('点击配方的检查器：仍可编辑原料 / 产物，检查器内没有手动配色', async ({ page }) => {
  await openFresh(page);
  await sidebarItem(page, 'r_gear').locator('.sidebar-item-main').click();
  const inspector = page.locator('.inspector-panel');
  await expect(inspector.locator('input.input-name')).toHaveValue('齿轮加工');
  await expect(inspector.locator('.field-grow input')).toHaveValue('组装机');
  await expect(inspector.locator('.swatches')).toHaveCount(0);
  await expect(inspector.locator('.stack-section[data-kind="input"] .stack-edit-row')).toHaveCount(1);
  await expect(inspector.locator('.stack-section[data-kind="output"] .stack-edit-row')).toHaveCount(1);
  await expect(inspector).toContainText('已接入 2 条物料线');
  await page.locator('.panel-close').click();
  await expect(page.locator('.inspector-panel')).toHaveCount(0);
});

test('拖动节点、撤销重做与自动布局（配方排成列，物品卡片放在缝隙里）', async ({ page }) => {
  await openFresh(page);
  const node = recipeNode(page, 'r_coal');
  const before = await node.evaluate((el) => (el as HTMLElement).style.transform);
  const box = await node.boundingBox();
  if (!box) throw new Error('找不到节点');
  const startX = box.x + box.width / 2;
  const startY = box.y + 30;
  await dragBetween(page, startX, startY, startX + 70, startY + 40, 10);
  await expect(node).toHaveClass(/is-selected/);
  await expect(page.locator('.inspector-panel')).toBeVisible();
  const after = await node.evaluate((el) => (el as HTMLElement).style.transform);
  expect(after).not.toBe(before);
  expect(await counts(page)).toEqual({ recipes: 9, items: 9, edges: 19 });
  await page.waitForTimeout(380);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => node.evaluate((el) => (el as HTMLElement).style.transform)).toBe(before);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(async () => node.evaluate((el) => (el as HTMLElement).style.transform)).toBe(after);

  await page.getByRole('button', { name: '整理为自动布局' }).click();
  await expect(page.locator('.toast-message')).toContainText('已整理为 4 列');
  await page.waitForTimeout(900);
  await expect(page.locator('.inspector-panel')).toHaveCount(0);
  const layout = await page.evaluate(() => {
    const x = (el: HTMLElement) => {
      const match = /translate\(([-\d.]+)px/.exec(el.style.transform);
      return match ? Math.round(Number(match[1])) : NaN;
    };
    return {
      recipes: Array.from(new Set(Array.from(document.querySelectorAll<HTMLElement>('.recipe-node')).map(x))).sort((a, b) => a - b),
      items: Array.from(new Set(Array.from(document.querySelectorAll<HTMLElement>('.item-node')).map(x))).sort((a, b) => a - b),
    };
  });
  expect(layout.recipes).toHaveLength(4);
  const columnStride = CARD_W + LANE_GAP + ITEM_CARD_W + LANE_GAP;
  expect(layout.recipes[3] - layout.recipes[0]).toBe(3 * columnStride);
  expect(layout.items).toHaveLength(4);
  expect(layout.items[1] - layout.items[0]).toBe(columnStride);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);
});

test('平移、滚轮缩放、适应视图与键盘 N / F / Esc', async ({ page }) => {
  await openFresh(page);
  const initialZoom = await page.locator('.zoom-readout').innerText();
  const world = page.locator('.world');
  const transformBefore = await world.evaluate((el) => getComputedStyle(el).transform);
  // 从画布空白处拖拽平移（避开居中的底栏与卡片区）
  await dragBetween(page, 1200, 300, 1270, 270, 8);
  await expect.poll(async () => world.evaluate((el) => getComputedStyle(el).transform)).not.toBe(transformBefore);
  await expect(page.locator('.inspector-panel')).toHaveCount(0);
  await expect(page.locator('.recipe-sidebar')).toBeVisible();

  await page.mouse.move(1000, 220);
  await page.mouse.wheel(0, -420);
  await expect.poll(async () => page.locator('.zoom-readout').innerText()).not.toBe(initialZoom);
  const zoomAfter = parseInt((await page.locator('.zoom-readout').innerText()).replace('%', ''), 10);
  expect(zoomAfter).toBeGreaterThan(parseInt(initialZoom, 10));
  await page.keyboard.press('f');
  await expect(page.locator('.zoom-readout')).toHaveText(initialZoom);

  await page.keyboard.press('n');
  await expect(page.locator('.add-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.add-dialog')).toHaveCount(0);
  // 双击画布空白处（避开居中的底栏）也能添加配方
  await page.mouse.dblclick(1180, 300);
  await expect(page.locator('.add-dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.add-dialog')).toHaveCount(0);
});

test('从左侧栏删除配方会同步删除物品卡片与连线，并可撤销', async ({ page }) => {
  await openFresh(page);
  const gear = sidebarItem(page, 'r_gear');
  await gear.getByRole('button', { name: '删除配方「齿轮加工」' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(8);
  await expect(page.locator('.sidebar-item')).toHaveCount(8);
  await expect(page.locator('.item-node')).toHaveCount(9); // 齿轮物品仍被装配配方使用
  await expect(page.locator('.edge-group')).toHaveCount(17);
  await expect(sidebarItem(page, 'r_gear')).toHaveCount(0);
  await expect(page.locator('.toast-message')).toContainText('已删除配方「齿轮加工」');
  await page.locator('.toast-action').click();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.sidebar-item')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);
  await expect(sidebarItem(page, 'r_gear')).toBeVisible();
});

test('复制配方、检查器删除与撤销', async ({ page }) => {
  await openFresh(page);
  await sidebarItem(page, 'r_gear').locator('.sidebar-item-main').click();
  await expect(page.locator('.inspector-panel')).toBeVisible();
  await expect(page.locator('.inspector-panel input.input-name')).toHaveValue('齿轮加工');
  await page.keyboard.press('Control+d');
  await expect(page.locator('.recipe-node')).toHaveCount(10);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(21);
  await expect(page.locator('.sidebar-item')).toHaveCount(10);
  await expect(page.locator('.recipe-node', { hasText: '齿轮加工 副本' })).toBeVisible();
  await expect(page.locator('.toast-message')).toContainText('已复制为');
  await page.locator('.inspector-panel input.input-name').fill('备用齿轮');
  await expect(page.locator('.sidebar-item').last()).toContainText('备用齿轮');
  await page.locator('.inspector-panel').getByRole('button', { name: '删除配方' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);
  await expect(page.locator('.side-panel')).toHaveCount(0);
  await expect(page.locator('.toast-message')).toContainText('已删除配方「备用齿轮」');
  await page.locator('.toast-action').click();
  await expect(page.locator('.recipe-node')).toHaveCount(10);
  await expect(page.locator('.edge-group')).toHaveCount(21);
});

test('导出 JSON 与 PNG，再导入备份（物品卡片和隐藏标记）', async ({ page }) => {
  await openFresh(page);
  await page.getByRole('button', { name: '导出' }).click();
  const jsonDownloadPromise = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /JSON 备份/ }).click();
  const jsonDownload = await jsonDownloadPromise;
  const jsonPath = await jsonDownload.path();
  expect(jsonDownload.suggestedFilename()).toContain('.recipe-loom.json');
  const exported = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  expect(exported.version).toBe(1);
  expect(exported.recipes).toHaveLength(9);
  expect(exported.items).toHaveLength(9);
  expect(exported.buildings).toHaveLength(7);
  expect(exported.buildings.find((b: { name: string }) => b.name === '高炉')).toMatchObject({ manual: false });
  expect(exported.edges).toHaveLength(19);
  expect(exported.recipes.every((r: { color?: string }) => r.color === undefined)).toBe(true);
  expect(exported.viewport.zoom).toBeGreaterThan(0.5);
  expect(exported.sidebarOpen).toBe(true);
  await expect(page.locator('.toast-message')).toContainText('JSON 备份已导出');

  await page.getByRole('button', { name: '导出' }).click();
  const pngDownloadPromise = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /PNG 高清图/ }).click();
  const pngDownload = await pngDownloadPromise;
  const pngPath = await pngDownload.path();
  const pngBuffer = fs.readFileSync(pngPath);
  expect(pngBuffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  expect(pngBuffer.length).toBeGreaterThan(50_000);
  const targetDir = path.resolve('docs/screenshots');
  fs.mkdirSync(targetDir, { recursive: true });
  fs.copyFileSync(pngPath, path.join(targetDir, '02-exported.png'));
  await expect(page.locator('.toast-message')).toContainText('PNG 高清图已导出');

  const imported = {
    ...exported,
    name: '导入测试画布',
    recipes: exported.recipes.map((r: { title: string }) =>
      r.title === '机械组件装配' ? { ...r, hidden: true } : r,
    ),
  };
  const tempFile = path.join(os.tmpdir(), `recipe-loom-import-${Date.now()}.json`);
  fs.writeFileSync(tempFile, JSON.stringify(imported), 'utf8');
  await page.locator('input[type="file"]').setInputFiles(tempFile);
  await expect(page.locator('.project-name-input')).toHaveValue('导入测试画布');
  await expect(page.locator('.toast-message')).toContainText('已导入「导入测试画布」');
  await expect(page.locator('.recipe-node')).toHaveCount(8);
  await expect(page.locator('.item-node')).toHaveCount(8);
  await expect(page.locator('.edge-group')).toHaveCount(15);
  await expect(page.locator('.sidebar-item')).toHaveCount(9);
  await expect(page.locator('.sidebar-item.is-hidden')).toHaveCount(1);
  await expect(page.locator('.item-node[data-item-key="机械组件"]')).toHaveCount(0);
  await page.waitForTimeout(400);
  fs.rmSync(tempFile, { force: true });

  const badFile = path.join(os.tmpdir(), `recipe-loom-bad-${Date.now()}.json`);
  fs.writeFileSync(badFile, '{ not valid json', 'utf8');
  await page.locator('input[type="file"]').setInputFiles(badFile);
  await expect(page.locator('.toast-message')).toContainText('导入失败：文件不是有效的 JSON');
  await expect(page.locator('.recipe-node')).toHaveCount(8);
  await expect(page.locator('.item-node')).toHaveCount(8);
  fs.rmSync(badFile, { force: true });
});

test('新建空白画布、空状态添加第一个配方、撤销与加载示例', async ({ page }) => {
  await openFresh(page);
  await page.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: /自动连接/ }).count().then(async (count) => expect(count).toBe(0));
  await page.getByRole('menuitem', { name: /新建空白画布/ }).click();
  await expect(page.locator('.empty-state')).toBeVisible();
  expect(await counts(page)).toEqual({ recipes: 0, items: 0, edges: 0 });
  await expect(page.locator('.sidebar-item')).toHaveCount(0);
  await expect(page.locator('.sidebar-empty')).toContainText('还没有配方');
  await expect(page.locator('.minimap')).toHaveCount(0);

  await page.locator('.empty-state').getByRole('button', { name: '添加第一个配方' }).click();
  const dialog = page.locator('.add-dialog');
  await dialog.locator('input.input-name').fill('手工制作');
  await dialog.getByLabel('每批耗时，单位秒').fill('2');
  await dialog.getByLabel('产物 1 名称').fill('木棍');
  await dialog.getByRole('button', { name: '添加到画布' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(1);
  await expect(page.locator('.item-node')).toHaveCount(1);
  await expect(page.locator('.item-node[data-item-key="木棍"]')).toBeVisible();
  await expect(page.locator('.edge-group')).toHaveCount(1);
  await expect(page.locator('.empty-state')).toHaveCount(0);
  await expect(page.locator('.recipe-node')).toContainText('手工制作');
  await expect(page.locator('.sidebar-item')).toHaveCount(1);
  await expect(page.locator('.inspector-panel')).toBeVisible();

  await page.locator('.panel-close').click();
  await page.locator('.canvas-tools .tool-btn[aria-label="撤销"]').click();
  expect(await counts(page)).toEqual({ recipes: 0, items: 0, edges: 0 });
  await expect(page.locator('.sidebar-item')).toHaveCount(0);
  await expect(page.locator('.empty-state')).toBeVisible();

  await page.locator('.empty-state').getByRole('button', { name: '加载示例配方网' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);
  await expect(page.locator('.sidebar-item')).toHaveCount(9);
  await expect(page.locator('.toast-message')).toContainText('已加载示例配方网');
});

test('帮助对话框与顶栏项目重命名', async ({ page }) => {
  await openFresh(page);
  await page.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: /快捷键与帮助/ }).click();
  const help = page.locator('.help-dialog');
  await expect(help).toBeVisible();
  await expect(help).toContainText('快捷键与上手');
  await expect(help.locator('.shortcut-row')).toHaveCount(15);
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);

  const nameInput = page.locator('.project-name-input');
  await nameInput.fill('我的钢铁产线');
  await nameInput.press('Enter');
  await page.waitForTimeout(420);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('recipe-loom:project:v1') ?? 'null'));
  expect(stored.name).toBe('我的钢铁产线');
  await page.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: /恢复示例配方网/ }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.project-name-input')).toHaveValue('精密装配 · 示例');
});

test('移动端：左侧栏默认收起，可展开选择配方并打开添加弹窗', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.recipe-sidebar')).toHaveCount(0);
  await expect.poll(async () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  await page.locator('.bottom-bar-sidebar').click();
  await expect(page.locator('.recipe-sidebar')).toBeVisible();
  await expect(page.locator('.sidebar-scrim')).toBeVisible();
  await expect(page.locator('.sidebar-item')).toHaveCount(9);
  const sidebarBox = await page.locator('.recipe-sidebar').boundingBox();
  expect(sidebarBox?.width).toBeLessThanOrEqual(390);

  await sidebarItem(page, 'r_gear').locator('.sidebar-item-main').click();
  await expect(page.locator('.recipe-sidebar')).toHaveCount(0);
  await expect(page.locator('.inspector-panel')).toBeVisible();
  const panelBox = await page.locator('.inspector-panel').boundingBox();
  expect(panelBox?.width).toBeLessThanOrEqual(390);
  await expect(page.locator('.inspector-panel input.input-name')).toHaveValue('齿轮加工');
  await page.locator('.panel-close').click();
  await expect(page.locator('.inspector-panel')).toHaveCount(0);

  await page.keyboard.press('n');
  const dialog = page.locator('.add-dialog');
  await expect(dialog).toBeVisible();
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox?.width).toBeLessThanOrEqual(390);
  expect(dialogBox?.height).toBeLessThanOrEqual(844);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await page.locator('.bottom-bar-sidebar').click();
  await expect(page.locator('.recipe-sidebar')).toBeVisible();
  await page.locator('.sidebar-scrim').click({ position: { x: 360, y: 300 } });
  await expect(page.locator('.recipe-sidebar')).toHaveCount(0);
});

test('旧版没有 items 的备份：自动生成物品卡片、重排并按新视野适应', async ({ page }) => {
  const legacy = {
    app: 'recipe-loom',
    version: 1,
    name: '旧版存档',
    recipes: [
      {
        id: 'r_mine',
        title: '旧矿场',
        building: '采矿机',
        duration: 4,
        inputs: [],
        outputs: [{ id: 'o_a', item: '铁矿', amount: 2 }],
        note: '',
        color: '#abcdef',
        x: 100,
        y: 200,
      },
      {
        id: 'r_smelt',
        title: '旧熔炼',
        building: '熔炉',
        duration: 3,
        inputs: [{ id: 'i_a', item: '铁矿', amount: 2 }],
        outputs: [{ id: 'o_b', item: '铁锭', amount: 1 }],
        note: '',
        x: 500,
        y: 200,
      },
    ],
    // 旧版连线是「配方 → 配方」直连，且包含已移除的 color 字段
    edges: [
      {
        id: 'old_edge',
        sourceNodeId: 'r_mine',
        sourceStackId: 'o_a',
        targetNodeId: 'r_smelt',
        targetStackId: 'i_a',
      },
    ],
    viewport: { x: 10, y: 10, zoom: 1 },
    sidebarOpen: true,
  };
  await page.addInitScript((data) => {
    window.localStorage.setItem('recipe-loom:project:v1', JSON.stringify(data));
  }, legacy);
  await page.goto('/');
  await expect(page.locator('.project-name-input')).toHaveValue('旧版存档');
  await expect(page.locator('.recipe-node')).toHaveCount(2);
  await expect(page.locator('.item-node')).toHaveCount(2);
  await expect(page.locator('.item-node[data-item-key="铁矿"]')).toBeVisible();
  await expect(page.locator('.item-node[data-item-key="铁锭"]')).toBeVisible();
  await expect(page.locator('.edge-group')).toHaveCount(3);
  await expect(page.locator('.edge-handle')).toHaveCount(6);
  await expect(page.locator('.recipe-node', { hasText: '旧矿场' })).not.toContainText('铁矿');
  await expect(page.locator('.zoom-readout')).toHaveText('100%');
  await page.waitForTimeout(900);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('recipe-loom:project:v1') ?? 'null'));
  expect(stored.name).toBe('旧版存档');
  expect(stored.recipes).toHaveLength(2);
  expect(stored.items).toHaveLength(2);
  expect(stored.buildings).toHaveLength(2);
  expect(stored.edges).toHaveLength(3);
  expect(stored.recipes.every((r: { color?: string }) => r.color === undefined)).toBe(true);
  expect(stored.viewport.zoom).toBe(1);
});

test('左栏资源库：配方 / 物品 / 建筑三个页签，搜索、定位与详情联动', async ({ page }) => {
  await openFresh(page);
  const recipesTab = page.locator('.sidebar-tab[data-sidebar-tab="recipes"]');
  const itemsTab = page.locator('.sidebar-tab[data-sidebar-tab="items"]');
  const buildingsTab = page.locator('.sidebar-tab[data-sidebar-tab="buildings"]');
  await expect(page.locator('.sidebar-tab')).toHaveCount(3);
  await expect(recipesTab).toHaveAttribute('aria-selected', 'true');
  await expect(recipesTab.locator('.sidebar-tab-count')).toHaveText('9');
  await expect(itemsTab.locator('.sidebar-tab-count')).toHaveText('9');
  await expect(buildingsTab.locator('.sidebar-tab-count')).toHaveText('7');
  await expect(page.locator('.sidebar-title')).toContainText('配方');
  await expect(page.locator('.sidebar-add')).toContainText('添加配方');
  await expect(page.locator('.sidebar-item')).toHaveCount(9);

  // 物品页签
  await itemsTab.click();
  await expect(itemsTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.sidebar-title')).toContainText('物品');
  await expect(page.locator('.sidebar-add')).toContainText('添加物品');
  await expect(page.locator('.sidebar-item')).toHaveCount(9);
  const ironRow = page.locator('.sidebar-item[data-sidebar-item-key="铁矿石"]');
  await expect(ironRow).toContainText('物品卡片 · 被 2 个配方使用');
  await expect(ironRow).toContainText('产出 铁矿开采');
  await expect(ironRow).toContainText('用于 铁板熔炼');
  await expect(ironRow.getByRole('button', { name: '隐藏物品「铁矿石」' })).toBeVisible();
  const itemSearch = page.locator('.sidebar-search input');
  await itemSearch.fill('煤');
  await expect(page.locator('.sidebar-item')).toHaveCount(1);
  await expect(page.locator('.sidebar-item')).toContainText('煤炭');
  await page.locator('.sidebar-search .search-clear').click();
  await expect(page.locator('.sidebar-item')).toHaveCount(9);

  await ironRow.locator('.sidebar-item-main').click();
  const itemPanel = page.locator('.item-panel');
  await expect(itemPanel).toBeVisible();
  await expect(itemPanel).toContainText('物品卡片');
  await expect(itemPanel).toContainText('铁矿石');
  await expect(itemPanel).toContainText('产出这道物品的配方 · 1');
  await expect(itemPanel).toContainText('把它当作原料的配方 · 1');
  await expect(itemPanel.locator('.usage-recipe')).toHaveCount(2);
  await expect(itemPanel.getByRole('button', { name: '删除物品', exact: true })).toHaveCount(0);
  await itemPanel.getByRole('button', { name: '查看配方「铁矿开采」' }).click();
  await expect(page.locator('.inspector-panel input.input-name')).toHaveValue('铁矿开采');
  await expect(page.locator('.item-panel')).toHaveCount(0);

  // 建筑页签
  await buildingsTab.click();
  await expect(buildingsTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.sidebar-title')).toContainText('建筑');
  await expect(page.locator('.sidebar-add')).toContainText('添加建筑');
  await expect(page.locator('.sidebar-item')).toHaveCount(7);
  const miningRow = page.locator('.sidebar-item[data-sidebar-building-key="采矿机"]');
  await expect(miningRow).toContainText('3 个配方 · 共用这一配色');
  await expect(miningRow).toContainText('铁矿开采、铜矿开采、煤炭开采');
  await expect(miningRow.getByRole('button', { name: '隐藏建筑「采矿机」' })).toBeVisible();
  const buildingSearch = page.locator('.sidebar-search input');
  await buildingSearch.fill('高炉');
  await expect(page.locator('.sidebar-item')).toHaveCount(1);
  await expect(page.locator('.sidebar-item')).toContainText('钢锭冶炼');
  await page.locator('.sidebar-search .search-clear').click();
  await page.locator('.sidebar-item[data-sidebar-building-key="高炉"] .sidebar-item-main').click();
  const buildingPanel = page.locator('.building-panel');
  await expect(buildingPanel).toBeVisible();
  await expect(buildingPanel).toContainText('1 个配方 · 同建筑共用这一配色');
  await expect(buildingPanel).toContainText('钢锭冶炼');
  await expect(buildingPanel.getByRole('button', { name: '删除建筑', exact: true })).toHaveCount(0);
  await buildingPanel.getByRole('button', { name: '查看配方「钢锭冶炼」' }).click();
  await expect(page.locator('.inspector-panel input.input-name')).toHaveValue('钢锭冶炼');
});

test('物品页签：添加独立物品、隐藏 / 显示、刷新保持、删除与撤销', async ({ page }) => {
  await openFresh(page);
  const itemsTab = page.locator('.sidebar-tab[data-sidebar-tab="items"]');
  await itemsTab.click();
  await page.locator('.sidebar-add').click();
  const dialog = page.locator('.library-add-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.dialog-title')).toContainText('添加物品');
  await expect(dialog.locator('input.input-name')).toBeFocused();
  await expect(dialog.locator('.library-preview')).toContainText('独立物品卡片');

  await dialog.getByRole('button', { name: '添加物品', exact: true }).click();
  await expect(dialog.locator('.field-error')).toContainText('给物品起个名字吧');
  await dialog.locator('input.input-name').fill('铁矿石');
  await dialog.getByRole('button', { name: '添加物品', exact: true }).click();
  await expect(dialog.locator('.field-error')).toContainText('已经有名为「铁矿石」的物品了');
  await dialog.locator('input.input-name').fill('合金测试');
  await expect(dialog.locator('.library-preview')).toContainText('合金测试');
  await expect(dialog.locator('.auto-graph-note')).toContainText('独立物品卡片');
  await dialog.getByRole('button', { name: '添加物品', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(10);
  await expect(page.locator('.edge-group')).toHaveCount(19);
  const manualNode = page.locator('.item-node[data-item-key="合金测试"]');
  await expect(manualNode).toBeVisible();
  await expect(manualNode).toHaveClass(/is-selected/);
  const manualRow = page.locator('.sidebar-item[data-sidebar-item-key="合金测试"]');
  await expect(manualRow).toContainText('独立物品卡片 · 未连接配方');
  await expect(manualRow).toContainText('手动添加');
  await expect(manualRow.getByRole('button', { name: '删除物品「合金测试」' })).toHaveCount(1);
  await expect(page.locator('.item-panel')).toBeVisible();
  await expect(page.locator('.item-panel')).toContainText('目前还没有配方引用这个物品');
  await expect(page.locator('.toast-message')).toContainText('已添加物品「合金测试」');

  await manualRow.getByRole('button', { name: '隐藏物品「合金测试」' }).click();
  await expect(page.locator('.item-node[data-item-key="合金测试"]')).toHaveCount(0);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);
  await expect(page.locator('.item-panel')).toHaveCount(0);
  await expect(manualRow).toHaveClass(/is-hidden/);
  await expect(manualRow.getByRole('button', { name: '显示物品「合金测试」' })).toBeVisible();
  let stored = await storedDoc(page);
  const hiddenManual = stored.items.find((item: { key: string }) => item.key === '合金测试');
  expect(hiddenManual.hidden).toBe(true);
  expect(hiddenManual.manual).toBe(true);
  await manualRow.getByRole('button', { name: '显示物品「合金测试」' }).click();
  await expect(manualNode).toBeVisible();
  await expect(manualRow).not.toHaveClass(/is-hidden/);
  await manualRow.getByRole('button', { name: '隐藏物品「合金测试」' }).click();
  await expect(page.locator('.item-node[data-item-key="合金测试"]')).toHaveCount(0);
  await storedDoc(page);
  await page.reload();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await page.locator('.sidebar-tab[data-sidebar-tab="items"]').click();
  const manualRowAfter = page.locator('.sidebar-item[data-sidebar-item-key="合金测试"]');
  await expect(manualRowAfter).toHaveClass(/is-hidden/);
  await expect(manualRowAfter).toContainText('已隐藏');
  await manualRowAfter.getByRole('button', { name: '显示物品「合金测试」' }).click();
  await expect(page.locator('.item-node[data-item-key="合金测试"]')).toBeVisible();
  await expect(page.locator('.item-node')).toHaveCount(10);
  await manualRowAfter.locator('.sidebar-item-main').click();
  await expect(page.locator('.item-panel')).toBeVisible();
  await page.locator('.item-panel').getByRole('button', { name: '删除物品', exact: true }).click();
  await expect(page.locator('.item-node[data-item-key="合金测试"]')).toHaveCount(0);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.sidebar-item[data-sidebar-item-key="合金测试"]')).toHaveCount(0);
  await expect(page.locator('.item-panel')).toHaveCount(0);
  await expect(page.locator('.toast-message')).toContainText('已删除物品「合金测试」');
  await page.locator('.toast-action').click();
  await expect(page.locator('.item-node[data-item-key="合金测试"]')).toBeVisible();
  await expect(page.locator('.sidebar-item[data-sidebar-item-key="合金测试"]')).toHaveCount(1);
  await storedDoc(page);
  await page.reload();
  await expect(page.locator('.item-node')).toHaveCount(10);
  await expect(page.locator('.item-node[data-item-key="合金测试"]')).toBeVisible();
  await page.locator('.sidebar-tab[data-sidebar-tab="items"]').click();
  await expect(page.locator('.sidebar-item[data-sidebar-item-key="合金测试"]')).toContainText('手动添加');
});

test('物品隐藏联动：相关连线收起；只被隐藏配方使用的物品随配方隐藏', async ({ page }) => {
  await openFresh(page);
  const recipesTab = page.locator('.sidebar-tab[data-sidebar-tab="recipes"]');
  const itemsTab = page.locator('.sidebar-tab[data-sidebar-tab="items"]');
  await itemsTab.click();
  const ironRow = page.locator('.sidebar-item[data-sidebar-item-key="铁矿石"]');
  await ironRow.getByRole('button', { name: '隐藏物品「铁矿石」' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(8);
  await expect(page.locator('.edge-group')).toHaveCount(17);
  await expect(page.locator('.item-node[data-item-key="铁矿石"]')).toHaveCount(0);
  await expect(ironRow).toHaveClass(/is-hidden/);
  await expect(ironRow).toContainText('已隐藏');
  await expect(ironRow.getByRole('button', { name: '显示物品「铁矿石」' })).toBeVisible();
  const saved = await storedDoc(page);
  expect(saved.items.find((item: { key: string }) => item.key === '铁矿石').hidden).toBe(true);

  await page.reload();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(8);
  await expect(page.locator('.edge-group')).toHaveCount(17);
  await page.locator('.sidebar-tab[data-sidebar-tab="items"]').click();
  const ironAfter = page.locator('.sidebar-item[data-sidebar-item-key="铁矿石"]');
  await expect(ironAfter).toHaveClass(/is-hidden/);
  await ironAfter.getByRole('button', { name: '显示物品「铁矿石」' }).click();
  await expect(page.locator('.item-node[data-item-key="铁矿石"]')).toBeVisible();
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);

  await recipesTab.click();
  await sidebarItem(page, 'r_module').getByRole('button', { name: '隐藏配方「机械组件装配」' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(8);
  await expect(page.locator('.item-node')).toHaveCount(8);
  await expect(page.locator('.edge-group')).toHaveCount(15);
  await expect(page.locator('.item-node[data-item-key="机械组件"]')).toHaveCount(0);
  await itemsTab.click();
  const moduleRow = page.locator('.sidebar-item[data-sidebar-item-key="机械组件"]');
  await expect(moduleRow).toHaveClass(/is-hidden/);
  await expect(moduleRow).toContainText('随配方隐藏');
  await expect(moduleRow.getByRole('button', { name: '物品「机械组件」随配方隐藏' })).toBeDisabled();
  await expect(page.locator('.sidebar-list-count')).toContainText('8 个显示中 · 1 个已隐藏');
  await recipesTab.click();
  await sidebarItem(page, 'r_module').getByRole('button', { name: '显示配方「机械组件装配」' }).click();
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);
  await itemsTab.click();
  await expect(moduleRow).not.toHaveClass(/is-hidden/);
  await expect(moduleRow.getByRole('button', { name: '隐藏物品「机械组件」' })).toBeVisible();
});

test('建筑页签：隐藏建筑会收起本建筑全部配方，重新显示后恢复', async ({ page }) => {
  await openFresh(page);
  const recipesTab = page.locator('.sidebar-tab[data-sidebar-tab="recipes"]');
  const buildingsTab = page.locator('.sidebar-tab[data-sidebar-tab="buildings"]');
  await buildingsTab.click();
  const miningRow = page.locator('.sidebar-item[data-sidebar-building-key="采矿机"]');
  await miningRow.getByRole('button', { name: '隐藏建筑「采矿机」' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(6);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(16);
  await expect(recipeNode(page, 'r_coal')).toHaveCount(0);
  await expect(page.locator('.item-node[data-item-key="煤炭"]')).toBeVisible();
  await expect(miningRow).toHaveClass(/is-hidden/);
  await expect(miningRow).toContainText('已隐藏');
  await expect(miningRow.getByRole('button', { name: '显示建筑「采矿机」' })).toBeVisible();
  await expect(page.locator('.toast-message')).toContainText('已隐藏建筑「采矿机」');
  await expect(page.locator('.toast-message')).toContainText('3 个配方卡片一起隐藏');
  const saved = await storedDoc(page);
  expect(saved.buildings.find((building: { name: string }) => building.name === '采矿机').hidden).toBe(true);

  await recipesTab.click();
  await expect(sidebarItem(page, 'r_coal')).toHaveClass(/is-hidden/);
  await expect(sidebarItem(page, 'r_coal')).toContainText('建筑已隐藏');
  await expect(sidebarItem(page, 'r_coal').getByRole('button', { name: /请先在建筑页签显示所属建筑/ })).toBeDisabled();
  await expect(page.locator('.sidebar-list-count')).toContainText('6 个显示中 · 3 个已隐藏');

  await page.reload();
  await expect(page.locator('.recipe-node')).toHaveCount(6);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(16);
  await page.locator('.sidebar-tab[data-sidebar-tab="buildings"]').click();
  const miningAfter = page.locator('.sidebar-item[data-sidebar-building-key="采矿机"]');
  await expect(miningAfter).toHaveClass(/is-hidden/);
  await miningAfter.getByRole('button', { name: '显示建筑「采矿机」' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);
  await expect(miningAfter).not.toHaveClass(/is-hidden/);
  await expect(recipeNode(page, 'r_coal')).toBeVisible();

  // 隐藏全部建筑 → 空画布 → 显示全部配方会同时恢复建筑
  const names = ['采矿机', '熔炼炉', '拉丝机', '高炉', '组装机', '蚀刻机', '装配中心'];
  for (const name of names) {
    await page
      .locator(`.sidebar-item[data-sidebar-building-key="${name}"]`)
      .getByRole('button', { name: `隐藏建筑「${name}」` })
      .click();
  }
  await expect(page.locator('.recipe-node')).toHaveCount(0);
  await expect(page.locator('.item-node')).toHaveCount(0);
  await expect(page.locator('.edge-group')).toHaveCount(0);
  await expect(page.locator('.edge-handle')).toHaveCount(0);
  await expect(page.locator('.empty-state')).toBeVisible();
  await expect(page.locator('.sidebar-item')).toHaveCount(7);
  await expect(page.locator('.sidebar-item.is-hidden')).toHaveCount(7);
  await page.locator('.empty-state').getByRole('button', { name: '显示全部配方' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);
  await expect(page.locator('.empty-state')).toHaveCount(0);
  await expect(page.locator('.sidebar-item.is-hidden')).toHaveCount(0);
});

test('建筑页签：查看详情、添加建筑、重名校验，并在新配方中选用', async ({ page }) => {
  await openFresh(page);
  const recipesTab = page.locator('.sidebar-tab[data-sidebar-tab="recipes"]');
  const buildingsTab = page.locator('.sidebar-tab[data-sidebar-tab="buildings"]');
  await buildingsTab.click();
  await page.locator('.sidebar-item[data-sidebar-building-key="高炉"] .sidebar-item-main').click();
  const buildingPanel = page.locator('.building-panel');
  await expect(buildingPanel).toBeVisible();
  await expect(buildingPanel).toContainText('高炉');
  await expect(buildingPanel).toContainText('1 个配方 · 同建筑共用这一配色');
  await expect(buildingPanel).toContainText('钢锭冶炼');
  await expect(buildingPanel.getByRole('button', { name: '删除建筑', exact: true })).toHaveCount(0);
  await buildingPanel.getByRole('button', { name: '查看配方「钢锭冶炼」' }).click();
  await expect(page.locator('.inspector-panel input.input-name')).toHaveValue('钢锭冶炼');

  await page.locator('.sidebar-add').click();
  const dialog = page.locator('.library-add-dialog');
  await expect(dialog.locator('.dialog-title')).toContainText('添加建筑');
  await expect(dialog.locator('input.input-name')).toBeFocused();
  await dialog.getByRole('button', { name: '添加建筑', exact: true }).click();
  await expect(dialog.locator('.field-error')).toContainText('给建筑起个名字吧');
  await dialog.locator('input.input-name').fill('高炉');
  await dialog.getByRole('button', { name: '添加建筑', exact: true }).click();
  await expect(dialog.locator('.field-error')).toContainText('已经有名为「高炉」的建筑了');
  await dialog.locator('input.input-name').fill('锻造台');
  await expect(dialog.locator('.library-preview')).toContainText('锻造台');
  await expect(dialog.locator('.library-preview')).toContainText('同建筑配方共用这一配色');
  await dialog.getByRole('button', { name: '添加建筑', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  const forgeRow = page.locator('.sidebar-item[data-sidebar-building-key="锻造台"]');
  await expect(forgeRow).toBeVisible();
  await expect(page.locator('.building-panel')).toContainText('锻造台');
  await expect(page.locator('.building-panel')).toContainText('还没有配方使用这个建筑');
  await expect(page.locator('.building-panel')).toContainText('左栏手动添加');
  await expect(page.locator('.building-panel').getByRole('button', { name: '删除建筑', exact: true })).toBeVisible();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(9);
  await expect(page.locator('.edge-group')).toHaveCount(19);
  await expect(page.locator('.toast-message')).toContainText('已添加建筑「锻造台」');
  const saved = await storedDoc(page);
  expect(saved.buildings.find((building: { name: string }) => building.name === '锻造台').manual).toBe(true);
  expect(saved.buildings).toHaveLength(8);

  await recipesTab.click();
  await page.locator('.sidebar-add').click();
  const recipeDialog = page.locator('.add-dialog');
  await recipeDialog.locator('input.input-name').fill('合金锻打');
  await recipeDialog.getByPlaceholder('例如：熔炼炉').fill('锻造台');
  await recipeDialog.getByLabel('每批耗时，单位秒').fill('2');
  await recipeDialog.getByLabel('产物 1 名称').fill('合金锻件');
  await recipeDialog.getByLabel('产物 1 每批数量').fill('1');
  await recipeDialog.getByRole('button', { name: '添加到画布' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(10);
  await expect(page.locator('.item-node')).toHaveCount(10);
  await expect(page.locator('.edge-group')).toHaveCount(20);
  await expect(page.locator('.inspector-panel input.input-name')).toHaveValue('合金锻打');

  await buildingsTab.click();
  const forgeAfter = page.locator('.sidebar-item[data-sidebar-building-key="锻造台"]');
  await expect(forgeAfter).toContainText('1 个配方');
  await expect(forgeAfter).toContainText('合金锻打');
  await expect(forgeAfter.getByRole('button', { name: '删除建筑「锻造台」' })).toHaveCount(0);
  await forgeAfter.locator('.sidebar-item-main').click();
  await expect(page.locator('.building-panel')).toContainText('合金锻打');
});

test('手动物品写进新配方后自动连接，并变为已使用物品', async ({ page }) => {
  await openFresh(page);
  await page.locator('.sidebar-tab[data-sidebar-tab="items"]').click();
  await page.locator('.sidebar-add').click();
  const itemDialog = page.locator('.library-add-dialog');
  await itemDialog.locator('input.input-name').fill('合金测试');
  await itemDialog.getByRole('button', { name: '添加物品', exact: true }).click();
  await expect(page.locator('.item-node')).toHaveCount(10);

  await page.locator('.sidebar-tab[data-sidebar-tab="recipes"]').click();
  await page.locator('.sidebar-add').click();
  const recipeDialog = page.locator('.add-dialog');
  await recipeDialog.locator('input.input-name').fill('测试合成');
  await recipeDialog.getByPlaceholder('例如：熔炼炉').fill('高炉');
  await recipeDialog.getByLabel('每批耗时，单位秒').fill('2');
  await recipeDialog.getByLabel('原料 1 名称').fill('合金测试');
  await recipeDialog.getByLabel('原料 1 每批数量').fill('1');
  await recipeDialog.getByLabel('产物 1 名称').fill('测试产物');
  await recipeDialog.getByLabel('产物 1 每批数量').fill('1');
  await recipeDialog.getByRole('button', { name: '添加到画布' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(10);
  await expect(page.locator('.item-node')).toHaveCount(11);
  await expect(page.locator('.edge-group')).toHaveCount(21);
  await expect(page.locator('.item-node[data-item-key="测试产物"]')).toBeVisible();

  await page.locator('.sidebar-tab[data-sidebar-tab="items"]').click();
  const manualRow = page.locator('.sidebar-item[data-sidebar-item-key="合金测试"]');
  await expect(manualRow).toContainText('被 1 个配方使用');
  await expect(manualRow).not.toContainText('未连接配方');
  await expect(manualRow).toContainText('手动添加');
  await expect(manualRow.getByRole('button', { name: '删除物品「合金测试」' })).toHaveCount(0);
  const saved = await storedDoc(page);
  expect(saved.items.find((item: { key: string }) => item.key === '合金测试').manual).toBe(true);
  expect(saved.items.find((item: { key: string }) => item.key === '测试产物').manual).toBeUndefined();
  expect(saved.edges.some((edge: { sourceNodeId: string }) => edge.sourceNodeId === 'item:合金测试')).toBe(true);
  await page.reload();
  await expect(page.locator('.recipe-node')).toHaveCount(10);
  await expect(page.locator('.item-node')).toHaveCount(11);
  await expect(page.locator('.edge-group')).toHaveCount(21);
  await expect(page.locator('.item-node[data-item-key="合金测试"]')).toBeVisible();
});

test('上一版含 items 但没有 buildings 的存档：自动补齐建筑并保留视野与隐藏物品', async ({ page }) => {
  await openFresh(page);
  const current = await storedDoc(page);
  const zoomBefore = current.viewport.zoom as number;
  const previousVersion = JSON.parse(JSON.stringify(current));
  previousVersion.name = '上一版存档';
  delete previousVersion.buildings;
  // 模拟单页时代的旧存档：没有 sheets / activeSheetId，顶层字段就是唯一一页。
  delete previousVersion.sheets;
  delete previousVersion.activeSheetId;
  previousVersion.items = previousVersion.items.map((item: { key: string }) =>
    item.key === '铜线' ? { ...item, hidden: true } : item,
  );
  await page.evaluate((data) => {
    window.localStorage.setItem('recipe-loom:project:v1', JSON.stringify(data));
  }, previousVersion);
  await page.reload();
  await expect(page.locator('.project-name-input')).toHaveValue('上一版存档');
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.item-node')).toHaveCount(8);
  await expect(page.locator('.edge-group')).toHaveCount(17);
  const migratedZoom = parseInt((await page.locator('.zoom-readout').innerText()).replace('%', ''), 10);
  // 迁移后会按新布局重新适应视野，只要求落在合理的自适应缩放区间内。
  expect(migratedZoom).toBeGreaterThanOrEqual(60);
  expect(migratedZoom).toBeLessThanOrEqual(95);
  await expect(page.locator('.sidebar-tab[data-sidebar-tab="buildings"] .sidebar-tab-count')).toHaveText('7');
  await expect(page.locator('.sidebar-tab[data-sidebar-tab="items"] .sidebar-tab-count')).toHaveText('9');
  await page.waitForTimeout(900);
  const migrated = await page.evaluate(() => JSON.parse(localStorage.getItem('recipe-loom:project:v1') ?? 'null'));
  expect(migrated.buildings).toHaveLength(7);
  expect(migrated.items.find((item: { key: string }) => item.key === '铜线').hidden).toBe(true);
  expect(migrated.viewport.zoom).toBe(zoomBefore);
  await page.locator('.sidebar-tab[data-sidebar-tab="buildings"]').click();
  await expect(page.locator('.sidebar-item[data-sidebar-building-key="采矿机"]')).toContainText('3 个配方');
});

test('框选：Shift 拖拽空白处选中多张卡片，整体移动与批量删除', async ({ page }) => {
  await openFresh(page);
  // 浮层左栏盖住了最左侧卡片外侧的空白，先收起左栏再框选。
  await page.locator('.sidebar-collapse').click();
  await expect(page.locator('.recipe-sidebar')).toHaveCount(0);
  // 选一圈覆盖左侧「煤炭开采」「铁矿开采」两张配方及其物品卡片。
  const canvas = await page.locator('.canvas-root').boundingBox();
  if (!canvas) throw new Error('找不到画布');
  const coal = await recipeNode(page, 'r_coal').boundingBox();
  const iron = await recipeNode(page, 'r_iron_ore').boundingBox();
  if (!coal || !iron) throw new Error('找不到卡片');
  await page.keyboard.down('Shift');
  await dragBetween(
    page,
    Math.min(coal.x, iron.x) - 12,
    Math.min(coal.y, iron.y) - 12,
    Math.max(coal.x + coal.width, iron.x + iron.width) + 8,
    Math.max(coal.y + coal.height, iron.y + iron.height) + 8,
  );
  await page.keyboard.up('Shift');

  // 至少包含这两张配方卡片。
  await expect(page.locator('.recipe-node.is-multi-selected[data-node-id="r_coal"]')).toBeVisible();
  await expect(page.locator('.recipe-node.is-multi-selected[data-node-id="r_iron_ore"]')).toBeVisible();
  const selectedCount = await page.locator('.is-multi-selected').count();
  expect(selectedCount).toBeGreaterThanOrEqual(2);

  // 整体拖动：所有被选卡片的位移相同。
  const before = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('.is-multi-selected')).map((el) => ({
      id: el.dataset.nodeId ?? el.dataset.itemKey ?? '',
      transform: el.style.transform,
    })),
  );
  const anchor = await page.locator('.is-multi-selected').first().boundingBox();
  if (!anchor) throw new Error('找不到选中卡片');
  await dragBetween(page, anchor.x + anchor.width / 2, anchor.y + 16, anchor.x + 90, anchor.y + 76);
  const after = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('.is-multi-selected')).map((el) => ({
      id: el.dataset.nodeId ?? el.dataset.itemKey ?? '',
      transform: el.style.transform,
    })),
  );
  expect(after.length).toBe(before.length);
  const readXY = (transform: string) => {
    const match = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(transform);
    return { x: Number(match?.[1] ?? 0), y: Number(match?.[2] ?? 0) };
  };
  const deltas = before.map((entry, index) => {
    const a = readXY(entry.transform);
    const b = readXY(after[index].transform);
    return { dx: Math.round(b.x - a.x), dy: Math.round(b.y - a.y) };
  });
  expect(deltas.every((delta) => delta.dx === deltas[0].dx && delta.dy === deltas[0].dy)).toBe(true);
  expect(Math.abs(deltas[0].dx)).toBeGreaterThan(10);

  // 撤销整体移动。
  await page.keyboard.press('Control+z');
  await expect
    .poll(async () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLElement>('.is-multi-selected')).map((el) => el.style.transform),
      ),
    )
    .toEqual(before.map((entry) => entry.transform));

  // 批量删除配方。
  await page.keyboard.press('Delete');
  await expect(page.locator('.recipe-node')).toHaveCount(7);
  await expect(page.locator('.toast-message')).toContainText('已删除');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.recipe-node')).toHaveCount(9);
});

test('框选不会误删仍被配方使用的物品，Esc 清空多选', async ({ page }) => {
  await openFresh(page);
  // 全选整个画布。
  const canvas = await page.locator('.canvas-root').boundingBox();
  if (!canvas) throw new Error('找不到画布');
  // 从右下角的空白处往左上反向框选，覆盖整个视野里的卡片。
  await page.keyboard.down('Shift');
  await dragBetween(
    page,
    canvas.x + canvas.width - 60,
    canvas.y + canvas.height - 60,
    canvas.x + 30,
    canvas.y + 80,
  );
  await page.keyboard.up('Shift');
  const selected = await page.locator('.is-multi-selected').count();
  expect(selected).toBeGreaterThan(10);

  // 全选时配方一起删掉，它们引用的物品也随之消失，不算「被占用」，不必提示跳过。
  await page.keyboard.press('Delete');
  await expect(page.locator('.recipe-node')).toHaveCount(0);
  await expect(page.locator('.item-node')).toHaveCount(0);
  await expect(page.locator('.toast-message')).toContainText('已删除 9 个配方');

  // Esc 清空选择状态（此时已没有卡片，按 Esc 不应报错）。
  await page.keyboard.press('Escape');
  await expect(page.locator('.is-multi-selected')).toHaveCount(0);
});

test('WASD 平移画布：按屏幕像素等速，缩放不影响速度', async ({ page }) => {
  await openFresh(page);
  const readViewport = () =>
    page.evaluate(() => {
      const world = document.querySelector('.world') as HTMLElement;
      const m = new DOMMatrix(getComputedStyle(world).transform);
      return { x: Math.round(m.e), y: Math.round(m.f), zoom: Number(m.a.toFixed(2)) };
    });

  const start = await readViewport();
  await page.keyboard.down('d');
  await page.waitForTimeout(300);
  await page.keyboard.up('d');
  const afterD = await readViewport();
  // 视口 x 减小 = 世界整体左移，露出右侧内容，等同「向右看」。
  expect(afterD.x).toBeLessThan(start.x - 30);
  expect(afterD.y).toBe(start.y);

  await page.keyboard.down('w');
  await page.waitForTimeout(300);
  await page.keyboard.up('w');
  const afterW = await readViewport();
  // W 向上看：视口 y 增大，世界内容下移。
  expect(afterW.y).toBeGreaterThan(afterD.y + 30);

  // 速度与缩放无关：记录「按住同样时长」的屏幕位移，放大后再比较。
  // 用同一次按键在缩放前后的位移量对比。
  const plainShift = start.x - afterD.x;
  await page.evaluate(() => {
    (document.querySelector('.zoom-readout') as HTMLElement | null)?.click();
  });
  await page.waitForTimeout(400);
  const zoomed = await readViewport();
  expect(zoomed.zoom).toBeGreaterThan(0.98);
  await page.keyboard.down('a');
  await page.waitForTimeout(300);
  await page.keyboard.up('a');
  const afterA = await readViewport();
  const zoomedShift = afterA.x - zoomed.x;
  // 按屏幕像素位移，缩放前后同样时长的位移量应接近；headless 的 rAF 抖动较大，放宽到 60%。
  expect(zoomedShift).toBeGreaterThan(plainShift * 0.4);
  expect(zoomedShift).toBeLessThan(plainShift * 1.6);
});

test('WASD 在输入框里正常打字，不平移画布', async ({ page }) => {
  await openFresh(page);
  const readX = () =>
    page.evaluate(() => {
      const world = document.querySelector('.world') as HTMLElement;
      return Math.round(new DOMMatrix(getComputedStyle(world).transform).e);
    });
  await page.locator('.sidebar-search input').click();
  const before = await readX();
  await page.keyboard.type('wasteland');
  await page.waitForTimeout(240);
  expect(await readX()).toBe(before);
  await expect(page.locator('.sidebar-search input')).toHaveValue('wasteland');
});

test('框选：只删物品时，仍被配方引用的会被跳过并提示', async ({ page }) => {
  await openFresh(page);
  const canvas = await page.locator('.canvas-root').boundingBox();
  if (!canvas) throw new Error('找不到画布');
  // 框住「铁矿石」物品卡片，它被「铁板熔炼」使用，单独删不掉。
  const ore = await page.locator('.item-node[data-item-key="铁矿石"]').boundingBox();
  if (!ore) throw new Error('找不到物品卡片');
  await page.keyboard.down('Shift');
  await dragBetween(page, ore.x - 14, ore.y - 14, ore.x + ore.width + 14, ore.y + ore.height + 14);
  await page.keyboard.up('Shift');
  await expect(page.locator('.item-node.is-multi-selected[data-item-key="铁矿石"]')).toBeVisible();
  await expect(page.locator('.recipe-node.is-multi-selected')).toHaveCount(0);

  await page.keyboard.press('Delete');
  await expect(page.locator('.toast-message')).toContainText('仍被配方使用');
  await expect(page.locator('.item-node[data-item-key="铁矿石"]')).toBeVisible();
});

test('左侧栏浮在画布上：展开 / 收起不移动画布，顶栏背景透明', async ({ page }) => {
  await openFresh(page);
  const readWorld = () =>
    page.evaluate(() => {
      const style = getComputedStyle(document.querySelector('.world') as HTMLElement).transform;
      return style;
    });
  const before = await readWorld();

  // 收起侧栏：画布视图不变。
  await page.locator('.sidebar-collapse').click();
  await expect(page.locator('.recipe-sidebar')).toHaveCount(0);
  expect(await readWorld()).toBe(before);

  // 展开侧栏：画布视图仍不变。
  await page.locator('.bottom-bar-sidebar').click();
  await expect(page.locator('.recipe-sidebar')).toBeVisible();
  expect(await readWorld()).toBe(before);

  // 侧栏是浮层（带圆角边框），不是贴边占位的栏。
  const sidebar = await page.locator('.recipe-sidebar').evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      left: style.left,
      borderTopLeftRadius: style.borderTopLeftRadius,
      position: style.position,
    };
  });
  expect(sidebar.position).toBe('fixed');
  expect(sidebar.left).not.toBe('0px');
  expect(parseFloat(sidebar.borderTopLeftRadius)).toBeGreaterThan(8);

  // 顶栏背景透明。
  const topbarBg = await page.locator('.topbar').evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(topbarBg).toBe('rgba(0, 0, 0, 0)');
});

test('自动布局：循环配方不再摊成满列，且连线尽量不交叉', async ({ page }) => {
  await openFresh(page);
  // 用一份带环的图：论文 → 科学点数，行政点数 ↔ 特许状。
  const cyclic = {
    app: 'recipe-loom',
    version: 1,
    name: '循环示例',
    recipes: [
      { id: 'r_a', title: '工艺点数', building: '发明工坊', duration: 4, note: '', inputs: [], outputs: [{ id: 'o_a', item: '工艺点数', amount: 1 }], x: 0, y: 0 },
      { id: 'r_b', title: '科学点数', building: '图书馆', duration: 4, note: '', inputs: [{ id: 'i_b', item: '论文', amount: 1 }], outputs: [{ id: 'o_b', item: '科学点数', amount: 1 }], x: 0, y: 0 },
      { id: 'r_c', title: '论文', building: '研究所', duration: 4, note: '', inputs: [{ id: 'i_c', item: '纸', amount: 1 }], outputs: [{ id: 'o_c', item: '论文', amount: 1 }], x: 0, y: 0 },
      { id: 'r_d', title: '行政点数', building: '图书馆', duration: 4, note: '', inputs: [{ id: 'i_d', item: '特许状', amount: 1 }], outputs: [{ id: 'o_d', item: '行政点数', amount: 1 }], x: 0, y: 0 },
      { id: 'r_e', title: '特许状', building: '市政厅', duration: 4, note: '', inputs: [{ id: 'i_e1', item: '纸', amount: 1 }, { id: 'i_e2', item: '行政点数', amount: 1 }], outputs: [{ id: 'o_e', item: '特许状', amount: 1 }], x: 0, y: 0 },
    ],
    edges: [],
    items: [],
    buildings: [],
  };
  await page.evaluate((data) => {
    window.localStorage.setItem('recipe-loom:project:v1', JSON.stringify(data));
  }, cyclic);
  await page.reload();
  await expect(page.locator('.recipe-node')).toHaveCount(5);
  await page.getByRole('button', { name: '整理为自动布局' }).click();
  await expect(page.locator('.toast-message')).toContainText('已整理为');
  // 环存在时列数应远小于配方数（旧算法会摊成 5 列）。
  const columns = await page.evaluate(() => {
    const xs = [...document.querySelectorAll<HTMLElement>('.recipe-node')].map((el) => {
      const m = /translate\(([-\d.]+)px/.exec(el.style.transform);
      return Math.round(Number(m?.[1] ?? 0));
    });
    return new Set(xs).size;
  });
  expect(columns).toBeLessThanOrEqual(3);
});

test('Shift 点选多选、创建分组、整组拖动与整组隐藏', async ({ page }) => {
  await openFresh(page);
  // Shift 点选两张配方卡片
  await recipeNode(page, 'r_iron_ore').click({ modifiers: ['Shift'] });
  await recipeNode(page, 'r_copper_ore').click({ modifiers: ['Shift'] });
  const bar = page.locator('.multi-action-bar');
  await expect(bar).toBeVisible();
  await expect(bar).toContainText('已选 2 张卡片');

  await bar.getByRole('button', { name: '创建分组' }).click();
  await expect(page.locator('.toast-message')).toContainText('收进「分组 1」');

  // 打开分组管理
  await page.getByRole('button', { name: '更多操作' }).click();
  await page.getByRole('menuitem', { name: /分组管理/ }).click();
  const panel = page.locator('.group-panel');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.group-card')).toHaveCount(1);
  await expect(panel.locator('.group-card')).toContainText('铁矿开采');
  await expect(panel.locator('.group-card')).toContainText('铜矿开采');

  // 整组隐藏
  await panel.getByRole('button', { name: /隐藏分组/ }).click();
  await expect(page.locator('.recipe-node[data-node-id="r_iron_ore"]')).toHaveCount(0);
  await expect(page.locator('.recipe-node[data-node-id="r_copper_ore"]')).toHaveCount(0);
  await panel.getByRole('button', { name: /显示分组/ }).click();
  await expect(page.locator('.recipe-node[data-node-id="r_iron_ore"]')).toBeVisible();

  // 解散分组
  await panel.getByRole('button', { name: /解散分组/ }).click();
  await expect(panel.locator('.group-card')).toHaveCount(0);
  await expect(page.locator('.recipe-node')).toHaveCount(9);
});

test('数字步进按钮可以调整每批耗时与数量', async ({ page }) => {
  await openFresh(page);
  await recipeNode(page, 'r_iron_ore').click();
  const panel = page.locator('.inspector-panel');
  await expect(panel).toBeVisible();
  const duration = panel.getByLabel('每批耗时，单位秒');
  await expect(duration).toHaveValue('4');
  await panel.locator('.field-duration .stepper-btn').last().click();
  await expect(duration).toHaveValue('5');
  await panel.locator('.field-duration .stepper-btn').first().click();
  await expect(duration).toHaveValue('4');
});

test('图标与配色选择器：搜索图标并应用', async ({ page }) => {
  await openFresh(page);
  await recipeNode(page, 'r_iron_ore').click();
  await page.locator('.panel-close').click();
  // 打开建筑详情
  await page.locator('.sidebar-tab[data-sidebar-tab="buildings"]').click();
  await page.locator('.sidebar-item[data-sidebar-building-key="采矿机"] .sidebar-item-main').click();
  const panel = page.locator('.building-panel');
  await expect(panel.locator('.style-picker')).toBeVisible();
  await panel.getByLabel('搜索图标').fill('铁砧');
  await expect(panel.locator('.icon-choice')).toHaveCount(1);
  await panel.locator('.icon-choice').first().click();
  await panel.locator('.swatch').nth(3).click();
  // 刷新后自定义配色与图标仍在
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  const accent = await recipeNode(page, 'r_iron_ore').evaluate((el) =>
    (el as HTMLElement).style.getPropertyValue('--accent').trim(),
  );
  expect(accent.toLowerCase()).toBe('#ff8a7a');
});

test('多标签页：共用配方数据，每页各自的显隐与位置', async ({ page }) => {
  await openFresh(page);
  // 第一页：隐藏「机械组件装配」
  await sidebarItem(page, 'r_module').getByRole('button', { name: /隐藏配方/ }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(8);

  // 新建第二页：共享同一套配方，默认全部显示
  await page.locator('.sheet-tab-add').click();
  await expect(page.locator('.sheet-tab')).toHaveCount(2);
  await expect(page.locator('.recipe-node')).toHaveCount(9);

  // 在第二页隐藏「铁矿开采」，再把「煤炭开采」拖到别处
  await sidebarItem(page, 'r_iron_ore').getByRole('button', { name: /隐藏配方/ }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(8);
  const coal = recipeNode(page, 'r_coal');
  const beforeDrag = await coal.evaluate((el) => (el as HTMLElement).style.transform);
  const box = await coal.boundingBox();
  if (!box) throw new Error('找不到卡片');
  await dragBetween(page, box.x + box.width / 2, box.y + 16, box.x + box.width / 2 + 120, box.y + 16 + 90);
  await expect.poll(async () => coal.evaluate((el) => (el as HTMLElement).style.transform)).not.toBe(beforeDrag);
  const afterDrag = await coal.evaluate((el) => (el as HTMLElement).style.transform);

  // 切回第一页：「机械组件装配」隐藏、铁矿开采可见、煤炭回到原位
  await page.locator('.sheet-tab').first().getByRole('tab').click();
  await expect(page.locator('.recipe-node')).toHaveCount(8);
  await expect(page.locator('.recipe-node[data-node-id="r_iron_ore"]')).toBeVisible();
  await expect(page.locator('.recipe-node[data-node-id="r_module"]')).toHaveCount(0);
  expect(await recipeNode(page, 'r_coal').evaluate((el) => (el as HTMLElement).style.transform)).toBe(beforeDrag);

  // 第一页新增一个配方：它也会出现在第二页（共用配方数据）
  await page.keyboard.press('n');
  const dialog = page.locator('.add-dialog');
  await dialog.locator('input.input-name').fill('第三页配方');
  await dialog.getByPlaceholder('例如：熔炼炉').fill('熔炉');
  await dialog.getByLabel('产物 1 名称').fill('第三页产物');
  await dialog.getByRole('button', { name: '添加到画布' }).click();
  await expect(page.locator('.recipe-node')).toHaveCount(9);

  // 切回第二页：新配方可见，且煤炭仍在第二页被拖后的位置
  await page.locator('.sheet-tab').nth(1).getByRole('tab').click();
  await expect(page.locator('.recipe-node[data-node-id="r_iron_ore"]')).toHaveCount(0);
  expect(await recipeNode(page, 'r_coal').evaluate((el) => (el as HTMLElement).style.transform)).toBe(afterDrag);
  await expect(page.locator('.recipe-node', { hasText: '第三页配方' })).toBeVisible();

  // 刷新后仍是两页，第二页的显隐保持
  await page.waitForTimeout(500);
  await page.reload();
  await expect(page.locator('.sheet-tab')).toHaveCount(2);
  await expect(page.locator('.recipe-node')).toHaveCount(9);
  await expect(page.locator('.recipe-node[data-node-id="r_iron_ore"]')).toHaveCount(0);
});
