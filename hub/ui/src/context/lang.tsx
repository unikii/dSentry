import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { LangContext, type MessageKey } from "@/context/lang-context";
import {
  DEFAULT_LOCALE,
  dictionaries,
  en,
  isLocale,
  matchLocale,
  setCurrentLocale,
  translate,
  type Locale,
  type Vars,
} from "@/i18n";
import { storageGet, storageSet } from "@/lib/storage";

const LANG_KEY = "dsentry.lang";

function initialLang(): Locale {
  const saved = storageGet(LANG_KEY);
  const resolved = isLocale(saved) ? saved : (matchLocale(navigator.language) ?? DEFAULT_LOCALE);
  // Sync module locale before initial render so formatters/tStatic never flash English.
  setCurrentLocale(resolved);
  return resolved;
}

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Locale>(initialLang);

  useEffect(() => {
    setCurrentLocale(lang);
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((next: Locale) => {
    storageSet(LANG_KEY, next);
    setCurrentLocale(next);
    setLangState(next);
  }, []);

  const t = useCallback(
    (key: MessageKey, vars?: Vars) =>
      translate(dictionaries[lang], key, vars) ?? translate(en, key, vars) ?? key,
    [lang],
  );

  const value = useMemo(() => ({ lang, setLang, t }), [lang, setLang, t]);

  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}
