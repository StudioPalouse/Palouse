/** An error whose message is safe and useful to show to the person who made the request. */
export class AppError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 413 | 429 | 503;
  constructor(status: AppError["status"], message: string) {
    super(message);
    this.status = status;
  }
}
/** Whether the database refused something because it's already there. */
export const isDuplicate = (error: unknown, constraint: string): boolean =>
  error instanceof Error &&
  (((error as { code?: string }).code === "23505" &&
    (error as { constraint_name?: string }).constraint_name === constraint) ||
    isDuplicate(error.cause, constraint));
export const notFound = (what: string) => new AppError(404, `${what} not found`);
