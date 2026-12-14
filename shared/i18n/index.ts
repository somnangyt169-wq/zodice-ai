import type { AppLanguage } from '../types.js';
import en from './en.json' with { type: 'json' };
import km from './km.json' with { type: 'json' };

export type I18nDictionary = typeof en;

export const SUPPORTED_LANGUAGES: readonly AppLanguage[] = ['en', 'km'] as const;

export const I18N_DICTIONARIES: Record<AppLanguage, I18nDictionary> = {
  en,
  km,
};

export function normalizeLanguage(lang: unknown): AppLanguage {
  return lang === 'km' ? 'km' : 'en';
}

export function getDictionary(lang: AppLanguage | string | undefined): I18nDictionary {
  return I18N_DICTIONARIES[normalizeLanguage(lang)];
}

/**
 * Resolves a dot-delimited translation key from EN/KM dictionaries, falling back to EN.
 */
export function tKey(lang: AppLanguage | string | undefined, key: string, fallback?: string): string {
  const normalized = normalizeLanguage(lang);
  const parts = key.split('.');

  const lookup = (obj: unknown): string | null => {
    let cur: unknown = obj;
    for (const part of parts) {
      if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
        cur = (cur as Record<string, unknown>)[part];
      } else {
        return null;
      }
    }
    return typeof cur === 'string' ? cur : null;
  };

  return lookup(I18N_DICTIONARIES[normalized]) ?? lookup(I18N_DICTIONARIES.en) ?? fallback ?? key;
}
