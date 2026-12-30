import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import TurndownService from 'turndown';
import { gfm } from 'turndown-plugin-gfm';
import type { TextBoxPatch, TextBoxState } from '../types';
import { renderMarkdown } from '../markdown';
import { useT } from '../i18n';
import { ResizeHandles, type ResizeDirection } from './ResizeHandles';
import './textbox-editor.css';

export interface TextBoxCardProps {
  textBox: TextBoxState;
  selected: boolean;
  onPointerDown(event: ReactPointerEvent<HTMLDivElement>): void;
  onResizePointerDown(event: ReactPointerEvent<HTMLButtonElement>, direction: ResizeDirection): void;
  /** 画布内直接编辑：实时写回 Markdown（走合并撤销）。 */
  onEditTextBox(id: string, patch: TextBoxPatch): void;
}

/**
 * 内嵌 HTML 里需要原样保留（不转成 Markdown 语法）的标签：这些标签在
 * renderMarkdown 里被允许、但没有对应的 Markdown 写法，转掉就丢格式（下划线、上下标、details 等）。
 */
const KEEP_TAGS = new Set([
  'font', 'mark', 'sub', 'sup', 'u', 'ins', 'kbd', 'abbr', 'details', 'summary', 'center',
  'figure', 'figcaption', 'small', 'q', 'cite', 'var', 'samp', 'time', 'bdi', 'bdo', 'wbr',
]);

/** 是否是带可见样式 / 颜色的原始标签（span style="color:..."、其它带 style 的标签都保留 outerHTML）。 */
function hasExplicitStyle(node: Element): boolean {
  const style = node.getAttribute('style');
  return style !== null && style.trim() !== '';
}

function hasRawStyle(node: Element): boolean {
  if (hasExplicitStyle(node)) return true;
  return node.hasAttribute('color')
    || node.hasAttribute('align')
    || node.hasAttribute('bgcolor');
}

/**
 * 表格结构标签：marked 渲染对齐表格会给 th / td 写 align（GFM 表格的合法对齐信息），
 * 若把 align 当成「原始内嵌样式」而保留 outerHTML，preserveRawHtml 规则会抢在 GFM 表格
 * 规则之前命中，把表格拆成 HTML 单元格 + 残留管道行。因此表格结构标签只有显式非空
 * style 才保留原始 HTML；align / color / bgcolor 交给 GFM 表格规则转成对齐的 Markdown 表格。
 */
const TABLE_STRUCTURE_TAGS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th']);

/** 表格结构元素（table 自身或单元格等）是否带显式 style：带 style 的单元格要求整张表保留 HTML。 */
const TABLE_PART_STYLE_SELECTOR = ['thead', 'tbody', 'tfoot', 'tr', 'td', 'th']
  .map((tag) => `${tag}[style]`)
  .join(', ');

function tableNeedsRawHtml(table: Element): boolean {
  if (hasExplicitStyle(table)) return true;
  // 单元格带 style 时整张表保留原始 HTML（样式优先），否则 gfm 表格规则会把
  // `<td style="...">` 的 outerHTML 当成单元格内容塞进管道行，产生错乱。
  const parts = table.querySelectorAll(TABLE_PART_STYLE_SELECTOR);
  for (const part of parts) {
    if (hasExplicitStyle(part)) return true;
  }
  return false;
}

/**
 * 需要整体保留为 HTML 的节点：无 Markdown 写法的标签（KEEP_TAGS），以及带 style / color /
 * align / bgcolor 的非表格元素（避免丢颜色、对齐等内嵌 HTML 样式）。表格结构标签只按显式
 * style 判断（见 TABLE_STRUCTURE_TAGS 注释）。不依赖全局 HTMLElement，这样 Node + jsdom
 * 的测试环境里同样可用；用 nodeType === 1 判断元素节点。
 */
function shouldPreserveHtml(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (KEEP_TAGS.has(tag)) return true;
  if (tag === 'table') return tableNeedsRawHtml(el);
  if (TABLE_STRUCTURE_TAGS.has(tag)) return hasExplicitStyle(el);
  return hasRawStyle(el);
}

function createTurndown(): TurndownService {
  const service = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    strongDelimiter: '**',
    linkStyle: 'inlined',
    // 反斜杠硬换行：`第一行\` + 换行；不依赖会被清理的尾随空格，marked（GFM）会还原为 <br>，
    // 段内换行 / 引用内换行编辑一次后仍是一段（初版 br: '\n' 会把 <br> 变成段落分隔 \n\n）。
    br: '\\',
    hr: '---',
  });
  // GFM：表格、删除线、任务列表。
  service.use(gfm);
  // keep 兜底：没有默认转换规则的标签（span、div、font、mark、details...）走保留规则。
  service.keep(shouldPreserveHtml);
  // addRule 规则优先于 turndown 默认规则（addRule 是 unshift）；p / h1 / li 等带 style、
  // color、align 的节点也必须整体保留，否则会被默认的段落 / 标题 / 列表规则转成 Markdown 丢样式。
  service.addRule('preserveRawHtml', {
    filter: shouldPreserveHtml,
    replacement: (_content, node) => node.outerHTML,
  });
  // 字面 <tag> 文本：turndown 默认只转义 Markdown 语法、不转义 '<'，写回后再次渲染会被当成
  // 真实 HTML（`<b>` 变加粗、`<script>` 被净化删掉）。仅在「非代码」文本节点输出时把 '<' 编码为
  // &lt;：turndown 对 CODE 内的文本节点直接取 nodeValue（不走 escape），围栏代码块直接取
  // textContent，所以行内代码与代码块内容保持原样。
  const originalEscape = service.escape.bind(service);
  service.escape = (text: string): string => originalEscape(text).replace(/</g, '&lt;');
  return service;
}

