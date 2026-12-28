/**
 * loom E2E 的单一事实来源：套件、原段落、check 名称、前置段落、fixture、源码映射。
 * 运行器、harness、静态自检与文档都以这里为准。
 */
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const FIXTURES_DIR = path.join(ROOT, 'tests', 'fixtures', 'loom');
export const DOCS_SCREENSHOTS_DIR = path.join(ROOT, 'docs', 'screenshots');
export const GUARD_SECTION_ID = 23;
export const GUARD_TITLE = '最终渲染层检查';
export const GUARD_CHECK_NAME = '整个测试过程渲染层没有 pageerror / console.error';
export const GUARD_CANONICAL_ID = 'guard:renderer';
export const FIXTURE_META_FILE = 'seeds.meta.json';

const s = (id, title, requires, checks) => ({ id, title, requires, checks });

export const SECTIONS = [
  s(1, '首次启动与左栏入口', [], [
    'Electron 窗口内容区为 1440×900',
    '首次启动显示空白画布与空状态提示',
    'preload 暴露受限桌面接口、渲染层没有 Node 权限，窗口控制齐全',
    '左侧常驻按钮为 物品 / 配方 / 建筑 / 枚举 四个',
    '空白工程点「枚举」展开：不列三个内置类型，且不再显示多余的列表空提示',
    '空白工程打开物品：不自动打开设置、无小类条目、Sidebar 空态；新增未分类元素后出现未分类条目',
  ]),
  s(2, '准备内置物品元素', [], [
    '打开物品左栏并按顺序创建 / 重命名 3 个元素',
  ]),
  s(3, '齿轮设置：新建枚举类型与 8 种字段', [], [
    '侧栏齿轮按钮存在且靠右，点击打开设置',
    '新建枚举类型并添加 8 种字段、配置 cardFields',
    '设置保存后的 schema 与 cardFields 正确',
  ]),
  s(4, '检查器：8 种字段控件真实交互', [], [
    '添加元素默认隐藏（不出现在画布），点击眼睛后显示',
    '检查器按 schema 顺序渲染 8 个字段',
    '整数步进器 + / - 生效并写入数据',
    '小数滑动条：死区内吸附、死区外保留，数字输入不吸附且可超滑动条范围',
    '长文本 textarea 写入生效（字数计数展示已移除）',
    '布尔开关点击即写入',
    '枚举字段自动扩展目标元素并可查看卡片',
    '文件地址：存在性提示、反斜杠归一、选择器相对路径、打开目录按钮',
    '数组字段添加两项并能拖拽排序',
    '字典字段：枚举键、按键覆盖值类型、添加与拖拽排序',
  ]),
  s(5, '自定义卡片、创建菜单与自定义表格', [4], [
    '卡片按 cardFields 显示字段，且顺序正确',
    '右键画布空白弹出创建菜单，新建卡片出现在右键附近并打开检查器',
    '右键画布空白可新建该类型表格（行=元素、列=字段）',
  ]),
  s(6, '示例工程与引用箭头', [], [
    '载入示例工程：27 张卡片、标题与画布可见',
    '引用箭头方向：原料 物品→配方，产物 配方→物品',
    '保存示例画布截图 30-v2-canvas.png',
  ]),
  s(7, '右键拖拽引用写入', [], [
    '新建标签页并右键拖拽 配方→物品 自动写「产物」',
    '右键拖拽 物品→配方 自动写「原料」',
    '新页上两条引用箭头方向正确且页面独立',
  ]),
  s(8, '表格视图与字典单元格', [], [
    '表格行=元素、列=字段，初始顺序与示例一致',
    '拖动列标题调整列顺序并写回表格元数据',
    '拖动行标题调整行顺序并写回表格元数据',
    '眼睛隐藏列 / 行后可在行列设置里恢复',
    '保存表格截图 32-v2-table.png',
    '表格字典单元格编辑直接写回元素数据',
    '检查器读取到表格里修改后的字典值',
  ]),
  s(9, '引用网络：自动扩展、删除保护与多选复制', [], [
    '配方原料输入新物品时自动扩展创建物品元素',
    '关闭 autoExtend 后字典新键控件只读，只能选已有物品，键入与回车都不会创建未知物品',
    '删除被引用元素被拒绝并提示引用数量',
    'Ctrl+D 多选复制后内部引用重连、外部引用挂副本',
    'Ctrl+C / Ctrl+V 多选复制同样迁移引用',
  ]),
  s(10, '工程文件：导出、重新打开、旧格式错误与 PNG', [], [
    '导出 JSON 的键顺序为 name→types→editor，业务数据与编辑器元数据分离',
    '导出即绑定文件：导出后编辑自动写回导出文件，重新打开仍保留',
    '打开旧 v1 / 缺少 editor 的 JSON 报友好错误且不破坏当前文档',
    '导出 PNG 高清图：文件头有效且尺寸大于 1000×500',
  ]),
  s(11, '标签页、撤销重做、缩放与主题', [10], [
    '同一元素在不同标签页的可见性与位置互相独立',
    '新建 / 切换 / 删除标签页，每页初始为空且互不影响',
    'Ctrl+Z / Ctrl+Shift+Z 撤销重做字段编辑',
    'Ctrl+Z / Ctrl+Shift+Z 撤销重做卡片移动',
    '缩放 / 100% / 适应全部按钮改变当前页视野',
    '深色 / 浅色主题切换并持久化',
  ]),
  s(12, '重启恢复', [10, 11], [
    '点击自绘关闭按钮关闭窗口',
    '重启后项目、主题、当前标签页和修改过的数据恢复',
  ]),
  s(13, '表格自适应列宽', [8], [
    '示例「配方」表按字段类型分配列宽（根宽 1088）且表头/单元格严格对齐',
    '隐藏 100px 的「每批耗时」列后根宽减少 100，恢复后回到 1088',
    '不等宽列真实拖拽排序：提交 columnOrder、根宽不变且宽度跟随字段类型',
  ]),
  s(14, '900px 窄窗口基础检查', [], [
    '左栏 + 检查器不遮 Rail，底栏标签与缩放读数仍可见',
  ]),
  s(15, '左栏大类 / 小类与自定义枚举列表', [], [
    '恢复 1440×900 并重新载入干净示例工程',
    '物品大类：真实小类在前，示例全部已分类不渲染未分类条目；点矿物后侧栏筛选且出现小类编辑按钮',
    '再次点击已选中的矿物：取消选中（清除高亮）并收起 Sidebar，Rail 保持物品分类菜单；再点恢复列表',
    '配方 / 建筑大类小类与数量正确',
    '枚举模式只列自定义类型「科技」，三个内置类型全部排除',
  ]),
  s(16, '小类新建、重命名、删除与添加预设', [15], [
    '新建小类自动选中空小类，添加物品自动归入该小类',
    '重命名小类：头部 / Rail / 元素分类值同步迁移',
    '删除被引用小类被拒绝并提示；删除元素后空小类可删，不打开设置且不渲染未分类条目',
  ]),
  s(17, '检查器标题 h2 / 笔按钮 / 行内编辑', [], [
    '默认显示 h2 标题 + 笔按钮，没有编辑输入框',
    '点笔按钮进入编辑：自动聚焦全选，Esc 取消不写入',
    '空名 / 重名错误提示，Enter 失败保持编辑、失焦失败退回标题',
    'Enter 改名成功：标题 / 卡片 / 文件同步',
  ]),
  s(18, '右键空白创建：卡片 / 表格，双击不弹菜单', [], [
    '双击空白不弹菜单；右键空白创建卡片成功且靠近右键位置',
    '右键空白创建表格成功；右键卡片 / 表格不弹创建菜单',
  ]),
  s(19, '多选表格：Shift 单击、框选、混选拖动与删除', [], [
    '新建空白页并右键创建卡片与两张表格',
    'Shift 单击选中两张表格：计数正确、仅表格没有副本按钮',
    'Shift 框选空白矩形选中两张表格',
    '卡片 + 表格混选：计数、拖动同步位移、删除所选清空两者',
  ]),
  s(20, '小数刻度死区：吸附范围与设置校验', [], [
    '内置「每批耗时」刻度 [15,45,75,105]、0..120 死区 12，吸附/死区外保留',
    '设置面板显示死区半径；非法刻度保存被拒且保留面板，合法相切可保存',
  ]),
  s(21, '干净示例工程截图', [], [
    '载入干净示例工程并重拍 30 / 32 / 33 / 34',
  ]),
  s(22, 'CSS 层叠 / 布局回归守卫', [], [
    '开关与按钮保留边框和底色（防止 @layer 回归）',
    '左栏「新增大类」弹层可见、可点（防止 overflow 裁剪回归）',
    '检查器不越出视口且不遮挡底栏缩放控件',
  ]),
];

