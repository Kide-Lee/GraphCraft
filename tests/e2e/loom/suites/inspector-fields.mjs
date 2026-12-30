// 由原 tests/loom-smoke.mjs 的真实段落迁移；只允许改 harness 接线 / 种子 / docs 截图目标，不改断言。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isMain, runSuiteModule } from '../harness.mjs';

export const meta = { id: 'inspector-fields' };

export async function run(ctx) {
  const { check, runSection, waitFor, storedRecord, storedFile, waitForFile, fieldValue, launchEnv, installDialogStub, setDialogPaths, getDialogCalls, logProcess, launchApp, closeApp, card, sidebarItem, inspectorField, settingsFieldRow, sheetTab, currentSheetName, sheetTabLocator, switchSheet, sheetFromFile, tableFromFile, waitToast, loadExampleProject, waitForAppReady, railIsExpanded, currentRailMode, waitForRailCollapsed, waitForSidebarType, openEnumRail, openTypeFromRail, collapseSidebar, selectedElementName, addElementFromSidebar, createNamedElement, renameSelectedElement, selectSidebarElement, toggleSidebarVisibility, clickCanvasBlank, dragBox, moveDecimalSlider, rightDrag, takeScreenshot, openEnumTypeFromRail, railTypeNames, railSubcategories, selectSubcategory, sidebarHeaderText, selectRailTypeByKind, findBlankPoint, closeCreateMenuIfOpen, openCreateMenuAtBlank, rightClickCreateCard, rightClickCreateTable, clickTableCorner, shiftClickCard, dragTableCorner, sidebarNames, openProjectFromDialog, readTableMetrics, addFieldInSettings, fillSettingsNumber, sleep } = ctx;
  ctx.vars.customElementName = '';
  ctx.vars.dragSheetName = '';
  ctx.vars.round3 = {};
  const nextFrame = () =>
    ctx.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => resolve())));
  const settleFrames = async () => {
    await nextFrame();
    await nextFrame();
  };
  // 等目标子树里所有有限动画（CSS transition / animation）跑完；无限循环动画不影响等待。
  // 先过两帧确保刚触发的过渡已经开始，避免在旧渲染上提前通过。
  const animationsSettled = async (target, description, timeoutMs = 5000) => {
    await settleFrames();
    await waitFor(
      () =>
        target.evaluate((element) => {
          const animations = element.getAnimations({ subtree: true });
          return animations.every((animation) => {
            if (animation.playState !== 'running') return true;
            const timing = animation.effect?.getComputedTiming?.();
            return Boolean(timing) && timing.iterations === Infinity;
          });
        }),
      description,
      timeoutMs,
    );
    await settleFrames();
  };
  await ctx.launchApp('种子启动');
  await ctx.waitForAppReady();
  const seedPath = ctx.materializeFixture('after-03-schema.json');
  await ctx.openProjectFromDialog(seedPath, '打开 after-03-schema 种子副本');
  await runSection(4, '检查器：8 种字段控件真实交互', async () => {
    await check('添加元素默认隐藏（不出现在画布），点击眼睛后显示', async () => {
      await openTypeFromRail('测试枚举');
      ctx.vars.customElementName = await addElementFromSidebar();
      assert.ok(ctx.vars.customElementName.length > 0);
      assert.equal(await ctx.page.locator('[data-testid="element-card"]').count(), 0, '新建元素默认不显示在画布');
      const item = sidebarItem('测试枚举', ctx.vars.customElementName);
      assert.ok((await item.getAttribute('class')).includes('is-hidden'), '侧栏应标记未显示');
      await toggleSidebarVisibility('测试枚举', ctx.vars.customElementName);
      await card('测试枚举', ctx.vars.customElementName).waitFor({ timeout: 5000 });
    });

    await check('检查器按 schema 顺序渲染 8 个字段', async () => {
      assert.equal(await ctx.page.locator('[data-testid="inspector"]').count(), 1);
      const fields = await ctx.page.locator('[data-testid="inspector-field"]').evaluateAll((elements) =>
        elements.map((element) => [element.getAttribute('data-field-name'), element.getAttribute('data-field-type')]),
      );
      assert.deepEqual(fields, [
        ['整数', 'integer'],
        ['小数', 'decimal'],
        ['长文本', 'string'],
        ['开关', 'boolean'],
        ['目标', 'enum'],
        ['文件', 'file'],
        ['数组', 'array'],
        ['字典', 'dict'],
      ]);
    });

    await check('整数步进器 + / - 生效并写入数据', async () => {
      const field = inspectorField('整数');
      const input = field.locator('[data-testid="field-integer"]');
      assert.equal(await input.inputValue(), '3');
      await field.locator('[data-testid="field-integer-up"]').click();
      await field.locator('[data-testid="field-integer-up"]').click();
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', ctx.vars.customElementName, '整数') === 5,
        '整数步进到 5',
      );
      assert.equal(await input.inputValue(), '5');
      await field.locator('[data-testid="field-integer-down"]').click();
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', ctx.vars.customElementName, '整数') === 4,
        '整数步进回到 4',
      );
    });

    await check('小数滑动条：死区内吸附、死区外保留，数字输入不吸附且可超滑动条范围', async () => {
      const field = inspectorField('小数');
      assert.equal(await field.locator('.loom-slider-tick').count(), 3);
      const slider = field.locator('[data-testid="field-decimal-slider"]');
      // 0..20 → 死区半径 2：13 在 15 的 ±2 内 → 15；8 在 10 的 ±2 边界 → 10。
      await moveDecimalSlider(slider, 13);
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', ctx.vars.customElementName, '小数') === 15,
        '小数吸附到刻度 15',
      );
      await moveDecimalSlider(slider, 8);
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', ctx.vars.customElementName, '小数') === 10,
        '小数吸附到刻度 10（死区边界）',
      );
      // 7.5 / 12.5 / 0 / 20 都在所有刻度死区之外（距离 > 2），保持拖动值。
      for (const value of [7.5, 12.5, 0, 20]) {
        await moveDecimalSlider(slider, value);
        await waitForFile(
          (file) => fieldValue(file, '测试枚举', ctx.vars.customElementName, '小数') === value,
          `死区外拖动值 ${value} 不被吸附`,
        );
      }
      const input = field.locator('[data-testid="field-decimal-input"]');
      await input.fill('13');
      await input.press('Enter');
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', ctx.vars.customElementName, '小数') === 13,
        '数字输入 13 不吸附到 15',
      );
      await input.fill('50');
      await input.press('Enter');
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', ctx.vars.customElementName, '小数') === 50,
        '小数数字输入到 50',
      );
      assert.equal(await slider.inputValue(), '20', '滑块应饱和在右端点 20');
    });

    await check('长文本 textarea 写入生效（字数计数展示已移除）', async () => {
      const field = inspectorField('长文本');
      const text = '这一段是用于验证长文本字段的多行说明。';
      const textarea = field.locator('[data-testid="field-string"]');
      await textarea.fill(text);
      await textarea.blur();
      await waitForFile(
        (file) => {
          const value = fieldValue(file, '测试枚举', ctx.vars.customElementName, '长文本');
          // 文本字段值按多语言映射保存（zh-CN / en-US）。
          return value && typeof value === 'object' ? value['zh-CN'] === text : value === text;
        },
        '长文本写入',
      );
      assert.equal(await field.locator('.loom-char-count').count(), 0, '字数计数展示已移除');
    });

    await check('布尔开关点击即写入', async () => {
      const field = inspectorField('开关');
      const toggle = field.locator('[data-testid="field-switch"]');
      assert.equal(await toggle.getAttribute('aria-checked'), 'false');
      await toggle.click();
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', ctx.vars.customElementName, '开关') === true,
        '布尔开关写入 true',
      );
      assert.equal(await toggle.getAttribute('aria-checked'), 'true');
    });

    await check('枚举字段自动扩展目标元素并可查看卡片', async () => {
      const field = inspectorField('目标');
      assert.equal(await field.locator('[data-testid="field-reveal"]').count(), 1);
      const input = field.locator('[data-testid="field-enum-input"]');
      assert.equal(await input.inputValue(), '铁矿石');
      await input.fill('新物品X');
      await input.press('Enter');
      await waitForFile(
        (file) => Boolean(file.types['物品']?.['新物品X']) && fieldValue(file, '测试枚举', ctx.vars.customElementName, '目标') === '新物品X',
        '枚举自动扩展创建物品「新物品X」',
      );
      await field.locator('[data-testid="field-reveal"]').click();
      await waitFor(async () => (await selectedElementName()) === '新物品X', '查看卡片定位到目标元素');
      await card('物品', '新物品X').waitFor({ timeout: 5000 });
      // 回到自定义元素继续测文件 / 数组 / 字典。
      await openTypeFromRail('测试枚举');
      await selectSidebarElement('测试枚举', ctx.vars.customElementName);
    });

    await check('文件地址：存在性提示、反斜杠归一、选择器相对路径、打开目录按钮', async () => {
      const field = inspectorField('文件');
      await waitFor(async () => (await field.locator('[data-testid="field-file-status"]').innerText()).includes('文件存在'), '文件存在提示');
      assert.equal(await field.locator('[data-testid="field-file-input"]').inputValue(), 'art/icon.png');
      await field.locator('[data-testid="field-file-input"]').fill('art\\missing.png');
      await field.locator('[data-testid="field-file-input"]').press('Enter');
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', ctx.vars.customElementName, '文件') === 'art/missing.png',
        '反斜杠路径保存为正斜杠',
      );
      await waitFor(async () => (await field.locator('[data-testid="field-file-status"]').innerText()).includes('文件不存在'), '文件不存在提示');
      await field.locator('[data-testid="field-file-pick"]').click();
      await waitForFile(
        (file) => fieldValue(file, '测试枚举', ctx.vars.customElementName, '文件') === 'chosen.png',
        '文件选择器写入相对根目录的路径',
      );
      await waitFor(async () => (await field.locator('[data-testid="field-file-status"]').innerText()).includes('文件存在'), '选择后文件存在提示');
      const reveal = field.locator('[data-testid="field-file-reveal"]');
      assert.equal(await reveal.count(), 1);
      assert.equal(await reveal.isDisabled(), false);
    });

    await check('数组字段添加两项并能拖拽排序', async () => {
      const field = inspectorField('数组');
      await field.locator('[data-testid="field-array-add"]').click();
      await field.locator('[data-testid="field-array-add"]').click();
      await waitFor(async () => (await field.locator('[data-testid="field-row"]').count()) === 2, '数组出现两行');
      const first = field.locator('[data-testid="field-array-item-0"]');
      const second = field.locator('[data-testid="field-array-item-1"]');
      await first.fill('7');
      await first.press('Enter');
      await second.fill('3');
      await second.press('Enter');
      await waitForFile((file) => JSON.stringify(fieldValue(file, '测试枚举', ctx.vars.customElementName, '数组')) === JSON.stringify([7, 3]), '数组写入 [7,3]');
      const row0 = field.locator('[data-testid="field-row"]').nth(0);
      const row1 = field.locator('[data-testid="field-row"]').nth(1);
      const box1 = await row1.boundingBox();
      const box0 = await row0.boundingBox();
      await ctx.page.mouse.move(box1.x + 10, box1.y + box1.height / 2);
      await ctx.page.mouse.down();
      await ctx.page.mouse.move(box1.x + 10, box0.y + 3, { steps: 8 });
      await ctx.page.mouse.up();
      await waitFor(
        async () => {
          const values = await Promise.all([
            field.locator('[data-testid="field-array-item-0"]').inputValue(),
            field.locator('[data-testid="field-array-item-1"]').inputValue(),
          ]);
          return JSON.stringify(values) === JSON.stringify(['3', '7']);
        },
        '数组拖拽后 DOM 行顺序为 [3,7]',
        5000,
      );
      await waitForFile((file) => JSON.stringify(fieldValue(file, '测试枚举', ctx.vars.customElementName, '数组')) === JSON.stringify([3, 7]), '数组拖拽排序为 [3,7]');
    });

    await check('字典字段：枚举键、按键覆盖值类型、添加与拖拽排序', async () => {
      const field = inspectorField('字典');
      await field.locator('[data-testid="field-dict-add"]').click();
      const pendingKey = field.locator('[data-testid="field-dict-new-key-input"]');
      await pendingKey.waitFor({ timeout: 3000 });
      await pendingKey.fill('铁矿石');
      await pendingKey.press('Enter');
      await waitForFile(
        (file) => Object.prototype.hasOwnProperty.call(fieldValue(file, '测试枚举', ctx.vars.customElementName, '字典') ?? {}, '铁矿石'),
        '字典添加枚举键 铁矿石',
      );
      // 铁矿石被配置了 string 覆盖类型，值控件应是文本输入。
      const stringValue = field.locator('[data-testid="field-dict-value-0"]');
      assert.equal(await stringValue.getAttribute('type'), 'text');
      await stringValue.fill('备注文字');
      await stringValue.press('Enter');

      await field.locator('[data-testid="field-dict-add"]').click();
      const pendingKey2 = field.locator('[data-testid="field-dict-new-key-input"]');
      await pendingKey2.waitFor({ timeout: 3000 });
      await pendingKey2.fill('铜矿石');
      await pendingKey2.press('Enter');
      await waitFor(async () => (await field.locator('[data-testid="field-row"]').count()) === 2, '字典出现两行');
      const intValue = field.locator('[data-testid="field-dict-value-1"]');
      await intValue.fill('4');
      await intValue.press('Enter');
      await waitForFile(
        (file) => {
          const dict = fieldValue(file, '测试枚举', ctx.vars.customElementName, '字典');
          return dict?.['铁矿石'] === '备注文字' && dict?.['铜矿石'] === 4;
        },
        '字典值按 valueByKey 使用不同类型',
      );

      const row0 = field.locator('[data-testid="field-row"]').nth(0);
      const row1 = field.locator('[data-testid="field-row"]').nth(1);
      // 字典在检查器底部，第二行可能落在窗口外（实测 y=899、高 46、窗口 900）。
      // scrollIntoViewIfNeeded 会认为「已部分可见」而不滚动，而应用是 overflow:hidden
      // 的全屏布局，文档本身也滚不动——必须滚动最近的溢出容器（检查器面板主体）。
      await row1.evaluate((el) => {
        let node = el.parentElement;
        while (node && node !== document.body) {
          const style = getComputedStyle(node);
          if (/(auto|scroll)/.test(style.overflowY)) {
            const elRect = el.getBoundingClientRect();
            const nodeRect = node.getBoundingClientRect();
            node.scrollTop += elRect.top + elRect.height / 2 - (nodeRect.top + node.clientHeight / 2);
            return;
          }
          node = node.parentElement;
        }
      });
      await waitFor(
        async () => {
          const [firstBox, secondBox] = await Promise.all([row0.boundingBox(), row1.boundingBox()]);
          const viewportHeight = await ctx.page.evaluate(() => window.innerHeight);
          return Boolean(
            firstBox && secondBox && secondBox.y + secondBox.height <= viewportHeight && firstBox.y >= 0,
          );
        },
        '字典两行滚动到视口内',
        5000,
      );
      await settleFrames();
      const box0 = await row0.boundingBox();
      const box1 = await row1.boundingBox();
      const viewportHeight = await ctx.page.evaluate(() => window.innerHeight);
      assert.ok(
        box0 && box1 && box1.y + box1.height <= viewportHeight && box0.y >= 0,
        `两行都应滚动到视口内（viewport=${viewportHeight}，row0=${JSON.stringify(box0)}，row1=${JSON.stringify(box1)}）`,
      );
      await ctx.page.mouse.move(box1.x + 8, box1.y + box1.height / 2);
      await ctx.page.mouse.down();
      await ctx.page.mouse.move(box1.x + 8, box0.y + 3, { steps: 8 });
      await ctx.page.mouse.up();
      await waitFor(
        async () => {
          const [firstKey, secondKey] = await Promise.all([
            field.locator('[data-testid="field-dict-key-0-input"]').inputValue(),
            field.locator('[data-testid="field-dict-key-1-input"]').inputValue(),
          ]);
          return firstKey === '铜矿石' && secondKey === '铁矿石';
        },
        '字典拖拽后 DOM 行键顺序为 [铜矿石, 铁矿石]',
        5000,
      );
      try {
        await waitForFile(
          (file) => JSON.stringify(Object.keys(fieldValue(file, '测试枚举', ctx.vars.customElementName, '字典'))) === JSON.stringify(['铜矿石', '铁矿石']),
          '字典拖拽排序改变键顺序',
        );
      } catch (error) {
        const file = await storedFile();
        const keys = Object.keys(fieldValue(file, '测试枚举', ctx.vars.customElementName, '字典') ?? {});
        const rows = await field.locator('[data-testid="field-row"]').evaluateAll((nodes) =>
          nodes.map((node) => (node.textContent ?? '').replace(/\s+/g, ' ').trim()),
        );
        const boxes = await field.locator('[data-testid="field-row"]').evaluateAll((nodes) =>
          nodes.map((node) => {
            const r = node.getBoundingClientRect();
            return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
          }),
        );
        throw new Error(
          `${error.message}\n  文件键序=${JSON.stringify(keys)}（期望 ["铜矿石","铁矿石"]）\n` +
            `  UI 行=${JSON.stringify(rows)}\n  行框=${JSON.stringify(boxes)}`,
        );
      }
      // 检查器里也应保持排序后的值类型。
      assert.equal(await field.locator('[data-testid="field-dict-value-0"]').inputValue(), '4');
      assert.equal(await field.locator('[data-testid="field-dict-value-1"]').inputValue(), '备注文字');
    });
  });

  await runSection(5, '自定义卡片、创建菜单与自定义表格', async () => {
    await check('卡片按 cardFields 显示字段，且顺序正确', async () => {
      const target = card('测试枚举', ctx.vars.customElementName);
      await target.waitFor({ timeout: 5000 });
      const cardFields = await target.locator('.loom-el-field-name').evaluateAll((elements) =>
        elements.map((element) => element.textContent),
      );
      assert.deepEqual(cardFields, ['整数', '开关', '目标']);
    });

    await check('右键画布空白弹出创建菜单，新建卡片出现在右键附近并打开检查器', async () => {
      await collapseSidebar();
      await ctx.page.locator('[data-testid="sidebar"]').waitFor({ state: 'detached', timeout: 5000 });
      await settleFrames();
      // 先验证双击空白不再打开创建菜单。
      const dblPoint = await findBlankPoint({ x: 420, y: 560 });
      await ctx.page.mouse.dblclick(dblPoint.x, dblPoint.y, { delay: 60 });
      await ctx.page.waitForTimeout(260);
      assert.equal(await ctx.page.locator('[data-testid="create-menu"]').count(), 0, '双击空白不应打开创建菜单');

      const point = await openCreateMenuAtBlank({ x: 420, y: 560 });
      // 二级菜单：先展开「插入卡片」读取卡片类型选项。
      await ctx.openCreateSubmenu('card');
      const cardOptions = await ctx.page
        .locator('[data-testid="create-card-option"]:visible')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-create-type')));
      assert.ok(cardOptions.includes('测试枚举'));
      // 再展开「插入表格」读取全部类型选项。
      await ctx.openCreateSubmenu('table');
      const tableOptions = await ctx.page
        .locator('[data-testid="create-table-option"]:visible')
        .evaluateAll((elements) => elements.map((element) => element.getAttribute('data-create-type')));
      assert.deepEqual(tableOptions.slice().sort(), ['物品', '配方', '建筑', '测试枚举'].sort(), '创建表格菜单应列出全部类型');
      // 切回「插入卡片」并点击测试枚举。
      await ctx.openCreateSubmenu('card');
      await ctx.page.locator('[data-testid="create-card-option"][data-create-type="测试枚举"]:visible').click();
      await ctx.page.locator('[data-testid="create-menu"]').waitFor({ state: 'detached', timeout: 3000 });
      const createdName = await selectedElementName();
      const createdCard = card('测试枚举', createdName);
      await createdCard.waitFor({ timeout: 5000 });
      await animationsSettled(createdCard, '新建卡片动画落定', 5000);
      const box = await createdCard.boundingBox();
      assert.ok(box, '新卡片应可见');
      assert.ok(
        Math.abs(box.x - point.x) <= 4 && Math.abs(box.y - point.y) <= 4,
        `卡片应靠近右键位置 ${point.x},${point.y}，实际 ${box.x},${box.y}`,
      );
      await waitForFile(
        (file) => Boolean(file.types['测试枚举']?.[createdName]),
        '右键新建卡片自动保存',
      );
    });

    await check('右键画布空白可新建该类型表格（行=元素、列=字段）', async () => {
      await collapseSidebar();
      const expectedRows = Object.keys((await storedFile()).types['测试枚举']).length;
      const point = await findBlankPoint({ x: 260, y: 360 });
      await ctx.page.mouse.click(point.x, point.y, { button: 'right' });
      await ctx.page.locator('[data-testid="create-menu"]').waitFor({ timeout: 5000 });
      await ctx.openCreateSubmenu('table');
      await ctx.page.locator('[data-testid="create-table-option"][data-create-type="测试枚举"]:visible').click();
      await ctx.page.locator('[data-testid="loom-table"][data-table-type="测试枚举"]').waitFor({ timeout: 5000 });
      const table = ctx.page.locator('[data-testid="loom-table"][data-table-type="测试枚举"]');
      assert.equal(await table.getAttribute('data-table-columns'), '8');
      assert.equal(await table.getAttribute('data-table-rows'), String(expectedRows));
      const headers = await table.locator('[data-testid="table-col-header"]').evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-col')),
      );
      assert.deepEqual(headers, ['整数', '小数', '长文本', '开关', '目标', '文件', '数组', '字典']);
      const rows = await table.locator('[data-testid="table-row-head"]').evaluateAll((elements) =>
        elements.map((element) => element.getAttribute('data-row')),
      );
      assert.equal(rows.length, expectedRows);
    });
  });

}

if (isMain(import.meta.url)) await runSuiteModule(meta, run);
