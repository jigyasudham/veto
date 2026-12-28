// `veto connect` — use Veto in any app that can run an MCP server over stdio.
//
// `veto init` knows a fixed list of apps. Everything else that speaks MCP can run
// Veto just as well; what it lacks is someone to write the config entry. This
// prints that entry in the shapes apps use, or writes it into a file the user
// names. An app added that way is remembered in ~/.veto/config.json, so
// `veto init` and `veto doctor` cover it from then on.
//
// What it cannot give an app is chat capture: that needs a reader for the app's
// own chat format. Saved sessions, memory and every tool work without it.
//
// The entry carries VETO_CLIENT, the app's name, so its sessions are labelled
// with it instead of being taken for another app's (see host.ts).
//
// Mechanical tier: reads and writes the files the user names. No LLM, no network.

import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, extname, resolve } from 'node:path';
import { getConfig, setConfig, type CustomApp } from '../memory/config.js';
import { clientSlug } from '../host.js';
import { hostSpecs, serverCommand, serverEntry, type EntryStyle, type HostSpec } from './hosts.js';
import { isDict, readJsonConfig, removeServerEntry, serversAt } from './json-config.js';
import { registerHost, type RegisterOutcome } from './register.js';

// ─── The apps already added ──────────────────────────────────────────────────

export function customHostSpec(app: CustomApp): HostSpec {
  return {
    id: app.id,
    name: app.name,
    binaries: [],
    ownDirs: [app.path], // there as long as the config file is
    config: { path: app.path, key: app.key, format: app.format, style: app.style, client: app.id },
  };
}

/** Every app Veto registers with: the built-in list, then the user's own. */
export function allHostSpecs(): HostSpec[] {
  const builtIn = hostSpecs();
  const taken = new Set<string>(builtIn.map(s => s.id));
  return [...builtIn, ...(getConfig().custom_apps ?? []).filter(a => !taken.has(a.id)).map(customHostSpec)];
}

// ─── What to paste ───────────────────────────────────────────────────────────

export type Snippet = { title: string; text: string };

/** The same entry in each shape an MCP app is known to read. */
export function snippets(client: string): Snippet[] {
  const { command, args } = serverCommand();
  const json = (key: string, style: EntryStyle = 'standard') => JSON.stringify(
    key.split('.').reduceRight<unknown>((inner, part) => ({ [part]: inner }), { veto: serverEntry({ key, style, client }) }), null, 2);
  const quoted = args.map(a => `"${a}"`).join(', ');
  return [
    { title: 'Most apps (JSON, "mcpServers")', text: json('mcpServers') },
    { title: 'VS Code and apps built on it (mcp.json, "servers")', text: json('servers') },
    { title: 'OpenCode 1 (opencode.json, "mcp")', text: json('mcp', 'opencode') },
    { title: 'OpenCode 2 and its forks ("mcp.servers")', text: json('mcp.servers', 'opencode') },
    { title: 'TOML', text: `[mcp_servers.veto]\ncommand = "${command}"\nargs = [${quoted}]\nenv = { VETO_CLIENT = "${client}" }` },
    { title: 'YAML', text: `mcpServers:\n  veto:\n    command: ${command}\n    args: [${quoted}]\n    env:\n      VETO_CLIENT: ${client}` },
    { title: 'An app with a form, or its own "mcp add" command', text: `transport:   stdio\ncommand:     ${command}\narguments:   ${args.join(' ')}\nenvironment: VETO_CLIENT=${client}` },
  ];
}

// ─── Which shape a file uses ─────────────────────────────────────────────────

type Shape = { key: string; style: EntryStyle };

/** Read the shape off the servers already in the file; null when nothing there says. */
export function detectShape(path: string): Shape | null {
  if (/^opencode\.jsonc?$/i.test(basename(path))) {
    const read = readJsonConfig(path);
    const v2 = read.state === 'ok' && serversAt(read.data, 'mcp.servers');
    return { key: v2 ? 'mcp.servers' : 'mcp', style: 'opencode' };
  }
  const read = readJsonConfig(path);
  if (read.state === 'missing' || read.state === 'empty') return { key: 'mcpServers', style: 'standard' };
  if (read.state !== 'ok') return null;
  for (const key of ['mcpServers', 'context_servers', 'mcp.servers', 'servers', 'mcp']) {
    const servers = serversAt(read.data, key);
    if (!servers) continue;
    const listCommand = Object.values(servers).some(s => isDict(s) && Array.isArray(s.command));
    // A bare `mcp` or `servers` object could be anything; trust it only when it holds servers.
    if (key === 'mcp' && !listCommand) continue;
    if (key === 'servers' && !Object.values(servers).some(s => isDict(s) && ('command' in s || 'url' in s))) continue;
    return { key, style: listCommand ? 'opencode' : 'standard' };
  }
  return Object.keys(read.data).length === 0 ? { key: 'mcpServers', style: 'standard' } : null;
}

