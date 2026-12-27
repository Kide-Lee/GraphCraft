/**
 * 语言设置弹窗：
 * - 管理项目支持的数据语言（文本 / 多语言字段可编辑的语言版本）；
 * - 设置显示语言（同时驱动软件 UI 语言与文本字段默认显示语言）。
 *
 * UI 内置中 / 日 / 英 / 西班牙四种翻译；显示语言为其它语言时 UI 回退英语。
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import type { CommitResult, LocalizationConfig, LoomDoc } from '../types';
import {
  DATA_LANGUAGES,
  UI_LANGUAGES,
  dataLanguageLabel,
  resolveUiLocale,
  useI18n,
} from '../i18n';
import { Icon } from '../Icon';
import { Button, useDialogFocus } from '../ui';
import './language-settings.css';

export interface LanguageSettingsDialogProps {
  doc: LoomDoc;
  onApply(next: LocalizationConfig): CommitResult;
  onClose(): void;
}

const MAX_LANGUAGE_CODE_LENGTH = 24;

/** 语言代码按 BCP 47 常见写法规范化：语言小写、两位地区大写、脚本首字母大写。 */
function normalizeCode(raw: string): string {
  const parts = raw.trim().replace(/_/g, '-').split('-').filter(Boolean);
  return parts
    .map((part, index) => {
      if (index === 0) return part.toLowerCase();
      if (part.length === 2) return part.toUpperCase();
      if (part.length === 4) return part[0].toUpperCase() + part.slice(1).toLowerCase();
      return part.toLowerCase();
    })
    .join('-');
}

function isValidCode(code: string): boolean {
  return (
    code.length >= 2 &&
    code.length <= MAX_LANGUAGE_CODE_LENGTH &&
    /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(code)
  );
}

