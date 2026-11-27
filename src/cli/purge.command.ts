import type { Command } from 'commander';
import { vcKey } from '../purge/keys';
import { PurgeClient } from '../purge/purge-client';
import { CONFIG_OPTION_HELP, loadGraphPilotOptionsForCli, requireCredentials } from './common';
import type { CliIo } from './index';

const SEARCH_KEY = vcKey('search');

export interface PurgeCommandOptions {
  config?: string;
  search?: boolean;
}

export function registerPurgeCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('purge')
    .description('Purge cached responses from GraphPilot by hand.')
    .option('--config <path>', CONFIG_OPTION_HELP)
    .option(
      '--search',
      "purge cached search results (run it after Vendure's pending search index updates)",
    )
    .action(async (options: PurgeCommandOptions) => {
      setExitCode(await runPurge(options, io));
    });
}

/** Runs a manual purge. Returns the exit code; never throws. */
export async function runPurge(options: PurgeCommandOptions, io: CliIo): Promise<number> {
  try {
    if (!options.search) {
      io.stderr('Nothing to purge. Pass --search to purge cached search results.\n');
      return 1;
    }
    const resolved = await loadGraphPilotOptionsForCli(options.config, io);
    if (!resolved) return 1;
    if (!requireCredentials(resolved, io)) return 1;

    const result = await new PurgeClient(resolved).purgeOnce({ keys: [SEARCH_KEY], soft: true });
    if (!result.ok) {
      io.stderr(`Purge failed: ${result.message}\n`);
      return 1;
    }
    io.stdout(`Purged cached search results (${SEARCH_KEY}, soft).\n`);
    return 0;
  } catch (error) {
    io.stderr(`vendure-graphpilot purge failed: ${(error as Error)?.message ?? String(error)}\n`);
    return 1;
  }
}
