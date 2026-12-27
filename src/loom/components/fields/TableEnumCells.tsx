/**
 * 表格 / 字典行内的选择值单元格：单选 combobox 与多选弹层。
 *
 * - 单选：`table-enum-input` + `table-enum-option`；引用资源时可输入过滤 / 自动扩展
 *   （是否创建目标元素由 core 的 autoExtend 决定，失败时回退），自定义选项只能从列表里选。
 * - 多选：`table-multi-enum-trigger` 显示已选摘要，点击打开 `table-multi-enum-menu` 弹层；
 *   弹层里的 `table-enum-option` 点击即切换选中（添加 / 去掉），可连续操作、不重复。
 * - 两种弹层都用 portal + fixed 定位，避免被表体 / 画布 transform 裁剪；根节点都带
 *   `loom-table-enum-menu` 类，字典弹层据此判断点击是否发生在选择弹层内部。
 */

import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { CommitResult, EnumSpec, LoomDoc, ScalarValue } from '../../types';
import { Icon } from '../../Icon';
import { useT } from '../../i18n';
import { choiceOptionDisplayFor } from '../../schema';
import {
  choiceOptionsFor,
  matchChoiceKey,
  multiChoiceValue,
  sameStringList,
  singleChoiceValue,
  uniqueStrings,
} from './choice';
import './choice.css';

export interface TableEnumCellProps {
  doc: LoomDoc;
  spec: EnumSpec;
  value: ScalarValue;
  onCommit(next: ScalarValue): CommitResult;
  placeholder?: string;
  ariaLabel?: string;
  /** 显示用语言；缺省为文档显示语言。 */
  language?: string;
}

interface MenuPosition {
  left: number;
  top: number;
  width: number;
}

const ENUM_OPTION_LIMIT = 200;

const stopEvent = (event: { stopPropagation(): void }): void => {
  event.stopPropagation();
};

