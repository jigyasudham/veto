// Cline names itself "Cline" (VS Code extension) or "@cline/core" (CLI). Veto
// knew neither, so a save there was labelled "claude" (found 2026-12-24).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyHostApp, detectHostApp, recordHostClient, resetHostClient } from '../../src/host.js';
import { startsForHost, type HostStart } from '../../src/host-starts.js';
import { captureSourceFor } from '../../src/transcripts/on-save.js';
import { callTool } from '../../src/server.js';
import { getDb } from '../../src/memory/local.js';

beforeEach(() => { resetHostClient(); getDb().exec('DELETE FROM sessions'); });
afterEach(() => resetHostClient());

const json = (res: any) => { const t = res.content[0].text as string; return JSON.parse(t.slice(t.indexOf('{'))); };
const save = (args: object) => callTool({ params: { name: 'veto_session_save', arguments: { summary: 's', context: 'c', ...args } } });

describe('Cline is its own app', () => {
  it('is recognised by both of its names, and Roo Code is not mistaken for it', () => {
    for (const name of ['Cline', '@cline/core', 'cline-cli']) expect(classifyHostApp(name)).toBe('cline');
    for (const name of ['Roo Code', 'Roo-Cline', 'decliner', 'incline']) expect(classifyHostApp(name)).toBeNull();
    expect(classifyHostApp('claude-code')).toBe('claude');
    const start = (client: string) => ({ client }) as HostStart;
    expect(startsForHost('cline', [start('Cline'), start('@cline/core'), start('claude-code'), start('Roo-Cline')]).map(s => s.client)).toEqual(['Cline', '@cline/core']);
    expect(startsForHost('claude', [start('Cline')])).toEqual([]);
  });

  it.each(['Cline', '@cline/core'])('labels a save made through %s "cline", whatever the model declared', async (name) => {
    recordHostClient({ name, version: '0.0.0' });
    expect(captureSourceFor(detectHostApp(), 'claude')).toBe('cline');
    for (const args of [{}, { platform: 'claude' }]) {
      const saved = json(await save(args));
      expect(getDb().prepare('SELECT platform FROM sessions WHERE id = ?').get(saved.session_id)).toEqual({ platform: 'cline' });
    }
  });

  it('resumes and hands off as Cline, with a CLI command that works', async () => {
    recordHostClient({ name: 'claude-code' });
    const saved = json(await save({}));
    resetHostClient();
    recordHostClient({ name: 'Cline' });
    expect(json(await callTool({ params: { name: 'veto_continue', arguments: { session_id: saved.session_id } } }))).toMatchObject({ saved_by: 'claude', active_client: 'cline' });
    const handoff = (await callTool({ params: { name: 'veto_handoff', arguments: { summary: 's', context: 'c', to_platform: 'cline' } } }) as any).content[0].text as string;
    expect(handoff).toMatch(/From:\s+cline/);
    expect(handoff).toMatch(/veto continue \w{8} --as cline/);
  });

  it('gives setup steps for Cline, not the Claude ones', async () => {
    const r = json(await callTool({ params: { name: 'veto_platform_setup', arguments: { platform: 'cline', veto_server_path: 'x' } } }));
    expect(JSON.stringify(r)).toContain('cline_mcp_settings.json');
    expect(JSON.stringify(r)).not.toContain('claude mcp add');
  });
});
