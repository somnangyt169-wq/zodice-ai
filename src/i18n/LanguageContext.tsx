import React, { createContext, useContext } from 'react';
import type { AppLanguage } from '../../shared/types';
import { I18N_DICTIONARIES, getDictionary, normalizeLanguage, tKey, type I18nDictionary } from '../../shared/i18n';

interface LanguageContextValue {
  language: AppLanguage;
  dict: I18nDictionary;
  t: (key: string, fallback?: string) => string;
  setLanguage: (lang: AppLanguage) => void;
}

const LanguageContext = createContext<LanguageContextValue>({
  language: 'en',
  dict: I18N_DICTIONARIES.en,
  t: (key, fallback) => tKey('en', key, fallback),
  setLanguage: () => {},
});

export const LanguageProvider: React.FC<{
  language: AppLanguage;
  setLanguage: (lang: AppLanguage) => void;
  children: React.ReactNode;
}> = ({ language, setLanguage, children }) => {
  const normalized = normalizeLanguage(language);
  const value: LanguageContextValue = {
    language: normalized,
    dict: getDictionary(normalized),
    t: (key, fallback) => tKey(normalized, key, fallback),
    setLanguage,
  };
  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
};

export function useTranslation(): LanguageContextValue {
  return useContext(LanguageContext);
}
