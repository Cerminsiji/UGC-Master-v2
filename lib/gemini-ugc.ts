import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { ReferenceRole } from '../types';
import { REFERENCE_ROLE_OPTIONS } from './ugc-client-helpers';
import {
  CANDIDATE_MODELS,
  LITE_FIRST_CANDIDATE_MODELS,
  type GeminiModelTier,
  type GeminiKeySlot,
  collectGeminiApiKeyPoolWithMeta,
  collectGeminiApiKeyPool,
  getOrderedKeyPoolForModel,
  markKeyModelHealthy,
  markKeyCooldown,
  markModelOverloaded,
  getOrderedCandidateModels,
  getCandidateModelsForTier,
  hasConfiguredGeminiKeys,
  getGeminiQuotaSummary,
  getGeminiPoolHealth,
} from './gemini-key-pool';

export * from './ugc-client-helpers';
export {
  CANDIDATE_MODELS,
  LITE_FIRST_CANDIDATE_MODELS,
  type GeminiModelTier,
  type GeminiKeySlot,
  collectGeminiApiKeyPoolWithMeta,
  collectGeminiApiKeyPool,
  getOrderedKeyPoolForModel,
  markKeyModelHealthy,
  markKeyCooldown,
  markModelOverloaded,
  getOrderedCandidateModels,
  getCandidateModelsForTier,
  hasConfiguredGeminiKeys,
  getGeminiQuotaSummary,
  getGeminiPoolHealth,
};

export interface GeminiExecutionOptions {
  modelTier?: GeminiModelTier;
  maxReferenceImages?: number;
}

export function getGeminiClientForKey(apiKey: string, timeoutMs = 18_000): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      timeout: timeoutMs,
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Lazy-safe Gemini AI client helper using the active healthy key slot
export function getGeminiClient(): GoogleGenAI | null {
  const pool = collectGeminiApiKeyPool();
  if (pool.length === 0) return null;
  const { readyKeys, cooledKeys } = getOrderedKeyPoolForModel(pool, CANDIDATE_MODELS[0], false);
  const selected = readyKeys[0] || cooledKeys[0] || pool[0];
  if (!selected) return null;
  return getGeminiClientForKey(selected.apiKey);
}

export interface GeminiKeyProbeResult {
  slot: number;
  source: string;
  fingerprint: string;
  models: Record<
    string,
    {
      ok: boolean;
      status?: number;
      latencyMs: number;
      error?: string;
    }
  >;
}

/**
 * Probes every configured key slot against active candidate models without exposing raw key values.
 */
export async function probeGeminiKeyPool(
  modelsToTest: string[] = CANDIDATE_MODELS,
  slotFilter?: number[]
): Promise<{
  configuredKeyCount: number;
  results: GeminiKeyProbeResult[];
}> {
  const allPool = collectGeminiApiKeyPool();
  const pool =
    slotFilter && slotFilter.length > 0
      ? allPool.filter((s) => slotFilter.includes(s.slotIndex))
      : allPool;
  const results: GeminiKeyProbeResult[] = [];
  const batchSize = 6;

  for (let i = 0; i < pool.length; i += batchSize) {
    const batch = pool.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map(async (slot) => {
        const ai = getGeminiClientForKey(slot.apiKey, 8000);
        const modelMap: GeminiKeyProbeResult['models'] = {};

        await Promise.all(
          modelsToTest.map(async (model) => {
            const t0 = Date.now();
            try {
              const cfg = buildModelConfig(model, {});
              const res = await withTimeout(
                ai.models.generateContent({
                  model,
                  contents: 'Balas 1 kata: OK',
                  config: cfg,
                }),
                8000,
                `Timeout on ${model}`
              );
              modelMap[model] = {
                ok: Boolean(res.text?.trim()),
                status: 200,
                latencyMs: Date.now() - t0,
              };
              if (modelMap[model].ok) {
                markKeyModelHealthy(slot, model, false);
              }
            } catch (err: any) {
              const msg = String(err?.message || err || '');
              const status = Number(err?.status || err?.code) || undefined;
              modelMap[model] = {
                ok: false,
                status,
                latencyMs: Date.now() - t0,
                error: msg.slice(0, 600),
              };
              if (status === 401 || status === 403 || msg.includes('API_KEY_INVALID') || msg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED')) {
                markKeyCooldown(slot, 'auth', model, msg);
              } else if (status === 429 || msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
                markKeyCooldown(slot, '429', model, msg);
              } else if (status === 503 || msg.includes('503')) {
                markKeyCooldown(slot, '503', model, msg);
              }
            }
          })
        );

        return {
          slot: slot.slotIndex,
          source: slot.sourceName,
          fingerprint: slot.fingerprint,
          models: modelMap,
        };
      })
    );
    results.push(...batchResults);
  }

  return {
    configuredKeyCount: allPool.length,
    results,
  };
}

