import type { Command } from 'commander';
import { vcKey } from '../purge/keys';
import { PurgeClient } from '../purge/purge-client';
import { CONFIG_OPTION_HELP, loadGraphPilotOptionsForCli, requireCredentials } from './common';
import type { CliIo } from './index';

const VERIFY_KEY = vcKey('graphpilot-verify');

export function registerVerifyCommand(
  program: Command,
  io: CliIo,
  setExitCode: (code: number) => void,
): void {
  program
    .command('verify')
    .description(
      'Send one test purge to GraphPilot to check serviceId and apiKey. The purge shows up on the Purges page of the GraphPilot portal.',
    )
    .option('--config <path>', CONFIG_OPTION_HELP)
    .action(async (options: { config?: string }) => {
      setExitCode(await runVerify(options, io));
    });
}

/** Sends one hard purge with the sentinel key. Returns the exit code; never throws. */
export async function runVerify(options: { config?: string }, io: CliIo): Promise<number> {
  try {
    const resolved = await loadGraphPilotOptionsForCli(options.config, io);
    if (!resolved) return 1;
    if (!requireCredentials(resolved, io)) return 1;

    const result = await new PurgeClient(resolved).purgeOnce({ keys: [VERIFY_KEY], soft: false });
    if (!result.ok) {
      io.stderr(`Verification failed: ${result.message}\n`);
      return 1;
    }
    io.stdout(
      `GraphPilot accepted the test purge (${VERIFY_KEY}). It shows up on the Purges page of the GraphPilot portal.\n`,
    );
    return 0;
  } catch (error) {
    io.stderr(`vendure-graphpilot verify failed: ${(error as Error)?.message ?? String(error)}\n`);
    return 1;
  }
}
