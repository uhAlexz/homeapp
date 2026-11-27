export interface AdapterContext {
  logger?: (msg: string, meta?: Record<string, unknown>) => void;
  signal?: AbortSignal;
}

export interface AdapterHealth {
  ok: boolean;
  message?: string;
  /** ISO 8601 timestamp. */
  checkedAt: string;
}

/** Base contract every module adapter implements. */
export interface ModuleAdapter<TConfig> {
  readonly id: string;
  readonly displayName: string;
  configure(config: TConfig): Promise<void>;
  healthCheck(ctx?: AdapterContext): Promise<AdapterHealth>;
}

/** Cursor-based page; `nextCursor` is absent on the last page. */
export interface Paginated<T> {
  items: T[];
  nextCursor?: string;
}

export class NotImplementedError extends Error {
  readonly feature: string;

  constructor(feature: string) {
    super(`${feature} is not implemented yet`);
    this.name = "NotImplementedError";
    this.feature = feature;
  }
}

export function notImplemented(feature: string): never {
  throw new NotImplementedError(feature);
}
