/**
 * GraphCraft UI 国际化。
 *
 * 约定：组件里直接用中文原文作为 key 调用 `t('打开')`，
 * 翻译表以中文原文为键，避免维护两套命名。缺省回退中文（UI 开发语言），
 * 但「显示语言」不是中/日/英/西时，UI 语言回退英语（需求 2.2）。
 *
 * 翻译文件按语言拆分在 locales/ 下，由 i18n 维护者统一补齐。
 */

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { en } from './locales/en';
import { ja } from './locales/ja';
import { es } from './locales/es';

export type UiLocale = 'zh-CN' | 'ja-JP' | 'en-US' | 'es-ES';

export interface UiLanguageOption {
  code: UiLocale;
  label: string;
  nativeLabel: string;
}

export const UI_LANGUAGES: UiLanguageOption[] = [
  { code: 'zh-CN', label: 'Chinese (Simplified)', nativeLabel: '简体中文' },
  { code: 'ja-JP', label: 'Japanese', nativeLabel: '日本語' },
  { code: 'en-US', label: 'English', nativeLabel: 'English' },
  { code: 'es-ES', label: 'Spanish', nativeLabel: 'Español' },
];

/**
 * 把显示语言映射到 UI 语言。
 * 中文（zh / zh-CN / zh-TW / zh-HK…）→ 简中；ja / en / es 前缀各自匹配；
 * 其它语言（如 fr-FR、ko-KR）→ 英语。
 */
export function resolveUiLocale(displayLanguage: string | null | undefined): UiLocale {
  const code = (displayLanguage ?? '').trim().toLowerCase().replace('_', '-');
  if (!code || code.startsWith('zh')) return 'zh-CN';
  if (code.startsWith('ja')) return 'ja-JP';
  if (code.startsWith('en')) return 'en-US';
  if (code.startsWith('es')) return 'es-ES';
  return 'en-US';
}

const DICTIONARIES: Record<Exclude<UiLocale, 'zh-CN'>, Record<string, string>> = {
  'en-US': en,
  'ja-JP': ja,
  'es-ES': es,
};

export type TranslateParams = Record<string, string | number>;

function interpolate(text: string, params?: TranslateParams): string {
  if (!params) return text;
  return text.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match,
  );
}

export function translate(locale: UiLocale, source: string, params?: TranslateParams): string {
  if (locale === 'zh-CN') return interpolate(source, params);
  const dict = DICTIONARIES[locale];
  const count = params?.count;
  // 英文单复数：词典里用 `key#one` 提供 count === 1 的写法，其余语言继续用同一 key。
  const pluralOverride =
    locale === 'en-US' && typeof count === 'number' && count === 1 ? dict[`${source}#one`] : undefined;
  const value = typeof pluralOverride === 'string' ? pluralOverride : dict[source];
  return interpolate(typeof value === 'string' ? value : source, params);
}

interface I18nContextValue {
  locale: UiLocale;
  /** 当前显示语言（数据语言代码，可能不是四种 UI 语言之一）。 */
  displayLanguage: string;
  t: (source: string, params?: TranslateParams) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({
  displayLanguage,
  children,
}: {
  displayLanguage: string;
  children: ReactNode;
}) {
  const value = useMemo<I18nContextValue>(() => {
    const locale = resolveUiLocale(displayLanguage);
    return {
      locale,
      displayLanguage,
      t: (source: string, params?: TranslateParams) => translate(locale, source, params),
    };
  }, [displayLanguage]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

/** 组件内取翻译函数；未包 Provider 时回退中文（方便单测 / 独立渲染）。 */
export function useI18n(): I18nContextValue {
  const value = useContext(I18nContext);
  if (value) return value;
  return {
    locale: 'zh-CN',
    displayLanguage: 'zh-CN',
    t: (source: string, params?: TranslateParams) => interpolate(source, params),
  };
}

export function useT(): I18nContextValue['t'] {
  return useI18n().t;
}

/* ── 数据语言选项（语言设置弹窗使用） ─────────────────────── */

export interface DataLanguageOption {
  code: string;
  /** 中文名，用于 zh 界面。 */
  zhLabel: string;
  nativeLabel: string;
  /** 是否内置 UI 翻译（中/日/英/西）。 */
  hasUi: boolean;
}

export const DATA_LANGUAGES: DataLanguageOption[] = [
  { code: 'zh-CN', zhLabel: '简体中文', nativeLabel: '简体中文', hasUi: true },
  { code: 'zh-TW', zhLabel: '繁体中文', nativeLabel: '繁體中文', hasUi: false },
  { code: 'ja-JP', zhLabel: '日语', nativeLabel: '日本語', hasUi: true },
  { code: 'en-US', zhLabel: '英语', nativeLabel: 'English', hasUi: true },
  { code: 'es-ES', zhLabel: '西班牙语', nativeLabel: 'Español', hasUi: true },
  { code: 'ko-KR', zhLabel: '韩语', nativeLabel: '한국어', hasUi: false },
  { code: 'fr-FR', zhLabel: '法语', nativeLabel: 'Français', hasUi: false },
  { code: 'de-DE', zhLabel: '德语', nativeLabel: 'Deutsch', hasUi: false },
  { code: 'ru-RU', zhLabel: '俄语', nativeLabel: 'Русский', hasUi: false },
  { code: 'pt-BR', zhLabel: '葡萄牙语（巴西）', nativeLabel: 'Português (Brasil)', hasUi: false },
  { code: 'it-IT', zhLabel: '意大利语', nativeLabel: 'Italiano', hasUi: false },
  { code: 'ar-SA', zhLabel: '阿拉伯语', nativeLabel: 'العربية', hasUi: false },
];

export function dataLanguageLabel(code: string, locale: UiLocale = 'zh-CN'): string {
  const found = DATA_LANGUAGES.find((item) => item.code === code);
  if (!found) return code;
  if (locale === 'zh-CN') return found.zhLabel;
  if (locale === 'ja-JP') return found.nativeLabel;
  if (locale === 'es-ES') return found.nativeLabel;
  return found.nativeLabel;
}

/** 数据语言的中文短名（用于 right panel 语言切换）。 */
export function languageDisplayName(code: string): string {
  return dataLanguageLabel(code, 'zh-CN');
}
