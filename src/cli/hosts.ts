// Every AI host Veto registers with, in one table.
//
// Before 3.7.0 each host's config path was written out three times — once for
// `veto init`, once for `veto doctor`, once for `veto_platform_setup` — and all
// three still named the file Antigravity stopped reading when it moved its
// global MCP config to ~/.gemini/config/mcp_config.json. `init` kept writing the
// old file, `doctor` kept finding Veto in it and printed a green tick, and every
// Antigravity session since that host update started with no Veto tools at all.
//
// So the rules here are:
//   • One entry per host, read by init, doctor and platform setup alike.
//   • Where a host has its own registration CLI (claude, codex, agy), use it:
//     the host decides where its config lives, so a move on its side cannot
//     strand Veto in a file nobody reads.
//   • "Registered" is whatever the HOST reports (`<cli> mcp list`), not "a file
//     Veto wrote contains a veto key". A file is only the fallback when the
//     host's CLI is not on PATH, and doctor says which one it used.
//   • "Installed" means the host's binary is on PATH or its own app directory
//     exists — never a directory another host also creates (~/.gemini is made
//     by Antigravity too, which is how a machine without Gemini CLI was told
//     Gemini CLI was "registered").

import { existsSync, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { homedir } from 'node:os';
import { clineDataDir, clineDir, clineMcpSettingsPath } from '../cline-paths.js';
import { xevyocodeConfigDir, xevyocodeConfigPath, xevyocodeDataDir } from '../xevyocode-paths.js';

export type BuiltInHostId = 'claude' | 'codex' | 'antigravity' | 'gemini' | 'cline' | 'xevyocode' | 'cursor' | 'windsurf' | 'zed';
/** A built-in host, or the id of an app added with `veto connect`. */
export type HostId = BuiltInHostId | (string & {});

/**
 * How an app writes one MCP server:
 *   standard   { "command": "npx", "args": [ … ], "env": { … } }
 *   opencode   { "type": "local", "command": ["npx", … ], "environment": { … } }
 */
export type EntryStyle = 'standard' | 'opencode';

export type HostSpec = {
  id: HostId;
  name: string;
  /** Executables whose presence on PATH means the host is installed. */
  binaries: string[];
  /**
   * Directories that belong to this host alone. Used for GUI apps that put no
   * binary on PATH. Must never be a directory another host also creates.
   */
  ownDirs: string[];
  /** The host's own registration CLI, when it has one. */
  cli?: {
    bin: string;
    add: (command: string, args: string[]) => string[];
    list: string[];
  };
  /** The config file the host reads, used when its CLI is unavailable (and for reporting). */
  config?: {
    path: string;
    /** Where the servers are: `mcpServers`, `servers`, `context_servers`, or a dotted path such as `mcp.servers`. */
    key: string;
    format: 'json' | 'jsonc' | 'toml';
    style?: EntryStyle;
    /** VETO_CLIENT for this entry: set where the app's handshake does not say which app it is. */
    client?: string;
    /** The app's own command for a file whose comments Veto would delete by rewriting it. */
    addWithComments?: { bin: string; args: (command: string, args: string[]) => string[] };
    /** Settings a new entry starts with. Never applied to an entry that already exists. */
    defaults?: Record<string, unknown>;
  };
  /** Files Veto once wrote that this host no longer reads. Reported, never trusted. */
  legacyConfigs?: string[];
  /** Where Veto's fallback skill goes, for hosts that list skills to the model. */
  skillDirs?: string[];
};

export const SERVER_PACKAGE = '@jigyasudham/veto@latest';

/** The command every host is given. npx.cmd on Windows: hosts cannot resolve a bare `npx` there. */
export function serverCommand(platform: NodeJS.Platform = process.platform): { command: string; args: string[] } {
  return { command: platform === 'win32' ? 'npx.cmd' : 'npx', args: ['-y', '--package', SERVER_PACKAGE, 'veto-server'] };
}

export function hostSpecs(home: string = homedir(), platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): HostSpec[] {
  const appData = env.APPDATA ?? join(home, 'AppData', 'Roaming');
  const zedDir = platform === 'win32' ? join(appData, 'Zed') : join(home, '.config', 'zed');
  const codexHome = env.CODEX_HOME ?? join(home, '.codex');
  return [
    {
      id: 'claude',
      name: 'Claude Code',
      binaries: ['claude'],
      ownDirs: [join(home, '.claude')],
      cli: {
        bin: 'claude',
        add: (command, args) => ['mcp', 'add', 'veto', '-s', 'user', '--', command, ...args],
        list: ['mcp', 'list'],
      },
      skillDirs: [join(home, '.claude', 'skills')],
    },
    {
      id: 'codex',
      name: 'Codex CLI',
      binaries: ['codex'],
      ownDirs: [codexHome],
      cli: {
        bin: 'codex',
        add: (command, args) => ['mcp', 'add', 'veto', '--', command, ...args],
        list: ['mcp', 'list'],
      },
      config: { path: join(codexHome, 'config.toml'), key: 'mcpServers', format: 'toml' },
      skillDirs: [join(codexHome, 'skills')],
    },
    {
      id: 'antigravity',
      name: 'Antigravity',
      binaries: ['agy'],
      ownDirs: [join(home, '.gemini', 'antigravity-cli'), join(home, '.gemini', 'antigravity')],
      cli: {
        bin: 'agy',
        add: (command, args) => ['mcp', 'add', 'veto', '--', command, ...args],
        list: ['mcp', 'list'],
      },
      // Verified 2026-09-26 against agy's own `mcp list` with a scratch home:
      // only this file is read; the antigravity-cli copy is ignored.
      config: { path: join(home, '.gemini', 'config', 'mcp_config.json'), key: 'mcpServers', format: 'json' },
      legacyConfigs: [join(home, '.gemini', 'antigravity-cli', 'mcp_config.json')],
      // Antigravity's global customization root is ~/.gemini/config/ (its own
      // guide says so). Verified 2026-09-26: a skill in ~/.gemini/skills was
      // never listed to the model; the same file in ~/.gemini/config/skills was
      // read, and the model ran `veto continue` as the skill says.
      skillDirs: [join(home, '.gemini', 'config', 'skills')],
    },
    {
      id: 'gemini',
      name: 'Gemini CLI',
      binaries: ['gemini'],
      ownDirs: [],
      config: { path: join(home, '.gemini', 'settings.json'), key: 'mcpServers', format: 'json' },
      skillDirs: [join(home, '.gemini', 'skills')],
    },
    {
      id: 'cline',
      name: 'Cline',
      binaries: ['cline'],
      // data/, not ~/.cline itself: skill installers create ~/.cline/skills on
      // machines that never had Cline.
      ownDirs: [clineDataDir(home, env)],
      // No `cli` on purpose. Cline has `cline mcp add`, but it replaces the whole
      // entry: run over an existing one it dropped the user's timeout and
      // autoApprove (seen with 3.0.77, 2026-12-24). The CLI, the VS Code extension
      // and the JetBrains plugin all read this one file, so Veto merges into it.
      //
      // timeout is in seconds. Cline's CLI otherwise allows a server 10 s to
      // start, which npx can exceed the first time it fetches a new release; 60 is
      // already Cline's limit for a tool call, so nothing else changes.
      config: { path: clineMcpSettingsPath(home, env), key: 'mcpServers', format: 'json', defaults: { timeout: 60 } },
      skillDirs: [join(clineDir(home, env), 'skills')],
    },
    {
      id: 'xevyocode',
      name: 'xevyocode',
      binaries: ['xevyocode', 'xevyo'],
      ownDirs: [xevyocodeConfigDir(home, env), xevyocodeDataDir(home, env)],
      // No `cli`: `xevyocode mcp add` replaces the whole entry, dropping the
      // user's timeout or `disabled`, and `mcp list` leaves a background server
      // running, which doctor must not do (both seen with 1.0.3, 2026-12-29).
      // `mcp add` does keep comments, so it is used for a file that has them.
      //
      // startup is in milliseconds. The default is 30 s, which npx can exceed the
      // first time it fetches a new release.
      config: {
        path: xevyocodeConfigPath(home, env), key: 'mcp.servers', format: 'jsonc', style: 'opencode', client: 'xevyocode',
        defaults: { timeout: { startup: 60_000 } },
        addWithComments: {
          bin: 'xevyocode',
          args: (command, args) => ['mcp', 'add', 'veto', '--global', '--env', 'VETO_CLIENT=xevyocode', '--', command, ...args],
        },
      },
      skillDirs: [join(xevyocodeConfigDir(home, env), 'skills')],
    },
    {
      id: 'cursor',
      name: 'Cursor',
      binaries: ['cursor'],
      ownDirs: [join(home, '.cursor')],
      config: { path: join(home, '.cursor', 'mcp.json'), key: 'mcpServers', format: 'json' },
    },
    {
      id: 'windsurf',
      name: 'Windsurf',
      binaries: ['windsurf'],
      ownDirs: [join(home, '.codeium', 'windsurf')],
      config: { path: join(home, '.codeium', 'windsurf', 'mcp_config.json'), key: 'mcpServers', format: 'json' },
    },
    {
      id: 'zed',
      name: 'Zed',
      binaries: ['zed'],
      ownDirs: [zedDir],
      // Zed's settings file allows comments; see json-config.ts for why Veto will not rewrite one that has them.
      config: { path: join(zedDir, 'settings.json'), key: 'context_servers', format: 'jsonc' },
    },
  ];
}

/** One server entry in the shape this app reads. */
export function serverEntry(config: Pick<NonNullable<HostSpec['config']>, 'key' | 'style' | 'client'>): Record<string, unknown> {
  const { command, args } = serverCommand();
  const env = config.client ? { VETO_CLIENT: config.client } : null;
  if (config.style === 'opencode') return { type: 'local', command: [command, ...args], ...(env ? { environment: env } : {}) };
  // VS Code's shape (`servers`, or `mcp.servers` in its settings) names the transport.
  const typed = config.key === 'servers' || config.key.endsWith('.servers');
  return { ...(typed ? { type: 'stdio' } : {}), command, args, ...(env ? { env } : {}) };
}

/**
 * Find an executable on PATH without spawning anything (no console window on
 * Windows, no shell). Honours PATHEXT, so `claude` finds `claude.cmd`.
 */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const dirs = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : delimiter).filter(Boolean);
  const exts = platform === 'win32'
    ? ['', ...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(e => e.toLowerCase())]
    : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, name + ext);
      try { if (statSync(candidate).isFile()) return candidate; } catch { /* not here */ }
    }
  }
  return null;
}

