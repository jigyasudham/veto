// The bundle manifest is bumped by hand at release and stayed at 3.9.0 through
// 3.10.0 and 3.11.0, so the bundle named a version it was not.

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (name: string) => JSON.parse(readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8'));

describe('release versions', () => {
  it('are the same in every file that states one', () => {
    const { version } = read('package.json');
    const lock = read('package-lock.json');
    const server = read('server.json');
    expect({
      lock: lock.version,
      lockRoot: lock.packages[''].version,
      server: server.version,
      serverPackages: server.packages.map((p: { version: string }) => p.version),
      bundle: read('mcpb.manifest.json').version,
    }).toEqual({ lock: version, lockRoot: version, server: version, serverPackages: [version], bundle: version });
  });
});
