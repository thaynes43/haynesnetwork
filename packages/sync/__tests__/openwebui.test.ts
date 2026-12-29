import { describe, expect, it } from 'vitest';
import {
  OpenWebUiClient,
  OpenWebUiConfigError,
  fetchOwuiUsage,
  normalizeOwuiChat,
  normalizeOwuiUser,
  openWebUiClientFromEnv,
  owuiChatMessages,
  parseOwuiChat,
} from '../src/openwebui';

// ADR-044 / DESIGN-022 (PLAN-021) — the OWUI blob normalizer + read client. These tests are the
// image-generation heuristic proof: an image generation is an ASSISTANT-role message file of type
// 'image'; a USER-role image (an upload) is NEVER counted. Plus the ns→ms duration + token sums, and the
// client's tolerant users-endpoint shape ({users:[…]} or a bare array) + best-effort user degrade.

// A raw chat mirroring the live OWUI 0.7.2 wire shape (created_at/updated_at are epoch SECONDS).
const RAW_CHAT = {
  id: 'c1',
  user_id: 'u1',
  title: 'test',
  created_at: 1772073810,
  updated_at: 1772075572,
  archived: false,
  chat: {
    models: ['gpt-oss:latest'],
    messages: [
      { role: 'user', content: 'hi', timestamp: 1 },
      {
        role: 'assistant',
        model: 'gpt-oss:latest',
        content: 'hello',
        timestamp: 2,
        usage: { total_tokens: 173, total_duration: 91_330_801_530 },
      },
      // A USER image UPLOAD — attaches to a user message; must NOT be counted as a generation.
      { role: 'user', content: 'edit this', files: [{ type: 'image', url: '/up' }], timestamp: 3 },
      // An ASSISTANT-GENERATED image — the one that counts.
      {
        role: 'assistant',
        model: 'gpt-oss:latest',
        content: 'here you go',
        timestamp: 4,
        files: [{ type: 'image', url: '/api/v1/files/x/content' }],
        usage: { total_tokens: 10, total_duration: 1_000_000 },
      },
    ],
  },
};

describe('normalizeOwuiChat (the image-gen heuristic)', () => {
  it('counts only ASSISTANT image files (a user upload is not a generation)', () => {
    const c = normalizeOwuiChat(RAW_CHAT)!;
    expect(c).not.toBeNull();
    expect(c.messageCount).toBe(4);
    expect(c.imageCount).toBe(1); // the assistant image only — the user upload is excluded
    expect(c.models).toEqual(['gpt-oss:latest']);
    expect(c.primaryModel).toBe('gpt-oss:latest');
    expect(c.totalTokens).toBe(183);
    // (91_330_801_530 + 1_000_000) ns → ms, rounded.
    expect(c.totalDurationMs).toBe(91_332);
    expect(c.chatCreatedAt.getTime()).toBe(1772073810 * 1000);
    expect(c.chatUpdatedAt.getTime()).toBe(1772075572 * 1000);
    expect(c.owuiUserId).toBe('u1');
  });

  it('picks the most-used assistant model as primary, unions declared + message models', () => {
    const c = normalizeOwuiChat({
      id: 'c2',
      user_id: 'u2',
      created_at: 1,
      updated_at: 1,
      chat: {
        models: ['declared-model'],
        messages: [
          { role: 'assistant', model: 'a', content: 'x' },
          { role: 'assistant', model: 'b', content: 'y' },
          { role: 'assistant', model: 'b', content: 'z' },
        ],
      },
    })!;
    expect(c.primaryModel).toBe('b'); // used twice
    expect(c.models.sort()).toEqual(['a', 'b', 'declared-model']);
    expect(c.imageCount).toBe(0);
  });

  it('skips a chat with no id', () => {
    expect(normalizeOwuiChat({ user_id: 'u1' })).toBeNull();
  });

  it('falls back to now when created_at is missing', () => {
    const now = new Date('2026-07-10T00:00:00Z');
    const c = normalizeOwuiChat({ id: 'c3', user_id: 'u', chat: { messages: [] } }, now)!;
    expect(c.chatCreatedAt.getTime()).toBe(now.getTime());
    expect(c.messageCount).toBe(0);
  });
});

// DESIGN-022 D-06 — the two wire shapes. 0.7.2 sends `history.messages` (every branch, keyed by id) AND
// `messages` (the current branch as a list); 0.14.3 sends `history` only (rebuilt from its chat_message
// table; `currentId` from chat.current_message_id). The counted messages are the CURRENT BRANCH in both.

type Msg = Record<string, unknown> & { id: string; parentId: string | null };