export function LanguageSettingsDialog({ doc, onApply, onClose }: LanguageSettingsDialogProps) {
  const { t } = useI18n();
  const initial = useMemo<LocalizationConfig>(() => {
    const languages = Array.isArray(doc.localization?.languages) && doc.localization.languages.length
      ? [...doc.localization.languages]
      : ['zh-CN', 'en-US'];
    const displayLanguage = doc.localization?.displayLanguage || languages[0];
    const configuredSource = doc.localization?.sourceLanguage;
    const sourceLanguage =
      configuredSource && languages.includes(configuredSource) ? configuredSource : languages[0];
    return { languages, displayLanguage, sourceLanguage };
  }, [doc.localization]);

  const [languages, setLanguages] = useState<string[]>(initial.languages);
  const [displayLanguage, setDisplayLanguage] = useState(initial.displayLanguage);
  const [sourceLanguage, setSourceLanguage] = useState(initial.sourceLanguage);
  const [customCode, setCustomCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(dialogRef);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const allKnown = useMemo(() => {
    const map = new Map<string, { code: string; zhLabel: string; nativeLabel: string; hasUi: boolean }>();
    for (const item of DATA_LANGUAGES) map.set(item.code, item);
    for (const code of languages) {
      if (!map.has(code)) map.set(code, { code, zhLabel: code, nativeLabel: code, hasUi: false });
    }
    if (!map.has(displayLanguage)) {
      map.set(displayLanguage, { code: displayLanguage, zhLabel: displayLanguage, nativeLabel: displayLanguage, hasUi: false });
    }
    if (!map.has(sourceLanguage)) {
      map.set(sourceLanguage, { code: sourceLanguage, zhLabel: sourceLanguage, nativeLabel: sourceLanguage, hasUi: false });
    }
    return [...map.values()];
  }, [languages, displayLanguage, sourceLanguage]);

  const toggleLanguage = (code: string) => {
    setError(null);
    if (languages.includes(code)) {
      if (code === sourceLanguage) {
        setError(t('不能取消勾选主语言，请先切换主语言'));
        return;
      }
      if (languages.length <= 1) {
        setError(t('至少需要保留一种语言'));
        return;
      }
      const next = languages.filter((item) => item !== code);
      setLanguages(next);
      if (displayLanguage === code) setDisplayLanguage(next[0]);
    } else {
      setLanguages([...languages, code]);
    }
  };

  const addCustom = () => {
    const code = normalizeCode(customCode);
    if (!code) return;
    if (code.length > MAX_LANGUAGE_CODE_LENGTH) {
      setError(t('语言代码过长，请不超过 24 个字符'));
      return;
    }
    if (!isValidCode(code)) {
      setError(t('语言代码格式不正确，例如 fr-FR、ko-KR'));
      return;
    }
    // 语言代码大小写不敏感：已有 en-US 时再输入 EN-US 视为重复。
    if (languages.some((item) => item.toLowerCase() === code.toLowerCase())) {
      setError(t('该语言已在列表中'));
      return;
    }
    setLanguages([...languages, code]);
    setCustomCode('');
    setError(null);
  };

  const apply = () => {
    if (!languages.length) {
      setError(t('至少需要保留一种语言'));
      return;
    }
    const finalDisplay = languages.includes(displayLanguage) ? displayLanguage : languages[0];
    const finalSource = languages.includes(sourceLanguage) ? sourceLanguage : languages[0];
    const result = onApply({
      languages: [...languages],
      displayLanguage: finalDisplay,
      sourceLanguage: finalSource,
    });
    if (!result.ok) {
      setError(result.error || t('保存语言设置失败'));
      return;
    }
    onClose();
  };

  const uiNote = (() => {
    const uiLocale = resolveUiLocale(displayLanguage);
    if (UI_LANGUAGES.some((lang) => lang.code === displayLanguage)) return null;
    return t('当前显示语言「{lang}」暂无内置界面翻译，软件界面将回退到英语；文本字段仍按该语言显示。', {
      lang: displayLanguage,
    });
  })();

  const uiName = (code: string) => {
    const found = UI_LANGUAGES.find((lang) => lang.code === code);
    return found ? found.nativeLabel : code;
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="language-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('语言设置')}
        data-testid="language-settings-dialog"
        onPointerDown={(event) => event.stopPropagation()}
      >
        <div className="language-settings-head">
          <div>
            <div className="language-settings-eyebrow">{t('软件与项目语言')}</div>
            <h2>{t('语言设置')}</h2>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label={t('关闭')} data-testid="language-settings-close">
            <Icon name="close" size={17} />
          </button>
        </div>

        <div className="language-settings-body">
          <section className="language-settings-section">
            <h3>{t('显示语言')}</h3>
            <p className="language-settings-help">
              {t('切换显示语言后，软件 UI 与所有文本字段默认显示该语言的版本。软件 UI 暂支持中、日、英、西班牙四种语言，其它语言回退到英语。')}
            </p>
            <div className="language-display-grid" data-testid="language-display-options">
              {allKnown
                .filter((item) => languages.includes(item.code) || UI_LANGUAGES.some((lang) => lang.code === item.code))
                .map((item) => {
                  const active = displayLanguage === item.code;
                  const label =
                    item.code === 'zh-CN'
                      ? '简体中文'
                      : dataLanguageLabel(item.code, 'zh-CN');
                  const uiSupported = UI_LANGUAGES.some((lang) => lang.code === item.code);
                  return (
                    <button
                      key={item.code}
                      type="button"
                      className={`language-card${active ? ' is-active' : ''}`}
                      data-testid="language-display-option"
                      data-lang={item.code}
                      aria-pressed={active}
                      onClick={() => {
                        if (!languages.includes(item.code)) {
                          setLanguages([...languages, item.code]);
                        }
                        setDisplayLanguage(item.code);
                        setError(null);
                      }}
                    >
                      <span className="language-card-native">{item.nativeLabel}</span>
                      <span className="language-card-code">{item.code}</span>
                      <span className="language-card-meta">
                        {uiSupported ? t('UI 已支持') : t('UI 回退英语')}
                      </span>
                    </button>
                  );
                })}
            </div>
            {uiNote ? (
              <div className="language-settings-note" data-testid="language-ui-fallback-note">
                {uiNote}
              </div>
            ) : null}
          </section>

          <section className="language-settings-section" data-testid="language-source-section">
            <h3>{t('主语言')}</h3>
            <select
              className="input"
              data-testid="language-source-select"
              value={sourceLanguage}
              aria-label={t('主语言')}
              onChange={(event) => {
                setSourceLanguage(event.target.value);
                setError(null);
              }}
            >
              {languages.map((code) => {
                const known = allKnown.find((item) => item.code === code);
                return (
                  <option key={code} value={code}>
                    {known ? `${known.nativeLabel} (${code})` : code}
                  </option>
                );
              })}
            </select>
          </section>

          <section className="language-settings-section">
            <h3>
              {t('支持的数据语言')}
              <span className="language-settings-count">{languages.length}</span>
            </h3>
            <p className="language-settings-help">
              {t('文本字段始终支持多语言；其它类型字段可在字段设置中单独开启。这里选择项目要编辑和导出的语言。')}
            </p>
            <div className="language-check-list" data-testid="language-supported-list">
              {allKnown.map((item) => {
                const checked = languages.includes(item.code);
                const isDisplay = displayLanguage === item.code;
                const isSource = sourceLanguage === item.code;
                return (
                  <label
                    key={item.code}
                    className={`language-check-row${checked ? ' is-checked' : ''}`}
                    data-testid="language-supported-row"
                    data-lang={item.code}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      data-testid="language-supported-toggle"
                      data-lang={item.code}
                      onChange={() => toggleLanguage(item.code)}
                    />
                    <span className="language-check-native">{item.nativeLabel}</span>
                    <span className="language-check-code">{item.code}</span>
                    {isDisplay ? <span className="language-check-tag">{t('显示语言')}</span> : null}
                    {isSource ? <span className="language-check-tag">{t('主语言')}</span> : null}
                    {UI_LANGUAGES.some((lang) => lang.code === item.code) ? (
                      <span className="language-check-tag is-soft">{t('UI')}</span>
                    ) : null}
                  </label>
                );
              })}
            </div>
            <div className="language-custom-row">
              <input
                className="input"
                type="text"
                value={customCode}
                placeholder={t('添加自定义语言代码，例如 fr-FR')}
                data-testid="language-custom-input"
                spellCheck={false}
                maxLength={MAX_LANGUAGE_CODE_LENGTH}
                onChange={(event) => setCustomCode(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    addCustom();
                  }
                }}
              />
              <Button variant="subtle" data-testid="language-custom-add" onClick={addCustom}>
                <Icon name="plus" size={14} />
                {t('添加语言')}
              </Button>
            </div>
          </section>

          {error ? (
            <div className="field-error language-settings-error" role="alert" data-testid="language-settings-error">
              {error}
            </div>
          ) : null}
        </div>

        <div className="language-settings-foot">
          <span className="language-settings-current">
            {t('当前预览 UI：{ui}', { ui: uiName(resolveUiLocale(displayLanguage)) })}
          </span>
          <div className="language-settings-actions">
            <Button variant="subtle" onClick={onClose}>
              {t('取消')}
            </Button>
            <Button variant="primary" data-testid="language-settings-apply" onClick={apply}>
              {t('保存')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