export const SECTION_BY_ID = new Map(SECTIONS.map((section) => [section.id, section]));

/**
 * 套件耗时权重（秒）。仅用于 LPT 启动顺序调度，不影响正确性、断言或等待语义。
 * 来源：2026-12-26 本机 Linux 24 核 30GB、新默认窗口策略（mapped-inactive）下的逐套单套实测
 *（`run.mjs <suite> --jobs 1 --no-build --no-docs`，日志 `.tmp/optimization/mapped-single-*.log`，
 * 汇总 `mapped-single-summary.log`）中 runner 打印的单套墙钟，取一位小数；仅用于调度估算。
 * 这是随套件结构、等待与窗口策略变化的估算：改动套件流程 / 等待 / 窗口策略后应重测。
 * 机器性能不同不必精修；只需保持「长时间套件先启动」的相对关系。
 */
export const SUITE_SECONDS = {
  'file-lifecycle': 17.6,
  'inspector-fields': 17.5,
  'rail-responsive': 13.4,
  'boot-builder': 13.1,
  'docs-css': 10.8,
  'creation-multiselect': 10.7,
  'sample-drag': 9.6,
  'inspector-inline-ticks': 8.6,
  'refs-copy': 7.5,
  'table-width': 6.6,
};

const suites = [
  {
    id: 'boot-builder', title: '首启空画布 → 内置物品 → 自定义枚举 schema',
    setup: '全新空 userData；真实 UI 首启，创建 3 个物品与「测试枚举」8 字段',
    sections: [1, 2, 3], seed: null, fixtureMeta: null, produces: 'after-03-schema.json', docs: false,
  },
  {
    id: 'inspector-fields', title: '检查器 8 种字段 + 自定义卡片 / 创建菜单 / 自定义表格',
    setup: '复制 after-03-schema 到套件 temp，经真实「打开工程」UI 打开副本',
    sections: [4, 5], seed: 'after-03-schema.json', fixtureMeta: null, produces: null, docs: false,
  },
  {
    id: 'sample-drag', title: '示例工程、引用箭头与右键拖拽写引用',
    setup: '真实菜单「打开示例文件」；仅选 7 时先由 setup 载入示例',
    sections: [6, 7], seed: null, fixtureMeta: null, produces: 'after-07-drag.json', docs: false,
  },
  {
    id: 'table-width', title: '表格行 / 列 / 字典与按字段类型的自适应列宽',
    setup: '复制 after-07-drag 到套件 temp，经真实「打开工程」UI 打开副本',
    sections: [8, 13], seed: 'after-07-drag.json', fixtureMeta: 'dragSheetName', produces: 'after-08-table.json', docs: false,
  },
  {
    id: 'refs-copy', title: '引用网络：自动扩展、删除保护与多选复制',
    setup: '复制 after-08-table 到套件 temp，经真实「打开工程」UI 打开副本',
    sections: [9], seed: 'after-08-table.json', fixtureMeta: 'dragSheetName', produces: 'after-09-refs.json', docs: false,
  },
  {
    id: 'file-lifecycle', title: '工程文件导出 / 写回 / PNG，标签页 / 撤销 / 主题，重启恢复',
    setup: '复制 after-09-refs 到套件 temp，经真实「打开工程」UI 打开副本',
    sections: [10, 11, 12], seed: 'after-09-refs.json', fixtureMeta: 'dragSheetName', produces: null, docs: false,
  },
  {
    id: 'rail-responsive', title: '900px 窄窗口、左栏大类 / 小类与右侧小类管理',
    setup: '启动后真实菜单载入示例工程；15 自己恢复 1440×900 并重新载入干净示例',
    sections: [14, 15, 16], seed: null, fixtureMeta: null, produces: null, docs: false,
  },
  {
    id: 'inspector-inline-ticks', title: '检查器标题行内编辑与小数刻度死区设置',
    setup: '启动后真实菜单载入干净示例工程',
    sections: [17, 20], seed: null, fixtureMeta: null, produces: null, docs: false,
  },
  {
    id: 'creation-multiselect', title: '右键空白创建卡片 / 表格与多选表格',
    setup: '启动后真实菜单载入干净示例工程；19 自建空页',
    sections: [18, 19], seed: null, fixtureMeta: null, produces: null, docs: false,
  },
  {
    id: 'docs-css', title: '干净示例终稿截图与 CSS 层叠 / 布局回归守卫',
    setup: '固定主题初值 dark 后 reload，21 真实菜单载入干净示例；唯一写 docs 的套件',
    sections: [21, 22], seed: null, fixtureMeta: null, produces: null, docs: true,
  },
].map((suite) => {
  const sections = suite.sections.map((id) => SECTION_BY_ID.get(id));
  const checks = sections.reduce((sum, section) => sum + section.checks.length, 0);
  return {
    ...suite,
    estimatedSec: SUITE_SECONDS[suite.id],
    sections,
    sectionIds: suite.sections,
    checkCount: checks,
    localCount: checks + 1, // 每套局部结果包含自己的共享渲染守卫
  };
});

