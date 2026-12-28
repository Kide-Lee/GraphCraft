/**
 * GraphCraft v3 · 新功能端到端冒烟测试（真实 Electron + Playwright）。
 *
 * 覆盖：UI 语言切换与回退、多语言字段 + 双栏对照检查器、颜色字段、
 * 新字段同步已有元素、卡片样式、元素图标、资源库自定义大类/小类、
 * 表格字段设置入口/排序/列宽拖拽/加号恢复隐藏列、枚举与字段名拒绝纯数字。
 *
 * 运行：
 *   export PATH="$HOME/.nvm/versions/node/v24.18.0/bin:$PATH"
 *   npm run build && node tests/loom-v3.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = path.join(root, '.tmp', 'loom-v3');
const userDataDir = path.join(tempRoot, 'user-data');
const invalidNameFixture = path.join(tempRoot, 'invalid-name.json');

const results = [];
let app = null;
let page = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, description, timeoutMs = 12000, intervalMs = 100) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  throw new Error(`等待超时：${description}${lastError ? `（最后错误：${lastError.message}）` : ''}`);
}

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
    return true;
  } catch (error) {
    results.push({ name, ok: false });
    console.error(`  ✗ ${name}\n      ${error instanceof Error ? error.message : String(error)}`);
    if (page) {
      await page.screenshot({ path: path.join(tempRoot, `fail-${results.length}.png`) }).catch(() => undefined);
    }
    return false;
  }
}

async function section(name, fn) {
  console.log(`\n▶ ${name}`);
  try {
    await fn();
  } catch (error) {
    console.error(`  ✗ [段落中断] ${name}: ${error instanceof Error ? error.message : String(error)}`);
    results.push({ name: `[段落中断] ${name}`, ok: false });
  }
}

async function storedRecord() {
  return page.evaluate(() => {
    const raw = window.localStorage.getItem('recipe-loom:project:v3');
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  });
}

async function storedFile() {
  return (await storedRecord())?.file ?? null;
}

async function waitForFile(predicate, description, timeoutMs = 8000) {
  return waitFor(async () => {
    const file = await storedFile();
    if (!file) return null;
    return (await predicate(file)) ? file : null;
  }, `本地自动保存：${description}`, timeoutMs);
}

async function openMoreMenu() {
  const button = page.locator('.topbar-anchor-more > button');
  await button.click();
  await page.locator('.topbar-menu-from-left').waitFor({ timeout: 5000 });
}

async function openLanguageSettings() {
  await openMoreMenu();
  await page.locator('[data-testid="menu-language-settings"]').click();
  await page.locator('[data-testid="language-settings-dialog"]').waitFor({ timeout: 5000 });
}

async function setDisplayLanguage(code, { addCustom = false } = {}) {
  await openLanguageSettings();
  if (addCustom) {
    await page.locator('[data-testid="language-custom-input"]').fill(code);
    await page.locator('[data-testid="language-custom-add"]').click();
    await page.waitForTimeout(100);
  }
  await page.locator(`[data-testid="language-display-option"][data-lang="${code}"]`).click();
  await page.locator('[data-testid="language-settings-apply"]').click();
  await page.locator('[data-testid="language-settings-dialog"]').waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForTimeout(250);
}

async function collapseSidebar() {
  if (await page.locator('[data-testid="rail-back"]').count()) {
    await page.locator('[data-testid="rail-back"]').click();
    await page.locator('.library-rail').waitFor({ timeout: 5000 });
    await page.waitForTimeout(80);
  }
}

async function openEnumRail() {
  await collapseSidebar();
  await page.locator('[data-testid="rail-kind"][data-rail-kind="枚举"]').click();
  await page.locator('[data-testid="rail-new-type"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(80);
}

async function openTypeFromRail(typeName) {
  await openEnumRail();
  await page.locator(`[data-testid="rail-type"][data-enum-type="${typeName}"]`).click();
  await page.locator('[data-testid="sidebar"]').waitFor({ timeout: 5000 });
  await waitFor(
    async () => (await page.locator('[data-testid="sidebar"]').getAttribute('data-current-type')) === typeName,
    `侧栏切换到 ${typeName}`,
  );
}

function settingsFieldRow(name) {
  return page.locator(`[data-testid="settings-field-row"][data-field-name="${name}"]`);
}

async function addFieldInSettings(name, type) {
  await page.locator('[data-testid="settings-add-field"]').click();
  await page.locator('[data-testid="new-field-name"]').fill(name);
  await page.locator('[data-testid="new-field-type"]').selectOption(type);
  await page.locator('[data-testid="new-field-confirm"]').click();
  await settingsFieldRow(name).waitFor({ timeout: 5000 });
  await page.waitForTimeout(80);
}

async function openSettingsForCurrentType() {
  await page.locator('[data-testid="sidebar-settings"]').click();
  await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
}

async function main() {
  fs.rmSync(tempRoot, { recursive: true, force: true });
  fs.mkdirSync(userDataDir, { recursive: true });
  process.env.GRAPHCRAFT_USER_DATA_DIR = userDataDir;
process.env.GRAPHCRAFT_HEADLESS = process.argv.includes('--show') ? '0' : '1';
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  app = await electron.launch({ args: [root, '--no-sandbox'], cwd: root, env, timeout: 40000 });
  page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(8000);
  await page.waitForSelector('.topbar', { timeout: 30000 });
  await page.waitForTimeout(500);
  fs.writeFileSync(
    invalidNameFixture,
    JSON.stringify(
      {
        name: '非法名称夹具',
        types: { 物品: {} },
        editor: {
          format: 'recipe-loom',
          version: 3,
          schema: {
            物品: {
              builtin: true,
              card: true,
              cardFields: [],
              fields: [{ name: 123, type: 'integer' }],
            },
          },
          sheets: [
            {
              id: 'sheet-invalid',
              name: '页',
              viewport: { x: 0, y: 0, zoom: 1 },
              visible: {},
              positions: {},
              tables: [],
            },
          ],
          activeSheetId: 'sheet-invalid',
          ui: { sidebarOpen: true, activeType: '物品' },
        },
      },
      null,
      2,
    ),
  );
  await app.evaluate(({ dialog }, fixture) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [fixture] });
  }, invalidNameFixture);
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
  });

  await section('UI 语言与显示语言设置', async () => {
    await check('左上角菜单打开语言设置并切换到英语 UI', async () => {
      await setDisplayLanguage('en-US');
      await page.locator('.topbar-anchor-more > button[aria-label="More actions"]').waitFor({ timeout: 5000 });
      const file = await waitForFile(
        (value) => value.editor.localization?.displayLanguage === 'en-US',
        'displayLanguage=en-US',
      );
      assert.ok(Array.isArray(file.editor.localization.languages), '应保存数据语言列表');
    });

    await check('显示语言为无 UI 翻译的语言时回退英语', async () => {
      await setDisplayLanguage('fr-FR', { addCustom: true });
      await page.locator('.topbar-anchor-more > button[aria-label="More actions"]').waitFor({ timeout: 5000 });
      const file = await waitForFile(
        (value) => value.editor.localization?.displayLanguage === 'fr-FR',
        'displayLanguage=fr-FR',
      );
      assert.ok(file.editor.localization.languages.includes('fr-FR'), 'fr-FR 应加入数据语言');
    });

    await check('切回简体中文后 UI 恢复中文', async () => {
      await setDisplayLanguage('zh-CN');
      await page.locator('.topbar-anchor-more > button[aria-label="更多操作"]').waitFor({ timeout: 5000 });
    });
  });

  await section('多语言字段与双栏对照检查器', async () => {
    await check('加载示例工程并打开「科技 / 精密装配」', async () => {
      await openMoreMenu();
      await page.getByText('打开示例文件', { exact: true }).click();
      await page.locator('[data-testid="element-card"]').first().waitFor({ timeout: 10000 });
      await openTypeFromRail('科技');
      await page.locator('[data-testid="sidebar-item"]').filter({ hasText: '精密装配' }).first().click();
      await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('[data-testid="inspector-language-code"]').count(), 0, '单栏语言按钮应为纯图标，不渲染语言代码');
      assert.equal((await page.locator('[data-testid="inspector-language"]').innerText()).trim(), '', '单栏语言按钮不应有可见文字');
    });

    await check('选择编辑语言后出现两个并列栏：两栏等宽同构且都可写，左栏无隐藏 / 删除与占位', async () => {
      await page.locator('[data-testid="inspector-language"]').click();
      await page.locator('[data-testid="inspector-language-option"][data-language="en-US"]').click();
      await page.locator('[data-testid="inspector-reference"]').waitFor({ timeout: 5000 });
      const reference = page.locator('[data-testid="inspector-reference"]');
      const editor = page.locator('[data-testid="inspector"]');
      assert.equal(
        (await editor.count()) + (await reference.count()),
        2,
        '应有两个并列检查器',
      );
      const leftField = reference
        .locator('[data-testid="inspector-field"][data-field-name="说明"] [data-testid="field-string"]');
      const rightField = editor
        .locator('[data-testid="inspector-field"][data-field-name="说明"] [data-testid="field-string"]');
      assert.equal(await leftField.count(), 1, '左栏应为可写的本地化文本控件（而不是只读文本）');
      assert.equal(await leftField.inputValue(), '高精度装配与电路蚀刻技术。', '左栏控件应显示 zh-CN 原文');
      assert.equal(await rightField.count(), 1, '右栏应有本地化文本控件');
      assert.equal(await reference.locator('[data-testid="inspector-toggle-visible"]').count(), 0, '左栏不显示隐藏按钮');
      assert.equal(await reference.locator('[data-testid="inspector-delete"]').count(), 0, '左栏不显示删除按钮');
      assert.equal(await reference.locator('[data-testid="reference-element-name-edit"]').count(), 1, '左栏可编辑名称（共享数据）');
      assert.equal(await reference.locator('[data-testid="reference-element-icon-picker"]').count(), 1, '左栏可选择图标（共享数据）');
      assert.equal(await reference.locator('[data-testid="element-name-edit"]').count(), 0, '左栏重命名使用带 reference 前缀的 testid');
      assert.equal(await reference.locator('[data-testid="element-icon-picker"]').count(), 0, '左栏图标按钮使用带 reference 前缀的 testid');
      assert.equal(
        (await reference.locator('[data-testid="inspector-reference-language"]').innerText()).trim(),
        'zh-CN',
        '双栏时左栏语言按钮应显示左栏语言代码',
      );
      assert.equal(
        (await editor.locator('[data-testid="inspector-language"]').innerText()).trim(),
        'en-US',
        '双栏时右栏语言按钮应显示编辑语言代码',
      );
      assert.ok(
        await reference.locator('[data-testid="inspector-reference-language"]').evaluate((el) => el.classList.contains('loom-language-btn--with-code')),
        '双栏左栏语言按钮应带 --with-code 自适应宽度类',
      );
      assert.ok(
        await editor.locator('[data-testid="inspector-language"]').evaluate((el) => el.classList.contains('loom-language-btn--with-code')),
        '双栏右栏语言按钮应带 --with-code 自适应宽度类',
      );
      assert.equal(await reference.locator('.loom-inspector-actions > *').count(), 2, '左栏按钮组只有 [语言][关闭]，无隐藏 / 删除占位');
      assert.equal(await editor.locator('.loom-inspector-actions > *').count(), 4, '右栏按钮组为 [语言][显隐][删除][关闭]');
      assert.equal(await reference.locator('.loom-head-btn--placeholder, [aria-hidden="true"].loom-head-btn').count(), 0, '左栏不应再渲染占位元素');
      // 左栏挂载时带 .side-panel 的 panelIn 入场动画（0.26s，scale 0.985 → 1）；
      // 等瞬态缩放收敛后再比较 boundingBox 宽度，避免把动画中间帧误判为布局不等宽。
      await waitFor(
        async () => {
          const leftBox = await reference.boundingBox();
          const rightBox = await editor.boundingBox();
          return Boolean(leftBox && rightBox && Math.abs(leftBox.width - rightBox.width) < 0.5);
        },
        '双栏入场动画结束后两栏等宽',
        3000,
        60,
      );
      const leftBox = await reference.boundingBox();
      const rightBox = await editor.boundingBox();
      assert.ok(
        leftBox && rightBox && Math.abs(leftBox.width - rightBox.width) < 0.5,
        `双栏宽度应一致：左 ${leftBox?.width} / 右 ${rightBox?.width}`,
      );
      assert.equal(await reference.locator('[data-testid="inspector-reference-close"]').count(), 1, '左栏有关闭按钮');
      assert.equal(await editor.locator('[data-testid="inspector-close"]').count(), 1, '右栏有关闭按钮');
    });

    await check('编辑英语版本后仅 en-US 值变化，中文保留', async () => {
      const textarea = page.locator('[data-testid="inspector"] [data-testid="inspector-field"][data-field-name="说明"] [data-testid="field-string"]');
      const english = 'High-precision assembly and circuit etching.';
      await textarea.fill(english);
      await textarea.blur();
      await waitForFile(
        (file) =>
          file.types['科技']?.['精密装配']?.['说明']?.['en-US'] === english &&
          file.types['科技']?.['精密装配']?.['说明']?.['zh-CN'] === '高精度装配与电路蚀刻技术。',
        '英语译文写入且中文保留',
      );
    });

    await check('左栏字段同样可写：左栏改中文只写 zh-CN，右栏 en-US 不被覆盖', async () => {
      const reference = page.locator('[data-testid="inspector-reference"]');
      const editor = page.locator('[data-testid="inspector"]');
      const leftField = reference
        .locator('[data-testid="inspector-field"][data-field-name="说明"] [data-testid="field-string"]');
      const rightField = editor
        .locator('[data-testid="inspector-field"][data-field-name="说明"] [data-testid="field-string"]');
      const english = 'High-precision assembly and circuit etching.';
      const chinese = '左栏更新的中文说明。';
      await leftField.fill(chinese);
      await leftField.blur();
      await waitForFile(
        (file) =>
          file.types['科技']?.['精密装配']?.['说明']?.['zh-CN'] === chinese &&
          file.types['科技']?.['精密装配']?.['说明']?.['en-US'] === english,
        '左栏写入 zh-CN 且保留右栏 en-US',
      );
      assert.equal(await rightField.inputValue(), english, '左栏提交后右栏仍显示自己的 en-US 文本');
      assert.equal(await leftField.inputValue(), chinese, '左栏应显示刚写入的 zh-CN 文本');
    });

    await check('左栏语言按钮可切换对照语言，不改右栏编辑语言与项目 displayLanguage', async () => {
      const reference = page.locator('[data-testid="inspector-reference"]');
      await reference.locator('[data-testid="inspector-reference-language"]').click();
      const menu = page.locator('[data-testid="inspector-reference-language-menu"]');
      await menu.waitFor({ timeout: 5000 });
      assert.equal(await menu.locator('[role="menuitemradio"]').count(), 2, '对照语言菜单应列出全部数据语言');
      await page.locator('[data-testid="inspector-reference-language-option"][data-language="en-US"]').click();
      await waitFor(
        async () => (await page.locator('[data-testid="inspector-reference"]').count()) === 0,
        '左右语言相同后合为单栏',
      );
      assert.equal(await page.locator('[data-testid="inspector"]').count(), 1, '合为单栏后右栏卡片仍保留');
      assert.equal(await page.locator('[data-testid="inspector-language-code"]').count(), 0, '合为单栏后语言按钮不显示语言代码');
      assert.equal((await page.locator('[data-testid="inspector-language"]').innerText()).trim(), '', '合为单栏后语言按钮应为纯图标');
      const singleBtnBox = await page.locator('[data-testid="inspector-language"]').boundingBox();
      assert.ok(
        singleBtnBox && Math.abs(singleBtnBox.width - 28) < 0.6,
        `单栏纯图标语言按钮宽度应为 28px，实际 ${singleBtnBox?.width}`,
      );
      const file = await waitForFile(
        (value) => value.editor.localization?.displayLanguage === 'zh-CN',
        '切换对照语言后项目 displayLanguage 仍为 zh-CN',
      );
      assert.ok(
        file.editor.localization.languages.includes('zh-CN') && file.editor.localization.languages.includes('en-US'),
        '数据语言列表不应被对照语言选择改写',
      );
    });

    await check('右栏改选显示语言可进入双栏：左栏显示所选对照语言（en-US）的译文', async () => {
      await page.locator('[data-testid="inspector-language"]').click();
      await page.locator('[data-testid="inspector-language-option"][data-language="zh-CN"]').click();
      const reference = page.locator('[data-testid="inspector-reference"]');
      await reference.waitFor({ timeout: 5000 });
      assert.equal(
        await reference
          .locator('[data-testid="inspector-field"][data-field-name="说明"] [data-testid="field-string"]')
          .inputValue(),
        'High-precision assembly and circuit etching.',
        '左栏可写控件应显示 en-US 译文',
      );
      assert.equal((await page.locator('[data-testid="inspector-reference-language-code"]').innerText()).trim(), 'en-US', '左栏语言按钮应显示 en-US');
      assert.equal((await page.locator('[data-testid="inspector-language-code"]').innerText()).trim(), 'zh-CN', '右栏语言按钮应显示 zh-CN');
    });

    await check('右栏关闭按钮只退出双栏：保留右栏卡片与编辑语言 zh-CN；重选当前语言可再进双栏', async () => {
      await page.locator('[data-testid="inspector"] [data-testid="inspector-close"]').click();
      await page.locator('[data-testid="inspector-reference"]').waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(await page.locator('[data-testid="inspector"]').count(), 1, '退出双栏后右栏卡片仍保留');
      assert.equal(await page.locator('[data-testid="inspector-language-code"]').count(), 0, '退出双栏后单栏语言按钮不应显示语言代码');
      assert.equal((await page.locator('[data-testid="inspector-language"]').innerText()).trim(), '', '退出双栏后语言按钮恢复纯图标');
      assert.equal(
        await page.locator('[data-testid="inspector"] [data-testid="inspector-field"][data-field-name="说明"] [data-testid="field-string"]').inputValue(),
        '左栏更新的中文说明。',
        '退出双栏后右栏继续显示 zh-CN 中文编辑内容',
      );
      // 当前编辑语言就是 zh-CN，重选同一个选项也应复位退出标记，重新进入双栏（左栏仍为 en-US）。
      await page.locator('[data-testid="inspector-language"]').click();
      await page.locator('[data-testid="inspector-language-option"][data-language="zh-CN"]').click();
      await page.locator('[data-testid="inspector-reference"]').waitFor({ timeout: 5000 });
      assert.equal(
        (await page.locator('[data-testid="inspector-reference-language-code"]').innerText()).trim(),
        'en-US',
        '重新进入双栏后保留对照语言 en-US',
      );
    });

    await check('左栏关闭按钮只退出双栏；之后单栏关闭仍正常关闭检查器', async () => {
      await page.locator('[data-testid="inspector-reference-close"]').click();
      await page.locator('[data-testid="inspector-reference"]').waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(await page.locator('[data-testid="inspector"]').count(), 1, '左栏关闭后右栏卡片仍保留');
      assert.equal(await page.locator('[data-testid="inspector-language-code"]').count(), 0, '左栏关闭后单栏语言按钮不应显示语言代码');
      assert.equal((await page.locator('[data-testid="inspector-language"]').innerText()).trim(), '', '左栏关闭后语言按钮恢复纯图标');
      await page.locator('[data-testid="inspector"] [data-testid="inspector-close"]').click();
      await waitFor(
        async () => (await page.locator('[data-testid="inspector"]').count()) === 0,
        '单栏关闭检查器',
      );
      assert.equal(await page.locator('[data-testid="inspector-reference"]').count(), 0, '单栏关闭不应残留对照栏');
      // 为后续字段测试重新选中该卡片；退出双栏标记保持，重新选中后的检查器仍为可用单栏。
      await page.locator('[data-testid="sidebar-item"]').filter({ hasText: '精密装配' }).first().click();
      await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('[data-testid="inspector-reference"]').count(), 0, '重新选中卡片后不应自动重开双栏');
    });
  });

  await section('颜色字段、图标、卡片样式与新增字段同步', async () => {
    await check('给已有类型添加颜色/整数字段后已有元素立即获得默认值', async () => {
      await openSettingsForCurrentType();
      await addFieldInSettings('颜色', 'color');
      const colorRow = settingsFieldRow('颜色');
      await colorRow.locator('[data-testid="config-color-default"]').fill('#112233');
      await colorRow.locator('[data-testid="config-color-swatch-input"]').fill('#ff0000');
      await colorRow.locator('[data-testid="config-color-swatch-add"]').click();
      await colorRow.locator('[data-testid="config-color-swatch-input"]').fill('#00ff00');
      await colorRow.locator('[data-testid="config-color-swatch-add"]').click();
      await addFieldInSettings('等级2', 'integer');
      const intRow = settingsFieldRow('等级2');
      await intRow.locator('[data-testid="config-integer-default"]').fill('7');
      await addFieldInSettings('多语言等级', 'integer');
      const localizedRow = settingsFieldRow('多语言等级');
      await localizedRow.locator('[data-testid="config-integer-default"]').fill('3');
      await localizedRow.locator('[data-testid="config-localized"]').click();
      await page.locator('[data-testid="settings-save"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });
      await waitForFile(
        (file) =>
          file.types['科技']?.['精密装配']?.['颜色'] === '#112233' &&
          file.types['科技']?.['精密装配']?.['等级2'] === 7 &&
          file.types['科技']?.['精密装配']?.['多语言等级']?.['zh-CN'] === 3 &&
          file.types['科技']?.['精密装配']?.['多语言等级']?.['en-US'] === 3 &&
          (() => {
            const swatches = file.editor.schema['科技'].fields.find((field) => field.name === '颜色')?.swatches ?? [];
            return swatches.includes('#ff0000') && swatches.includes('#00ff00');
          })(),
        '新增字段同步到已有元素',
      );
    });

    await check('检查器颜色调色盘可精确提交 16 进制值', async () => {
      await page.locator('[data-testid="sidebar-item"]').filter({ hasText: '精密装配' }).first().click();
      await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });
      // 颜色字段现在只渲染色块按钮，调色盘在点击后才挂到 body。
      const trigger = page.locator('[data-testid="field-color"]');
      await trigger.click();
      const popover = page.locator('[data-testid="field-color-popover"]');
      await popover.waitFor({ timeout: 5000 });
      assert.equal(await trigger.getAttribute('aria-expanded'), 'true', '点击色块按钮后调色盘应展开');
      const hex = page.locator('[data-testid="field-colorhex"]');
      await hex.fill('#ff8800');
      await hex.blur();
      await waitForFile(
        (file) => file.types['科技']?.['精密装配']?.['颜色'] === '#ff8800',
        '颜色写入 #ff8800',
      );
      const swatches = page.locator('[data-testid^="field-color-swatch-"]');
      assert.ok((await swatches.count()) >= 2, '调色盘应显示参考色');
      await page.keyboard.press('Escape');
      await popover.waitFor({ state: 'detached', timeout: 5000 });
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false', 'Esc 关闭后 aria-expanded 应回落');
    });

    await check('元素图标可通过开源图标库搜索并选择', async () => {
      await page.locator('[data-testid="element-icon-picker"]').click();
      await page.locator('[data-testid="icon-picker"]').waitFor({ timeout: 5000 });
      await page.locator('[data-testid="icon-picker-search"]').fill('pickaxe');
      await page.locator('[data-testid="icon-picker-option"][data-icon-name="pickaxe"]').click();
      await page.locator('[data-testid="icon-picker"]').waitFor({ state: 'detached', timeout: 5000 });
      await waitForFile(
        (file) =>
          file.editor.elementIcons?.some(
            (entry) => entry.type === '科技' && entry.name === '精密装配' && entry.icon?.value === 'pickaxe',
          ),
        '元素图标保存',
      );
    });

    await check('卡片样式（宽/高/圆角/颜色）可在设置中调整并应用', async () => {
      await openSettingsForCurrentType();
      await page.locator('[data-testid="settings-tab-type"]').click();
      await page.locator('[data-testid="config-card-width"]').fill('300');
      await page.locator('[data-testid="config-card-height"]').fill('200');
      await page.locator('[data-testid="config-card-radius"]').fill('20');
      await page.locator('[data-testid="config-card-color"]').fill('#ff8800');
      await page.locator('[data-testid="settings-save"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });
      await waitForFile(
        (file) =>
          file.editor.schema['科技']?.cardStyle?.width === 300 &&
          file.editor.schema['科技']?.cardStyle?.height === 200 &&
          file.editor.schema['科技']?.cardStyle?.radius === 20,
        '卡片样式写入 schema',
      );
      const card = page.locator('[data-testid="element-card"][data-element-type="科技"][data-element-name="精密装配"]');
      await card.waitFor({ timeout: 5000 });
      const styles = await card.evaluate((element) => {
        const computed = getComputedStyle(element);
        return {
          width: computed.width,
          height: computed.height,
          radius: computed.borderRadius,
          color: computed.getPropertyValue('--type-color').trim(),
        };
      });
      // 画布缩放只影响屏幕包围盒；CSS 尺寸应与设置一致。
      assert.equal(styles.width, '300px', `卡片宽度应为 300px，实际 ${styles.width}`);
      assert.equal(styles.height, '200px', `卡片高度应为 200px，实际 ${styles.height}`);
      assert.equal(styles.radius, '20px', '卡片圆角应应用');
      assert.equal(styles.color, '#ff8800', '卡片主色应应用');
    });
  });

  await section('表格 UX', async () => {
    await check('切到配方矩阵并显示表格', async () => {
      await page.locator('.sheet-tab').filter({ hasText: '配方矩阵' }).click();
      await page.locator('[data-testid="loom-table"]').waitFor({ timeout: 5000 });
    });

    await check('数值列排序按钮正序 / 倒序排列显示行', async () => {
      const table = page.locator('[data-testid="loom-table"]').first();
      const sortButton = table.locator('[data-testid="table-sort-btn"][data-col="每批耗时"]');
      // 列头操作图标常态隐藏，悬停列头后按钮组才展开并可点。
      await table.locator('[data-testid="table-col-header"][data-col="每批耗时"]').hover();
      await sortButton.click();
      await waitForFile(
        (file) => {
          const tableMeta = file.editor.sheets.find((sheet) => sheet.name === '配方矩阵')?.tables?.[0];
          const durations = (tableMeta?.rowOrder ?? []).map(
            (name) => file.types['配方']?.[name]?.['每批耗时'],
          );
          return durations.every((value, index) => index === 0 || durations[index - 1] <= value);
        },
        '按每批耗时正序写回 rowOrder',
      );
      await sortButton.click();
      await waitForFile(
        (file) => {
          const tableMeta = file.editor.sheets.find((sheet) => sheet.name === '配方矩阵')?.tables?.[0];
          const durations = (tableMeta?.rowOrder ?? []).map(
            (name) => file.types['配方']?.[name]?.['每批耗时'],
          );
          return durations.every((value, index) => index === 0 || durations[index - 1] >= value);
        },
        '再次点击切换为倒序',
      );
    });

    await check('列头设置按钮打开字段设置面板并定位字段', async () => {
      const table = page.locator('[data-testid="loom-table"]').first();
      await table.locator('[data-testid="table-col-header"][data-col="每批耗时"]').hover();
      await table.locator('[data-testid="table-col-settings"][data-col="每批耗时"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
      const expanded = page.locator('[data-testid="field-expand"][aria-expanded="true"]');
      assert.ok((await expanded.count()) >= 1, '字段设置面板应展开对应字段');
      await page.locator('[data-testid="settings-cancel"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });
    });

    await check('拖拽列线可调整列宽并写回表格元数据', async () => {
      const table = page.locator('[data-testid="loom-table"]').first();
      const handle = table.locator('[data-testid="table-col-resize"][data-col="每批耗时"]');
      await handle.hover();
      const box = await handle.boundingBox();
      assert.ok(box, '列宽拖拽命中区应存在');
      await page.mouse.move(box.x + box.width / 2, box.y + 40);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 48, box.y + 40, { steps: 6 });
      await page.mouse.up();
      await waitForFile(
        (file) => {
          const tableMeta = file.editor.sheets.find((sheet) => sheet.name === '配方矩阵')?.tables?.[0];
          return typeof tableMeta?.columnWidths?.['每批耗时'] === 'number';
        },
        '列宽写回 columnWidths',
      );
    });

    await check('隐藏列后可经带圈加号恢复', async () => {
      const table = page.locator('[data-testid="loom-table"]').first();
      const before = await table.locator('[data-testid="table-col-header"]').count();
      await table.locator('[data-testid="table-col-header"][data-col="每批耗时"]').hover();
      await table.locator('[data-testid="table-col-hide"][data-col="每批耗时"]').click();
      await waitFor(
        async () => (await table.locator('[data-testid="table-col-header"]').count()) === before - 1,
        '隐藏一列',
      );
      const addButtons = table.locator('[data-testid="table-add-col"]');
      const count = await addButtons.count();
      await addButtons.nth(Math.max(0, count - 1)).click();
      await page.locator('[data-testid="table-add-popover"]').waitFor({ timeout: 5000 });
      const hiddenItem = page.locator('[data-testid="table-add-col-item"][data-value="每批耗时"]');
      await hiddenItem.click();
      await waitFor(
        async () => (await table.locator('[data-testid="table-col-header"]').count()) === before,
        '恢复隐藏列',
      );
    });
  });

  await section('资源库自定义大类', async () => {
    await check('可通过「新增大类」创建自定义大类并自动生成内联单选「类型」字段（不再创建分类枚举类型）', async () => {
      await collapseSidebar();
      await page.locator('[data-testid="rail-new-primary"]').click();
      await page.locator('[data-testid="rail-new-primary-item"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
      await page.locator('[data-testid="settings-name"]').fill('资源');
      await page.locator('[data-testid="settings-save"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });
      await collapseSidebar();
      await page.locator('[data-testid="rail-kind"][data-rail-kind="资源"]').waitFor({ timeout: 5000 });
      const file = await waitForFile(
        (value) =>
          Boolean(value.types['资源']) &&
          value.editor.schema['资源']?.fields?.some(
            (field) =>
              field.name === '类型' &&
              field.type === 'enum' &&
              field.source === 'inline' &&
              field.multiple === false &&
              field.enumType === '',
          ),
        '自动创建内联单选「类型」字段',
      );
      assert.equal(file.editor.schema['资源'].primary, true);
      assert.equal(Object.prototype.hasOwnProperty.call(file.types, '资源类型'), false, '不应创建独立分类枚举类型');
      assert.equal(Object.prototype.hasOwnProperty.call(file.editor.schema, '资源类型'), false);
      const category = file.editor.schema['资源'].fields.find((field) => field.name === '类型');
      assert.deepEqual(category.options, []);
      assert.equal(category.default, '');
    });

    await check('自定义大类可新建小类并显示在左栏', async () => {
      await page.locator('[data-testid="rail-kind"][data-rail-kind="资源"]').click();
      await page.locator('[data-testid="rail-new-subcategory"]').click();
      await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="sub"]').first().waitFor({ timeout: 5000 });
      const name = (await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="sub"]').first().getAttribute('data-subcategory-key')) || '';
      assert.ok(name.length > 0, '应出现小类');
      await waitForFile(
        (file) => (file.editor.schema['资源']?.fields?.find((field) => field.name === '类型')?.options ?? []).includes(name),
        '小类写入「类型」字段 options',
      );
      const afterAdd = await storedFile();
      assert.equal(Object.prototype.hasOwnProperty.call(afterAdd.types, '资源类型'), false, '新建小类不得生成分类枚举类型');
      assert.deepEqual(afterAdd.editor.schema['资源'].fields.find((field) => field.name === '类型').options, [name]);
    });

    await check('导航条无移除角标，末项统一为「新增」，大类显隐由设置开关控制', async () => {
      await collapseSidebar();
      // 大类行不再挂 hover 才出现的「从资源库移除」角标按钮。
      assert.equal(
        await page.locator('[data-testid="rail-remove-primary"]').count(),
        0,
        '资源库列表不应再有「从资源库移除」角标',
      );
      const resourceEntry = page.locator('[data-testid="rail-kind"][data-rail-kind="资源"]');
      const resourceRow = page.locator('.rail-primary[data-library-entry-id="资源"]');
      await resourceRow.hover();
      assert.equal(
        await resourceRow.locator('button').count(),
        1,
        '大类行内只留导航按钮一个按钮，不应再有移除角标',
      );

      // 收起态末项：文案 / title / aria 都是「新增」。
      const addEntry = page.locator('[data-testid="rail-new-primary"]');
      assert.equal((await addEntry.innerText()).trim(), '新增', '收起态末项应为「新增」');
      assert.equal(await addEntry.getAttribute('title'), '新增', '收起态末项 title 应为「新增」');
      assert.equal(
        await addEntry.getAttribute('aria-label'),
        '新增',
        '收起态末项 aria-label 应为「新增」',
      );

      // 展开态（资源小类列表）末项同样叫「新增」。
      await resourceEntry.click();
      await page.locator('[data-testid="rail-subcategory"]').first().waitFor({ timeout: 5000 });
      const addSubEntry = page.locator('[data-testid="rail-new-subcategory"]');
      assert.equal((await addSubEntry.innerText()).trim(), '新增', '展开态末项应为「新增」');
      assert.equal(await addSubEntry.getAttribute('title'), '新增', '展开态末项 title 应为「新增」');
      assert.equal(
        await addSubEntry.getAttribute('aria-label'),
        '新增',
        '展开态末项 aria-label 应为「新增」',
      );

      // 点空的资源大类不再自动打开设置；没有未分类元素时不渲染未分类条目，Rail 无高亮。
      await page.locator('[data-testid="sidebar"]').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('[data-testid="settings-panel"]').count(), 0, '空资源大类不自动打开设置');
      assert.equal(
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="none"]').count(),
        0,
        '没有未分类元素时不渲染未分类条目',
      );
      // 需要设置时显式点 Sidebar 齿轮。
      await page.locator('[data-testid="sidebar-settings"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('[data-testid="settings-name"]').inputValue(), '资源');
      assert.equal(await page.locator('[data-testid="settings-panel"]').getAttribute('data-settings-tab'), 'fields');
      // 当前资源模型的归属唯一由合法的「类型」内联单选字段决定（不再有独立大类开关）：
      // 字段页删除该字段并保存 = 从左侧导航移除；再通过末项「新增」菜单的「加回已有类型」恢复。
      assert.equal(await page.locator('[data-testid="config-primary"]').count(), 0, '旧独立大类开关已移除');
      const categoryRow = settingsFieldRow('类型');
      await categoryRow.waitFor({ timeout: 5000 });
      const categoryExpand = categoryRow.locator('[data-testid="field-expand"]');
      if ((await categoryExpand.getAttribute('aria-expanded')) !== 'true') await categoryExpand.click();
      await categoryRow.locator('[data-testid="field-delete"]').click();
      await page.locator('[data-testid="settings-save"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });
      await collapseSidebar();
      await waitFor(
        async () => (await page.locator('[data-testid="rail-kind"][data-rail-kind="资源"]').count()) === 0,
        '删除「类型」分类字段后资源大类从左侧导航消失',
      );

      await page.locator('[data-testid="rail-new-primary"]').click();
      await page.locator('[data-testid="rail-promote-primary"][data-promote-type="资源"]').click();
      await collapseSidebar();
      await page.locator('[data-testid="rail-kind"][data-rail-kind="资源"]').waitFor({ timeout: 5000 });
    });

    await check('一级菜单大类可拖拽调整顺序', async () => {
      await collapseSidebar();
      const source = page.locator('[data-testid="rail-kind"][data-rail-kind="资源"]');
      const target = page.locator('[data-testid="rail-kind"][data-rail-kind="物品"]');
      const sourceBox = await source.boundingBox();
      const targetBox = await target.boundingBox();
      assert.ok(sourceBox && targetBox, '大类按钮应可见');
      await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(sourceBox.x + sourceBox.width / 2, sourceBox.y + sourceBox.height / 2 - 12, { steps: 3 });
      await page.mouse.move(targetBox.x + targetBox.width / 2, targetBox.y + 6, { steps: 8 });
      await page.mouse.up();
      await waitForFile(
        (file) => {
          const order = file.editor.order.types;
          return order.indexOf('资源') < order.indexOf('物品');
        },
        '资源大类拖到物品之前',
      );
    });

    await check('资源小类可拖拽调整顺序', async () => {
      await page.locator('[data-testid="rail-kind"][data-rail-kind="资源"]').click();
      // 资源仍没有任何元素：不自动打开设置，也不渲染未分类条目；Sidebar 直接展开。
      await page.locator('[data-testid="sidebar"]').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('[data-testid="settings-panel"]').count(), 0, '空资源大类不自动打开设置');
      assert.equal(
        await page.locator('[data-testid="rail-subcategory"][data-subcategory-key="__none__"]').count(),
        0,
        '没有未分类元素时不渲染未分类条目',
      );
      // 直接点 Rail 的新增：新建并选中真实小类，随后可拖拽排序。
      await page.locator('[data-testid="rail-new-subcategory"]').click();
      // 上面经真实字段删除再“加回已有类型”恢复后，旧的分类 options 随字段删除而清空；按当前模型
      // 重新逐个新建到至少两个真实小类，再验证拖拽排序。
      await waitFor(
        async () =>
          (await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="sub"]').count()) >= 1,
        '资源大类至少新建出一个小类',
      );
      while (
        (await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="sub"]').count()) < 2
      ) {
        const beforeCount = await page
          .locator('[data-testid="rail-subcategory"][data-subcategory-kind="sub"]')
          .count();
        await page.locator('[data-testid="rail-new-subcategory"]').click();
        await waitFor(
          async () =>
            (await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="sub"]').count()) >
            beforeCount,
          '资源大类新建第二个真实小类',
        );
      }
      await waitFor(
        async () =>
          (await page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="sub"]').count()) >= 2,
        '资源大类至少有小类两个',
      );
      await page.waitForTimeout(300);
      const subs = page.locator('[data-testid="rail-subcategory"][data-subcategory-kind="sub"]');
      const railKeys = () =>
        subs.evaluateAll((elements) =>
          elements.map((element) => element.getAttribute('data-subcategory-key') || ''),
        );
      const categoryFieldOf = (file) =>
        file.editor.schema['资源']?.fields?.find((field) => field.name === '类型');
      const keys = await railKeys();
      assert.ok(keys.length >= 2, '至少要有两个真实小类才能验证拖拽重排');
      assert.ok(keys.every((key) => key.length > 0), '每个小类按钮都应有非空的 data-subcategory-key');
      assert.equal(new Set(keys).size, keys.length, '每个小类 key 应唯一');
      // 等新建的小类全部自动保存后再拖：拖动前 Rail 顺序必须与「类型」options 全量一致。
      const beforeDrag = await waitForFile((file) => {
        const order = categoryFieldOf(file)?.options ?? [];
        return order.length === keys.length && order.every((name, index) => name === keys[index]);
      }, '新建的小类先全部写入「类型」字段 options 并与 Rail 顺序一致');
      assert.deepEqual(categoryFieldOf(beforeDrag).options, keys, '拖动前 Rail 顺序与「类型」字段 options 全量一致');
      const firstBox = await subs.nth(0).boundingBox();
      const lastBox = await subs.nth(keys.length - 1).boundingBox();
      assert.ok(firstBox && lastBox, '小类按钮应可见');
      // 从第一项向下拖过最后一项底端（远离 Rail 顶部边缘的自动滚动区，落点仍在容器底端之上）。
      // 结果顺序：除第一项外其余小类依次前移一位，第一项落到末尾；两项时即第二项升到首位。
      const expectedOrder = [...keys.slice(1), keys[0]];
      const startX = firstBox.x + firstBox.width / 2;
      const startY = firstBox.y + firstBox.height / 2;
      const dragX = lastBox.x + lastBox.width / 2;
      const dragY = lastBox.y + lastBox.height - 6;
      await page.mouse.move(startX, startY);
      await page.waitForTimeout(80);
      await page.mouse.down();
      await page.waitForTimeout(60);
      // 越过拖动阈值（12px > threshold 5）让 useLiftReorder 进入拖动态。
      await page.mouse.move(startX, startY + 12, { steps: 3 });
      await page.waitForTimeout(100);
      // 10 步移动到落点，随后停留 150ms 让预览换位 / 放置目标提交稳定后再松手。
      await page.mouse.move(dragX, dragY, { steps: 10 });
      await page.waitForTimeout(150);
      await page.mouse.up();
      await waitForFile(
        (file) => {
          const order = file.editor.schema['资源']?.fields?.find((field) => field.name === '类型')?.options ?? [];
          return order.length === expectedOrder.length && order.every((name, index) => name === expectedOrder[index]);
        },
        '第一个小类向下拖到末尾并写回「类型」字段 options',
      );
      const afterDrag = await storedFile();
      const afterField = categoryFieldOf(afterDrag);
      const draggedOptions = afterField.options;
      assert.equal(draggedOptions.length, keys.length, '重排只调整 options 顺序');
      assert.deepEqual(draggedOptions, expectedOrder, '第一项落到末尾，其余小类依次前移');
      assert.deepEqual(await railKeys(), expectedOrder, '拖拽提交后 Rail 显示顺序同步为新顺序');
      assert.equal(afterField.type, 'enum', '「类型」仍为枚举字段');
      assert.equal(afterField.source, 'inline', '「类型」仍为内联分类字段');
      assert.equal(afterField.multiple, false, '「类型」仍为单选');
      assert.equal(afterField.enumType, '', '「类型」不引用独立分类枚举类型');
      assert.equal(Object.prototype.hasOwnProperty.call(afterDrag.types, '资源类型'), false);
      assert.equal(Object.prototype.hasOwnProperty.call(afterDrag.editor.schema, '资源类型'), false);
      await collapseSidebar();
    });
  });

  await section('导入校验', async () => {
    await check('导入时拒绝数字值作为字段名，接受字符串名称', async () => {
      await page.locator('.topbar-left button[aria-label="打开"]').click();
      const toast = await page.waitForSelector('.toast', { timeout: 5000 });
      const text = await toast.innerText();
      assert.ok(text.includes('必须是字符串'), `应提示名称必须是字符串，实际：${text}`);
      assert.ok(text.includes('字段名'), `应说明是字段名，实际：${text}`);
      assert.equal(await page.locator('.toast').count(), 1);
    });
  });

  await section('名称规则', async () => {
    await check('枚举类型名 / 字段名允许数字模样字符串', async () => {
      await openEnumRail();
      await page.locator('[data-testid="rail-new-type"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ timeout: 5000 });
      await page.locator('[data-testid="settings-name"]').fill('100');
      await addFieldInSettings('1.5', 'integer');
      await page.locator('[data-testid="settings-save"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });
      const file = await waitForFile(
        (value) =>
          Boolean(value.types['100']) &&
          value.editor.order.types.includes('100') &&
          value.editor.schema['100']?.fields?.some((field) => field.name === '1.5' && field.type === 'integer'),
        '数字模样字符串的类型名与字段名保存',
      );
      assert.ok(file.editor.schema['100'].fields.some((field) => field.name === '1.5'));
    });

    await check('元素名允许数字模样字符串', async () => {
      await openTypeFromRail('100');
      await page.locator('[data-testid="sidebar-add"]').click();
      await page.locator('[data-testid="element-name"]').waitFor({ timeout: 5000 });
      await page.locator('[data-testid="element-name-edit"]').click();
      const input = page.locator('[data-testid="element-name-input"]');
      await input.fill('2.5');
      await input.press('Enter');
      await waitFor(
        async () => (await page.locator('[data-testid="element-name"]').innerText()).trim() === '2.5',
        '元素重命名为数字模样字符串',
      );
      await waitForFile(
        (file) => {
          const entry = file.editor.order.elements.find((item) => item.type === '100');
          return Boolean(file.types['100']?.['2.5']) && Boolean(entry?.names?.includes('2.5'));
        },
        '元素名 2.5 保存并写入 editor.order',
      );
    });

    await check('字典键允许数字模样字符串，并可引用其他枚举元素', async () => {
      await openSettingsForCurrentType();
      await addFieldInSettings('数字字典', 'dict');
      await addFieldInSettings('引用字典', 'dict');
      const refRow = settingsFieldRow('引用字典');
      await refRow.locator('[data-testid="config-dict-key-enum"]').click();
      await page.waitForTimeout(120);
      await refRow.locator('[data-testid="config-dict-key-enum-target"]').selectOption('物品');
      await page.locator('[data-testid="settings-save"]').click();
      await page.locator('[data-testid="settings-panel"]').waitFor({ state: 'detached', timeout: 5000 });

      await page.locator('[data-testid="sidebar-item"][data-element-name="2.5"] .sidebar-item-main').click();
      await page.locator('[data-testid="inspector"]').waitFor({ timeout: 5000 });

      const stringDict = page.locator('[data-testid="inspector-field"][data-field-name="数字字典"]');
      await stringDict.locator('[data-testid="field-dict-add"]').click();
      const keyInput = stringDict.locator('[data-testid="field-dict-key-0"]');
      await keyInput.waitFor({ timeout: 3000 });
      await keyInput.fill('123');
      await keyInput.press('Enter');
      await waitForFile(
        (file) =>
          Object.prototype.hasOwnProperty.call(
            file.types['100']?.['2.5']?.['数字字典'] ?? {},
            '123',
          ),
        '数字模样字符串字典键 123 保存',
      );

      const refDict = page.locator('[data-testid="inspector-field"][data-field-name="引用字典"]');
      await refDict.locator('[data-testid="field-dict-add"]').click();
      const refKey = refDict.locator('[data-testid="field-dict-new-key-input"]');
      await refKey.waitFor({ timeout: 3000 });
      await refKey.fill('铁矿石');
      await refKey.press('Enter');
      await waitForFile(
        (file) =>
          Object.prototype.hasOwnProperty.call(
            file.types['100']?.['2.5']?.['引用字典'] ?? {},
            '铁矿石',
          ),
        '字典枚举键引用物品元素 铁矿石',
      );
    });
  });

  await app.close();
  console.log(`\n════════════════════════════════════════════════════════════`);
  const passed = results.filter((entry) => entry.ok).length;
  console.log(`GraphCraft v3 E2E：${passed} 通过 / ${results.length - passed} 失败 / 共 ${results.length}`);
  if (passed !== results.length) process.exitCode = 1;
}

main().catch(async (error) => {
  console.error(error);
  if (app) await app.close().catch(() => undefined);
  process.exitCode = 1;
});
