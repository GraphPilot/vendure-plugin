import { VENDURE_VERSION } from '@vendure/core';
import type { Command } from 'commander';
import fs from 'node:fs';
import path from 'node:path';
import { annotateSchema } from '../export/annotate-schema';
import { findGraphPilotOptions, loadVendure } from '../export/load-vendure';
import { renderToml } from '../export/render-toml';
import type { ExportReport, UncachedReason } from '../export/report';
import { canonicalSdl, schemaHash } from '../export/schema-hash';
import type { CacheOptions, ResolvedOptions } from '../options';
import type { CliIo } from './index';

export interface ExportCommandOptions {
  config?: string;
  out?: string;
  json?: boolean;
  debug?: boolean;
}

/** Where `vendure-graphpilot export` looks for the config when `--config` is not given. */
export const DEFAULT_CONFIG_PATHS = [
  'src/vendure-config.ts',
  'vendure-config.ts',
  'dist/vendure-config.js',
  'vendure-config.js',
];

const FIRST_PARTY_SEARCH_PLUGINS = ['DefaultSearchPlugin', 'ElasticsearchPlugin'];
const SEARCH_TYPES = ['SearchResult', 'SearchResponse'];

// Read at runtime: the path is the same from src/cli and lib/cli.
const PLUGIN_VERSION: string = require('../../package.json').version;

export function registerExportCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('export')
    .description(
      'Write gpilot.toml and the annotated schema.graphql for the Vendure Shop API, ready for `gpilot deploy`. Loads the Vendure config without a database.',
    )
    .option(
      '--config <path>',
      `Vendure config file (default: the first of ${DEFAULT_CONFIG_PATHS.join(', ')})`,
    )
    .option('--out <dir>', 'output directory (default: the plugin option exportDir, ./graphpilot)')
    .option('--json', 'print the export report and the schema hash as JSON, nothing else')
    .option('--debug', 'make GraphPilot send gp-surrogate-key on responses, for troubleshooting')
    .action(async (options: ExportCommandOptions) => {
      setExitCode(await runExport(options, io));
    });
}

/** Runs the export. Returns the process exit code; never throws. */
export async function runExport(options: ExportCommandOptions, io: CliIo): Promise<number> {
  try {
    const configPath = findConfigPath(options.config, io.cwd);
    const loaded = await withConsoleOnStderr(io, () => loadVendure(configPath));
    const resolved = findGraphPilotOptions(loaded.config);
    if (!resolved) {
      io.stderr(
        `No GraphPilotPlugin in the plugins of ${configPath}. Add GraphPilotPlugin.init({ ... }) to config.plugins and run the export again.\n`,
      );
      return 1;
    }

    const cache = exportCacheOptions(resolved);
    const { shopApiPath, channelTokenKey } = loaded.config.apiOptions;
    const { sdl, report } = annotateSchema(
      loaded.shopSchema,
      cache,
      loaded.facts,
      loaded.coreSchema,
    );
    const hash = schemaHash(canonicalSdl(loaded.shopSchema), cache, {
      shopApiPath,
      channelTokenKey,
      facts: loaded.facts,
      pluginVersion: PLUGIN_VERSION,
    });
    const toml = renderToml({
      shopApiPath,
      channelTokenKey,
      cache,
      schemaHash: hash,
      versions: { plugin: PLUGIN_VERSION, vendure: VENDURE_VERSION },
      debug: options.debug === true,
    });

    const outDir = path.resolve(io.cwd, options.out ?? resolved.exportDir);
    fs.mkdirSync(outDir, { recursive: true });
    const tomlPath = path.join(outDir, 'gpilot.toml');
    const sdlPath = path.join(outDir, 'schema.graphql');
    fs.writeFileSync(tomlPath, toml);
    fs.writeFileSync(sdlPath, sdl.endsWith('\n') ? sdl : `${sdl}\n`);

    if (options.json) {
      io.stdout(`${JSON.stringify({ ...report, schemaHash: hash }, null, 2)}\n`);
    } else {
      const searchPluginFields = hasFirstPartySearchPlugin(loaded.config.plugins)
        ? report.uncached
            .filter(
              (u) =>
                u.reason === 'plugin-field' &&
                SEARCH_TYPES.includes(u.coordinate.split('.')[0] ?? ''),
            )
            .map((u) => u.coordinate)
        : [];
      io.stdout(
        formatReport(report, {
          files: [display(io.cwd, tomlPath), display(io.cwd, sdlPath)],
          outDir: display(io.cwd, outDir),
          schemaHash: hash,
          searchPluginFields,
        }),
      );
    }
    return 0;
  } catch (error) {
    io.stderr(`vendure-graphpilot export failed: ${(error as Error)?.message ?? String(error)}\n`);
    return 1;
  }
}

