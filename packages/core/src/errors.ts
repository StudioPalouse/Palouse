/** An error whose message is safe and useful to show to the person who made the request. */
export class AppError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 429;
  constructor(status: 400 | 403 | 404 | 409 | 429, message: string) {
    super(message);
    this.status = status;
  }
}
export const notFound = (what: string) => new AppError(404, `${what} not found`);
