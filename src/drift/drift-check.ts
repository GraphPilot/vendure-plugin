import fs from 'node:fs';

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

/** The startup warning for a drift result, or `undefined` when there is nothing to warn about. */
export function driftWarning(
  result: { status: DriftStatus },
  tomlPath: string,
): string | undefined {
  switch (result.status) {
    case 'drift':
      return `The Shop API schema or the GraphPilot options changed since the last export (${tomlPath}). The edge still runs the old configuration. Run: vendure-graphpilot export && gpilot deploy`;
    case 'no-export':
      return `No GraphPilot export found at ${tomlPath}. To set up caching, run: vendure-graphpilot export && gpilot deploy`;
    default:
      return undefined;
  }
}