/** 单选选择单元格：引用资源时可输入过滤 / 自动扩展，自定义选项只能从列表中选择。 */
export function EnumCell({
  doc,
  spec,
  value,
  onCommit,
  placeholder,
  ariaLabel,
  language,
}: TableEnumCellProps) {
  const t = useT();
  const inline = spec.source === 'inline';
  const currentText = singleChoiceValue(spec, value);
  const displayLabel = (option: string): string =>
    choiceOptionDisplayFor(spec, option, doc, language);
  const displayCurrent = displayLabel(currentText);
  const [draft, setDraft] = useState(displayCurrent);
  /** 本次聚焦期间用户是否实际改动过输入（未改动时失焦 / 回车不得提交）。 */
  const [draftDirty, setDraftDirty] = useState(false);
  const [focused, setFocused] = useState(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const suppressBlurRef = useRef(false);
  const menuId = useId();

  useEffect(() => {
    if (!focused) setDraft(displayCurrent);
  }, [currentText, focused, displayCurrent]);

  const { options: allNames, targetMissing } = useMemo(
    () => choiceOptionsFor(spec, doc),
    [spec, doc],
  );
  const lowered = query.trim().toLowerCase();
  const filtered = lowered
    ? allNames.filter(
        (name) => name.toLowerCase().includes(lowered) || displayLabel(name).toLowerCase().includes(lowered),
      )
    : allNames;
  const options = filtered.slice(0, ENUM_OPTION_LIMIT);
  const optionsLengthRef = useRef(options.length);
  optionsLengthRef.current = options.length;

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    const update = (): void => {
      const input = inputRef.current;
      if (!input) return;
      const rect = input.getBoundingClientRect();
      const width = Math.min(Math.max(rect.width, 160), Math.max(160, window.innerWidth - 16));
      const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
      const estimate = Math.min(200, optionsLengthRef.current * 26 + 8);
      let top = rect.bottom + 3;
      if (top + estimate > window.innerHeight - 8) {
        top = Math.max(8, rect.top - 3 - estimate);
      }
      setMenuPos({ left, top, width });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, query, doc, spec]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const menu = menuRef.current;
    if (!menu) return;
    const item = menu.querySelector<HTMLElement>(`[data-loom-enum-index="${activeIndex}"]`);
    item?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const commitText = (raw: string): boolean => {
    const rawText = raw.trim();
    const match = matchChoiceKey(rawText, allNames, displayLabel);
    let next: string;
    if (rawText === '') next = '';
    else if (match.key !== null) next = match.key;
    else if (match.ambiguous || inline) {
      setDraft(displayCurrent);
      setDraftDirty(false);
      setOpen(false);
      return false;
    }
    else next = rawText;
    if (next === currentText) {
      setDraft(displayCurrent);
      setDraftDirty(false);
      setOpen(false);
      return true;
    }
    const result = onCommit(next);
    if (!result.ok) {
      setDraft(displayCurrent);
      setDraftDirty(false);
      setOpen(false);
      return false;
    }
    setDraft(displayLabel(next));
    setDraftDirty(false);
    setOpen(false);
    return true;
  };

  const openMenu = (): void => {
    setQuery('');
    setActiveIndex(-1);
    setOpen(true);
  };

  const handleFocus = (): void => {
    setFocused(true);
    setDraft(displayCurrent);
    setDraftDirty(false);
    openMenu();
  };

  const handleChange = (raw: string): void => {
    setDraft(raw);
    setDraftDirty(true);
    setQuery(raw);
    setActiveIndex(-1);
    setOpen(true);
  };

  /** 只有真正编辑过、且内容与当前显示名不同，失焦 / 回车才允许提交。 */
  const hasEditedDraft = (): boolean => draftDirty && draft.trim() !== displayCurrent.trim();

  const handleBlur = (): void => {
    if (suppressBlurRef.current) {
      suppressBlurRef.current = false;
      setDraftDirty(false);
      setFocused(false);
      setOpen(false);
      return;
    }
    if (hasEditedDraft()) commitText(draft);
    else {
      setDraft(displayCurrent);
      setDraftDirty(false);
    }
    setFocused(false);
    setOpen(false);
  };

  const finishWithSuccess = (): void => {
    suppressBlurRef.current = true;
    inputRef.current?.blur();
    setFocused(false);
  };

  const chooseOption = (name: string): void => {
    if (commitText(name)) finishWithSuccess();
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const chosen = open && activeIndex >= 0 && options[activeIndex] ? options[activeIndex] : null;
      if (chosen) {
        if (commitText(chosen)) finishWithSuccess();
      } else if (hasEditedDraft()) {
        if (commitText(draft)) finishWithSuccess();
      } else {
        // 未编辑时回车只收起候选，不改写当前值（显示译文可能与别的原始键同名）。
        setDraft(displayCurrent);
        setDraftDirty(false);
        setOpen(false);
      }
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (options.length === 0) return;
      event.preventDefault();
      if (!open) {
        openMenu();
        setActiveIndex(event.key === 'ArrowDown' ? 0 : options.length - 1);
        return;
      }
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((previous) => {
        if (previous < 0) return delta > 0 ? 0 : options.length - 1;
        return (previous + delta + options.length) % options.length;
      });
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setDraft(displayCurrent);
      setDraftDirty(false);
      setOpen(false);
      suppressBlurRef.current = true;
      inputRef.current?.blur();
      setFocused(false);
    }
  };

  const emptyText = inline
    ? allNames.length === 0
      ? t('还没有可选项')
      : t('没有匹配的选项')
    : targetMissing
      ? t('目标选择类型「{type}」不存在', { type: spec.enumType })
      : allNames.length === 0
        ? t('目标选择类型还没有元素')
        : t('没有匹配的元素');
  const inputLabel = ariaLabel ? `${ariaLabel} · ${t('选择值')}` : t('选择值');

  return (
    <>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-expanded={open}
        aria-haspopup="listbox"
        aria-controls={open ? menuId : undefined}
        aria-autocomplete="list"
        aria-label={inputLabel}
        aria-activedescendant={
          open && activeIndex >= 0 && options[activeIndex]
            ? `${menuId}-option-${activeIndex}`
            : undefined
        }
        className="loom-table-input"
        data-testid="table-enum-input"
        data-source={spec.source}
        data-multiple="false"
        value={draft}
        placeholder={placeholder ?? t('未选择')}
        spellCheck={false}
        autoComplete="off"
        onFocus={handleFocus}
        onBlur={handleBlur}
        onChange={(event) => handleChange(event.target.value)}
        onKeyDown={handleKeyDown}
        onClick={() => {
          if (!open) openMenu();
        }}
        onPointerDown={stopEvent}
      />
      {open && menuPos
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              className="loom-table-popover loom-table-enum-menu"
              data-testid="table-enum-menu"
              data-source={spec.source}
              data-multiple="false"
              style={{ left: menuPos.left, top: menuPos.top, width: menuPos.width }}
              onPointerDown={stopEvent}
              onMouseDown={stopEvent}
              onClick={stopEvent}
              onDoubleClick={stopEvent}
              onContextMenu={stopEvent}
              onWheel={stopEvent}
            >
              {options.length === 0 ? (
                <div className="loom-table-enum-empty">{emptyText}</div>
              ) : (
                options.map((name, index) => (
                  <button
                    key={name}
                    id={`${menuId}-option-${index}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={name === currentText}
                    className={`loom-table-enum-option${index === activeIndex ? ' is-active' : ''}${
                      name === currentText ? ' is-current' : ''
                    }`}
                    data-testid="table-enum-option"
                    data-value={name}
                    data-loom-enum-index={index}
                    onMouseDown={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      chooseOption(name);
                    }}
                  >
                    <span className="loom-table-enum-option-text">{displayLabel(name)}</span>
                    {name === currentText ? <Icon name="check" size={11} /> : null}
                  </button>
                ))
              )}
              {filtered.length > options.length ? (
                <div className="loom-table-enum-more">
                  {t('还有')} {filtered.length - options.length} {t('项，继续输入筛选')}
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

/**
 * 多选选择单元格：单元格内显示已选摘要，点击打开 fixed 定位的弹层；
 * 弹层中的选项点击即切换选中（添加 / 去掉），可连续操作，重复点击同一项不会产生重复值。
 */
export function MultiEnumCell({
  doc,
  spec,
  value,
  onCommit,
  placeholder,
  ariaLabel,
  language,
}: TableEnumCellProps) {
  const t = useT();
  const inline = spec.source === 'inline';
  const displayLabel = (option: string): string =>
    choiceOptionDisplayFor(spec, option, doc, language);
  const selected = useMemo(() => multiChoiceValue(spec, value), [spec, value]);
  const { options: allNames, targetMissing } = useMemo(
    () => choiceOptionsFor(spec, doc),
    [spec, doc],
  );
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(-1);
  const [menuPos, setMenuPos] = useState<MenuPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  const menuId = useId();

  const lowered = query.trim().toLowerCase();
  const filtered = lowered
    ? allNames.filter(
        (name) => name.toLowerCase().includes(lowered) || displayLabel(name).toLowerCase().includes(lowered),
      )
    : allNames;
  const options = filtered.slice(0, ENUM_OPTION_LIMIT);

  /** 弹层在拿到 fixed 坐标后才真正挂载；首次挂载完成后再聚焦筛选框。 */
  const menuMounted = open && menuPos !== null;

  const openMenu = (): void => {
    setQuery('');
    setActiveIndex(-1);
    setOpen(true);
  };

  /**
   * 收起弹层。`restoreFocus` 只在键盘关闭（Esc / Tab）时使用：把焦点还给触发器；
   * 点击外部关闭时传 false，由用户实际点中的目标接管焦点（不抢焦）。
   */
  const closeMenu = (restoreFocus = false): void => {
    setOpen(false);
    setQuery('');
    setActiveIndex(-1);
    if (restoreFocus) triggerRef.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (!open) {
      setMenuPos(null);
      return;
    }
    const update = (): void => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const rect = trigger.getBoundingClientRect();
      const width = Math.min(Math.max(rect.width, 190), Math.max(190, window.innerWidth - 16));
      const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
      const estimate = Math.min(240, options.length * 26 + 44);
      let top = rect.bottom + 3;
      if (top + estimate > window.innerHeight - 8) {
        const above = rect.top - 3 - estimate;
        top = above >= 8 ? above : Math.max(8, window.innerHeight - 8 - estimate);
      }
      setMenuPos({ left, top, width });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, query, doc, spec, selected.length, options.length]);

  // portal 要等 layout effect 算出 menuPos 才挂载；跟随挂载状态聚焦，首次打开也能落到筛选框。
  useLayoutEffect(() => {
    if (!menuMounted) return;
    filterRef.current?.focus({ preventScroll: true });
  }, [menuMounted]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const menu = menuRef.current;
    if (!menu) return;
    const item = menu.querySelector<HTMLElement>(`[data-loom-enum-index="${activeIndex}"]`);
    item?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (menuRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      // 外部按下只收起弹层，不把焦点抢回触发器（由用户实际点中的目标接管焦点）。
      setOpen(false);
      setQuery('');
      setActiveIndex(-1);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // 筛选框的 Esc 会 preventDefault + stopPropagation；这里兜底焦点停在弹层其他位置的情况，
      // 关闭后把焦点还给触发器（筛选框随后卸载，焦点不能落在 body）。
      closeMenu(true);
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  /** 提交切换后的选中项；与当前值相同（重复添加 / 去掉不存在的项）时不触发提交。 */
  const commitSelected = (next: readonly string[]): boolean => {
    const deduped = uniqueStrings(next);
    if (sameStringList(deduped, selected)) return true;
    return onCommit(deduped).ok;
  };

  const toggleOption = (name: string): void => {
    const next = selected.includes(name)
      ? selected.filter((item) => item !== name)
      : [...selected, name];
    commitSelected(next);
  };

  /** 回车：优先切换高亮项；没有高亮且输入了文本时——已有选项则切换、引用资源可新建、自定义选项忽略。 */
  const handleFilterKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (options.length === 0) return;
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((previous) => {
        if (previous < 0) return delta > 0 ? 0 : options.length - 1;
        return (previous + delta + options.length) % options.length;
      });
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (activeIndex >= 0 && options[activeIndex]) {
        toggleOption(options[activeIndex]);
        return;
      }
      const raw = query.trim();
      if (raw === '') return;
      const match = matchChoiceKey(raw, allNames, displayLabel);
      if (match.ambiguous) return;
      if (match.key !== null) {
        toggleOption(match.key);
        setQuery('');
        setActiveIndex(-1);
        return;
      }
      if (inline) return;
      if (selected.includes(raw)) {
        setQuery('');
        setActiveIndex(-1);
        return;
      }
      if (commitSelected([...selected, raw])) {
        setQuery('');
        setActiveIndex(-1);
      }
      return;
    }
    if (event.key === 'Tab') {
      // 不拦截默认 Tab：先把焦点还给触发器并收起弹层，浏览器再从触发器继续前进 / 后退。
      closeMenu(true);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
    }
  };

  const emptyText = inline
    ? allNames.length === 0
      ? t('还没有可选项')
      : t('没有匹配的选项')
    : targetMissing
      ? t('目标选择类型「{type}」不存在', { type: spec.enumType })
      : allNames.length === 0
        ? t('目标选择类型还没有元素')
        : t('没有匹配的选项');
  const triggerLabel = ariaLabel ? `${ariaLabel} · ${t('选择值')}` : t('选择值');
  const summaryText =
    selected.length > 0 ? selected.map((name) => displayLabel(name)).join('、') : (placeholder ?? '—');

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="loom-table-multi-trigger"
        data-testid="table-multi-enum-trigger"
        data-source={spec.source}
        data-multiple="true"
        data-selected-count={selected.length}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={triggerLabel}
        title={summaryText}
        onPointerDown={stopEvent}
        onClick={(event) => {
          event.stopPropagation();
          if (open) closeMenu();
          else openMenu();
        }}
      >
        <span className={`loom-table-multi-summary${selected.length === 0 ? ' is-empty' : ''}`}>
          {summaryText}
        </span>
        <Icon name="chevronDown" size={11} />
      </button>
      {open && menuPos
        ? createPortal(
            <div
              ref={menuRef}
              id={menuId}
              className="loom-table-popover loom-table-enum-menu loom-table-multi-enum-menu"
              data-testid="table-multi-enum-menu"
              data-source={spec.source}
              data-multiple="true"
              style={{ left: menuPos.left, top: menuPos.top, width: menuPos.width }}
              onPointerDown={stopEvent}
              onMouseDown={stopEvent}
              onClick={stopEvent}
              onDoubleClick={stopEvent}
              onContextMenu={stopEvent}
              onWheel={(event) => {
                event.stopPropagation();
              }}
            >
              <input
                ref={filterRef}
                type="text"
                role="combobox"
                aria-expanded="true"
                aria-haspopup="listbox"
                aria-controls={menuId}
                aria-autocomplete="list"
                aria-activedescendant={activeIndex >= 0 ? `${menuId}-option-${activeIndex}` : undefined}
                className="loom-table-input loom-table-multi-filter"
                data-testid="table-multi-enum-filter"
                value={query}
                placeholder={t('筛选选项…')}
                aria-label={t('筛选选项')}
                spellCheck={false}
                autoComplete="off"
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(-1);
                }}
                onKeyDown={handleFilterKeyDown}
              />
              {options.length === 0 ? (
                <div className="loom-table-enum-empty">{emptyText}</div>
              ) : (
                options.map((name, index) => {
                  const active = selected.includes(name);
                  return (
                    <button
                      key={name}
                      id={`${menuId}-option-${index}`}
                      type="button"
                      role="option"
                      tabIndex={-1}
                      aria-selected={active}
                      className={`loom-table-enum-option loom-table-multi-option${
                        index === activeIndex ? ' is-active' : ''
                      }${active ? ' is-current' : ''}`}
                      data-testid="table-enum-option"
                      data-value={name}
                      data-loom-enum-index={index}
                      onMouseDown={(event) => {
                        // 保持焦点在筛选框；激活统一走 click（鼠标 / Enter / Space / 辅助技术）。
                        event.preventDefault();
                        event.stopPropagation();
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        toggleOption(name);
                      }}
                      onMouseEnter={() => setActiveIndex(index)}
                    >
                      <span className="loom-table-enum-check" aria-hidden="true">
                        {active ? <Icon name="check" size={10} /> : null}
                      </span>
                      <span className="loom-table-enum-option-text">{displayLabel(name)}</span>
                    </button>
                  );
                })
              )}
              {filtered.length > options.length ? (
                <div className="loom-table-enum-more">
                  {t('还有')} {filtered.length - options.length} {t('项，继续输入筛选')}
                </div>
              ) : null}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
