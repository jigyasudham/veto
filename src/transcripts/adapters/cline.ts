// Cline transcript adapter.
//
// Cline (CLI, VS Code extension and JetBrains, which share one SDK) keeps one
// folder per session under ~/.cline/data/sessions/<id>/ and writes the chat to
// <id>.messages.json. Unlike every other source it is NOT line-delimited: it is
// one pretty-printed JSON document, rewritten whole after each assistant message:
//
//   { "version": 1, "updated_at", "agent", "sessionId", "messages": [ … ], "system_prompt" }
//
// The format is Cline's own published contract (sdk/packages/core/docs/
// messages-contract-v1.md in cline/cline, read 2026-12-24 at 9989d14): messages
// are Anthropic-shaped, `ts` is epoch milliseconds and present only on assistant
// messages, tool results are blocks on a user message.
//
// Parsing the document in one go would lose the thing expansion depends on: the
// byte range each message came from. So a small scanner finds where each element
// of `messages` starts and ends, and the shared walker does the rest, exactly as
// it does for a line of JSONL. A half-written file yields the messages that are
// complete, plus one `unknown` event for the tail — nothing is dropped.

import {
  walkRanges, contentText, digestArgs, TOOL_DIGEST_CHARS,
  type Obj, type Block, type MappedLine, type ParseResult, type RawRange,
} from './jsonl.js';

const QUOTE = 0x22, BACKSLASH = 0x5c, COMMA = 0x2c, COLON = 0x3a;
const OPEN_OBJ = 0x7b, CLOSE_OBJ = 0x7d, OPEN_ARR = 0x5b, CLOSE_ARR = 0x5d;

// Every byte compared here is ASCII, and no byte of a multi-byte UTF-8 character
// is, so scanning bytes (not characters) is safe and keeps offsets exact.
const isSpace = (b: number): boolean => b === 0x20 || b === 0x0a || b === 0x0d || b === 0x09;

function skipSpace(buf: Buffer, pos: number): number {
  while (pos < buf.length && isSpace(buf[pos])) pos++;
  return pos;
}

/** `pos` is at an opening quote; returns the position after the closing one, or -1. */
function skipString(buf: Buffer, pos: number): number {
  for (let i = pos + 1; i < buf.length; i++) {
    if (buf[i] === BACKSLASH) i++;
    else if (buf[i] === QUOTE) return i + 1;
  }
  return -1;
}

/** Position after the JSON value starting at `pos`, or -1 when the file ends first. */
function skipValue(buf: Buffer, pos: number): number {
  const first = buf[pos];
  if (first === QUOTE) return skipString(buf, pos);
  if (first === OPEN_OBJ || first === OPEN_ARR) {
    let depth = 0;
    for (let i = pos; i < buf.length; i++) {
      const b = buf[i];
      if (b === QUOTE) {
        const end = skipString(buf, i);
        if (end === -1) return -1;
        i = end - 1;
      } else if (b === OPEN_OBJ || b === OPEN_ARR) depth++;
      else if (b === CLOSE_OBJ || b === CLOSE_ARR) { if (--depth === 0) return i + 1; }
    }
    return -1;
  }
  let i = pos;
  while (i < buf.length && buf[i] !== COMMA && buf[i] !== CLOSE_OBJ && buf[i] !== CLOSE_ARR && !isSpace(buf[i])) i++;
  return i > pos ? i : -1;
}

type Scan = { sessionId: string | null; messages: RawRange[] };

/** Byte ranges of each element of the top-level `messages` array, and the session id. */
export function scanClineDocument(buf: Buffer): Scan {
  const whole = (): Scan => ({ sessionId: null, messages: buf.length ? [{ start: 0, end: buf.length, lineIndex: 0 }] : [] });
  let pos = skipSpace(buf, 0);
  if (buf[pos] !== OPEN_OBJ) return whole();
  pos = skipSpace(buf, pos + 1);

  let sessionId: string | null = null;
  let messages: RawRange[] | null = null;
  while (pos < buf.length && buf[pos] === QUOTE) {
    const keyEnd = skipString(buf, pos);
    if (keyEnd === -1) break;
    const key = buf.toString('utf8', pos + 1, keyEnd - 1);
    pos = skipSpace(buf, keyEnd);
    if (buf[pos] !== COLON) break;
    pos = skipSpace(buf, pos + 1);

    let end: number;
    if (key === 'messages' && buf[pos] === OPEN_ARR) {
      const list = scanArray(buf, pos);
      messages = list.items;
      end = list.end;
    } else {
      end = skipValue(buf, pos);
      if (end !== -1 && key === 'sessionId') {
        try {
          const v = JSON.parse(buf.toString('utf8', pos, end)) as unknown;
          if (typeof v === 'string') sessionId = v;
        } catch { /* leave it unknown */ }
      }
    }
    if (end === -1) break;
    pos = skipSpace(buf, end);
    if (buf[pos] !== COMMA) break;
    pos = skipSpace(buf, pos + 1);
  }
  // No messages array at all: not the format this reads. One event for the whole
  // file keeps the drift visible instead of indexing an empty chat.
  return messages ? { sessionId, messages } : { ...whole(), sessionId };
}

