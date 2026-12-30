import { useMemo } from 'react';
import type { Lang } from '@p2f/types';
import { useAppStore } from '../stores/appStore.js';
import zhCN from './zh-CN.json';
import zhTW from './zh-TW.json';
import enUS from './en-US.json';

export type LocaleDict = typeof zhCN;
export type LocaleStringKey = {
  [K in keyof LocaleDict]: LocaleDict[K] extends string ? K : never;
}[keyof LocaleDict];

const DICTIONARIES: Record<Lang, LocaleDict> = {
  zh: zhCN,
  tw: zhTW,
  en: enUS,
};

export function getDictionary(lang: Lang): LocaleDict {
  return DICTIONARIES[lang] ?? zhCN;
}

export function formatTemplate(
  template: string,
  params?: Record<string, string | number>
): string {
  if (!params) return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, key: string) => {
    const val = params[key];
    return val !== undefined ? String(val) : match;
  });
}

export function useI18n() {
  const lang = useAppStore((s) => s.lang);
  const setLang = useAppStore((s) => s.setLang);

  return useMemo(() => {
    const dict = getDictionary(lang);
    return {
      lang,
      setLang,
      dict,
      t(key: LocaleStringKey, params?: Record<string, string | number>): string {
        return formatTemplate(dict[key] as string, params);
      },
      tabLabel(tab: keyof LocaleDict['tabs']): string {
        return dict.tabs[tab];
      },
    };
  }, [lang, setLang]);
}
