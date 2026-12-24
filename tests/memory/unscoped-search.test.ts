// A note stored before Veto knows the project has no project_dir. Saving or
// restoring a session then sets one, and veto_memory_search stopped finding the
// note. Seen in a real Cline chat, 2026-12-24.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb, searchKnowledge, storeKnowledge } from '../../src/memory/local.js';
import { memoryHandlers } from '../../src/server/handlers/memory.js';
import { setActiveProjectDir } from '../../src/server/runtime.js';

const search = async (args: Record<string, unknown>) => {
  const res = await (memoryHandlers.veto_memory_search as any)({ args });
  return JSON.parse(res.content[0].text).results as { title: string; project_dir: string | null }[];
};

beforeEach(() => { getDb().exec('DELETE FROM knowledge_base;'); setActiveProjectDir(null); });
afterEach(() => setActiveProjectDir(null));

describe('veto_memory_search once a project is active', () => {
  it('still finds a note stored without a project, and never one from another project', async () => {
    storeKnowledge({ title: 'mango none', content: 'x' });
    storeKnowledge({ title: 'mango here', content: 'x', project_dir: '/work/here' });
    storeKnowledge({ title: 'mango other', content: 'x', project_dir: '/work/other' });
    setActiveProjectDir('/work/here');

    const found = await search({ query: 'mango' });
    expect(found.map(r => r.title).sort()).toEqual(['mango here', 'mango none']);
    expect(found.find(r => r.title === 'mango none')!.project_dir).toBeNull();
  });

  it('keeps the query and type filters on notes without a project', async () => {
    storeKnowledge({ title: 'papaya', content: 'x' });
    storeKnowledge({ title: 'mango', content: 'x', type: 'error' });
    expect(await search({ query: 'mango', type: 'decision', project_dir: '/work/here' })).toEqual([]);
  });

  it('leaves other callers of a project search strict', () => {
    storeKnowledge({ title: 'mango none', content: 'x' });
    expect(searchKnowledge({ query: 'mango', project_dir: '/work/here' })).toEqual([]);
  });
});
