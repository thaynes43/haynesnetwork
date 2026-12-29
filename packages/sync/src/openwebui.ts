// ADR-044 / DESIGN-022 (PLAN-021) — the Open WebUI admin-API READ client + the raw-blob normalizer the
// `ai-usage-sync` mode uses. READ-ONLY by construction: only GETs OWUI's admin endpoints with the
// api-key bearer; it never mutates Open WebUI (CLAUDE.md rule 4 discipline for a non-*arr source).
//
// The two endpoints (verified against the running instance, OWUI 0.7.2, and the 0.14.3 source):
//   • GET /api/v1/chats/all/db — every chat: { id, user_id, title, created_at, updated_at, archived,
//     chat:{ models:[…], history:{ currentId, messages:{ [id]:{ id, parentId, role, model?, timestamp,
//     content, files?:[{type,url}], usage? } } }, messages?:[…] } }. created_at/updated_at are epoch SECONDS.
//     0.7.2 sends both `history.messages` (every branch: regenerated and edited answers too) and `messages`
//     (the current branch only). 0.14.3 keeps messages in its own `chat_message` table and rebuilds only
//     `history` for this response; `messages` is gone (DESIGN-022 D-06).
//   • GET /api/v1/users/       — { users:[{ id, name, email, role, … }] } (admin list; used to attribute
//     each chat's user_id to a name/email/role — surfaced only at the `full`/admin metrics level).
//
// IMAGE-GENERATION HEURISTIC (documented): an image generation is an ASSISTANT-role message whose
// `files[]` carries an entry of `type === 'image'` (url `/api/v1/files/{id}/content`). We count one per
// such entry. Only assistant-role messages are counted, so a user IMAGE UPLOAD (which attaches to a
// user-role message) is never miscounted as a generation. Verified: 27/27 observed image file entries
// were on assistant messages.
//
// WHICH MESSAGES COUNT (DESIGN-022 D-06): the chat's CURRENT BRANCH, the conversation as the person
// sees it, never the abandoned branches. It is read from `history`: from `currentId` up through each
// `parentId` to the first message. That is the same list 0.7.2 sends as `messages`, so a chat's counts do
// not move when Open WebUI drops that field. A chat with neither field is left out (its stored row is
// kept) and reported as an error for that chat: a missing field is never counted as zero messages.
import type { AiUsageChatInput, AiUsageUserInput } from '@hnet/domain';

/** In-cluster default (the OWUI service DNS); overridable via OPENWEBUI_URL. */
export const OPENWEBUI_CLUSTER_URL_DEFAULT = 'http://open-webui.ai.svc.cluster.local';

export class OpenWebUiConfigError extends Error {
  constructor(missing: string) {
    super(`Open WebUI config missing: ${missing}`);
    this.name = 'OpenWebUiConfigError';
  }
}

export interface OpenWebUiClientConfig {
  baseUrl: string;
  apiKey: string;
  /** Per-request timeout (ms); default 30s. */
  timeoutMs?: number;
  /** Injected fetch for tests; defaults to global fetch. */
  fetch?: typeof fetch;
}

// ── Raw OWUI wire shapes (only the fields we read) ────────────────────────────────────────────────
interface RawOwuiMessage {
  id?: string;
  /** The message this one answers or follows; null/absent on the first message (the root). */
  parentId?: string | null;
  role?: string;
  model?: string;
  content?: string;
  timestamp?: number;
  files?: Array<{ type?: string; url?: string } | null> | null;
  usage?: { total_tokens?: number; total_duration?: number } | null;
}
interface RawOwuiHistory {
  /** The leaf of the branch the person sees. */
  currentId?: string | null;
  /** Every message of every branch, keyed by message id. */
  messages?: Record<string, RawOwuiMessage | null> | null;
}
interface RawOwuiChat {
  id?: string;
  user_id?: string;
  title?: string | null;
  created_at?: number;
  updated_at?: number;
  archived?: boolean;
  chat?: {
    models?: string[] | null;
    history?: RawOwuiHistory | null;
    /** 0.7.2 only: the current branch as a list. */
    messages?: RawOwuiMessage[] | null;
  } | null;
}
interface RawOwuiUser {
  id?: string;
  name?: string | null;
  email?: string | null;
  role?: string | null;
}

