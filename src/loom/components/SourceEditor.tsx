import { useEffect, useRef } from 'react';
import { EditorState, Transaction } from '@codemirror/state';
import { EditorView, drawSelection, keymap } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { markdown } from '@codemirror/lang-markdown';
import { html } from '@codemirror/lang-html';
import { xml } from '@codemirror/lang-xml';
import { tags } from '@lezer/highlight';
import './source-editor.css';

export interface SourceEditorProps {
  value: string;
  onChange(value: string): void;
  language: 'markdown' | 'svg';
  ariaLabel: string;
  testId?: string;
  className?: string;
  autoFocus?: boolean;
  onEscape?(): void;
  onModEnter?(): void;
  onBlur?(): void;
  readOnly?: boolean;
}

/** 源码高亮配色：全部走 --gc-* 主题变量，亮 / 暗主题都可读。 */
const highlightStyle = HighlightStyle.define([
  {
    tag: [tags.heading1, tags.heading2, tags.heading3, tags.heading4, tags.heading5, tags.heading6],
    color: 'var(--gc-accent)',
    fontWeight: '650',
  },
  { tag: [tags.strong, tags.emphasis], color: 'var(--gc-text-1)', fontWeight: '650' },
  { tag: [tags.link, tags.url], color: 'var(--gc-status-info)', textDecoration: 'underline' },
  { tag: [tags.monospace, tags.string, tags.attributeValue], color: 'var(--gc-status-ok)' },
  { tag: [tags.contentSeparator, tags.quote, tags.meta], color: 'var(--gc-text-2)' },
  { tag: [tags.tagName, tags.angleBracket], color: 'var(--gc-accent)' },
  { tag: [tags.attributeName, tags.labelName, tags.className], color: 'var(--gc-status-info)' },
  { tag: [tags.keyword, tags.operatorKeyword, tags.controlKeyword], color: 'var(--gc-status-warn)' },
  { tag: [tags.number, tags.bool, tags.null], color: 'var(--gc-status-warn)' },
  { tag: tags.comment, color: 'var(--gc-text-3)', fontStyle: 'italic' },
  { tag: tags.invalid, color: 'var(--gc-status-danger)' },
]);

/** 编辑器主题：颜色 / 字号走 --gc-* 变量，亮暗主题自适应；高度由外层 flex 决定。 */
const editorTheme = EditorView.theme({
  '&': {
    flex: '1 1 auto',
    height: 'auto',
    minHeight: '0',
    backgroundColor: 'transparent',
    color: 'var(--gc-text-1)',
    fontFamily: 'var(--gc-font-mono)',
    fontSize: 'var(--gc-font-body)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    flex: '1 1 auto',
    minHeight: '0',
    overflow: 'auto',
    fontFamily: 'var(--gc-font-mono)',
    lineHeight: '1.6',
  },
  '.cm-content': { padding: '10px 12px', caretColor: 'var(--gc-text-1)' },
  '.cm-line': { padding: '0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--gc-text-1)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'var(--gc-fill-22)',
  },
  '.cm-content ::selection': { backgroundColor: 'var(--gc-fill-22)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--gc-fill-12)' },
  '.cm-searchMatch': { outline: '1px solid var(--gc-status-warn)' },
  '.cm-panels': { backgroundColor: 'var(--gc-surface-2)', color: 'var(--gc-text-1)' },
  '.cm-tooltip': {
    border: '1px solid var(--gc-border-strong)',
    borderRadius: 'var(--gc-radius-sm)',
    backgroundColor: 'var(--gc-surface-2)',
    color: 'var(--gc-text-1)',
  },
});

/** 语言扩展按需创建：Markdown 内嵌 HTML 标签也高亮；SVG 走 XML 高亮。 */
function languageExtension(language: SourceEditorProps['language']) {
  return language === 'markdown'
    ? markdown({ htmlTagLanguage: html({ matchClosingTags: false, autoCloseTags: false }) })
    : xml();
}

/**
 * 基于 CodeMirror 6 的受控源码编辑器：自动换行、历史撤销、语法高亮，高度由外层布局决定，
 * 自身不提供手动 resize。data-testid 与 aria-label 落在包装容器 / 编辑区上。
 */
export function SourceEditor({
  value,
  onChange,
  language,
  ariaLabel,
  testId,
  className,
  autoFocus = false,
  onEscape,
  onModEnter,
  onBlur,
  readOnly = false,
}: SourceEditorProps) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const callbacksRef = useRef({ onChange, onEscape, onModEnter, onBlur });
  callbacksRef.current = { onChange, onEscape, onModEnter, onBlur };
  // 外部受控同步的 dispatch 不应再回调 onChange（避免回声写入）。
  const syncingRef = useRef(false);

  // 语言 / aria-label / 只读变化时重建视图；普通键入不会触发（value 变化走同步 effect）。
  useEffect(() => {
    const parent = wrapperRef.current;
    if (!parent) return;
    const state = EditorState.create({
      doc: valueRef.current,
      extensions: [
        history(),
        drawSelection(),
        EditorView.lineWrapping,
        editorTheme,
        languageExtension(language),
        syntaxHighlighting(highlightStyle),
        EditorView.contentAttributes.of({
          'aria-label': ariaLabel,
          'aria-multiline': 'true',
          spellcheck: 'false',
        }),
        EditorView.editable.of(!readOnly),
        EditorState.readOnly.of(readOnly),
        keymap.of([
          {
            key: 'Escape',
            run: () => {
              const handleEscape = callbacksRef.current.onEscape;
              if (!handleEscape) return false;
              handleEscape();
              return true;
            },
          },
          {
            key: 'Mod-Enter',
            run: () => {
              const handleEnter = callbacksRef.current.onModEnter;
              if (!handleEnter) return false;
              handleEnter();
              return true;
            },
          },
          ...defaultKeymap,
          ...historyKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !syncingRef.current) {
            callbacksRef.current.onChange(update.state.doc.toString());
          }
        }),
        EditorView.domEventHandlers({
          blur: () => {
            const handleBlur = callbacksRef.current.onBlur;
            if (handleBlur) handleBlur();
            return false;
          },
        }),
      ],
    });
    const view = new EditorView({ state, parent });
    viewRef.current = view;
    if (autoFocus) view.focus();
    return () => {
      if (viewRef.current === view) viewRef.current = null;
      view.destroy();
    };
  }, [language, ariaLabel, readOnly, autoFocus]);

  // 受控 value 同步：仅在外部值与文档不同时整篇替换，且不污染撤销历史。
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (view.state.doc.toString() === value) return;
    syncingRef.current = true;
    try {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
        annotations: Transaction.addToHistory.of(false),
      });
    } finally {
      syncingRef.current = false;
    }
  }, [value]);

  return (
    <div
      ref={wrapperRef}
      className={`source-editor${className ? ` ${className}` : ''}`}
      data-testid={testId}
      data-language={language}
    />
  );
}