export const SUITES = suites;
export const SUITE_BY_ID = new Map(SUITES.map((suite) => [suite.id, suite]));
export const PRODUCER_CHAIN = ['boot-builder', 'sample-drag', 'table-width', 'refs-copy'];

export const TOTAL_EXPLICIT = SUITES.reduce((sum, suite) => sum + suite.checkCount, 0);
export const TOTAL_CANONICAL = TOTAL_EXPLICIT + 1;

/** 按优先级从高到低匹配；每个路径命中第一条规则。suites='all' 表示全量，[] 表示无 E2E 关联。 */
export const SOURCE_RULES = [
  { id: 'fixture.after-03-schema', globs: ['tests/fixtures/loom/after-03-schema.json'], suites: ['inspector-fields'], reason: 'inspector-fields 的种子 after-03-schema' },
  { id: 'fixture.after-07-drag', globs: ['tests/fixtures/loom/after-07-drag.json'], suites: ['table-width'], reason: 'table-width 的种子 after-07-drag' },
  { id: 'fixture.after-08-table', globs: ['tests/fixtures/loom/after-08-table.json'], suites: ['refs-copy'], reason: 'refs-copy 的种子 after-08-table' },
  { id: 'fixture.after-09-refs', globs: ['tests/fixtures/loom/after-09-refs.json'], suites: ['file-lifecycle'], reason: 'file-lifecycle 的种子 after-09-refs' },
  { id: 'fixture.meta', globs: ['tests/fixtures/loom/seeds.meta.json'], suites: ['file-lifecycle', 'table-width', 'refs-copy'], reason: '侧车动态元数据 dragSheetName（table-width/refs-copy 重生成时保留，file-lifecycle 消费）' },
  { id: 'ignore.e2e-docs', globs: ['README.md', '**/*.md', 'docs/**', 'skills/**'], suites: [], reason: '文档 / 截图输出，不改变应用行为，无 E2E 关联' },
  { id: 'ignore.e2e-self', globs: ['tests/**', 'scripts/**/README*'], suites: [], reason: 'E2E / 单元测试自身或非应用资源，无套件映射（改测试基础设施请跑 --self-check 与提交前 --all）' },
  { id: 'ignore.local-cache', globs: ['.tmp/**', '.cache/**', '.npm-cache/**', '.acl-*/**', 'release/**', 'build/**'], suites: [], reason: '本地产物 / 缓存 / 诊断输出，无 E2E 关联' },
  { id: 'core.app-shell', globs: ['src/loom/App.tsx', 'src/main.tsx', 'src/styles.css', 'src/workspace.css', 'src/styles/tokens.css'], suites: 'all', reason: '应用外壳 / 根样式 / 主题入口，影响全部套件' },
  { id: 'core.model-and-io', globs: ['src/loom/document.ts', 'src/loom/schema.ts', 'src/loom/serialize.ts', 'src/loom/types.ts', 'src/loom/fieldTypes.ts', 'src/loom/geometry.ts', 'src/loom/storage.ts', 'src/application/**'], suites: 'all', reason: '文档模型 / schema / 序列化 / 类型 / 字段注册 / 几何 / 存储 / application 层，公共且影响全部套件' },
  { id: 'core.electron', globs: ['electron/**'], suites: 'all', reason: 'Electron 主进程 / preload / 工程文件 IPC，影响全部套件' },
  { id: 'core.build', globs: ['package.json', 'package-lock.json', 'vite.config.*', 'tsconfig*.json', 'index.html', 'public/**', 'dist/**'], suites: 'all', reason: '构建配置 / 依赖 / 打包产物，保守全量回归' },
  { id: 'inspector.fields', globs: ['src/loom/components/fields/**'], suites: ['inspector-fields', 'inspector-inline-ticks'], reason: '检查器各字段控件在 8 字段交互与刻度 / 行内编辑域使用' },
  { id: 'inspector.shell', globs: ['src/loom/components/Inspector.tsx', 'src/loom/components/inspector.css'], suites: ['inspector-fields', 'inspector-inline-ticks', 'rail-responsive', 'docs-css'], reason: '检查器外壳 / 布局；窄窗布局与 docs 截图守卫也依赖' },
  { id: 'rail.sidebar-model', globs: ['src/loom/components/Rail.tsx', 'src/loom/components/Sidebar.tsx', 'src/loom/components/EnumSettingsPanel.tsx', 'src/loom/components/field-settings/**', 'src/loom/resource.ts'], suites: ['boot-builder', 'inspector-fields', 'sample-drag', 'inspector-inline-ticks', 'rail-responsive'], reason: '左栏 / 枚举设置 / 字段设置 / 资源分类：首建 schema、自定义类型、左栏筛选与窄窗域' },
  { id: 'rail.nav-css', globs: ['src/loom/components/nav.css', 'src/loom/components/enum-settings.css'], suites: ['boot-builder', 'inspector-fields', 'sample-drag', 'inspector-inline-ticks', 'rail-responsive', 'docs-css'], reason: '左栏 / 枚举设置样式；CSS 层叠与 docs 截图也覆盖' },
  { id: 'table.core', globs: ['src/loom/components/TableCard.tsx', 'src/loom/components/TableDictCell.tsx', 'src/loom/components/TableScalarCell.tsx', 'src/loom/components/TableSettingsPopover.tsx', 'src/loom/useLiftReorder.ts', 'src/loom/components/table.css'], suites: ['table-width', 'creation-multiselect', 'rail-responsive', 'docs-css'], reason: '表格布局 / 字典 / 列宽与排序；多选表格、窄屏布局与 docs 截图覆盖表格' },
  { id: 'canvas.interactions', globs: ['src/loom/components/Canvas.tsx', 'src/loom/components/ElementCard.tsx', 'src/loom/components/CreateMenu.tsx', 'src/loom/components/ReferenceChooser.tsx', 'src/loom/components/SheetTabs.tsx', 'src/loom/components/BottomBar.tsx', 'src/loom/edgePresentation.ts', 'src/loom/components/edge.css', 'src/loom/components/canvas.css'], suites: ['sample-drag', 'refs-copy', 'creation-multiselect', 'rail-responsive', 'docs-css'], reason: '画布 / 卡片 / 创建菜单 / 引用选择器 / 标签页 / 底栏 / 引用边：引用、创建、多选、窄窗与 docs 域' },
  { id: 'topbar', globs: ['src/loom/components/TopBar.tsx'], suites: ['boot-builder', 'sample-drag', 'file-lifecycle', 'docs-css'], reason: 'TopBar 菜单：首次启动 chrome、示例菜单、导出 / 打开文件与 docs 截图' },
  { id: 'sample.data', globs: ['src/loom/sample.ts'], suites: 'all-except:boot-builder,inspector-fields', reason: '示例数据影响所有使用示例的套件；boot-builder / inspector-fields 不读示例' },
  { id: 'theme', globs: ['src/loom/theme.ts'], suites: ['file-lifecycle', 'docs-css'], reason: '主题持久化在重启恢复与 docs 主题截图域' },
  { id: 'png', globs: ['src/loom/png.ts'], suites: ['file-lifecycle'], reason: 'PNG 导出仅 file-lifecycle 断言' },
  { id: 'fallback.loom-source', globs: ['src/loom/**'], suites: 'all', reason: '未特定映射的 loom 源码，未知保守全量' },
  { id: 'fallback.other-source', globs: ['src/**', 'electron/**', 'scripts/**'], suites: 'all', reason: '未特定映射的源码 / 构建脚本，未知保守全量' },
  { id: 'unknown', globs: ['**'], suites: 'all', reason: '未知路径（非明确文档 / 本地缓存类），保守全量' },
];

