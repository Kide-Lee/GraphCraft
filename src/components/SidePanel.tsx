import { useEffect, useMemo, useRef, type CSSProperties } from 'react';
import type { BuildingCard, Edge, ItemCard, Recipe, RecipeDoc, StackKind } from '../types';
import {
  batchesPerMinute,
  buildingColor,
  buildingKey,
  buildingOverride,
  collectBuildings,
  collectItemNames,
  edgeGeometry,
  formatNumber,
  isItemCardVisible,
  isRecipeVisible,
  itemColor,
  itemHasVisibleUsage,
  normalizeItem,
  stackRate,
} from '../lib/model';
import { Icon, buildingIcon } from './Icon';
import { NumberStepper } from './NumberStepper';
import { StylePicker } from './StylePicker';
import type { IconName } from './Icon';

export type RecipeField = 'title' | 'building' | 'duration' | 'note';

export interface SidePanelProps {
  doc: RecipeDoc;
  recipe: Recipe | null;
  edge: Edge | null;
  item?: ItemCard | null;
  building?: BuildingCard | null;
  focusTitleTick: number;
  onClose: () => void;
  onSelectRecipe: (id: string) => void;
  onFieldChange: (recipeId: string, field: RecipeField, value: string | number) => void;
  onStackFieldChange: (
    recipeId: string,
    kind: StackKind,
    stackId: string,
    field: 'item' | 'amount',
    value: string | number,
  ) => void;
  onAddStack: (recipeId: string, kind: StackKind) => void;
  onRemoveStack: (recipeId: string, kind: StackKind, stackId: string) => void;
  onDeleteRecipe: (recipeId: string) => void;
  onDuplicateRecipe: (recipeId: string) => void;
  onToggleItemHidden: (itemKey: string) => void;
  onToggleBuildingHidden: (buildingKey: string) => void;
  onDeleteItem: (itemKey: string) => void;
  onDeleteBuilding: (buildingKey: string) => void;
  /** 以某个物品为原料 / 产物，直接打开预填了该物品的添加配方弹窗 */
  onNewRecipeWithItem?: (itemKey: string, role: 'input' | 'output') => void;
  /** 修改物品 / 建筑的自定义配色与图标；传 undefined 表示恢复自动 */
  onItemStyleChange?: (itemKey: string, style: { color?: string; icon?: string }) => void;
  onBuildingStyleChange?: (buildingKey: string, style: { color?: string; icon?: string }) => void;
}

export function SidePanel(props: SidePanelProps) {
  const { recipe, edge, item, building } = props;

  if (recipe) {
    return <NodeInspector {...props} recipe={recipe} />;
  }
  if (edge) {
    return <EdgeInspector {...props} edge={edge} />;
  }
  if (item) {
    return <ItemInspector {...props} item={item} />;
  }
  if (building) {
    return <BuildingInspector {...props} building={building} />;
  }
  return null;
}

function PanelClose({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button type="button" className="icon-btn panel-close" onClick={onClick} aria-label={label} title={label}>
      <Icon name="close" size={17} />
    </button>
  );
}

