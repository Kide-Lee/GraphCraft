// 由原 tests/loom-smoke.mjs 的真实段落迁移；只允许改 harness 接线 / 种子 / docs 截图目标，不改断言。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { isMain, runSuiteModule } from '../harness.mjs';

export const meta = { id: 'file-lifecycle' };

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
  const waitAutosaveIdle = async (description, timeoutMs = 5000) => {
    await waitFor(
      async () => {
        const className = await ctx.page.locator('.save-state').getAttribute('class');
        return Boolean(className?.includes('save-saved'));
      },
      description,
      timeoutMs,
    );
  };
  await ctx.launchApp('种子启动');
  await ctx.waitForAppReady();
  ctx.vars.dragSheetName = ctx.readFixtureMeta().dragSheetName || '';
  if (!ctx.vars.dragSheetName) throw new Error('seeds.meta.json 缺少 dragSheetName，不能验证第三页');
  const seedPath = ctx.materializeFixture('after-09-refs.json');
  await ctx.openProjectFromDialog(seedPath, '打开 after-09-refs 种子副本');
  await ctx.switchSheet('配方图');
  await ctx.collapseSidebar();
  await runSection(10, '工程文件：导出、重新打开、旧格式错误与 PNG', async () => {
    let exported = null;

    await check('导出 JSON 的键顺序为 name→types→editor，业务数据与编辑器元数据分离', async () => {
      const saveCallsBefore = (await ctx.getDialogCalls()).length;
      await setDialogPaths({ savePath: ctx.exportGraftPath });
      await ctx.page.locator('[aria-label="导出"]').click();
      await ctx.page.getByRole('menuitem', { name: /^工程文件$/ }).click();
      await waitToast('工程文件已导出', '工程文件导出成功提示');
      await waitFor(() => fs.existsSync(ctx.exportGraftPath), '工程文件（.graft）写入磁盘');
      exported = JSON.parse(fs.readFileSync(ctx.exportGraftPath, 'utf8'));
      assert.deepEqual(Object.keys(exported), ['name', 'types', 'editor']);
      assert.equal(exported.name, '精密装配 · 示例');
      assert.deepEqual(Object.keys(exported.types), [
        '物品',
        '配方',
        '建筑',
        '科技',
      ]);
      assert.deepEqual(Object.keys(exported.editor.schema), Object.keys(exported.types));
      assert.equal(exported.editor.format, 'recipe-loom');
      assert.equal(exported.editor.version, 3);
      assert.ok(Array.isArray(exported.editor.sheets));
      for (const type of Object.values(exported.types)) {
        for (const values of Object.values(type)) {
          assert.ok(!('editor' in values) && !('visible' in values) && !('positions' in values));
        }
      }
      assert.equal(exported.types['配方']['铁板熔炼']['原料']['铁矿石'], 5);
      assert.equal(exported.types['配方']['铁矿开采']['产物']['铁矿石 副本'], 2);
      assert.equal(exported.types['配方']['铜线拉制']['原料']['铜矿石 副本'], 1);
      const matrixSheet = exported.editor.sheets.find((sheet) => sheet.name === '配方矩阵');
      assert.ok(matrixSheet, 'editor.sheets 应包含「配方矩阵」');
      const recipeTable = matrixSheet.tables.find((table) => table.enumType === '配方');
      assert.ok(recipeTable, '表格元数据应在 editor.sheets[].tables');
      assert.equal(recipeTable.columnOrder.length, 7);
      assert.equal(recipeTable.rowOrder.length, Object.keys(exported.types['配方']).length);
      assert.deepEqual(recipeTable.hiddenColumns, []);
      assert.deepEqual(recipeTable.hiddenRows, []);
      assert.equal(typeof matrixSheet.visible, 'object');
      assert.equal(typeof matrixSheet.positions, 'object');
      await waitFor(async () => (await ctx.page.title()) === 'export-v2 · GraphCraft', '导出工程文件绑定后标题切为实际文件名');
      assert.equal(await ctx.page.locator('.project-name-text').innerText(), 'export-v2');
      assert.equal(await ctx.page.locator('.filename-suffix').innerText(), '.graft');
      const exportSaveCall = (await ctx.getDialogCalls())
        .slice(saveCallsBefore)
        .find((call) => call.kind === 'save' && call.title === '导出 GraphCraft 工程');
      assert.ok(exportSaveCall, '导出工程应打开「导出 GraphCraft 工程」保存对话框');
      assert.ok(
        String(exportSaveCall.defaultPath).toLowerCase().endsWith('精密装配 · 示例.graft'),
        `导出默认文件名扩展名应为 .graft，实际 ${exportSaveCall.defaultPath}`,
      );
      assert.equal(exportSaveCall.filters?.[0]?.name, 'GraphCraft 工程');
      assert.deepEqual(exportSaveCall.filters?.[0]?.extensions, ['graft']);
      assert.ok(
        exportSaveCall.filters?.some((filter) => filter.name === 'JSON 文件' && filter.extensions?.includes('json')),
        '保存对话框应仍提供 JSON 文件（.json）选项',
      );
    });

    await check('导出即绑定文件：导出后编辑自动写回导出文件，重新打开仍保留', async () => {
      await openTypeFromRail('配方');
      await addElementFromSidebar();
      await renameSelectedElement('临时编辑元素');
      await waitForFile((file) => Boolean(file.types['配方']?.['临时编辑元素']), '导出后编辑写入本机存档');
      // 新增行为：导出即绑定文件，后续编辑由自动保存原子写回该导出文件（无需再手动导出副本）。
      const diskAfterEdit = await waitFor(
        () => {
          try {
            const onDisk = JSON.parse(fs.readFileSync(ctx.exportGraftPath, 'utf8'));
            return onDisk.types['配方']?.['临时编辑元素'] ? onDisk : null;
          } catch {
            return null;
          }
        },
        '导出绑定后的编辑自动写回导出文件',
      );
      assert.ok(diskAfterEdit.types['配方']?.['临时编辑元素']);
      const openCallsBefore = (await ctx.getDialogCalls()).length;
      await setDialogPaths({ openProjectPath: ctx.exportGraftPath });
      await ctx.page.locator('[aria-label="打开"]').click();
      await waitToast('已打开「export-v2」', '重新打开导出工程文件');
      const reopenCall = (await ctx.getDialogCalls())
        .slice(openCallsBefore)
        .find((call) => call.kind === 'open' && call.title === '打开 GraphCraft 工程');
      assert.ok(reopenCall, '重新打开工程应弹出「打开 GraphCraft 工程」对话框');
      assert.deepEqual(
        reopenCall.filters?.map((filter) => [filter.name, filter.extensions]),
        [
          ['GraphCraft 工程', ['graft']],
          ['JSON 文件', ['json']],
          ['所有文件', ['*']],
        ],
      );
      const file = await waitForFile(
        (snapshot) => Boolean(snapshot.types['配方']?.['铁板熔炼 副本']) && Boolean(snapshot.types['配方']?.['临时编辑元素']),
        '打开后恢复导出文件当前内容（含自动保存的编辑）',
      );
      assert.equal(file.name, '精密装配 · 示例');
      assert.equal(await ctx.page.title(), 'export-v2 · GraphCraft');
      assert.equal(await ctx.page.locator('.project-name-text').innerText(), 'export-v2');
      assert.equal(await ctx.page.locator('.filename-suffix').innerText(), '.graft');
      await collapseSidebar();
      await card('配方', '铜矿开采').click();
      await ctx.page.keyboard.press('Control+d');
      await waitForFile(
        (snapshot) => Boolean(snapshot.types['配方']?.['铜矿开采 副本 2']),
        '打开导出工程后继续编辑（再次复制）',
      );

      // 保留 .json 能力：另存为 .json 仍写入、绑定并自动写回。
      await setDialogPaths({ savePath: ctx.exportJsonPath });
      await ctx.page.locator('[aria-label="导出"]').click();
      await ctx.page.getByRole('menuitem', { name: /^工程文件$/ }).click();
      await waitToast('工程文件已导出', '另存为 .json 的工程文件导出成功提示');
      await waitFor(() => fs.existsSync(ctx.exportJsonPath), '.json 工程文件写入磁盘');
      await waitFor(
        async () => (await ctx.page.locator('.filename-suffix').innerText()) === '.json',
        '.json 导出绑定后顶栏后缀切为 .json',
      );
      assert.equal(await ctx.page.locator('.project-name-text').innerText(), 'export-v2');
      assert.equal(await ctx.page.title(), 'export-v2 · GraphCraft');
      const exportedJson = JSON.parse(fs.readFileSync(ctx.exportJsonPath, 'utf8'));
      assert.equal(exportedJson.editor.format, 'recipe-loom');
      assert.equal(exportedJson.editor.version, 3);
      assert.equal(exportedJson.name, '精密装配 · 示例');
      const jsonElementCount = Object.keys(exportedJson.types['配方']).length;
      await card('配方', '铜矿开采').click();
      await ctx.page.keyboard.press('Control+d');
      await waitFor(
        () => {
          try {
            const onDisk = JSON.parse(fs.readFileSync(ctx.exportJsonPath, 'utf8'));
            const names = Object.keys(onDisk.types['配方'] ?? {});
            return names.length > jsonElementCount && names.some((name) => name.startsWith('铜矿开采 副本'));
          } catch {
            return false;
          }
        },
        '.json 导出绑定后编辑自动写回导出文件',
      );

      // 通过“打开”对话框真正重开另存的 .json 工程：标题/后缀、内容与绑定均正确。
      const jsonOpenCallsBefore = (await ctx.getDialogCalls()).length;
      await setDialogPaths({ openProjectPath: ctx.exportJsonPath });
      await ctx.page.locator('[aria-label="打开"]').click();
      await waitToast('已打开「export-v2」', '重新打开另存的 .json 工程');
      await waitFor(
        async () =>
          (await ctx.page.locator('.project-name-text').innerText()) === 'export-v2' &&
          (await ctx.page.locator('.filename-suffix').innerText()) === '.json',
        '重开 .json 工程后文件名与 .json 后缀正确',
      );
      assert.equal(await ctx.page.title(), 'export-v2 · GraphCraft');
      const reopenedJson = await waitForFile(
        (snapshot) =>
          Boolean(snapshot.types['配方']?.['临时编辑元素']) &&
          Boolean(snapshot.types['配方']?.['铁板熔炼 副本']) &&
          Boolean(snapshot.types['配方']?.['铜矿开采 副本 2']) &&
          Object.keys(snapshot.types['配方'] ?? {}).length === jsonElementCount + 1,
        '重开 .json 工程后恢复写回后的配方内容',
      );
      assert.equal(reopenedJson.name, '精密装配 · 示例');
      const jsonOpenRecord = await waitFor(
        async () => {
          const record = await ctx.storedRecord();
          const boundPath = String(record?.projectPath ?? '').replace(/\\/g, '/').toLowerCase();
          const expectedPath = ctx.exportJsonPath.replace(/\\/g, '/').toLowerCase();
          return boundPath === expectedPath && record?.file ? record : null;
        },
        '重开 .json 工程后绑定路径仍为该 .json 文件',
      );
      assert.ok(jsonOpenRecord?.file, '重开 .json 后本地存档应保留工程内容');
      const jsonReopenCall = (await ctx.getDialogCalls())
        .slice(jsonOpenCallsBefore)
        .find((call) => call.kind === 'open' && call.title === '打开 GraphCraft 工程');
      assert.ok(jsonReopenCall, '重开 .json 工程应弹出“打开 GraphCraft 工程”对话框');
    });

    await check('打开旧 v1 / 缺少 editor 的 JSON 报友好错误且不破坏当前文档', async () => {
      const beforeTitle = await ctx.page.title();
      const beforeFile = await storedFile();
      const beforeCards = await ctx.page.locator('[data-testid="element-card"]').count();
      await setDialogPaths({ openProjectPath: ctx.legacyFixture });
      await ctx.page.locator('[aria-label="打开"]').click();
      const toast = await waitToast('打开失败', '旧 v1 文件错误提示');
      assert.ok(
        toast.includes('v2') || toast.includes('editor') || toast.includes('旧版本'),
        `错误提示应说明缺少 v2 / editor，实际：${toast}`,
      );
      await ctx.page.waitForTimeout(500);
      assert.equal(await ctx.page.title(), beforeTitle);
      assert.equal(await ctx.page.locator('[data-testid="element-card"]').count(), beforeCards);
      const afterFile = await storedFile();
      assert.deepEqual(afterFile, beforeFile, '打开失败后当前文档不应被改动');
    });

    await check('导出 PNG 高清图：文件头有效且尺寸大于 1000×500', async () => {
      await setDialogPaths({ savePath: ctx.exportPngPath });
      await ctx.page.locator('[aria-label="导出"]').click();
      await ctx.page.getByRole('menuitem', { name: /PNG 高清图/ }).click();
      const outcome = await waitFor(
        async () => {
          const locator = ctx.page.locator('.toast-message');
          if ((await locator.count()) === 0) return null;
          const text = await locator.last().innerText().catch(() => '');
          if (text.includes('PNG 高清图已导出')) return { ok: true, text };
          if (text.includes('导出图片失败') || text.includes('导出失败')) return { ok: false, text };
          return null;
        },
        'PNG 导出结束',
        30000,
      );
      if (!outcome.ok) throw new Error(`PNG 导出失败（应用提示）：${outcome.text}`);
      await waitFor(() => fs.existsSync(ctx.exportPngPath), 'PNG 文件写入磁盘');
      const bytes = fs.readFileSync(ctx.exportPngPath);
      assert.ok(bytes.length > 10000);
      assert.equal(bytes.toString('ascii', 1, 4), 'PNG');
      const width = bytes.readUInt32BE(16);
      const height = bytes.readUInt32BE(20);
      assert.ok(width > 1000 && height > 500, `PNG 尺寸应大于 1000×500，实际 ${width}×${height}`);
    });
  });

  await runSection(11, '标签页、撤销重做、缩放与主题', async () => {
    await switchSheet('配方图');

    await check('同一元素在不同标签页的可见性与位置互相独立', async () => {
      const fileBefore = await storedFile();
      const sheet1 = sheetFromFile(fileBefore, '配方图');
      const originalPos = sheet1.positions['物品']?.['铁矿石'];
      assert.ok(originalPos, '示例第一页应有 铁矿石 位置');
      assert.ok(sheet1.visible['物品']?.includes('铁矿石'), '示例第一页应显示 铁矿石');

      await switchSheet(ctx.vars.dragSheetName);
      await openTypeFromRail('物品');
      await selectSubcategory('矿物');
      await waitFor(async () => (await sidebarHeaderText()).includes('矿物'), '侧栏筛选到矿物小类', 5000);
      const item = sidebarItem('物品', '铁矿石');
      await item.waitFor({ state: 'visible', timeout: 5000 });
      if ((await item.getAttribute('class')).includes('is-hidden')) {
        await toggleSidebarVisibility('物品', '铁矿石');
      }
      await card('物品', '铁矿石').waitFor({ timeout: 5000 });
      await collapseSidebar();
      const page3Before = await waitForFile(
        (snapshot) => sheetFromFile(snapshot, ctx.vars.dragSheetName)?.positions['物品']?.['铁矿石'] ?? null,
        '第三页 铁矿石 位置持久化',
      );
      const beforePos = page3Before.editor.sheets.find((sheet) => sheet.name === ctx.vars.dragSheetName).positions['物品']['铁矿石'];
      const box = await card('物品', '铁矿石').boundingBox();
      assert.ok(box);
      await dragBox(box, 80, 60);
      const movedFile = await waitForFile(
        (snapshot) => {
          const position = sheetFromFile(snapshot, ctx.vars.dragSheetName)?.positions['物品']?.['铁矿石'];
          return position && (position.x !== beforePos.x || position.y !== beforePos.y) ? position : null;
        },
        '第三页拖动改变该页位置',
      );
      const movedPos = movedFile.editor.sheets.find((sheet) => sheet.name === ctx.vars.dragSheetName).positions['物品']['铁矿石'];
      assert.notDeepEqual(movedPos, beforePos);

      const afterFile = await storedFile();
      assert.deepEqual(
        sheetFromFile(afterFile, '配方图').positions['物品']['铁矿石'],
        originalPos,
        '第一页位置不应被第三页拖动影响',
      );
      await switchSheet('配方图');
      assert.equal(await card('物品', '铁矿石').count(), 1);
    });

    await check('新建 / 切换 / 删除标签页，每页初始为空且互不影响', async () => {
      const beforeTabs = await ctx.page.locator('.sheet-tab').count();
      await ctx.page.locator('.sheet-tab-add').click();
      await waitFor(async () => (await ctx.page.locator('.sheet-tab').count()) === beforeTabs + 1, '新增标签页');
      const addedName = await waitFor(
        async () => {
          const name = await currentSheetName();
          return name.startsWith('画布页') ? name : null;
        },
        '新增标签页成为当前标签',
        5000,
      );
      assert.ok(addedName.startsWith('画布页'));
      assert.equal(await ctx.page.locator('[data-testid="element-card"]').count(), 0);
      assert.equal(await ctx.page.locator('[data-testid="loom-table"]').count(), 0);
      assert.ok((await ctx.page.locator('.empty-state').count()) >= 1);
      await switchSheet('配方图');
      assert.ok((await ctx.page.locator('[data-testid="element-card"]').count()) > 0);
      const addedTab = await sheetTabLocator(addedName);
      await addedTab.locator('.sheet-tab-close').click();
      await waitFor(async () => (await ctx.page.locator('.sheet-tab').count()) === beforeTabs, '删除新增标签页');
      assert.equal(await currentSheetName(), '配方图');
      assert.equal(await sheetTabLocator(addedName).catch(() => null), null);
    });

    await check('Ctrl+Z / Ctrl+Shift+Z 撤销重做字段编辑', async () => {
      await collapseSidebar();
      await card('配方', '铁矿开采').click();
      const field = inspectorField('每批耗时');
      const input = field.locator('[data-testid="field-decimal-input"]');
      await input.fill('7.5');
      await input.press('Enter');
      await waitForFile(
        (file) => fieldValue(file, '配方', '铁矿开采', '每批耗时') === 7.5,
        '字段编辑为 7.5',
      );
      await clickCanvasBlank(720, 780);
      await ctx.page.keyboard.press('Control+z');
      await waitForFile(
        (file) => fieldValue(file, '配方', '铁矿开采', '每批耗时') === 4,
        'Ctrl+Z 撤销字段编辑',
      );
      await ctx.page.keyboard.press('Control+Shift+z');
      await waitForFile(
        (file) => fieldValue(file, '配方', '铁矿开采', '每批耗时') === 7.5,
        'Ctrl+Shift+Z 重做字段编辑',
      );
    });

    await check('Ctrl+Z / Ctrl+Shift+Z 撤销重做卡片移动', async () => {
      await card('配方', '铁矿开采').click();
      const beforeFile = await storedFile();
      const beforePos = sheetFromFile(beforeFile, '配方图').positions['配方']['铁矿开采'];
      const box = await card('配方', '铁矿开采').boundingBox();
      assert.ok(box);
      await dragBox(box, 70, 50);
      await waitForFile(
        (file) => {
          const position = sheetFromFile(file, '配方图').positions['配方']['铁矿开采'];
          return position && (position.x !== beforePos.x || position.y !== beforePos.y) ? position : null;
        },
        '拖动改变卡片位置',
      );
      // Canvas 卡片拖拽松手即 onEndTransient（无惯性 / 吸附二次写盘）；
      // 等显式自动保存完成（含绑定文件落盘，save-state 进入 saved）后再取重做基准。
      await waitAutosaveIdle('拖动后自动保存完成（含绑定文件落盘）');
      const settledFile = await storedFile();
      const movedPos = sheetFromFile(settledFile, '配方图').positions['配方']['铁矿开采'];
      await clickCanvasBlank(720, 780);
      await ctx.page.keyboard.press('Control+z');
      await waitForFile(
        (file) => JSON.stringify(sheetFromFile(file, '配方图').positions['配方']['铁矿开采']) === JSON.stringify(beforePos),
        '撤销卡片移动',
      );
      await ctx.page.keyboard.press('Control+Shift+z');
      try {
        await waitForFile(
          (file) => JSON.stringify(sheetFromFile(file, '配方图').positions['配方']['铁矿开采']) === JSON.stringify(movedPos),
          '重做卡片移动',
        );
      } catch (error) {
        const file = await storedFile();
        const current = sheetFromFile(file, '配方图').positions['配方']['铁矿开采'];
        const domBox = await card('配方', '铁矿开采').boundingBox();
        throw new Error(
          `${error.message}\n  文件位置=${JSON.stringify(current)}（期望 ${JSON.stringify(movedPos)}；撤销目标 ${JSON.stringify(beforePos)}）` +
            `\n  DOM 框=${JSON.stringify(domBox)}`,
        );
      }
    });

    await check('缩放 / 100% / 适应全部按钮改变当前页视野', async () => {
      await ctx.page.keyboard.press('Escape');
      const baseFile = await storedFile();
      const baseViewport = sheetFromFile(baseFile, '配方图').viewport;
      await ctx.page.locator('[aria-label="放大画布"]').click();
      const zoomed = await waitForFile(
        (file) => {
          const viewport = sheetFromFile(file, '配方图').viewport;
          return viewport && viewport.zoom > baseViewport.zoom + 0.05 ? viewport : null;
        },
        '放大画布改变 zoom',
      );
      const zoomedViewport = sheetFromFile(zoomed, '配方图').viewport;
      await ctx.page.locator('[aria-label="缩小画布"]').click();
      await waitForFile(
        (file) => {
          const viewport = sheetFromFile(file, '配方图').viewport;
          return viewport && viewport.zoom < zoomedViewport.zoom - 0.02;
        },
        '缩小画布改变 zoom',
      );
      await ctx.page.locator('[aria-label="恢复到 100%"]').click();
      await waitForFile(
        (file) => Math.abs(sheetFromFile(file, '配方图').viewport.zoom - 1) < 1e-6,
        '恢复到 100%',
      );
      const resetFile = await storedFile();
      const resetViewport = sheetFromFile(resetFile, '配方图').viewport;
      await ctx.page.locator('[aria-label="适应全部卡片"]').click();
      await waitForFile(
        (file) => {
          const viewport = sheetFromFile(file, '配方图').viewport;
          return (
            viewport &&
            (Math.abs(viewport.zoom - 1) > 1e-6 ||
              Math.abs(viewport.x - resetViewport.x) > 1 ||
              Math.abs(viewport.y - resetViewport.y) > 1)
          );
        },
        '适应全部卡片改变视野',
      );
    });

    await check('深色 / 浅色主题切换并持久化', async () => {
      const before = await ctx.page.evaluate(() => document.documentElement.dataset.theme);
      await ctx.page.locator('.theme-toggle').click();
      await waitFor(
        async () => (await ctx.page.evaluate(() => document.documentElement.dataset.theme)) !== before,
        '主题切换',
      );
      const after = await ctx.page.evaluate(() => document.documentElement.dataset.theme);
      assert.ok(after === 'light' || after === 'dark');
      await waitFor(
        async () => (await ctx.page.evaluate(() => localStorage.getItem('recipe-loom:theme'))) === after,
        '主题写入本地存储',
      );
      await animationsSettled(ctx.page.locator('html'), '主题切换过渡动画完成', 5000);
      await takeScreenshot('34-v2-theme.png');
    });
  });

  await runSection(12, '重启恢复', async () => {
    let beforeClose = null;
    await check('点击自绘关闭按钮关闭窗口', async () => {
      await waitAutosaveIdle('关闭前自动保存空闲（含绑定文件落盘）');
      const closePromise = new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 15000);
        ctx.app.once('close', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
      await ctx.page.locator('.window-controls [aria-label="关闭"]').click();
      const closed = await closePromise;
      assert.equal(closed, true, '点击关闭按钮应关闭 Electron 窗口并退出应用');
      ctx.app = null;
      ctx.page = null;
    });

    await check('重启后项目、主题、当前标签页和修改过的数据恢复', async () => {
      beforeClose = beforeClose ?? null;
      await launchApp('重启后');
      await waitForAppReady();
      const file = await storedFile();
      assert.equal(await ctx.page.title(), 'export-v2 · GraphCraft');
      assert.equal(await ctx.page.locator('.project-name-text').innerText(), 'export-v2');
      assert.equal(await ctx.page.locator('.filename-suffix').innerText(), '.json');
      assert.equal(await currentSheetName(), '配方图');
      const theme = await ctx.page.evaluate(() => document.documentElement.dataset.theme);
      const savedTheme = await ctx.page.evaluate(() => localStorage.getItem('recipe-loom:theme'));
      assert.equal(theme, savedTheme);
      assert.equal(file.name, '精密装配 · 示例');
      assert.ok(file.types['配方']?.['铁板熔炼 副本'], '重启后副本元素应恢复');
      assert.equal(fieldValue(file, '配方', '铁矿开采', '每批耗时'), 7.5);
      assert.equal(fieldValue(file, '配方', '铁板熔炼', '原料')?.['铁矿石'], 5);
      assert.equal(fieldValue(file, '配方', '铁矿开采', '原料')?.['自动扩展矿'], 1);
      assert.ok((await ctx.page.locator('[data-testid="element-card"]').count()) > 0);
    });
  });

}

if (isMain(import.meta.url)) await runSuiteModule(meta, run);