let turndownService: TurndownService | null = null;

/** 把可编辑区 innerHTML 转回 Markdown；转换异常返回 null（调用方保留最后有效内容）。 */
function domToMarkdown(html: string): string | null {
  try {
    if (!turndownService) turndownService = createTurndown();
    return turndownService
      .turndown(html)
      .replace(/\u00a0/g, ' ')
      .replace(/\s+$/, '');
  } catch {
    return null;
  }
}

/** 把光标放到可编辑区末尾。 */
function placeCaretAtEnd(el: HTMLElement): void {
  const selection = typeof window !== 'undefined' ? window.getSelection() : null;
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * 编辑区内部是否已有非折叠选区（例如双击选中的词）。有则在进入编辑时保留该选区，
 * 不再强制把光标移到末尾；没有才放到末尾。选区在已被替换掉的只读节点里时返回 false。
 */
function hasSelectionInside(el: HTMLElement): boolean {
  const selection = typeof window !== 'undefined' ? window.getSelection() : null;
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
  const { anchorNode, focusNode } = selection;
  return anchorNode !== null && focusNode !== null && el.contains(anchorNode) && el.contains(focusNode);
}

/**
 * 画布上的注释文本框：默认渲染 Markdown 结果；双击进入框内「所见即所得」编辑
 * （contentEditable 直接编辑渲染后的 HTML，input 时用 turndown 转回 Markdown 实时写回）。
 * 失焦 / Esc / Ctrl(⌘)+Enter 退出回到只读渲染视图；编辑时隐藏缩放手柄。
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
  const editorRef = useRef<HTMLDivElement>(null);
  // 最近一次写入父级（或进入/外部同步后）的 markdown。自身输入触发的 props 回声与它相等，
  // 因此不回灌 innerHTML（回灌会重置光标 / 打断输入法组合）；只有不相等（外部变化）才同步。
  const lastEmittedRef = useRef<string | null>(null);

  // 进入编辑时初始化一次 innerHTML 并聚焦到末尾；编辑期间只有外部 markdown 变化（右栏 / 撤销）
  // 且不等于编辑区当前内容时才重新灌入。自身输入触发的 markdown 变化不会碰 DOM。
  useEffect(() => {
    if (!editing) {
      lastEmittedRef.current = null;
      return;
    }
    const el = editorRef.current;
    if (!el) return;
    const fresh = lastEmittedRef.current === null;
    if (!fresh && lastEmittedRef.current === textBox.markdown) return;
    // 首次进入，或外部（右栏源码 / 撤销 / 切换）改了 markdown：同步为渲染后的 HTML。
    // 空 markdown 渲染结果为空字符串，编辑区保持空（flex 填满文本框，CSS min-height: 0 不撑高小文本框）。
    lastEmittedRef.current = textBox.markdown;
    const html = renderMarkdown(textBox.markdown);
    el.innerHTML = html;
    if (fresh) {
      el.focus();
      // 若编辑器内已有选区（双击选词落在编辑区内的情况）则保留；否则光标放到末尾。
      if (!hasSelectionInside(el)) placeCaretAtEnd(el);
    } else if (document.activeElement === el) {
      placeCaretAtEnd(el);
    }
  }, [editing, textBox.markdown]);

  // 选中被清掉（点空白 / Esc / 选中别处）时退出编辑。
  useEffect(() => {
    if (!selected && editing) setEditing(false);
  }, [selected, editing]);

  // 只读视图才需要整段渲染；编辑期间 innerHTML 由 effect 单独维护，避免每次 input 写回
  // 触发 props 更新时都全量 renderMarkdown 一遍（大文本编辑更顺）。
  const html = useMemo(
    () => (editing ? '' : renderMarkdown(textBox.markdown)),
    [editing, textBox.markdown],
  );
  const empty = textBox.markdown.trim() === '';

  const exitEditing = (): void => {
    setEditing(false);
  };

  /** 读取当前可编辑区 DOM，转成 Markdown 并写回；转换失败时保留最后一次有效内容。 */
  const emitFromDom = (): void => {
    const el = editorRef.current;
    if (!el) return;
    const markdown = domToMarkdown(el.innerHTML);
    if (markdown === null) return;
    if (markdown === lastEmittedRef.current) return;
    lastEmittedRef.current = markdown;
    onEditTextBox(textBox.id, { markdown });
  };

  const handleInput = (): void => {
    // 输入法组合输入期间也会触发 input：照样转换写回，但不重设 DOM（上方 effect 因 lastEmitted
    // 相等而跳过），所以不会打断 IME；compositionend 再兜底同步一次。
    emitFromDom();
  };

  const handleCompositionEnd = (): void => {
    emitFromDom();
  };

  /** 退出编辑前把 DOM 中最后一次输入同步写回（blur 前 input 一般已触发，这里只是兜底）。 */
  const commitAndExit = (): void => {
    emitFromDom();
    exitEditing();
  };

  const handleInlineKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      commitAndExit();
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      commitAndExit();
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
        <div
          key="editor"
          ref={editorRef}
          className="loom-textbox-content loom-markdown loom-textbox-inline-editor"
          contentEditable
          suppressContentEditableWarning
          data-testid="textbox-inline-editor"
          role="textbox"
          aria-multiline="true"
          aria-label={t('文本框')}
          spellCheck={false}
          onInput={handleInput}
          onCompositionEnd={handleCompositionEnd}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.stopPropagation()}
          onKeyDown={handleInlineKeyDown}
          onBlur={commitAndExit}
        />
      ) : empty ? (
        <div key="empty" className="loom-textbox-empty">
          {t('空白注释')}
        </div>
      ) : (
        <div
          key="readonly"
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
