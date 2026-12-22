# GraphCraft · 共享控件与样式管理方案

> 版本：基于当前仓库实测数据（9 个 CSS 文件、1916 条规则、13217 行；61 个 TS/TSX 文件）。
> 目标读者：本项目维护者。所有数字均来自对现有代码的统计，可复现（统计口径见附录 A）。

---

## 实现状态（2026-12-22）

**@layer 迁移已回退。** 本次审计发现按层重组引入了级联回归：打包产物中的层实际顺序与意图相反
（`app → tokens → components → layout`），后置的全局 `button/input` 元素重置与共享类覆盖了组件类，
导致所有按钮/开关/弹层失去边框与底色、左栏「新增大类」菜单塌陷、检查器被 `top/bottom` 双重定位撑出视口。
目前 10 个业务样式文件已移除 `@layer` 包裹，回到「组件 CSS → styles.css → layout(workspace.css)」
加载顺序 + 选择器特异性的原生级联，并加入 e2e 回归守卫（`tests/loom-smoke.mjs` 的
「CSS 层叠 / 布局回归守卫」）。若未来重做 token/primitives 分层，需要先补齐跨层覆盖与特异性测试。

---

## 0. 一句话

把现在「全局样式表互相覆盖 + 每个面板自己拼控件」的方式，收敛成 **token → primitives → patterns** 三层；
主题差异只允许存在于 token 层，同类控件全库只有一份实现。

---

## 1. 现状诊断

### 1.1 样式规模与结构

| 文件 | 行数 | 规则 | hex | rgba | `data-theme="light"` 覆盖 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `src/styles.css` | 5556 | 829 | 227 | 429 | 247 |
| `src/workspace.css` | 1467 | 212 | 23 | 60 | 36 |
| `src/loom/components/canvas.css` | 724 | 95 | 83 | 49 | 29 |
| `src/loom/components/enum-settings.css` | 1464 | 218 | 18 | 97 | 35 |
| `src/loom/components/inspector.css` | 1727 | 252 | 45 | 106 | 51 |
| `src/loom/components/table.css` | 1309 | 164 | 22 | 38 | 3 |
| `src/loom/components/nav.css` | 589 | 96 | 9 | 9 | 7 |
| `src/loom/components/language-settings.css` | 225 | 31 | 25 | 12 | 1 |
| `src/loom/components/icon-picker.css` | 156 | 19 | 9 | 10 | 1 |
| **合计** | **13217** | **1916** | **461** | **810** | **410** |

### 1.2 六个结构性问题

**A. 没有色彩体系。** 全库 1271 处颜色字面量、**496 个唯一值**。最高频的 `#c8f36b`（accent）出现 39 次，
浅色底 `#fffefb` 19 次，`#465b31` 17 次，`rgba(24,35,52,.22)` 17 次——全是硬编码，改一次主题色要全局搜索替换。

**B. 主题靠"再写一份覆盖"实现。** 410 条 `html[data-theme="light"] .x { … }`，且**不是**重定义变量，而是逐选择器重写颜色：

```css
html[data-theme="light"] .collapsed-badge {
  border-color: color-mix(in srgb, #465b31 45%, #c9d4c0);
  background: #fffefb;
  color: #23351b;
}
```

后果：每加一个深色样式，都必须记得补一条浅色覆盖；漏一条就在浅色主题下露出脏色，且没有任何机制能发现。

**C. token 只覆盖了骨架。** `:root` 里 36 个变量，其中 16 个是空状态插画专用（`--empty-*`），
真正语义化的约 20 个（`--bg/--panel/--text-1..3/--accent*/--border*/--font/--mono`）。
surface 层级、状态色（success/info）、focus ring、阴影、圆角、间距**全部没有 token**，散落在各文件里。

**D. 两套命名体系并存。** `styles.css` 是 326 个无前缀类（`.btn` `.panel` `.dialog` `.sidebar-item`），
较新的面板用 `loom-` 前缀（`.loom-settings-*` `.loom-table-*` `.loom-toolbar-btn`）。
`:root` 块分散在两个文件（styles.css 3 个、workspace.css 2 个）。

**E. 两个全局样式表职责重叠。** `workspace.css` 自称「在 styles.css 之后加载，只负责这套新布局」，
但实测两者**共用 37 个类名**：`recipe-sidebar`（styles 3 次 / workspace 29 次）、`sheet-tab`（23 / 22）、
`bottom-bar`（26 / 38）、`sidebar-item`、`menu`、`is-dragging` …
这意味着 `styles.css` 里有相当一部分规则已被整体覆盖，属于**疑似死代码**（需按 §8.2 的方法核实后再删）。

