import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { clineUserText, parseClineTranscript } from '../../src/transcripts/adapters/cline.js';

// Shaped on Cline's published contract (messages-contract-v1.md in cline/cline)
// and its golden example. Cline is not line-delimited: this is one JSON document.
const FIXTURE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'cline-sample.messages.json'));
const doc = (messages: unknown[], extra: object = {}) =>
  Buffer.from(JSON.stringify({ version: 1, sessionId: 's1', messages, ...extra }, null, 2) + '\n');

describe('parseClineTranscript', () => {
  const { events, sessionIds } = parseClineTranscript(FIXTURE);

  it('turns each block into one ordered event', () => {
    expect(events.map(e => e.kind)).toEqual([
      'user_message', 'reasoning', 'assistant_message', 'tool_call', 'tool_result',
      'tool_call', 'tool_result', 'meta', 'meta', 'assistant_message', 'unknown',
    ]);
    expect(events.map(e => e.seq)).toEqual(events.map((_, i) => i));
    expect([...sessionIds]).toEqual(['1765875600000_abcde']);
  });

  it('keeps what the user typed, without the tags Cline wraps it in', () => {
    expect(events[0].text).toBe('Why does the parser drop the café ☕ row? See "a]b}\\\\"');
    expect(clineUserText('<user_command slash="team">ship it</user_command>')).toBe('ship it');
    expect(clineUserText('a < b and <user_id> stays')).toBe('a < b and <user_id> stays');
  });

  it('names the tool on both the call and its result, and reads structured results', () => {
    expect(events[3]).toMatchObject({ toolName: 'read_files' });
    expect(events[3].text).toContain('src/parser.ts');
    expect(events[4]).toMatchObject({ toolName: 'read_files' });
    expect(events[4].text).toContain('export const parse');
    expect(events[6]).toMatchObject({ toolName: 'run_commands', text: '2 failed' });
  });

  it('reads epoch-millisecond times, and leaves a missing one missing', () => {
    expect(events[1].tsUtc).toBe(new Date(1765875601000).toISOString());
    expect(events[0].tsUtc).toBeNull();
  });

  it('gives each event the exact bytes of its own message', () => {
    const doc = JSON.parse(FIXTURE.toString('utf8')) as { messages: Array<{ id: string }> };
    for (const e of events) {
      const raw = JSON.parse(FIXTURE.toString('utf8', e.rawOffset, e.rawOffset + e.rawLength)) as { id: string };
      expect(raw).toEqual(doc.messages[e.lineIndex]);
      expect(raw.id).toBe(e.eventUuid);
    }
  });

  it('never indexes the system prompt or image data', () => {
    const all = events.map(e => e.text).join('\n');
    expect(all).not.toContain('SYSTEM-PROMPT-MARKER');
    expect(all).not.toContain('aGVsbG8=');
  });

  it('masks secrets', () => {
    const r = parseClineTranscript(doc([{ role: 'user', content: [{ type: 'text', text: 'key ghp_' + 'a1B2'.repeat(9) }] }]));
    expect(r.secretsRedacted).toBeGreaterThan(0);
    expect(r.events[0].text).not.toContain('ghp_a1B2');
  });
});

describe('damaged or unexpected files', () => {
  it('reads the same events from a compact file', () => {
    const compact = Buffer.from(JSON.stringify(JSON.parse(FIXTURE.toString('utf8'))));
    expect(parseClineTranscript(compact).events.map(e => [e.kind, e.text])).toEqual(parseClineTranscript(FIXTURE).events.map(e => [e.kind, e.text]));
  });

  it('keeps every complete message of a file cut off anywhere, and never throws', () => {
    const buf = doc([
      { id: 'a', role: 'user', content: [{ type: 'text', text: 'one "quoted" \\ ü' }] },
      { id: 'b', role: 'assistant', content: [{ type: 'text', text: 'two' }] },
    ]);
    const secondStart = buf.indexOf('"id": "b"');
    for (let n = 0; n <= buf.length; n++) {
      const { events } = parseClineTranscript(buf.subarray(0, n));
      if (n >= secondStart) expect(events[0]).toMatchObject({ kind: 'user_message', eventUuid: 'a' });
      for (const e of events) expect(e.rawOffset + e.rawLength).toBeLessThanOrEqual(n);
    }
    const cut = parseClineTranscript(buf.subarray(0, secondStart + 12)).events;
    expect(cut.map(e => e.sourceType)).toEqual(['user', '(unparsed)']);
  });

  it('an empty chat has no events; a file with no messages array is flagged, not ignored', () => {
    expect(parseClineTranscript(doc([])).events).toEqual([]);
    expect(parseClineTranscript(Buffer.from('{"version":2,"turns":[]}')).events.map(e => e.kind)).toEqual(['unknown']);
    expect(parseClineTranscript(Buffer.from('not json')).events.map(e => e.kind)).toEqual(['unknown']);
    expect(parseClineTranscript(Buffer.alloc(0)).events).toEqual([]);
  });

  it('is not fooled by a nested "messages" or "sessionId" key', () => {
    const r = parseClineTranscript(Buffer.from(JSON.stringify({ origin: { sessionId: 'x', messages: [1, 2] }, sessionId: 'real', messages: [{ role: 'user', content: 'hi' }] })));
    expect([...r.sessionIds]).toEqual(['real']);
    expect(r.events.map(e => e.text)).toEqual(['hi']);
  });
});
