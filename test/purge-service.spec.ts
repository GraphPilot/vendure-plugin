import { Logger } from '@vendure/core';
import { Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveOptions } from '../src/options';
import { PurgeRule } from '../src/purge/purge-rule';
import { PurgeService } from '../src/purge/purge.service';

class FakeEvent {}

function setup(purge: (b: { keys: string[]; soft: boolean }) => Promise<void>) {
  const subject = new Subject<FakeEvent>();
  const rule = new PurgeRule<any>({
    eventType: FakeEvent as any,
    handler: () => [{ keys: ['k1'], soft: true, search: true }],
  });
  const options = resolveOptions({
    purgeRules: [rule],
    bufferTimeMs: 10,
    searchRepurgeDelayMs: 50,
  });
  const eventBus = { ofType: () => subject } as any;
  const service = new PurgeService(options, eventBus, {} as any);
  const abort = vi.fn();
  (service as any).client = { purge, healthy: true, abort };
  service.onApplicationBootstrap();
  return { service, subject, abort };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => vi.restoreAllMocks());

describe('PurgeService', () => {
  // Shutdown drains instead of dropping (Codex review, 2026-12-01): a deployment or a worker
  // restart inside the buffering window must not lose the purges of a committed change.
  it('on shutdown, sends buffered events and the search re-purge right away', async () => {
    const calls: string[][] = [];
    const { service, subject } = setup(async (b) => void calls.push(b.keys));
    subject.next(new FakeEvent());
    await service.onApplicationShutdown();
    // The buffered event and its search re-purge, without waiting bufferTimeMs or the delay.
    expect(calls).toEqual([['k1'], ['k1']]);
    await wait(120);
    expect(calls).toHaveLength(2);
  });

  it('on shutdown, awaits a purge in flight and sends its search re-purge, then nothing more', async () => {
    let release!: () => void;
    const calls: string[][] = [];
    const { service, subject } = setup(async (b) => {
      calls.push(b.keys);
      if (calls.length === 1) await new Promise<void>((r) => (release = r));
    });
    subject.next(new FakeEvent());
    await wait(30);
    expect(calls).toHaveLength(1);
    const shutdown = service.onApplicationShutdown();
    release();
    await shutdown;
    expect(calls).toHaveLength(2);
    await wait(120);
    expect(calls).toHaveLength(2);
  });

  it('on shutdown, gives up on a hanging purge after the drain timeout', async () => {
    const { service, subject, abort } = setup(() => new Promise<void>(() => undefined));
    (service as any).shutdownDrainMs = 50;
    subject.next(new FakeEvent());
    const started = Date.now();
    await service.onApplicationShutdown();
    expect(Date.now() - started).toBeLessThan(1000);
    // The client is cancelled too, so its requests and retry waits do not outlive shutdown.
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it('ignores events that arrive after shutdown', async () => {
    const calls: string[][] = [];
    const { service, subject } = setup(async (b) => void calls.push(b.keys));
    await service.onApplicationShutdown();
    subject.next(new FakeEvent());
    await wait(120);
    expect(calls).toEqual([]);
  });

  it('logs a rejecting client and flushForTests still resolves', async () => {
    const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    const { service, subject } = setup(() => Promise.reject(new Error('boom')));
    subject.next(new FakeEvent());
    await expect(service.flushForTests()).resolves.toBeUndefined();
    await wait(20);
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('boom'), expect.any(String));
    service.onApplicationShutdown();
  });

  it('flushes after maxBufferWaitMs even while events keep arriving', async () => {
    const calls: string[][] = [];
    const subject = new Subject<FakeEvent>();
    const options = resolveOptions({
      purgeRules: [
        new PurgeRule<any>({
          eventType: FakeEvent as any,
          handler: (events) => [{ keys: [`n${events.length}`], soft: true, search: false }],
        }),
      ],
      bufferTimeMs: 40,
      maxBufferWaitMs: 100,
    });
    const service = new PurgeService(options, { ofType: () => subject } as any, {} as any);
    (service as any).client = {
      purge: async (b: { keys: string[] }) => void calls.push(b.keys),
      healthy: true,
    };
    service.onApplicationBootstrap();
    // One event every bufferTimeMs / 2 for 4.5 max-wait periods: the debounce alone never fires.
    const start = Date.now();
    while (Date.now() - start < 450) {
      subject.next(new FakeEvent());
      await wait(20);
    }
    expect(calls.length).toBeGreaterThanOrEqual(3);
    service.onApplicationShutdown();
  });

  it('still waits bufferTimeMs after the last event when events are sparse', async () => {
    const calls: string[][] = [];
    const { service, subject } = setup(async (b) => void calls.push(b.keys));
    subject.next(new FakeEvent());
    await wait(5);
    expect(calls).toHaveLength(0);
    await wait(30);
    expect(calls).toHaveLength(1);
    service.onApplicationShutdown();
  });

  it('logs a handler that returns a non-iterable instead of throwing', async () => {
    const error = vi.spyOn(Logger, 'error').mockImplementation(() => undefined);
    const subject = new Subject<FakeEvent>();
    const options = resolveOptions({
      purgeRules: [new PurgeRule<any>({ eventType: FakeEvent as any, handler: () => 42 as any })],
    });
    const service = new PurgeService(options, { ofType: () => subject } as any, {} as any);
    service.onApplicationBootstrap();
    subject.next(new FakeEvent());
    await expect(service.flushForTests()).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
    service.onApplicationShutdown();
  });
});
