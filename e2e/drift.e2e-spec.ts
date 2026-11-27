import { Logger } from '@vendure/core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GraphPilotPlugin } from '../src';
import { createEnv, initialData, productsCsvPath } from './setup';

describe('drift check at bootstrap', () => {
  const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-drift-e2e-'));
  fs.writeFileSync(path.join(exportDir, 'gpilot.toml'), `# schema-hash: ${'0'.repeat(64)}\n`);
  let env: ReturnType<typeof createEnv>;
  let warn: ReturnType<typeof vi.spyOn>;

  beforeAll(async () => {
    warn = vi.spyOn(Logger, 'warn').mockImplementation(() => {});
    env = createEnv([GraphPilotPlugin.init({ exportDir })]);
    await env.server.init({ initialData, productsCsvPath, customerCount: 1 });
  }, 120_000);

  afterAll(async () => {
    await env.server.destroy();
    warn.mockRestore();
  });

  it('logs a drift warning with the fix when gpilot.toml has an older hash', async () => {
    const plugin = env.server.app.get(GraphPilotPlugin);
    await plugin.driftCheck;
    const drift = warn.mock.calls.filter((c) => String(c[0]).includes('gpilot deploy'));
    // One per bootstrap: a first run also boots once to populate the test database.
    expect(drift.length).toBeGreaterThanOrEqual(1);
    expect(new Set(drift.map((c) => String(c[0]))).size).toBe(1);
    expect(String(drift[0][0])).toContain('vendure-graphpilot export && gpilot deploy');
  });
});
