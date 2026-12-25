export function formatError(error: unknown) {
  if (typeof error === "object" && error !== null && "message" in error) {
    return String((error as { message: unknown }).message);
  }

  return String(error);
}

export function formatSettingsError(error: unknown, fallback: string) {
  const message = formatError(error);
  return message && message !== "[object Object]" ? message : fallback;
}