/* ── 物品卡片详情 ─────────────────────────────────────────────── */
function UsageRecipeGroup({
  doc,
  title,
  recipes,
  onSelect,
}: {
  doc: RecipeDoc;
  title: string;
  recipes: Recipe[];
  onSelect: (id: string) => void;
}) {
  if (recipes.length === 0) return null;
  return (
    <div className="usage-group">
      <div className="usage-label">
        {title} · {recipes.length}
      </div>
      <div className="usage-recipes">
        {recipes.map((recipe) => (
          <button
            key={recipe.id}
            type="button"
            className="usage-recipe"
            onClick={() => onSelect(recipe.id)}
            aria-label={`查看配方「${recipe.title.trim() || '未命名配方'}」`}
          >
            <span
              className="usage-recipe-dot"
              style={{
                background: buildingColor(recipe.building, buildingOverride(doc, recipe.building).color),
              }}
              aria-hidden="true"
            />
            <span className="usage-recipe-name">{recipe.title.trim() || '未命名配方'}</span>
            <span className="usage-recipe-building">{recipe.building.trim() || '未指定建筑'}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function ItemInspector(props: SidePanelProps & { item: ItemCard }) {
  const {
    doc,
    item,
    onClose,
    onToggleItemHidden,
    onDeleteItem,
    onSelectRecipe,
    onNewRecipeWithItem,
    onItemStyleChange,
  } = props;
  const name = item.name.trim() || '未命名物料';
  const accent = itemColor(item.name, item.color);
  const producers = doc.recipes.filter((recipe) =>
    recipe.outputs.some((stack) => normalizeItem(stack.item) === item.key),
  );
  const consumers = doc.recipes.filter((recipe) =>
    recipe.inputs.some((stack) => normalizeItem(stack.item) === item.key),
  );
  const usageCount = new Set([...producers, ...consumers].map((recipe) => recipe.id)).size;
  const shown = isItemCardVisible(doc, item);
  const autoHidden =
    item.hidden !== true && item.manual !== true && !itemHasVisibleUsage(doc, item.key);
  const canDelete = usageCount === 0;
  const statusText = item.hidden === true ? '已隐藏' : autoHidden ? '随配方隐藏' : '显示中';

  return (
    <aside className="side-panel inspector-panel item-panel" aria-label="物品详情">
      <div className="panel-head">
        <div>
          <div className="panel-eyebrow">ITEM CARD</div>
          <h2 className="panel-title">物品卡片</h2>
        </div>
        <PanelClose onClick={onClose} label="关闭物品详情" />
      </div>

      <div className="panel-body inspector-body">
        <div className="material-hero" style={{ '--item-color': accent } as CSSProperties}>
          <span className="material-hero-dot" />
          <div>
            <strong>{name}</strong>
            <span>
              {item.manual === true
                ? '手动添加的独立物品卡片'
                : '由配方原料 / 产物自动生成的物品卡片'}
            </span>
          </div>
        </div>

        <div className="inspector-status">
          <span className="accent-dot" style={{ background: accent }} />
          <span>{statusText}</span>
          <span className="inspector-status-sep">·</span>
          <span>被 {usageCount} 个配方使用</span>
        </div>

        <div className="detail-list">
          <div className="detail-row">
            <span>物品名称</span>
            <strong>{name}</strong>
          </div>
          <div className="detail-row">
            <span>来源</span>
            <strong>{item.manual === true ? '左栏手动添加' : '根据配方自动生成'}</strong>
          </div>
          <div className="detail-row">
            <span>产出它的配方</span>
            <strong>{producers.length} 个</strong>
          </div>
          <div className="detail-row">
            <span>使用它的配方</span>
            <strong>{consumers.length} 个</strong>
          </div>
        </div>

        <div className="usage-groups">
          <UsageRecipeGroup doc={doc} title="产出这道物品的配方" recipes={producers} onSelect={onSelectRecipe} />
          <UsageRecipeGroup doc={doc} title="把它当作原料的配方" recipes={consumers} onSelect={onSelectRecipe} />
          {producers.length === 0 && consumers.length === 0 && (
            <p className="inspector-footnote">目前还没有配方引用这个物品，它只作为一张独立卡片存在。</p>
          )}
        </div>

        <StylePicker
          color={accent}
          customColor={!!item.color}
          onColorChange={(color) => onItemStyleChange?.(item.key, { color, icon: item.icon })}
          currentIcon={(item.icon as IconName) ?? 'box'}
          customIcon={!!item.icon}
          onIconChange={(icon) => onItemStyleChange?.(item.key, { color: item.color, icon })}
          hint="搜索图标：矿石、齿轮、芯片…"
        />

        <div className="inline-notice">
          <Icon name="info" size={15} />
          物品卡片按名称与配方里的原料 / 产物自动对应；同名物料只有一张卡片。手动添加的物品即使没有任何配方使用，也会留在画布上。
        </div>

        <div className="stacked-actions">
          <div className="quick-recipe-actions">
            <button
              type="button"
              className="btn btn-subtle"
              onClick={() => onNewRecipeWithItem?.(item.key, 'input')}
              aria-label={`新建以「${name}」为原料的配方`}
              title={`新建一个把「${name}」当作原料的配方`}
            >
              <Icon name="plus" size={14} />
              用作原料
            </button>
            <button
              type="button"
              className="btn btn-subtle"
              onClick={() => onNewRecipeWithItem?.(item.key, 'output')}
              aria-label={`新建以「${name}」为产物的配方`}
              title={`新建一个产出「${name}」的配方`}
            >
              <Icon name="plus" size={14} />
              作为产物
            </button>
          </div>
          <button
            type="button"
            className="btn btn-subtle btn-block"
            onClick={() => onToggleItemHidden(item.key)}
            disabled={autoHidden}
          >
            <Icon name={shown ? 'eyeOff' : 'eye'} size={15} />
            {shown ? '在画布上隐藏物品' : '在画布上显示物品'}
          </button>
          {canDelete && (
            <button
              type="button"
              className="btn btn-danger-ghost btn-block"
              onClick={() => onDeleteItem(item.key)}
            >
              <Icon name="trash" size={15} />
              删除物品
            </button>
          )}
        </div>

        {autoHidden && (
          <p className="inspector-footnote">
            这个物品当前随相关配方隐藏。到「配方」或「建筑」页签显示它们后，物品卡片会重新出现。
          </p>
        )}
        {!canDelete && (
          <p className="inspector-footnote">
            仍被 {usageCount} 个配方引用的物品不能单独删除；可以先隐藏卡片，或到配方里修改原料 / 产物。
          </p>
        )}
      </div>
    </aside>
  );
}

/* ── 建筑详情 ─────────────────────────────────────────────────── */
function BuildingInspector(props: SidePanelProps & { building: BuildingCard }) {
  const {
    doc,
    building,
    onClose,
    onToggleBuildingHidden,
    onDeleteBuilding,
    onSelectRecipe,
    onBuildingStyleChange,
  } = props;
  const name = building.name.trim() || '未指定建筑';
  const accent = buildingColor(building.name, building.color);
  const users = doc.recipes.filter((recipe) => buildingKey(recipe.building) === building.key);
  const hiddenUsers = users.filter((recipe) => !isRecipeVisible(recipe, doc)).length;
  const isHidden = building.hidden === true;
  const canDelete = users.length === 0;

  return (
    <aside className="side-panel inspector-panel building-panel" aria-label="建筑详情">
      <div className="panel-head">
        <div>
          <div className="panel-eyebrow">BUILDING</div>
          <h2 className="panel-title">建筑详情</h2>
        </div>
        <PanelClose onClick={onClose} label="关闭建筑详情" />
      </div>

      <div className="panel-body inspector-body">
        <div className="material-hero" style={{ '--item-color': accent } as CSSProperties}>
          <span className="material-hero-dot" />
          <div>
            <strong>{name}</strong>
            <span>{users.length} 个配方 · 同建筑共用这一配色</span>
          </div>
        </div>

        <div className="inspector-status">
          <span className="accent-dot" style={{ background: accent }} />
          <span>{isHidden ? '已隐藏' : '显示中'}</span>
          <span className="inspector-status-sep">·</span>
          <span>{hiddenUsers} 个配方当前隐藏</span>
        </div>

        <div className="detail-list">
          <div className="detail-row">
            <span>建筑名称</span>
            <strong>{name}</strong>
          </div>
          <div className="detail-row">
            <span>配方数量</span>
            <strong>{users.length} 个</strong>
          </div>
          <div className="detail-row">
            <span>显示中的配方</span>
            <strong>{users.length - hiddenUsers} 个</strong>
          </div>
          <div className="detail-row">
            <span>来源</span>
            <strong>{building.manual === true ? '左栏手动添加' : '根据配方自动汇总'}</strong>
          </div>
        </div>

        <div className="usage-groups">
          <UsageRecipeGroup doc={doc} title="属于这个建筑的配方" recipes={users} onSelect={onSelectRecipe} />
          {users.length === 0 && (
            <div className="inline-notice">
              <Icon name="info" size={15} />
              还没有配方使用这个建筑。在添加或编辑配方时，把「生产建筑」写成「{name}」即可选用。
            </div>
          )}
        </div>

        <StylePicker
          color={accent}
          customColor={!!building.color}
          onColorChange={(color) => onBuildingStyleChange?.(building.key, { color, icon: building.icon })}
          currentIcon={(building.icon as IconName) ?? buildingIcon(building.name)}
          customIcon={!!building.icon}
          onIconChange={(icon) => onBuildingStyleChange?.(building.key, { color: building.color, icon })}
          hint="搜索图标：熔炉、齿轮、铁砧…"
        />

        <div className="inline-notice">
          <Icon name="info" size={15} />
          同一个建筑的所有配方卡片共用这一配色，不能单独改某一张的颜色。隐藏建筑会一起隐藏属于它的全部配方卡片；显示后，之前单独隐藏的配方仍然保持隐藏。
        </div>

        <div className="stacked-actions">
          <button
            type="button"
            className="btn btn-subtle btn-block"
            onClick={() => onToggleBuildingHidden(building.key)}
          >
            <Icon name={isHidden ? 'eye' : 'eyeOff'} size={15} />
            {isHidden ? '在画布上显示建筑及配方' : '在画布上隐藏建筑及配方'}
          </button>
          {canDelete && (
            <button
              type="button"
              className="btn btn-danger-ghost btn-block"
              onClick={() => onDeleteBuilding(building.key)}
            >
              <Icon name="trash" size={15} />
              删除建筑
            </button>
          )}
        </div>

        {!canDelete && (
          <p className="inspector-footnote">
            仍被 {users.length} 个配方使用的建筑不能单独删除；可以先隐藏它，或到配方里更换生产建筑。
          </p>
        )}
      </div>
    </aside>
  );
}

/* ── 节点编辑 ─────────────────────────────────────────────────── */
function NodeInspector(props: SidePanelProps & { recipe: Recipe }) {
  const {
    doc,
    recipe,
    focusTitleTick,
    onClose,
    onFieldChange,
    onStackFieldChange,
    onAddStack,
    onRemoveStack,
    onDeleteRecipe,
    onDuplicateRecipe,
  } = props;
  const titleRef = useRef<HTMLInputElement>(null);
  const itemNames = useMemo(() => collectItemNames(doc), [doc]);
  const buildings = useMemo(() => collectBuildings(doc), [doc]);
  const linkCount = doc.edges.filter(
    (e) => e.sourceNodeId === recipe.id || e.targetNodeId === recipe.id,
  ).length;
  const bpm = batchesPerMinute(recipe);
  const accent = buildingColor(recipe.building, buildingOverride(doc, recipe.building).color);
  const sameBuildingCount = doc.recipes.filter(
    (item) => buildingKey(item.building) === buildingKey(recipe.building),
  ).length;

  useEffect(() => {
    if (focusTitleTick > 0) {
      const input = titleRef.current;
      input?.focus();
      input?.select();
    }
    // 只在外部要求聚焦标题时执行。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTitleTick]);

  return (
    <aside className="side-panel inspector-panel" aria-label="配方详情">
      <div className="panel-head">
        <div>
          <div className="panel-eyebrow">RECIPE NODE</div>
          <h2 className="panel-title">配方详情</h2>
        </div>
        <PanelClose onClick={onClose} label="关闭配方详情" />
      </div>

      <div className="panel-body inspector-body">
        <div className="inspector-status">
          <span className="accent-dot" style={{ background: accent }} />
          <span>已接入 {linkCount} 条物料线</span>
          <span className="inspector-status-sep">·</span>
          <span>改动自动保存</span>
        </div>

        <label className="field">
          <span className="field-label">配方名称</span>
          <input
            ref={titleRef}
            className="input input-name"
            value={recipe.title}
            onChange={(event) => onFieldChange(recipe.id, 'title', event.target.value)}
            placeholder="例如：铁板熔炼"
            maxLength={80}
            spellCheck={false}
          />
        </label>

        <div className="field-row">
          <label className="field field-grow">
            <span className="field-label">生产建筑</span>
            <div className="input-with-icon">
              <Icon
                name={
                  (buildingOverride(doc, recipe.building).icon as IconName) ??
                  buildingIcon(recipe.building)
                }
                size={15}
              />
              <input
                className="input"
                value={recipe.building}
                onChange={(event) => onFieldChange(recipe.id, 'building', event.target.value)}
                placeholder="例如：熔炼炉"
                list="loom-buildings"
                maxLength={60}
                spellCheck={false}
              />
            </div>
          </label>
          <label className="field field-duration">
            <span className="field-label">每批耗时</span>
            <NumberStepper
              value={Number.isFinite(recipe.duration) ? recipe.duration : 0}
              onChange={(next) => onFieldChange(recipe.id, 'duration', next)}
              min={0.01}
              step={1}
              suffix="秒"
              label="每批耗时，单位秒"
            />
          </label>
        </div>

        <div className="palette-note" style={{ '--accent': accent } as CSSProperties}>
          <span className="palette-note-dot" aria-hidden="true" />
          <div>
            <strong>同建筑共用配色</strong>
            <span>
              {recipe.building.trim() || '未指定建筑'} · {sameBuildingCount} 个配方使用这一配色
            </span>
          </div>
        </div>

        <div className="divider" />

        <StackEditor
          recipe={recipe}
          kind="input"
          itemNames={itemNames}
          onStackFieldChange={onStackFieldChange}
          onAddStack={onAddStack}
          onRemoveStack={onRemoveStack}
        />

        <div className="divider" />

        <StackEditor
          recipe={recipe}
          kind="output"
          itemNames={itemNames}
          onStackFieldChange={onStackFieldChange}
          onAddStack={onAddStack}
          onRemoveStack={onRemoveStack}
        />

        <div className="rate-card">
          <div className="rate-card-head">
            <span>
              <Icon name="sparkles" size={14} />
              满速节拍
            </span>
            <strong>
              {bpm > 0 ? formatNumber(bpm) : '—'} <small>批/分</small>
            </strong>
          </div>
          {recipe.outputs.filter((s) => s.item.trim()).length > 0 ? (
            <div className="rate-card-list">
              {recipe.outputs
                .filter((s) => s.item.trim())
                .slice(0, 3)
                .map((stack) => (
                  <span key={stack.id} className="rate-chip" style={{ '--item-color': itemColor(stack.item) } as CSSProperties}>
                    <i />
                    {stack.item}
                    <b>{formatNumber(stackRate(recipe, stack.amount))}/分</b>
                  </span>
                ))}
            </div>
          ) : (
            <p className="rate-card-empty">添加产物后，这里会显示满速时的每分钟产量。</p>
          )}
          <p className="rate-card-note">按单批耗时折算，仅作为连线时的参考产能。</p>
        </div>

        <label className="field">
          <span className="field-label">备注</span>
          <textarea
            className="input textarea"
            value={recipe.note ?? ''}
            onChange={(event) => onFieldChange(recipe.id, 'note', event.target.value)}
            placeholder="记下用途、配比或游戏内备注…"
            rows={3}
            maxLength={1000}
          />
        </label>

        <div className="inspector-actions">
          <button type="button" className="btn btn-subtle" onClick={() => onDuplicateRecipe(recipe.id)}>
            <Icon name="copy" size={15} />
            复制配方
          </button>
          <button type="button" className="btn btn-danger-ghost" onClick={() => onDeleteRecipe(recipe.id)}>
            <Icon name="trash" size={15} />
            删除配方
          </button>
        </div>
        <p className="inspector-footnote">双击画布空白处，可以继续添加新的配方。</p>
      </div>

      <datalist id="loom-buildings">
        {buildings.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <datalist id="loom-items">
        {itemNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
    </aside>
  );
}

function StackEditor({
  recipe,
  kind,
  itemNames,
  onStackFieldChange,
  onAddStack,
  onRemoveStack,
}: {
  recipe: Recipe;
  kind: StackKind;
  itemNames: string[];
  onStackFieldChange: SidePanelProps['onStackFieldChange'];
  onAddStack: SidePanelProps['onAddStack'];
  onRemoveStack: SidePanelProps['onRemoveStack'];
}) {
  const isInput = kind === 'input';
  const stacks = isInput ? recipe.inputs : recipe.outputs;
  const title = isInput ? '原料' : '产物';
  const hint = isInput ? '每批消耗' : '每批产出';
  const placeholder = isInput ? '原料名称，例如：铁矿石' : '产物名称，例如：铁板';
  return (
    <section className="stack-section" data-kind={kind} aria-label={`${title}列表`}>
      <div className="stack-section-head">
        <div>
          <h3>{title}</h3>
          <span>{hint}</span>
        </div>
        <button type="button" className="link-btn" onClick={() => onAddStack(recipe.id, kind)}>
          <Icon name="plus" size={14} strokeWidth={2} />
          添加{title}
        </button>
      </div>

      {stacks.length === 0 ? (
        <div className="stack-empty">
          {isInput ? '没有原料 · 采矿、采集类配方可以留空' : '还没有产物 · 添加后才能向下游供给物料'}
        </div>
      ) : (
        <div className="stack-edit-list">
          {stacks.map((stack) => (
            <div className="stack-edit-row" key={stack.id} data-stack-id={stack.id}>
              <input
                className="input stack-item-input"
                value={stack.item}
                list="loom-items"
                placeholder={placeholder}
                aria-label={`${title}名称`}
                onChange={(event) => onStackFieldChange(recipe.id, kind, stack.id, 'item', event.target.value)}
                maxLength={60}
                spellCheck={false}
              />
              <NumberStepper
                className="amount-input"
                value={Number.isFinite(stack.amount) ? stack.amount : 0}
                onChange={(next) => onStackFieldChange(recipe.id, kind, stack.id, 'amount', next)}
                min={0.01}
                step={1}
                prefix="×"
                label={`${title}每批数量`}
                title="每批数量"
              />
              <button
                type="button"
                className="row-remove"
                onClick={() => onRemoveStack(recipe.id, kind, stack.id)}
                aria-label={`删除${title} ${stack.item || '未命名物料'}`}
                title={`删除这一项${title}`}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          ))}
        </div>
      )}
      {itemNames.length > 0 && (
        <p className="stack-suggest">输入时会提示已有的 {itemNames.length} 种物料，也可以直接写新的。</p>
      )}
    </section>
  );
}

/* ── 连线详情 ─────────────────────────────────────────────────── */
function EdgeInspector(props: SidePanelProps & { edge: Edge }) {
  const { doc, edge, onClose, onSelectRecipe } = props;
  const geometry = useMemo(() => edgeGeometry(edge, doc), [doc, edge]);
  if (!geometry) return null;
  const { sourceBox, targetBox, edgeKind, itemName, color, rate, amount, labelText } = geometry;
  const produce = edgeKind === 'produce';
  const recipe = produce ? sourceBox.recipe! : targetBox.recipe!;
  const recipeTitle = recipe.title.trim() || '未命名配方';
  const building = recipe.building.trim() || '未指定建筑';
  const itemBox = produce ? targetBox : sourceBox;
  const sourceTag = produce ? '上游 · 产出配方' : '上游 · 物品卡片';
  const targetTag = produce ? '下游 · 物品卡片' : '下游 · 使用配方';

  return (
    <aside className="side-panel inspector-panel edge-panel" aria-label="连线详情">
      <div className="panel-head">
        <div>
          <div className="panel-eyebrow">MATERIAL LINK</div>
          <h2 className="panel-title">连线详情</h2>
        </div>
        <PanelClose onClick={onClose} label="关闭连线详情" />
      </div>
      <div className="panel-body inspector-body">
        <div className="material-hero" style={{ '--item-color': color } as CSSProperties}>
          <span className="material-hero-dot" />
          <div>
            <strong>{itemName}</strong>
            <span>
              {produce ? '产出连线' : '消耗连线'} · 满速 {formatNumber(rate)} / 分
            </span>
          </div>
        </div>

        <div className="flow-card">
          {sourceBox.kind === 'recipe' ? (
            <button type="button" className="flow-node" onClick={() => onSelectRecipe(sourceBox.recipe!.id)}>
              <span className="flow-node-tag">{sourceTag}</span>
              <strong>{recipeTitle}</strong>
              <span className="flow-node-stack">
                <i style={{ background: color }} />
                {building} · {itemName} <b>×{formatNumber(amount)}</b> / 批
              </span>
            </button>
          ) : (
            <div className="flow-node flow-node-static">
              <span className="flow-node-tag">{sourceTag}</span>
              <strong>{sourceBox.item!.name}</strong>
              <span className="flow-node-stack">
                <i style={{ background: color }} />
                {itemBox.item!.manual === true ? '独立物品卡片 · 手动添加' : '物品卡片 · 根据原料与产物自动生成'}
              </span>
            </div>
          )}
          <div className="flow-connector" aria-hidden="true">
            <span className="flow-connector-line" />
            <span className="flow-connector-rate">{produce ? `+${labelText}` : labelText}</span>
            <span className="flow-connector-line" />
            <Icon name="arrowDown" size={14} />
          </div>
          {targetBox.kind === 'recipe' ? (
            <button type="button" className="flow-node flow-node-target" onClick={() => onSelectRecipe(targetBox.recipe!.id)}>
              <span className="flow-node-tag">{targetTag}</span>
              <strong>{recipeTitle}</strong>
              <span className="flow-node-stack">
                <i style={{ background: color }} />
                {building} · {itemName} <b>×{formatNumber(amount)}</b> / 批
              </span>
            </button>
          ) : (
            <div className="flow-node flow-node-static flow-node-target">
              <span className="flow-node-tag">{targetTag}</span>
              <strong>{itemBox.item!.name}</strong>
              <span className="flow-node-stack">
                <i style={{ background: color }} />
                {itemBox.item!.manual === true ? '独立物品卡片 · 手动添加' : '物品卡片 · 根据原料与产物自动生成'}
              </span>
            </div>
          )}
        </div>

        <div className="detail-list">
          <div className="detail-row">
            <span>所属配方</span>
            <strong>{recipeTitle}</strong>
          </div>
          <div className="detail-row">
            <span>生产建筑</span>
            <strong>{building}</strong>
          </div>
          <div className="detail-row">
            <span>{produce ? '每批产出' : '每批消耗'}</span>
            <strong>
              {formatNumber(amount)} {itemName} / 批
            </strong>
          </div>
          <div className="detail-row">
            <span>配方满速节拍</span>
            <strong>{formatNumber(batchesPerMinute(recipe))} 批/分</strong>
          </div>
        </div>

        <div className="inline-notice">
          <Icon name="info" size={15} />
          连线根据配方里的原料与产物自动生成；修改检查器里的物料就会同步增删。拖动连线两端的圆点，可以沿任意卡片的四边自由调整出入点。
        </div>
        <p className="inspector-footnote">速率按配方的满速节拍估算，不会自动求解整张图的供需平衡。</p>
      </div>
    </aside>
  );
}