// ─── Adding and removing ─────────────────────────────────────────────────────

export type ConnectResult = { error: string } | { app: CustomApp; outcome: RegisterOutcome };

export function connectApp(input: { name: string; config: string; key?: string; style?: string }): ConnectResult {
  const id = clientSlug(input.name);
  if (!id) return { error: 'Give the app a name with letters or digits in it, for example: veto connect my-app' };
  const known = hostSpecs().find(s => s.id === id);
  if (known) return { error: `Veto already supports ${known.name}. Run: veto init` };
  if (input.style && input.style !== 'standard' && input.style !== 'opencode') return { error: '--style must be standard or opencode' };
  if (input.key !== undefined && !/^[\w-]+(\.[\w-]+)*$/.test(input.key)) return { error: '--key must be a name such as mcpServers, or a dotted path such as mcp.servers' };

  const given = input.config.replace(/^~(?=$|[\\/])/, homedir());
  const path = resolve(given);
  // A folder that is not there is far more often a typo than a new app.
  if (!existsSync(dirname(path))) return { error: `The folder ${dirname(path)} does not exist. Open the app once so it creates it, or check the path.` };
  const owner = hostSpecs().find(s => s.config && resolve(s.config.path) === path);
  if (owner) return { error: `${path} belongs to ${owner.name}, which Veto already supports. Run: veto init` };

  const ext = extname(path).toLowerCase();
  let app: CustomApp;
  if (ext === '.toml') {
    app = { id, name: input.name.trim(), path, key: 'mcp_servers', style: 'standard', format: 'toml' };
  } else if (ext === '.yaml' || ext === '.yml') {
    return { error: `Veto does not write YAML files. Run "veto connect ${id}" and paste the YAML entry it shows into ${path}.` };
  } else {
    const shape: Shape | null = input.key
      ? { key: input.key, style: (input.style as EntryStyle | undefined) ?? (/^mcp(\.servers)?$/.test(input.key) ? detectShape(path)?.style ?? 'standard' : 'standard') }
      : detectShape(path);
    if (!shape) {
      return { error: readJsonConfig(path).state === 'invalid'
        ? `${path} is not valid JSON, so Veto left it alone.`
        : `Veto could not tell where ${path} keeps its MCP servers. Name the setting with --key, for example: --key mcpServers` };
    }
    app = { id, name: input.name.trim(), path, key: shape.key, style: (input.style as EntryStyle | undefined) ?? shape.style, format: 'json' };
  }

  const outcome = registerHost(customHostSpec(app), { installed: true, via: 'dir', binary: null });
  // Remembered even when the entry has to be pasted by hand: doctor then checks it was.
  setConfig({ custom_apps: [...(getConfig().custom_apps ?? []).filter(a => a.id !== id), app] });
  return { app, outcome };
}

export type DisconnectResult = { state: 'unknown' } | { state: 'removed' | 'absent' | 'manual'; app: CustomApp };

export function disconnectApp(name: string): DisconnectResult {
  const apps = getConfig().custom_apps ?? [];
  const app = apps.find(a => a.id === clientSlug(name));
  if (!app) return { state: 'unknown' };
  const state = app.format === 'toml' ? 'manual' : removeServerEntry(app.path, app.key);
  setConfig({ custom_apps: apps.filter(a => a.id !== app.id) });
  return { state, app };
}

// ─── The command ─────────────────────────────────────────────────────────────

export const CONNECT_USAGE = [
  'veto connect [name]                    show the entry to paste into any MCP app',
  'veto connect <name> --config <file>    add Veto to that app\'s config file',
  '                    [--key <setting>] [--style standard|opencode]',
  'veto connect --list                    apps you have added',
  'veto connect --remove <name>           take Veto out again',
];

