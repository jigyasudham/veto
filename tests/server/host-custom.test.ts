// xevyocode is a fork that still introduces itself as "opencode" (seen with
// 1.0.3, 2026-12-29), and an app added with `veto connect` can use any name. The
// VETO_CLIENT variable in Veto's own config entry is what tells them apart.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clientSlug, detectHostApp, hostLabel, recordHostClient, resetHostClient } from '../../src/host.js';
import { readHostStarts, recordHostStart, startsForHost } from '../../src/host-starts.js';
import { callTool } from '../../src/server.js';
import { getDb } from '../../src/memory/local.js';

const clean = () => { resetHostClient(); delete process.env.VETO_CLIENT; };
beforeEach(() => { clean(); getDb().exec('DELETE FROM sessions'); });
afterEach(clean);

const as = (client: string, label?: string) => { clean(); recordHostClient({ name: client }); if (label) process.env.VETO_CLIENT = label; };
const text = async (name: string, args: object) => ((await callTool({ params: { name, arguments: args } })) as any).content[0].text as string;
const save = async (args: object = {}) => JSON.parse(await text('veto_session_save', { summary: 's', context: 'c', ...args }));
const platformOf = (id: string) => (getDb().prepare('SELECT platform FROM sessions WHERE id = ?').get(id) as { platform: string }).platform;

describe('naming the app that hosts Veto', () => {
  it('uses the configured name only where the handshake does not settle it', () => {
    as('opencode', 'xevyocode'); expect([detectHostApp(), hostLabel()]).toEqual(['xevyocode', 'xevyocode']);
    as('opencode'); expect([detectHostApp(), hostLabel()]).toEqual([null, 'opencode']);
    as('mcp-sdk', 'My App'); expect([detectHostApp(), hostLabel()]).toEqual([null, 'my-app']);
    as('claude-code', 'xevyocode'); expect(hostLabel()).toBe('claude');
    as('some-client'); expect(hostLabel()).toBeNull();
    expect(clientSlug('  Ünï!! ')).toBe('n');
    expect(clientSlug('***')).toBeNull();
    expect(clientSlug('x'.repeat(99))).toHaveLength(40);
  });

  it('labels saves with it, whatever the model declared', async () => {
    for (const [client, label, want] of [['opencode', 'xevyocode', 'xevyocode'], ['opencode', undefined, 'opencode'], ['sdk', 'my-app', 'my-app']] as const) {
      as(client, label);
      for (const args of [{}, { platform: 'claude' }]) expect(platformOf((await save(args)).session_id)).toBe(want);
    }
    as('Brand New CLI');
    expect(platformOf((await save()).session_id)).toBe('brand-new-cli');
    expect(platformOf((await save({ platform: 'codex' })).session_id)).toBe('codex');
  });

  it('resumes and hands off from an app Veto has never heard of', async () => {
    as('sdk', 'my-app');
    const { session_id } = await save();
    expect(await text('veto_continue', { session_id })).toContain('"active_client": "my-app"');
    const handoff = await text('veto_handoff', { summary: 's', context: 'c', token_count: 5 });
    expect(handoff).toMatch(/From:\s+my-app\s+\(\d+% used\)/);
    expect(await text('veto_handoff', { summary: 's', context: 'c', to_platform: 'xevyocode' })).toMatch(/--as xevyocode/);
  });

  it('keeps two apps with one client name apart in the start ledger', () => {
    const dir = mkdtempSync(join(tmpdir(), 'veto-starts-'));
    const path = join(dir, 's.json');
    const rec = (label?: string) => recordHostStart({ client: 'opencode', label, veto_version: '1', sqlite_ok: true }, { path });
    rec('xevyocode'); rec(); rec('xevyocode');
    const starts = readHostStarts(path);
    expect(starts).toHaveLength(2);
    expect(startsForHost('xevyocode', starts)).toMatchObject([{ client: 'opencode', label: 'xevyocode', starts: 2 }]);
    rmSync(dir, { recursive: true, force: true });
  });

  it('gives setup steps for xevyocode and for any other app', async () => {
    const x = JSON.parse(await text('veto_platform_setup', { platform: 'xevyocode', veto_server_path: 'x' }));
    expect(x.mcp_config.mcp.servers.veto).toMatchObject({ type: 'local', environment: { VETO_CLIENT: 'xevyocode' } });
    const custom = await text('veto_platform_setup', { platform: 'custom', app_name: 'Goose', veto_server_path: 'x' });
    expect(custom).toContain('connect goose --config');
    expect(custom).not.toContain('claude mcp add');
  });
});