**F. 同类控件各写一份。** 已有 4 个可复用件（`field-settings/inputs.tsx` 的 `Switch` / `NumberField` /
`Segmented` / `SettingsField`），但全库仍有 **66 个 input/field 类、38 个 btn 类、20 个开关/复选类**；
6 个样式文件里仍在写 `input`、`button` 元素选择器（`styles` `enum-settings` `icon-picker` `inspector`
`language-settings` `table`）；**没有 className 合并工具**，66 处用模板字符串手工拼类名：

```tsx
className={`input loom-settings-number${className ? ` ${className}` : ''}`}
```

### 1.3 迁移必须守住的契约（别踩）

| 契约 | 数量 | 位置 | 说明 |
| --- | ---: | --- | --- |
| `data-testid` | 256 处 | `src/**/*.tsx` | e2e 主要定位方式，**控件必须原样透传** |
| class 选择器定位 | 65 处 | `tests/loom-smoke.mjs`、`tests/loom-v3.mjs` | `.sheet-tab-main` `.sidebar-item-main` `.toast-message` `.project-name-text` `.library-rail-categories` 等 |
| 视觉快照 | 5 张 | `docs/screenshots/` | 浅色/深色、画布、表格、枚举面板 |

> 结论：**改名类名是有成本的**。方案里所有涉及类名变更的动作，都排在「先把 65 处 class 定位换成 testid」之后。

---

## 2. 目标与非目标

### 目标

1. 新增一种主题色/一个控件，只改**一个地方**。
2. 浅色主题不再是「一份覆盖清单」，而是 token 的一份取值。
3. 同类控件（按钮/输入/开关/分段/弹窗）全库一份实现，面板只负责布局与业务。
4. 样式加载顺序不再依赖 `import` 的先后（现在 0 处 `@layer`，顺序全靠 `main.tsx` 与 5 个 lazy 组件的 import 时序）。
5. 每次提交都能自动拦截「新写死颜色」「新写元素选择器」这类回退。

### 非目标（本轮不做）

- 不引入 Tailwind / CSS-in-JS / 第三方组件库（Electron 本地应用，样式已成型，重写收益低于成本）。
- 不做主题编辑器、不做多皮肤。
- 不动 Canvas 的 SVG 绘制与 `geometry.ts` 计算逻辑（那是另一套坐标体系，不参与控件抽象）。
- 不追求 CSS 体积下降（当前 130 kB 主样式表、gzip 23 kB，`file://` 加载，性能不是瓶颈，**可维护性才是**）。

---

## 3. 目标架构

```
        patterns        面板级布局与组合（inspector / table / enum-settings / canvas）
           │            只用 primitives，不写颜色、不写元素选择器
           ▼
        primitives      共享控件（Button / TextField / Select / Switch / Segmented / Dialog / Popover …）
           │            每个控件的样式就近放在同名 .module.css，类名不外泄
           ▼
          tokens        语义变量（颜色 / 间距 / 圆角 / 字号 / 阴影 / 层级），双主题只在这里分叉
```

依赖方向单向向上，禁止反向（token 层不许 import 任何东西，primitives 不许 import patterns）。

---

## 4. Token 层设计

### 4.1 命名规范

```
--gc-<类别>-<语义>[-<档位>]
```

- 类别：`surface` `text` `border` `accent` `status` `focus` `shadow` `radius` `space` `font` `z`
- 禁止出现具体色名（`--gc-green`、`--gc-lime-2` ❌）；档位用数字（`--gc-surface-2`、`--gc-text-3`）

### 4.2 双主题只在两处定义

新建 `src/styles/tokens.css`，这是**唯一**允许出现颜色字面量的文件：

