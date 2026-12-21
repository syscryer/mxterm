export type Language = "zh-CN" | "en";
export type LanguagePreference = "system" | Language;

export function normalizeLanguage(value: unknown): LanguagePreference {
  return value === "zh-CN" || value === "en" ? value : "system";
}

export function resolveLanguage(preference: LanguagePreference, systemLanguage: string): Language {
  if (preference !== "system") return preference;
  return /^zh(?:-|_|$)/i.test(systemLanguage) ? "zh-CN" : "en";
}

let preference: LanguagePreference = "system";
let language: Language = "zh-CN";
const listeners = new Set<() => void>();

export function getLanguage() {
  return language;
}

export function subscribeLanguage(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function applyLanguage(next: LanguagePreference) {
  preference = next;
  const resolved = resolveLanguage(next, navigator.language);
  document.documentElement.lang = resolved;
  if (resolved === language) return;
  language = resolved;
  listeners.forEach((listener) => listener());
}

export function refreshSystemLanguage() {
  if (preference === "system") applyLanguage(preference);
}

// Keep each feature's messages in its own lazy chunk. Interpolate values only once,
// so paths, commands and user text containing braces or dollar signs stay literal.
export function t(zh: string, en: string, ...values: unknown[]): string {
  const message = language === "zh-CN" ? zh : en;
  return values.length
    ? message.replace(/\{(\d+)\}/g, (_, index: string) => String(values[Number(index)]))
    : message;
}
