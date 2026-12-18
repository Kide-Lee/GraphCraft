import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { StackDraft } from '../types';
import { buildingColor, uid } from '../lib/model';
import { Icon } from './Icon';
import { NumberStepper } from './NumberStepper';

export interface NewRecipeInput {
  title: string;
  building: string;
  duration: number;
  note: string;
  inputs: { item: string; amount: number }[];
  outputs: { item: string; amount: number }[];
}

interface AddRecipeDialogProps {
  existingItems: string[];
  existingBuildings: string[];
  /** 从物品详情打开时预填：该物品作为原料或产物 */
  seedItem?: { name: string; role: 'input' | 'output' } | null;
  onCreate: (input: NewRecipeInput) => void;
  onClose: () => void;
}

interface FormErrors {
  title?: string;
  duration?: string;
  inputs?: string;
  outputs?: string;
}

function draftRow(item = '', amount = '1'): StackDraft {
  return { key: uid('draft'), item, amount };
}

export function AddRecipeDialog({
  existingItems,
  existingBuildings,
  seedItem,
  onCreate,
  onClose,
}: AddRecipeDialogProps) {
  const [title, setTitle] = useState('');
  const [building, setBuilding] = useState('');
  const [duration, setDuration] = useState('4');
  const [note, setNote] = useState('');
  const [inputs, setInputs] = useState<StackDraft[]>(() =>
    seedItem?.role === 'input' ? [draftRow(seedItem.name)] : [draftRow()],
  );
  const [outputs, setOutputs] = useState<StackDraft[]>(() =>
    seedItem?.role === 'output' ? [draftRow(seedItem.name)] : [draftRow()],
  );
  const [errors, setErrors] = useState<FormErrors>({});

  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const durationRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    titleRef.current?.focus();
    const timer = window.setTimeout(() => {
      // 只在这个延迟窗口内用户还没有把焦点放到弹窗内的其它控件时才聚焦，
      // 否则会抢走用户正在输入的光标（快速输入时后面的文字会写进标题框）。
      const active = document.activeElement;
      if (active && active !== document.body && dialogRef.current?.contains(active)) return;
      titleRef.current?.focus();
    }, 30);
    return () => {
      window.clearTimeout(timer);
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  useEffect(() => {
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopImmediatePropagation();
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => window.removeEventListener('keydown', handleEscape, true);
  }, []);

  const updateRow = (kind: 'inputs' | 'outputs', key: string, field: 'item' | 'amount', value: string) => {
    const setter = kind === 'inputs' ? setInputs : setOutputs;
    setter((rows) => rows.map((row) => (row.key === key ? { ...row, [field]: value } : row)));
  };

  const addRow = (kind: 'inputs' | 'outputs') => {
    const setter = kind === 'inputs' ? setInputs : setOutputs;
    setter((rows) => [...rows, draftRow()]);
  };

  const removeRow = (kind: 'inputs' | 'outputs', key: string) => {
    const setter = kind === 'inputs' ? setInputs : setOutputs;
    setter((rows) => rows.filter((row) => row.key !== key));
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const nextErrors: FormErrors = {};
    const cleanTitle = title.trim();
    if (!cleanTitle) nextErrors.title = '给配方起个名字吧';
    const durationNumber = Number(duration);
    if (!duration.trim() || !Number.isFinite(durationNumber) || durationNumber <= 0) {
      nextErrors.duration = '耗时需要大于 0 秒';
    }

    const parseRows = (rows: StackDraft[], kind: 'inputs' | 'outputs') => {
      const result: { item: string; amount: number }[] = [];
      for (const row of rows) {
        const name = row.item.trim();
        if (!name) continue;
        const amount = Number(row.amount);
        if (!row.amount.trim() || !Number.isFinite(amount) || amount <= 0) {
          nextErrors[kind] = `${kind === 'inputs' ? '原料' : '产物'}「${name}」的每批数量需要大于 0`;
          return result;
        }
        result.push({ item: name, amount });
      }
      return result;
    };

    const cleanInputs = parseRows(inputs, 'inputs');
    const cleanOutputs = parseRows(outputs, 'outputs');
    if (cleanOutputs.length === 0 && !nextErrors.outputs) {
      nextErrors.outputs = '至少填写一个产物名称，才能放进配方网';
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      window.setTimeout(() => {
        if (nextErrors.title) titleRef.current?.focus();
        else if (nextErrors.duration) durationRef.current?.focus();
        else dialogRef.current?.querySelector<HTMLInputElement>('[aria-invalid="true"]')?.focus();
      }, 0);
      return;
    }

    onCreate({
      title: cleanTitle,
      building: building.trim() || '未指定建筑',
      duration: durationNumber,
      note: note.trim(),
      inputs: cleanInputs,
      outputs: cleanOutputs,
    });
  };

  const handleDialogKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const container = dialogRef.current;
    if (!container) return;
    const focusable = Array.from(
      container.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => element.offsetParent !== null);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      className="modal-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="dialog add-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-recipe-title"
        onKeyDown={handleDialogKeyDown}
      >
        <div className="dialog-head">
          <div>
            <div className="panel-eyebrow">NEW RECIPE</div>
            <h2 id="add-recipe-title" className="dialog-title">
              添加配方
            </h2>
            <p className="dialog-subtitle">定义原料、产物与建筑，把它放进你的生产网。</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="关闭添加配方对话框" title="关闭">
            <Icon name="close" size={18} />
          </button>
        </div>

        <form className="dialog-form" onSubmit={handleSubmit} noValidate>
          <div className="dialog-scroll">
            <label className="field">
              <span className="field-label">
                配方名称 <em>*</em>
              </span>
              <input
                ref={titleRef}
                className={`input input-name ${errors.title ? 'has-error' : ''}`}
                value={title}
                onChange={(event) => {
                  setTitle(event.target.value);
                  if (errors.title) setErrors((prev) => ({ ...prev, title: undefined }));
                }}
                placeholder="例如：铁板熔炼"
                aria-invalid={!!errors.title}
                maxLength={80}
                spellCheck={false}
              />
              {errors.title && <span className="field-error">{errors.title}</span>}
            </label>

            <div className="field-row">
              <label className="field field-grow">
                <span className="field-label">生产建筑</span>
                <input
                  className="input"
                  value={building}
                  onChange={(event) => setBuilding(event.target.value)}
                  placeholder="例如：熔炼炉"
                  list="dialog-buildings"
                  maxLength={60}
                  spellCheck={false}
                />
              </label>
              <label className="field field-duration">
                <span className="field-label">
                  每批耗时 <em>*</em>
                </span>
                <NumberStepper
                  value={Number(duration)}
                  onChange={(next) => {
                    setDuration(String(next));
                    if (errors.duration) setErrors((prev) => ({ ...prev, duration: undefined }));
                  }}
                  raw={duration}
                  onRawChange={(next) => {
                    setDuration(next);
                    if (errors.duration) setErrors((prev) => ({ ...prev, duration: undefined }));
                  }}
                  min={0.01}
                  step={1}
                  suffix="秒"
                  label="每批耗时，单位秒"
                  hasError={!!errors.duration}
                  inputRef={durationRef}
                  invalid={!!errors.duration}
                />
                {errors.duration && <span className="field-error">{errors.duration}</span>}
              </label>
            </div>

            <div className="palette-note dialog-palette-note" style={{ '--accent': buildingColor(building) } as CSSProperties}>
              <span className="palette-note-dot" aria-hidden="true" />
              <div>
                <strong>同建筑共用配色</strong>
                <span>
                  {building.trim()
                    ? `所有「${building.trim()}」的配方会自动共用这一配色`
                    : '填写生产建筑后，会自动匹配该建筑的卡片配色'}
                </span>
              </div>
            </div>

            <div className="divider" />

            <DialogStackSection
              kind="inputs"
              rows={inputs}
              error={errors.inputs}
              onUpdate={updateRow}
              onAdd={addRow}
              onRemove={removeRow}
            />

            <div className="divider" />

            <DialogStackSection
              kind="outputs"
              rows={outputs}
              error={errors.outputs}
              onUpdate={updateRow}
              onAdd={addRow}
              onRemove={removeRow}
            />

            <label className="field">
              <span className="field-label">备注（可选）</span>
              <textarea
                className="input textarea"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="这道配方有什么用途、限制或注意事项？"
                rows={2}
                maxLength={1000}
              />
            </label>
          </div>

          <div className="dialog-foot">
            <span className="auto-graph-note">
              <Icon name="sparkles" size={15} />
              保存后自动生成物品卡片并连线
            </span>
            <div className="dialog-actions">
              <button type="button" className="btn btn-subtle" onClick={onClose}>
                取消
              </button>
              <button type="submit" className="btn btn-primary">
                <Icon name="plus" size={16} strokeWidth={2.1} />
                添加到画布
              </button>
            </div>
          </div>
        </form>

        <datalist id="dialog-buildings">
          {existingBuildings.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
        <datalist id="dialog-items">
          {existingItems.map((name) => (
            <option key={name} value={name} />
          ))}
        </datalist>
      </div>
    </div>
  );
}

function DialogStackSection({
  kind,
  rows,
  error,
  onUpdate,
  onAdd,
  onRemove,
}: {
  kind: 'inputs' | 'outputs';
  rows: StackDraft[];
  error?: string;
  onUpdate: (kind: 'inputs' | 'outputs', key: string, field: 'item' | 'amount', value: string) => void;
  onAdd: (kind: 'inputs' | 'outputs') => void;
  onRemove: (kind: 'inputs' | 'outputs', key: string) => void;
}) {
  const isInput = kind === 'inputs';
  const title = isInput ? '原料' : '产物';
  const hint = isInput ? '每批消耗 · 可以留空' : '每批产出 · 至少填写一项';
  const placeholder = isInput ? '原料名称，例如：铁矿石' : '产物名称，例如：铁板';
  return (
    <section className="dialog-stack-section" aria-label={`${title}列表`}>
      <div className="stack-section-head">
        <div>
          <h3>{title}</h3>
          <span>{hint}</span>
        </div>
        <button type="button" className="link-btn" onClick={() => onAdd(kind)}>
          <Icon name="plus" size={14} strokeWidth={2} />
          添加{title}
        </button>
      </div>
      <div className="dialog-stack-list">
        {rows.map((row, index) => {
          const invalidAmount = !!row.item.trim() && !(Number(row.amount) > 0);
          return (
            <div className="stack-edit-row dialog-stack-row" key={row.key}>
              <input
                className="input stack-item-input"
                value={row.item}
                onChange={(event) => onUpdate(kind, row.key, 'item', event.target.value)}
                placeholder={placeholder}
                list="dialog-items"
                aria-label={`${title} ${index + 1} 名称`}
                aria-invalid={!!error && index === 0 && !row.item.trim() ? false : undefined}
                maxLength={60}
                spellCheck={false}
              />
              <NumberStepper
                className="amount-input"
                value={Number(row.amount)}
                onChange={(next) => onUpdate(kind, row.key, 'amount', String(next))}
                raw={row.amount}
                onRawChange={(next) => onUpdate(kind, row.key, 'amount', next)}
                min={0.01}
                step={1}
                prefix="×"
                label={`${title} ${index + 1} 每批数量`}
                title="每批数量"
                hasError={invalidAmount}
                invalid={invalidAmount}
              />
              <button
                type="button"
                className="row-remove"
                onClick={() => onRemove(kind, row.key)}
                aria-label={`删除第 ${index + 1} 项${title}`}
                title="删除这一项"
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          );
        })}
        {rows.length === 0 && (
          <div className="dialog-stack-empty">
            {isInput ? '没有原料，适合采矿或采集类配方。' : '还没有产物，点击右上角添加一项。'}
          </div>
        )}
      </div>
      {error && <span className="field-error">{error}</span>}
    </section>
  );
}
