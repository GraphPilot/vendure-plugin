import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

describe('package.json', () => {
  it('accepts the graphql and NestJS versions Vendure 3.6 to 3.8 depend on', () => {
    // @vendure/core 3.6 and 3.7: graphql ^16.11.0, @nestjs/* ^11.0.12, @nestjs/graphql ~13.1.0
    // @vendure/core 3.8: graphql ^16.14.2, @nestjs/* ^12.0.1, @nestjs/graphql ~14.0.0
    expect(pkg.peerDependencies.graphql).toBe('^16.11.0');
    expect(pkg.peerDependencies['@nestjs/graphql']).toBe('~13.1.0 || ~14.0.0');
    expect(pkg.peerDependencies['@nestjs/common']).toBe('^11.0.12 || ^12.0.1');
    expect(pkg.peerDependencies['@nestjs/core']).toBe('^11.0.12 || ^12.0.1');
    expect(pkg.peerDependencies['@vendure/core']).toBe('^3.6.0');
  });

  it('requires Node.js 20.12 or later (process.loadEnvFile)', () => {
    expect(pkg.engines.node).toBe('>=20.12');
  });
});

describe('release workflow', () => {
  const release = fs.readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8');

  it('fails unless the release tag matches the package version', () => {
    expect(release).toContain('GITHUB_REF_NAME#v');
    expect(release).toMatch(/node -p "require\('\.\/package\.json'\)\.version"/);
  });

  it('publishes prereleases under the next dist-tag', () => {
    expect(release).toContain('github.event.release.prerelease');
    expect(release).toContain('--tag next');
  });
});
