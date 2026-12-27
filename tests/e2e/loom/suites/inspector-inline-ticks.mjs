// 由原 tests/loom-smoke.mjs 的真实段落迁移；只允许改 harness 接线 / 种子 / docs 截图目标，不改断言。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isMain, runSuiteModule } from '../harness.mjs';

export const meta = { id: 'inspector-inline-ticks' };

export async function run(ctx) {
  const { check, runSection, waitFor, storedRecord, storedFile, waitForFile, fieldValue, launchEnv, installDialogStub, setDialogPaths, getDialogCalls, logProcess, launchApp, closeApp, card, sidebarItem, inspectorField, settingsFieldRow, sheetTab, currentSheetName, sheetTabLocator, switchSheet, sheetFromFile, tableFromFile, waitToast, loadExampleProject, waitForAppReady, railIsExpanded, currentRailMode, waitForRailCollapsed, waitForSidebarType, openEnumRail, openTypeFromRail, collapseSidebar, selectedElementName, addElementFromSidebar, createNamedElement, renameSelectedElement, selectSidebarElement, toggleSidebarVisibility, clickCanvasBlank, dragBox, moveDecimalSlider, rightDrag, takeScreenshot, openEnumTypeFromRail, railTypeNames, railSubcategories, selectSubcategory, sidebarHeaderText, selectRailTypeByKind, findBlankPoint, closeCreateMenuIfOpen, openCreateMenuAtBlank, rightClickCreateCard, rightClickCreateTable, clickTableCorner, shiftClickCard, dragTableCorner, sidebarNames, openProjectFromDialog, readTableMetrics, addFieldInSettings, fillSettingsNumber, sleep } = ctx;
  ctx.vars.customElementName = '';
  ctx.vars.dragSheetName = '';
  ctx.vars.round3 = {};
  await ctx.launchApp('示例启动');
  await ctx.waitForAppReady();
  await ctx.loadExampleProject();
  await runSection(17, '检查器标题 h2 / 笔按钮 / 行内编辑', async () => {
    await check('默认显示 h2 标题 + 笔按钮，没有编辑输入框', async () => {
      await openEnumTypeFromRail('科技');
      await selectSidebarElement('科技', '基础冶炼');
      await ctx.page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      const title = ctx.page.locator('[data-testid="element-name"]');
      await title.waitFor({ timeout: 5000 });
      assert.equal(await title.evaluate((element) => element.tagName), 'H2', '标题应为 h2 文本');
      assert.equal((await title.innerText()).trim(), '基础冶炼');
      assert.equal(await ctx.page.locator('[data-testid="element-name-edit"]').count(), 1);
      assert.equal(await ctx.page.locator('[data-testid="element-name-input"]').count(), 0);
    });

    await check('点笔按钮进入编辑：自动聚焦全选，Esc 取消不写入', async () => {
      await ctx.page.locator('[data-testid="element-name-edit"]').click();
      const input = ctx.page.locator('[data-testid="element-name-input"]');
      await input.waitFor({ timeout: 5000 });
      const state = await input.evaluate((element) => ({
        focused: document.activeElement === element,
        value: element.value,
        start: element.selectionStart,
        end: element.selectionEnd,
      }));
      assert.equal(state.focused, true, '编辑框应自动聚焦');
      assert.equal(state.value, '基础冶炼');
      assert.equal(state.start, 0, '应全选：selectionStart=0');
      assert.equal(state.end, '基础冶炼'.length, '应全选：selectionEnd=名称长度');
      assert.equal(await ctx.page.locator('[data-testid="element-name"]').count(), 0, '编辑态不显示 h2');
      await input.fill('临时科技名');
      await input.press('Escape');
      await waitFor(
        async () => (await ctx.page.locator('[data-testid="element-name-input"]').count()) === 0,
        'Esc 退出名称编辑',
      );
      assert.equal((await ctx.page.locator('[data-testid="element-name"]').innerText()).trim(), '基础冶炼');
      const file = await storedFile();
      assert.ok(file.types['科技']?.['基础冶炼'], 'Esc 后原元素仍在');
      assert.ok(!file.types['科技']?.['临时科技名'], 'Esc 不应写入临时名称');
    });

    await check('空名 / 重名错误提示，Enter 失败保持编辑、失焦失败退回标题', async () => {
      const title = ctx.page.locator('[data-testid="element-name"]');
      const input = ctx.page.locator('[data-testid="element-name-input"]');
      const error = ctx.page.locator('[data-testid="element-name-error"]');

      await ctx.page.locator('[data-testid="element-name-edit"]').click();
      await input.waitFor({ timeout: 5000 });
      await input.fill('   ');
      await input.press('Enter');
      await error.waitFor({ timeout: 5000 });
      assert.ok((await error.innerText()).includes('不能为空'), `空名错误文案：${await error.innerText()}`);
      assert.equal(await input.count(), 1, 'Enter 失败仍保持编辑态');

      await input.fill('精密装配');
      await input.press('Enter');
      await waitFor(async () => (await error.innerText()).includes('已有元素'), '重名错误提示');
      assert.equal(await input.count(), 1, '重名失败仍保持编辑态');

      await input.blur();
      await waitFor(async () => (await input.count()) === 0, '失焦失败退出编辑');
      await title.waitFor({ timeout: 5000 });
      assert.equal((await title.innerText()).trim(), '基础冶炼', '失焦失败退回原标题');
      assert.equal(await ctx.page.locator('[data-testid="element-name-edit"]').count(), 1, '失败后笔按钮应恢复');
      assert.ok((await error.innerText()).includes('已有元素'), '失焦失败应保留错误提示');
    });

    await check('Enter 改名成功：标题 / 卡片 / 文件同步', async () => {
      const input = ctx.page.locator('[data-testid="element-name-input"]');
      await ctx.page.locator('[data-testid="element-name-edit"]').click();
      await input.waitFor({ timeout: 5000 });
      await input.fill('基础冶炼 II');
      await input.press('Enter');
      await waitFor(
        async () =>
          (await ctx.page.locator('[data-testid="element-name-input"]').count()) === 0 &&
          (await ctx.page.locator('[data-testid="element-name"]').innerText()).trim() === '基础冶炼 II',
        'Enter 改名成功',
      );
      assert.equal(await ctx.page.locator('[data-testid="element-name-edit"]').count(), 1);
      await waitForFile(
        (file) => Boolean(file.types['科技']?.['基础冶炼 II']) && !file.types['科技']?.['基础冶炼'],
        '改名写回文件',
      );
      await card('科技', '基础冶炼 II').waitFor({ timeout: 5000 });
      await selectSidebarElement('科技', '基础冶炼 II');
      assert.equal((await ctx.page.locator('[data-testid="element-name"]').innerText()).trim(), '基础冶炼 II');
    });
  });

  await runSection(20, '小数刻度死区：吸附范围与设置校验', async () => {
    await check('内置「每批耗时」刻度 [15,45,75,105]、0..120 死区 12，吸附/死区外保留', async () => {
      await switchSheet('配方图');
      await collapseSidebar();
      const file = await storedFile();
      const spec = file.editor.schema['配方'].fields.find((field) => field.name === '每批耗时');
      assert.ok(spec, '配方应有「每批耗时」字段');
      assert.equal(spec.sliderLeft, 0);
      assert.equal(spec.sliderRight, 120);
      assert.deepEqual(spec.ticks, [15, 45, 75, 105]);
      assert.equal(spec.snapToTicks, true);

      await card('配方', '铁矿开采').click();
      await ctx.page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      const field = inspectorField('每批耗时');
      const slider = field.locator('[data-testid="field-decimal-slider"]');
      // 0..120 → 死区半径 12：38 距 45 为 7（吸附），30 距 15/45 分别 15（不吸附）。
      await moveDecimalSlider(slider, 38);
      await waitForFile(
        (fileAfter) => fieldValue(fileAfter, '配方', '铁矿开采', '每批耗时') === 45,
        '拖动 38 吸附到 45',
      );
      await moveDecimalSlider(slider, 30);
      await waitForFile(
        (fileAfter) => fieldValue(fileAfter, '配方', '铁矿开采', '每批耗时') === 30,
        '死区外拖动 30 保持原值',
      );
      const input = field.locator('[data-testid="field-decimal-input"]');
      await input.fill('4');
      await input.press('Enter');
      await waitForFile(
        (fileAfter) => fieldValue(fileAfter, '配方', '铁矿开采', '每批耗时') === 4,
        '数字输入恢复每批耗时 4',
      );
    });

    await check('设置面板显示死区半径；非法刻度保存被拒且保留面板，合法相切可保存', async () => {
      await openEnumTypeFromRail('科技');
      await ctx.page.locator('[data-testid="sidebar-settings"]').click();
      const dialog = ctx.page.locator('[data-testid="settings-panel"]');
      await dialog.waitFor({ timeout: 5000 });
      await addFieldInSettings('死区小数', 'decimal');
      await fillSettingsNumber('死区小数', 'config-decimal-min', 0);
      await fillSettingsNumber('死区小数', 'config-decimal-max', 20);
      await fillSettingsNumber('死区小数', 'config-decimal-slider-left', 0);
      await fillSettingsNumber('死区小数', 'config-decimal-slider-right', 20);
      await fillSettingsNumber('死区小数', 'config-decimal-default', 10);
      const row = settingsFieldRow('死区小数');
      const tickInputs = row.locator('[data-testid="tick-input"]');
      let tickCount = await tickInputs.count();
      for (let index = 0; index < 3; index += 1) {
        await row.locator('[data-testid="tick-add"]').click();
        tickCount += 1;
        await tickInputs.nth(tickCount - 1).waitFor({ state: 'attached', timeout: 3000 });
      }
      await tickInputs.nth(0).fill('5');
      await tickInputs.nth(1).fill('8');
      await tickInputs.nth(2).fill('15');
      const dialogText = await dialog.innerText();
      assert.ok(dialogText.includes('±2'), `刻度 hint 应显示死区半径 ±2，实际面板文本未包含`);
      assert.ok(dialogText.includes('当前 2'), '帮助文案应显示当前死区半径 2');

      // 8 - 5 = 3 < 2×2 → 死区重叠，保存被拒且面板保留。
      await ctx.page.locator('[data-testid="settings-save"]').click();
      const error = ctx.page.locator('[data-testid="settings-error"]');
      await error.waitFor({ timeout: 5000 });
      const overlapText = await error.innerText();
      assert.ok(overlapText.includes('刻度「8」') && overlapText.includes('刻度「5」'), `错误应指出 8 与 5 重叠，实际：${overlapText}`);
      assert.ok(overlapText.includes('吸附死区重叠'), `错误应说明吸附死区重叠，实际：${overlapText}`);
      assert.equal(await dialog.count(), 1, '非法配置保存后面板应保留');

      // 1 - 0 = 1 < 死区半径 2 → 与滑动条左值太近。
      await tickInputs.nth(0).fill('1');
      await ctx.page.locator('[data-testid="settings-save"]').click();
      await waitFor(async () => (await error.innerText()).includes('滑动条左值太近'), '刻度离左值太近错误');
      assert.ok((await error.innerText()).includes('刻度「1」'), `错误应指出刻度 1，实际：${await error.innerText()}`);
      assert.equal(await dialog.count(), 1, '非法配置保存后面板应保留');

      // 合法边界：2 离左值恰好一个死区、间距恰好 4（相切）、18 离右值恰好 2。
      await tickInputs.nth(0).fill('2');
      await tickInputs.nth(1).fill('6');
      await tickInputs.nth(2).fill('10');
      tickCount = await tickInputs.count();
      for (const tick of [14, 18]) {
        await row.locator('[data-testid="tick-add"]').click();
        tickCount += 1;
        await tickInputs.nth(tickCount - 1).waitFor({ state: 'attached', timeout: 3000 });
      }
      await tickInputs.nth(3).fill('14');
      await tickInputs.nth(4).fill('18');
      await ctx.page.locator('[data-testid="settings-save"]').click();
      await dialog.waitFor({ state: 'detached', timeout: 5000 });
      const saved = await waitForFile(
        (fileAfter) => {
          const field = fileAfter.editor.schema['科技']?.fields?.find((entry) => entry.name === '死区小数');
          return field && JSON.stringify(field.ticks) === JSON.stringify([2, 6, 10, 14, 18]) ? field : null;
        },
        '合法相切刻度保存成功',
      );
      const savedField = saved.editor.schema['科技'].fields.find((entry) => entry.name === '死区小数');
      assert.equal(savedField.snapToTicks, false);
    });
  });

}

if (isMain(import.meta.url)) await runSuiteModule(meta, run);