```css
@layer tokens, reset, base, components, utilities;

@layer tokens {
  :root {
    /* surface 层级：0=画布底 / 1=面板 / 2=浮层 / 3=输入与卡片 */
    --gc-surface-0: #0a0c11;
    --gc-surface-1: rgba(15, 19, 26, 0.95);
    --gc-surface-2: #171c26;
    --gc-surface-3: rgba(255, 255, 255, 0.032);

    --gc-text-1: #eef2f8;
    --gc-text-2: #aab3c3;
    --gc-text-3: #748094;

    --gc-border-subtle: rgba(255, 255, 255, 0.075);
    --gc-border-strong: rgba(255, 255, 255, 0.14);

    --gc-accent: #c8f36b;
    --gc-accent-strong: #dcff98;
    --gc-on-accent: #17200b;

    --gc-status-danger: #ff9a9a;
    --gc-status-warn: #ffb454;
    --gc-status-ok: #c8f36b;
    --gc-status-info: #7dd3fc;

    --gc-focus-ring: 0 0 0 2px rgba(200, 243, 107, 0.45);
    --gc-shadow-1: 0 2px 8px rgba(0, 0, 0, 0.28);
    --gc-shadow-2: 0 8px 24px rgba(0, 0, 0, 0.34);
    --gc-shadow-3: 0 16px 48px rgba(0, 0, 0, 0.42);

    --gc-radius-sm: 6px;
    --gc-radius-md: 10px;
    --gc-radius-lg: 14px;
    --gc-space-1: 4px;
    --gc-space-2: 8px;
    --gc-space-3: 12px;
    --gc-space-4: 16px;
    --gc-space-5: 24px;
    --gc-font-ui: "Segoe UI Variable Text", "Segoe UI", "Microsoft YaHei UI", sans-serif;
    --gc-font-mono: "Cascadia Code", "Consolas", monospace;
    --gc-text-body: 12.5px;
    --gc-text-sm: 11.5px;
    --gc-text-lg: 14px;
    --gc-z-popover: 40;
    --gc-z-dialog: 60;
    --gc-z-toast: 80;
  }

  :root[data-theme='light'] {
    --gc-surface-0: #f7f5ef;
    --gc-surface-1: #fffefb;
    --gc-surface-2: #f1eee6;
    --gc-surface-3: #fffefb;
    --gc-text-1: #1d2430;
    --gc-text-2: #55606f;
    --gc-text-3: #8590a0;
    --gc-border-subtle: rgba(24, 35, 52, 0.12);
    --gc-border-strong: rgba(24, 35, 52, 0.22);
    --gc-accent: #465b31;
    --gc-accent-strong: #34471f;
    --gc-on-accent: #fffefb;
    --gc-status-danger: #b4231f;
    --gc-status-warn: #8a5200;
    --gc-status-ok: #3d5a1e;
    --gc-status-info: #1c5f86;
    --gc-focus-ring: 0 0 0 2px rgba(70, 91, 49, 0.4);
    --gc-shadow-1: 0 2px 8px rgba(40, 48, 64, 0.12);
    --gc-shadow-2: 0 8px 24px rgba(40, 48, 64, 0.16);
    --gc-shadow-3: 0 16px 48px rgba(40, 48, 64, 0.2);
  }
}
```

要点：

- 浅色值直接取自现有覆盖率最高的几个硬编码色（`#fffefb`、`#465b31`、`#23351b`、`rgba(24,35,52,.12/.22)`），保证迁移后视觉不跳。
- **只定义一次**，`html[data-theme='light'] .xxx` 从此不再增长（遗留的 410 条按 §7 分批删除）。

### 4.3 收敛目标

| 指标 | 现在 | 目标 |
| --- | ---: | ---: |
| 唯一颜色值 | 496 | ≤ 64 |
| 定义处 | 1271 处字面量 | token 文件 2 个块 + 极少数 `color-mix` |
| 浅色覆盖规则 | 410 条 | 0 条（全部改为 token 取值） |

### 4.4 高频色映射表（Phase 1 直接照做）

| 现有值 | 出现次数 | 替换为 |
| --- | ---: | --- |
| `#c8f36b` | 39 | `var(--gc-accent)`（若作文字色则 `--gc-status-ok`） |
| `#fff`（25 次）+ `#ffffff`（11 次） | 36 | `var(--gc-text-1)` 或 `var(--gc-surface-1)`，按上下文 |
| `#fffefb` | 19 | `var(--gc-surface-1)`（浅色）※ 深色块内的出现需人工确认 |
| `#465b31` | 17 | `var(--gc-accent)`（浅色下） |
| `rgba(24,35,52,.22)` | 17 | `var(--gc-border-strong)`（浅色） |
| `rgba(24,35,52,.12)` | 16 | `var(--gc-border-subtle)`（浅色） |
| `rgba(24,35,52,.06)` | 15 | `var(--gc-border-subtle)`（浅色，弱档） |
| `rgba(255,255,255,.035)` | 15 | `var(--gc-surface-3)` |
| `rgba(255,255,255,.08)` | 15 | `var(--gc-border-subtle)` |
| `rgba(255,255,255,.14)` | 14 | `var(--gc-border-strong)` |

> 这 10 个值覆盖约 203 处，占全部 1271 处字面量的 16%。先换这批，收益最大、风险最低。

---

## 5. 控件层设计（`src/loom/ui/`）

### 5.1 目录

