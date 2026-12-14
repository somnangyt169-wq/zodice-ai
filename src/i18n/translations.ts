import type { AppLanguage, WorkspaceId } from '../../shared/types';
import {
  I18N_DICTIONARIES,
  getDictionary,
  normalizeLanguage,
  tKey,
  type I18nDictionary,
} from '../../shared/i18n';

export type TranslationBundle = I18nDictionary;

export const TRANSLATIONS: Record<AppLanguage, TranslationBundle> = I18N_DICTIONARIES;

export function tNav(lang: AppLanguage, id: WorkspaceId, fallback: string): string {
  const dict = getDictionary(lang);
  return dict.nav[id as keyof typeof dict.nav] ?? fallback;
}

export { getDictionary, normalizeLanguage, tKey };
export type { I18nDictionary };
