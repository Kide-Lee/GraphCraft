import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import type { RecipeDoc } from '../types';
import { buildingColor, itemColor } from '../lib/model';
import { Icon, buildingIcon } from './Icon';

export type LibraryEntityKind = 'item' | 'building';

interface LibraryAddDialogProps {
  kind: LibraryEntityKind;
  doc: RecipeDoc;
  onClose: () => void;
  /** 返回错误文案，成功返回 null（由 App 完成提交、选择与提示） */
  onSubmit: (name: string) => string | null;
}

/**
 * 左栏资源库的简单添加弹窗：物品只需要名称；建筑也只需要名称。
 * 保存后物品立即生成独立物品卡片，建筑则可在添加 / 编辑配方时选用。
 */
export function LibraryAddDialog({ kind, doc, onClose, onSubmit }: LibraryAddDialogProps) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const isItem = kind === 'item';
  const title = isItem ? '添加物品' : '添加建筑';
  const trimmed = name.trim();
  const accent = isItem
    ? itemColor(trimmed || '新物品')
    : buildingColor(trimmed || '未指定建筑');
  const previewIcon = isItem ? 'box' : buildingIcon(trimmed || '未指定建筑');
  const previewName = trimmed || (isItem ? '新物品' : '新建筑');
  const count = isItem ? doc.items.length : (doc.buildings ?? []).length;

  useEffect(() => {
    inputRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopImmediatePropagation();
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', handleEscape, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleEscape, true);
    };
  }, []);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const value = name.trim();
    if (!value) {
      setError(isItem ? '给物品起个名字吧' : '给建筑起个名字吧');
      inputRef.current?.focus();
      return;
    }
    if (value.length > (isItem ? 60 : 60)) {
      setError(isItem ? '物品名称请控制在 60 个字以内' : '建筑名称请控制在 60 个字以内');
      return;
    }
    const result = onSubmit(value);
    if (result) {
      setError(result);
      inputRef.current?.focus();
      return;
    }
    onCloseRef.current();
  };

  return (
    <div
      className="modal-backdrop"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="dialog add-dialog library-add-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="library-add-title"
      >
        <div className="dialog-head">
          <div>
            <div className="panel-eyebrow">{isItem ? 'NEW ITEM' : 'NEW BUILDING'}</div>
            <h2 id="library-add-title" className="dialog-title">
              {title}
            </h2>
            <p className="dialog-subtitle">
              {isItem
                ? '添加一张独立的物品卡片；之后写进配方的原料或产物时会自动连接。'
                : '添加一个建筑条目，之后可以在添加或编辑配方时选用。'}
            </p>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={onClose}
            aria-label={`关闭${title}对话框`}
            title="关闭"
          >
            <Icon name="close" size={18} />
          </button>
        </div>

        <form className="dialog-form" onSubmit={handleSubmit} noValidate>
          <div className="dialog-scroll">
            <label className="field">
              <span className="field-label">
                {isItem ? '物品名称' : '建筑名称'} <em>*</em>
              </span>
              <input
                ref={inputRef}
                className={`input input-name ${error ? 'has-error' : ''}`}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  if (error) setError(null);
                }}
                placeholder={isItem ? '例如：合金锭' : '例如：高炉'}
                aria-label={isItem ? '物品名称' : '建筑名称'}
                aria-invalid={!!error}
                maxLength={60}
                spellCheck={false}
              />
              {error && <span className="field-error">{error}</span>}
            </label>

            <div className="library-preview" style={{ '--accent': accent } as CSSProperties}>
              <span className="library-icon">
                <Icon name={previewIcon} size={16} />
              </span>
              <div>
                <strong>{previewName}</strong>
                <span>
                  {isItem
                    ? '独立物品卡片 · 按物品名配色'
                    : '建筑 · 同建筑配方共用这一配色'}
                </span>
              </div>
            </div>

            <div className="inline-notice">
              <Icon name="info" size={15} />
              <span>
                {isItem
                  ? '手动添加的物品即使没有任何配方引用，也会留在画布上；隐藏后卡片与它相连的物料线会一起收起。'
                  : '隐藏建筑会一起隐藏属于它的全部配方卡片；重新显示后，之前单独隐藏的配方仍然保持隐藏。'}
              </span>
            </div>
          </div>

          <div className="dialog-foot">
            <span className="auto-graph-note">
              <Icon name="sparkles" size={15} />
              {isItem ? '保存后立即生成一张独立物品卡片' : '保存后可在配方的「生产建筑」中选用'}
            </span>
            <span className="library-dialog-count">
              现有 {count} {isItem ? '种物品' : '个建筑'}
            </span>
            <div className="dialog-actions">
              <button type="button" className="btn btn-subtle" onClick={onClose}>
                取消
              </button>
              <button type="submit" className="btn btn-primary">
                <Icon name="plus" size={16} strokeWidth={2.1} />
                {isItem ? '添加物品' : '添加建筑'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
