export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfter: number | undefined;
  /** Extra fields for the reply. */
  readonly details: object | undefined;
  constructor(status: number, code: string, message: string, retryAfter?: number, details?: object) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.details = details;
  }
}
