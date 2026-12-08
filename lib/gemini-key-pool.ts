import { getPacificDayInfo } from './pacific-time';

// List of active supported Gemini models with automatic cascading fallback
export const CANDIDATE_MODELS = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite',
  'gemini-flash-latest',
];

// Lightweight task routing: keeps gemini-4-hydrogen's 20 req/day/project Free Tier budget reserved for primary Vision/Storyboard generation
export const LITE_FIRST_CANDIDATE_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3-flash-preview',
  'gemini-flash-latest',
  'gemini-4-hydrogen',
];

export type GeminiModelTier = 'primary' | 'lite_first';

export interface GeminiKeySlot {
  slotIndex: number; // 1-based slot number
  sourceName: string; // Env var name (never contains secret value)
  groupName: string; // Base env var name (e.g. GEMINI_API_KEY2)
  fingerprint: string; // Non-reversible short FNV-1a hash
  apiKey: string;
}

interface KeyCooldownEntry {
  until: number;
  failedAt: number;
  reason: '429' | 'auth' | '503';
}

interface ModelQuotaObservation {
  usedTodayCount: number;
  observedDailyLimit: number | null;
  observedRpmLimit: number | null;
  quotaScope: 'daily_free_tier' | 'rate_limit' | null;
  retryAfterAt: number | null;
  lastErrorSnippet?: string;
  lastUpdatedAt: string;
}

interface GeminiKeyPoolRuntimeState {
  pacificDate: string;
  lastAutoResetAt: string | null;
  autoResetCount: number;
  lastPoolSignature: string;
  lastHealthyFingerprintByModel: Record<string, string | null>;
  roundRobinCursorByModel: Record<string, number>;
  authCooldowns: Record<string, KeyCooldownEntry>;
  modelCooldowns: Record<string, KeyCooldownEntry>;
  modelQuotaStats: Record<string, ModelQuotaObservation>;
  modelOverloadUntil: Record<string, number>;
  lastModelSuccessAt: Record<string, number>;
}

const KEY_POOL_GLOBAL_KEY = '__ugcGeminiKeyPoolStateV3__';

function ensureDailyQuotaStateCurrent(state: GeminiKeyPoolRuntimeState, nowMs = Date.now()): void {
  const { pacificDate } = getPacificDayInfo(nowMs);
  if (state.pacificDate !== pacificDate) {
    state.pacificDate = pacificDate;
    state.lastAutoResetAt = new Date(nowMs).toISOString();
    state.autoResetCount += 1;
    state.modelCooldowns = {};
    state.modelQuotaStats = {};
    state.roundRobinCursorByModel = {};
    if (typeof window === 'undefined') {
      console.info(
        `[Gemini Quota] Auto-reset kuota harian (${pacificDate} PT): cooldown 429 & counter pemakaian telah di-reset.`
      );
    }
  }
}

function getKeyPoolState(): GeminiKeyPoolRuntimeState {
  const g = globalThis as unknown as Record<string, GeminiKeyPoolRuntimeState | undefined>;
  const { pacificDate } = getPacificDayInfo();
  if (!g[KEY_POOL_GLOBAL_KEY]) {
    g[KEY_POOL_GLOBAL_KEY] = {
      pacificDate,
      lastAutoResetAt: null,
      autoResetCount: 0,
      lastPoolSignature: '',
      lastHealthyFingerprintByModel: {},
      roundRobinCursorByModel: {},
      authCooldowns: {},
      modelCooldowns: {},
      modelQuotaStats: {},
      modelOverloadUntil: {},
      lastModelSuccessAt: {},
    };
  }
  const state = g[KEY_POOL_GLOBAL_KEY]!;
  if (!state.modelOverloadUntil) state.modelOverloadUntil = {};
  if (!state.lastModelSuccessAt) state.lastModelSuccessAt = {};
  ensureDailyQuotaStateCurrent(state);
  return state;
}

export function markModelOverloaded(model: string, durationMs = 25_000): void {
  const state = getKeyPoolState();
  const until = Date.now() + Math.max(5_000, durationMs);
  state.modelOverloadUntil[model] = Math.max(state.modelOverloadUntil[model] || 0, until);
}