export type Installed = { installed: boolean; via: 'path' | 'dir' | null; binary: string | null };

export function detectHost(spec: HostSpec, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): Installed {
  for (const b of spec.binaries) {
    const found = findOnPath(b, env, platform);
    if (found) return { installed: true, via: 'path', binary: found };
  }
  if (spec.ownDirs.some(d => existsSync(d))) return { installed: true, via: 'dir', binary: null };
  return { installed: false, via: null, binary: null };
}

// ─── Reading what the host itself reports ────────────────────────────────────

/** What a host's own `mcp list` says about Veto. */
export type ListedState = 'connected' | 'failed' | 'enabled' | 'disabled' | 'listed' | 'absent';

/**
 * Parse `<host> mcp list` output for the `veto` entry — and only that entry:
 * a `veto-dev` or `my-veto-fork` server must not count as Veto.
 *
 *   claude:       `veto: npx.cmd -y … veto-server - ✔ Connected` (or `✗ Failed to connect`)
 *   codex:        a table; `veto  npx.cmd  -y …  -  -  enabled  Unsupported`
 *   antigravity:  a table; `veto  stdio  enabled  npx.cmd -y …`
 */
export function parseMcpList(output: string): ListedState {
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!/^veto(?::|\s)/.test(line)) continue;
    if (/[✔✓]\s*connected/i.test(line)) return 'connected';
    if (/[✗✘x]\s*failed|failed to connect|disconnected/i.test(line)) return 'failed';
    if (/\bdisabled\b/i.test(line)) return 'disabled';
    if (/\benabled\b/i.test(line)) return 'enabled';
    return 'listed';
  }
  return 'absent';
}

/** Is a server entry, as a host stores it, switched off? */
export function entryDisabled(entry: unknown): boolean {
  if (!entry || typeof entry !== 'object') return false;
  const e = entry as Record<string, unknown>;
  return e.disabled === true || e.enabled === false;
}
