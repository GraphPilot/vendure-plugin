import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { run, type CliIo } from '../src/cli/index';

const FIXTURE = path.join(__dirname, '..', 'e2e', 'fixtures', 'vendure-config.ts');
const NO_PLUGIN = path.join(__dirname, 'fixtures', 'vendure-config-without-plugin.ts');

function captureIo(cwd: string): CliIo & { out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    cwd,
    out,
    err,
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  };
}

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vendure-graphpilot-'));
}

describe('vendure-graphpilot export', () => {
  it('writes gpilot.toml and schema.graphql to ./graphpilot and prints the report', async () => {
    const cwd = tmpDir();
    const io = captureIo(cwd);

    const code = await run(['export', '--config', FIXTURE], io);

    expect(io.err.join('')).not.toMatch(/error/i);
    expect(code).toBe(0);
    const tomlText = fs.readFileSync(path.join(cwd, 'graphpilot', 'gpilot.toml'), 'utf8');
    const sdl = fs.readFileSync(path.join(cwd, 'graphpilot', 'schema.graphql'), 'utf8');
    const toml = parse(tomlText) as { request: { graphql_paths: string[] } };
    expect(toml.request.graphql_paths).toEqual(['/shop-api']);
    expect(tomlText).toMatch(/^# schema-hash: [0-9a-f]{64}$/m);
    expect(sdl).toContain('directive @cacheControl');
    expect(sdl).toContain('directive @invalidate');

    const stdout = io.out.join('');
    expect(stdout).toContain('gpilot.toml');
    expect(stdout).toContain('schema.graphql');
    expect(stdout).toContain('Product.customFields.warrantyMonths');
    expect(stdout).toContain('gpilot deploy');
  });

  it('hints that first-party search plugin fields can be released', async () => {
    const io = captureIo(tmpDir());
    await run(['export', '--config', FIXTURE], io);
    const stdout = io.out.join('');
    expect(stdout).toContain('SearchResult.inStock');
    expect(stdout).toMatch(/cache\.release/);
  });

  it('honors --out and --debug', async () => {
    const cwd = tmpDir();
    const io = captureIo(cwd);
    const code = await run(['export', '--config', FIXTURE, '--out', 'deploy', '--debug'], io);
    expect(code).toBe(0);
    const toml = parse(fs.readFileSync(path.join(cwd, 'deploy', 'gpilot.toml'), 'utf8')) as {
      response: { surrogate_key_header: boolean };
    };
    expect(toml.response.surrogate_key_header).toBe(true);
  });

  it('prints only the report and the schema hash as JSON with --json', async () => {
    const cwd = tmpDir();
    const io = captureIo(cwd);
    const code = await run(['export', '--config', FIXTURE, '--json'], io);
    expect(code).toBe(0);
    const json = JSON.parse(io.out.join(''));
    expect(Object.keys(json).sort()).toEqual([
      'mutationsWithAutomaticInvalidation',
      'released',
      'schemaHash',
      'uncached',
      'warnings',
    ]);
    expect(json.schemaHash).toMatch(/^[0-9a-f]{64}$/);
    expect(json.uncached).toContainEqual({
      coordinate: 'Product.customFields.warrantyMonths',
      reason: 'custom-field',
    });
    const tomlText = fs.readFileSync(path.join(cwd, 'graphpilot', 'gpilot.toml'), 'utf8');
    expect(tomlText).toContain(`# schema-hash: ${json.schemaHash}`);
  });

  it('produces the same schema hash on every run', async () => {
    const first = captureIo(tmpDir());
    const second = captureIo(tmpDir());
    await run(['export', '--config', FIXTURE, '--json'], first);
    await run(['export', '--config', FIXTURE, '--json'], second);
    expect(JSON.parse(first.out.join('')).schemaHash).toBe(
      JSON.parse(second.out.join('')).schemaHash,
    );
  });

  it('exits 1 with a message when the config has no GraphPilotPlugin', async () => {
    const cwd = tmpDir();
    const io = captureIo(cwd);
    const code = await run(['export', '--config', NO_PLUGIN], io);
    expect(code).toBe(1);
    expect(io.err.join('')).toContain('GraphPilotPlugin');
    expect(fs.existsSync(path.join(cwd, 'graphpilot'))).toBe(false);
  });

  it('exits 1 with a message when the config file does not exist', async () => {
    const io = captureIo(tmpDir());
    const code = await run(['export', '--config', 'missing-config.ts'], io);
    expect(code).toBe(1);
    expect(io.err.join('')).toContain('missing-config.ts');
  });
});