// Timeout helper
export function withTimeout<T>(promise: Promise<T>, ms: number, errorMessage = 'Request timed out'): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(errorMessage)), ms)),
  ]);
}

function buildModelConfig(model: string, baseConfig: any, systemInstruction?: string): Record<string, any> {
  const cfg: Record<string, any> = {
    ...(baseConfig || {}),
    ...(systemInstruction ? { systemInstruction } : {}),
  };

  // Use LOW thinking level by default to prevent timeouts on structured JSON outputs (verified on gemini-3.5-flash-lite & gemini-4-hydrogen)
  if (!cfg.thinkingConfig) {
    cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
  }

  // gemini-3.1-flash-lite is most reliable and fast with MINIMAL thinking level
  if (model === 'gemini-3.1-flash-lite') {
    cfg.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
  }

  // Gemini 3/3.1/3.5 and Gemini 4 models reject thinkingBudget if mixed
  if (model.startsWith('gemini-4') || model.startsWith('gemini-3')) {
    if (model.startsWith('gemini-4-')) {
      delete cfg.temperature;
      delete cfg.topP;
      delete cfg.topK;
      delete cfg.candidateCount;
    }
    if (cfg.thinkingConfig && 'thinkingBudget' in cfg.thinkingConfig) {
      const { thinkingBudget: _ignored, ...restThinking } = cfg.thinkingConfig;
      cfg.thinkingConfig = restThinking;
    }
  }

  return cfg;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const h = hostname.toLowerCase().trim();
  if (!h || h === 'localhost' || h === '0.0.0.0' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (h === '::1' || h === '[::1]' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) {
    return true;
  }
  const ipv4Match = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const a = Number(ipv4Match[1]);
    const b = Number(ipv4Match[2]);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return true;
    }
  }
  return false;
}

