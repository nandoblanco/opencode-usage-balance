export function usageDisplayName(options: Readonly<Record<string, unknown>>): string {
  return typeof options.displayName === "string" && options.displayName.trim()
    ? options.displayName.trim()
    : "Usage Balance";
}
