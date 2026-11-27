import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, type CliIo } from '../src/cli/index';
import { createFakeGraphPilotApi, type FakeGraphPilotApi } from '../src/testing';

function captureIo(cwd: string): CliIo & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return { cwd, out, err, stdout: (t) => out.push(t), stderr: (t) => err.push(t) };
}

/** A Vendure config file that sets the plugin options from the given literal. */
function writeConfig(dir: string, options: Record<string, unknown>): string {
  const file = path.join(dir, 'vendure-config.ts');
  const plugin = path.join(__dirname, '..', 'src', 'graphpilot.plugin');
  fs.writeFileSync(
    file,
    `import { GraphPilotPlugin } from ${JSON.stringify(plugin)};\n` +
      `export const config: any = { apiOptions: { port: 3000 }, authOptions: {}, dbConnectionOptions: { type: 'better-sqlite3', database: ':memory:' }, paymentOptions: { paymentMethodHandlers: [] }, plugins: [GraphPilotPlugin.init(${JSON.stringify(options)})] };\n`,
  );
  return file;
}

describe('vendure-graphpilot verify and purge --search', () => {
  let fake: FakeGraphPilotApi;
  let dir: string;
  beforeEach(async () => {
    fake = await createFakeGraphPilotApi();
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-cli-'));
  });
  afterEach(() => fake.close());

  const creds = () => ({ serviceId: 'svc-1', apiKey: 'key-1', apiBaseUrl: fake.url });

  it('verify sends exactly one hard purge with the sentinel key and prints the portal hint', async () => {
    const io = captureIo(dir);
    const code = await run(['verify', '--config', writeConfig(dir, creds())], io);
    expect(code).toBe(0);
    expect(fake.purges).toEqual([
      {
        serviceId: 'svc-1',
        keys: ['vc:graphpilot-verify'],
        soft: false,
        authorization: 'Bearer key-1',
      },
    ]);
    expect(io.out.join('')).toContain('Purges');
  });

  it('verify ignores logOnly', async () => {
    const io = captureIo(dir);
    const code = await run(
      ['verify', '--config', writeConfig(dir, { ...creds(), logOnly: true })],
      io,
    );
    expect(code).toBe(0);
    expect(fake.purges).toHaveLength(1);
  });

  it.each([401, 403, 404])('verify prints the advice and exits 1 on %i', async (status) => {
    fake.respondWith(status);
    const io = captureIo(dir);
    const code = await run(['verify', '--config', writeConfig(dir, creds())], io);
    expect(code).toBe(1);
    expect(fake.purges).toHaveLength(1);
    expect(io.err.join('')).toContain(`(${status})`);
  });

  it('verify without credentials exits 1 and names the env vars', async () => {
    const io = captureIo(dir);
    const code = await run(['verify', '--config', writeConfig(dir, { apiBaseUrl: fake.url })], io);
    expect(code).toBe(1);
    const err = io.err.join('');
    expect(err).toContain('GRAPHPILOT_SERVICE_ID');
    expect(err).toContain('GRAPHPILOT_API_KEY');
    expect(fake.purges).toHaveLength(0);
  });

  it('purge --search sends vc:search soft', async () => {
    const io = captureIo(dir);
    const code = await run(['purge', '--search', '--config', writeConfig(dir, creds())], io);
    expect(code).toBe(0);
    expect(fake.purges.map((p) => ({ keys: p.keys, soft: p.soft }))).toEqual([
      { keys: ['vc:search'], soft: true },
    ]);
  });

  it('purge --search exits 1 with advice on failure', async () => {
    fake.respondWith(401);
    const io = captureIo(dir);
    const code = await run(['purge', '--search', '--config', writeConfig(dir, creds())], io);
    expect(code).toBe(1);
    expect(io.err.join('')).toContain('GRAPHPILOT_API_KEY');
  });

  it('purge without --search exits 1 and says what to pass', async () => {
    const io = captureIo(dir);
    const code = await run(['purge', '--config', writeConfig(dir, creds())], io);
    expect(code).toBe(1);
    expect(io.err.join('')).toContain('--search');
    expect(fake.purges).toHaveLength(0);
  });
});