/** A history map from messages carrying `id` + `parentId`, with the `childrenIds` OWUI adds. */
function historyMap(messages: Msg[]): Record<string, Msg & { childrenIds: string[] }> {
  const map: Record<string, Msg & { childrenIds: string[] }> = {};
  for (const m of messages) map[m.id] = { ...m, childrenIds: [] };
  for (const m of messages) if (m.parentId) map[m.parentId]!.childrenIds.push(m.id);
  return map;
}

/** RAW_CHAT's four messages as a single-branch history. */
const RAW_CHAT_HISTORY: Msg[] = RAW_CHAT.chat.messages.map((m, i) => ({
  ...m,
  id: `m${i}`,
  parentId: i === 0 ? null : `m${i - 1}`,
}));

// A branched chat. u1 → a1 (regenerated away: an image + 100 tokens, model old-m) and u1 → a2 (kept).
// a2 → u2b (an edit that was abandoned) → a3b (an image + 999 tokens, model gone-m), and a2 → u2 → a3 (an
// image + 25 tokens, model m2). The current branch is u1, a2, u2, a3.
const BRANCHED: Msg[] = [
  { id: 'u1', parentId: null, role: 'user', content: 'hi', timestamp: 10 },
  {
    id: 'a1',
    parentId: 'u1',
    role: 'assistant',
    model: 'old-m',
    content: 'first try',
    timestamp: 11,
    files: [{ type: 'image', url: '/api/v1/files/a1/content' }],
    usage: { total_tokens: 100, total_duration: 4_000_000_000 },
  },
  {
    id: 'a2',
    parentId: 'u1',
    role: 'assistant',
    model: 'm1',
    content: 'second try',
    timestamp: 12,
    usage: { total_tokens: 50, total_duration: 2_000_000_000 },
  },
  { id: 'u2b', parentId: 'a2', role: 'user', content: 'draw a cat', timestamp: 13 },
  {
    id: 'a3b',
    parentId: 'u2b',
    role: 'assistant',
    model: 'gone-m',
    content: 'a cat',
    timestamp: 14,
    files: [{ type: 'image', url: '/api/v1/files/a3b/content' }],
    usage: { total_tokens: 999, total_duration: 9_000_000_000 },
  },
  { id: 'u2', parentId: 'a2', role: 'user', content: 'draw a dog', timestamp: 15 },
  {
    id: 'a3',
    parentId: 'u2',
    role: 'assistant',
    model: 'm2',
    content: 'a dog',
    timestamp: 16,
    files: [{ type: 'image', url: '/api/v1/files/a3/content' }],
    usage: { total_tokens: 25, total_duration: 1_000_000_000 },
  },
];
const CURRENT_BRANCH = ['u1', 'a2', 'u2', 'a3'].map((id) => BRANCHED.find((m) => m.id === id)!);
const chatBase = {
  id: 'cb',
  user_id: 'u1',
  title: 'branched',
  created_at: 1772073810,
  updated_at: 1772075572,
  archived: false,
};
/** The branched chat as OWUI 0.7.2 sends it: both fields. */
const BRANCHED_072 = {
  ...chatBase,
  chat: {
    models: ['m1'],
    history: { currentId: 'a3', messages: historyMap(BRANCHED) },
    messages: CURRENT_BRANCH,
  },
};
/** The same chat as OWUI 0.14.3 sends it after the upgrade: `history` only. */
const BRANCHED_0143 = {
  ...chatBase,
  chat: { models: ['m1'], history: { currentId: 'a3', messages: historyMap(BRANCHED) } },
};