export function expandSuiteList(value) {
  if (value === 'all') return SUITES.map((suite) => suite.id);
  if (typeof value === 'string' && value.startsWith('all-except:')) {
    const excluded = new Set(value.slice('all-except:'.length).split(','));
    return SUITES.map((suite) => suite.id).filter((id) => !excluded.has(id));
  }
  return value;
}

export function globToRegExp(glob) {
  let out = '^';
  for (let i = 0; i < glob.length; i += 1) {
    const ch = glob[i];
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        const slashAfter = glob[i + 2] === '/';
        out += slashAfter ? '(?:.*/)?' : '.*';
        i += slashAfter ? 2 : 1;
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else if ('\\^$+.()|{}[]'.includes(ch)) {
      out += `\\${ch}`;
    } else {
      out += ch;
    }
  }
  return new RegExp(`${out}$`);
}

export function normalizeChangedPath(filePath) {
  let p = String(filePath).replaceAll('\\', '/');
  if (p.startsWith('./')) p = p.slice(2);
  p = p.replace(/^\/+/, '');
  const absoluteRoot = ROOT.replaceAll('\\', '/').replace(/\/+$/, '') + '/';
  if (p.toLowerCase().startsWith(absoluteRoot.toLowerCase())) p = p.slice(absoluteRoot.length);
  return p;
}

