// 由原 tests/loom-smoke.mjs 的真实段落迁移；只允许改 harness 接线 / 种子 / docs 截图目标，不改断言。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isMain, runSuiteModule } from '../harness.mjs';

export const meta = { id: 'docs-css' };

export async function run(ctx) {
  const { check, runSection, waitFor, storedRecord, storedFile, waitForFile, fieldValue, launchEnv, installDialogStub, setDialogPaths, getDialogCalls, logProcess, launchApp, closeApp, card, sidebarItem, inspectorField, settingsFieldRow, sheetTab, currentSheetName, sheetTabLocator, switchSheet, sheetFromFile, tableFromFile, waitToast, loadExampleProject, waitForAppReady, railIsExpanded, currentRailMode, waitForRailCollapsed, waitForSidebarType, openEnumRail, openTypeFromRail, collapseSidebar, selectedElementName, addElementFromSidebar, createNamedElement, renameSelectedElement, selectSidebarElement, toggleSidebarVisibility, clickCanvasBlank, dragBox, moveDecimalSlider, rightDrag, takeScreenshot, openEnumTypeFromRail, railTypeNames, railSubcategories, selectSubcategory, sidebarHeaderText, selectRailTypeByKind, findBlankPoint, closeCreateMenuIfOpen, openCreateMenuAtBlank, rightClickCreateCard, rightClickCreateTable, clickTableCorner, shiftClickCard, dragTableCorner, sidebarNames, openProjectFromDialog, readTableMetrics, addFieldInSettings, fillSettingsNumber, sleep } = ctx;
  ctx.vars.customElementName = '';
  ctx.vars.dragSheetName = '';
  ctx.vars.round3 = {};
  const nextFrame = () => ctx.page.evaluate(() => new Promise((resolve) => {
    const timer = setTimeout(resolve, 500);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      clearTimeout(timer);
      resolve();
    }));
  }));
  // 等指定根（默认整页）上所有有限时长的 CSS 动画/过渡结束，再等两帧确保结果已绘制。
  const settleAnimations = async (selectors = ['html']) => {
    await ctx.page.waitForFunction((list) => {
      // 强制样式刷新，让刚触发的过渡先注册，再盘点仍在运行的有限动画。
      void document.documentElement.offsetHeight;
      const roots = list.flatMap((selector) => Array.from(document.querySelectorAll(selector)));
      if (roots.length === 0) return true;
      return roots.every((root) => {
        if (typeof root.getAnimations !== 'function') return true;
        return root.getAnimations({ subtree: true }).every((animation) => {
          if (animation.playState !== 'running') return true;
          const endTime = animation.effect?.getComputedTiming?.().endTime;
          return !Number.isFinite(endTime);
        });
      });
    }, selectors, { timeout: 4000, polling: 50 });
    await nextFrame();
  };
  await ctx.launchApp('截图启动');
  await ctx.waitForAppReady();
  // 固定初值 dark 再 reload：30/32/33 保持深色基线，21 末尾切到浅色得到 34；不依赖系统主题。
  await ctx.page.evaluate(() => localStorage.setItem('recipe-loom:theme', 'dark'));
  await ctx.page.reload();
  await ctx.waitForAppReady();
  await runSection(21, '干净示例工程截图', async () => {
    await check('载入干净示例工程并重拍 30 / 32 / 33 / 34', async () => {
      await loadExampleProject();
      await settleAnimations();
      assert.equal(await ctx.page.locator('.app.sidebar-open').count(), 0, '示例工程默认收起左栏');
      // 截图前等「已载入示例工程」toast 消失，避免挡住卡片。
      await waitFor(
        async () => (await ctx.page.locator('.toast-message').count()) === 0,
        '示例载入提示消失',
        8000,
      );
      await settleAnimations();
      await takeScreenshot('30-v2-canvas.png');

      await switchSheet('配方矩阵');
      await collapseSidebar();
      const table = ctx.page.locator('[data-testid="loom-table"][data-table-type="配方"]');
      await table.waitFor({ timeout: 5000 });
      await settleAnimations();
      await takeScreenshot('32-v2-table.png');

      const cell = table.locator(
        '[data-testid="table-cell"][data-row="铁板熔炼"][data-col="原料"] [data-testid="table-dict-cell"]',
      );
      await cell.click();
      const popover = ctx.page.locator('[data-testid="table-dict-popover"]');
      await popover.waitFor({ timeout: 5000 });
      await settleAnimations(['[data-testid="table-dict-popover"]']);
      await takeScreenshot('33-v2-table-dict.png');
      await popover.locator('.loom-table-pop-close').click();
      await popover.waitFor({ state: 'detached', timeout: 3000 });

      await switchSheet('配方图');
      await collapseSidebar();
      const beforeTheme = await ctx.page.evaluate(() => document.documentElement.dataset.theme);
      await ctx.page.locator('.theme-toggle').click();
      await waitFor(
        async () => (await ctx.page.evaluate(() => document.documentElement.dataset.theme)) !== beforeTheme,
        '截图前切换主题',
      );
      await settleAnimations();
      await takeScreenshot('34-v2-theme.png');
    });
  });

  await runSection(22, 'CSS 层叠 / 布局回归守卫', async () => {
    await check('开关与按钮保留边框和底色（防止 @layer 回归）', async () => {
      await collapseSidebar();
      await openTypeFromRail('物品');
      await ctx.page.locator('[data-testid="sidebar-settings"]').first().click();
      await ctx.page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
      // 旧「类型」页签的大类开关已随资源模型移除；真实的 .loom-settings-switch 在字段展开区。
      // 停在默认「字段」页签，展开首个字段行后检查开关轨道样式，再检查保存按钮样式。
      const firstFieldRow = ctx.page.locator('[data-testid="settings-field-row"]').first();
      await firstFieldRow.waitFor({ timeout: 5000 });
      const expandFirstField = firstFieldRow.locator('[data-testid="field-expand"]');
      if ((await expandFirstField.getAttribute('aria-expanded')) !== 'true') await expandFirstField.click();
      const fieldSwitch = ctx.page.locator('.loom-settings-switch').first();
      await fieldSwitch.waitFor({ timeout: 5000 });
      const switchStyle = await fieldSwitch.evaluate((element) => {
        const style = getComputedStyle(element);
        return { background: style.backgroundColor, borderWidth: style.borderTopWidth };
      });
      assert.notStrictEqual(switchStyle.background, 'rgba(0, 0, 0, 0)', '开关轨道背景被清空');
      assert.notStrictEqual(switchStyle.borderWidth, '0px', '开关轨道边框被清空');
      const saveStyle = await ctx.page.locator('[data-testid="settings-save"]').evaluate((element) => {
        const style = getComputedStyle(element);
        return { padding: style.padding, borderWidth: style.borderTopWidth };
      });
      assert.notStrictEqual(saveStyle.padding, '0px', '保存按钮内边距被清空');
      assert.notStrictEqual(saveStyle.borderWidth, '0px', '保存按钮边框被清空');
      await ctx.page.locator('[data-testid="settings-close"]').click();
      await ctx.page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 4000 });
      await collapseSidebar();
    });

    await check('左栏「新增大类」弹层可见、可点（防止 overflow 裁剪回归）', async () => {
      await ctx.page.locator('[data-testid="rail-new-primary"]').click();
      const menu = ctx.page.locator('[data-testid="rail-primary-menu"]');
      await menu.waitFor({ timeout: 4000 });
      const box = await menu.boundingBox();
      assert.ok(box && box.height > 60, `弹层应可见，实际高度 ${box?.height}`);
      await ctx.page.locator('[data-testid="rail-new-primary-item"]').click();
      await ctx.page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 4000 });
      await ctx.page.locator('[data-testid="settings-cancel"]').click();
      await ctx.page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 4000 });
    });

    await check('检查器不越出视口且不遮挡底栏缩放控件', async () => {
      await card('物品', '铁矿石').click();
      await ctx.page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      const metrics = await ctx.page.evaluate(() => {
        const inspector = document.querySelector('[data-testid="inspector"]')?.getBoundingClientRect();
        const bar = document.querySelector('.bottom-bar')?.getBoundingClientRect();
        const fit = Array.from(document.querySelectorAll('.bottom-bar *')).find(
          (element) => (element.textContent ?? '').trim() === '适应全部卡片' && element.children.length === 0,
        );
        const fitRect = fit?.getBoundingClientRect();
        const hit = fitRect ? document.elementFromPoint(fitRect.x + fitRect.width / 2, fitRect.y + fitRect.height / 2) : null;
        return {
          inspectorBottom: inspector ? inspector.bottom : 0,
          viewportHeight: window.innerHeight,
          barTop: bar ? bar.top : 0,
          fitHitInspector: Boolean(hit?.closest('[data-testid="inspector"]')),
        };
      });
      assert.ok(metrics.inspectorBottom <= metrics.viewportHeight, `检查器越出视口：${JSON.stringify(metrics)}`);
      assert.ok(metrics.inspectorBottom <= metrics.barTop + 1, `检查器盖住底栏：${JSON.stringify(metrics)}`);
      assert.equal(metrics.fitHitInspector, false, `底栏「适应全部卡片」被检查器拦截：${JSON.stringify(metrics)}`);
      await ctx.page.locator('[data-testid="inspector"] .panel-close, [data-testid="inspector"] [aria-label="关闭"]').first().click().catch(() => undefined);
      await ctx.page.keyboard.press('Escape');
      await ctx.page.locator('[data-testid="inspector"]').waitFor({ state: 'detached', timeout: 4000 });
    });
  });

}

if (isMain(import.meta.url)) await runSuiteModule(meta, run);