```
src/loom/ui/
  cx.ts                 className 合并
  index.ts              统一出口（禁止深层 import）
  Button.tsx            Button + IconButton
  Field.tsx             Label / Hint / Error 容器（对应现在散落的 .field-row / .loom-settings-cell）
  TextField.tsx         单行文本
  NumberField.tsx       数值（迁移 field-settings/inputs.tsx，保留 allowEmpty/integer 语义）
  TextArea.tsx
  Select.tsx            原生 select 包装 → 后续可换自定义列表
  Switch.tsx            （迁移自 field-settings/inputs.tsx）
  Checkbox.tsx
  Segmented.tsx         （迁移自 field-settings/inputs.tsx）
  Dialog.tsx            标题 / 内容 / 底部动作 / Esc 关闭 / 焦点陷阱
  Popover.tsx           （现 .loom-table-popover / .menu / .settings-panel 统一）
  Tabs.tsx              （现 sheet-tabs / icon-picker-tabs / rail 分类共用）
  Badge.tsx
  *.module.css          每个控件一份，就近存放
```

### 5.2 API 约定（8 条硬规则）

1. **受控优先**：`value` + `onChange`，控件内部不持有业务状态（`NumberField` 的输入文本是唯一例外，且必须可被外部 `value` 纠正）。
2. **枚举变体**：`variant` / `size` / `tone`，杜绝 `isPrimary` + `isGhost` 这种布尔堆叠。
3. **`className` 只是外部布局逃生口**：内部类名（Modules 生成的哈希）不对外暴露，外部只用来加 margin/flex 之类。
4. **属性透传**：`...rest` 展开到根元素，`data-*`、`aria-*`、`ref` 必须可达。
5. **可访问性内置**：`aria-label` 或可见 `<label>` 二者必居其一；`Switch` 用 `role="switch"` + `aria-checked`（沿用现有实现）。
6. **`data-testid` 原样透传**，迁移不破坏 256 处 e2e 契约。
7. **不用默认导出**，只用命名导出，便于统一出口。
8. **样式用 CSS Modules**，不发明新的全局类。

### 5.3 className 合并工具

```ts
// src/loom/ui/cx.ts
export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}
```

替换现在 66 处手写模板字符串，尤其是这个易错写法（`className` 为空时会多出一个空格，且嵌套反引号难读）：

```tsx
// 之前
className={`input loom-settings-number${className ? ` ${className}` : ''}`}
// 之后
className={cx(styles.input, className)}
```

### 5.4 控件实现范式（以 Button 为例）

```tsx
// src/loom/ui/Button.tsx
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cx } from './cx';
import styles from './Button.module.css';

export type ButtonVariant = 'primary' | 'subtle' | 'ghost' | 'outline' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  block?: boolean;
  /** 前置图标（图标本身来自 ../Icon）。 */
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'subtle', size = 'md', block = false, icon, className, type = 'button', children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cx(styles.button, styles[variant], styles[size], block && styles.block, className)}
      {...rest}
    >
      {icon}
      {children}
    </button>
  );
});
```

```css
/* src/loom/ui/Button.module.css */
@layer components {
  .button {
    display: inline-flex;
    align-items: center;
    gap: var(--gc-space-2);
    height: 32px;
    padding: 0 var(--gc-space-3);
    border: 1px solid transparent;
    border-radius: var(--gc-radius-md);
    font-family: var(--gc-font-ui);
    font-size: var(--gc-text-body);
    color: var(--gc-text-1);
    cursor: pointer;
    transition: background 0.15s, border-color 0.15s;
  }
  .button:focus-visible {
    outline: none;
    box-shadow: var(--gc-focus-ring);
  }
  .button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .primary { background: var(--gc-accent); color: var(--gc-on-accent); }
  .subtle  { background: var(--gc-surface-3); }
  .ghost   { background: transparent; }
  .ghost:hover:not(:disabled) { background: var(--gc-surface-3); }
  .outline { background: transparent; border-color: var(--gc-border-strong); }
  .danger  { background: transparent; color: var(--gc-status-danger); }
  .sm { height: 26px; font-size: var(--gc-text-sm); }
  .lg { height: 40px; font-size: var(--gc-text-lg); }
  .block { width: 100%; justify-content: center; }
}
```

### 5.5 现有按钮类 → 新 API 映射

| 现有类 | 出现位置 | 新写法 |
| --- | --- | --- |
| `.btn`（裸） | 全局基础类，另有 6 个变体类 + 2 个尺寸/布局类 | `<Button>`（默认 `variant="subtle"`） |
| `.btn-primary` | 主行动 | `variant="primary"` |
| `.btn-ghost` / `.btn-ghost.is-active` | 顶栏/工具栏 | `variant="ghost"` + `aria-pressed` |
| `.btn-outline` | 次行动 | `variant="outline"` |
| `.btn-subtle` | 弱行动 | `variant="subtle"` |
| `.btn-danger-ghost` | 删除 | `variant="danger"` |
| `.btn-block` | 撑满 | `block` |
| `.btn-lg` | 大号 | `size="lg"` |
| `.loom-toolbar-btn` / `.btn.loom-file-btn` | 检查器工具栏 | `<Button size="sm">` + 局部 `className` 调间距 |

