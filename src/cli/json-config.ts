// Reading and merging a host's JSON config without ever damaging it.
//
// Three shapes of file broke the old writer, each silently:
//   • 0 bytes. Antigravity creates ~/.gemini/config/mcp_config.json empty.
//     JSON.parse('') throws, the writer reported "config unreadable, skipped",
//     and the one file the host actually reads never got a Veto entry.
//   • Comments. Zed's settings.json is JSONC and ships with `//` comments, so it
//     was always "unreadable" too — and writing it back through JSON.stringify
//     would delete every comment the user wrote. Veto reads such a file (to
//     report on it) but will not rewrite it; the user gets the exact snippet.
//   • Invalid JSON. Left alone, as before, but now reported as what it is.
// Every write keeps a one-deep backup (`<file>.veto-bak`) of what was there.

import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type ConfigRead =
  | { state: 'missing' }
  | { state: 'empty' }
  | { state: 'ok'; data: Record<string, unknown>; hasComments: false }
  | { state: 'ok'; data: Record<string, unknown>; hasComments: true }
  | { state: 'invalid'; error: string };

/**
 * Strip `//` and `/* *\/` comments and trailing commas outside strings, so a
 * JSONC file can be read. Used for reading only.
 */
export function stripJsonComments(text: string): { json: string; hadComments: boolean } {
  let out = '';
  let hadComments = false;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === '\\') { out += next ?? ''; i++; continue; }
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; continue; }
    if (ch === ',') {
      // A trailing comma (JSONC allows one before } or ]; JSON.parse does not).
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === '}' || text[j] === ']') { hadComments = true; continue; }
    }
    if (ch === '/' && next === '/') {
      hadComments = true;
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (ch === '/' && next === '*') {
      hadComments = true;
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return { json: out, hadComments };
}

export function readJsonConfig(path: string): ConfigRead {
  if (!existsSync(path)) return { state: 'missing' };
  let text: string;
  try { text = readFileSync(path, 'utf8'); } catch (err) { return { state: 'invalid', error: err instanceof Error ? err.message : String(err) }; }
  if (text.replace(/^﻿/, '').trim() === '') return { state: 'empty' };
  const { json, hadComments } = stripJsonComments(text.replace(/^﻿/, ''));
  try {
    const data = JSON.parse(json) as unknown;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { state: 'invalid', error: 'top level is not an object' };
    return hadComments
      ? { state: 'ok', data: data as Record<string, unknown>, hasComments: true }
      : { state: 'ok', data: data as Record<string, unknown>, hasComments: false };
  } catch (err) {
    return { state: 'invalid', error: err instanceof Error ? err.message : String(err) };
  }
}

type Dict = Record<string, unknown>;
export const isDict = (v: unknown): v is Dict => !!v && typeof v === 'object' && !Array.isArray(v);

/** The object holding the servers. `key` may be a dotted path: some apps nest them under `mcp.servers`. */
export function serversAt(data: Dict, key: string): Dict | undefined {
  let at: unknown = data;
  for (const part of key.split('.')) at = isDict(at) ? at[part] : undefined;
  return isDict(at) ? at : undefined;
}

/** A copy of `data` with the object at `key` replaced; everything beside the path is kept. */
function withServers(data: Dict, key: string, servers: Dict): Dict {
  const [head, ...rest] = key.split('.');
  return { ...data, [head]: rest.length === 0 ? servers : withServers(isDict(data[head]) ? data[head] : {}, rest.join('.'), servers) };
}

/** The Veto entry as it sits in a config file, or undefined. */
export function vetoEntry(read: ConfigRead, key: string): unknown {
  return read.state === 'ok' ? serversAt(read.data, key)?.veto : undefined;
}

export type MergeResult =
  | { result: 'created' | 'updated' | 'unchanged'; backup: string | null }
  /** `comments`: the file is fine, but rewriting it would delete the user's comments. */
  | { result: 'manual'; reason: string; snippet: string; comments?: boolean };

/**
 * Put `entry` under `key.veto`, keeping every other server and setting. Empty
 * or missing files start from `{}`. Files with comments or invalid JSON are not
 * touched: the caller gets a snippet to paste instead.
 */
/**
 * The entry to store: how to launch Veto, plus whatever else the user has set on
 * it (timeout, autoApprove, env, disabled …). Rewriting the whole entry used to
 * discard those on every `veto init`.
 */
function mergedEntry(current: unknown, entry: Record<string, unknown>, defaults: Record<string, unknown>): Record<string, unknown> {
  if (!current || typeof current !== 'object' || Array.isArray(current)) return { ...entry, ...defaults };
  const old = current as Record<string, unknown>;
  // `cline mcp add` nests the launch command under `transport`, and Cline reads
  // that in preference to a flat one, so it has to be updated where it is.
  const transport = old.transport;
  if (transport && typeof transport === 'object' && !Array.isArray(transport)) {
    const t = transport as Record<string, unknown>;
    return { ...old, transport: t.type === 'stdio' ? { ...t, ...entry } : { type: 'stdio', ...entry } };
  }
  // A remote server or Zed's nested command is a different shape; mixing the two would break it.
  // So would mixing `command: "npx"` with the list form `command: ["npx", …]`.
  if ('url' in old || isDict(old.command) || Array.isArray(old.command) !== Array.isArray(entry.command)) return { ...entry, ...defaults };
  const next: Record<string, unknown> = { ...old, ...entry };
  // Veto sets one variable of its own; the user's others stay.
  for (const k of ['env', 'environment']) if (isDict(old[k]) && isDict(entry[k])) next[k] = { ...old[k], ...entry[k] };
  return next;
}

export function mergeServerEntry(path: string, key: string, entry: Record<string, unknown>, defaults: Record<string, unknown> = {}): MergeResult {
  const read = readJsonConfig(path);
  const snippet = JSON.stringify(withServers({}, key, { veto: { ...entry, ...defaults } }), null, 2);
  if (read.state === 'invalid') return { result: 'manual', reason: `not valid JSON (${read.error})`, snippet };

  const data: Record<string, unknown> = read.state === 'ok' ? read.data : {};
  const servers = { ...serversAt(data, key) };
  const next = mergedEntry(servers.veto, entry, defaults);
  if (JSON.stringify(servers.veto) === JSON.stringify(next)) return { result: 'unchanged', backup: null };
  if (read.state === 'ok' && read.hasComments) return { result: 'manual', reason: 'it contains comments or trailing commas, which rewriting would delete', snippet, comments: true };
  const backup = writeConfig(path, withServers(data, key, { ...servers, veto: next }));
  return { result: read.state === 'ok' ? 'updated' : 'created', backup };
}

/** Take Veto out of a config file. `manual` when the file cannot be rewritten safely. */
export function removeServerEntry(path: string, key: string): 'removed' | 'absent' | 'manual' {
  const read = readJsonConfig(path);
  if (read.state === 'invalid') return 'manual';
  if (read.state !== 'ok' || vetoEntry(read, key) === undefined) return 'absent';
  if (read.hasComments) return 'manual';
  const { veto: _veto, ...others } = serversAt(read.data, key)!;
  writeConfig(path, withServers(read.data, key, others));
  return 'removed';
}

/** Returns the backup's path, or null when there was no file to back up. */
function writeConfig(path: string, data: Record<string, unknown>): string | null {
  mkdirSync(dirname(path), { recursive: true });
  let backup: string | null = null;
  if (existsSync(path)) {
    backup = `${path}.veto-bak`;
    copyFileSync(path, backup);
  }
  // Write-then-rename so a crash mid-write cannot leave the host a half file.
  const tmp = `${path}.veto-tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  renameSync(tmp, path);
  return backup;
}
