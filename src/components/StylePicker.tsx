import { useMemo, useState } from 'react';
import { Icon, ICON_KEYWORDS, type IconName } from './Icon';

/** 可直接挑选的显示名。 */
const PICKER_ICONS: IconName[] = [
  'pickaxe',
  'flame',
  'flask',
  'roller',
  'gear',
  'cog',
  'factory',
  'anvil',
  'bolt',
  'brick',
  'saw',
  'droplet',
  'leaf',
  'wheat',
  'diamond',
  'star',
  'bell',
  'crate',
  'box',
  'truck',
  'tower',
  'windmill',
  'battery',
  'chip',
  'pipe',
  'tank',
  'tool',
  'sparkles',
  'map',
];

const PALETTE = [
  '#c8f36b',
  '#7dd3fc',
  '#ffb454',
  '#ff8a7a',
  '#ff7e9d',
  '#b49bff',
  '#6fe3c1',
  '#ffa45c',
  '#f5a3c7',
  '#e3e27c',
  '#8fb2ff',
  '#94a3b8',
];

interface StylePickerProps {
  /** 当前颜色（可能是自动推导出来的） */
  color: string;
  /** 是否有自定义颜色 */
  customColor?: boolean;
  onColorChange: (color: string | undefined) => void;
  currentIcon: IconName;
  customIcon?: boolean;
  onIconChange: (icon: string | undefined) => void;
  /** 用于图标搜索的默认建议 */
  hint?: string;
}

/**
 * 配色 + 图标选择器。
 * 颜色有固定调色板与自定义取色；图标来自内置库，支持中文 / 英文关键词搜索。
 */
export function StylePicker({
  color,
  customColor = false,
  onColorChange,
  currentIcon,
  customIcon = false,
  onIconChange,
  hint,
}: StylePickerProps) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return PICKER_ICONS;
    return PICKER_ICONS.filter((name) => {
      const haystack = `${name} ${ICON_KEYWORDS[name] ?? ''}`.toLowerCase();
      return haystack.includes(keyword);
    });
  }, [query]);

  return (
    <div className="style-picker">
      <div className="field">
        <span className="field-label">
          配色
          {customColor && (
            <button
              type="button"
              className="link-button"
              onClick={() => onColorChange(undefined)}
              title="恢复按名称自动配色"
            >
              恢复自动
            </button>
          )}
        </span>
        <div className="swatch-row">
          {PALETTE.map((value) => (
            <button
              key={value}
              type="button"
              className={`swatch ${color.toLowerCase() === value.toLowerCase() ? 'is-active' : ''}`}
              style={{ background: value }}
              onClick={() => onColorChange(value)}
              aria-label={`使用配色 ${value}`}
              title={value}
            />
          ))}
          <label className="swatch swatch-custom" title="自定义颜色">
            <input
              type="color"
              value={color}
              onChange={(event) => onColorChange(event.target.value)}
              aria-label="自定义配色"
            />
          </label>
        </div>
      </div>

      <div className="field">
        <span className="field-label">
          图标
          {customIcon && (
            <button
              type="button"
              className="link-button"
              onClick={() => onIconChange(undefined)}
              title="恢复按名称自动推断图标"
            >
              恢复自动
            </button>
          )}
        </span>
        <div className="icon-search">
          <Icon name="search" size={13} />
          <input
            className="input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={hint ?? '搜索图标：炉、齿轮、采矿…'}
            aria-label="搜索图标"
            spellCheck={false}
          />
          {query && (
            <button
              type="button"
              className="icon-search-clear"
              onClick={() => setQuery('')}
              aria-label="清空图标搜索"
            >
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
        <div className="icon-grid" role="group" aria-label="选择图标">
          {filtered.map((name) => (
            <button
              key={name}
              type="button"
              className={`icon-choice ${customIcon && currentIcon === name ? 'is-active' : ''}`}
              onClick={() => onIconChange(name)}
              aria-label={`使用图标 ${name}`}
              title={ICON_KEYWORDS[name] ?? name}
            >
              <Icon name={name} size={16} />
            </button>
          ))}
          {filtered.length === 0 && <p className="icon-empty">没有匹配的图标，换个关键词试试。</p>}
        </div>
      </div>
    </div>
  );
}