export type ConnectArgs = { name?: string; config?: string; key?: string; style?: string; list: boolean; remove?: string; help: boolean; error?: string };

export function parseConnectArgs(argv: string[]): ConnectArgs {
  const out: ConnectArgs = { list: false, help: false };
  const words: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].startsWith('--') ? splitFlag(argv[i]) : [null, null];
    if (flag === null) { words.push(argv[i]); continue; }
    if (flag === '--list') { out.list = true; continue; }
    if (flag === '--help') { out.help = true; continue; }
    if (flag !== '--config' && flag !== '--key' && flag !== '--style' && flag !== '--remove') { out.error = `Unknown option ${flag}`; continue; }
    const value = inline ?? argv[++i];
    if (!value || (inline === null && value.startsWith('--'))) { out.error = `${flag} needs a value`; continue; }
    out[flag.slice(2) as 'config' | 'key' | 'style' | 'remove'] = value;
  }
  if (words.length > 0) out.name = words.join(' ');
  if (!out.error && (out.key || out.style) && !out.config) out.error = '--key and --style go with --config';
  if (!out.error && out.config && !out.name) out.error = 'Name the app: veto connect <name> --config <file>';
  return out;
}

function splitFlag(arg: string): [string, string | null] {
  const eq = arg.indexOf('=');
  return eq === -1 ? [arg, null] : [arg.slice(0, eq), arg.slice(eq + 1)];
}

const indent = (text: string, by: string) => text.split('\n').map(l => by + l).join('\n');

/** Returns the exit code; `print` receives finished lines. */
export function runConnect(argv: string[], print: (line: string) => void): number {
  const args = parseConnectArgs(argv);
  if (args.error || args.help) {
    if (args.error) print(`  ${args.error}`);
    print(indent(['Usage:', ...CONNECT_USAGE].join('\n'), '  '));
    return args.error ? 1 : 0;
  }

  if (args.list) {
    const apps = getConfig().custom_apps ?? [];
    if (apps.length === 0) print('  No apps added yet. Add one with: veto connect <name> --config <file>');
    for (const a of apps) print(`  ${a.name}  ${a.path}`);
    return 0;
  }

  if (args.remove) {
    const r = disconnectApp(args.remove);
    if (r.state === 'unknown') { print(`  No app called "${args.remove}" was added with veto connect. See: veto connect --list`); return 1; }
    if (r.state === 'manual') print(`  ⚠ Veto no longer tracks ${r.app.name}, but could not safely edit ${r.app.path}. Delete the "veto" entry there by hand.`);
    else print(`  ✓ ${r.app.name} removed${r.state === 'removed' ? ` (the veto entry is gone from ${r.app.path})` : ' (its file had no veto entry)'}`);
    return 0;
  }

  if (args.config) {
    const r = connectApp({ name: args.name!, config: args.config, key: args.key, style: args.style });
    if ('error' in r) { print(`  ${r.error}`); return 1; }
    const { app, outcome } = r;
    if (outcome.status === 'manual') {
      print(`  ⚠ ${app.name} — ${outcome.detail}`);
      for (const line of outcome.instructions) print(indent(line, '    '));
      return 1;
    }
    print(`  ✓ ${app.name} — ${outcome.status === 'already' ? 'already set up in' : 'added Veto to'} ${app.path}`);
    if ('backup' in outcome && outcome.backup) print(`    previous file kept as ${outcome.backup}`);
    print(`  Fully restart ${app.name}, ask it to call veto_status, then run: veto doctor`);
    return 0;
  }

  const client = clientSlug(args.name) ?? 'my-app';
  const known = hostSpecs().find(s => s.id === client);
  if (known) { print(`  Veto already supports ${known.name}. Run: veto init`); return 0; }
  print(`  Add Veto to ${args.name ?? 'any app'} that runs MCP servers over stdio. Use the shape its docs show:`);
  for (const s of snippets(client)) { print(''); print(`  ${s.title}`); print(indent(s.text, '    ')); }
  print('');
  if (!args.name) print('  VETO_CLIENT is the name its sessions are saved under: replace my-app with the app\'s name.');
  print(`  Or let Veto write it: veto connect ${args.name ? client : '<name>'} --config <the app's MCP config file>`);
  print('  Everything works there except chat capture, which needs support for each app\'s own chat format.');
  return 0;
}
