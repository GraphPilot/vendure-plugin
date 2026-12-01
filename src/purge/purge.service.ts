import { Inject, Injectable } from '@nestjs/common';
import type { OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { EventBus, Injector, Logger } from '@vendure/core';
import type { Subscription } from 'rxjs';
import { GRAPHPILOT_OPTIONS, LOGGER_CTX } from '../constants';
import type { ResolvedOptions } from '../options';
import { PurgeClient } from './purge-client';
import type { PurgeBatch, PurgeRule } from './purge-rule';

interface RuleState {
  rule: PurgeRule<any>;
  events: unknown[];
  timer?: ReturnType<typeof setTimeout>;
  /** When the oldest event in `events` arrived, for `maxBufferWaitMs`. */
  firstEventAt?: number;
}

interface PendingRepurge {
  keys: string[];
  timer: ReturnType<typeof setTimeout>;
}

/** Subscribes the purge rules to the EventBus, buffers events and sends the merged purges. */
/** Upper bound for sending buffered purges at shutdown, so a hanging API cannot block it. */
const SHUTDOWN_DRAIN_MS = 5000;

@Injectable()
export class PurgeService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly client: PurgeClient;
  private readonly states: RuleState[] = [];
  private readonly subscriptions: Subscription[] = [];
  private readonly inflight = new Set<Promise<void>>();
  private readonly repurges = new Set<PendingRepurge>();
  private closed = false;
  private draining = false;
  /** How long shutdown waits for the last purges (overridable in tests). */
  private shutdownDrainMs = SHUTDOWN_DRAIN_MS;

  constructor(
    @Inject(GRAPHPILOT_OPTIONS) private readonly options: ResolvedOptions,
    private readonly eventBus: EventBus,
    private readonly moduleRef: ModuleRef,
  ) {
    this.client = new PurgeClient(options);
  }

  get healthy(): boolean {
    return this.client.healthy;
  }

  onApplicationBootstrap(): void {
    for (const rule of this.options.purgeRules) {
      const state: RuleState = { rule, events: [] };
      this.states.push(state);
      this.subscriptions.push(
        this.eventBus.ofType(rule.eventType).subscribe((event) => {
          const now = Date.now();
          if (state.events.length === 0) state.firstEventAt = now;
          state.events.push(event);
          if (state.timer) clearTimeout(state.timer);
          // Flush `bufferTimeMs` after the last event, but at most `maxBufferWaitMs` after the
          // first, so a steady stream of events cannot postpone the purge forever.
          const deadline = (state.firstEventAt ?? now) + this.options.maxBufferWaitMs - now;
          state.timer = setTimeout(
            () => this.track(this.flushRule(state)),
            Math.max(0, Math.min(rule.bufferTimeMs ?? this.options.bufferTimeMs, deadline)),
          );
          state.timer.unref?.();
        }),
      );
    }
  }

  /**
   * Stops taking events, then sends what is still buffered and the pending search re-purges
   * right away, so a restart inside the buffering window does not lose the purges of a committed
   * change. Waits at most `shutdownDrainMs` for them; whatever is still open then is dropped.
   */
  async onApplicationShutdown(): Promise<void> {
    if (this.closed || this.draining) return;
    this.draining = true;
    this.subscriptions.forEach((s) => s.unsubscribe());
    this.subscriptions.length = 0;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.drain(),
        new Promise<void>((resolve) => {
          timer = setTimeout(() => {
            Logger.warn(
              `GraphPilot purges still open after ${this.shutdownDrainMs} ms at shutdown were dropped.`,
              LOGGER_CTX,
            );
            // Stop the client too, or its requests and retry waits would outlive shutdown.
            this.client.abort();
            resolve();
          }, this.shutdownDrainMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
      this.closed = true;
      for (const state of this.states) {
        if (state.timer) clearTimeout(state.timer);
        state.timer = undefined;
      }
      for (const r of this.repurges) clearTimeout(r.timer);
      this.repurges.clear();
    }
  }

  /**
   * Flushes all buffered events, runs pending search re-purges right away and resolves once
   * every purge has settled. Meant for e2e tests.
   */
  async flushForTests(): Promise<void> {
    await this.drain();
  }

  private async drain(): Promise<void> {
    // Events may still be on their way from the EventBus (it waits for transactions).
    await new Promise((r) => setTimeout(r, 0));
    for (let round = 0; round < 10; round++) {
      let didWork = false;
      for (const state of this.states) {
        if (state.timer || state.events.length > 0) {
          this.track(this.flushRule(state));
          didWork = true;
        }
      }
      await this.settle();
      for (const r of [...this.repurges]) {
        clearTimeout(r.timer);
        this.repurges.delete(r);
        this.track(this.client.purge({ keys: r.keys, soft: true }));
        didWork = true;
      }
      await this.settle();
      if (!didWork) return;
    }
  }

  private async settle(): Promise<void> {
    while (this.inflight.size > 0) {
      await Promise.all([...this.inflight]);
    }
  }

  private track(p: Promise<void>): void {
    const guarded: Promise<void> = p
      .catch((e) => {
        Logger.error(
          `GraphPilot purge failed unexpectedly: ${e instanceof Error ? e.message : String(e)}`,
          LOGGER_CTX,
        );
      })
      .finally(() => this.inflight.delete(guarded));
    this.inflight.add(guarded);
  }

  private async flushRule(state: RuleState): Promise<void> {
    if (state.timer) clearTimeout(state.timer);
    state.timer = undefined;
    const events = state.events;
    state.events = [];
    state.firstEventAt = undefined;
    if (events.length === 0) return;

    const merged = new Map<boolean, Set<string>>();
    const searchKeys = new Set<string>();
    try {
      const batches: PurgeBatch[] = await state.rule.handler(events, {
        injector: new Injector(this.moduleRef),
      });
      if (this.closed) return;
      for (const batch of batches) {
        let set = merged.get(batch.soft);
        if (!set) merged.set(batch.soft, (set = new Set()));
        batch.keys.forEach((k) => set.add(k));
        if (batch.search) batch.keys.forEach((k) => searchKeys.add(k));
      }
    } catch (e) {
      Logger.error(
        `GraphPilot purge rule for ${state.rule.eventType.name} failed: ${
          e instanceof Error ? e.message : String(e)
        }`,
        LOGGER_CTX,
      );
      return;
    }

    await Promise.all(
      [...merged].map(([soft, keys]) => this.client.purge({ keys: [...keys], soft })),
    );

    if (this.closed) return;
    if (searchKeys.size > 0) this.scheduleRepurge([...searchKeys]);
  }

  private scheduleRepurge(keys: string[]): void {
    if (this.closed) return;
    const entry: PendingRepurge = {
      keys,
      timer: setTimeout(() => {
        this.repurges.delete(entry);
        this.track(this.client.purge({ keys, soft: true }));
      }, this.options.searchRepurgeDelayMs),
    };
    entry.timer.unref?.();
    this.repurges.add(entry);
  }
}
