# 容器显式成员归属（B 方案）实施方案

> 状态：待实施。目标读者：实施子代理。
> 背景：容器成员关系目前不落盘，每次按几何中心点动态判定（`geometry.ts#containerMembers`），
> 拖动容器时把矩形内所有对象一起带走（`Canvas.tsx#startDecorationDrag`）。
> 两个容器数据矩形重叠时，同一张卡片同时属于两个容器 → 拖任意一个都会被带走 → "抢卡片"。
> 收起态视觉盒缩到右上角（≤240×148）但数据矩形不变，放大了这个不可见的重叠。

## 目标

把容器成员关系改为 **显式持久化的数据 + 事件驱动更新**：

- 成员关系保存在容器数据里，随工程存档序列化。
- 容器拖动只带自己的显式成员，不再按几何重新捕获。
- 对象拖动落定 / 创建 / 粘贴 / 容器改尺寸时，按几何重新确定归属。
- 同一对象至多属于一个容器（排他）。
- 旧文档（无成员字段）加载时按旧几何规则一次性迁移。

## 非目标（保持现状）

- 容器收起仍是纯视图态：不改 `x/y/w/h`、不改变成员归属。
- 箭头代理投影的视觉效果、合并规则、代理锚点机制不变。
- 容器拖动仍带动其成员跟随平移。
- 不新增 UI 文案/提示。

## 1. 数据模型（`src/loom/types.ts`）

```ts
/** 容器显式成员引用。element 用 type+name；其余用 id。 */
export type ContainerMemberRef =
  | { kind: 'element'; type: string; name: string }
  | { kind: 'table'; id: string }
  | { kind: 'text-box'; id: string }
  | { kind: 'shape'; id: string };
```

`ContainerState` 增加：

```ts
/**
 * 显式成员。
 * - undefined（字段缺失）：旧文档，加载时按几何迁移为显式成员；
 * - []：显式空成员，不再迁移；
 * - 数组：唯一的成员关系来源。
 */
members?: ContainerMemberRef[];
```

`ContainerPatch` 不增加 `members`（成员只由下述模型函数/迁移改动）。

## 2. 归属规则

### R1 排他
任一对象（卡片 / 表格 / 文本框 / 形状）至多属于一个容器；容器本身不能成为成员。

### R2 归属判定（按几何，对象驱动）
给定对象当前的位置/尺寸，取中心点（与旧 `centerInsideRect` 相同：`x + w/2, y + h/2`，含边界）：

- 命中所有容器的 **数据矩形** `x/y/w/h`（与是否收起无关）。
- 命中多个：取展开矩形面积 `w*h` 最小者，与现有箭头归属规则一致；面积并列取 `sheet.containers` 中先出现者。
- 命中一个：归它。
- 不命中：无归属（从所有容器移除）。
- 卡片用 `elementRect(doc, sheet, ref)`；表格用 `tableRect(table, type)`；文本框 / 形状用自身 `x/y/w/h`。
- 参与判定的对象：卡片需类型与元素存在且当前页可见（与 `visibleElementRefs` 一致）；表格需 `enumType` 类型仍存在；文本框 / 形状存在即可。

### R3 对象位置落定（拖动结束 / 创建 / 粘贴）
对本次落定的对象集合应用 R2，更新所有容器的 `members`：旧容器移除、新容器加入、无归属则只移除。
只影响本次落定对象，不影响其他对象。

### R4 容器缩放 / 改尺寸
对容器 `C` 的尺寸变化（拖拽缩放结束、右栏检查器改 `w/h` 提交）：

- 退出：`C.members` 中中心不再落入 `C` 新矩形的对象从 `C` 移除；随后按 R2 重新判定这些对象归属（可能归入其它容器或无主）。
- 纳入：当前 **没有任何容器归属** 的对象中，中心落入 `C` 新矩形的可见对象加入 `C`。
- 不夺取：已有归属其它容器的对象不动（扩大容器不抢别人的成员）。
- 已有 `C` 成员且中心仍在新矩形内的保持。

### R5 容器移动
- 容器拖动（现有 Canvas 行为）：成员按相同世界位移平移；不重新判定归属（沿途不吸新对象）。
- 右栏检查器改容器 `x/y`：同样带动当前成员的对应成员平移（`dx,dy`）；不重新判定归属。
  说明：现状下检查器改 x/y 不带动成员，改为显式成员后会让成员"留在原地却仍属于容器"，故统一为整体移动。
- 容器收起 / 展开：不改成员。

