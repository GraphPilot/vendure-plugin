import type { Injector, Type, VendureEvent } from '@vendure/core';

/** A group of keys purged together with one mode. */
export interface PurgeBatch {
  keys: string[];
  /** Soft purge marks entries stale (stale-while-revalidate), hard purge evicts them. */
  soft: boolean;
  /** Search-related keys get a second purge after `searchRepurgeDelayMs`. */
  search: boolean;
}

export interface PurgeRuleConfig<E extends VendureEvent> {
  eventType: Type<E>;
  bufferTimeMs?: number;
  handler: (events: E[], ctx: { injector: Injector }) => PurgeBatch[] | Promise<PurgeBatch[]>;
}

/** Maps a buffered group of Vendure events to purge batches. */
export class PurgeRule<E extends VendureEvent = VendureEvent> {
  readonly eventType: Type<E>;
  readonly bufferTimeMs?: number;
  readonly handler: PurgeRuleConfig<E>['handler'];

  constructor(cfg: PurgeRuleConfig<E>) {
    this.eventType = cfg.eventType;
    this.bufferTimeMs = cfg.bufferTimeMs;
    this.handler = cfg.handler;
  }
}
