import { DefaultSearchPlugin, Logger, type VendureConfig } from '@vendure/core';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphPilotPlugin } from '../src';
import { run } from '../src/cli/index';
import { createEnv, initialData, productsCsvPath } from './setup';

const FIXTURE = path.join(__dirname, 'fixtures', 'vendure-config.ts');
// The same customizations as the fixture config, so the booted schema equals the exported one.
const CUSTOM_FIELDS: VendureConfig['customFields'] = {
  Product: [{ name: 'warrantyMonths', type: 'int' }],
};

describe('drift check at bootstrap', () => {
  let env: ReturnType<typeof createEnv> | undefined;
  let warn: ReturnType<typeof vi.spyOn>;
  let info: ReturnType<typeof vi.spyOn>;
  let dir: string;

  beforeEach(() => {
    warn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    info = vi.spyOn(Logger, 'info').mockImplementation(() => {});
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-drift-e2e-'));
  });

  afterEach(async () => {
    await env?.server.destroy();
    env = undefined;
    vi.restoreAllMocks();
  });

  async function boot(options: Parameters<typeof GraphPilotPlugin.init>[0]) {
    env = createEnv(
      [
        DefaultSearchPlugin.init({ indexStockStatus: true }),
        GraphPilotPlugin.init({ cache: { languages: ['en', 'de'] }, ...options }),
      ],
      {},
      { customFields: CUSTOM_FIELDS },
    );
    await env.server.init({ initialData, productsCsvPath, customerCount: 1 });
    await env.server.app.get(GraphPilotPlugin).driftCheck;
  }

  const logged = (spy: ReturnType<typeof vi.spyOn>) =>
    spy.mock.calls.map((c) => String(c[0])).filter((m) => m.includes('gpilot deploy'));

  it('is in sync right after `vendure-graphpilot export` on the same config', async () => {
    const code = await run(['export', '--config', FIXTURE], {
      cwd: dir,
      stdout: () => {},
      stderr: () => {},
    });
    expect(code).toBe(0);
    await boot({ exportDir: path.join(dir, 'graphpilot') });
    expect(logged(warn)).toEqual([]);
    expect(logged(info)).toEqual([]);
  }, 120_000);

  it('warns about drift when gpilot.toml holds another hash', async () => {
    fs.mkdirSync(path.join(dir, 'graphpilot'));
    const stale = createHash('sha256').update('an older schema').digest('hex');
    fs.writeFileSync(path.join(dir, 'graphpilot', 'gpilot.toml'), `# schema-hash: ${stale}\n`);
    await boot({ exportDir: path.join(dir, 'graphpilot') });
    // One per bootstrap: a first run also boots once to populate the test database.
    expect(logged(warn).length).toBeGreaterThanOrEqual(1);
    expect(new Set(logged(warn)).size).toBe(1);
    expect(logged(warn)[0]).toContain('vendure-graphpilot export && gpilot deploy');
  }, 120_000);

  it('logs a missing export at info level, not as a warning', async () => {
    await boot({ exportDir: path.join(dir, 'graphpilot') });
    expect(logged(warn)).toEqual([]);
    expect(logged(info).length).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it('does nothing when driftCheck is false', async () => {
    await boot({ exportDir: path.join(dir, 'graphpilot'), driftCheck: false });
    expect(logged(warn)).toEqual([]);
    expect(logged(info)).toEqual([]);
  }, 120_000);
});