async function fetchRemoteImageAsInlineData(
  imageUrl: string
): Promise<{ mimeType: string; data: string } | null> {
  try {
    const parsed = new URL(imageUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (isPrivateOrLocalHostname(parsed.hostname)) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch(parsed.toString(), {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; UGCStudioBot/1.0)',
          Accept: 'image/webp,image/png,image/jpeg,image/*;q=0.8',
        },
        redirect: 'follow',
      });
      if (!res.ok) return null;

      const finalHost = new URL(res.url).hostname;
      if (isPrivateOrLocalHostname(finalHost)) return null;

      const contentType = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
      if (!contentType.startsWith('image/') || contentType.includes('svg')) return null;

      const contentLen = Number(res.headers.get('content-length') || '0');
      if (contentLen > 4 * 1024 * 1024) return null;

      const arrayBuf = await res.arrayBuffer();
      if (!arrayBuf || arrayBuf.byteLength === 0 || arrayBuf.byteLength > 4 * 1024 * 1024) {
        return null;
      }
      return {
        mimeType: contentType,
        data: Buffer.from(arrayBuf).toString('base64'),
      };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

export interface GeminiAttemptTrace {
  model: string;
  keySlot?: number;
  keySource?: string;
  attempt: number;
  elapsedMs: number;
  status?: number;
  error?: string;
}

export interface GeminiFallbackResult {
  text: string | null;
  usedModel?: string;
  usedKeySlot?: number;
  usedKeySource?: string;
  rolledKey?: boolean;
  configuredKeyCount: number;
  apiKeyPresent: boolean;
  errorReason?: string;
  errorCode?: number;
  attempts: GeminiAttemptTrace[];
}

function buildCompactMultimodalPayload(contentsPayload: any, maxImages = 2): {
  payload: any;
  compacted: boolean;
} {
  if (!contentsPayload || !Array.isArray(contentsPayload.parts)) {
    return { payload: contentsPayload, compacted: false };
  }
  const parts = contentsPayload.parts as Array<any>;
  const imageCount = parts.filter((pt) => Boolean(pt?.inlineData)).length;
  if (imageCount <= maxImages) {
    return { payload: contentsPayload, compacted: false };
  }

  const keptParts: any[] = [];
  let keptImages = 0;
  let pendingImageLabel: any = null;

  for (const pt of parts) {
    if (pt?.text && /^\[Reference Image #\d+/i.test(pt.text)) {
      pendingImageLabel = pt;
      continue;
    }
    if (pt?.inlineData) {
      if (keptImages < maxImages) {
        if (pendingImageLabel) keptParts.push(pendingImageLabel);
        keptParts.push(pt);
        keptImages++;
      }
      pendingImageLabel = null;
      continue;
    }
    if (pendingImageLabel) {
      keptParts.push(pendingImageLabel);
      pendingImageLabel = null;
    }
    keptParts.push(pt);
  }

  return {
    payload: { ...contentsPayload, parts: keptParts },
    compacted: true,
  };
}

export async function executeGeminiContentsWithKeyRolling(
  contentsPayload: any,
  config: any,
  systemInstruction?: string,
  timeoutMs = 22000,
  options?: GeminiExecutionOptions
): Promise<GeminiFallbackResult> {
  const { slots: allSlots, envGroups } = collectGeminiApiKeyPoolWithMeta();
  if (allSlots.length === 0) {
    return {
      text: null,
      configuredKeyCount: 0,
      apiKeyPresent: false,
      errorCode: 401,
      errorReason: 'GEMINI_API_KEY tidak terkonfigurasi di environment server.',
      attempts: [],
    };
  }

  const effectiveTimeoutMs = Math.max(timeoutMs, 22000);
  const attempts: GeminiAttemptTrace[] = [];
  let lastErrorMsg = '';
  let lastErrorCode: number | undefined;
  let initialKeySlot: number | undefined;

  const modelTier = options?.modelTier || 'primary';
  const orderedModels = getCandidateModelsForTier(modelTier);
  const maxReadyKeysPerModel = Math.min(allSlots.length, Math.max(envGroups.length + 2, 6));
  let had503OrTimeout = false;
  let hadFatalBadRequest = false;
  const triedSlotFingerprintsWave1 = new Set<string>();

  for (let modelIdx = 0; modelIdx < orderedModels.length; modelIdx++) {
    const model = orderedModels[modelIdx];
    const requestConfig = buildModelConfig(model, config, systemInstruction);
    const { readyKeys, cooledKeys } = getOrderedKeyPoolForModel(allSlots, model, true);

    const isLastModel = modelIdx === orderedModels.length - 1;
    // Try max 2 interleaved keys per non-last model (max 3 on last model) so 503 circuit-breaks fast without burning RPM or lagging 60s+
    const perModelQueueCap = isLastModel ? Math.min(3, maxReadyKeysPerModel) : Math.min(2, maxReadyKeysPerModel);
    const modelKeyQueue =
      readyKeys.length > 0
        ? readyKeys.slice(0, perModelQueueCap)
        : cooledKeys.slice(0, 1);

    if (modelKeyQueue.length === 0) continue;
    if (initialKeySlot === undefined) {
      initialKeySlot = modelKeyQueue[0]?.slotIndex;
    }

    const modelStartMs = Date.now();
    const perModelElapsedCapMs = isLastModel
      ? Math.min(18000, Math.max(effectiveTimeoutMs, 18000))
      : Math.min(12000, Math.round(effectiveTimeoutMs * 0.5));
    let consecutive503 = 0;
    let consecutive404 = 0;

    for (let keyIdx = 0; keyIdx < modelKeyQueue.length; keyIdx++) {
      const slot = modelKeyQueue[keyIdx];
      triedSlotFingerprintsWave1.add(slot.fingerprint);

      if (Date.now() - modelStartMs > perModelElapsedCapMs) {
        console.warn(`[Gemini Key Pool] Model ${model} elapsed cap reached, escalating to next model.`);
        break;
      }

      const hasMoreKeysOrModels = keyIdx < modelKeyQueue.length - 1 || !isLastModel;
      const perCallTimeoutMs = hasMoreKeysOrModels
        ? Math.min(12000, effectiveTimeoutMs)
        : effectiveTimeoutMs;
      const ai = getGeminiClientForKey(slot.apiKey, perCallTimeoutMs);
      const maxAttemptsOnTransient = modelKeyQueue.length > 1 ? 1 : 2;

      for (let attempt = 1; attempt <= maxAttemptsOnTransient; attempt++) {
        const t0 = Date.now();
        try {
          const response = await withTimeout(
            ai.models.generateContent({
              model,
              contents: contentsPayload,
              config: requestConfig,
            }),
            perCallTimeoutMs,
            `Timeout on model ${model}`
          );

          const text = response.text?.trim();
          if (text) {
            markKeyModelHealthy(slot, model);
            attempts.push({
              model,
              keySlot: slot.slotIndex,
              keySource: slot.sourceName,
              attempt,
              elapsedMs: Date.now() - t0,
            });
            const rolledKey =
              Boolean(initialKeySlot && slot.slotIndex !== initialKeySlot) ||
              attempts.some((a) => a.keySlot !== slot.slotIndex && Boolean(a.error || a.status));
            if (rolledKey && typeof window === 'undefined') {
              console.info(
                `[Gemini Key Pool] Auto-rolled to Key #${slot.slotIndex} (${slot.sourceName}) using ${model}.`
              );
            }
            return {
              text,
              usedModel: model,
              usedKeySlot: slot.slotIndex,
              usedKeySource: slot.sourceName,
              rolledKey,
              configuredKeyCount: allSlots.length,
              apiKeyPresent: true,
              attempts,
            };
          }
          consecutive503 = 0;
          consecutive404 = 0;
          lastErrorMsg = `Empty response from ${model}`;
          attempts.push({
            model,
            keySlot: slot.slotIndex,
            keySource: slot.sourceName,
            attempt,
            elapsedMs: Date.now() - t0,
            error: lastErrorMsg,
          });
          break;
        } catch (err: any) {
          const elapsedMs = Date.now() - t0;
          const msg = String(err?.message || err || '');
          const statusNum = Number(err?.status || err?.code) || undefined;
          lastErrorMsg = msg;
          lastErrorCode = statusNum;
          attempts.push({
            model,
            keySlot: slot.slotIndex,
            keySource: slot.sourceName,
            attempt,
            elapsedMs,
            status: statusNum,
            error: msg.slice(0, 220),
          });

          const isAuthError =
            statusNum === 401 ||
            statusNum === 403 ||
            msg.includes('API_KEY_INVALID') ||
            msg.includes('ACCESS_TOKEN_TYPE_UNSUPPORTED') ||
            msg.includes('PERMISSION_DENIED');
          const isQuota =
            statusNum === 429 ||
            msg.includes('429') ||
            msg.includes('Quota exceeded') ||
            msg.includes('RESOURCE_EXHAUSTED');
          const isUnavailable =
            statusNum === 503 ||
            statusNum === 504 ||
            msg.includes('503') ||
            msg.includes('504') ||
            msg.includes('UNAVAILABLE') ||
            msg.includes('DEADLINE_EXCEEDED') ||
            msg.includes('high demand');
          const isTimeout = msg.includes('Timeout on model') || msg.includes('timed out') || msg.includes('aborted');
          const isNotFound = statusNum === 404 || msg.includes('NOT_FOUND') || msg.includes('404');

          if (isAuthError) {
            consecutive503 = 0;
            consecutive404 = 0;
            markKeyCooldown(slot, 'auth', model, msg);
            console.warn(
              `[Gemini Key Pool] Key #${slot.slotIndex} (${slot.sourceName}) rejected (${statusNum || 'auth'}), rolling to next key.`
            );
            break;
          }

          if (isQuota) {
            consecutive503 = 0;
            consecutive404 = 0;
            markKeyCooldown(slot, '429', model, msg);
            console.warn(
              `[Gemini Key Pool] Key #${slot.slotIndex} (${slot.sourceName}) hit 429 quota on ${model}, auto-rolling to next key.`
            );
            break;
          }

          if (isNotFound) {
            consecutive503 = 0;
            consecutive404 += 1;
            markKeyCooldown(slot, '503', model, msg);
            console.warn(`[Gemini AI] Model ${model} returned 404 on Key #${slot.slotIndex}.`);
            if (consecutive404 >= 2) {
              markModelOverloaded(model, 600_000);
              keyIdx = modelKeyQueue.length;
            }
            break;
          }

          const isTransient = isUnavailable || isTimeout;
          if (isTransient) {
            consecutive404 = 0;
            had503OrTimeout = true;
            if (isUnavailable) {
              consecutive503 += 1;
              markKeyCooldown(slot, '503', model, msg);
              console.warn(
                `[Gemini AI] Model ${model} temporarily unavailable (${statusNum || '503/504'}) on Key #${slot.slotIndex}, rolling to next key.`
              );

              if (!isLastModel && consecutive503 >= 2) {
                markModelOverloaded(model, 25_000);
                console.warn(
                  `[Gemini Circuit Breaker] ${model} hit ${consecutive503} consecutive 503/504s — escalating immediately to fallback model.`
                );
                keyIdx = modelKeyQueue.length;
                break;
              }
            } else {
              consecutive503 = 0;
            }

            if (attempt < maxAttemptsOnTransient) {
              const backoffMs = 650 * attempt + Math.floor(Math.random() * 300);
              await new Promise((resolve) => setTimeout(resolve, backoffMs));
              continue;
            }

            if (isLastModel && isUnavailable && keyIdx < modelKeyQueue.length - 1) {
              const jitterMs = 300 + Math.floor(Math.random() * 300);
              await new Promise((resolve) => setTimeout(resolve, jitterMs));
            }
          } else {
            consecutive503 = 0;
            consecutive404 = 0;
            hadFatalBadRequest = true;
            console.warn(`[Gemini AI] Model ${model} fallback on Key #${slot.slotIndex}: ${msg}`);
          }
          break;
        }
      }
    }
  }

  // Wave-2 503 Rescue: wait briefly (~900ms) and try top 2 distinct ordered flash models across fresh keys + compacted images
  if (had503OrTimeout && !hadFatalBadRequest) {
    const rescuePool = getOrderedCandidateModels(
      ['gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-flash-latest'].filter((m) =>
        orderedModels.includes(m)
      )
    );
    const rescueModels = rescuePool.slice(0, 2);
    const { payload: compactPayload, compacted } = buildCompactMultimodalPayload(contentsPayload, 2);

    if (rescueModels.length > 0) {
      await new Promise((resolve) => setTimeout(resolve, 850 + Math.floor(Math.random() * 300)));
      for (const rescueModel of rescueModels) {
        const { readyKeys, cooledKeys } = getOrderedKeyPoolForModel(allSlots, rescueModel, true);
        const freshSlots = [...readyKeys, ...cooledKeys].filter(
          (s) => !triedSlotFingerprintsWave1.has(s.fingerprint)
        );
        const slot = (freshSlots.length > 0 ? freshSlots : [...readyKeys, ...cooledKeys])[0];
        if (!slot) continue;
        triedSlotFingerprintsWave1.add(slot.fingerprint);

        const rescueTimeoutMs = Math.min(14000, effectiveTimeoutMs);
        const ai = getGeminiClientForKey(slot.apiKey, rescueTimeoutMs);
        const rescueConfig = buildModelConfig(rescueModel, config, systemInstruction);
        const t0 = Date.now();
        try {
          const response = await withTimeout(
            ai.models.generateContent({
              model: rescueModel,
              contents: compacted ? compactPayload : contentsPayload,
              config: rescueConfig,
            }),
            rescueTimeoutMs,
            `Timeout on rescue ${rescueModel}`
          );
          const text = response.text?.trim();
          if (text) {
            markKeyModelHealthy(slot, rescueModel);
            attempts.push({
              model: rescueModel,
              keySlot: slot.slotIndex,
              keySource: slot.sourceName,
              attempt: 2,
              elapsedMs: Date.now() - t0,
            });
            return {
              text,
              usedModel: rescueModel,
              usedKeySlot: slot.slotIndex,
              usedKeySource: slot.sourceName,
              rolledKey: true,
              configuredKeyCount: allSlots.length,
              apiKeyPresent: true,
              attempts,
            };
          }
        } catch (err: any) {
          const msg = String(err?.message || err || '');
          const statusNum = Number(err?.status || err?.code) || undefined;
          lastErrorMsg = msg;
          lastErrorCode = statusNum || lastErrorCode;
          attempts.push({
            model: rescueModel,
            keySlot: slot.slotIndex,
            keySource: slot.sourceName,
            attempt: 2,
            elapsedMs: Date.now() - t0,
            status: statusNum,
            error: msg.slice(0, 220),
          });
          if (statusNum === 503 || statusNum === 504 || msg.includes('503') || msg.includes('504')) {
            markKeyCooldown(slot, '503', rescueModel, msg);
          } else if (statusNum === 429 || msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
            markKeyCooldown(slot, '429', rescueModel, msg);
          }
        }
      }
    }
  }

  // Group attempts cleanly by model so summary stays concise & never chops off "HTTP" mid-word
  const byModel = new Map<string, { keys: string[]; statuses: Set<string> }>();
  for (const a of attempts) {
    const rec = byModel.get(a.model) || { keys: [], statuses: new Set<string>() };
    if (a.keySlot && !rec.keys.includes(`#${a.keySlot}`)) {
      rec.keys.push(`#${a.keySlot}`);
    }
    const statusLabel = a.status
      ? `HTTP ${a.status}`
      : (a.error || 'gagal').toLowerCase().includes('timeout')
      ? 'Timeout'
      : 'Gagal';
    rec.statuses.add(statusLabel);
    byModel.set(a.model, rec);
  }

  const compactSummaryParts = Array.from(byModel.entries()).map(([model, info]) => {
    const keyPart = info.keys.length > 0 ? `[Key ${info.keys.slice(0, 4).join(',')}${info.keys.length > 4 ? `+${info.keys.length - 4}` : ''}]` : '';
    return `${model}${keyPart}: ${Array.from(info.statuses).join('/')}`;
  });

  const combinedReason =
    compactSummaryParts.length > 0
      ? compactSummaryParts.join(' | ')
      : lastErrorMsg || 'Semua kandidat model & API key gagal merespons.';

  return {
    text: null,
    configuredKeyCount: allSlots.length,
    apiKeyPresent: true,
    errorCode: lastErrorCode || (had503OrTimeout ? 503 : undefined),
    errorReason: combinedReason,
    attempts,
  };
}

function selectPriorityReferenceEntries(
  referenceImages: string[],
  referenceRoles: ReferenceRole[] | undefined,
  maxCount: number
): Array<{ imgStr: string; originalIndex: number; role: ReferenceRole }> {
  if (maxCount <= 0 || !Array.isArray(referenceImages) || referenceImages.length === 0) {
    return [];
  }
  const allEntries = referenceImages.slice(0, 6).map((imgStr, idx) => ({
    imgStr,
    originalIndex: idx,
    role: referenceRoles?.[idx] || (idx === 0 ? 'product' : 'detail'),
  }));
  if (allEntries.length <= maxCount) {
    return allEntries;
  }

  const pickedIndexes = new Set<number>();
  const rolePriority: ReferenceRole[] = ['product', 'detail', 'talent', 'environment', 'style'];
  for (const targetRole of rolePriority) {
    if (pickedIndexes.size >= maxCount) break;
    const match = allEntries.find((e) => e.role === targetRole && !pickedIndexes.has(e.originalIndex));
    if (match) pickedIndexes.add(match.originalIndex);
  }
  for (const entry of allEntries) {
    if (pickedIndexes.size >= maxCount) break;
    pickedIndexes.add(entry.originalIndex);
  }
  return allEntries.filter((e) => pickedIndexes.has(e.originalIndex));
}

export async function generateWithFallbackDetailed(
  prompt: string,
  config: any,
  systemInstruction?: string,
  timeoutMs = 22000,
  referenceImages?: string[],
  referenceRoles?: ReferenceRole[],
  options?: GeminiExecutionOptions
): Promise<GeminiFallbackResult> {
  if (!hasConfiguredGeminiKeys()) {
    return {
      text: null,
      configuredKeyCount: 0,
      apiKeyPresent: false,
      errorCode: 401,
      errorReason: 'GEMINI_API_KEY tidak terkonfigurasi di environment server.',
      attempts: [],
    };
  }

  // Convert both data:image/... and safe remote http(s):// image URLs into interleaved role-labeled parts
  const multimodalParts: Array<
    { text: string } | { inlineData: { mimeType: string; data: string } }
  > = [];

  const maxImages =
    typeof options?.maxReferenceImages === 'number' ? Math.max(0, options.maxReferenceImages) : 6;

  if (maxImages > 0 && Array.isArray(referenceImages) && referenceImages.length > 0) {
    const selectedEntries = selectPriorityReferenceEntries(referenceImages, referenceRoles, maxImages);
    const resolvedImages = await Promise.all(
      selectedEntries.map(async ({ imgStr }) => {
        if (typeof imgStr !== 'string') return null;
        const trimmed = imgStr.trim();
        if (trimmed.startsWith('data:image/')) {
          const match = trimmed.match(/^data:(image\/[a-zA-Z0-9+.-]+);base64,([\s\S]+)$/);
          if (match && match[1] && match[2]) {
            const cleanedData = match[2].replace(/\s+/g, '');
            if (cleanedData.length > 32) {
              return { mimeType: match[1], data: cleanedData };
            }
          }
          return null;
        }
        if (/^https?:\/\//i.test(trimmed)) {
          return await fetchRemoteImageAsInlineData(trimmed);
        }
        // Support workspace-local /assets/... or /public/assets/... paths when running on server
        if (typeof window === 'undefined' && (trimmed.startsWith('/assets/') || trimmed.startsWith('public/assets/') || trimmed.startsWith('/public/assets/'))) {
          try {
            const fs = await import('fs');
            const path = await import('path');
            const rel = trimmed.replace(/^\/?public\//, '').replace(/^\/+/, '');
            const publicRoot = path.resolve(process.cwd(), 'public');
            const fullPath = path.resolve(publicRoot, rel);
            if (fullPath.startsWith(publicRoot + path.sep) && fs.existsSync(fullPath)) {
              const buf = fs.readFileSync(fullPath);
              if (buf.byteLength > 0 && buf.byteLength <= 6 * 1024 * 1024) {
                const ext = path.extname(fullPath).toLowerCase();
                const mimeType =
                  ext === '.png'
                    ? 'image/png'
                    : ext === '.webp'
                    ? 'image/webp'
                    : 'image/jpeg';
                return { mimeType, data: buf.toString('base64') };
              }
            }
          } catch {
            return null;
          }
        }
        return null;
      })
    );

    resolvedImages.forEach((imgData, idx) => {
      if (!imgData) return;
      const entry = selectedEntries[idx];
      const originalNum = (entry?.originalIndex ?? idx) + 1;
      const role = entry?.role || (originalNum === 1 ? 'product' : 'detail');
      const roleMeta = REFERENCE_ROLE_OPTIONS.find((r) => r.value === role) || REFERENCE_ROLE_OPTIONS[0];
      multimodalParts.push({
        text: `[Reference Image #${originalNum} | Role: ${roleMeta.label} (${roleMeta.promptHint}) — INSPECT EVERY PIXEL: exact body silhouette, color palette, metallic accents, buttons/screens, and printed logo/text MUST match this image strictly.]`,
      });
      multimodalParts.push({
        inlineData: {
          mimeType: imgData.mimeType,
          data: imgData.data,
        },
      });
    });

    if (typeof window === 'undefined') {
      const resolvedCount = resolvedImages.filter(Boolean).length;
      console.info(
        `[Gemini Multimodal] Incoming referenceImages=${referenceImages.length}, selected=${selectedEntries.length}/${maxImages}, decodedInlineParts=${resolvedCount}, tier=${options?.modelTier || 'primary'}`
      );
    }
  }

  const contentsPayload: any =
    multimodalParts.length > 0
      ? { role: 'user', parts: [...multimodalParts, { text: prompt }] }
      : prompt;

  return await executeGeminiContentsWithKeyRolling(
    contentsPayload,
    config,
    systemInstruction,
    Math.max(timeoutMs, 22000),
    options
  );
}


// High-speed multi-model generator with clean config, strict timeouts, backoff retry, and role-tagged multimodal referenceImages support
export async function generateWithFallback(
  prompt: string,
  config: any,
  systemInstruction?: string,
  timeoutMs = 22000,
  referenceImages?: string[],
  referenceRoles?: ReferenceRole[],
  options?: GeminiExecutionOptions
): Promise<string | null> {
  const res = await generateWithFallbackDetailed(
    prompt,
    config,
    systemInstruction,
    timeoutMs,
    referenceImages,
    referenceRoles,
    options
  );
  return res.text;
}

export function extractVideoDataPart(
  dataUrl: string,
  maxBytes = 15 * 1024 * 1024
): { mimeType: string; data: string } | null {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const trimmed = dataUrl.trim();
  const match = trimmed.match(/^data:(video\/(?:mp4|webm|quicktime|x-m4v));base64,([A-Za-z0-9+/=]+)$/i);
  if (!match || !match[1] || !match[2]) return null;
  const mimeType = match[1].toLowerCase() === 'video/x-m4v' ? 'video/mp4' : match[1].toLowerCase();
  const base64Data = match[2];
  const approxBytes = Math.floor((base64Data.length * 3) / 4);
  if (approxBytes <= 0 || approxBytes > maxBytes) {
    return null;
  }
  return { mimeType, data: base64Data };
}

export async function generateWithMultimodalParts(
  parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>,
  config: any,
  systemInstruction?: string,
  timeoutMs = 35000,
  options?: GeminiExecutionOptions
): Promise<string | null> {
  const res = await executeGeminiContentsWithKeyRolling(
    { role: 'user', parts },
    config,
    systemInstruction,
    Math.max(timeoutMs, 25000),
    options
  );
  return res.text;
}

export async function generateWithMultimodalPartsDetailed(
  parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }>,
  config: any,
  systemInstruction?: string,
  timeoutMs = 35000,
  options?: GeminiExecutionOptions
): Promise<GeminiFallbackResult> {
  return await executeGeminiContentsWithKeyRolling(
    { role: 'user', parts },
    config,
    systemInstruction,
    Math.max(timeoutMs, 25000),
    options
  );
}

// Clean JSON response helper
export function parseSafeJson<T>(rawText: string | null): T | null {
  if (!rawText) return null;
  try {
    let clean = rawText.trim();
    if (clean.startsWith('```json')) {
      clean = clean.replace(/^```json\s*/i, '').replace(/\s*```$/, '');
    } else if (clean.startsWith('```')) {
      clean = clean.replace(/^```\s*/, '').replace(/\s*```$/, '');
    }
    return JSON.parse(clean) as T;
  } catch (err) {
    console.error('Failed to parse JSON text from Gemini:', err, rawText);
    return null;
  }
}


export function getVoiceToneDirective(tone: string = ''): string {
  const t = tone.toLowerCase();
  if (t.includes('enerjik') || t.includes('hype') || t.includes('spill')) {
    return 'Nada bicara cepat, lincah, penuh antusiasme khas konten Spill FYP; kalimat pendek-pendek dan punchy.';
  }
  if (t.includes('skeptis') || t.includes('plot twist') || t.includes('jujur')) {
    return 'Mulai dengan keraguan objektif/kritis, tampilkan fakta pembuktian nyata, lalu tutup dengan rasa takjub yang tulus.';
  }
  if (t.includes('storytelling') || t.includes('emosional') || t.includes('problem')) {
    return 'Alur naratif hangat penuh empati: ceritakan kendala nyata lebih dulu sebelum memunculkan momen kelegaan berkat produk.';
  }
  if (t.includes('edukatif') || t.includes('dokter') || t.includes('expert') || t.includes('lab')) {
    return 'Bahasa informatif, tenang, kredibel, menjelaskan cara kerja/bahan tanpa klaim berlebihan atau bahasa lebay.';
  }
  if (t.includes('gen-z') || t.includes('witty') || t.includes('sat-set') || t.includes('sarkas')) {
    return 'Diksi Gen-Z lincah ("jujurly", "sat-set", "no drama", "valid"), witty, dan langsung ke inti tanpa bertele-tele.';
  }
  if (t.includes('asmr') || t.includes('bisik') || t.includes('soft-spoken') || t.includes('calming')) {
    return 'Gunakan kalimat pendek lembut seperti bisikan dekat mic, fokus pada detail bunyi foley dan sensasi tekstur.';
  }
  if (t.includes('live') || t.includes('fomo') || t.includes('mendesak')) {
    return 'Energi host live shopping yang persuasif, menyorot promo/stok terbatas dan ajakan klik keranjang secara aktif.';
  }
  if (t.includes('komedi') || t.includes('lucu') || t.includes('blunder') || t.includes('sketsa')) {
    return 'Gaya dialog humoris, reaksi kaget spontan, atau percakapan dua sisi yang mengundang tawa dan komentar.';
  }
  if (t.includes('elegan') || t.includes('luxury') || t.includes('mewah') || t.includes('eksklusif')) {
    return 'Pemilihan kata berkelas, tenang, halus, menonjolkan kualitas craftsmanship dan pengalaman premium.';
  }
  if (t.includes('smart buyer') || t.includes('hemat') || t.includes('value')) {
    return 'Sentuh logika penghematan biaya/waktu per hari dan rasio kualitas vs harga agar terasa sebagai keputusan cerdas.';
  }
  if (t.includes('komentar') || t.includes('q&a') || t.includes('netizen') || t.includes('reply')) {
    return 'Dialog interaktif dua arah seolah sedang langsung menjawab pertanyaan di kolom komentar penonton.';
  }
  if (t.includes('aesthetic') || t.includes('poetic') || t.includes('hangat')) {
    return 'Kalimat mengalir lembut, hangat, slightly poetic, menyatu dengan visual cozy morning/night routine.';
  }
  if (t.includes('hard-selling') || t.includes('to-the-point') || t.includes('direct')) {
    return 'Padat, tegas, bebas basa-basi: masalah-bukti-keunggulan-CTA checkout dalam tempo cepat.';
  }
  return 'Bahasa Indonesia percakapan sehari-hari yang hangat, santai, mengalir natural seperti curhat ke sahabat dekat.';
}