/** 返回该路径的套件命中（已处理 all / all-except:）。 */
export function mapChangedPath(filePath) {
  const rel = normalizeChangedPath(filePath);
  const rule = SOURCE_RULES.find((candidate) => candidate.globs.some((glob) => globToRegExp(glob).test(rel)));
  if (!rule) {
    return { path: rel, ruleId: 'unknown', suites: SUITES.map((suite) => suite.id), reason: '未知路径，保守全量' };
  }
  return { path: rel, ruleId: rule.id, suites: expandSuiteList(rule.suites), reason: rule.reason, globs: rule.globs };
}

export function defaultJobs() {
  const cores = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  // 按核数自适应（上限 8），并加内存保护：每并发套件约预留 2GB（含多份 Electron / userData）。
  const byCores = Math.min(8, Math.max(2, cores - 2));
  const totalGiB = typeof os.totalmem === 'function' ? os.totalmem() / 1024 ** 3 : 0;
  const byMem = Math.max(2, Math.floor(totalGiB / 2));
  return Math.min(byCores, byMem);
}

/**
 * LPT（Longest Processing Time first）启动顺序：jobs>1 且非串行 / 非 --update-fixtures 时
 * 按 estimatedSec 降序稳定排序（同值保持输入中的相对顺序）；否则原序返回。
 * 只决定 worker pool 的启动顺序；结果收集、flush 与 canonical 汇总仍按选择顺序。
 */
