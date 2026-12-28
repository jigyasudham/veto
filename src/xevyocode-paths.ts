// Where xevyocode (Xevyo's fork of OpenCode 2) keeps its files. It resolves them
// the XDG way on every system, Windows included, and still honours OpenCode's
// own override variables (read from its 1.0.3 bundle, 2026-12-29).

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const set = (v: string | undefined): string | null => v?.trim() || null;

export function xevyocodeConfigDir(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  return set(env.OPENCODE_CONFIG_DIR) ?? join(set(env.XDG_CONFIG_HOME) ?? join(home, '.config'), 'xevyocode');
}

export function xevyocodeDataDir(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  return join(set(env.XDG_DATA_HOME) ?? join(home, '.local', 'share'), 'xevyocode');
}

/** The database every chat is stored in. */
export function xevyocodeDbPath(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  return resolve(xevyocodeDataDir(home, env), set(env.OPENCODE_DB) ?? 'xevyocode.db');
}

/**
 * The global config file. xevyocode reads both names, so an entry that is
 * already there stays where it is; otherwise the first file that exists, in the
 * order `xevyocode mcp add` itself uses.
 */
export function xevyocodeConfigPath(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): string {
  const files = ['xevyocode.json', 'xevyocode.jsonc'].map(f => join(xevyocodeConfigDir(home, env), f)).filter(f => existsSync(f));
  const withVeto = files.find(f => { try { return /"veto"\s*:/.test(readFileSync(f, 'utf8')); } catch { return false; } });
  return withVeto ?? files[0] ?? join(xevyocodeConfigDir(home, env), 'xevyocode.json');
}
