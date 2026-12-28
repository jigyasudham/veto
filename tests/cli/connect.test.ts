import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allHostSpecs, connectApp, detectShape, disconnectApp, parseConnectArgs, runConnect, snippets } from '../../src/cli/connect.js';
import { serverCommand } from '../../src/cli/hosts.js';
import { inspectHost } from '../../src/cli/register.js';
import { diagnoseHost } from '../../src/cli/doctor-hosts.js';
import { parseContinueArgs } from '../../src/cli/continue.js';
import { getConfig, setConfig } from '../../src/memory/config.js';

let root: string;
const before = process.env.VETO_CONFIG_PATH;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'veto-connect-')); process.env.VETO_CONFIG_PATH = join(root, 'veto', 'config.json'); });
afterEach(() => {
  if (before === undefined) delete process.env.VETO_CONFIG_PATH; else process.env.VETO_CONFIG_PATH = before;
  rmSync(root, { recursive: true, force: true });
});

const file = (name: string, body?: unknown) => {
  const p = join(root, name);
  if (body !== undefined) writeFileSync(p, typeof body === 'string' ? body : JSON.stringify(body));
  return p;
};
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const run = (...argv: string[]) => { const out: string[] = []; const code = runConnect(argv, l => out.push(l)); return { code, text: out.join('\n') }; };
const { command, args } = serverCommand();