export function getOrderedCandidateModels(baseModels: string[] = CANDIDATE_MODELS): string[] {
  const state = getKeyPoolState();
  const now = Date.now();
  const healthy: string[] = [];
  const overloaded: string[] = [];
  for (const m of baseModels) {
    const ovUntil = state.modelOverloadUntil[m] || 0;
    if (ovUntil > now) {
      overloaded.push(m);
    } else {
      healthy.push(m);
    }
  }
  overloaded.sort((a, b) => (state.modelOverloadUntil[a] || 0) - (state.modelOverloadUntil[b] || 0));
  return [...healthy, ...overloaded];
}

export function getCandidateModelsForTier(tier: GeminiModelTier = 'primary'): string[] {
  const base = tier === 'lite_first' ? LITE_FIRST_CANDIDATE_MODELS : CANDIDATE_MODELS;
  return getOrderedCandidateModels(base);
}

export function modelCooldownKey(fingerprint: string, model: string): string {
  return `${fingerprint}::${model}`;
}

function parseQuotaErrorDetails(errMsg: string): {
  retryAfterMs: number | null;
  observedDailyLimit: number | null;
  isDailyQuota: boolean;
} {
  const msg = errMsg || '';
  const lower = msg.toLowerCase();

  let retryAfterMs: number | null = null;
  const retryMatch = msg.match(
    /Please retry in\s+(?:(\d+)h)?(?:(\d+)m)?([\d.]+)s/i
  );
  if (retryMatch) {
    const h = Number(retryMatch[1] || 0);
    const m = Number(retryMatch[2] || 0);
    const s = Number(retryMatch[3] || 0);
    const totalMs = Math.round((h * 3600 + m * 60 + s) * 1000);
    if (Number.isFinite(totalMs) && totalMs > 0) {
      retryAfterMs = totalMs;
    }
  }

  let observedDailyLimit: number | null = null;
  const limitMatch = msg.match(/\blimit:\s*(\d+)/i);
  if (limitMatch) {
    observedDailyLimit = Number(limitMatch[1]);
  }

  const isDailyQuota =
    lower.includes('per day') ||
    lower.includes('free_tier_requests') ||
    lower.includes('limit: 0') ||
    lower.includes('check your plan') ||
    (retryAfterMs !== null && retryAfterMs >= 15 * 60_000);

  return { retryAfterMs, observedDailyLimit, isDailyQuota };
}