export function orderForLaunch(suiteIds, { jobs = 1, serial = false } = {}) {
  const list = [...suiteIds];
  if (serial || !(jobs > 1)) return list;
  return list
    .map((id, index) => ({ id, index, sec: SUITE_BY_ID.get(id)?.estimatedSec ?? 0 }))
    .sort((a, b) => (b.sec - a.sec) || (a.index - b.index))
    .map((entry) => entry.id);
}

export function canonicalIdsFor(suiteId, enabledSectionIds = null) {
  const suite = SUITE_BY_ID.get(suiteId);
  if (!suite) return [];
  const ids = [];
  for (const section of suite.sections) {
    if (enabledSectionIds && !enabledSectionIds.has(section.id)) continue;
    section.checks.forEach((_, index) => ids.push(`${suiteId}/s${section.id}/c${index + 1}`));
  }
  ids.push(GUARD_CANONICAL_ID);
  return ids;
}

/** 对 --only 请求做 requires 闭包；返回有序 section id 集合。 */
export function closureFor(sectionIds) {
  const closure = new Set();
  const visit = (id, trail) => {
    if (!SECTION_BY_ID.has(id)) throw new Error(`未知段落 ${id}（有效范围 1–22；23 是共享守卫）`);
    if (closure.has(id)) return;
    const section = SECTION_BY_ID.get(id);
    for (const req of section.requires) {
      if (req === id || trail.includes(req)) continue;
      visit(req, [...trail, id]);
    }
    closure.add(id);
  };
  for (const id of sectionIds) visit(id, []);
  return SECTIONS.map((section) => section.id).filter((id) => closure.has(id));
}

