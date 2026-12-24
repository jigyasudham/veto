import { afterAll, describe, expect, it } from 'vitest';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';

// Cline keeps each session in sessions/<id>/: the chat in <id>.messages.json and
// the project folder in the manifest, <id>.json. These lay that layout down and
// take a chat from discovery through capture to recall.
const ROOT = join(tmpdir(), `veto-cline-${Date.now()}-${process.pid}`);
const SESSIONS = join(ROOT, 'cline', 'data', 'sessions');
mkdirSync(SESSIONS, { recursive: true });
process.env.VETO_CONFIG_PATH = join(ROOT, 'config.json');
process.env.VETO_TRANSCRIPTS_DIR = join(ROOT, 'store');
process.env.CLINE_DIR = join(ROOT, 'cline');
delete process.env.CLINE_DATA_DIR;
delete process.env.CLINE_SESSION_DATA_DIR;

const { clineSessionsDir, discoverClineSessions } = await import('../../src/transcripts/discover.js');
const { enableCapture } = await import('../../src/transcripts/config.js');
const { captureOnSave } = await import('../../src/transcripts/on-save.js');
const { recallQuery, recallExpand } = await import('../../src/transcripts/recall.js');
const { getArchive } = await import('../../src/transcripts/archive.js');
const { getEvents } = await import('../../src/transcripts/ingest.js');
const { resetTranscriptsDb } = await import('../../src/transcripts/store.js');

const FIXTURE_ID = '1765875600000_abcde';
const FIXTURE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'cline-sample.messages.json'), 'utf8');
const PROJECT = 'D:\\Cline Proj';

function session(id: string, secondsAgo: number, manifest: object | null, body = FIXTURE.replaceAll(FIXTURE_ID, id)): string {
  const dir = join(SESSIONS, id);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.messages.json`);
  writeFileSync(path, body);
  const t = new Date(Date.now() - secondsAgo * 1000);
  utimesSync(path, t, t);
  if (manifest) writeFileSync(join(dir, `${id}.json`), JSON.stringify({ version: 1, session_id: id, ...manifest }, null, 2));
  return dir;
}

session('older', 300, { cwd: PROJECT, workspace_root: PROJECT });
const live = session(FIXTURE_ID, 10, { cwd: PROJECT, workspace_root: 'D:\\' });
writeFileSync(join(live, 'agent_1.messages.json'), FIXTURE); // a subagent's chat
session('other', 5, { workspace_root: 'D:\\Elsewhere' });
session('no-manifest', 4, null);
session('just-opened', 1, { cwd: PROJECT }, JSON.stringify({ version: 1, sessionId: 'just-opened', messages: [] }, null, 2));
mkdirSync(join(SESSIONS, 'no-chat'));

afterAll(() => { resetTranscriptsDb(); rmSync(ROOT, { recursive: true, force: true }); });

describe('discoverClineSessions', () => {
  it('finds each session once, newest first, without subagents or empty chats', () => {
    expect(discoverClineSessions().map(s => [s.sourceSessionId, s.projectDir])).toEqual([
      ['no-manifest', null], ['other', 'D:\\Elsewhere'], [FIXTURE_ID, PROJECT], ['older', PROJECT],
    ]);
  });

  it('follows the folder overrides Cline honours', () => {
    expect(clineSessionsDir({}, '/h')).toBe(join('/h', '.cline', 'data', 'sessions'));
    expect(clineSessionsDir({ CLINE_DIR: '/c' }, '/h')).toBe(join('/c', 'data', 'sessions'));
    expect(clineSessionsDir({ CLINE_DIR: '/c', CLINE_DATA_DIR: '/d' }, '/h')).toBe(join('/d', 'sessions'));
    expect(clineSessionsDir({ CLINE_DATA_DIR: '/d', CLINE_SESSION_DATA_DIR: '/s' }, '/h')).toBe('/s');
  });
});

describe('Cline end-to-end', () => {
  it("captures the project's newest chat, indexes it and recalls from it", async () => {
    enableCapture();
    const out = await captureOnSave({ projectDir: PROJECT, vetoSessionId: 'v-cline', platform: 'cline' });
    expect(out).toMatchObject({ status: 'archived', source: 'cline' });
    expect(out!.events).toBe(11);
    expect(getArchive(FIXTURE_ID, 'cline')!.source_format_hint).toBe('cline-messages-json');

    const res = recallQuery({ query: 'regex is ASCII only', projectDir: PROJECT });
    expect(res.ok).toBe(true);
    const hit = res.hits.find(h => h.kind === 'assistant_message')!;
    const readable = recallExpand({ eventId: hit.eventId });
    expect(readable).toMatchObject({ ok: true, sourceSessionId: FIXTURE_ID });
    expect(readable.text).toContain('The row is dropped');
    // raw:true serves the exact bytes of that one message out of the JSON document.
    const raw = recallExpand({ eventId: hit.eventId, raw: true });
    expect(JSON.parse(raw.text!)).toMatchObject({ id: 'm7', role: 'assistant' });
  });

  it('re-reads the whole chat when Cline rewrites the file, without duplicating events', async () => {
    const path = join(live, `${FIXTURE_ID}.messages.json`);
    const doc = JSON.parse(readFileSync(path, 'utf8')) as { messages: unknown[] };
    doc.messages.push({ id: 'm9', role: 'user', content: [{ type: 'text', text: '<user_input mode="act">Now add a zebra test</user_input>' }] });
    writeFileSync(path, JSON.stringify(doc, null, 2));
    const out = await captureOnSave({ projectDir: PROJECT, platform: 'cline' });
    expect(out).toMatchObject({ status: 'archived', events: 12 });
    expect(getEvents(getArchive(FIXTURE_ID, 'cline')!.id)).toHaveLength(12);
    expect(recallQuery({ query: 'zebra', projectDir: PROJECT }).hits[0].snippet).toMatch(/zebra/i);
  });
});