function keyFingerprint(apiKey: string): string {
  let hash = 2166136261;
  for (let i = 0; i < apiKey.length; i++) {
    hash ^= apiKey.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fp_${(hash >>> 0).toString(16)}`;
}

function isUsableApiKeyToken(raw: string): boolean {
  const k = raw.trim();
  if (!k || k.length < 12) return false;
  const lower = k.toLowerCase();
  if (
    lower === 'undefined' ||
    lower === 'null' ||
    lower.includes('my_gemini_api_key') ||
    lower.includes('your_api_key') ||
    lower.includes('placeholder')
  ) {
    return false;
  }
  return true;
}

function splitMultiKeyValue(rawValue: string): string[] {
  return rawValue
    .split(/[\r\n,;]+/)
    .map((part) => part.trim().replace(/^["']|["']$/g, '').trim())
    .filter(isUsableApiKeyToken);
}

function compareKeyEnvNames(a: string, b: string): number {
  const priority = (name: string): [number, number, string] => {
    if (name === 'GEMINI_API_KEY') return [0, 0, name];
    if (name === 'GEMINI_API_KEYS') return [1, 0, name];
    const gemNum = name.match(/^GEMINI_API_KEY_?(\d+)$/i);
    if (gemNum) return [2, Number(gemNum[1]), name];
    if (name.startsWith('GEMINI_API_KEY_')) return [3, 0, name];
    if (name === 'GOOGLE_API_KEY') return [4, 0, name];
    if (name === 'GOOGLE_API_KEYS') return [5, 0, name];
    const gglNum = name.match(/^GOOGLE_API_KEY_?(\d+)$/i);
    if (gglNum) return [6, Number(gglNum[1]), name];
    if (name.startsWith('GOOGLE_API_KEY_')) return [7, 0, name];
    if (name === 'API_KEY') return [8, 0, name];
    if (name === 'API_KEYS') return [9, 0, name];
    const apiNum = name.match(/^API_KEY_?(\d+)$/i);
    if (apiNum) return [10, Number(apiNum[1]), name];
    return [11, 0, name];
  };
  const pa = priority(a);
  const pb = priority(b);
  if (pa[0] !== pb[0]) return pa[0] - pb[0];
  if (pa[1] !== pb[1]) return pa[1] - pb[1];
  return pa[2].localeCompare(pb[2]);
}

/**
 * Collects all distinct Gemini API keys from server environment secrets plus duplicate metadata.
 */
export function collectGeminiApiKeyPoolWithMeta(): {
  slots: GeminiKeySlot[];
  duplicateSources: string[];
  envGroups: string[];
} {
  if (typeof process === 'undefined' || !process.env) {
    return { slots: [], duplicateSources: [], envGroups: [] };
  }

  const candidateEnvNames = Object.keys(process.env)
    .filter((name) =>
      /^(?:GEMINI_API_KEY(?:S|_.*|\d+)?|GOOGLE_API_KEY(?:S|_.*|\d+)?|API_KEY(?:S|_.*|\d+)?)$/i.test(
        name
      )
    )
    .sort(compareKeyEnvNames);

  const seenKeys = new Set<string>();
  const slots: GeminiKeySlot[] = [];
  const duplicateSources: string[] = [];
  const envGroups: string[] = [];

  for (const envName of candidateEnvNames) {
    const rawVal = process.env[envName];
    if (!rawVal) continue;
    const tokens = splitMultiKeyValue(rawVal);
    if (tokens.length > 0) envGroups.push(envName);
    tokens.forEach((token, idx) => {
      const sourceLabel = tokens.length > 1 ? `${envName}[${idx + 1}]` : envName;
      if (seenKeys.has(token)) {
        duplicateSources.push(sourceLabel);
        return;
      }
      seenKeys.add(token);
      slots.push({
        slotIndex: slots.length + 1,
        sourceName: sourceLabel,
        groupName: envName,
        fingerprint: keyFingerprint(token),
        apiKey: token,
      });
    });
  }

  return { slots, duplicateSources, envGroups };
}

/**
 * Collects all distinct Gemini API keys from server environment secrets.
 */
export function collectGeminiApiKeyPool(): GeminiKeySlot[] {
  return collectGeminiApiKeyPoolWithMeta().slots;
}

function interleaveByGroup(slots: GeminiKeySlot[]): GeminiKeySlot[] {
  const buckets = new Map<string, GeminiKeySlot[]>();
  for (const s of slots) {
    const arr = buckets.get(s.groupName) || [];
    arr.push(s);
    buckets.set(s.groupName, arr);
  }
  const queues = Array.from(buckets.values());
  const out: GeminiKeySlot[] = [];
  let idx = 0;
  let added = true;
  while (added) {
    added = false;
    for (const q of queues) {
      if (idx < q.length) {
        out.push(q[idx]);
        added = true;
      }
    }
    idx++;
  }
  return out;
}

function syncPoolStateWithActiveSlots(slots: GeminiKeySlot[], now: number): void {
  const state = getKeyPoolState();
  const activeSet = new Set(slots.map((s) => s.fingerprint));
  const signature = slots.map((s) => `${s.sourceName}:${s.fingerprint}`).join('|');

  if (state.lastPoolSignature && state.lastPoolSignature !== signature) {
    state.roundRobinCursorByModel = {};
    state.modelQuotaStats = {};
  }
  state.lastPoolSignature = signature;

  for (const [fp, entry] of Object.entries(state.authCooldowns)) {
    if (entry.until <= now || !activeSet.has(fp)) delete state.authCooldowns[fp];
  }
  for (const [key, entry] of Object.entries(state.modelCooldowns)) {
    const fp = key.split('::')[0];
    if (entry.until <= now || !activeSet.has(fp)) delete state.modelCooldowns[key];
  }
  for (const [model, fp] of Object.entries(state.lastHealthyFingerprintByModel)) {
    if (fp && !activeSet.has(fp)) {
      state.lastHealthyFingerprintByModel[model] = null;
    }
  }
}

export function getOrderedKeyPoolForModel(
  slots: GeminiKeySlot[],
  model: string,
  advanceCursor = false
): {
  readyKeys: GeminiKeySlot[];
  cooledKeys: GeminiKeySlot[];
  authInvalidKeys: GeminiKeySlot[];
} {
  if (slots.length === 0) return { readyKeys: [], cooledKeys: [], authInvalidKeys: [] };

  const state = getKeyPoolState();
  const now = Date.now();
  syncPoolStateWithActiveSlots(slots, now);

  const interleaved = interleaveByGroup(slots);
  const authInvalidKeys: GeminiKeySlot[] = [];
  const rawCooled: GeminiKeySlot[] = [];
  const rawReady: GeminiKeySlot[] = [];

  for (const slot of interleaved) {
    const authCd = state.authCooldowns[slot.fingerprint];
    if (authCd && authCd.until > now) {
      authInvalidKeys.push(slot);
      continue;
    }
    const modelCd = state.modelCooldowns[modelCooldownKey(slot.fingerprint, model)];
    if (modelCd && modelCd.until > now) {
      rawCooled.push(slot);
    } else {
      rawReady.push(slot);
    }
  }

  let readyKeys = rawReady;
  if (rawReady.length > 1) {
    const cur = state.roundRobinCursorByModel[model] || 0;
    const offset = cur % rawReady.length;
    readyKeys = [...rawReady.slice(offset), ...rawReady.slice(0, offset)];
    if (advanceCursor) {
      state.roundRobinCursorByModel[model] = (offset + 1) % rawReady.length;
    }
  }

  const cooledKeys = [...rawCooled].sort((a, b) => {
    const fa = state.modelCooldowns[modelCooldownKey(a.fingerprint, model)]?.failedAt || 0;
    const fb = state.modelCooldowns[modelCooldownKey(b.fingerprint, model)]?.failedAt || 0;
    return fa - fb;
  });

  return { readyKeys, cooledKeys, authInvalidKeys };
}

export function markKeyModelHealthy(slot: GeminiKeySlot, model: string, countUsage = true): void {
  const state = getKeyPoolState();
  state.lastHealthyFingerprintByModel[model] = slot.fingerprint;
  state.lastModelSuccessAt[model] = Date.now();
  delete state.modelOverloadUntil[model];
  delete state.authCooldowns[slot.fingerprint];
  delete state.modelCooldowns[modelCooldownKey(slot.fingerprint, model)];
  const prev = state.modelQuotaStats[model] || {
    usedTodayCount: 0,
    observedDailyLimit: null,
    observedRpmLimit: null,
    quotaScope: null,
    retryAfterAt: null,
    lastUpdatedAt: new Date().toISOString(),
  };
  state.modelQuotaStats[model] = {
    ...prev,
    usedTodayCount: countUsage ? prev.usedTodayCount + 1 : prev.usedTodayCount,
    retryAfterAt: null,
    lastUpdatedAt: new Date().toISOString(),
  };
}

export function markKeyCooldown(
  slot: GeminiKeySlot,
  reason: '429' | 'auth' | '503',
  model: string,
  errMsg = ''
): void {
  const state = getKeyPoolState();
  const now = Date.now();
  const { nextDailyResetMs } = getPacificDayInfo(now);

  if (reason === 'auth') {
    state.authCooldowns[slot.fingerprint] = {
      until: now + 900_000,
      failedAt: now,
      reason: 'auth',
    };
    return;
  }

  const parsed = parseQuotaErrorDetails(errMsg);
  let durationMs = 90_000;
  if (reason === '429') {
    if (parsed.isDailyQuota) {
      const targetRetryMs = parsed.retryAfterMs
        ? Math.min(parsed.retryAfterMs, Math.max(60_000, nextDailyResetMs - now))
        : Math.max(60_000, nextDailyResetMs - now);
      durationMs = Math.max(60_000, targetRetryMs);
    } else if (parsed.retryAfterMs) {
      durationMs = Math.min(Math.max(15_000, parsed.retryAfterMs), 180_000);
    }

    const prev = state.modelQuotaStats[model] || {
      usedTodayCount: 0,
      observedDailyLimit: null,
      observedRpmLimit: null,
      quotaScope: null,
      retryAfterAt: null,
      lastUpdatedAt: new Date(now).toISOString(),
    };
    state.modelQuotaStats[model] = {
      usedTodayCount: prev.usedTodayCount,
      observedDailyLimit:
        parsed.isDailyQuota && parsed.observedDailyLimit !== null
          ? parsed.observedDailyLimit
          : prev.observedDailyLimit,
      observedRpmLimit:
        !parsed.isDailyQuota && parsed.observedDailyLimit !== null
          ? parsed.observedDailyLimit
          : prev.observedRpmLimit,
      quotaScope: parsed.isDailyQuota ? 'daily_free_tier' : 'rate_limit',
      retryAfterAt: now + durationMs,
      lastErrorSnippet: errMsg.slice(0, 140),
      lastUpdatedAt: new Date(now).toISOString(),
    };
  } else if (reason === '503') {
    durationMs = 15_000;
  }

  state.modelCooldowns[modelCooldownKey(slot.fingerprint, model)] = {
    until: now + durationMs,
    failedAt: now,
    reason,
  };
}

export function hasConfiguredGeminiKeys(): boolean {
  return collectGeminiApiKeyPool().length > 0;
}

export function getGeminiQuotaSummary() {
  const { slots: pool } = collectGeminiApiKeyPoolWithMeta();
  const state = getKeyPoolState();
  const now = Date.now();
  syncPoolStateWithActiveSlots(pool, now);
  const ptInfo = getPacificDayInfo(now);

  const validSlots = pool.filter((slot) => {
    const authCd = state.authCooldowns[slot.fingerprint];
    return !(authCd && authCd.until > now);
  });

  const perModel = CANDIDATE_MODELS.map((model) => {
    let readyKeys = 0;
    let exhaustedKeys = 0;
    let earliestRecoveryMs: number | null = null;

    for (const slot of validSlots) {
      const mCd = state.modelCooldowns[modelCooldownKey(slot.fingerprint, model)];
      if (mCd && mCd.until > now) {
        exhaustedKeys++;
        if (earliestRecoveryMs === null || mCd.until < earliestRecoveryMs) {
          earliestRecoveryMs = mCd.until;
        }
      } else {
        readyKeys++;
      }
    }

    const obs = state.modelQuotaStats[model];
    const usedToday = obs?.usedTodayCount || 0;
    const observedDailyLimit = obs?.observedDailyLimit ?? null;
    const observedRpmLimit = obs?.observedRpmLimit ?? null;
    const status =
      validSlots.length === 0
        ? ('no_valid_keys' as const)
        : readyKeys > 0
        ? ('available' as const)
        : obs?.quotaScope === 'daily_free_tier'
        ? ('daily_exhausted_until_reset' as const)
        : ('rate_limited' as const);

    const remainingEstimate =
      status === 'daily_exhausted_until_reset'
        ? 0
        : observedDailyLimit !== null
        ? Math.max(0, observedDailyLimit - usedToday)
        : null;

    const summaryNote =
      status === 'available'
        ? exhaustedKeys > 0 && observedDailyLimit !== null
          ? `${readyKeys}/${validSlots.length} key siap (sebagian project sudah limit ${observedDailyLimit}/hari; grup key aktif tetap tersedia)`
          : observedRpmLimit !== null
          ? `${readyKeys}/${validSlots.length} key siap (batas kecepatan ${observedRpmLimit} RPM/project; terpakai ${usedToday} request di sesi ini)`
          : `${readyKeys}/${validSlots.length} key siap (${usedToday} request sukses di sesi ini)`
        : status === 'daily_exhausted_until_reset'
        ? `Kuota harian habis (${observedDailyLimit ?? '?'} req/hari per project). Auto-reset pukul ${ptInfo.nextDailyResetWib} (${ptInfo.resetsIn} lagi).`
        : status === 'rate_limited'
        ? `Semua ${validSlots.length} key sedang cooldown sementara (${observedRpmLimit ? `${observedRpmLimit} RPM` : '503/RPM'}), pulih otomatis sebentar lagi.`
        : 'Tidak ada key valid tersedia.';

    return {
      model,
      status,
      readyKeys,
      exhaustedKeys,
      validKeysTotal: validSlots.length,
      usedTodayCount: usedToday,
      observedDailyLimit,
      observedRpmLimit,
      estimatedRemaining: exhaustedKeys > 0 && status === 'available' ? null : remainingEstimate,
      earliestRecoveryIso: earliestRecoveryMs ? new Date(earliestRecoveryMs).toISOString() : null,
      summaryNote,
    };
  });

  const agentQuotaNote = perModel
    .map((m) => `${m.model}: ${m.summaryNote}`)
    .join(' | ');

  return {
    pacificDate: ptInfo.pacificDate,
    nextDailyResetIso: ptInfo.nextDailyResetIso,
    nextDailyResetWib: ptInfo.nextDailyResetWib,
    resetsIn: ptInfo.resetsIn,
    autoResetCount: state.autoResetCount,
    lastAutoResetAt: state.lastAutoResetAt,
    perModel,
    agentQuotaNote,
  };
}

export function getGeminiPoolHealth() {
  const { slots: pool, duplicateSources, envGroups } = collectGeminiApiKeyPoolWithMeta();
  const state = getKeyPoolState();
  const now = Date.now();
  syncPoolStateWithActiveSlots(pool, now);

  const keySources = pool.map((slot) => {
    const authCd = state.authCooldowns[slot.fingerprint];
    if (authCd && authCd.until > now) {
      return {
        slot: slot.slotIndex,
        source: slot.sourceName,
        status: 'cooldown-auth' as const,
        readyModels: [] as string[],
      };
    }

    const readyModels: string[] = [];
    let lastReason: '429' | '503' | null = null;
    for (const model of CANDIDATE_MODELS) {
      const mCd = state.modelCooldowns[modelCooldownKey(slot.fingerprint, model)];
      if (mCd && mCd.until > now) {
        lastReason = mCd.reason === '503' ? '503' : '429';
      } else {
        readyModels.push(model);
      }
    }

    const status =
      readyModels.length > 0
        ? ('ready' as const)
        : lastReason === '503'
        ? ('cooldown-503' as const)
        : ('cooldown-429' as const);

    return {
      slot: slot.slotIndex,
      source: slot.sourceName,
      status,
      readyModels,
    };
  });

  const readyKeyCount = keySources.filter((k) => k.status === 'ready').length;
  const invalidKeySources = keySources.filter((k) => k.status === 'cooldown-auth').map((k) => k.source);
  const lastHealthyFp =
    CANDIDATE_MODELS.map((m) => state.lastHealthyFingerprintByModel[m]).find(Boolean) || null;
  const activeSlot =
    pool.find((s) => s.fingerprint === lastHealthyFp)?.slotIndex ||
    (pool.length > 0 ? pool[0].slotIndex : null);

  return {
    hasApiKey: pool.length > 0,
    configuredKeyCount: pool.length,
    envGroups,
    duplicateCount: duplicateSources.length,
    duplicateSources,
    readyKeyCount,
    cooldownKeyCount: pool.length - readyKeyCount,
    invalidKeyCount: invalidKeySources.length,
    invalidKeySources,
    activeSlot,
    quotaSummary: getGeminiQuotaSummary(),
    keySources,
  };
}