### R6 引用完整性
- 删除卡片 / 表格 / 文本框 / 形状：成员引用从所有容器移除（可在归一化时按存在性清理；以 doc 中对象是否存在为准，不能按当前页可见性清理，隐藏的对象仍是成员）。
- 删除类型：移除该类型的 `element` 成员引用。
- 元素重命名：更新成员中 `kind: 'element'` 的 `name`。
- 类型重命名：更新成员中的 `type`。
- 删除容器：只删除容器本身与其 `members`，成员对象保留且变为无主。
- 复制 / 粘贴：
  - 卡片粘贴：新卡片按落定位置应用 R3。
  - 若存在容器复制/粘贴（当前 `duplicateRefs` 只处理卡片，实施时确认），新容器的成员引用必须重映射到新对象 id/名称，不能引用原对象。
- 撤销 / 重做：`members` 随容器对象进快照 → 天然支持：一次拖动的位置 + 归属变化必须合并为 **同一次撤销**。

## 3. 迁移与归一化（`src/loom/document.ts`、`src/loom/serialize.ts`）

- `normalizeContainers`：结构清洗成员数组（`kind` 合法、字符串非空、去重、保持原顺序）；**保留 undefined 与 [] 的区别**；未变化时复用原对象引用（现有的引用稳定逻辑不能破坏）。
- `reconcileEditor`：
  - 对 `members === undefined` 的容器：按旧几何（所有容器参与、R2 排他规则：面积最小、并列先出现）为当前页可见对象计算唯一归属并写入显式数组。
  - 迁移必须在 `provisionalSheet` 完成、箭头代理投影 / 保留集计算之前完成（它们用 `containerMembers`）。
  - 对已有成员的容器清理失效引用（对象/类型不存在）。
  - 迁移后再次 reconcile 必须引用稳定（`changed` 不因成员再次置位）。
- `containerMembers(doc, sheet, id)`：
  - 字段存在：读取显式 `members`，仍做可见性过滤（卡片类型/元素存在且本页可见、表格 enumType 存在、文本框/形状存在）。**不再按当前位置过滤**（显式成员即使落在容器矩形外也算成员）。
  - 字段缺失（未经 reconcile 的构造/测试）：回退旧几何判定（保持现有测试可用）。
- `exportProject` 序列化：**总是写出 `members` 数组**（可为空），保证"显式空"往返后不被迁移；`normalizeContainers` 读入时保留该字段。
- `createContainer`：新容器写 `members: []`（显式空，不自动吸卡片）。

## 4. 新增模型函数（建议，实施时可微调命名但需在交付说明中列出）

在 `src/loom/document.ts` 或 `src/loom/geometry.ts`（纯几何辅助放 geometry）：

```ts
export interface ContainerMemberTargets {
  elements?: ElementRef[];
  tableIds?: string[];
  textBoxIds?: string[];
  shapeIds?: string[];
}

/** R3：对象位置落定 → 重新确定归属（排他，R2）。无实际变化时返回原 state。 */
export function settleContainerMembership(state, sheetId, targets): EditorSnapshot;

/** R4：容器尺寸变化落定 → 退出 + 纳入无主（不夺取）。 */
export function settleContainerResize(state, sheetId, containerId): EditorSnapshot;

/** R5：容器位置变化 → 带动显式成员平移 (dx,dy)。 */
export function moveContainerWithMembers(state, sheetId, containerId, dx, dy): EditorSnapshot;
```

几何辅助建议放在 `geometry.ts`（纯函数、可单测）：
`containerOwnerForRect(sheet, rect)` 之类（只看 `sheet.containers` 的 `x/y/w/h`，面积最小、并列先出现）。

## 5. 消费点改造

- `src/loom/containerArrows.ts#memberContainerMap`：用显式成员建立映射；因显式已排他，无需再比面积（保留一个防御即可）。`collapsedProxyIdsForRetention` / `collapsedProxyAnchorIdMap` 自动随之改变。
- `src/loom/components/Canvas.tsx`：
  - `hiddenMembers` / `containerThumbs` / `captureContainerMembers` 继续走 `containerMembers`（新实现读显式）→ 自动跟随。
  - 拖动结束时触发归属落定（新 Canvas handler，App 传入）：
    - 卡片拖动 `startCardDrag` 的 onUp / onCancel（`started`）：elements = 本次 `bases` 的 ref，tableIds = 本次 `tableBases` 的 id。
    - 文本框 / 形状拖动 `startDecorationDrag` 的 onUp / onCancel（`started` 且非 container）：对应对象。
    - 表格拖动（`TableCard` 的 `onBeginTransient/onEndTransient`，见 Canvas 约 2488 行）：结束时的目标 = 被拖表格 + `handleTableMove` 一起移动的当前选中卡片。
    - 容器拖拽缩放 `startDecorationResize` 的 onUp / onCancel（`started` 且 `ref.kind === 'container'`）：触发容器尺寸落定。
    - 顺序：成员归属更新必须在 `handlers.onEndTransient()` **之前** 写入快照，合并进同一次撤销。
  - 容器拖动结束不触发对象落定 / 尺寸落定。
