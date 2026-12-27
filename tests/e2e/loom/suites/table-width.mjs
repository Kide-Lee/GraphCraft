// 由原 tests/loom-smoke.mjs 的真实段落迁移；只允许改 harness 接线 / 种子 / docs 截图目标，不改断言。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isMain, runSuiteModule } from '../harness.mjs';

export const meta = { id: 'table-width' };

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
  await ctx.launchApp('种子启动');
  await ctx.waitForAppReady();
  ctx.vars.dragSheetName = ctx.readFixtureMeta().dragSheetName || '';
  const seedPath = ctx.materializeFixture('after-07-drag.json');
  await ctx.openProjectFromDialog(seedPath, '打开 after-07-drag 种子副本');
  await runSection(8, '表格视图与字典单元格', async () => {
    await switchSheet('配方矩阵');
    // 表格在示例里位于左上角，左栏打开时会盖住表头；表格操作前先收起左栏。
    await collapseSidebar();

    await check('表格行=元素、列=字段，初始顺序与示例一致', async () => {
      const table = ctx.page.locator('[data-testid="loom-table"][data-table-type="配方"]');
      await table.waitFor({ timeout: 5000 });
      const file = await storedFile();
      const recipeNames = Object.keys(file.types['配方']);
      assert.equal(await table.getAttribute('data-table-columns'), '7');
      assert.equal(await table.getAttribute('data-table-rows'), String(recipeNames.length));
      assert.deepEqual(
        await table.locator('[data-testid="table-col-header"]').evaluateAll((elements) =>
          elements.map((element) => element.getAttribute('data-col')),
        ),
        ['类型', '生产建筑', '每批耗时', '原料', '产物', '优先级', '所需科技'],
      );
      const rowHeads = await table.locator('[data-testid="table-row-head"]').evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-row')),
      );
      assert.deepEqual(rowHeads.slice(0, 9), [
        '铁矿开采',
        '铜矿开采',
        '煤炭开采',
        '铁板熔炼',
        '铜线拉制',
        '钢锭冶炼',
        '齿轮加工',
        '电路板蚀刻',
        '机械组件装配',
      ]);
      assert.ok(rowHeads.includes('实验配方'), '右键测试新建的配方应被表格 reconcile 追加为可见行');
    });

    await check('拖动列标题调整列顺序并写回表格元数据', async () => {
      const table = ctx.page.locator('[data-testid="loom-table"][data-table-type="配方"]');
      const source = table.locator('[data-testid="table-col-header"][data-col="类型"]');
      const box = await source.boundingBox();
      assert.ok(box);
      await ctx.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await ctx.page.mouse.down();
      await ctx.page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2, { steps: 4 });
      await ctx.page.mouse.move(box.x + box.width / 2 + 145, box.y + box.height / 2, { steps: 8 });
      await ctx.page.mouse.up();
      const expectedOrder = ['生产建筑', '类型', '每批耗时', '原料', '产物', '优先级', '所需科技'];
      const order = await waitFor(
        async () => {
          const current = await table.locator('[data-testid="table-col-header"]').evaluateAll((elements) =>
            elements.map((element) => element.getAttribute('data-col')),
          );
          return JSON.stringify(current) === JSON.stringify(expectedOrder) ? current : null;
        },
        '列拖拽后表头顺序更新',
        4000,
      );
      assert.deepEqual(order, ['生产建筑', '类型', '每批耗时', '原料', '产物', '优先级', '所需科技']);
      await waitForFile(
        (file) => JSON.stringify(tableFromFile(file, '配方矩阵', '配方')?.columnOrder) === JSON.stringify(order),
        '列顺序写回 editor.tables',
      );
    });

    await check('拖动行标题调整行顺序并写回表格元数据', async () => {
      const table = ctx.page.locator('[data-testid="loom-table"][data-table-type="配方"]');
      const source = table.locator('[data-testid="table-row-head"][data-row="铁矿开采"]');
      const box = await source.boundingBox();
      assert.ok(box);
      await ctx.page.mouse.move(box.x + 60, box.y + box.height / 2);
      await ctx.page.mouse.down();
      await ctx.page.mouse.move(box.x + 60, box.y + box.height / 2 + 16, { steps: 4 });
      await ctx.page.mouse.move(box.x + 60, box.y + box.height / 2 + 38, { steps: 8 });
      await ctx.page.mouse.up();
      const order = await waitFor(
        async () => {
          const current = await table.locator('[data-testid="table-row-head"]').evaluateAll((elements) =>
            elements.map((element) => element.getAttribute('data-row')),
          );
          return current.slice(0, 2).join('|') === '铜矿开采|铁矿开采' ? current : null;
        },
        '行拖拽后行头顺序更新',
        4000,
      );
      assert.deepEqual(order.slice(0, 2), ['铜矿开采', '铁矿开采']);
      await waitForFile(
        (file) => JSON.stringify(tableFromFile(file, '配方矩阵', '配方')?.rowOrder) === JSON.stringify(order),
        '行顺序写回 editor.tables',
      );
    });

    await check('眼睛隐藏列 / 行后可在行列设置里恢复', async () => {
      const table = ctx.page.locator('[data-testid="loom-table"][data-table-type="配方"]');
      const totalRows = Number(await table.getAttribute('data-table-rows'));
      // 表头动作图标常态以 0 宽隐藏，鼠标悬停或键盘聚焦列头才展开。
      await table.locator('[data-testid="table-col-header"][data-col="每批耗时"]').hover();
      await table.locator('[data-testid="table-col-hide"][data-col="每批耗时"]').click();
      await waitFor(
        async () => (await table.locator('[data-testid="table-col-header"]').count()) === 6,
        '隐藏「每批耗时」列',
      );
      await table.locator('.loom-table-head-corner').hover();
      await table.locator('[data-testid="table-settings-btn"]').click();
      const popover = ctx.page.locator('[data-testid="table-settings-popover"]');
      await popover.waitFor({ timeout: 5000 });
      await popover.locator('[data-testid="table-settings-col-toggle"][data-col="每批耗时"]').click();
      await waitFor(
        async () => (await table.locator('[data-testid="table-col-header"]').count()) === 7,
        '恢复「每批耗时」列',
      );
      await popover.locator('[data-testid="table-settings-close"]').click();
      await popover.waitFor({ state: 'detached', timeout: 3000 });

      await table.locator('[data-testid="table-row-head"][data-row="铜矿开采"]').hover();
      await table.locator('[data-testid="table-row-hide"][data-row="铜矿开采"]').click();
      await waitFor(
        async () => (await table.locator('[data-testid="table-row-head"]').count()) === totalRows - 1,
        '隐藏「铜矿开采」行',
      );
      await table.locator('.loom-table-head-corner').hover();
      await table.locator('[data-testid="table-settings-btn"]').click();
      const popover2 = ctx.page.locator('[data-testid="table-settings-popover"]');
      await popover2.waitFor({ timeout: 5000 });
      await popover2.locator('[data-testid="table-settings-row-toggle"][data-row="铜矿开采"]').click();
      await waitFor(
        async () => (await table.locator('[data-testid="table-row-head"]').count()) === totalRows,
        '恢复「铜矿开采」行',
      );
      await popover2.locator('[data-testid="table-settings-close"]').click();
      await popover2.waitFor({ state: 'detached', timeout: 3000 });
    });

    await check('保存表格截图 32-v2-table.png', async () => {
      await settleAnimations();
      await takeScreenshot('32-v2-table.png');
    });

    await check('表格字典单元格编辑直接写回元素数据', async () => {
      const table = ctx.page.locator('[data-testid="loom-table"][data-table-type="配方"]');
      const cell = table.locator(
        '[data-testid="table-cell"][data-row="铁板熔炼"][data-col="原料"] [data-testid="table-dict-cell"]',
      );
      await cell.click();
      const popover = ctx.page.locator('[data-testid="table-dict-popover"]');
      await popover.waitFor({ timeout: 5000 });
      const row = popover.locator('[data-dict-key="铁矿石"]');
      await row.waitFor({ timeout: 3000 });
      const valueInput = row.locator('[data-testid="table-scalar-input"]');
      assert.equal(await valueInput.inputValue(), '2');
      await valueInput.fill('5');
      await valueInput.press('Enter');
      await waitForFile(
        (file) => fieldValue(file, '配方', '铁板熔炼', '原料')?.['铁矿石'] === 5,
        '表格字典单元格写回 铁板熔炼 原料 铁矿石 = 5',
      );
      await takeScreenshot('33-v2-table-dict.png');
      await popover.locator('.loom-table-pop-close').click();
      await popover.waitFor({ state: 'detached', timeout: 3000 });
    });

    await check('检查器读取到表格里修改后的字典值', async () => {
      await switchSheet('配方图');
      await card('配方', '铁板熔炼').click();
      await ctx.page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      const field = inspectorField('原料');
      await field.waitFor({ timeout: 5000 });
      assert.equal(await field.locator('[data-testid="field-dict-value-0"]').inputValue(), '5');
    });
  });

  // after-08-table 必须截取自「段 8 后」的真实 storedRecord().file，早于段 13 的再次调序。
  await ctx.captureFixture('after-08-table.json');


  await runSection(13, '表格自适应列宽', async () => {
    await switchSheet('配方矩阵');
    const recipeTable = ctx.page.locator('[data-testid="loom-table"][data-table-type="配方"]');
    await recipeTable.waitFor({ timeout: 5000 });
    await collapseSidebar();

    await check('示例「配方」表按字段类型分配列宽（根宽 1088）且表头/单元格严格对齐', async () => {
      const metrics = await readTableMetrics(recipeTable);
      assert.deepEqual(
        metrics.headers.map((header) => header.col),
        ['生产建筑', '类型', '每批耗时', '原料', '产物', '优先级', '所需科技'],
      );
      assert.equal(metrics.width, 1088, `根宽应为 168 + 124 + 124 + 100 + 176 + 176 + 96 + 124 = 1088，实际 ${metrics.width}`);
      assert.deepEqual(
        metrics.headers.map((header) => header.width),
        [124, 124, 100, 176, 176, 96, 124],
        `列宽应按字段类型分配（enum/decimal/dict/integer），实际 ${metrics.headers.map((header) => header.width).join('/')}`,
      );
      assert.equal(metrics.rowHeadWidth, 168, '元素名列固定宽 168');
      assert.equal(metrics.cells.length, metrics.headers.length);
      let cursor = 168;
      metrics.headers.forEach((header, index) => {
        const cell = metrics.cells[index];
        assert.equal(cell.col, header.col, `第 ${index + 1} 列表头与单元格字段应一致`);
        assert.ok(
          Math.abs(cell.left - header.left) < 1,
          `第 ${index + 1} 列表头 x=${header.left.toFixed(2)} 与单元格 x=${cell.left.toFixed(2)} 应对齐`,
        );
        assert.ok(
          Math.abs(cell.width - header.width) < 1,
          `第 ${index + 1} 列表头宽 ${header.width} 与单元格宽 ${cell.width} 应一致`,
        );
        assert.ok(Math.abs(header.left - cursor) < 1, `第 ${index + 1} 列左边界应为 ${cursor}，实际 ${header.left}`);
        cursor += header.width;
      });
      assert.equal(cursor, 1088, '所有可见列宽度之和应等于表格根宽');
    });

    await check('隐藏 100px 的「每批耗时」列后根宽减少 100，恢复后回到 1088', async () => {
      await recipeTable.locator('[data-testid="table-col-header"][data-col="每批耗时"]').hover();
      await recipeTable.locator('[data-testid="table-col-hide"][data-col="每批耗时"]').click();
      await waitFor(
        async () => (await recipeTable.locator('[data-testid="table-col-header"]').count()) === 6,
        '隐藏「每批耗时」列',
      );
      const hidden = await readTableMetrics(recipeTable);
      assert.equal(hidden.width, 988, `隐藏 100px 列后根宽应为 988，实际 ${hidden.width}`);
      assert.deepEqual(
        hidden.headers.map((header) => header.width),
        [124, 124, 176, 176, 96, 124],
      );
      assert.equal(hidden.headers.reduce((sum, header) => sum + header.width, 168), 988);

      await recipeTable.locator('.loom-table-head-corner').hover();
      await recipeTable.locator('[data-testid="table-settings-btn"]').click();
      const popover = ctx.page.locator('[data-testid="table-settings-popover"]');
      await popover.waitFor({ timeout: 5000 });
      await popover.locator('[data-testid="table-settings-col-toggle"][data-col="每批耗时"]').click();
      await waitFor(
        async () => (await recipeTable.locator('[data-testid="table-col-header"]').count()) === 7,
        '恢复「每批耗时」列',
      );
      await popover.locator('[data-testid="table-settings-close"]').click();
      await popover.waitFor({ state: 'detached', timeout: 3000 });

      const restored = await readTableMetrics(recipeTable);
      assert.equal(restored.width, 1088);
      assert.deepEqual(
        restored.headers.map((header) => header.width),
        [124, 124, 100, 176, 176, 96, 124],
      );
      await waitForFile(
        (file) => (tableFromFile(file, '配方矩阵', '配方')?.hiddenColumns?.length ?? -1) === 0,
        '恢复列写回 hiddenColumns=[]',
      );
    });

    await check('不等宽列真实拖拽排序：提交 columnOrder、根宽不变且宽度跟随字段类型', async () => {
      const source = recipeTable.locator('[data-testid="table-col-header"][data-col="类型"]');
      const target = recipeTable.locator('[data-testid="table-col-header"][data-col="产物"]');
      const sourceBox = await source.boundingBox();
      const targetBox = await target.boundingBox();
      assert.ok(sourceBox && targetBox, '拖拽起点 / 终点列头应可见');
      const startX = sourceBox.x + sourceBox.width / 2;
      const startY = sourceBox.y + sourceBox.height / 2;
      await ctx.page.mouse.move(startX, startY);
      await ctx.page.mouse.down();
      await ctx.page.mouse.move(startX + 20, startY, { steps: 4 });
      await ctx.page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + targetBox.height / 2, { steps: 12 });
      await ctx.page.mouse.up();

      const expectedOrder = ['生产建筑', '每批耗时', '原料', '产物', '类型', '优先级', '所需科技'];
      const order = await waitFor(
        async () => {
          const current = await recipeTable
            .locator('[data-testid="table-col-header"]')
            .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-col')));
          return JSON.stringify(current) === JSON.stringify(expectedOrder) ? current : null;
        },
        '不等宽列拖拽后表头顺序更新',
        4000,
      );
      assert.deepEqual(order, expectedOrder);
      const metrics = await readTableMetrics(recipeTable);
      assert.equal(metrics.width, 1088, '列顺序改变不应改变表格根宽');
      assert.deepEqual(
        metrics.headers.map((header) => header.width),
        [124, 100, 176, 176, 124, 96, 124],
        '列宽应跟随各列字段类型，而不是跟随位置',
      );
      metrics.headers.forEach((header, index) => {
        assert.ok(
          Math.abs(metrics.cells[index].left - header.left) < 1,
          `重排后第 ${index + 1} 列表头与单元格应对齐`,
        );
      });
      await waitForFile(
        (file) => JSON.stringify(tableFromFile(file, '配方矩阵', '配方')?.columnOrder) === JSON.stringify(expectedOrder),
        '不等宽列拖拽后的 columnOrder 写回',
      );
    });
  });

}

if (isMain(import.meta.url)) await runSuiteModule(meta, run);
