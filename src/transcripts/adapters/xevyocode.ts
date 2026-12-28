// xevyocode transcript adapter.
//
// Input is the JSONL that xevyocode-db.ts writes out of xevyocode's database: a
// session line, then one line per stored message: { type, id, seq, data }. The
// message types are those in its 1.0.3 bundle (Session.Message.*); the shapes
// were checked against chats recorded with it on 2026-12-29. An assistant
// message holds its text, reasoning and tool calls in one `content` list, and a
// tool call carries its own result.

import {
  walkJsonl, contentText, digestArgs, TOOL_DIGEST_CHARS,
  type Obj, type Block, type MappedLine, type ParseResult,
} from './jsonl.js';

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function errorText(e: unknown): string {
  return e && typeof e === 'object' ? str((e as Obj).message) || contentText(e) : str(e);
}

function toolBlocks(t: Obj, blockIndex: number): Block[] {
  const name = str(t.name) || 'tool';
  const state: Obj = t.state && typeof t.state === 'object' ? t.state : {};
  const blocks: Block[] = [{ kind: 'tool_call', text: digestArgs(name, state.input), toolName: name, blockIndex }];
  if (state.status === 'completed' || state.status === 'error') {
    const text = [state.status === 'error' ? errorText(state.error) : '', contentText(state.content, ' ')].filter(Boolean).join(' ');
    blocks.push({ kind: 'tool_result', text: text.slice(0, TOOL_DIGEST_CHARS), toolName: name, blockIndex });
  }
  return blocks;
}

function assistantBlocks(data: Obj): Block[] {
  const blocks: Block[] = [];
  (Array.isArray(data.content) ? data.content : []).forEach((c: Obj, i: number) => {
    if (!c || typeof c !== 'object') return;
    if (c.type === 'text') blocks.push({ kind: 'assistant_message', text: str(c.text), blockIndex: i });
    else if (c.type === 'reasoning') blocks.push({ kind: 'reasoning', text: str(c.text), blockIndex: i });
    else if (c.type === 'tool') blocks.push(...toolBlocks(c, i));
    else blocks.push({ kind: 'meta', text: '', blockIndex: i });
  });
  if (data.error) blocks.push({ kind: 'meta', text: errorText(data.error) });
  return blocks.length > 0 ? blocks : [{ kind: 'meta', text: '' }];
}

function blocksFor(type: string | null, data: Obj): Block[] {
  switch (type) {
    case 'user': return [{ kind: 'user_message', text: str(data.text) }];
    case 'assistant': return assistantBlocks(data);
    // A command the user ran themselves from the prompt.
    case 'shell': {
      const out = data.output && typeof data.output === 'object' ? str(data.output.output) || contentText(data.output) : str(data.output);
      return [
        { kind: 'tool_call', text: digestArgs('shell', { command: data.command }), toolName: 'shell', blockIndex: 0 },
        ...(out ? [{ kind: 'tool_result' as const, text: out.slice(0, TOOL_DIGEST_CHARS), toolName: 'shell', blockIndex: 0 }] : []),
      ];
    }
    // Written by the app, not by either side of the conversation.
    case 'compaction': return [{ kind: 'meta', text: str(data.summary) }];
    case 'synthetic': case 'system': case 'skill': return [{ kind: 'meta', text: str(data.text) }];
    case 'idle': case 'agent-switched': case 'model-switched': case 'location-switched': return [{ kind: 'meta', text: '' }];
    default: return [{ kind: 'unknown', text: '' }];
  }
}

function mapLine(obj: Obj, sessionIds: Set<string>): MappedLine {
  const type = typeof obj.type === 'string' ? obj.type : null;
  const isSession = type === 'session';
  const id = typeof obj.id === 'string' ? obj.id : null;
  if (isSession && id) sessionIds.add(id);
  const data: Obj = obj.data && typeof obj.data === 'object' ? obj.data : {};
  const ts: unknown = isSession ? obj.time_created : data.time?.created;
  const date = typeof ts === 'number' ? new Date(ts) : null;
  return {
    base: {
      sourceType: type,
      role: type === 'user' || type === 'assistant' ? type : null,
      eventUuid: id,
      parentUuid: null,
      isSidechain: false,
      tsSource: typeof ts === 'number' ? String(ts) : null,
      tsUtc: date && !Number.isNaN(date.getTime()) ? date.toISOString() : null,
    },
    blocks: isSession ? [{ kind: 'meta', text: str(obj.title) }] : blocksFor(type, data),
  };
}

export function parseXevyocodeTranscript(buf: Buffer): ParseResult {
  return walkJsonl(buf, mapLine);
}