- `src/loom/App.tsx`：
  - 新增 handler 调模型函数（瞬态写入用 `setSnapshotTransient`，提交后用 `onEndTransient` 合并；区分拖拽与检查器提交）。
  - 创建入口（右键创建卡片 / 快速创建虚影 / 表格 / 文本框 / 形状、空状态新建等，实施时梳理 `addElement` + `setElementVisible` 的所有创建路径）和粘贴入口 → 合并 R3 落定到同一次提交。
  - 右栏检查器改容器（`handleChangeContainer`）：
    - `x/y` 变化 → 按 R5 带动成员平移；
    - `w/h` 变化 → 按 R4 落定尺寸；
    - 两者可能同时出现，先平移再尺寸落定；均并入同一次 mutation/撤销。
  - 收起容器时的选中清理（App 约 2935 行）用显式成员即可（走 `containerMembers`）。
- `src/loom/components/ContainerCard.tsx`：预计不用改（除非需要新的回调）。
- 可能涉及 `src/loom/components/TableView` / `TableCard`：确认表格拖动结束回调；优先在 Canvas 包装回调，避免扩大改动面。若必须改组件，在交付说明中写明。

## 6. 测试要求

### 模型测试（新增 `tests/container-members-model.mjs`，jiti 直载 TS，风格参照 `tests/container-arrows-model.mjs`）
覆盖：
1. R2 排他：重叠容器，对象归面积最小者；面积并列归先出现者。
2. R3：对象拖入 / 拖出 / 拖入重叠区（面积最小者）/ 拖到无容器 → 显式成员正确迁移。
3. R4：缩小容器让成员退出（并可能归入另一容器）；扩大容器纳入无主对象；扩大不夺取已有归属的对象。
4. R5：容器移动带动成员；不吸沿途对象。
5. 迁移：旧文档（无 members）→ 唯一归属；显式空数组不迁移；迁移后再次 reconcile 引用稳定。
6. R6：删除对象/类型、元素/类型重命名后成员引用正确；删除容器成员变无主。
7. 序列化往返：`members` 写出；空数组保持为空且不被迁移。
8. 撤销/重做（如模型层可测）与 `containerMembers` 回退兼容（无 members 的旧调用路径）。

### 回归（增量，非全量）
- `node tests/container-arrows-model.mjs`（必须继续通过；注意 g 项）
- `npm run typecheck`
- 相关 UI：新增或扩展的容器成员 UI 测试；现有 `tests/container-arrows-ui.mjs` 需保持通过（会跑 build + Electron，按环境决定）。

### UI 测试（新增 `tests/container-members-ui.mjs` 或扩展，风格参照 `tests/container-arrows-ui.mjs`）
覆盖：
1. 两个数据矩形重叠、均收起的容器：拖动其中一个的收起盒，另一个容器的卡片不被带走（按存档/快照断言成员与位置）；展开后成员归属正确、无双重归属。
2. 卡片拖入 / 拖出容器 → 显式成员随落定更新（存档或 DOM 行为断言），收起后缩略图/隐藏正确。
3. 拖入两个重叠容器交界 → 归面积小者。
4. 撤销一次可回退"拖动 + 归属变化"。

## 7. 验收标准
- `npm run typecheck` 通过。
- `tests/container-arrows-model.mjs` 通过。
- 新增 `tests/container-members-model.mjs` 全通过。
- 新增/扩展 UI 测试通过（或说明环境限制与替代验证）。
- 两个收起的重叠容器不再互相带走对方成员。
- 旧工程（无 members）加载行为不回退。
- 交付说明列出：改动文件、模型函数签名、所有归属落定触发点、已知边界。

## 8. 分工
- 模型层子代理：`src/loom/types.ts`、`geometry.ts`、`document.ts`、`serialize.ts`、`containerArrows.ts` + 模型测试。
- UI 层子代理：`src/loom/components/Canvas.tsx`、`App.tsx`（必要时 `TableCard`/`TableView`）+ UI 测试。
- 审查子代理：对抗审查 diff、找出遗漏入口、跑相关测试。
- 根代理（lead）：只写规格/计划、分派、验收，不直接改代码。
