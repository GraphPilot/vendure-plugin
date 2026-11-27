import fs from 'node:fs';
import path from 'node:path';

export type DriftStatus = 'in-sync' | 'drift' | 'no-export';

const HASH_LINE = /^#\s*schema-hash:\s*([0-9a-f]+)\s*$/m;

/**
 * Compares the hash of the running Shop API with the one in the last exported `gpilot.toml`.
 * Reads only the `# schema-hash:` header line. Never throws: an unreadable file or a missing
 * header counts as `no-export`.
 */
export function checkDrift(currentHash: string, tomlPath: string): { status: DriftStatus } {
  try {
    const exported = HASH_LINE.exec(fs.readFileSync(tomlPath, 'utf8'))?.[1];
    if (!exported) return { status: 'no-export' };
    return { status: exported === currentHash ? 'in-sync' : 'drift' };
  } catch {
    return { status: 'no-export' };
  }
}

function shellQuote(value: string): string {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * The commands to export and deploy. `gpilot deploy` reads `gpilot.toml` and `schema.graphql`
 * from its working directory unless given `--config` and `--schema`; the export directory is
 * usually not the directory Vendure runs in, so both paths are named.
 */
function exportAndDeploy(tomlPath: string): string {
  const schemaPath = path.join(path.dirname(tomlPath), 'schema.graphql');
  return `vendure-graphpilot export && gpilot deploy --config ${shellQuote(tomlPath)} --schema ${shellQuote(schemaPath)}`;
}

/** The startup warning for a drift result, or `undefined` when there is nothing to warn about. */
export function driftWarning(
  result: { status: DriftStatus },
  tomlPath: string,
): string | undefined {
  switch (result.status) {
    case 'drift':
      return `The Shop API schema or the GraphPilot options changed since the last export (${tomlPath}). The edge still runs the old configuration. Run: ${exportAndDeploy(tomlPath)}`;
    case 'no-export':
      return `No GraphPilot export found at ${tomlPath}. To set up caching, run: ${exportAndDeploy(tomlPath)}`;
    default:
      return undefined;
  }
}
