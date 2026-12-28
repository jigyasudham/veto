import { afterAll, describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdirSync, rmSync } from 'node:fs';

// xevyocode keeps every chat in one database. The tables and message shapes here
// are the ones xevyocode 1.0.3 wrote for chats recorded on 2026-12-29, cut down
// to the columns that exist for every row.
const ROOT = join(tmpdir(), `veto-xevyo-${Date.now()}-${process.pid}`);
const DATA = join(ROOT, 'data', 'xevyocode');
mkdirSync(DATA, { recursive: true });
process.env.VETO_CONFIG_PATH = join(ROOT, 'config.json');
process.env.VETO_TRANSCRIPTS_DIR = join(ROOT, 'store');
process.env.XDG_DATA_HOME = join(ROOT, 'data');
delete process.env.OPENCODE_DB;

const { discoverXevyocodeSessions } = await import('../../src/transcripts/discover.js');
const { xevyocodeDbPath } = await import('../../src/xevyocode-paths.js');
const { exportXevyocodeSession, listXevyocodeSessions } = await import('../../src/transcripts/xevyocode-db.js');
const { parseXevyocodeTranscript } = await import('../../src/transcripts/adapters/xevyocode.js');
const { enableCapture } = await import('../../src/transcripts/config.js');
const { captureOnSave } = await import('../../src/transcripts/on-save.js');
const { recallQuery, recallExpand } = await import('../../src/transcripts/recall.js');
const { getArchive } = await import('../../src/transcripts/archive.js');
const { getEvents } = await import('../../src/transcripts/ingest.js');
const { resetTranscriptsDb } = await import('../../src/transcripts/store.js');

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
const PATH = join(DATA, 'xevyocode.db');
const db = new DatabaseSync(PATH);
db.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE session_v2 (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL, directory text NOT NULL, title text, version text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL);
  CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);`);

const T0 = Date.parse('2026-12-28T19:00:00Z');
let n = 0;
const session = (id: string, directory: string, updated: number, parent: string | null = null) =>
  db.prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, 'p', parent, 'slug', directory, 'Zebra title', '1.0.3', T0, T0 + updated);
const message = (sid: string, type: string, data: object | string) => {
  n++;
  db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(`msg_${n}`, sid, type, n * 3, T0 + n, T0 + n,
    typeof data === 'string' ? data : JSON.stringify({ time: { created: T0 + n * 1000 }, ...data }));
};
const tool = (name: string, input: object, state: object) => ({ type: 'tool', id: 'call_1', name, executed: false, state: { input, ...state } });
const SECRET = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
// Windows only: elsewhere a backslash is an ordinary character in a name.
const PROJECT = process.platform === 'win32' ? 'D:\\Zoo' : 'D:/Zoo';

session('ses_live', 'D:/Zoo', 50); // it stores forward slashes on Windows
message('ses_live', 'user', { text: 'Please finish the zebra migration', files: [] });
message('ses_live', 'assistant', { agent: 'build', content: [
  { type: 'reasoning', text: 'Check first.' },
  { type: 'text', text: 'Reading the file.' },
  tool('read', { path: 'src/zoo.ts' }, { status: 'completed', content: [{ type: 'text', text: 'export const answer = 42;' }] }),
  tool('shell', { command: 'npm test' }, { status: 'error', error: { type: 'x', message: 'exit code 1' } }),
  tool('edit', { path: 'b.ts' }, { status: 'running' }),
] });
message('ses_live', 'shell', { shellID: 's', command: 'git status', status: 'completed', output: { output: 'nothing to commit' } });
message('ses_live', 'compaction', { status: 'completed', summary: 'So far: zebras.' });
message('ses_live', 'assistant', { content: [{ type: 'text', text: `The zebra migration is finished with ${SECRET}.` }] });
message('ses_live', 'idle', { outcome: 'succeeded' });
message('ses_live', 'brand-new-type', { text: 'x' });
message('ses_live', 'user', 'not json');
session('ses_old', 'D:/Zoo', 10); message('ses_old', 'user', { text: 'older' });
session('ses_other', 'D:/Elsewhere', 90); message('ses_other', 'user', { text: 'other project' });
session('ses_child', 'D:/Zoo', 95, 'ses_live'); message('ses_child', 'user', { text: 'subagent' });
session('ses_empty', 'D:/Zoo', 99);

afterAll(() => { db.close(); resetTranscriptsDb(); rmSync(ROOT, { recursive: true, force: true }); });

describe('reading xevyocode chats', () => {
  it('lists real chats newest first, without subagents or empty ones, while the app has the database open', () => {
    expect(xevyocodeDbPath()).toBe(PATH);
    expect(discoverXevyocodeSessions().map(s => [s.sourceSessionId, s.projectDir])).toEqual([['ses_other', 'D:/Elsewhere'], ['ses_live', 'D:/Zoo'], ['ses_old', 'D:/Zoo']]);
    expect(discoverXevyocodeSessions(1)).toHaveLength(1);
    expect(listXevyocodeSessions(join(ROOT, 'none.db'), 5)).toEqual([]);
  });

  it('maps every stored message, dropping none', () => {
    const out = exportXevyocodeSession(PATH, 'ses_live', 1e9);
    if (out.state !== 'ok') throw new Error(out.state);
    const { events, sessionIds, secretsRedacted } = parseXevyocodeTranscript(out.bytes);
    expect([...sessionIds]).toEqual(['ses_live']);
    expect(events.map(e => [e.kind, e.toolName])).toEqual([
      ['meta', null], ['user_message', null],
      ['reasoning', null], ['assistant_message', null],
      ['tool_call', 'read'], ['tool_result', 'read'], ['tool_call', 'shell'], ['tool_result', 'shell'], ['tool_call', 'edit'],
      ['tool_call', 'shell'], ['tool_result', 'shell'],
      ['meta', null], ['assistant_message', null], ['meta', null], ['unknown', null], ['user_message', null],
    ]);
    expect(events[1]).toMatchObject({ role: 'user', eventUuid: 'msg_1', tsUtc: '2026-12-28T19:00:01.000Z' });
    expect(events[4].text).toContain('src/zoo.ts');
    expect(events[7].text).toBe('exit code 1');
    expect(events[10].text).toBe('nothing to commit');
    expect(secretsRedacted).toBe(1);
    expect(JSON.stringify(events)).not.toContain(SECRET);
    for (const e of events) expect(() => JSON.parse(out.bytes.toString('utf8', e.rawOffset, e.rawOffset + e.rawLength))).not.toThrow();
  });

  it('gives the same bytes for the same chat, and refuses a monster', () => {
    const a = exportXevyocodeSession(PATH, 'ses_live', 1e9), b = exportXevyocodeSession(PATH, 'ses_live', 1e9);
    expect(a).toEqual(b);
    expect(exportXevyocodeSession(PATH, 'ses_live', 10)).toMatchObject({ state: 'too_large' });
    expect(exportXevyocodeSession(PATH, 'nope', 10)).toEqual({ state: 'missing' });
  });
});

describe('from a save to recall', () => {
  it('archives the chat of this project, finds it, and expands it masked', async () => {
    enableCapture();
    expect(await captureOnSave({ projectDir: PROJECT, vetoSessionId: 'v1', platform: 'xevyocode' })).toMatchObject({ status: 'archived', source: 'xevyocode', events: 16 });
    const archive = getArchive('ses_live', 'xevyocode')!;
    expect(archive.source_format_hint).toBe('xevyocode-db-export-jsonl');
    expect(await captureOnSave({ projectDir: PROJECT, platform: 'xevyocode' })).toMatchObject({ status: 'unchanged' });

    const found = await recallQuery({ query: 'zebra migration', projectDir: PROJECT });
    expect(JSON.stringify(found)).toContain('zebra migration');
    const event = getEvents(archive.id).find(e => e.text?.includes('is finished'))!;
    const expanded = JSON.stringify(recallExpand({ projectDir: PROJECT, eventId: event.id }));
    expect(expanded).toContain('zebra migration is finished');
    expect(expanded).not.toContain(SECRET);
  });

  it('archives again once the chat grows', async () => {
    message('ses_live', 'user', { text: 'And the giraffes?' });
    expect(await captureOnSave({ projectDir: PROJECT, platform: 'xevyocode' })).toMatchObject({ status: 'archived', events: 17 });
  });

  it('says so when this project has no chat, and survives a database it cannot read', async () => {
    expect(await captureOnSave({ projectDir: 'D:\\Nowhere', platform: 'xevyocode' })).toMatchObject({ status: 'skipped', reason: expect.stringContaining('no xevyocode chat') });
    db.exec('ALTER TABLE session_message RENAME TO moved');
    expect(await captureOnSave({ projectDir: PROJECT, platform: 'xevyocode' })).toMatchObject({ status: 'error' });
    db.exec('ALTER TABLE moved RENAME TO session_message');
  });
});