export function buildManifestPublic() {
  return {
    root: ROOT,
    fixturesDir: FIXTURES_DIR,
    totals: { explicit: TOTAL_EXPLICIT, guard: 1, canonical: TOTAL_CANONICAL },
    guard: { sectionId: GUARD_SECTION_ID, title: GUARD_TITLE, check: GUARD_CHECK_NAME, canonicalId: GUARD_CANONICAL_ID },
    suites: SUITES.map((suite) => ({
      id: suite.id,
      title: suite.title,
      setup: suite.setup,
      seed: suite.seed,
      produces: suite.produces,
      fixtureMeta: suite.fixtureMeta,
      docs: suite.docs,
      estimatedSec: suite.estimatedSec,
      file: `tests/e2e/loom/suites/${suite.id}.mjs`,
      checks: suite.checkCount,
      localTotalWithGuard: suite.localCount,
      sectionIds: suite.sectionIds,
      sections: suite.sections.map((section) => ({
        id: section.id, title: section.title, requires: section.requires,
        checks: section.checks, checkCount: section.checks.length,
      })),
    })),
    sourceRules: SOURCE_RULES.map((rule) => ({
      id: rule.id, globs: rule.globs,
      suites: rule.suites === 'all' ? SUITES.map((suite) => suite.id) : expandSuiteList(rule.suites),
      reason: rule.reason,
    })),
    producerChain: PRODUCER_CHAIN,
    defaultJobs: defaultJobs(),
  };
}