describe('veto connect: writing an app\'s config', () => {
  it('adds a named entry, keeps the rest of the file, and doctor covers the app from then on', () => {
    const p = file('mcp.json', { theme: 'dark', mcpServers: { other: { command: 'x' } } });
    expect(run('My App', '--config', p).code).toBe(0);
    expect(read(p)).toEqual({ theme: 'dark', mcpServers: { other: { command: 'x' }, veto: { command, args, env: { VETO_CLIENT: 'my-app' } } } });
    expect(existsSync(`${p}.veto-bak`)).toBe(true);

    const spec = allHostSpecs().find(s => s.id === 'my-app')!;
    const report = inspectHost(spec, { env: { PATH: '' } });
    expect(report).toMatchObject({ installed: { installed: true }, state: 'in-file', entry: { command, args } });
    const start = { client: 'some-sdk', label: 'my-app', client_version: null, platform: null, veto_version: '1', node_version: 'v24', sqlite_ok: true, exec_path: 'n', first_seen: '2026-01-01', last_seen: '2026-01-01', starts: 1 };
    expect(diagnoseHost(report, null, [start, { ...start, label: undefined }], null)).toMatchObject({ level: 'ok', starts: [{ label: 'my-app' }] });
    expect(parseContinueArgs(['x', '--as', 'my-app'])).toEqual({ id: 'x', as: 'my-app', json: false });

    expect(run('my app', '--config', p).text).toContain('already set up');
    expect(getConfig().custom_apps).toHaveLength(1);
    setConfig({ billing_mode: 'api' }); // another setting being saved must not drop the list
    expect(run('--list').text).toContain(p);
  });

  it('matches the shape already in the file', () => {
    const veto = { command, args, env: { VETO_CLIENT: 'a' } };
    const list = { type: 'local', command: [command, ...args], environment: { VETO_CLIENT: 'a' } };
    const cases: Array<[string, unknown, (d: any) => unknown, unknown]> = [
      ['a.json', undefined, d => d.mcpServers.veto, veto],
      ['b.json', '', d => d.mcpServers.veto, veto],
      ['c.json', { servers: { x: { command: 'y' } } }, d => d.servers.veto, { type: 'stdio', ...veto }],
      ['d.json', { mcp: { servers: { x: { command: 'y' } } } }, d => d.mcp.servers.veto, { type: 'stdio', ...veto }],
      ['e.json', { mcp: { servers: { x: { command: ['y'] } } } }, d => d.mcp.servers.veto, list],
      ['f.json', { mcp: { x: { type: 'local', command: ['y'] } } }, d => d.mcp.veto, list],
      ['opencode.json', { model: 'm' }, d => d.mcp.veto, list],
    ];
    for (const [name, body, pick, want] of cases) {
      const p = file(name, body);
      expect(connectApp({ name: 'a', config: p }), name).toMatchObject({ outcome: { via: 'file' } });
      expect(pick(read(p)), name).toEqual(want);
    }
    const toml = file('conf.toml', 'model = "x"\n');
    connectApp({ name: 'a', config: toml });
    expect(readFileSync(toml, 'utf8')).toMatch(/^model = "x"\n\n\[mcp_servers\.veto\]\n[\s\S]*env = \{ VETO_CLIENT = 'a' \}/);
  });

  it('asks rather than guesses, and changes nothing when it does', () => {
    for (const [name, body, message] of [
      ['odd.json', { servers: { web: { port: 1 } }, mcp: { on: true } }, /--key/],
      ['bad.json', '{ nope', /not valid JSON/],
      ['c.yaml', 'a: 1', /YAML/],
    ] as const) {
      const p = file(name, body);
      const text = readFileSync(p, 'utf8');
      expect(connectApp({ name: 'a', config: p })).toEqual({ error: expect.stringMatching(message) });
      expect(readFileSync(p, 'utf8')).toBe(text);
    }
    expect(connectApp({ name: 'a', config: join(root, 'no-such-folder', 'x.json') })).toEqual({ error: expect.stringContaining('does not exist') });
    expect(connectApp({ name: 'Codex', config: file('z.json') })).toEqual({ error: expect.stringContaining('veto init') });
    expect(connectApp({ name: '!!!', config: file('z.json') })).toEqual({ error: expect.stringContaining('name') });
    expect(connectApp({ name: 'a', config: file('z.json'), key: '__proto__ x' })).toEqual({ error: expect.stringContaining('--key') });
    expect(getConfig().custom_apps).toBeUndefined();

    const odd = join(root, 'odd.json');
    expect(run('a', '--config', odd, '--key=tools.mcp').code).toBe(0);
    expect(read(odd).tools.mcp.veto.command).toBe(command);
  });

  it('gives the entry to paste for a file with comments', () => {
    const p = file('c.json', '{ // mine\n "mcpServers": {} }');
    const r = run('a', '--config', p);
    expect(r.code).toBe(1);
    expect(r.text).toContain('"VETO_CLIENT": "a"');
    expect(readFileSync(p, 'utf8')).toContain('// mine');
  });

  it('removes only its own entry', () => {
    const p = file('mcp.json', { a: 1, mcpServers: { other: { command: 'x' } } });
    connectApp({ name: 'a', config: p });
    expect(disconnectApp('A')).toMatchObject({ state: 'removed' });
    expect(read(p)).toEqual({ a: 1, mcpServers: { other: { command: 'x' } } });
    expect(getConfig().custom_apps).toEqual([]);
    expect(run('--remove', 'a').code).toBe(1);
  });

  it('ignores damaged records instead of failing init and doctor', () => {
    mkdirSync(join(root, 'veto'));
    writeFileSync(process.env.VETO_CONFIG_PATH!, JSON.stringify({ custom_apps: [null, 3, { id: 'x' }, { id: 'y', name: 'Y', path: 'p', key: 'k', style: 'zzz', format: 'json' }] }));
    expect(getConfig().custom_apps).toEqual([]);
    writeFileSync(process.env.VETO_CONFIG_PATH!, JSON.stringify({ custom_apps: 'no' }));
    expect(allHostSpecs().length).toBeGreaterThan(5);
  });
});

describe('veto connect: what to paste', () => {
  it('shows the entry in every shape, labelled with the app', () => {
    const r = run('goose');
    expect(r.code).toBe(0);
    for (const s of snippets('goose')) { expect(r.text).toContain(s.title); expect(s.text).toContain('goose'); }
    for (const s of snippets('x').filter(s => s.text.startsWith('{'))) expect(() => JSON.parse(s.text)).not.toThrow();
    expect(run('cline').text).toContain('veto init');
    expect(getConfig().custom_apps).toBeUndefined();
  });

  it('parses its options', () => {
    expect(parseConnectArgs(['my', 'app', '--config=C:/a b.json'])).toMatchObject({ name: 'my app', config: 'C:/a b.json' });
    for (const bad of [['--config', 'x'], ['a', '--config'], ['a', '--key', 'k'], ['a', '--config', '--key'], ['--wat']]) expect(parseConnectArgs(bad).error, bad.join(' ')).toBeTruthy();
    expect(run('--wat').code).toBe(1);
    expect(detectShape(join(root, 'none.json'))).toEqual({ key: 'mcpServers', style: 'standard' });
  });
});
