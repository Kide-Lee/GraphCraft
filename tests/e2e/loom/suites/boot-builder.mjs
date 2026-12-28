// 由原 tests/loom-smoke.mjs 的真实段落迁移；只允许改 harness 接线 / 种子 / docs 截图目标，不改断言。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isMain, runSuiteModule } from '../harness.mjs';

export const meta = { id: 'boot-builder' };

async function settleFrames(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)));
      }),
  );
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
  await ctx.launchApp('首次启动');
  await ctx.waitForAppReady();
  const startWindow = await ctx.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return { content: win.getContentBounds(), maximized: win.isMaximized() };
  });
  const startViewport = await ctx.page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  console.log(`  · 启动窗口 ${startWindow.content.width}×${startWindow.content.height}，启动视口 ${startViewport.w}×${startViewport.h}`);
  await runSection(1, '首次启动与左栏入口', async () => {
    await check('Electron 窗口内容区为 1440×900', async () => {
      assert.deepEqual([startWindow.content.width, startWindow.content.height], [1440, 900]);
      assert.deepEqual([startViewport.w, startViewport.h], [1440, 900]);
    });
    await check('首次启动显示空白画布与空状态提示', async () => {
      assert.equal(await ctx.page.title(), '未命名工程 · GraphCraft');
      assert.equal(await ctx.page.locator('[data-testid="element-card"]').count(), 0);
      assert.equal(await ctx.page.locator('[data-testid="loom-table"]').count(), 0);
      assert.ok((await ctx.page.locator('.empty-state').count()) >= 1, '空状态提示应存在');
      assert.equal(await ctx.page.locator('.project-name-text').textContent(), '未命名工程');
    });
    await check('preload 暴露受限桌面接口、渲染层没有 Node 权限，窗口控制齐全', async () => {
      assert.equal(await ctx.page.evaluate(() => typeof window.graphCraft?.files?.pickFile), 'function');
      assert.equal(await ctx.page.evaluate(() => typeof window.graphCraft?.openProject), 'function');
      assert.equal(await ctx.page.evaluate(() => typeof window.require), 'undefined');
      assert.equal(await ctx.page.evaluate(() => typeof window.process), 'undefined');
      const labels = await ctx.page
        .locator('.window-controls .window-control')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute('aria-label')));
      assert.deepEqual(labels, ['最小化', '最大化', '关闭']);
    });
    await check('左侧常驻按钮为 物品 / 配方 / 建筑 / 枚举 四个', async () => {
      const rail = ctx.page.locator('.library-rail');
      assert.equal(await rail.count(), 1);
      const buttons = await rail.locator('[data-testid="rail-kind"]').evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-rail-kind')),
      );
      assert.deepEqual(buttons, ['物品', '配方', '建筑', '枚举']);
    });
    await check('空白工程点「枚举」展开：不列三个内置类型，且不再显示多余的列表空提示', async () => {
      await openEnumRail();
      assert.equal(
        await ctx.page.locator('.library-rail-categories[data-rail-mode="enum"]').count(),
        1,
        '枚举展开态应带 data-rail-mode="enum"',
      );
      const types = await ctx.page
        .locator('[data-testid="rail-type"]')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-enum-type')));
      assert.deepEqual(types, [], '空白工程枚举列表不应列出内置类型');
      assert.equal(await ctx.page.locator('[data-testid="rail-enum-empty"]').count(), 0, '不应再渲染空列表提示');
      assert.equal(await ctx.page.locator('.rail-empty-hint').count(), 0, '不应残留列表空提示元素');
      assert.equal(await ctx.page.locator('[data-testid="rail-new-type"]').count(), 1);
      assert.equal(await ctx.page.locator('[data-testid="rail-back"]').count(), 1);
      assert.equal(await ctx.page.locator('[data-testid="sidebar"]').count(), 0, '没有自定义类型时 Sidebar 不应出现');
    });

    await check('空白工程打开物品：不自动打开设置、无小类条目、Sidebar 空态；新增未分类元素后出现未分类条目', async () => {
      await openTypeFromRail('物品');
      await waitForSidebarType('物品');
      assert.equal(await ctx.page.locator('[data-testid="settings-panel"]').count(), 0, '打开空物品不再自动打开设置');
      assert.equal(await ctx.page.locator('.library-rail-categories[data-rail-mode="resource"]').count(), 1);
      const subcategories = await railSubcategories();
      assert.deepEqual(subcategories, [], '空物品没有任何小类条目（无未分类元素时不渲染未分类条目）');
      assert.equal(await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="all"]').count(), 0, '不再有旧「全部」项');
      assert.equal(await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="config"]').count(), 0, '不再有配置伪类');
      assert.equal(await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__all__"]').count(), 0);
      assert.equal(await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').count(), 0);
      assert.equal(await ctx.page.locator('[data-testid="rail-new-subcategory"]').count(), 1);
      assert.equal(await ctx.page.locator('[data-testid="rail-type"]').count(), 0, '资源库模式不应显示枚举 rail-type');
      assert.equal(await ctx.page.locator('[data-testid="rail-kind"]').count(), 0, '展开态常驻按钮被分类列表替换');
      assert.equal(await ctx.page.locator('[data-testid="sidebar"]').count(), 1, 'Sidebar 直接展开');
      assert.equal(await ctx.page.locator('[data-testid="sidebar-subcategory"]').count(), 0, '不按小类筛选时不显示小类头部');
      assert.ok((await sidebarHeaderText()).includes('物品'), `侧栏头部显示类型名，实际：${await sidebarHeaderText()}`);
      assert.ok(!(await sidebarHeaderText()).includes(' / '), '侧栏头部不再重复类型名 / 小类前缀');
      assert.ok((await sidebarHeaderText()).includes('0 个'), '空态计数 0');
      assert.equal(await ctx.page.locator('[data-testid="sidebar-item"]').count(), 0, '空物品不显示任何元素');
      assert.equal(
        (await ctx.page.locator('.sidebar-empty strong').innerText()).trim(),
        '还没有元素',
        '空列表恢复「还没有元素」空态提示',
      );

      // 在空物品下新增元素：未分类条目出现，未分类视图下新增保持未分类，条目不可重命名 / 删除。
      const created = await addElementFromSidebar();
      assert.ok(created.length > 0);
      await waitFor(
        async () =>
          (await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').count()) === 1,
        '新增未分类元素后出现未分类条目',
      );
      const subs = await railSubcategories();
      assert.deepEqual(
        subs.map((entry) => [entry.key, entry.kind, entry.label, entry.count]),
        [['__none__', 'none', '未分类', 1]],
      );
      // 无未分类条目时选中态已解析为 null：若未自动高亮则点未分类条目选中。
      if (
        (await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').getAttribute('aria-pressed')) !==
        'true'
      ) {
        await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').click();
      }
      await waitFor(async () => (await sidebarHeaderText()).includes('未分类'), '选中未分类后侧栏头部显示「未分类」');
      assert.equal(
        await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').getAttribute('aria-pressed'),
        'true',
        '未分类条目出现后高亮',
      );
      assert.equal(await ctx.page.locator('[data-testid="sidebar-subcategory-edit"]').count(), 0, '未分类不可重命名');
      assert.equal(await ctx.page.locator('[data-testid="sidebar-subcategory-delete"]').count(), 0, '未分类不可删除');
      assert.ok((await sidebarHeaderText()).includes('未分类'), `侧栏头部显示「未分类」，实际：${await sidebarHeaderText()}`);
      assert.ok((await sidebarHeaderText()).includes('1 个'), '未分类计数 1');
      await ctx.page.waitForTimeout(250);
      assert.equal(await ctx.page.locator('[data-testid="settings-panel"]').count(), 0, '新增后不自动打开设置');

      // 删除这个未分类元素，恢复空白物品，供后续段落按原顺序创建三个元素。
      await ctx.page
        .locator(`[data-testid="sidebar-item"][data-element-name="${created}"] [data-testid="sidebar-delete"]`)
        .click();
      await waitForFile(
        (file) => !file.types['物品']?.[created],
        '删除临时未分类元素后物品恢复空白',
      );
      await waitFor(
        async () =>
          (await ctx.page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').count()) === 0,
        '删除最后一个未分类元素后未分类条目消失',
      );
      assert.deepEqual(await railSubcategories(), [], '空白物品重新没有任何小类条目');
      assert.equal(await ctx.page.locator('[data-testid="sidebar-item"]').count(), 0, '空白物品不显示任何元素');
      assert.equal(await ctx.page.locator('[data-testid="settings-panel"]').count(), 0, '删除后不自动打开设置');
    });
  });

  await runSection(2, '准备内置物品元素', async () => {
    await check('打开物品左栏并按顺序创建 / 重命名 3 个元素', async () => {
      await openTypeFromRail('物品');
      for (const name of ['铁矿石', '铜矿石', '木材']) {
        const created = await addElementFromSidebar();
        assert.ok(created.length > 0);
        await renameSelectedElement(name);
        await waitForFile(
          (file) => Boolean(file.types['物品']?.[name]),
          `物品「${name}」自动保存`,
        );
      }
      assert.deepEqual(Object.keys((await storedFile()).types['物品']), ['铁矿石', '铜矿石', '木材']);
    });
  });

  await runSection(3, '齿轮设置：新建枚举类型与 8 种字段', async () => {
    await check('侧栏齿轮按钮存在且靠右，点击打开设置', async () => {
      await openTypeFromRail('物品');
      const headBox = await ctx.page.locator('.sidebar-list-head').boundingBox();
      const gear = ctx.page.locator('[data-testid="sidebar-settings"]');
      assert.equal(await gear.count(), 1);
      const gearBox = await gear.boundingBox();
      assert.ok(headBox && gearBox, '侧栏头与齿轮应可见');
      await gear.click();
      await ctx.page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
      assert.equal(await ctx.page.locator('.modal-backdrop').count(), 0, '设置面板不应再使用独立窗口');
      const panelBox = await ctx.page.locator('[data-testid="settings-panel"]').boundingBox();
      assert.ok(panelBox && panelBox.x < 400, '设置面板应停在左栏位置');
      assert.ok(gearBox.x + gearBox.width > headBox.x + headBox.width * 0.75, '齿轮应位于侧栏头右侧');
      const gap = headBox.x + headBox.width - (gearBox.x + gearBox.width);
      assert.ok(gap >= 0 && gap <= 24, `齿轮右边距侧栏头右边应不超过 24px（实际 ${gap.toFixed(1)}px）`);
    });

    await check('新建枚举类型并添加 8 种字段、配置 cardFields', async () => {
      // 上一条检查打开的是当前类型「物品」的编辑面板；先关闭，再从 Rail 的「新建枚举类型」进入创建模式。
      await ctx.page.locator('[data-testid="settings-cancel"]').click();
      await ctx.page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });
      // 资源库大类的展开态没有「新建类型」，先回到枚举列表。
      await openEnumRail();
      assert.equal(
        await ctx.page.locator('[data-testid="rail-new-subcategory"]').count(),
        0,
        '枚举模式不应出现「新建小类」',
      );
      await ctx.page.locator('[data-testid="rail-new-type"]').click();
      await ctx.page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
      assert.equal(await ctx.page.locator('[data-testid="settings-name"]').isDisabled(), false);
      const dialog = ctx.page.locator('[data-testid="settings-panel"]');
      await ctx.page.locator('[data-testid="settings-name"]').fill('测试枚举');

      await addFieldInSettings('整数', 'integer');
      await fillSettingsNumber('整数', 'config-integer-min', 0);
      await fillSettingsNumber('整数', 'config-integer-max', 20);
      await fillSettingsNumber('整数', 'config-integer-default', 3);

      await addFieldInSettings('小数', 'decimal');
      await fillSettingsNumber('小数', 'config-decimal-min', 0);
      await fillSettingsNumber('小数', 'config-decimal-max', 100);
      await fillSettingsNumber('小数', 'config-decimal-slider-left', 0);
      await fillSettingsNumber('小数', 'config-decimal-slider-right', 20);
      await fillSettingsNumber('小数', 'config-decimal-default', 10);
      const decimalRow = settingsFieldRow('小数');
      for (let expectedTicks = 1; expectedTicks <= 3; expectedTicks += 1) {
        await decimalRow.locator('[data-testid="tick-add"]').click();
        await waitFor(
          async () => (await decimalRow.locator('[data-testid="tick-input"]').count()) === expectedTicks,
          `小数刻度输入框增加到 ${expectedTicks} 个`,
          5000,
        );
      }
      const tickInputs = decimalRow.locator('[data-testid="tick-input"]');
      assert.equal(await tickInputs.count(), 3);
      for (let index = 0; index < 3; index += 1) {
        await tickInputs.nth(index).fill(String([5, 10, 15][index]));
      }
      const snapSwitch = decimalRow.locator('[data-testid="config-decimal-snap"]');
      if ((await snapSwitch.getAttribute('aria-checked')) !== 'true') await snapSwitch.click();

      await addFieldInSettings('长文本', 'string');
      const stringRow = settingsFieldRow('长文本');
      await stringRow.locator('[data-testid="config-string-long"]').click();
      await fillSettingsNumber('长文本', 'config-string-maxlength', 80);

      await addFieldInSettings('开关', 'boolean');

      await addFieldInSettings('目标', 'enum');
      const enumRow = settingsFieldRow('目标');
      await enumRow.locator('[data-testid="config-enum-target"]').selectOption('物品');
      await enumRow.locator('[data-testid="config-enum-default"]').selectOption('铁矿石');

      await addFieldInSettings('文件', 'file');
      const fileRow = settingsFieldRow('文件');
      await fileRow.locator('[data-testid="config-file-root-custom"]').click();
      await fileRow.locator('[data-testid="config-file-pick-dir"]').waitFor({ state: 'visible', timeout: 5000 });
      await fileRow.locator('[data-testid="config-file-pick-dir"]').click();
      await waitFor(async () => (await fileRow.locator('[data-testid="config-file-root-path"]').inputValue()).includes('loom-smoke'), '目录选择器写入根目录');
      await fileRow.locator('[data-testid="config-file-ext-input"]').fill('.png');
      await fileRow.locator('[data-testid="config-file-ext-add"]').click();
      await fileRow.locator('[data-testid="config-file-default"]').fill('art/icon.png');

      await addFieldInSettings('数组', 'array');
      await addFieldInSettings('字典', 'dict');
      const dictRow = settingsFieldRow('字典');
      await dictRow.locator('[data-testid="config-dict-key-enum"]').click();
      await dictRow.locator('[data-testid="config-dict-key-enum-target"]').waitFor({ state: 'visible', timeout: 5000 });
      await dictRow.locator('[data-testid="config-dict-key-enum-target"]').selectOption('物品');
      const override = dictRow.locator('[data-testid="dict-override-toggle"][data-key="铁矿石"]');
      await override.check();
      await dictRow.locator('[data-testid="dict-override-type"][data-key="铁矿石"]').waitFor({ state: 'visible', timeout: 5000 });
      await dictRow.locator('[data-testid="dict-override-type"][data-key="铁矿石"]').selectOption('string');

      // 收起所有字段，截一张左栏字段面板；卡片显示字段改由字段行内的开关设置。
      const expanded = ctx.page.locator('[data-testid="field-expand"][aria-expanded="true"]');
      let expandedCount = await expanded.count();
      while (expandedCount > 0) {
        await expanded.first().click();
        await waitFor(
          async () => (await expanded.count()) < expandedCount,
          `折叠字段后展开字段数量从 ${expandedCount} 减少`,
          5000,
        );
        expandedCount = await expanded.count();
      }
      await ctx.page.evaluate(() => {
        const body = document.querySelector('.loom-settings-body');
        if (body) body.scrollTop = 0;
      });
      await ctx.page.waitForFunction(
        () => {
          const body = document.querySelector('.loom-settings-body');
          return !body || body.scrollTop === 0;
        },
        null,
        { timeout: 5000 },
      );
      await settleFrames(ctx.page);
      await waitForAnimationsFinished(ctx.page, '[data-testid="settings-panel"]', 5000);
      await settleFrames(ctx.page);
      await takeScreenshot('31-v2-enum-settings.png', ctx.tempRoot);

      // 类型页签里旧的「卡片显示字段」勾选列表 / 上移按钮应彻底消失。
      await ctx.page.locator('[data-testid="settings-tab-type"]').click();
      assert.equal(
        await ctx.page.locator('[data-testid="settings-card-field"]').count(),
        0,
        '旧「卡片显示字段」勾选列表已移除',
      );
      assert.equal(
        await ctx.page.locator('[data-testid="card-field-move-up"]').count(),
        0,
        '旧卡片字段上移按钮已移除',
      );
      // 新的开关在字段行内；卡片字段顺序继承右栏字段顺序，所以故意逆序点击，
      // 断言选中状态与点击顺序无关、保存顺序由字段列表决定。
      await ctx.page.locator('[data-testid="settings-tab-fields"]').click();
      for (const name of ['目标', '整数', '开关']) {
        await ctx.page.locator(`[data-testid="field-card-toggle"][data-field-name="${name}"]`).click();
      }
      await waitFor(
        async () =>
          await ctx.page.evaluate(() =>
            ['整数', '开关', '目标'].every(
              (name) =>
                document
                  .querySelector(`[data-testid="field-card-toggle"][data-field-name="${name}"]`)
                  ?.getAttribute('aria-pressed') === 'true',
            ),
          ),
        '整数 / 开关 / 目标 都切换为「显示在卡片上」',
        5000,
      );
      assert.equal(
        await ctx.page.locator('[data-testid="field-card-toggle"][aria-pressed="true"]').count(),
        3,
        '只有这三个字段在卡片上显示',
      );

      await ctx.page.locator('[data-testid="settings-save"]').click();
      await dialog.waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(await ctx.page.locator('[data-testid="sidebar"]').getAttribute('data-current-type'), '测试枚举');
    });

    await check('设置保存后的 schema 与 cardFields 正确', async () => {
      await waitForFile((file) => Boolean(file.types['测试枚举']), '自定义枚举类型保存');
      const file = await storedFile();
      assert.deepEqual(Object.keys(file.types), ['物品', '配方', '建筑', '测试枚举']);
      const schema = file.editor.schema['测试枚举'];
      assert.equal(Object.prototype.hasOwnProperty.call(schema, 'card'), false, '新格式不再写内禀 card');
      assert.equal(
        file.editor.sheets.some((sheet) => sheet.hiddenTypes?.includes('测试枚举')),
        false,
        '新建类型默认在当前页显示',
      );
      // 勾选顺序是「目标 / 整数 / 开关」，保存时按右栏字段顺序归一化，所以这里是字段列表里的相对顺序。
      assert.deepEqual(schema.cardFields, ['整数', '开关', '目标']);
      assert.deepEqual(
        schema.fields.map((field) => [field.name, field.type]),
        [
          ['整数', 'integer'],
          ['小数', 'decimal'],
          ['长文本', 'string'],
          ['开关', 'boolean'],
          ['目标', 'enum'],
          ['文件', 'file'],
          ['数组', 'array'],
          ['字典', 'dict'],
        ],
      );
      const decimal = schema.fields.find((field) => field.name === '小数');
      assert.deepEqual(decimal.ticks, [5, 10, 15]);
      assert.equal(decimal.snapToTicks, true);
      const fileSpec = schema.fields.find((field) => field.name === '文件');
      assert.equal(fileSpec.rootMode, 'custom');
      assert.ok(String(fileSpec.rootPath).includes('loom-smoke'));
      assert.deepEqual(fileSpec.allowedExtensions, ['.png']);
      const dict = schema.fields.find((field) => field.name === '字典');
      assert.equal(dict.key.kind, 'enum');
      assert.equal(dict.key.enumType, '物品');
      assert.equal(dict.valueByKey['铁矿石'].type, 'string');
    });
  });

  await ctx.captureFixture('after-03-schema.json');
}

if (isMain(import.meta.url)) await runSuiteModule(meta, run);
