import { portugueseMessages } from "./locale-messages";

export const localeOptions = [
  { value: "en", label: "English" },
  { value: "pt-PT", label: "Portuguese (Portugal)" },
] as const;

export type Locale = (typeof localeOptions)[number]["value"];
const storageKey = "marketing-engine.locale";

export function isLocale(value: unknown): value is Locale {
  return value === "en" || value === "pt-PT";
}

export function initialLocale(): Locale {
  try {
    const storage = (globalThis as { localStorage?: { getItem: (key: string) => string | null } }).localStorage;
    const stored = storage?.getItem(storageKey);
    if (isLocale(stored)) return stored;
  } catch {
    // Storage can be unavailable in hardened/private browser contexts.
  }
  const language = (globalThis as { navigator?: { language?: string } }).navigator?.language;
  return language?.toLowerCase().startsWith("pt") ? "pt-PT" : "en";
}

export function translateMessage(locale: Locale, message: string, variables: Record<string, string | number> = {}) {
  const leading = message.match(/^\s*/)?.[0] ?? "";
  const trailing = message.match(/\s*$/)?.[0] ?? "";
  const core = message.trim();
  if (!core) return message;
  const template = locale === "en" ? core : portugueseMessages[core] ?? core;
  const translated = template.replace(/\{\{([a-zA-Z][a-zA-Z0-9]*)\}\}/g, (match, key: string) => (
    Object.prototype.hasOwnProperty.call(variables, key) ? String(variables[key]) : match
  ));
  return `${leading}${translated}${trailing}`;
}
