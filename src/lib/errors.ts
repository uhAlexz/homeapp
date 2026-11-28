/**
 * Errors thrown by server services and rendered by API routes as
 * `{ error, code?, hint?, field? }` with the given HTTP status.
 */
export interface ErrorDetails {
  code?: string;
  hint?: string;
  field?: string;
}

export class ServiceError extends Error {
  readonly code?: string;
  readonly hint?: string;
  readonly field?: string;

  constructor(
    public status: number,
    message: string,
    details: ErrorDetails = {},
  ) {
    super(message);
    this.name = "ServiceError";
    this.code = details.code;
    this.hint = details.hint;
    this.field = details.field;
  }

  toJSON(): { error: string } & ErrorDetails {
    return {
      error: this.message,
      ...(this.code ? { code: this.code } : {}),
      ...(this.hint ? { hint: this.hint } : {}),
      ...(this.field ? { field: this.field } : {}),
    };
  }
}

export function isServiceError(err: unknown): err is ServiceError {
  return err instanceof ServiceError;
}
