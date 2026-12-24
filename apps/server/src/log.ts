/**
 * Errors for the log. A database error's message holds the values of the query, such as session
 * tokens and email addresses, so only its code and where it happened are written.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "Unknown error";
  const frames = (error.stack ?? "")
    .split("\n")
    .filter((line) => /^\s+at /.test(line))
    .slice(0, 8)
    .join("\n");
  const pg = (error.cause ?? error) as { code?: string; table_name?: string; constraint_name?: string };
  const isQuery = "query" in error || "severity" in error;
  const what = isQuery
    ? ["Database error", pg.code, pg.table_name, pg.constraint_name].filter(Boolean).join(" ")
    : `${error.name}: ${error.message.slice(0, 500)}`;
  return `${what}\n${frames}`;
}
export const logError = (label: string, error: unknown) => console.error(`[${label}] ${describeError(error)}`);
