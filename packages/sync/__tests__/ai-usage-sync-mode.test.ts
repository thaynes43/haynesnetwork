// DESIGN-022 D-06 — the `ai-usage-sync` mode across the Open WebUI 0.7.2 → 0.14.3 upgrade, against a
// real migrated Postgres. Proves the mirror's counts for one chat do not move when the `messages` list
// disappears (0.14.3 sends `history` only), and that a chat with neither field keeps its stored counts
// and is reported as an error for that chat, never written as zero.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { aiUsageChats } from '@hnet/db';
import { runSync } from '../src/orchestrator';
import { OpenWebUiClient } from '../src/openwebui';
import type { SyncClients } from '../src/clients';
import { bootMigratedDb, type TestDb } from './helpers';

let t: TestDb;

beforeAll(async () => {
  t = await bootMigratedDb();
});

afterAll(async () => {
  await t?.stop();
});

const NOW = new Date('2026-12-29T15:00:00.000Z');

type Msg = { id: string; parentId: string | null } & Record<string, unknown>;

/** u1 → a1 (regenerated away: image + 500 tokens) and u1 → a2 → u2 → a3 (the current branch). */
const MESSAGES: Msg[] = [
  { id: 'u1', parentId: null, role: 'user', content: 'hi', timestamp: 1 },
  {
    id: 'a1',
    parentId: 'u1',
    role: 'assistant',
    model: 'flux',
    timestamp: 2,
    files: [{ type: 'image', url: '/api/v1/files/a1/content' }],
    usage: { total_tokens: 500, total_duration: 5_000_000_000 },
  },
  {
    id: 'a2',
    parentId: 'u1',
    role: 'assistant',
    model: 'gpt-oss:latest',
    timestamp: 3,
    usage: { total_tokens: 40, total_duration: 2_000_000_000 },
  },
  { id: 'u2', parentId: 'a2', role: 'user', content: 'a picture please', timestamp: 4 },
  {
    id: 'a3',
    parentId: 'u2',
    role: 'assistant',
    model: 'gpt-oss:latest',
    timestamp: 5,
    files: [{ type: 'image', url: '/api/v1/files/a3/content' }],
    usage: { total_tokens: 60, total_duration: 1_000_000_000 },
  },
];
const CURRENT = ['u1', 'a2', 'u2', 'a3'].map((id) => MESSAGES.find((m) => m.id === id)!);
const HISTORY = {
  currentId: 'a3',
  messages: Object.fromEntries(MESSAGES.map((m) => [m.id, m])),
};

function chat(id: string, body: Record<string, unknown> | null) {
  return {
    id,
    user_id: 'u-owner',
    title: id,
    created_at: 1772073810,
    updated_at: 1772075572,
    archived: false,
    chat: body,
  };
}

/** An OWUI client whose `/api/v1/chats/all/db` answers `chats` (users: none). */
function owui(chats: unknown[]): OpenWebUiClient {
  const fetchImpl = (async (url: string) => {
    const path = new URL(url).pathname;
    const body = path === '/api/v1/chats/all/db' ? chats : [];
    return { ok: true, status: 200, json: async () => body } as Response;
  }) as unknown as typeof fetch;
  return new OpenWebUiClient({ baseUrl: 'http://owui.test', apiKey: 'test-key', fetch: fetchImpl });
}

const sync = (chats: unknown[]) =>
  runSync({
    mode: 'ai-usage-sync',
    clients: {} as SyncClients,
    db: t.db,
    openWebUi: owui(chats),
    now: NOW,
  });

async function row(id: string) {
  const [r] = await t.db.select().from(aiUsageChats).where(eq(aiUsageChats.owuiChatId, id));
  return r;
}

const counts = (r: Awaited<ReturnType<typeof row>>) => ({
  messageCount: r?.messageCount,
  imageCount: r?.imageCount,
  totalTokens: r?.totalTokens,
  totalDurationMs: r?.totalDurationMs,
  models: r?.models,
  primaryModel: r?.primaryModel,
});

describe('ai-usage-sync across Open WebUI 0.7.2 and 0.14.3 (D-06)', () => {
  it('keeps one chat’s counts when 0.14.3 drops the messages list', async () => {
    // 0.7.2: both fields.
    const before = await sync([
      chat('c-branched', { models: ['gpt-oss:latest'], history: HISTORY, messages: CURRENT }),
      chat('c-empty', { models: [], history: { currentId: null, messages: {} }, messages: [] }),
    ]);
    expect(before.totalFailure).toBe(false);
    expect(before.aiUsageBranchMismatches).toBe(0);
    expect(before.aiUsageChatErrors).toBeUndefined();
    const stored = counts(await row('c-branched'));
    expect(stored).toEqual({
      messageCount: 4,
      imageCount: 1,
      totalTokens: 100,
      totalDurationMs: 3_000,
      models: ['gpt-oss:latest'],
      primaryModel: 'gpt-oss:latest',
    });
    expect((await row('c-empty'))?.messageCount).toBe(0);

    // 0.14.3: history only.
    const after = await sync([
      chat('c-branched', { models: ['gpt-oss:latest'], history: HISTORY }),
      chat('c-empty', { models: [], history: { currentId: null, messages: {} } }),
    ]);
    expect(after.totalFailure).toBe(false);
    expect(after.aiUsage?.upserted).toBe(2);
    expect(counts(await row('c-branched'))).toEqual(stored);
    expect((await row('c-empty'))?.messageCount).toBe(0);
  });

  it('keeps the stored counts of a chat with neither field and reports it, never zero', async () => {
    const report = await sync([
      chat('c-branched', { models: ['gpt-oss:latest'] }),
      chat('c-empty', { models: [], history: { currentId: null, messages: {} } }),
    ]);
    expect(report.aiUsageChatErrors).toEqual([
      { owuiChatId: 'c-branched', problem: 'no-messages-field' },
    ]);
    expect(report.totalFailure).toBe(false); // the other chat synced
    const kept = await row('c-branched');
    expect(kept?.messageCount).toBe(4);
    expect(kept?.imageCount).toBe(1);
    expect(kept?.totalTokens).toBe(100);
  });

  it('fails the run when chats came back and none had a messages field', async () => {
    const report = await sync([chat('c-branched', null), chat('c-empty', { models: [] })]);
    expect(report.totalFailure).toBe(true);
    expect(report.aiUsageError).toMatch(/no chat had a messages field/);
    expect(report.aiUsageChatErrors).toHaveLength(2);
    expect((await row('c-branched'))?.messageCount).toBe(4);
  });
});