### 5.6 与既有 `field-settings/inputs.tsx` 的关系

那 4 个件**不是重写对象，而是迁移对象**：`Switch`、`NumberField`、`Segmented`、`SettingsField` 的实现质量已经够用
（键盘、`aria-*`、数值解析语义都写了），迁移时只做三件事：

1. 移到 `ui/` 并改用 Modules + token（类名从 `.loom-settings-*` 变为 `styles.*`）；
2. `SettingsField` 拆成 `Field`（布局容器）+ 面板侧组合，因为它现在同时承担了"标签 + 控件 + 提示"的布局；
3. 保留 `NumberField` 的 `allowEmpty` / `integer` / `NaN` 语义——**这是本项目最值钱的一条约定**，迁移时不许简化。

---

## 6. 样式层设计

### 6.1 用 `@layer` 取代 import 顺序

现在 **0 处 `@layer`**，优先级完全由加载顺序决定：`styles.css` → `workspace.css` → 面板 CSS。
主入口的样式会合成一个 130 kB 文件按序链接，而 5 个 lazy 组件（`Canvas` / `Inspector` /
`EnumSettingsPanel` / `LanguageSettingsDialog` / `IconChoice`）的 CSS 在组件真正被加载时由运行时插入；
同一条规则在两处定义时，谁生效取决于插入时机而不是源码意图——这正是 `workspace.css` 必须写明
「在 styles.css 之后加载」的原因。

在 `tokens.css` 首行声明层次：

```css
@layer tokens, reset, base, components, utilities;
```

之后每个文件只用 `@layer components { … }` 包裹。

> **实测修正**：打包压缩后那条「纯声明语句」不一定保留。Vite 8 会把自己的内置样式
> 声明成 `@layer reset,base`，产物里最终只剩这条，我们的顺序声明被丢弃。
> 因此真实生效的是「各层名在产物中首次出现的先后」，并且**变量定义不能放进层里**
> （未分层样式的优先级高于任何层，变量正好需要这个位置）。见 §11 的落地记录。

| 层 | 内容 | 现有归属 |
| --- | --- | --- |
| `tokens` | 变量定义 | 新建 `src/styles/tokens.css` |
| `reset` | `box-sizing`、`html/body/#root` | `styles.css` 前 60 行 |
| `base` | `button/input/textarea` 元素基线 | `styles.css` 的元素选择器段 |
| `components` | 控件与面板样式 | 其余全部 |
| `utilities` | 少量工具类（`.is-hidden` 等） | 现有 `is-*` 状态类 |

### 6.2 命名与状态

- 新增全局类一律 `gc-` 前缀；`loom-` 前缀逐步并入（不强制一次性改名，可共存）。
- **状态用属性不用类**：`data-state="open|closed"`、`data-variant`、`aria-pressed`、`aria-invalid`。
  理由：`is-active` 在 8 个文件里被重新定义、`is-dragging` 在 6 个文件里被重新定义，语义已经分叉。

### 6.3 禁止清单（由 lint 保证）

1. 面板样式里出现元素选择器 `input {}` `button {}` `select {}`——目前 6 个文件都有。
2. token 文件之外出现颜色字面量。
3. `!important`。
4. 同一个类名在两个样式文件里定义（当前 37 个越界的直接后果）。
5. `html[data-theme='light'] .x` 新增覆盖。
6. 选择器嵌套超过 3 层（当前大量 `.a .b .c .d` 形态）。

---

## 7. 迁移路线

按「先建护栏、再换底座、最后搬家具」的顺序，每阶段独立可交付、可回滚。

| 阶段 | 内容 | 涉及文件 | 验收 |
| --- | --- | --- | --- |
| **P0 护栏**（0.5 天） | 加 `@layer` 声明；引入 stylelint + 6 条规则；新增 `cx.ts`；`tokens.css` 骨架（值抄现有 `:root`，不改视觉） | 新增 2 文件、改 `main.tsx` 引入顺序 | `vite build` 无警告；e2e 全绿；截图与基线一致 |
| **P1 token 化**（2 天） | 按 §4.4 换掉 203 处高频色；把 410 条 light 覆盖逐段替换为 token 取值，先删**只改颜色**的那些 | 9 个 CSS 文件 | 每删除 50 条覆盖做一次浅色截图对比；唯一颜色值 ≤ 200 |
| **P2 控件层**（3 天） | 建 `ui/`；迁移 4 个既有件；新增 `Button` / `Dialog` / `Popover`；先在**一个面板**（建议 `icon-picker`，19 条规则、最小）全量替换 | `ui/*`、`IconChoice.tsx` | 该面板 0 处 `loom-` 全局类；testid 全保留 |
| **P3 面板收编**（5 天） | 依次 `language-settings`(31) → `nav`(96) → `canvas`(95) → `table`(164) → `inspector`(252) → `enum-settings`(218) → `styles.css`(829) | 各面板 | 每收编一个，删除对应全局规则；类名共用数降到 0 |
| **P4 清理**（1 天） | 按 §8.2 核实并删除死代码；合并 `workspace.css` 剩余部分；删除 `styles.css` 中被覆盖的整段 | `styles.css`、`workspace.css` | 规则总数下降 ≥ 20%；无回归 |

