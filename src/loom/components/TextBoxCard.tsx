import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { TextBoxPatch, TextBoxState } from '../types';
import { renderMarkdown } from '../markdown';
import { useT } from '../i18n';
import { ResizeHandles, type ResizeDirection } from './ResizeHandles';

export interface TextBoxCardProps {
  textBox: TextBoxState;
  selected: boolean;
  onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void;
  onResizePointerDown(event: ReactPointerEvent<HTMLButtonElement>, direction: ResizeDirection): void;
  /** 画布内直接编辑：实时写回 Markdown 源码（走合并撤销）。 */
  onEditTextBox(id: string, patch: TextBoxPatch): void;
}

/**
 * 画布上的注释文本框：默认渲染 Markdown 结果；双击进入框内源码编辑，
 * 失焦 / Esc / Ctrl(⌘)+Enter 退出回到渲染视图。编辑时隐藏缩放手柄。
 */
export function TextBoxCard({
  textBox,
  selected,
  onPointerDown,
  onResizePointerDown,
  onEditTextBox,
}: TextBoxCardProps) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement>(null);

  // 进入编辑：聚焦并把光标放到末尾。
  useEffect(() => {
    if (!editing) return;
    const el = editorRef.current;
    if (!el) return;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange(end, end);
  }, [editing]);

  // 选中被清掉（点空白 / Esc / 选中别处）时退出编辑。
  useEffect(() => {
    if (!selected && editing) setEditing(false);
  }, [selected, editing]);

  const html = useMemo(() => renderMarkdown(textBox.markdown), [textBox.markdown]);
  const empty = textBox.markdown.trim() === '';

  const exitEditing = (): void => {
    setEditing(false);
  };

  const handleInlineKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      exitEditing();
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      exitEditing();
    }
  };

  return (
    <div
      className={`loom-textbox${selected ? ' is-selected' : ''}${editing ? ' is-editing' : ''}`}
      style={{ left: textBox.x, top: textBox.y, width: textBox.w, height: textBox.h }}
      data-testid="loom-textbox"
      data-textbox-id={textBox.id}
      data-loom-decoration={`text-box:${textBox.id}`}
      data-selected={selected ? 'true' : undefined}
      data-rendered={editing ? 'false' : 'true'}
      data-editing={editing ? 'true' : undefined}
      onPointerDown={onPointerDown}
      onDoubleClick={(event) => {
        event.stopPropagation();
        if (!editing) setEditing(true);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {editing ? (
        <textarea
          ref={editorRef}
          className="loom-textbox-inline"
          data-testid="textbox-inline-editor"
          aria-label={t('源码')}
          spellCheck={false}
          value={textBox.markdown}
          onChange={(event) => onEditTextBox(textBox.id, { markdown: event.target.value })}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
          onKeyDown={handleInlineKeyDown}
          onBlur={exitEditing}
        />
      ) : empty ? (
        <div className="loom-textbox-empty">{t('空白注释')}</div>
      ) : (
        <div
          className="loom-textbox-content loom-markdown"
          // renderMarkdown 内部已做净化，这里只注入渲染结果。
          dangerouslySetInnerHTML={{ __html: html }}
        />
      )}
      {selected && !editing && (
        <ResizeHandles kind="text-box" id={textBox.id} onResizePointerDown={onResizePointerDown} />
      )}
    </div>
  );
}