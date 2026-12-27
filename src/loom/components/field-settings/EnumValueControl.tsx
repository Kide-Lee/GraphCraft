/**
 * 选择值的编辑器（设置面板的默认值 / 数组默认项 / 字典默认值共用）。
 *
 * - 单选：原生 select，值为 string，空字符串表示未选；
 * - 多选：复选组，值为 string[]（按选项顺序输出、去重），空数组合法；
 * - names 由调用方按来源给出：引用资源 = 目标类型元素；自定义选项 = 字段 options。
 * 根控件带传入的 data-testid（单选为 select，多选为 role=group 容器），
 * 多选时每个复选框的 data-testid 为 `${testId}-option` 且带 data-option。
 */

import type { ScalarValue } from '../../types';
import { useT } from '../../i18n';

export interface EnumChoiceInputProps {
  names: readonly string[];
  multiple: boolean;
  value: ScalarValue | undefined;
  onChange(next: string | string[]): void;
  testId?: string;
  ariaLabel: string;
  disabled?: boolean;
  /** 选项键 → 当前语言显示名（只影响文本；value / data-option 永远是原始键）。 */
  labelFor?: (name: string) => string;
}

export function EnumChoiceInput({
  names,
  multiple,
  value,
  onChange,
  testId,
  ariaLabel,
  disabled,
  labelFor,
}: EnumChoiceInputProps) {
  const t = useT();
  const displayName = (name: string) => (labelFor ? labelFor(name) : name);
  const uniqueNames: string[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    if (typeof name !== 'string' || !name || seen.has(name)) continue;
    seen.add(name);
    uniqueNames.push(name);
  }

  if (!multiple) {
    let selected = '';
    if (typeof value === 'string') {
      selected = value && seen.has(value) ? value : '';
    } else if (Array.isArray(value)) {
      const first = value.find((item): item is string => typeof item === 'string' && seen.has(item));
      selected = first ?? '';
    }
    return (
      <select
        className="input"
        data-testid={testId}
        value={selected}
        onChange={(event) => onChange(event.target.value)}
        aria-label={ariaLabel}
        disabled={disabled}
      >
        <option value="">{t('（空）')}</option>
        {uniqueNames.map((name) => (
          <option key={name} value={name}>
            {displayName(name)}
          </option>
        ))}
      </select>
    );
  }

  const selectedList: string[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string' && seen.has(item) && !selectedList.includes(item)) selectedList.push(item);
    }
  } else if (typeof value === 'string' && seen.has(value)) {
    selectedList.push(value);
  }
  const selectedSet = new Set(selectedList);

  const toggle = (name: string) => {
    const next = uniqueNames.filter((item) => (item === name ? !selectedSet.has(item) : selectedSet.has(item)));
    onChange(next);
  };

  return (
    <div
      className="loom-settings-tags loom-settings-choice-values"
      role="group"
      aria-label={ariaLabel}
      data-testid={testId}
      data-multiple="true"
    >
      {uniqueNames.length === 0 ? (
        <span className="loom-settings-hint">{t('还没有可选项')}</span>
      ) : (
        uniqueNames.map((name) => (
          <label className="loom-settings-check" key={name}>
            <input
              type="checkbox"
              data-testid={testId ? `${testId}-option` : undefined}
              data-option={name}
              checked={selectedSet.has(name)}
              onChange={() => toggle(name)}
              disabled={disabled}
            />
            <span>{displayName(name)}</span>
          </label>
        ))
      )}
    </div>
  );
}