function scanArray(buf: Buffer, open: number): { items: RawRange[]; end: number } {
  const items: RawRange[] = [];
  let pos = skipSpace(buf, open + 1);
  while (pos < buf.length && buf[pos] !== CLOSE_ARR) {
    const end = skipValue(buf, pos);
    // Cut off mid-message (or not JSON): keep the rest as one unparsed event.
    if (end === -1) { items.push({ start: pos, end: buf.length, lineIndex: items.length }); return { items, end: -1 }; }
    items.push({ start: pos, end, lineIndex: items.length });
    pos = skipSpace(buf, end);
    if (buf[pos] === COMMA) pos = skipSpace(buf, pos + 1);
    else if (buf[pos] !== CLOSE_ARR) return { items, end: -1 };
  }
  return { items, end: pos < buf.length ? pos + 1 : -1 };
}

/**
 * What the user typed. Cline stores it as <user_input mode="act">…</user_input>
 * (or <user_command slash="…">), sometimes next to a <mode_notice> it generated.
 */
export function clineUserText(text: string): string {
  let out = text;
  const open = '<mode_notice>', close = '</mode_notice>';
  for (let start = out.indexOf(open); start !== -1; start = out.indexOf(open, start)) {
    const end = out.indexOf(close, start + open.length);
    if (end === -1) break;
    out = out.slice(0, start) + out.slice(end + close.length);
  }
  return out.replace(/<\/?user_(?:input|command)(?:\s[^<>]{0,200})?>/g, '').trim();
}

/** A tool result as text: Cline's own tools return arrays of {query, result, success}. */
function resultText(content: unknown): string {
  const plain = contentText(content, ' ').trim();
  if (plain) return plain.slice(0, TOOL_DIGEST_CHARS);
  if (!Array.isArray(content)) return '';
  // Image data is not text; stringifying it would index base64.
  const rest = content.filter(x => !(x && typeof x === 'object' && (x as Obj).type === 'image'));
  if (rest.length === 0) return '';
  try { return JSON.stringify(rest).slice(0, TOOL_DIGEST_CHARS); } catch { return ''; }
}

function epochToIso(ts: unknown): string | null {
  if (typeof ts !== 'number' || !Number.isFinite(ts)) return null;
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function mapMessage(obj: Obj, toolNames: Map<string, string>): MappedLine {
  const role = typeof obj.role === 'string' ? obj.role : null;
  const base = {
    sourceType: role,
    role,
    eventUuid: typeof obj.id === 'string' ? obj.id : null,
    parentUuid: null,
    isSidechain: false,
    tsSource: typeof obj.ts === 'number' ? String(obj.ts) : null,
    tsUtc: epochToIso(obj.ts),
  };
  if (role !== 'user' && role !== 'assistant') return { base, blocks: [{ kind: 'unknown', text: '' }] };

  const said = (text: string, blockIndex: number): Block => {
    if (role === 'assistant') return { kind: 'assistant_message', text, blockIndex };
    // Written by Cline in the user's place (a compaction summary, a notice it only displays).
    const generated = obj.metadata?.displayOnly === true || obj.metadata?.kind === 'compaction_summary';
    const typed = clineUserText(text);
    if (generated) return { kind: 'meta', text: typed, blockIndex };
    return typed ? { kind: 'user_message', text: typed, blockIndex } : { kind: 'meta', text: '', blockIndex };
  };
  // The contract says content is always an array; a plain string is still readable.
  if (typeof obj.content === 'string') return { base, blocks: [said(obj.content, 0)] };
  if (!Array.isArray(obj.content)) return { base, blocks: [{ kind: 'unknown', text: '' }] };

  const blocks: Block[] = [];
  obj.content.forEach((b: Obj, bi: number) => {
    if (!b || typeof b !== 'object') return;
    if (b.type === 'text') blocks.push(said(typeof b.text === 'string' ? b.text : '', bi));
    else if (b.type === 'thinking') blocks.push({ kind: 'reasoning', text: typeof b.thinking === 'string' ? b.thinking : '', blockIndex: bi });
    else if (b.type === 'tool_use') {
      const name = typeof b.name === 'string' ? b.name : 'tool';
      if (typeof b.id === 'string') toolNames.set(b.id, name);
      blocks.push({ kind: 'tool_call', text: digestArgs(name, b.input), toolName: name, blockIndex: bi });
    } else if (b.type === 'tool_result') {
      blocks.push({ kind: 'tool_result', text: resultText(b.content), toolName: toolNames.get(b.tool_use_id) ?? null, blockIndex: bi });
    } else blocks.push({ kind: 'meta', text: '', blockIndex: bi });
  });
  if (blocks.length === 0) blocks.push({ kind: 'meta', text: '' });
  return { base, blocks };
}

/** Parse a Cline messages.json L0 buffer into ordered, masked, byte-addressed events. */
export function parseClineTranscript(buf: Buffer): ParseResult {
  const { sessionId, messages } = scanClineDocument(buf);
  const toolNames = new Map<string, string>();
  const result = walkRanges(buf, messages, (obj) => mapMessage(obj, toolNames));
  if (sessionId) result.sessionIds.add(sessionId);
  return result;
}
