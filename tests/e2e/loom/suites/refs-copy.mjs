// 由原 tests/loom-smoke.mjs 的真实段落迁移；只允许改 harness 接线 / 种子 / docs 截图目标，不改断言。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isMain, runSuiteModule } from '../harness.mjs';

export const meta = { id: 'refs-copy' };

export async function run(ctx) {
  const { check, runSection, waitFor, storedRecord, storedFile, waitForFile, fieldValue, launchEnv, installDialogStub, setDialogPaths, getDialogCalls, logProcess, launchApp, closeApp, card, sidebarItem, inspectorField, settingsFieldRow, sheetTab, currentSheetName, sheetTabLocator, switchSheet, sheetFromFile, tableFromFile, waitToast, loadExampleProject, waitForAppReady, railIsExpanded, currentRailMode, waitForRailCollapsed, waitForSidebarType, openEnumRail, openTypeFromRail, collapseSidebar, selectedElementName, addElementFromSidebar, createNamedElement, renameSelectedElement, selectSidebarElement, toggleSidebarVisibility, clickCanvasBlank, dragBox, moveDecimalSlider, rightDrag, takeScreenshot, openEnumTypeFromRail, railTypeNames, railSubcategories, selectSubcategory, sidebarHeaderText, selectRailTypeByKind, findBlankPoint, closeCreateMenuIfOpen, openCreateMenuAtBlank, rightClickCreateCard, rightClickCreateTable, clickTableCorner, shiftClickCard, dragTableCorner, sidebarNames, openProjectFromDialog, readTableMetrics, addFieldInSettings, fillSettingsNumber, sleep } = ctx;
  ctx.vars.customElementName = '';
  ctx.vars.dragSheetName = '';
  ctx.vars.round3 = {};
  await ctx.launchApp('种子启动');
  await ctx.waitForAppReady();
  ctx.vars.dragSheetName = ctx.readFixtureMeta().dragSheetName || '';
  const seedPath = ctx.materializeFixture('after-08-table.json');
  await ctx.openProjectFromDialog(seedPath, '打开 after-08-table 种子副本');
  await ctx.switchSheet('配方图');
  await ctx.collapseSidebar();
  await runSection(9, '引用网络：自动扩展、删除保护与多选复制', async () => {
    await check('配方原料输入新物品时自动扩展创建物品元素', async () => {
      await card('配方', '铁矿开采').click();
      await ctx.page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      const field = inspectorField('原料');
      await field.locator('[data-testid="field-dict-add"]').click();
      const pending = field.locator('[data-testid="field-dict-new-key-input"]');
      await pending.waitFor({ timeout: 3000 });
      await pending.fill('自动扩展矿');
      await pending.press('Enter');
      await waitForFile(
        (file) =>
          Boolean(file.types['物品']?.['自动扩展矿']) &&
          fieldValue(file, '配方', '铁矿开采', '原料')?.['自动扩展矿'] === 1,
        '配方原料自动扩展新物品',
      );
      await card('物品', '自动扩展矿').waitFor({ timeout: 5000 });
    });

    await check('关闭 autoExtend 后字典新键控件只读，只能选已有物品，键入与回车都不会创建未知物品', async () => {
      await openTypeFromRail('配方');
      await ctx.page.locator('[data-testid="sidebar-settings"]').click();
      const dialog = ctx.page.locator('[data-testid="settings-panel"]');
      await dialog.waitFor({ timeout: 5000 });
      const row = settingsFieldRow('原料');
      await row.waitFor({ timeout: 5000 });
      const expand = row.locator('[data-testid="field-expand"]');
      if ((await expand.getAttribute('aria-expanded')) !== 'true') await expand.click();
      const autoExtend = row.locator('[data-testid="config-dict-key-auto-extend"]');
      await autoExtend.click();
      assert.equal(await autoExtend.getAttribute('aria-checked'), 'false');
      await ctx.page.locator('[data-testid="settings-save"]').click();
      await dialog.waitFor({ state: 'detached', timeout: 5000 });
      await waitForFile(
        (file) => {
          const schema = file.editor.schema['配方'];
          const field = schema.fields.find((item) => item.name === '原料');
          return field?.key?.autoExtend === false;
        },
        '配方 原料 autoExtend=false 持久化',
      );
      await collapseSidebar();

      await card('配方', '铁矿开采').click();
      const field = inspectorField('原料');
      await field.locator('[data-testid="field-dict-add"]').click();
      const pending = field.locator('[data-testid="field-dict-new-key-input"]');
      await pending.waitFor({ timeout: 3000 });
      assert.equal(await pending.isEditable(), false, 'autoExtend=false 时引用字典新键组合框只读');
      assert.equal(await pending.getAttribute('aria-readonly'), 'true', '只读语义可由辅助技术获知');
      assert.equal(await pending.getAttribute('inputmode'), 'none', '只读组合框不提供文本输入');
      if ((await pending.getAttribute('aria-expanded')) !== 'true') {
        await field.locator('[data-testid="field-dict-new-key-toggle"]').click();
      }
      const options = field.locator('[data-testid="field-dict-new-key-option"]');
      await waitFor(async () => (await options.count()) > 0, '只读组合框列出已有物品选项', 3000);
      assert.equal(
        await options.locator('[data-value="禁止扩展矿"]').count(),
        0,
        '未知物品不在候选项中，也不存在可创建它的选项',
      );
      await pending.click();
      await ctx.page.keyboard.type('禁止扩展矿');
      assert.equal(await pending.inputValue(), '', '只读控件不接收未知文本');
      await pending.press('Enter');
      await ctx.page.waitForTimeout(500);
      const file = await storedFile();
      assert.ok(!file.types['物品']?.['禁止扩展矿'], '被拒绝时不应创建物品元素');
      assert.ok(!fieldValue(file, '配方', '铁矿开采', '原料')?.['禁止扩展矿'], '被拒绝时不应写入原料');
    });

    await check('删除被引用元素被拒绝并提示引用数量', async () => {
      await card('物品', '铁矿石').click();
      await ctx.page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      await ctx.page.locator('[data-testid="inspector-delete"]').click();
      const toast = await waitToast('仍被', '引用删除保护提示');
      assert.ok(toast.includes('引用'), `提示应包含引用数量，实际：${toast}`);
      assert.equal(await card('物品', '铁矿石').count(), 1);
      await waitForFile((file) => Boolean(file.types['物品']?.['铁矿石']), '被引用元素仍存在');
    });

    await check('Ctrl+D 多选复制后内部引用重连、外部引用挂副本', async () => {
      await card('配方', '铁板熔炼').click();
      await card('物品', '铁矿石').click({ modifiers: ['Shift'] });
      await waitFor(
        async () => (await ctx.page.locator('.multi-action-count').innerText()).includes('已选 2 张卡片'),
        '多选两张卡片',
      );
      await ctx.page.keyboard.press('Control+d');
      await waitForFile(
        (file) => Boolean(file.types['配方']?.['铁板熔炼 副本']) && Boolean(file.types['物品']?.['铁矿石 副本']),
        'Ctrl+D 复制出配方与物品副本',
      );
      const file = await storedFile();
      assert.deepEqual(fieldValue(file, '配方', '铁板熔炼 副本', '原料'), { '铁矿石 副本': 5 });
      assert.deepEqual(fieldValue(file, '配方', '铁板熔炼 副本', '产物'), { 铁板: 1 });
      assert.deepEqual(fieldValue(file, '配方', '铁矿开采', '产物'), { 铁矿石: 2, '铁矿石 副本': 2 });
    });

    await check('Ctrl+C / Ctrl+V 多选复制同样迁移引用', async () => {
      await card('配方', '铜矿开采').click();
      await card('物品', '铜矿石').click({ modifiers: ['Shift'] });
      await waitFor(
        async () => (await ctx.page.locator('.multi-action-count').innerText()).includes('已选 2 张卡片'),
        '再次多选两张卡片',
      );
      await ctx.page.keyboard.press('Control+c');
      await waitToast('已复制 2 张卡片', 'Ctrl+C 复制提示');
      await ctx.page.keyboard.press('Control+v');
      await waitForFile(
        (file) => Boolean(file.types['配方']?.['铜矿开采 副本']) && Boolean(file.types['物品']?.['铜矿石 副本']),
        'Ctrl+V 粘贴出配方与物品副本',
      );
      const file = await storedFile();
      assert.deepEqual(fieldValue(file, '配方', '铜矿开采 副本', '产物'), { '铜矿石 副本': 2 });
      assert.equal(fieldValue(file, '配方', '铜线拉制', '原料')?.['铜矿石'], 1);
      assert.equal(fieldValue(file, '配方', '铜线拉制', '原料')?.['铜矿石 副本'], 1);
    });

    await ctx.page.keyboard.press('Escape');
    await ctx.page.locator('.multi-action-bar').waitFor({ state: 'detached', timeout: 4000 });
  });

  await ctx.captureFixture('after-09-refs.json');
}

if (isMain(import.meta.url)) await runSuiteModule(meta, run);
