import type { RecipeDoc } from '../types';
import { itemColor, buildingColor, groupMembers } from '../lib/model';
import { Icon } from './Icon';

interface GroupPanelProps {
  doc: RecipeDoc;
  onRename: (groupId: string, name: string) => void;
  onToggleHidden: (groupId: string) => void;
  onDelete: (groupId: string) => void;
  onRemoveMember: (groupId: string, kind: 'recipe' | 'item' | 'building', id: string) => void;
  onSelectRecipe: (id: string) => void;
  onSelectItem: (key: string) => void;
  onSelectBuilding: (key: string) => void;
  onClose: () => void;
}

/** 分组管理：重命名、整组显隐、解散，以及把成员从组里移出。 */
export function GroupPanel({
  doc,
  onRename,
  onToggleHidden,
  onDelete,
  onRemoveMember,
  onSelectRecipe,
  onSelectItem,
  onSelectBuilding,
  onClose,
}: GroupPanelProps) {
  const groups = doc.groups ?? [];
  return (
    <aside className="side-panel group-panel" aria-label="分组管理">
      <div className="panel-head">
        <div>
          <div className="panel-eyebrow">GROUPS</div>
          <h2 className="panel-title">分组</h2>
        </div>
        <button type="button" className="icon-btn panel-close" onClick={onClose} aria-label="关闭分组管理" title="关闭">
          <Icon name="close" size={17} />
        </button>
      </div>

      <div className="panel-body">
        {groups.length === 0 && (
          <p className="inspector-footnote">
            还没有分组。框选或 Shift 点选多张卡片后，点画布上方的「创建分组」，就能把它们绑定成一组：
            拖动任一张会带走整组，也可以整组隐藏或恢复。
          </p>
        )}

        {groups.map((group) => {
          const recipeIds = groupMembers(group, 'recipe');
          const itemKeys = groupMembers(group, 'item');
          const buildingKeys = groupMembers(group, 'building');
          const total = recipeIds.length + itemKeys.length + buildingKeys.length;
          const hidden = group.hidden === true;
          return (
            <section key={group.id} className={`group-card ${hidden ? 'is-hidden' : ''}`}>
              <header className="group-card-head">
                <input
                  className="input group-name-input"
                  value={group.name}
                  onChange={(event) => onRename(group.id, event.target.value)}
                  aria-label={`分组名称：${group.name}`}
                  maxLength={60}
                  spellCheck={false}
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => onToggleHidden(group.id)}
                  aria-label={hidden ? `显示分组「${group.name}」` : `隐藏分组「${group.name}」`}
                  aria-pressed={hidden}
                  title={hidden ? '整组恢复显示' : '整组隐藏'}
                >
                  <Icon name={hidden ? 'eyeOff' : 'eye'} size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => onDelete(group.id)}
                  aria-label={`解散分组「${group.name}」`}
                  title="解散分组（卡片本身保留）"
                >
                  <Icon name="trash" size={16} />
                </button>
              </header>
              <p className="group-meta">
                {total} 张卡片
                {hidden ? ' · 已隐藏' : ''}
              </p>

              <div className="group-members">
                {recipeIds.map((id) => {
                  const recipe = doc.recipes.find((entry) => entry.id === id);
                  if (!recipe) return null;
                  return (
                    <span key={`r:${id}`} className="group-chip recipe-chip">
                      <button
                        type="button"
                        className="group-chip-main"
                        onClick={() => onSelectRecipe(id)}
                        title="在画布中定位"
                      >
                        {recipe.title.trim() || '未命名配方'}
                      </button>
                      <button
                        type="button"
                        className="group-chip-remove"
                        onClick={() => onRemoveMember(group.id, 'recipe', id)}
                        aria-label={`把配方「${recipe.title.trim() || '未命名配方'}」移出分组`}
                        title="移出分组"
                      >
                        <Icon name="close" size={11} />
                      </button>
                    </span>
                  );
                })}
                {itemKeys.map((key) => {
                  const item = doc.items.find((entry) => entry.key === key);
                  return (
                    <span
                      key={`i:${key}`}
                      className="group-chip item-chip"
                      style={{ '--chip-color': itemColor(item?.name ?? key, item?.color) } as React.CSSProperties}
                    >
                      <button
                        type="button"
                        className="group-chip-main"
                        onClick={() => onSelectItem(key)}
                        title="在画布中定位"
                      >
                        {item?.name ?? key}
                      </button>
                      <button
                        type="button"
                        className="group-chip-remove"
                        onClick={() => onRemoveMember(group.id, 'item', key)}
                        aria-label={`把物品「${item?.name ?? key}」移出分组`}
                        title="移出分组"
                      >
                        <Icon name="close" size={11} />
                      </button>
                    </span>
                  );
                })}
                {buildingKeys.map((key) => {
                  const building = doc.buildings.find((entry) => entry.key === key);
                  return (
                    <span
                      key={`b:${key}`}
                      className="group-chip building-chip"
                      style={
                        {
                          '--chip-color': buildingColor(building?.name ?? key, building?.color),
                        } as React.CSSProperties
                      }
                    >
                      <button
                        type="button"
                        className="group-chip-main"
                        onClick={() => onSelectBuilding(key)}
                        title="查看建筑"
                      >
                        {building?.name ?? key}
                      </button>
                      <button
                        type="button"
                        className="group-chip-remove"
                        onClick={() => onRemoveMember(group.id, 'building', key)}
                        aria-label={`把建筑「${building?.name ?? key}」移出分组`}
                        title="移出分组"
                      >
                        <Icon name="close" size={11} />
                      </button>
                    </span>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </aside>
  );
}