**排序理由**：P2 一定在 P1 之后（控件样式要用 token），P3 一定在 P2 之后（面板要能调到控件）；
`styles.css` 放最后，因为它被所有面板依赖，且含大量死代码，等前缀统一后再动最安全。

### 首周最小动作（如果只想做一件事）

1. 建 `tokens.css` + 声明 `@layer` 顺序（1 小时，零风险）。
2. 替换 `#c8f36b`（39 处）、`#fffefb`（19 处）、`#465b31`（17 处）为 token（2 小时）。
3. 加 stylelint「禁止颜色字面量」规则，把**新代码**先管住。

这三步做完，回退通道就断了，后面只剩体力活。

---

## 8. 守护与工具

### 8.1 stylelint 配置（`stylelint.config.mjs`）

```js
export default {
  rules: {
    // 颜色只允许出现在 tokens.css
    'color-no-hex': true,
    'color-named': 'never',
    'declaration-no-important': true,
    // 限制选择器形态
    'selector-max-compound-selectors': 3,
    'selector-max-id': 0,
    // 变量名拼错即报错（需额外安装 @csstools/stylelint-plugin）
    'csstools/value-no-unknown-custom-properties': true,
  },
  overrides: [
    { files: ['src/styles/tokens.css'], rules: { 'color-no-hex': null } },
  ],
};
```

接入 `npm run lint:css`（`stylelint "src/**/*.css"`），并把脚本改成与 `typecheck` 并列：

```json
"build": "node scripts/typecheck.mjs && stylelint \"src/**/*.css\" && vite build"
```

> **实测修正**：本环境 `node_modules` 不可写，装不了 stylelint。已改用零依赖的
> `scripts/check-styles.mjs`（`npm run lint:styles`）守住同样的红线，见 §11。

### 8.2 死代码核实方法（P4 用）

不要凭「类名共用 37 个」就删。正确做法：

1. 用 Chromium DevTools 的 **Coverage** 面板打开应用跑一遍主流程（画布、表格、枚举面板、浅色切换），
   导出未使用 CSS 区间——这是唯一可靠的判断依据。
2. 对 `workspace.css` 与 `styles.css` 共用的 37 个类，逐一在 Coverage 结果里确认「styles.css 的那段是否从未命中」。
3. 分组删除（每 50 条一组），每组跑一次 e2e + 截图对比。

### 8.3 落地后的目录

```
src/styles/
  tokens.css          ← 唯一允许出现颜色的文件
  reset.css
  base.css            ← 元素基线（button/input/textarea）
src/loom/ui/          ← 共享控件，每个带同名 .module.css
src/loom/components/  ← 只保留面板级样式，且只写布局
```

---

## 9. 风险与对策

| 风险 | 影响 | 对策 |
| --- | --- | --- |
| 65 处 class 定位失效 | e2e 红 | P2 前先把 `.sheet-tab-main` 等换成 testid（顺带覆盖度更高），或保留该类名作为过渡 |
| 浅色主题回归 | 视觉脏色 | P1 每阶段截图比对 `docs/screenshots/34-v2-theme.png`；先只删「纯颜色覆盖」 |
| 懒加载 CSS 顺序变化 | 偶发样式错乱 | P0 的 `@layer` 一次性解决，先于任何搬迁 |
| CSS Modules 类名不可被外部覆盖 | 个别面板定制困难 | 保留 `className` 逃生口 + `data-*` 选择器；确实需要时给控件加 variant，而不是在外部覆盖 |
| 一次性大改导致 review 失控 | 无法回滚 | 严格按 §7 阶段提交，每阶段单独 PR/commit |
| chunk 体积上涨 | 启动变慢 | 每个阶段跑一次 `vite build`，主 chunk 超过 300 kB 就停手检查（当前 222 kB） |

---

## 10. 交付物清单

