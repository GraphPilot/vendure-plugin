#!/usr/bin/env node
import { Command, CommanderError } from 'commander';
import { registerExportCommand } from './export.command';
import { registerPurgeCommand } from './purge.command';
import { registerVerifyCommand } from './verify.command';

/** Where the CLI writes, and the directory relative paths resolve against. */
export interface CliIo {
  cwd: string;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

/** Runs `vendure-graphpilot` with the given arguments. Returns the exit code. */
export async function run(argv: string[], io: CliIo): Promise<number> {
  let exitCode = 0;
  const program = new Command()
    .name('vendure-graphpilot')
    .description('Connects a Vendure Shop API to GraphPilot.')
    .exitOverride()
    .configureOutput({ writeOut: io.stdout, writeErr: io.stderr });
  const setExitCode = (code: number) => {
    exitCode = code;
  };
  registerExportCommand(program, io, setExitCode);
  registerVerifyCommand(program, io, setExitCode);
  registerPurgeCommand(program, io, setExitCode);
  try {
    await program.parseAsync(argv, { from: 'user' });
  } catch (error) {
    if (error instanceof CommanderError) return error.exitCode;
    throw error;
  }
  return exitCode;
}

if (require.main === module) {
  run(process.argv.slice(2), {
    cwd: process.cwd(),
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${(error as Error)?.stack ?? String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
