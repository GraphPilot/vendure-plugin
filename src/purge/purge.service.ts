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
}

interface PendingRepurge {
  keys: string[];
  timer: ReturnType<typeof setTimeout>;
}

/** Subscribes the purge rules to the EventBus, buffers events and sends the merged purges. */
@Injectable()
export class PurgeService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly client: PurgeClient;
  private readonly states: RuleState[] = [];
  private readonly subscriptions: Subscription[] = [];
  private readonly inflight = new Set<Promise<void>>();
  private readonly repurges = new Set<PendingRepurge>();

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
          state.events.push(event);
          if (state.timer) clearTimeout(state.timer);
          state.timer = setTimeout(
            () => this.track(this.flushRule(state)),
            rule.bufferTimeMs ?? this.options.bufferTimeMs,
          );
        }),
      );
    }
  }

  onApplicationShutdown(): void {
    this.subscriptions.forEach((s) => s.unsubscribe());
    this.subscriptions.length = 0;
    for (const state of this.states) {
      if (state.timer) clearTimeout(state.timer);
      state.timer = undefined;
    }
    for (const r of this.repurges) clearTimeout(r.timer);
    this.repurges.clear();
  }

  /**
   * Flushes all buffered events, runs pending search re-purges right away and resolves once
   * every purge has settled. Meant for e2e tests.
   */
  async flushForTests(): Promise<void> {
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
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p));
  }

  private async flushRule(state: RuleState): Promise<void> {
    if (state.timer) clearTimeout(state.timer);
    state.timer = undefined;
    const events = state.events;
    state.events = [];
    if (events.length === 0) return;

    let batches: PurgeBatch[];
    try {
      batches = await state.rule.handler(events, { injector: new Injector(this.moduleRef) });
    } catch (e) {
      Logger.error(
        `GraphPilot purge rule for ${state.rule.eventType.name} failed: ${
          e instanceof Error ? e.message : String(e)
        }`,
        LOGGER_CTX,
      );
      return;
    }

    const merged = new Map<boolean, Set<string>>();
    const searchKeys = new Set<string>();
    for (const batch of batches) {
      let set = merged.get(batch.soft);
      if (!set) merged.set(batch.soft, (set = new Set()));
      batch.keys.forEach((k) => set.add(k));
      if (batch.search) batch.keys.forEach((k) => searchKeys.add(k));
    }

    await Promise.all(
      [...merged].map(([soft, keys]) => this.client.purge({ keys: [...keys], soft })),
    );

    if (searchKeys.size > 0) this.scheduleRepurge([...searchKeys]);
  }

  private scheduleRepurge(keys: string[]): void {
    const entry: PendingRepurge = {
      keys,
      timer: setTimeout(() => {
        this.repurges.delete(entry);
        this.track(this.client.purge({ keys, soft: true }));
      }, this.options.searchRepurgeDelayMs),
    };
    this.repurges.add(entry);
  }
}