describe('normalizeOwuiChat across Open WebUI 0.7.2 and 0.14.3 (D-06)', () => {
  it('reads a 0.14.3 chat (history only) exactly like its 0.7.2 list', () => {
    const fromList = normalizeOwuiChat(RAW_CHAT)!;
    const fromHistory = normalizeOwuiChat({
      ...RAW_CHAT,
      chat: {
        models: RAW_CHAT.chat.models,
        history: { currentId: 'm3', messages: historyMap(RAW_CHAT_HISTORY) },
      },
    })!;
    expect(fromHistory).toEqual(fromList);
    expect(fromHistory.messageCount).toBe(4);
    expect(fromHistory.imageCount).toBe(1); // the user upload still does not count
    expect(fromHistory.totalTokens).toBe(183);
    expect(fromHistory.totalDurationMs).toBe(91_332);
  });

  it('counts only the current branch of a branched chat, never the abandoned answers', () => {
    const c = normalizeOwuiChat(BRANCHED_0143)!;
    expect(c.messageCount).toBe(4); // u1, a2, u2, a3 (all 7 would be 7)
    expect(c.imageCount).toBe(1); // a3 only (all branches would be 3)
    expect(c.totalTokens).toBe(75); // 50 + 25 (all branches would be 1174)
    expect(c.totalDurationMs).toBe(3_000);
    expect(c.models.sort()).toEqual(['m1', 'm2']); // old-m and gone-m are on abandoned branches
    expect(c.primaryModel).toBe('m1'); // a tie: the first used on the branch, as with the 0.7.2 list
  });

  it('gives one and the same 0.7.2 chat the same counts before and after the switch to history', () => {
    const before = normalizeOwuiChat({
      ...chatBase,
      chat: { models: ['m1'], messages: CURRENT_BRANCH },
    })!;
    const parsed072 = parseOwuiChat(BRANCHED_072);
    const parsed0143 = parseOwuiChat(BRANCHED_0143);
    expect(parsed072.ok && parsed072.source).toBe('history');
    expect(parsed072.ok && parsed072.branchMismatch).toBe(false);
    expect(parsed0143.ok && parsed0143.source).toBe('history');
    expect(parsed072.ok && parsed072.chat).toEqual(before);
    expect(parsed0143.ok && parsed0143.chat).toEqual(before);
  });

  it('flags a 0.7.2 chat whose list and history disagree, and counts it from history', () => {
    const parsed = parseOwuiChat({
      ...BRANCHED_072,
      chat: { ...BRANCHED_072.chat, messages: BRANCHED },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.branchMismatch).toBe(true);
    expect(parsed.chat.messageCount).toBe(4);
  });

  it('counts an empty chat as zero in both versions', () => {
    const empty0143 = parseOwuiChat({
      ...chatBase,
      chat: { models: [], history: { messages: {}, currentId: null } },
    });
    const empty072 = parseOwuiChat({
      ...chatBase,
      chat: { models: [], history: { messages: {}, currentId: null }, messages: [] },
    });
    for (const parsed of [empty0143, empty072]) {
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      expect(parsed.chat.messageCount).toBe(0);
      expect(parsed.chat.imageCount).toBe(0);
      expect(parsed.chat.totalTokens).toBe(0);
      expect(parsed.chat.primaryModel).toBeNull();
    }
  });

  it('yields no row for an empty history whose currentId still names a message (rows missing)', () => {
    const raw = {
      ...chatBase,
      chat: { models: ['m1'], history: { messages: {}, currentId: 'a3' } },
    };
    expect(normalizeOwuiChat(raw)).toBeNull();
    expect(parseOwuiChat(raw)).toEqual({
      ok: false,
      owuiChatId: 'cb',
      problem: 'no-messages-field',
    });
  });

  it('yields no row for a chat with neither history.messages nor messages', () => {
    for (const chat of [
      { models: ['m1'] },
      { models: ['m1'], history: { currentId: 'x' } },
      null,
      undefined,
    ]) {
      const raw = { ...chatBase, chat };
      expect(normalizeOwuiChat(raw)).toBeNull();
      expect(parseOwuiChat(raw)).toEqual({
        ok: false,
        owuiChatId: 'cb',
        problem: 'no-messages-field',
      });
    }
  });

  it('uses the 0.7.2 list when history is empty but the list is not', () => {
    const c = normalizeOwuiChat({
      ...RAW_CHAT,
      chat: { ...RAW_CHAT.chat, history: { messages: {}, currentId: null } },
    })!;
    expect(c.messageCount).toBe(4);
  });

  it('falls back to the list, then the newest leaf, when currentId names no message', () => {
    const noCurrent = { currentId: 'missing', messages: historyMap(BRANCHED) };
    expect(
      owuiChatMessages({ id: 'cb', chat: { history: noCurrent, messages: CURRENT_BRANCH } }),
    ).toEqual({
      source: 'messages',
      messages: CURRENT_BRANCH,
    });
    // No list (0.14.3): Open WebUI's own rule, the newest leaf (a3, timestamp 16).
    const read = owuiChatMessages({
      id: 'cb',
      chat: { history: { ...noCurrent, currentId: null } },
    })!;
    expect(read.source).toBe('history');
    expect(read.messages.map((m) => m.id)).toEqual(['u1', 'a2', 'u2', 'a3']);
  });

  it('accepts a currentId stored with the chat-id row prefix and survives a parent loop', () => {
    const prefixed = owuiChatMessages({
      id: 'cb',
      chat: { history: { currentId: 'cb-a3', messages: historyMap(BRANCHED) } },
    })!;
    expect(prefixed.messages.map((m) => m.id)).toEqual(['u1', 'a2', 'u2', 'a3']);
    // The other way round: map keys with the row prefix, ids without it.
    const prefixedKeys = Object.fromEntries(
      Object.entries(historyMap(BRANCHED)).map(([k, m]) => [`cb-${k}`, m]),
    );
    const read = owuiChatMessages({
      id: 'cb',
      chat: { history: { currentId: 'a3', messages: prefixedKeys } },
    })!;
    expect(read.messages.map((m) => m.id)).toEqual(['u1', 'a2', 'u2', 'a3']);
    const loop = owuiChatMessages({
      id: 'cl',
      chat: {
        history: {
          currentId: 'b',
          messages: {
            a: { id: 'a', parentId: 'b', role: 'user' },
            b: { id: 'b', parentId: 'a', role: 'assistant', model: 'm' },
          },
        },
      },
    })!;
    expect(loop.messages.map((m) => m.id)).toEqual(['a', 'b']);
  });
});

describe('normalizeOwuiUser', () => {
  it('maps the identity fields, skips a user with no id', () => {
    expect(
      normalizeOwuiUser({ id: 'u1', name: 'Alice', email: 'a@x.test', role: 'admin' }),
    ).toEqual({
      id: 'u1',
      name: 'Alice',
      email: 'a@x.test',
      role: 'admin',
    });
    expect(normalizeOwuiUser({ name: 'nobody' })).toBeNull();
  });
});

/** A fake fetch that routes the two OWUI GETs to canned bodies. */
function stubFetch(routes: Record<string, { status?: number; body: unknown }>): typeof fetch {
  return (async (url: string) => {
    const path = new URL(url).pathname;
    const hit = routes[path];
    if (!hit) return { ok: false, status: 404, json: async () => ({}) } as Response;
    const status = hit.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => hit.body } as Response;
  }) as unknown as typeof fetch;
}

