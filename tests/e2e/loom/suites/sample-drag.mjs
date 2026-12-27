// 由原 tests/loom-smoke.mjs 的真实段落迁移；只允许改 harness 接线 / 种子 / docs 截图目标，不改断言。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isMain, runSuiteModule } from '../harness.mjs';

export const meta = { id: 'sample-drag' };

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
  await ctx.launchApp('示例启动');
  await ctx.waitForAppReady();
  const section6Enabled = !ctx.options.enabledSections || ctx.options.enabledSections.has(6);
  if (!section6Enabled) {
    // 只选 7 时 setup 先载入示例；选 6 时保留段 6 自己的「打开示例文件」步骤。
    await ctx.loadExampleProject();
  }
  await runSection(6, '示例工程与引用箭头', async () => {
    await loadExampleProject();

    await check('载入示例工程：27 张卡片、标题与画布可见', async () => {
      assert.equal(await ctx.page.title(), '精密装配 · 示例 · GraphCraft');
      assert.equal(await ctx.page.locator('.project-name-text').innerText(), '精密装配 · 示例');
      assert.equal(await ctx.page.locator('[data-testid="element-card"]').count(), 27);
      assert.ok((await ctx.page.locator('.empty-state').count()) === 0, '示例画布不应显示空状态');
      assert.ok((await ctx.page.locator('[data-testid="reference-arrow"]').count()) > 0);
    });

    await check('引用箭头方向：原料 物品→配方，产物 配方→物品', async () => {
      const arrows = await ctx.page.locator('[data-testid="reference-arrow"]').evaluateAll((groups) =>
        groups.map((group) => ({
          fromType: group.getAttribute('data-from-type'),
          fromName: group.getAttribute('data-from-name'),
          toType: group.getAttribute('data-to-type'),
          toName: group.getAttribute('data-to-name'),
          pathLength: group.querySelector('path')?.getAttribute('d')?.length ?? 0,
        })),
      );
      const has = (fromType, fromName, toType, toName) =>
        arrows.some(
          (arrow) =>
            arrow.fromType === fromType &&
            arrow.fromName === fromName &&
            arrow.toType === toType &&
            arrow.toName === toName,
        );
      assert.ok(
        has('物品', '铁矿石', '配方', '铁板熔炼'),
        `缺少「原料」箭头 物品 铁矿石 → 配方 铁板熔炼；实际箭头：${JSON.stringify(arrows.slice(0, 8))}`,
      );
      assert.ok(
        has('配方', '铁板熔炼', '物品', '铁板'),
        `缺少「产物」箭头 配方 铁板熔炼 → 物品 铁板；实际箭头：${JSON.stringify(arrows.slice(0, 8))}`,
      );
      assert.ok(!has('配方', '铁板熔炼', '物品', '铁矿石'), '原料箭头不应画成 配方→物品');
      assert.ok(arrows.every((arrow) => arrow.pathLength > 10), '箭头应有有效路径');
    });

    await check('保存示例画布截图 30-v2-canvas.png', async () => {
      await settleAnimations();
      await takeScreenshot('30-v2-canvas.png');
    });
  });

  await runSection(7, '右键拖拽引用写入', async () => {
    await check('新建标签页并右键拖拽 配方→物品 自动写「产物」', async () => {
      const beforeTabs = await ctx.page.locator('.sheet-tab').count();
      const previousSheetName = await currentSheetName();
      await ctx.page.locator('.sheet-tab-add').click();
      await waitFor(async () => (await ctx.page.locator('.sheet-tab').count()) === beforeTabs + 1, '新增标签页');
      await waitFor(async () => (await currentSheetName()) !== previousSheetName, '新建标签页成为当前页', 4000);
      ctx.vars.dragSheetName = await currentSheetName();
      assert.notEqual(ctx.vars.dragSheetName, '配方图');

      await createNamedElement('物品', '实验矿');
      await createNamedElement('配方', '实验配方');
      await card('物品', '实验矿').waitFor({ timeout: 5000 });
      await card('配方', '实验配方').waitFor({ timeout: 5000 });

      await rightDrag(card('配方', '实验配方'), card('物品', '实验矿'));
      await waitForFile(
        (file) => fieldValue(file, '配方', '实验配方', '产物')?.['实验矿'] === 1,
        '右键拖拽 配方→物品 写入 产物',
      );
    });

    await check('右键拖拽 物品→配方 自动写「原料」', async () => {
      await createNamedElement('物品', '实验矿2');
      await card('物品', '实验矿2').waitFor({ timeout: 5000 });
      await rightDrag(card('物品', '实验矿2'), card('配方', '实验配方'));
      await waitForFile(
        (file) => fieldValue(file, '配方', '实验配方', '原料')?.['实验矿2'] === 1,
        '右键拖拽 物品→配方 写入 原料',
      );
    });

    await check('新页上两条引用箭头方向正确且页面独立', async () => {
      const arrows = await ctx.page.locator('[data-testid="reference-arrow"]').evaluateAll((groups) =>
        groups.map((group) => ({
          fromType: group.getAttribute('data-from-type'),
          fromName: group.getAttribute('data-from-name'),
          toType: group.getAttribute('data-to-type'),
          toName: group.getAttribute('data-to-name'),
        })),
      );
      assert.ok(
        arrows.some(
          (arrow) =>
            arrow.fromType === '配方' && arrow.fromName === '实验配方' &&
            arrow.toType === '物品' && arrow.toName === '实验矿',
        ),
        `缺少 实验配方→实验矿 箭头：${JSON.stringify(arrows)}`,
      );
      assert.ok(
        arrows.some(
          (arrow) =>
            arrow.fromType === '物品' && arrow.fromName === '实验矿2' &&
            arrow.toType === '配方' && arrow.toName === '实验配方',
        ),
        `缺少 实验矿2→实验配方 箭头：${JSON.stringify(arrows)}`,
      );
      assert.equal(await ctx.page.locator('[data-testid="element-card"]').count(), 3);
    });
  });

  await ctx.captureFixture('after-07-drag.json', { metaPatch: { dragSheetName: ctx.vars.dragSheetName } });
}

if (isMain(import.meta.url)) await runSuiteModule(meta, run);
