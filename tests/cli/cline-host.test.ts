import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { detectHost, hostSpecs, serverCommand } from '../../src/cli/hosts.js';
import { inspectHost, registerHost } from '../../src/cli/register.js';
import { mergeServerEntry } from '../../src/cli/json-config.js';
import { CLINE_RULE, writeClineRule } from '../../src/cli/cline-rule.js';

const roots: string[] = [];
const makeRoot = () => { const r = mkdtempSync(join(tmpdir(), 'veto-cline-host-')); roots.push(r); return r; };
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const cline = (home: string, env: NodeJS.ProcessEnv = {}) => hostSpecs(home, process.platform, env).find(s => s.id === 'cline')!;
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const INSTALLED = { installed: true, via: 'path', binary: 'cline' } as const;
const noRunner = () => { throw new Error('must not run the Cline CLI'); };

function withEntry(veto: unknown) {
  const spec = cline(makeRoot());
  mkdirSync(dirname(spec.config!.path), { recursive: true });
  writeFileSync(spec.config!.path, JSON.stringify({ mcpServers: { other: { command: 'x' }, veto } }));
  return spec;
}

describe('registering with Cline', () => {
  it('writes the one file every Cline app reads, and honours its overrides', () => {
    const home = makeRoot();
    const spec = cline(home);
    expect(spec.config!.path).toBe(join(home, '.cline', 'data', 'settings', 'cline_mcp_settings.json'));
    expect(registerHost(spec, INSTALLED, noRunner)).toMatchObject({ status: 'registered', via: 'file' });
    expect(read(spec.config!.path)).toEqual({ mcpServers: { veto: { ...serverCommand(), timeout: 60 } } });
    expect(registerHost(spec, INSTALLED, noRunner)).toMatchObject({ status: 'already' });

    expect(cline(home, { CLINE_DATA_DIR: join(home, 'd') }).config!.path).toBe(join(home, 'd', 'settings', 'cline_mcp_settings.json'));
    expect(cline(home, { CLINE_MCP_SETTINGS_PATH: join(home, 'x.json') }).config!.path).toBe(join(home, 'x.json'));
  });

  it("updates the launch command and keeps the user's own settings", () => {
    const spec = withEntry({ command: 'node', args: ['old.js'], timeout: 300, autoApprove: ['veto_status'], env: { VETO_COMPACT: '1' } });
    expect(registerHost(spec, INSTALLED, noRunner)).toMatchObject({ status: 'updated' });
    expect(read(spec.config!.path).mcpServers).toEqual({
      other: { command: 'x' },
      veto: { ...serverCommand(), timeout: 300, autoApprove: ['veto_status'], env: { VETO_COMPACT: '1' } },
    });
  });

  it('understands the nested entry `cline mcp add` writes', () => {
    const nested = { transport: { type: 'stdio', ...serverCommand() }, autoApprove: ['veto_status'] };
    const spec = withEntry(nested);
    expect(registerHost(spec, INSTALLED, noRunner)).toMatchObject({ status: 'already' });
    expect(inspectHost(spec, { env: { PATH: '' } })).toMatchObject({ installed: { installed: true }, state: 'in-file', entry: serverCommand() });

    const stale = withEntry({ ...nested, transport: { type: 'stdio', command: 'node', args: ['gone.js'], env: { A: '1' } } });
    expect(registerHost(stale, INSTALLED, noRunner)).toMatchObject({ status: 'updated' });
    // No flat `command` beside `transport`: Cline would ignore it.
    expect(read(stale.config!.path).mcpServers.veto).toEqual({ transport: { type: 'stdio', ...serverCommand(), env: { A: '1' } }, autoApprove: ['veto_status'] });
  });

  it('does not call a switched-off entry registered, or switch it on behind the user', () => {
    const spec = withEntry({ ...serverCommand(), disabled: true });
    const out = registerHost(spec, INSTALLED, noRunner);
    expect(out).toMatchObject({ status: 'manual', detail: 'veto is switched off in Cline' });
    expect(read(spec.config!.path).mcpServers.veto.disabled).toBe(true);
  });

  it('replaces a remote or Zed-style entry whole instead of mixing two shapes', () => {
    const entry = { command: 'npx', args: ['a'] };
    for (const old of [{ type: 'sse', url: 'http://x' }, { command: { path: 'node', args: [] } }]) {
      const p = join(makeRoot(), 'c.json');
      writeFileSync(p, JSON.stringify({ mcpServers: { veto: old } }));
      mergeServerEntry(p, 'mcpServers', entry);
      expect(read(p).mcpServers.veto).toEqual(entry);
    }
  });

  it('is installed when Cline has run here, not when something only added a skill', () => {
    const home = makeRoot();
    const env = { PATH: makeRoot() };
    mkdirSync(join(home, '.cline', 'skills'), { recursive: true });
    expect(detectHost(cline(home), env).installed).toBe(false);
    mkdirSync(join(home, '.cline', 'data'));
    expect(detectHost(cline(home), env)).toMatchObject({ installed: true, via: 'dir' });
  });
});

describe('the Cline rule', () => {
  it('is written once, refreshed when it is an older Veto copy, and left alone when edited or foreign', () => {
    const dir = join(makeRoot(), 'rules');
    const path = join(dir, 'veto.md');
    expect(writeClineRule(dir)).toBe('written');
    expect(writeClineRule(dir)).toBe('unchanged');
    writeFileSync(path, CLINE_RULE.replace(/\n/g, '\r\n')); // an editor's line endings are not an edit
    expect(writeClineRule(dir)).toBe('unchanged');

    writeFileSync(path, CLINE_RULE + '- my own line\n');
    expect(writeClineRule(dir)).toBe('foreign');
    writeFileSync(path, '# mine\n');
    expect(writeClineRule(dir)).toBe('foreign');
    expect(readFileSync(path, 'utf8')).toBe('# mine\n');
    expect(existsSync(path)).toBe(true);
  });
});