describe('OpenWebUiClient + fetchOwuiUsage', () => {
  const config = { baseUrl: 'http://owui.test', apiKey: 'k' };

  it('fetches + normalizes chats and users', async () => {
    const client = new OpenWebUiClient({
      ...config,
      fetch: stubFetch({
        '/api/v1/chats/all/db': { body: [RAW_CHAT] },
        '/api/v1/users/': {
          body: { users: [{ id: 'u1', name: 'Alice', email: 'a@x.test', role: 'admin' }] },
        },
      }),
    });
    const snap = await fetchOwuiUsage(client);
    expect(snap.chats).toHaveLength(1);
    expect(snap.chats[0]!.imageCount).toBe(1);
    expect(snap.users).toEqual([{ id: 'u1', name: 'Alice', email: 'a@x.test', role: 'admin' }]);
    expect(snap.chatErrors).toEqual([]);
    expect(snap.branchMismatches).toEqual([]);
  });

  it('reports a chat with no messages field as an error and gives it no row (D-06)', async () => {
    const client = new OpenWebUiClient({
      ...config,
      fetch: stubFetch({
        '/api/v1/chats/all/db': {
          body: [
            BRANCHED_0143,
            { ...chatBase, id: 'c-bad', chat: { models: ['m1'] } },
            { ...BRANCHED_072, id: 'c-diff', chat: { ...BRANCHED_072.chat, messages: BRANCHED } },
            { user_id: 'u1' }, // no id: nothing to key a row or an error on
          ],
        },
        '/api/v1/users/': { body: [] },
      }),
    });
    const snap = await fetchOwuiUsage(client);
    expect(snap.chats.map((c) => c.owuiChatId)).toEqual(['cb', 'c-diff']);
    expect(snap.chatErrors).toEqual([{ owuiChatId: 'c-bad', problem: 'no-messages-field' }]);
    expect(snap.branchMismatches).toEqual(['c-diff']);
  });

  it('tolerates a bare-array users endpoint', async () => {
    const client = new OpenWebUiClient({
      ...config,
      fetch: stubFetch({
        '/api/v1/chats/all/db': { body: [] },
        '/api/v1/users/': { body: [{ id: 'u9', name: 'Zed', email: 'z@x.test', role: 'user' }] },
      }),
    });
    const users = await client.getUsers();
    expect(users).toHaveLength(1);
  });

  it('degrades to an empty user set when the users read fails (chats still sync)', async () => {
    const client = new OpenWebUiClient({
      ...config,
      fetch: stubFetch({
        '/api/v1/chats/all/db': { body: [RAW_CHAT] },
        '/api/v1/users/': { status: 500, body: {} },
      }),
    });
    const snap = await fetchOwuiUsage(client);
    expect(snap.chats).toHaveLength(1);
    expect(snap.users).toEqual([]);
  });

  it('throws HTTP status when the chats read fails', async () => {
    const client = new OpenWebUiClient({
      ...config,
      fetch: stubFetch({ '/api/v1/chats/all/db': { status: 401, body: {} } }),
    });
    await expect(client.getAllChats()).rejects.toThrow(/HTTP 401/);
  });
});

describe('openWebUiClientFromEnv', () => {
  it('defaults the URL to the in-cluster DNS and requires the API key', () => {
    expect(() => openWebUiClientFromEnv({})).toThrow(OpenWebUiConfigError);
    expect(openWebUiClientFromEnv({ OPENWEBUI_API_KEY: 'k' })).toBeInstanceOf(OpenWebUiClient);
  });
});
