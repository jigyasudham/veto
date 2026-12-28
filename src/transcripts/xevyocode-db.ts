// Reading chats out of xevyocode's database.
//
// Every other app writes a file per chat, which capture copies byte for byte.
// xevyocode keeps all chats, for every project, in one SQLite database, so there
// is no per-chat file to copy. Instead one chat's rows are written out as JSONL:
// a session line, then each message row in order with its stored JSON unchanged.
// That text is the archive's original; the same rows always give the same bytes,
// so an unchanged chat is still recognised as unchanged.
//
// The database is opened read-only and closed again at once. It belongs to a
// running app: Veto never writes to it, and any error means "nothing found".

import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const _require = createRequire(import.meta.url);

type Db = import('node:sqlite').DatabaseSync;

function withDb<T>(path: string, read: (db: Db) => T): T {
  const { DatabaseSync } = _require('node:sqlite') as typeof import('node:sqlite');
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 500');
    return read(db);
  } finally {
    db.close();
  }
}

export type XevyocodeSession = { id: string; directory: string | null; updatedMs: number };

/** Newest first. A subagent's chat belongs to the one that started it, and a chat nobody has typed in has nothing to recall. */
export function listXevyocodeSessions(path: string, limit: number): XevyocodeSession[] {
  if (!existsSync(path)) return [];
  return withDb(path, db => (db.prepare(
    `SELECT s.id AS id, s.directory AS directory, s.time_updated AS updated FROM session_v2 s
      WHERE s.parent_id IS NULL
        AND EXISTS (SELECT 1 FROM session_message m WHERE m.session_id = s.id AND m.type = 'user')
      ORDER BY s.time_updated DESC LIMIT ?`,
  ).all(limit) as Array<{ id: string; directory: string | null; updated: number }>)
    .map(r => ({ id: r.id, directory: r.directory || null, updatedMs: Number(r.updated) })));
}

export type XevyocodeExport = { state: 'ok'; bytes: Buffer } | { state: 'missing' } | { state: 'too_large'; size: number };

export function exportXevyocodeSession(path: string, sessionId: string, maxBytes: number): XevyocodeExport {
  if (!existsSync(path)) return { state: 'missing' };
  return withDb(path, db => {
    const s = db.prepare('SELECT id, directory, title, version, time_created FROM session_v2 WHERE id = ?').get(sessionId) as Record<string, unknown> | undefined;
    if (!s) return { state: 'missing' };
    const size = Number((db.prepare('SELECT COALESCE(SUM(LENGTH(CAST(data AS BLOB))), 0) AS n FROM session_message WHERE session_id = ?').get(sessionId) as { n: number }).n);
    if (size > maxBytes) return { state: 'too_large', size };
    const lines = [JSON.stringify({ type: 'session', ...s })];
    const rows = db.prepare('SELECT id, type, seq, data FROM session_message WHERE session_id = ? ORDER BY seq').all(sessionId) as Array<{ id: string; type: string; seq: number; data: string }>;
    for (const r of rows) {
      let data: unknown = r.data;
      try { data = JSON.parse(r.data); } catch { /* keep the text as it is */ }
      lines.push(JSON.stringify({ type: r.type, id: r.id, seq: Number(r.seq), data }));
    }
    return { state: 'ok', bytes: Buffer.from(lines.join('\n') + '\n', 'utf8') };
  });
}
