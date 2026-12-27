// 由原 tests/loom-smoke.mjs 的真实段落迁移；只允许改 harness 接线 / 种子 / docs 截图目标，不改断言。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isMain, runSuiteModule } from '../harness.mjs';

export const meta = { id: 'creation-multiselect' };

export async function run(ctx) {
  const { check, runSection, waitFor, storedRecord, storedFile, waitForFile, fieldValue, launchEnv, installDialogStub, setDialogPaths, getDialogCalls, logProcess, launchApp, closeApp, card, sidebarItem, inspectorField, settingsFieldRow, sheetTab, currentSheetName, sheetTabLocator, switchSheet, sheetFromFile, tableFromFile, waitToast, loadExampleProject, waitForAppReady, railIsExpanded, currentRailMode, waitForRailCollapsed, waitForSidebarType, openEnumRail, openTypeFromRail, collapseSidebar, selectedElementName, addElementFromSidebar, createNamedElement, renameSelectedElement, selectSidebarElement, toggleSidebarVisibility, clickCanvasBlank, dragBox, moveDecimalSlider, rightDrag, takeScreenshot, openEnumTypeFromRail, railTypeNames, railSubcategories, selectSubcategory, sidebarHeaderText, selectRailTypeByKind, findBlankPoint, closeCreateMenuIfOpen, openCreateMenuAtBlank, rightClickCreateCard, rightClickCreateTable, clickTableCorner, shiftClickCard, dragTableCorner, sidebarNames, openProjectFromDialog, readTableMetrics, addFieldInSettings, fillSettingsNumber, sleep } = ctx;
  ctx.vars.customElementName = '';
  ctx.vars.dragSheetName = '';
  ctx.vars.round3 = {};
  await ctx.launchApp('示例启动');
  await ctx.waitForAppReady();
  await ctx.loadExampleProject();
  await runSection(18, '右键空白创建：卡片 / 表格，双击不弹菜单', async () => {
    await check('双击空白不弹菜单；右键空白创建卡片成功且靠近右键位置', async () => {
      await collapseSidebar();
      const beforeCards = await ctx.page.locator('[data-testid="element-card"]').count();
      const dblPoint = await findBlankPoint({ x: 700, y: 650 });
      await ctx.page.mouse.dblclick(dblPoint.x, dblPoint.y, { delay: 60 });
      await ctx.page.waitForTimeout(260);
      assert.equal(await ctx.page.locator('[data-testid="create-menu"]').count(), 0, '双击空白不应打开创建菜单');

      const point = await rightClickCreateCard('科技', { x: 700, y: 650 });
      assert.equal(await ctx.page.locator('[data-testid="element-card"]').count(), beforeCards + 1);
      ctx.vars.round3.createdTechCard = await selectedElementName();
      assert.ok(ctx.vars.round3.createdTechCard.length > 0);
      await card('科技', ctx.vars.round3.createdTechCard).waitFor({ timeout: 5000 });
      const box = await card('科技', ctx.vars.round3.createdTechCard).boundingBox();
      assert.ok(box, '新建卡片应可见');
      assert.ok(
        Math.abs(box.x - point.x) <= 4 && Math.abs(box.y - point.y) <= 4,
        `卡片应靠近右键位置 ${point.x},${point.y}，实际 ${box.x},${box.y}`,
      );
      await waitForFile(
        (file) => Boolean(file.types['科技']?.[ctx.vars.round3.createdTechCard]),
        '右键新建卡片写回文件',
      );
    });

    await check('右键空白创建表格成功；右键卡片 / 表格不弹创建菜单', async () => {
      const beforeTables = await ctx.page.locator('[data-testid="loom-table"]').count();
      // 选一个不触发右侧可视区钳制的合规空白点（x=980 时科技表会被 canvasArea 钳回右边界）；
      // 这样仍验证“新建表格左上角落在右键位置”的原始行为，而不是放宽容差。
      const { table, point } = await rightClickCreateTable('科技', { x: 620, y: 260 });
      assert.equal(await table.getAttribute('data-table-type'), '科技');
      assert.equal(await ctx.page.locator('[data-testid="loom-table"]').count(), beforeTables + 1);
      const tableBox = await table.boundingBox();
      assert.ok(tableBox, '新建表格应可见');
      assert.ok(
        Math.abs(tableBox.x - point.x) <= 6 && Math.abs(tableBox.y - point.y) <= 6,
        `表格应靠近右键位置 ${point.x},${point.y}，实际 ${tableBox.x},${tableBox.y}`,
      );
      await waitForFile(
        (file) => (sheetFromFile(file, '配方图')?.tables ?? []).some((entry) => entry.enumType === '科技'),
        '右键新建表格写回文件',
      );

      const cardBox = await card('科技', ctx.vars.round3.createdTechCard).boundingBox();
      assert.ok(cardBox);
      await ctx.page.mouse.click(cardBox.x + 24, cardBox.y + 12, { button: 'right' });
      await ctx.page.waitForTimeout(280);
      assert.equal(await ctx.page.locator('[data-testid="create-menu"]').count(), 0, '右键卡片不应打开创建菜单');

      await ctx.page.mouse.click(tableBox.x + 24, tableBox.y + 12, { button: 'right' });
      await ctx.page.waitForTimeout(280);
      assert.equal(await ctx.page.locator('[data-testid="create-menu"]').count(), 0, '右键表格不应打开创建菜单');
    });
  });

  await runSection(19, '多选表格：Shift 单击、框选、混选拖动与删除', async () => {
    await check('新建空白页并右键创建卡片与两张表格', async () => {
      await collapseSidebar();
      const beforeTabs = await ctx.page.locator('.sheet-tab').count();
      const previousSheetName = await currentSheetName();
      await ctx.page.locator('.sheet-tab-add').click();
      await waitFor(async () => (await ctx.page.locator('.sheet-tab').count()) === beforeTabs + 1, '新增标签页');
      await waitFor(async () => (await currentSheetName()) !== previousSheetName, '新增标签页成为当前页', 4000);
      ctx.vars.round3.multiSheet = await currentSheetName();
      assert.equal(await ctx.page.locator('[data-testid="loom-table"]').count(), 0);
      const canvasBox = await ctx.page.locator('[data-testid="canvas"]').boundingBox();
      assert.ok(canvasBox);

      const cardPoint = await rightClickCreateCard('科技', {
        x: canvasBox.x + 460,
        y: canvasBox.y + canvasBox.height - 120,
      });
      ctx.vars.round3.mixedCard = await selectedElementName();
      assert.ok(ctx.vars.round3.mixedCard.length > 0);
      assert.ok(cardPoint.y > canvasBox.y + 300, '混选卡片应创建在画布下方空白处');

      const { table: recipeTable } = await rightClickCreateTable('配方', {
        x: canvasBox.x + 120,
        y: canvasBox.y + 100,
      });
      ctx.vars.round3.recipeTableId = await recipeTable.getAttribute('data-table-id');
      assert.equal(await recipeTable.getAttribute('data-table-type'), '配方');

      const { table: buildingTable } = await rightClickCreateTable('建筑', {
        x: canvasBox.x + 1100,
        y: canvasBox.y + 110,
      });
      ctx.vars.round3.buildingTableId = await buildingTable.getAttribute('data-table-id');
      assert.equal(await buildingTable.getAttribute('data-table-type'), '建筑');
      assert.equal(await ctx.page.locator('[data-testid="loom-table"]').count(), 2);
      await waitForFile(
        (file) => (sheetFromFile(file, ctx.vars.round3.multiSheet)?.tables ?? []).length === 2 &&
          Boolean(file.types['科技']?.[ctx.vars.round3.mixedCard]),
        '多选测试页的卡片与表格写回文件',
      );
    });

    await check('Shift 单击选中两张表格：计数正确、仅表格没有副本按钮', async () => {
      const recipeTable = ctx.page.locator(`[data-testid="loom-table"][data-table-id="${ctx.vars.round3.recipeTableId}"]`);
      const buildingTable = ctx.page.locator(`[data-testid="loom-table"][data-table-id="${ctx.vars.round3.buildingTableId}"]`);
      await clickTableCorner(recipeTable);
      assert.equal(await recipeTable.getAttribute('data-selected'), 'true');
      assert.equal(await buildingTable.getAttribute('data-selected'), 'false');
      await clickTableCorner(buildingTable, { shift: true });
      assert.equal(await recipeTable.getAttribute('data-selected'), 'true', 'Shift 单击后第一张表格仍选中');
      assert.equal(await buildingTable.getAttribute('data-selected'), 'true', 'Shift 单击选中第二张表格');
      const countText = (await ctx.page.locator('.multi-action-count').innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(countText, '已选 2 张表格');
      assert.equal(await ctx.page.locator('[data-testid="multi-duplicate"]').count(), 0, '仅表格时没有副本按钮');
      assert.equal(await ctx.page.locator('[data-testid="multi-delete"]').count(), 1);
      assert.equal(await ctx.page.locator('[data-testid="element-card"].is-selected').count(), 0);
    });

    await check('Shift 框选空白矩形选中两张表格', async () => {
      await ctx.page.keyboard.press('Escape');
      await ctx.page.locator('.multi-action-bar').waitFor({ state: 'detached', timeout: 3000 });
      assert.equal(await ctx.page.locator('.multi-action-bar').count(), 0, 'Esc 应清空多选');

      const recipeTable = ctx.page.locator(`[data-testid="loom-table"][data-table-id="${ctx.vars.round3.recipeTableId}"]`);
      const buildingTable = ctx.page.locator(`[data-testid="loom-table"][data-table-id="${ctx.vars.round3.buildingTableId}"]`);
      const recipeBox = await recipeTable.boundingBox();
      const buildingBox = await buildingTable.boundingBox();
      const canvasBox = await ctx.page.locator('[data-testid="canvas"]').boundingBox();
      assert.ok(recipeBox && buildingBox && canvasBox);
      const start = await findBlankPoint({
        x: Math.max(canvasBox.x + 30, Math.min(recipeBox.x, buildingBox.x) - 40),
        y: Math.max(canvasBox.y + 60, Math.min(recipeBox.y, buildingBox.y) - 40),
      });
      const endX = Math.min(canvasBox.x + canvasBox.width - 12, Math.max(recipeBox.x + recipeBox.width, buildingBox.x + buildingBox.width) + 20);
      const endY = Math.min(canvasBox.y + canvasBox.height - 80, Math.max(recipeBox.y + recipeBox.height, buildingBox.y + buildingBox.height) + 20);
      await ctx.page.keyboard.down('Shift');
      await ctx.page.mouse.move(start.x, start.y);
      await ctx.page.mouse.down();
      await ctx.page.mouse.move(start.x + 50, start.y + 50, { steps: 5 });
      await ctx.page.mouse.move(endX, endY, { steps: 12 });
      await ctx.page.mouse.up();
      await ctx.page.keyboard.up('Shift');
      await ctx.page
        .locator(`[data-testid="loom-table"][data-table-id="${ctx.vars.round3.recipeTableId}"][data-selected="true"]`)
        .waitFor({ timeout: 3000 });
      await ctx.page
        .locator(`[data-testid="loom-table"][data-table-id="${ctx.vars.round3.buildingTableId}"][data-selected="true"]`)
        .waitFor({ timeout: 3000 });

      assert.equal(await recipeTable.getAttribute('data-selected'), 'true', '框选应选中配方表格');
      assert.equal(await buildingTable.getAttribute('data-selected'), 'true', '框选应选中建筑表格');
      const countText = (await ctx.page.locator('.multi-action-count').innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(countText, '已选 2 张表格');
      assert.equal(await ctx.page.locator('[data-testid="element-card"].is-selected').count(), 0, '框选矩形未覆盖卡片');
    });

    await check('卡片 + 表格混选：计数、拖动同步位移、删除所选清空两者', async () => {
      await ctx.page.keyboard.press('Escape');
      await ctx.page.locator('.multi-action-bar').waitFor({ state: 'detached', timeout: 3000 });
      const recipeTable = ctx.page.locator(`[data-testid="loom-table"][data-table-id="${ctx.vars.round3.recipeTableId}"]`);
      const mixedCard = card('科技', ctx.vars.round3.mixedCard);
      await mixedCard.click();
      await ctx.page
        .locator(`[data-testid="element-card"][data-element-type="科技"][data-element-name="${ctx.vars.round3.mixedCard}"].is-selected`)
        .waitFor({ timeout: 3000 });
      await clickTableCorner(recipeTable, { shift: true });
      await mixedCard.waitFor({ timeout: 5000 });
      assert.ok((await mixedCard.getAttribute('class')).includes('is-selected'), '卡片应有 .is-selected');
      assert.equal(await recipeTable.getAttribute('data-selected'), 'true');
      const countText = (await ctx.page.locator('.multi-action-count').innerText()).replace(/\s+/g, ' ').trim();
      assert.equal(countText, '已选 1 张卡片、1 张表格');
      assert.equal(await ctx.page.locator('[data-testid="multi-duplicate"]').count(), 1, '混合选择应提供副本按钮');
      assert.equal(await ctx.page.locator('[data-testid="multi-delete"]').count(), 1);

      // 拖动表格标题：卡片应按相同位移移动。
      const cardBoxBefore = await mixedCard.boundingBox();
      const tableBoxBefore = await recipeTable.boundingBox();
      const fileBefore = await storedFile();
      const sheetBefore = sheetFromFile(fileBefore, ctx.vars.round3.multiSheet);
      const cardWorldBefore = sheetBefore.positions['科技'][ctx.vars.round3.mixedCard];
      const tableWorldBefore = sheetBefore.tables.find((entry) => entry.id === ctx.vars.round3.recipeTableId);
      await dragTableCorner(recipeTable, 60, 40);
      const cardBoxAfter = await mixedCard.boundingBox();
      const tableBoxAfter = await recipeTable.boundingBox();
      assert.ok(Math.abs(tableBoxAfter.x - tableBoxBefore.x - 60) <= 2, `表格 x 应 +60，实际 ${tableBoxAfter.x - tableBoxBefore.x}`);
      assert.ok(Math.abs(tableBoxAfter.y - tableBoxBefore.y - 40) <= 2, `表格 y 应 +40，实际 ${tableBoxAfter.y - tableBoxBefore.y}`);
      assert.ok(Math.abs(cardBoxAfter.x - cardBoxBefore.x - 60) <= 2, `卡片 x 应随表格 +60，实际 ${cardBoxAfter.x - cardBoxBefore.x}`);
      assert.ok(Math.abs(cardBoxAfter.y - cardBoxBefore.y - 40) <= 2, `卡片 y 应随表格 +40，实际 ${cardBoxAfter.y - cardBoxBefore.y}`);
      const movedFile = await waitForFile(
        (file) => {
          const sheet = sheetFromFile(file, ctx.vars.round3.multiSheet);
          const card = sheet?.positions['科技']?.[ctx.vars.round3.mixedCard];
          const table = sheet?.tables.find((entry) => entry.id === ctx.vars.round3.recipeTableId);
          return card && table && (card.x !== cardWorldBefore.x || table.x !== tableWorldBefore.x);
        },
        '混选拖动写回卡片与表格位置',
      );
      const sheetMoved = sheetFromFile(movedFile, ctx.vars.round3.multiSheet);
      const cardWorldAfter = sheetMoved.positions['科技'][ctx.vars.round3.mixedCard];
      const tableWorldAfter = sheetMoved.tables.find((entry) => entry.id === ctx.vars.round3.recipeTableId);
      const cardDx = cardWorldAfter.x - cardWorldBefore.x;
      const tableDx = tableWorldAfter.x - tableWorldBefore.x;
      assert.ok(Math.abs(cardDx - tableDx) < 0.2, `卡片与表格世界位移应一致（卡片 ${cardDx}，表格 ${tableDx}）`);
      assert.equal(
        (await ctx.page.locator('.multi-action-count').innerText()).replace(/\s+/g, ' ').trim(),
        '已选 1 张卡片、1 张表格',
        '拖动已选表格不应折叠多选',
      );

      // 拖动卡片：表格应按相同位移移动。
      const tableBoxBefore2 = await recipeTable.boundingBox();
      const cardBox2 = await mixedCard.boundingBox();
      await dragBox(cardBox2, -30, -20);
      const tableBoxAfter2 = await recipeTable.boundingBox();
      assert.ok(Math.abs(tableBoxAfter2.x - tableBoxBefore2.x + 30) <= 2, `拖卡片后表格 x 应 -30，实际 ${tableBoxAfter2.x - tableBoxBefore2.x}`);
      assert.ok(Math.abs(tableBoxAfter2.y - tableBoxBefore2.y + 20) <= 2, `拖卡片后表格 y 应 -20，实际 ${tableBoxAfter2.y - tableBoxBefore2.y}`);

      // 删除所选：卡片（无引用）与表格一起删除。
      await ctx.page.locator('[data-testid="multi-delete"]').click();
      await waitFor(async () => (await ctx.page.locator('.multi-action-bar').count()) === 0, '删除所选后多选条消失');
      assert.equal(await mixedCard.count(), 0, '所选卡片应从画布删除');
      assert.equal(await recipeTable.count(), 0, '所选表格应从画布删除');
      assert.equal(await ctx.page.locator('[data-testid="loom-table"]').count(), 1, '未选的建筑表格保留');
      await waitForFile(
        (file) => !file.types['科技']?.[ctx.vars.round3.mixedCard] &&
          !(sheetFromFile(file, ctx.vars.round3.multiSheet)?.tables ?? []).some((entry) => entry.id === ctx.vars.round3.recipeTableId),
        '删除所选同时删除卡片与表格数据',
      );
    });
  });

}

if (isMain(import.meta.url)) await runSuiteModule(meta, run);