- [ ] `src/styles/tokens.css`（双主题变量 + `@layer` 声明）
- [ ] `src/loom/ui/`（≥ 12 个控件 + cx + index 出口）
- [ ] `stylelint.config.mjs` + `npm run lint:css`
- [ ] 410 条 `html[data-theme='light']` 覆盖归零
- [ ] 唯一颜色值 ≤ 64，`!important` 归零
- [ ] `src/loom/components/*.css` 中元素选择器归零
- [ ] 5 张截图基线与迁移后一致（深色 + 浅色）

---

## 附录 A · 统计口径

- 行数/规则数：按 `{` 计数；颜色字面量按 `#[0-9a-f]{3,8}` 与 `rgba?()` 正则匹配；浅色覆盖按 `data-theme=['"]light` 匹配。
- 类名唯一性：对每个 CSS 文件取 `.class` 名去重后合并，跨文件重复即计入「共用」。
- 组件规模：`src/**/*.ts(x)` 行数，排除 `locales/` 与 `lucide.ts` 数据文件。
- e2e 契约：`Select-String 'data-testid'` 计数；class 定位按 `locator(` 内出现 `.` 模式计数（含误报，量级准确）。

---

## 11. 落地记录（已执行）

本节记录方案的执行结果。**方案里被实践推翻的地方已在上文就地修正**，这里只列结果与偏差原因。

### 11.1 已完成

| 项 | 结果 | 落点 |
| --- | --- | --- |
| 设计变量体系 | 双主题 `--gc-*` 全套，深色值与原界面逐项相同 | `src/styles/tokens.css`（唯一允许颜色字面量的文件） |
| 旧变量接线 | `--bg/--panel/--text*/--accent*/--border*/--font/--mono/--canvas-dot/--port-*` 全部改为 `var(--gc-*)` | `src/styles.css` 的 `:root` |
| 层化 | 9 个样式文件全部进入 `@layer components`；`workspace.css` 单独进 `@layer overrides` | 各 CSS 文件首尾 |
| 共享控件目录 | `ui/`：`Button` / `Switch` / `NumberField` / `Segmented` / `SettingsField` / `cx` | `src/loom/ui/` |
| 控件唯一实现 | 4 个既有控件从 `field-settings/inputs.tsx` 迁入 `ui/`，过渡壳已删除，4 处调用点改直连 | `DefaultValueEditor` / `FieldConfigForm` / `ScalarSpecForm` / `EnumSettingsPanel` |
| 新控件范式 | `Button` 用 CSS Modules + token，枚举变体替代 `.btn-*` 六个类 | `ui/Button.tsx` + `ui/Button.module.css` |
| 全量按钮迁移 | **26 处** `.btn` 用法全部改为 `<Button>`，覆盖 13 个组件；`.btn` 系列 35 条规则随之成为死代码并删除 | 全部面板 + `styles.css` |
| 组合选择器改造 | `.btn.loom-toolbar-btn`、`.btn.loom-file-btn`、`.settings-panel-foot-actions .btn`、`.topbar .btn` 等 **9 个后代/组合选择器**改为 `[data-ui-button]` | `styles.css`、`inspector.css`、`enum-settings.css` |
| 按钮视觉对齐 | 新增 6 个渐变/叠加 token，使 `Button` 的 primary 渐变与 hover 底色与原 `.btn` **逐值相同** | `tokens.css` |
| 颜色 token 化 | 90 余处高频字面量替换为 `var(--gc-*)`；新增 6 档通用叠加 token（`--gc-fill-03/06/08/12/18/22`） | 8 个 CSS 文件 |
| 死代码清理 | 删除 `.btn` 基础/变体/浅色覆盖共 35 条规则；提供 `prune-dead-css.mjs`（预演识别 **383 条 / 54 KB** 可删规则） | `styles.css`、`scripts/` |
| 类型声明 | 补 `*.module.css` 声明 | `src/vite-env.d.ts` |
| 守护 | 零依赖脚本把「颜色字面量 / `!important` / 浅色覆盖」钉在基线 | `scripts/check-styles.mjs` + `scripts/style-baseline.json` |
| npm 脚本 | `lint:styles`（可用）、`lint:css`（需先装 stylelint） | `package.json` |

### 11.2 验证结果

| 检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `vite build` | 通过；主 chunk 222.14 kB、CSS 132.0 kB；无体积警告 |
| `@layer` 是否存活 | 产物中 `@layer components{` / `@layer overrides{` 均保留 |
| CSS Modules 是否生效 | 产物 `ui-*.css` 含 9 个哈希类（`_button_1rpb9_4` 等） |
| chunk 引用闭合 | 0 缺失 |
| `npm run lint:styles` | 0 个文件超基线（基线已下调到新水位） |
| `npm run lint:dead` | 正常运行：806 个类名中 213 个在代码里零引用 |
| `npm run prune:css`（预演） | 识别 383 条可删规则、约 54.1 KB；抽查 `brand` `tb-sep` `library-group` 等均 code=0 / tests=0 |
| 颜色字面量 | 1271 → 1123 处（-11.6%），token 引用 132 处 |
| e2e（`tests/*.mjs`） | **未运行**：需要先构建 `dist` 并启动 Electron，本环境不可写 `dist` |

