import fs from 'node:fs';
import path from 'node:path';
import { findGraphPilotOptions, loadVendureConfigFile } from '../export/load-vendure';
import type { ResolvedOptions } from '../options';
import type { CliIo } from './index';

/** Where the CLI commands look for the config when `--config` is not given. */
export const DEFAULT_CONFIG_PATHS = [
  'src/vendure-config.ts',
  'vendure-config.ts',
  'dist/vendure-config.js',
  'vendure-config.js',
];

export const CONFIG_OPTION_HELP = `Vendure config file (default: the first of ${DEFAULT_CONFIG_PATHS.join(', ')})`;

export function findConfigPath(explicit: string | undefined, cwd: string): string {
  if (explicit) return path.resolve(cwd, explicit);
  for (const candidate of DEFAULT_CONFIG_PATHS) {
    const file = path.resolve(cwd, candidate);
    if (fs.existsSync(file)) return file;
  }
  throw new Error(
    `No Vendure config found (looked for ${DEFAULT_CONFIG_PATHS.join(', ')}). Pass it with --config <path>.`,
  );
}

/**
 * Sends console output to stderr while the merchant's config loads, so plugin and Vendure
 * logging cannot end up in `--json` output.
 */
export async function withConsoleOnStderr<T>(io: CliIo, fn: () => Promise<T>): Promise<T> {
  const saved = { log: console.log, info: console.info, debug: console.debug, warn: console.warn };
  const toStderr = (...args: unknown[]) => io.stderr(`${args.map(String).join(' ')}\n`);
  console.log = console.info = console.debug = console.warn = toStderr;
  try {
    return await fn();
  } finally {
    Object.assign(console, saved);
  }
}

/**
 * Loads the merchant's config file (no schema build, no database) and returns the GraphPilot
 * options of its plugin entry, or `undefined` after printing why not.
 */
export async function loadGraphPilotOptionsForCli(
  configOption: string | undefined,
  io: CliIo,
): Promise<ResolvedOptions | undefined> {
  const configPath = findConfigPath(configOption, io.cwd);
  const config = await withConsoleOnStderr(io, () => loadVendureConfigFile(configPath));
  const resolved = findGraphPilotOptions(config);
  if (!resolved) {
    io.stderr(
      `No GraphPilotPlugin in the plugins of ${configPath}. Add GraphPilotPlugin.init({ ... }) to config.plugins and run the command again.\n`,
    );
  }
  return resolved;
}

/** Prints why the command cannot run and returns false when serviceId or apiKey is missing. */
export function requireCredentials(options: ResolvedOptions, io: CliIo): boolean {
  if (options.serviceId && options.apiKey) return true;
  io.stderr(
    'serviceId and apiKey are both required to send a purge. Set GRAPHPILOT_SERVICE_ID and GRAPHPILOT_API_KEY in the environment of your Vendure config (or in .env) and run the command again.\n',
  );
  return false;
}
