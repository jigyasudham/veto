import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { detectHost, hostSpecs, serverCommand } from '../../src/cli/hosts.js';
import { inspectHost, registerHost } from '../../src/cli/register.js';

const roots: string[] = [];
const makeRoot = () => { const r = mkdtempSync(join(tmpdir(), 'veto-xevyo-host-')); roots.push(r); return r; };
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

const xevyo = (home: string, env: NodeJS.ProcessEnv = {}) => hostSpecs(home, process.platform, env).find(s => s.id === 'xevyocode')!;
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const INSTALLED = { installed: true, via: 'path', binary: 'xevyocode' } as const;
const noRunner = () => { throw new Error('must not run xevyocode'); };
const { command, args } = serverCommand();
const LAUNCH = { type: 'local', command: [command, ...args], environment: { VETO_CLIENT: 'xevyocode' } };

function withConfig(text: string, file = 'xevyocode.json') {
  const home = makeRoot();
  const path = join(home, '.config', 'xevyocode', file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return { home, path, spec: xevyo(home) };
}

describe('registering with xevyocode', () => {
  it('writes its nested, list-style entry and reads it back', () => {
    const spec = xevyo(makeRoot());
    expect(registerHost(spec, INSTALLED, noRunner)).toMatchObject({ status: 'registered', via: 'file' });
    expect(read(spec.config!.path)).toEqual({ mcp: { servers: { veto: { ...LAUNCH, timeout: { startup: 60_000 } } } } });
    expect(registerHost(spec, INSTALLED, noRunner)).toMatchObject({ status: 'already' });
    expect(inspectHost(spec, { env: { PATH: '' } })).toMatchObject({ state: 'in-file', entry: { command, args } });
  });

  it("keeps the API key, other servers and the user's own settings on the entry", () => {
    const { path, spec } = withConfig(JSON.stringify({
      providers: { xevyo: { settings: { apiKey: 'sk-1' } } },
      mcp: { timeout: { startup: 5 }, servers: { other: { type: 'local', command: ['x'] }, veto: { type: 'local', command: ['node', 'old.js'], codemode: false, environment: { VETO_COMPACT: '1' } } } },
    }));
    expect(registerHost(spec, INSTALLED, noRunner)).toMatchObject({ status: 'updated' });
    expect(read(path)).toEqual({
      providers: { xevyo: { settings: { apiKey: 'sk-1' } } },
      mcp: { timeout: { startup: 5 }, servers: { other: { type: 'local', command: ['x'] }, veto: { ...LAUNCH, codemode: false, environment: { VETO_COMPACT: '1', VETO_CLIENT: 'xevyocode' } } } },
    });
  });

  it('does not call a switched-off entry registered', () => {
    const { spec } = withConfig(JSON.stringify({ mcp: { servers: { veto: { ...LAUNCH, disabled: true } } } }));
    expect(registerHost(spec, INSTALLED, noRunner)).toMatchObject({ status: 'manual', detail: 'veto is switched off in xevyocode' });
  });

  it("uses the app's own command for a file with comments, and only when there is no entry to lose", () => {
    const { path, spec } = withConfig('{\n  // my key\n  "providers": {}\n}\n', 'xevyocode.jsonc');
    expect(spec.config!.path).toBe(path);
    const calls: string[][] = [];
    const runner = (bin: string, a: string[]) => {
      calls.push([bin, ...a]);
      writeFileSync(path, `{\n  // my key\n  "providers": {},\n  "mcp": { "servers": { "veto": ${JSON.stringify(LAUNCH)} } }\n}\n`);
      return { ok: true, stdout: '', stderr: '', timedOut: false };
    };
    expect(registerHost(spec, INSTALLED, runner)).toMatchObject({ status: 'registered', via: 'cli' });
    expect(calls).toEqual([['xevyocode', 'mcp', 'add', 'veto', '--global', '--env', 'VETO_CLIENT=xevyocode', '--', command, ...args]]);
    expect(readFileSync(path, 'utf8')).toContain('// my key');
    // Already right: nothing to rewrite, so the comments are no obstacle.
    expect(registerHost(spec, INSTALLED, noRunner)).toMatchObject({ status: 'already' });

    const stale = withConfig('{ // c\n "mcp": { "servers": { "veto": { "type": "local", "command": ["old"] } } } }', 'xevyocode.jsonc');
    expect(registerHost(stale.spec, INSTALLED, noRunner)).toMatchObject({ status: 'manual' });
    // The app's command failing is reported, not taken for success.
    const failing = withConfig('{ // c\n}', 'xevyocode.jsonc');
    expect(registerHost(failing.spec, INSTALLED, () => ({ ok: false, stdout: '', stderr: 'no', timedOut: false }))).toMatchObject({ status: 'manual' });
  });

  it('finds the entry in whichever of its two files has it, and honours the folder overrides', () => {
    const { home, path } = withConfig(JSON.stringify({ mcp: { servers: { veto: LAUNCH } } }), 'xevyocode.jsonc');
    writeFileSync(join(dirname(path), 'xevyocode.json'), '{}');
    expect(xevyo(home).config!.path).toBe(path);
    expect(xevyo(home, { XDG_CONFIG_HOME: join(home, 'x') }).config!.path).toBe(join(home, 'x', 'xevyocode', 'xevyocode.json'));
    expect(xevyo(home, { OPENCODE_CONFIG_DIR: join(home, 'y') }).config!.path).toBe(join(home, 'y', 'xevyocode.json'));
  });

  it('is installed once it has run, even when pip put it on no PATH', () => {
    const home = makeRoot();
    const env = { PATH: makeRoot() };
    expect(detectHost(xevyo(home), env).installed).toBe(false);
    mkdirSync(join(home, '.local', 'share', 'xevyocode'), { recursive: true });
    expect(detectHost(xevyo(home), env)).toMatchObject({ installed: true, via: 'dir' });
  });
});
