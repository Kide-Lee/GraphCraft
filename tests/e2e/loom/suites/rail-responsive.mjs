// 由原 tests/loom-smoke.mjs 的真实段落迁移；只允许改 harness 接线 / 种子 / docs 截图目标，不改断言。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isMain, runSuiteModule } from '../harness.mjs';

export const meta = { id: 'rail-responsive' };

async function settleFrames(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)));
      }),
  );
}

async function waitForViewportSize(page, width, height, timeout = 5000) {
  await page.waitForFunction(
    ({ expectedWidth, expectedHeight }) =>
      window.innerWidth === expectedWidth && window.innerHeight === expectedHeight,
    { expectedWidth: width, expectedHeight: height },
    { timeout },
  );
  await settleFrames(page);
}

async function waitForAnimationsFinished(page, selector, timeout = 5000) {
  await page.waitForFunction(
    (targetSelector) => {
      const root = document.querySelector(targetSelector);
      if (!root) return false;
      return root.getAnimations({ subtree: true }).every((animation) => {
        const timing = animation.effect?.getTiming?.();
        if (timing?.iterations === Infinity) return true;
        return animation.playState === 'finished' || animation.playState === 'idle';
      });
    },
    selector,
    { timeout },
  );
}

export async function run(ctx) {
  const { check, runSection, waitFor, storedRecord, storedFile, waitForFile, fieldValue, launchEnv, installDialogStub, setDialogPaths, getDialogCalls, logProcess, launchApp, closeApp, card, sidebarItem, inspectorField, settingsFieldRow, sheetTab, currentSheetName, sheetTabLocator, switchSheet, sheetFromFile, tableFromFile, waitToast, loadExampleProject, waitForAppReady, railIsExpanded, currentRailMode, waitForRailCollapsed, waitForSidebarType, openEnumRail, openTypeFromRail, collapseSidebar, selectedElementName, addElementFromSidebar, createNamedElement, renameSelectedElement, selectSidebarElement, toggleSidebarVisibility, clickCanvasBlank, dragBox, moveDecimalSlider, rightDrag, takeScreenshot, openEnumTypeFromRail, railTypeNames, railSubcategories, selectSubcategory, sidebarHeaderText, selectRailTypeByKind, findBlankPoint, closeCreateMenuIfOpen, openCreateMenuAtBlank, rightClickCreateCard, rightClickCreateTable, clickTableCorner, shiftClickCard, dragTableCorner, sidebarNames, openProjectFromDialog, readTableMetrics, addFieldInSettings, fillSettingsNumber, sleep } = ctx;
  ctx.vars.customElementName = '';
  ctx.vars.dragSheetName = '';
  ctx.vars.round3 = {};
  await ctx.launchApp('示例启动');
  await ctx.waitForAppReady();
  await ctx.loadExampleProject();
  await runSection(14, '900px 窄窗口基础检查', async () => {
    await check('左栏 + 检查器不遮 Rail，底栏标签与缩放读数仍可见', async () => {
      await ctx.app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setContentSize(900, 700);
      });
      await waitForViewportSize(ctx.page, 900, 700);
      const viewport = await ctx.page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
      assert.deepEqual([viewport.w, viewport.h], [900, 700]);

      await openTypeFromRail('配方');
      await selectSubcategory('采集');
      await waitFor(
        async () => (await sidebarHeaderText()).includes('采集'),
        '侧栏筛选到「采集」子类',
        5000,
      );
      await sidebarItem('配方', '铁矿开采').locator('.sidebar-item-main').waitFor({ state: 'visible', timeout: 5000 });
      await sidebarItem('配方', '铁矿开采').locator('.sidebar-item-main').click();
      await ctx.page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      await settleFrames(ctx.page);
      await waitForAnimationsFinished(ctx.page, '[data-testid="inspector"]', 5000);
      await settleFrames(ctx.page);

      const layout = await ctx.page.evaluate(() => {
        const rectOf = (selector) => {
          const element = document.querySelector(selector);
          if (!element) return null;
          const rect = element.getBoundingClientRect();
          return { x: rect.x, y: rect.y, w: rect.width, h: rect.height };
        };
        const hit = (rect) => {
          if (!rect) return null;
          const element = document.elementFromPoint(rect.x + rect.w / 2, rect.y + rect.h / 2);
          if (!element) return null;
          return {
            rail: Boolean(element.closest('.library-rail')),
            inspector: Boolean(element.closest('[data-testid="inspector"]')),
          };
        };
        const rail = rectOf('.library-rail');
        const inspector = rectOf('[data-testid="inspector"]');
        return {
          appClass: document.querySelector('.app')?.className ?? '',
          rail,
          sidebar: rectOf('[data-testid="sidebar"]'),
          inspector,
          bottom: rectOf('.bottom-bar'),
          zoom: rectOf('.zoom-readout'),
          activeTab: rectOf('.sheet-tab.is-active'),
          railHit: hit(rail),
          inspectorHit: hit(inspector),
        };
      });
      assert.ok(layout.appClass.includes('has-panel'), '选中卡片后应有 has-panel 布局');
      for (const [name, rect] of [
        ['Rail', layout.rail],
        ['左栏', layout.sidebar],
        ['检查器', layout.inspector],
        ['底栏', layout.bottom],
        ['缩放读数', layout.zoom],
        ['当前标签页', layout.activeTab],
      ]) {
        assert.ok(rect && rect.w > 0 && rect.h > 0, `${name}应可见`);
      }
      assert.ok(
        layout.rail.x + layout.rail.w <= layout.sidebar.x + 1,
        `左栏应位于 Rail 右侧且不覆盖它（rail 右边=${layout.rail.x + layout.rail.w}，sidebar.x=${layout.sidebar.x}；` +
          `rail=${JSON.stringify(layout.rail)}；sidebar=${JSON.stringify(layout.sidebar)}）`,
      );
      assert.ok(
        layout.inspector.y + layout.inspector.h <= layout.bottom.y + 1,
        `检查器 sheet 应在底栏上方（inspector 底部=${layout.inspector.y + layout.inspector.h}，` +
          `bottom.y=${layout.bottom.y}；inspector=${JSON.stringify(layout.inspector)}；bottom=${JSON.stringify(layout.bottom)}）`,
      );
      assert.ok(
        layout.bottom.y + layout.bottom.h <= viewport.h + 1,
        '底栏应完整落在 900×700 窗口内',
      );
      assert.ok(
        layout.zoom.y >= layout.bottom.y - 1 && layout.zoom.y + layout.zoom.h <= viewport.h + 1,
        '缩放读数应可见且位于底栏内',
      );
      assert.ok(
        layout.activeTab.y >= 0 && layout.activeTab.y + layout.activeTab.h <= viewport.h + 1,
        '当前标签页应可见',
      );
      assert.equal(layout.railHit?.rail, true, 'Rail 中心应可被点击（未被检查器遮挡）');
      assert.equal(layout.inspectorHit?.inspector, true, '检查器 sheet 中心应可见');

      const zIndexes = await ctx.page.evaluate(() => ({
        rail: Number.parseInt(getComputedStyle(document.querySelector('.library-rail')).zIndex, 10),
        inspector: Number.parseInt(
          getComputedStyle(document.querySelector('[data-testid="inspector"]')).zIndex,
          10,
        ),
      }));
      assert.ok(
        Number.isFinite(zIndexes.rail) && Number.isFinite(zIndexes.inspector) && zIndexes.inspector < zIndexes.rail,
        `窄窗口检查器 sheet 层级应低于 Rail（Rail z=${zIndexes.rail}，检查器 z=${zIndexes.inspector}）`,
      );

      await ctx.page.locator('[data-testid="rail-back"]').click();
      await ctx.page.locator('[data-testid="rail-back"]').waitFor({ state: 'detached', timeout: 5000 });
      await ctx.page.locator('[data-testid="rail-kind"][data-rail-kind="物品"]').waitFor({ state: 'visible', timeout: 5000 });
      await settleFrames(ctx.page);
      await openTypeFromRail('物品');
      assert.equal(
        await ctx.page.locator('[data-testid="sidebar"]').getAttribute('data-current-type'),
        '物品',
        '窄窗口下点击 Rail 切换分类（不自动打开设置、Sidebar 直接展开）',
      );
      assert.equal(await ctx.page.locator('[data-testid="settings-panel"]').count(), 0, '打开大类不自动打开设置');
    });
  });

  await runSection(15, '左栏大类 / 小类与自定义枚举列表', async () => {
    await check('恢复 1440×900 并重新载入干净示例工程', async () => {
      await ctx.app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
      });
      await waitForViewportSize(ctx.page, 1440, 900);
      assert.deepEqual(await ctx.page.evaluate(() => [window.innerWidth, window.innerHeight]), [1440, 900]);
      await loadExampleProject();
      assert.equal(await ctx.page.locator('[data-testid="element-card"]').count(), 27);
    });

    await check('物品大类：真实小类在前，示例全部已分类不渲染未分类条目；点矿物后侧栏筛选且出现小类编辑按钮', async () => {
      await openTypeFromRail('物品');
      const subs = await railSubcategories();
      assert.deepEqual(
        subs.map((entry) => entry.key),
        ['矿物', '金属', '零件', '产品'],
        '物品小类只有真实选项（示例全部已分类，不渲染未分类条目，也没有「全部」）',
      );
      assert.deepEqual(subs.map((entry) => entry.label), ['矿物', '金属', '零件', '产品']);
      assert.deepEqual(subs.map((entry) => entry.kind), ['sub', 'sub', 'sub', 'sub']);
      assert.deepEqual(subs.map((entry) => entry.count), [3, 3, 2, 1], '真实小类数量');
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="config"]').count(),
        0,
        '不再渲染配置伪类',
      );
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').count(),
        0,
        '没有未分类元素时不渲染未分类条目',
      );
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="all"]').count(),
        0,
        '不再渲染旧「全部」伪小类',
      );
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(),
        0,
        '未分类条目不存在时 Rail 无高亮',
      );
      assert.equal(await ctx.page.locator('[data-testid="settings-panel"]').count(), 0, '打开大类不自动打开设置');
      assert.equal(
        await ctx.page.locator('[data-testid="sidebar-subcategory"]').count(),
        0,
        '不按小类筛选时不显示小类头部',
      );
      assert.equal(await ctx.page.locator('[data-testid="rail-back"]').count(), 1, 'Rail 保持展开');
      let header = await sidebarHeaderText();
      assert.ok(header.includes('物品'), `头部应直接包含类型名，实际：${header}`);
      assert.ok(!header.includes('物品 / '), `头部不应重复类型 / 小类前缀，实际：${header}`);
      assert.ok(header.includes('9 个'), `不按小类筛选时头部数量应为物品总数 9 个，实际：${header}`);
      assert.equal((await sidebarNames()).length, 9, '不按小类筛选时列出物品全部元素');

      await selectSubcategory('矿物');
      await waitFor(async () => (await sidebarHeaderText()).includes('矿物'), '侧栏头部直接显示矿物');
      assert.deepEqual(await sidebarNames(), ['铁矿石', '铜矿石', '煤炭'], '矿物小类只显示矿物物品');
      header = await sidebarHeaderText();
      assert.ok(header.includes('3 个'), `筛选后数量应为 3 个，实际：${header}`);
      assert.equal(await ctx.page.locator('[data-testid="sidebar-subcategory-edit"]').count(), 1);
      assert.equal(await ctx.page.locator('[data-testid="sidebar-subcategory-delete"]').count(), 1);
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').getAttribute('aria-pressed'),
        'true',
      );
    });

    await check('再次点击已选中的矿物：取消选中（清除高亮）并收起 Sidebar，Rail 保持物品分类菜单；再点恢复列表', async () => {
      // 承接上一用例：已选中「矿物」，Sidebar 正筛选矿物。
      assert.equal(await ctx.page.locator('[data-testid="sidebar"]').count(), 1, '前置：Sidebar 应已打开');
      await selectSubcategory('矿物');
      await waitFor(
        async () => (await ctx.page.locator('[data-testid="sidebar"]').count()) === 0,
        '再次点击已选中的矿物收起 Sidebar',
        5000,
      );
      assert.equal(await ctx.page.locator('[data-testid="rail-kind"]').count(), 0, '不应退回常驻资源库大类菜单');
      assert.equal(await ctx.page.locator('[data-testid="rail-back"]').count(), 1, 'Rail 应仍保持展开的分类菜单');
      assert.equal(await currentRailMode(), 'resource');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => entry.key),
        ['矿物', '金属', '零件', '产品'],
        '只露出 Rail 时分类列表保持不变',
      );
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="矿物"]').getAttribute('aria-pressed'),
        'false',
        '再次点击已选中的真实小类会主动取消选中：清除高亮并收起 Sidebar',
      );
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(),
        0,
        '取消选中后 Rail 无高亮',
      );
      assert.equal(await ctx.page.locator('[data-testid="settings-panel"]').count(), 0, '取消选中不打开设置');
      // 再点一次已选中的矿物 → 重新展开 Sidebar，仍显示矿物筛选。
      await selectSubcategory('矿物');
      await waitFor(
        async () => (await ctx.page.locator('[data-testid="sidebar"]').count()) === 1,
        '再次点击矿物重新展开 Sidebar',
        5000,
      );
      await waitFor(async () => (await sidebarHeaderText()).includes('矿物'), 'Sidebar 恢复显示矿物');
      assert.deepEqual(await sidebarNames(), ['铁矿石', '铜矿石', '煤炭']);
    });

    await check('配方 / 建筑大类小类与数量正确', async () => {
      await selectRailTypeByKind('配方');
      const recipeSubs = await railSubcategories();
      assert.deepEqual(recipeSubs.map((entry) => entry.key), ['采集', '冶炼', '加工', '装配']);
      assert.deepEqual(recipeSubs.map((entry) => entry.count), [3, 2, 3, 1]);
      assert.deepEqual(recipeSubs.map((entry) => entry.label), ['采集', '冶炼', '加工', '装配']);
      assert.equal(await ctx.page.locator('[data-testid="settings-panel"]').count(), 0, '切换大类不打开设置');
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').count(),
        0,
        '配方全部已分类，不渲染未分类条目',
      );
      await selectSubcategory('冶炼');
      assert.deepEqual(await sidebarNames(), ['铁板熔炼', '钢锭冶炼']);
      assert.ok((await sidebarHeaderText()).includes('冶炼'));
      assert.ok(!(await sidebarHeaderText()).includes('配方 / 冶炼'));

      await selectRailTypeByKind('建筑');
      const buildingSubs = await railSubcategories();
      assert.deepEqual(buildingSubs.map((entry) => entry.key), ['采集设施', '生产设施']);
      assert.deepEqual(buildingSubs.map((entry) => entry.count), [1, 6]);
      assert.deepEqual(buildingSubs.map((entry) => entry.label), ['采集设施', '生产设施']);
      assert.equal(await ctx.page.locator('[data-testid="settings-panel"]').count(), 0, '切换大类不打开设置');
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').count(),
        0,
        '建筑全部已分类，不渲染未分类条目',
      );
      await selectSubcategory('采集设施');
      assert.deepEqual(await sidebarNames(), ['采矿机'], '采集设施下只有采矿机');
      assert.ok((await sidebarHeaderText()).includes('采集设施'));
      assert.ok(!(await sidebarHeaderText()).includes('建筑 / 采集设施'));
    });

    await check('枚举模式只列自定义类型「科技」，三个内置类型全部排除', async () => {
      await openEnumRail();
      assert.equal(await ctx.page.locator('.library-rail-categories[data-rail-mode="enum"]').count(), 1);
      assert.deepEqual(await railTypeNames(), ['科技']);
      for (const name of ctx.BUILTIN_TYPE_NAMES) {
        assert.ok(!(await railTypeNames()).includes(name), `枚举列表不应包含内置类型「${name}」`);
      }
      assert.equal(await ctx.page.locator('[data-testid="rail-enum-empty"]').count(), 0);
      assert.equal(await ctx.page.locator('[data-testid="rail-new-subcategory"]').count(), 0, '枚举模式不应有新建小类');
      assert.equal(await ctx.page.locator('[data-testid="rail-new-type"]').count(), 1);
      // 从资源库大类进入枚举时回退到第一个自定义类型。
      await waitForSidebarType('科技');

      // 收起后再点枚举：activeType 是自定义类型时保留选择。
      await ctx.page.locator('[data-testid="rail-back"]').click();
      await waitForRailCollapsed();
      await ctx.page.locator('[data-testid="rail-kind"][data-rail-kind="枚举"]').click();
      await ctx.page.locator('[data-testid="rail-new-type"]').waitFor({ timeout: 5000 });
      await waitForSidebarType('科技');
      assert.equal(
        await ctx.page.locator('[data-testid="rail-type"][data-enum-type="科技"]').getAttribute('aria-pressed'),
        'true',
        '重新打开枚举应保留之前选中的自定义类型',
      );
    });
  });

  await runSection(16, '小类新建、重命名、删除与添加预设', async () => {
    await check('新建小类自动选中空小类，添加物品自动归入该小类', async () => {
      await openTypeFromRail('物品');
      await ctx.page.locator('[data-testid="rail-new-subcategory"]').click();
      await waitFor(
        async () => (await railSubcategories()).some((entry) => entry.key === '新小类'),
        'Rail 出现新建的「新小类」',
      );
      await waitFor(async () => (await sidebarHeaderText()).includes('新小类'), '新建后自动选中空小类');
      assert.deepEqual(await sidebarNames(), [], '新小类下应没有元素');
      assert.ok((await ctx.page.locator('.sidebar-list-count').innerText()).includes('0 个'));
      assert.equal(await ctx.page.locator('[data-testid="sidebar-subcategory-edit"]').count(), 1);
      assert.equal(await ctx.page.locator('[data-testid="sidebar-subcategory-delete"]').count(), 1);

      ctx.vars.round3.subItemName = await addElementFromSidebar();
      assert.ok(ctx.vars.round3.subItemName.length > 0);
      await waitForFile(
        (file) => fieldValue(file, '物品', ctx.vars.round3.subItemName, '类型') === '新小类',
        '新元素的大类分类字段预设为当前小类',
      );
      assert.deepEqual(await sidebarNames(), [ctx.vars.round3.subItemName], '新元素应出现在当前小类列表');
      const created = (await railSubcategories()).find((entry) => entry.key === '新小类');
      assert.equal(created?.count, 1, '小类计数应为 1');
      const noneSub = (await railSubcategories()).find((entry) => entry.kind === 'none');
      assert.equal(noneSub, undefined, '自动归入真实小类的新元素不产生未分类条目');
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').count(),
        0,
        '没有未分类元素时不渲染未分类条目',
      );
      assert.equal(await ctx.page.locator('[data-testid="settings-panel"]').count(), 0, '新建小类与新增元素不自动打开设置');
    });

    await check('重命名小类：头部 / Rail / 元素分类值同步迁移', async () => {
      await selectSubcategory('新小类');
      await ctx.page.locator('[data-testid="sidebar-subcategory-edit"]').click();
      const input = ctx.page.locator('[data-testid="sidebar-subcategory-input"]');
      await input.waitFor({ timeout: 5000 });
      assert.equal(await input.inputValue(), '新小类');
      await input.fill('测试小类');
      await input.press('Enter');
      await waitFor(async () => (await sidebarHeaderText()).includes('测试小类'), '头部显示重命名后的小类');
      await waitFor(
        async () => (await railSubcategories()).some((entry) => entry.key === '测试小类'),
        'Rail 小类名更新',
      );
      await waitForFile(
        (file) => {
          const options = file.editor.schema['物品']?.fields?.find((field) => field.name === '类型')?.options ?? [];
          return options.includes('测试小类') && !options.includes('新小类');
        },
        '物品类型分类字段 options 随小类改名（不再有独立分类枚举类型）',
      );
      await waitForFile(
        (file) => fieldValue(file, '物品', ctx.vars.round3.subItemName, '类型') === '测试小类',
        '元素分类值随小类改名迁移',
      );
      assert.deepEqual(await sidebarNames(), [ctx.vars.round3.subItemName]);
    });

    await check('删除被引用小类被拒绝并提示；删除元素后空小类可删，不打开设置且不渲染未分类条目', async () => {
      await ctx.page.locator('[data-testid="sidebar-subcategory-delete"]').click();
      const toast = await waitToast('仍被', '被引用小类删除保护提示');
      assert.ok(toast.includes('引用'), `提示应说明引用，实际：${toast}`);
      assert.ok(
        (await railSubcategories()).some((entry) => entry.key === '测试小类'),
        '被引用的小类应保留',
      );
      await waitForFile(
        (file) => (file.editor.schema['物品']?.fields?.find((field) => field.name === '类型')?.options ?? []).includes('测试小类'),
        '被拒后小类仍存在',
      );

      await sidebarItem('物品', ctx.vars.round3.subItemName).locator('[data-testid="sidebar-delete"]').click();
      await waitForFile((file) => !file.types['物品']?.[ctx.vars.round3.subItemName], '删除被小类引用的元素');
      await ctx.page.locator('[data-testid="sidebar-subcategory-delete"]').click();
      await waitFor(
        async () => !(await railSubcategories()).some((entry) => entry.key === '测试小类'),
        '空小类被删除',
      );
      await waitForFile(
        (file) => !(file.editor.schema['物品']?.fields?.find((field) => field.name === '类型')?.options ?? []).includes('测试小类'),
        '空小类从分类字段 options 删除',
      );
      await waitFor(
        async () =>
          (await ctx.page.locator('[data-testid="sidebar"]').count()) === 1 &&
          (await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="测试小类"]').count()) === 0,
        '删除当前小类后 Sidebar 仍展开',
      );
      await ctx.page.waitForTimeout(250);
      assert.equal(await ctx.page.locator('[data-testid="settings-panel"]').count(), 0, '删除小类后不自动打开设置');
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').count(),
        0,
        '物品全部已分类，不渲染未分类条目',
      );
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][aria-pressed="true"]').count(),
        0,
        '删除当前小类后未分类条目不存在 → Rail 无高亮',
      );
      assert.equal(
        await ctx.page.locator('[data-testid="sidebar-subcategory"]').count(),
        0,
        '不按小类筛选时不显示小类头部',
      );
      assert.equal((await sidebarNames()).length, 9, 'Sidebar 不按小类筛选时展示物品全部 9 个元素');
      assert.deepEqual(
        (await railSubcategories()).map((entry) => entry.key),
        ['矿物', '金属', '零件', '产品'],
      );
    });
  });

}

if (isMain(import.meta.url)) await runSuiteModule(meta, run);