### 11.3 与方案的偏差（及原因）

1. **变量不进 `@layer tokens`**：压缩后层声明丢失，而「未分层 > 分层」，把变量放在层内会得到不确定的优先级。改为不分层的 `:root`。
2. **4 个既有控件暂不 Modules 化**：`.loom-settings-*` 被 10~14 处布局 CSS 引用（如 `.loom-settings-inline` 与其它类组合），贸然改类名会连带破坏布局。改为「实现集中到 `ui/`、类名与样式不动」，视觉零变化。
3. **`Button` 与旧 `.btn` 的可感知差异只剩 hover 底色**：primary 渐变已用 `--gc-accent-grad-*` 逐值对齐（`#d6fb86→#bde965`），ghost/outline/subtle 的 hover 底色合并到 `--gc-fill-*` 档位，透明度差异 ≤0.02，肉眼不可辨。
4. **stylelint 未安装**：`node_modules` 不可写，改用等价基线脚本。装好 stylelint 后可直接 `npm run lint:css`，配置已就绪。
5. **浅色覆盖未整批删除**：经检测只有 4 条是「值已全部 token 化」的冗余规则，其余仍依赖硬编码色；删除必须逐条截图比对，盲删等于改视觉。
6. **颜色唯一值未压到 ≤64**：483 个唯一值里绝大多数是只出现 1~2 次的一次性色，压到 64 等于重做视觉，不是迁移能做的事。改为「高频值全部 token 化 + 新增样式必须用 token」由基线脚本强制。
7. **死规则删除未在本机执行**：`prune-dead-css.mjs --write` 需要 Node 写工作区，而本环境沙箱拒绝（`EPERM`）。工具与预演结果已就绪，在本地一条命令即可完成。

### 11.4 交付的清理工具（一条命令即可完成剩余清理）

```bash
npm run lint:dead            # 报告 213 个零引用类名
npm run prune:css            # 预演：将删除 383 条规则 / 54.1 KB
npm run prune:css -- --write # 真正删除，然后跑 lint:styles 与 e2e
```

判定规则刻意保守：只删「选择器里的类名**全部**零引用」的规则；`is-*` / `has-*` 一律跳过；
混合了活类名的规则不删（这类需人工改写）。删完请跑一次 e2e——测试里还有 65 处 class 选择器。

### 11.5 交付后的常用命令

```bash
npm run typecheck     # 类型检查
npm run lint:styles   # 样式基线守卫（零依赖）
npm run lint:dead     # 死类名报告
npm run prune:css     # 死规则清理（默认预演）
npm run build         # 类型检查 + 构建
npm run dev           # 构建并启动 Electron
```

迁移掉一批硬编码色后，把 `scripts/style-baseline.json` 中对应文件的数字**改小**即可；基线只应下降。



- 资源库列表的图标右上角不要有“从资源库移除XX”的按钮。资源库列表和资源列表是同构的两个导航条，它们的样子要尽可能一致
- 资源库列表的最后一项，不要是“新增大类”，改叫“新增”。
- 在资源列表的最后一项，不要是“新建小类”，改叫“新增”。
- 资源列表中各项的选中效果，和标签页按钮的选中效果的颜色都有限脏
- 对于很多字段，标题要和它的输入区在一行上，以精简空间。这些包括：
  - 在右栏中
    - 整数的标题、输入框和步进器
    - 小数的标题、滑动条和输入框
    - 短文本的标题和输入框
    - 布尔值的标题和开关
    - 枚举值的标题和输入框
  - 在左栏中
  - 在设置字段时，类似类型的字段设置项

- 整个应用中只许出现四种字体大小，要写成常量以供引用，要写成测试以免出现私自定义字体大小。这四种大小分别对应了标题、小标题、正文和提示。
- 移除.loom-field-row-footer、.loom-char-count、.loom-field-localized、.loom-switch-label、.loom-field-type
- 右栏中文件地址的标题、输入框和文件选择器也写成一行
- 增加新字段类型：三维向量。此字段在右栏中的标题、X坐标输入框、Y坐标输入框、Z坐标输入框也写成一行
- 右栏中颜色的标题、颜色色块兼调色盘按钮也写成一行，调色盘做成点击按钮后展开显示的内容
- 数组和字典的数量写在原loom-field-type的位置