/** A path relative to the working directory when it lies below it, else absolute. */
function display(cwd: string, file: string): string {
  const relative = path.relative(cwd, file);
  if (relative === '') return '.';
  return relative.startsWith('..') || path.isAbsolute(relative) ? file : relative;
}

/** The plugin's cache options with every export-relevant list filled in. */
export function exportCacheOptions(resolved: ResolvedOptions): Required<CacheOptions> {
  const cache = resolved.cache;
  return {
    defaults: cache.defaults,
    overrides: cache.overrides,
    release: cache.release ?? [],
    channels: cache.channels ?? [],
    languages: cache.languages ?? [],
    currencies: cache.currencies ?? [],
    allowCustomPricing: cache.allowCustomPricing,
  };
}

function findConfigPath(explicit: string | undefined, cwd: string): string {
  if (explicit) return path.resolve(cwd, explicit);
  for (const candidate of DEFAULT_CONFIG_PATHS) {
    const file = path.resolve(cwd, candidate);
    if (fs.existsSync(file)) return file;
  }
  throw new Error(
    `No Vendure config found (looked for ${DEFAULT_CONFIG_PATHS.join(', ')}). Pass it with --config <path>.`,
  );
}

function hasFirstPartySearchPlugin(plugins: unknown[] | undefined): boolean {
  return (plugins ?? []).some((p) => {
    const ctor =
      typeof p === 'function'
        ? p
        : p && typeof p === 'object' && 'module' in p
          ? (p as { module: unknown }).module
          : undefined;
    return typeof ctor === 'function' && FIRST_PARTY_SEARCH_PLUGINS.includes(ctor.name);
  });
}

/**
 * Sends console output to stderr while the merchant's config loads, so plugin and Vendure
 * logging cannot end up in `--json` output.
 */
async function withConsoleOnStderr<T>(io: CliIo, fn: () => Promise<T>): Promise<T> {
  const saved = { log: console.log, info: console.info, debug: console.debug, warn: console.warn };
  const toStderr = (...args: unknown[]) => io.stderr(`${args.map(String).join(' ')}\n`);
  console.log = console.info = console.debug = console.warn = toStderr;
  try {
    return await fn();
  } finally {
    Object.assign(console, saved);
  }
}

const REASONS: Record<UncachedReason, string> = {
  'custom-field': 'custom field',
  'plugin-field': 'field added by a plugin',
  'not-in-catalog-map': 'not in the catalog map',
  'price-guard': 'price under a custom tax zone or price strategy',
};

interface FormatContext {
  files: string[];
  outDir: string;
  schemaHash: string;
  searchPluginFields: string[];
}

function formatReport(report: ExportReport, ctx: FormatContext): string {
  const lines: string[] = ['GraphPilot export', ''];
  for (const file of ctx.files) lines.push(`  wrote ${file}`);
  lines.push(`  schema-hash: ${ctx.schemaHash}`, '');

  if (report.uncached.length > 0) {
    lines.push(
      `Left uncached (${report.uncached.length}): selecting one makes the response uncached`,
    );
    const width = Math.max(...report.uncached.map((u) => u.coordinate.length));
    for (const u of report.uncached) {
      lines.push(`  ${u.coordinate.padEnd(width)}  ${REASONS[u.reason]}`);
    }
    lines.push('  Release a field that is the same for every caller with cache.release.', '');
  }
  if (ctx.searchPluginFields.length > 0) {
    lines.push(
      `Hint: ${ctx.searchPluginFields.join(', ')} ${ctx.searchPluginFields.length === 1 ? 'comes' : 'come'} from Vendure's search plugin.`,
      '  If a value up to maxAge old is acceptable, release it in the plugin options:',
      `  cache: { release: [${ctx.searchPluginFields.map((c) => `'${c}'`).join(', ')}] }`,
      '',
    );
  }
  if (report.released.length > 0) {
    lines.push(`Released (${report.released.length})`);
    for (const c of report.released) lines.push(`  ${c}`);
    lines.push('');
  }
  if (report.mutationsWithAutomaticInvalidation.length > 0) {
    lines.push(
      `Mutations added by plugins that keep GraphPilot's automatic invalidation (${report.mutationsWithAutomaticInvalidation.length})`,
    );
    for (const c of report.mutationsWithAutomaticInvalidation) lines.push(`  ${c}`);
    lines.push('');
  }
  if (report.warnings.length > 0) {
    lines.push(`Warnings (${report.warnings.length})`);
    for (const w of report.warnings) lines.push(`  ${w}`);
    lines.push('');
  }
  lines.push(`Next: run \`gpilot deploy\` in ${ctx.outDir}.`, '');
  return lines.join('\n');
}