export class OpenWebUiClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: OpenWebUiClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.apiKey = config.apiKey;
    this.timeoutMs = config.timeoutMs ?? 30_000;
    this.fetchImpl = config.fetch ?? fetch;
  }

  private async get<T>(path: string): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.apiKey}`, Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Open WebUI GET ${path} → HTTP ${res.status}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  /** GET /api/v1/chats/all/db — every chat with its blob (admin api-key gated). */
  async getAllChats(): Promise<RawOwuiChat[]> {
    const body = await this.get<RawOwuiChat[]>('/api/v1/chats/all/db');
    return Array.isArray(body) ? body : [];
  }

  /** GET /api/v1/users/ — the admin user list ({ users:[…] } or a bare array, tolerated). */
  async getUsers(): Promise<RawOwuiUser[]> {
    const body = await this.get<RawOwuiUser[] | { users?: RawOwuiUser[] }>('/api/v1/users/');
    if (Array.isArray(body)) return body;
    return Array.isArray(body?.users) ? body.users : [];
  }
}

/** Build the read client from env (OPENWEBUI_URL default = the in-cluster service DNS; OPENWEBUI_API_KEY
 *  required — throws OpenWebUiConfigError naming the absent variable, never its value). */
export function openWebUiClientFromEnv(
  env: Record<string, string | undefined> = process.env,
): OpenWebUiClient {
  const baseUrl = env.OPENWEBUI_URL?.trim() || OPENWEBUI_CLUSTER_URL_DEFAULT;
  const apiKey = env.OPENWEBUI_API_KEY?.trim() ?? '';
  if (!apiKey) throw new OpenWebUiConfigError('OPENWEBUI_API_KEY');
  return new OpenWebUiClient({ baseUrl, apiKey });
}

/** Epoch-seconds (OWUI) → Date; tolerant of missing/0 (falls back to `now`). */
function secondsToDate(seconds: number | undefined, fallback: Date): Date {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return fallback;
  return new Date(seconds * 1000);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Where a chat's counted messages came from. */
export type OwuiMessageSource = 'history' | 'messages';

export interface OwuiChatMessages {
  source: OwuiMessageSource;
  /** The current branch, first message first. */
  messages: RawOwuiMessage[];
}

/** Look a message id up in the history map; tolerates the `<chatId>-` row prefix on either side. */
function historyKey(
  map: Record<string, RawOwuiMessage | null>,
  id: unknown,
  chatId: string,
): string | null {
  if (typeof id !== 'string' || !id) return null;
  if (Object.hasOwn(map, id)) return id;
  const prefix = `${chatId}-`;
  if (id.startsWith(prefix) && Object.hasOwn(map, id.slice(prefix.length)))
    return id.slice(prefix.length);
  if (Object.hasOwn(map, `${prefix}${id}`)) return `${prefix}${id}`;
  return null;
}

/** The branch ending at `leafId`, first message first. Stops at a missing parent or a parent loop. */
function branchTo(
  map: Record<string, RawOwuiMessage | null>,
  leafId: string,
  chatId: string,
): RawOwuiMessage[] {
  const branch: RawOwuiMessage[] = [];
  const seen = new Set<string>();
  let key: string | null = leafId;
  while (key !== null && !seen.has(key)) {
    seen.add(key);
    const message: RawOwuiMessage | null | undefined = map[key];
    if (!isRecord(message)) break;
    branch.push(message);
    key = historyKey(map, message.parentId, chatId);
  }
  return branch.reverse();
}

/** Open WebUI's own choice when `currentId` is missing (its migration 9a1b2c3d4e5f): the newest leaf. */
function newestLeaf(map: Record<string, RawOwuiMessage | null>, chatId: string): string | null {
  const keys = Object.keys(map).filter((k) => isRecord(map[k]));
  if (keys.length === 0) return null;
  const parents = new Set<string>();
  for (const k of keys) {
    const parent = historyKey(map, map[k]!.parentId, chatId);
    if (parent !== null) parents.add(parent);
  }
  const leaves = keys.filter((k) => !parents.has(k));
  const pool = leaves.length > 0 ? leaves : keys;
  const time = (k: string): number => {
    const t = map[k]!.timestamp;
    return typeof t === 'number' && Number.isFinite(t) ? t : 0;
  };
  // The first of equals wins (Python's max does the same), so the choice is stable.
  return pool.reduce((best, k) => (time(k) > time(best) ? k : best));
}

/**
 * DESIGN-022 D-06 — the messages to count for one chat: its CURRENT BRANCH, first message first.
 *
 * `history.messages` is used when it holds messages: the branch runs from `history.currentId` up through
 * each `parentId`. When `currentId` does not name a message, the legacy `messages` list is used if the chat
 * has one (0.7.2), else Open WebUI's own fallback, the newest leaf. An empty `history.messages` is a chat
 * with no messages yet, unless a legacy list holds some. Returns null when the chat has neither field
 * (a shape this client does not know), or an empty `history.messages` whose `currentId` still names a
 * message (its message rows are missing): the caller must keep what it stored, never count zero.
 */
export function owuiChatMessages(raw: RawOwuiChat): OwuiChatMessages | null {
  const chat = isRecord(raw.chat) ? raw.chat : null;
  if (chat === null) return null;
  const chatId = typeof raw.id === 'string' ? raw.id : '';
  const list = Array.isArray(chat.messages) ? chat.messages : null;
  const history = isRecord(chat.history) ? (chat.history as RawOwuiHistory) : null;
  const map =
    history !== null && isRecord(history.messages)
      ? (history.messages as Record<string, RawOwuiMessage | null>)
      : null;

  if (map !== null && Object.keys(map).length > 0) {
    const current = historyKey(map, history!.currentId, chatId);
    if (current !== null) return { source: 'history', messages: branchTo(map, current, chatId) };
    if (list !== null) return { source: 'messages', messages: list };
    const leaf = newestLeaf(map, chatId);
    return { source: 'history', messages: leaf === null ? [] : branchTo(map, leaf, chatId) };
  }
  if (list !== null) return { source: 'messages', messages: list };
  if (map !== null) {
    // 0.14.3 sets currentId from the chat row and messages from its chat_message rows: a named current
    // message with no messages at all means the rows are missing, not that the chat is empty.
    const currentId = history!.currentId;
    if (typeof currentId === 'string' && currentId.length > 0) return null;
    return { source: 'history', messages: [] };
  }
  return null;
}

interface MessageTotals {
  messageCount: number;
  imageCount: number;
  totalTokens: number;
  totalDurationNs: number;
  /** Assistant model → assistant messages, in first-use order (the primary-model tie-break). */
  modelCounts: Map<string, number>;
}

function totalsOf(messages: ReadonlyArray<RawOwuiMessage | null>): MessageTotals {
  const modelCounts = new Map<string, number>();
  let imageCount = 0;
  let totalTokens = 0;
  let totalDurationNs = 0;
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'assistant') {
      if (typeof m.model === 'string' && m.model) {
        modelCounts.set(m.model, (modelCounts.get(m.model) ?? 0) + 1);
      }
      if (Array.isArray(m.files)) {
        for (const f of m.files) {
          if (f && typeof f === 'object' && f.type === 'image') imageCount += 1;
        }
      }
      if (m.usage) {
        if (typeof m.usage.total_tokens === 'number') totalTokens += m.usage.total_tokens;
        if (typeof m.usage.total_duration === 'number') totalDurationNs += m.usage.total_duration;
      }
    }
  }
  return { messageCount: messages.length, imageCount, totalTokens, totalDurationNs, modelCounts };
}

/** Why a chat was left out of this cycle's upsert (its stored row stays as it is). */
export type OwuiChatProblem = 'no-messages-field';

export type OwuiChatParse =
  | {
      ok: true;
      chat: AiUsageChatInput;
      source: OwuiMessageSource;
      /** 0.7.2 only: the history's current branch and the `messages` list give different totals. */
      branchMismatch: boolean;
    }
  | { ok: false; owuiChatId: string | null; problem: 'no-id' | OwuiChatProblem };

/**
 * Reduce one raw OWUI chat to the aggregates the mirror stores (the image-gen heuristic + duration/token
 * sums over the current branch, D-06). A chat with no id, or with neither `history.messages` nor
 * `messages`, is not ok: it yields no row. `primaryModel` = the most-used assistant model, else the
 * chat's first declared model.
 */
export function parseOwuiChat(raw: RawOwuiChat, now: Date = new Date()): OwuiChatParse {
  if (!raw.id || typeof raw.id !== 'string')
    return { ok: false, owuiChatId: null, problem: 'no-id' };
  const read = owuiChatMessages(raw);
  if (read === null) return { ok: false, owuiChatId: raw.id, problem: 'no-messages-field' };

  const totals = totalsOf(read.messages);
  let branchMismatch = false;
  if (read.source === 'history' && Array.isArray(raw.chat?.messages)) {
    const legacy = totalsOf(raw.chat!.messages!);
    branchMismatch =
      legacy.messageCount !== totals.messageCount ||
      legacy.imageCount !== totals.imageCount ||
      legacy.totalTokens !== totals.totalTokens ||
      legacy.totalDurationNs !== totals.totalDurationNs;
  }

  // Distinct models: the chat's declared list ∪ the per-assistant-message models.
  const declared = Array.isArray(raw.chat?.models)
    ? raw.chat!.models!.filter((x): x is string => typeof x === 'string' && x.length > 0)
    : [];
  const models = Array.from(new Set([...declared, ...totals.modelCounts.keys()]));

  // Primary = the most-used assistant model; else the first declared model; else null.
  let primaryModel: string | null = declared[0] ?? null;
  let best = -1;
  for (const [model, n] of totals.modelCounts) {
    if (n > best) {
      best = n;
      primaryModel = model;
    }
  }

  const createdAt = secondsToDate(raw.created_at, now);
  const updatedAt = secondsToDate(raw.updated_at, createdAt);

  return {
    ok: true,
    source: read.source,
    branchMismatch,
    chat: {
      owuiChatId: raw.id,
      owuiUserId: typeof raw.user_id === 'string' ? raw.user_id : '',
      title: typeof raw.title === 'string' ? raw.title : null,
      models,
      primaryModel,
      messageCount: totals.messageCount,
      imageCount: totals.imageCount,
      totalTokens: totals.totalTokens,
      totalDurationMs: Math.round(totals.totalDurationNs / 1_000_000),
      chatCreatedAt: createdAt,
      chatUpdatedAt: updatedAt,
      archived: raw.archived === true,
    },
  };
}

/** The mirror row for one raw chat, or null when it yields none (no id, or no messages field). */
export function normalizeOwuiChat(
  raw: RawOwuiChat,
  now: Date = new Date(),
): AiUsageChatInput | null {
  const parsed = parseOwuiChat(raw, now);
  return parsed.ok ? parsed.chat : null;
}

export function normalizeOwuiUser(raw: RawOwuiUser): AiUsageUserInput | null {
  if (!raw.id || typeof raw.id !== 'string') return null;
  return {
    id: raw.id,
    name: typeof raw.name === 'string' ? raw.name : null,
    email: typeof raw.email === 'string' ? raw.email : null,
    role: typeof raw.role === 'string' ? raw.role : null,
  };
}

export interface OwuiUsageFetch {
  chats: AiUsageChatInput[];
  users: AiUsageUserInput[];
  /** Chats left out of this cycle's upsert, each an error for that chat: its stored row (counts included)
   *  is kept as it is. A chat with no id is not listed (it has nothing to key a row on). */
  chatErrors: Array<{ owuiChatId: string; problem: OwuiChatProblem }>;
  /** 0.7.2 only: chats whose history branch and `messages` list disagree (counted from history). */
  branchMismatches: string[];
}

/** Fetch + normalize the OWUI usage snapshot (chats + users) the `ai-usage-sync` mode hands to the
 *  @hnet/domain syncAiUsage single-writer. Users are best-effort — a users read failure degrades to an
 *  empty user set (chats still sync; attribution is simply unresolved that cycle). */
export async function fetchOwuiUsage(
  client: OpenWebUiClient,
  now: Date = new Date(),
): Promise<OwuiUsageFetch> {
  const rawChats = await client.getAllChats();
  let rawUsers: RawOwuiUser[] = [];
  try {
    rawUsers = await client.getUsers();
  } catch {
    rawUsers = []; // attribution unavailable this cycle — chats still sync
  }
  const chats: AiUsageChatInput[] = [];
  const chatErrors: OwuiUsageFetch['chatErrors'] = [];
  const branchMismatches: string[] = [];
  for (const raw of rawChats) {
    if (!raw || typeof raw !== 'object') continue;
    const parsed = parseOwuiChat(raw, now);
    if (parsed.ok) {
      chats.push(parsed.chat);
      if (parsed.branchMismatch) branchMismatches.push(parsed.chat.owuiChatId);
    } else if (parsed.problem !== 'no-id' && parsed.owuiChatId !== null) {
      chatErrors.push({ owuiChatId: parsed.owuiChatId, problem: parsed.problem });
    }
  }
  const users = rawUsers
    .map((u) => normalizeOwuiUser(u))
    .filter((u): u is AiUsageUserInput => u !== null);
  return { chats, users, chatErrors, branchMismatches };
}
