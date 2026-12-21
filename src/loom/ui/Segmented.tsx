/**
 * 分段按钮（单选组）。
 *
 * 从 components/field-settings/inputs.tsx 迁入 ui/；类名与样式保持不变，
 * 保证既有设置面板零改动。
 */

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  testId?: string;
  title?: string;
}

export interface SegmentedProps<T extends string> {
  value: T;
  options: SegmentedOption<T>[];
  onChange(next: T): void;
  ariaLabel: string;
  testId?: string;
  disabled?: boolean;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  testId,
  disabled,
}: SegmentedProps<T>) {
  return (
    <div className="loom-settings-seg" role="group" aria-label={ariaLabel} data-testid={testId}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            className={`loom-settings-seg-btn${active ? ' is-active' : ''}`}
            aria-pressed={active}
            data-testid={option.testId}
            title={option.title}
            disabled={disabled}
            onClick={() => {
              if (!active) onChange(option.value);
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
