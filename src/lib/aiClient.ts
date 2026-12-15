/**
 * Shared client for the user's BYOK (bring-your-own-key) LLM endpoint.
 *
 * Every AI feature in the app talks to one OpenAI-compatible /chat/completions
 * endpoint that the user configures in Settings → Smart Engine. This module owns
 * the storage keys, the endpoint construction and the usage accounting so the
 * callers can't drift apart.
 */
import { emitHealthSignal } from './healthMonitor';
import { fingerOf, computeHandBalance, gradeKey, type KeyGrade } from './keyboardErgonomics';
import { loadHistory } from './history';
import { readLocalProgress } from './progress';
import { calculateCPI } from './scoringEngine';
import { weakestWords, dueWords } from './wordWeakness';
import { todayKey } from '@/utils/seededRandom';

export interface WindowAI {

  languageModel: {
    capabilities: () => Promise<{ available: 'readily' | 'after-download' | 'no' }>;
    create: (options?: any) => Promise<{
      prompt: (input: string) => Promise<string>;
    }>;
  };
}

/** localStorage keys. The `typezen_` prefix is the old product name — kept because
 *  changing it would silently log existing users out of their configured key. */
export const AI_KEYS = {
  byokKey: 'typezen_byok_key',
  byokUrl: 'typezen_byok_url',
  byokModel: 'typezen_byok_model',
  keyPersistence: 'typenova_ai_key_persistence',
  usageTokens: 'typenova_usage_tokens',
  usageRequests: 'typenova_usage_requests',
  dailyTokens: 'typenova_daily_tokens',
  dailyRequests: 'typenova_daily_requests',
  usageDate: 'typenova_usage_date',
  rollingHistory: 'typenova_rolling_history',
  workingModels: 'typenova_working_models',
  aruPersona: 'typenova_aru_persona',
  aruDebriefPolicy: 'typenova_aru_debrief_policy',
} as const;

export type KeyPersistence = 'persistent' | 'session';
export type AruPersona = 'tactical' | 'zen' | 'cyberpunk' | 'hype';
export type DebriefPolicy = 'always' | 'smart' | 'manual';

export interface PersonaConfig {
  id: AruPersona;
  name: string;
  subtitle: string;
  tagline: string;
  badge: string;
  systemInstruction: string;
}

export const ARU_PERSONAS: Record<AruPersona, PersonaConfig> = {
  tactical: {
    id: 'tactical',
    name: 'Precision',
    subtitle: 'Accuracy & Finger Control',
    tagline: 'Optimizes finger travel, transition speed, and error clusters.',
    badge: 'PRECISION',
    systemInstruction: 'You are Aru in Precision coaching mode. Analyze typing patterns quantitatively. Focus on error clusters, finger transitions, weak digraphs, and key return control. Be concise, direct, and professional.',
  },
  zen: {
    id: 'zen',
    name: 'Cadence',
    subtitle: 'Metronome & Flow State',
    tagline: 'Focuses on stroke consistency, timing variance, and relaxed rhythm.',
    badge: 'CADENCE',
    systemInstruction: 'You are Aru in Cadence coaching mode. Guide the typist toward consistent inter-keystroke intervals (IKI) and metronome regularity. Emphasize relaxed physical posture, uniform rhythm, and smooth digraph transitions.',
  },
  cyberpunk: {
    id: 'cyberpunk',
    name: 'Data',
    subtitle: 'Speed & Latency Metrics',
    tagline: 'Deep latency percentiles, variance metrics, and transition deltas.',
    badge: 'DATA',
    systemInstruction: 'You are Aru in Data analysis mode. Deliver technical, data-driven feedback. Analyze stroke latencies, variance percentiles, CPI ratings, and keystroke transition spikes with precision.',
  },
  hype: {
    id: 'hype',
    name: 'Velocity',
    subtitle: 'Burst Speed & Acceleration',
    tagline: 'Pushes burst acceleration, sprint momentum, and speed ceilings.',
    badge: 'VELOCITY',
    systemInstruction: 'You are Aru in Velocity coaching mode. Focus on maximizing raw keystroke throughput, sprint acceleration, and rapid recovery from errors without breaking forward momentum.',
  },
};

export function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim().replace(/\/+$/, '');
  return trimmed.replace(/\/(chat\/completions|models)\/?$/i, '').replace(/\/+$/, '');
}

export function emitAISync(type: string, detail?: Record<string, unknown>): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new Event('storage'));
  window.dispatchEvent(new CustomEvent('typenova_ai_sync', { detail: { type, ...detail } }));
}

export interface ParsedAruAction {
  type: 'drill' | 'settings';
  param: string;
}

export function extractAruActions(text: string): { cleanText: string; actions: ParsedAruAction[] } {
  const actions: ParsedAruAction[] = [];
  const cleanText = text.replace(/\[\[\s*action\s*:\s*([a-z_]+)\s*(?::\s*([^\]]*?))?\s*\]\]/gi, (_, actionType: string, param: string) => {
    const normalizedType = actionType.toLowerCase();
    if (normalizedType === 'drill' || normalizedType === 'settings') {
      actions.push({ type: normalizedType, param: (param || '').trim() });
    }
    return '';
  }).trim();
  return { cleanText, actions };
}

export function stripReasoningTags(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/<think[\s\S]*?<\/think>/gi, '')
    .replace(/<thought[\s\S]*?<\/thought>/gi, '')
    .replace(/<(?:think|thought)[\s\S]*$/gi, '')
    .trim();
}

export function getAruPersona(): AruPersona {
  if (typeof window === 'undefined') return 'tactical';
  const p = localStorage.getItem(AI_KEYS.aruPersona) as AruPersona;
  return p && ARU_PERSONAS[p] ? p : 'tactical';
}

export function setAruPersona(persona: AruPersona): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(AI_KEYS.aruPersona, persona);
  emitAISync('persona', { persona });
}

export function getAruDebriefPolicy(): DebriefPolicy {
  if (typeof window === 'undefined') return 'always';
  const p = localStorage.getItem(AI_KEYS.aruDebriefPolicy) as DebriefPolicy;
  return p === 'always' || p === 'smart' || p === 'manual' ? p : 'always';
}

export function setAruDebriefPolicy(policy: DebriefPolicy): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(AI_KEYS.aruDebriefPolicy, policy);
  emitAISync('debrief_policy', { policy });
}

export const DEFAULT_BASE_URL = 'https://api.groq.com/openai/v1';
export const DEFAULT_MODEL = 'groq/compound-mini';

// ─── PROVIDER CATALOG ─────────────────────────────────────────────────
// Shared by Settings → Smart Engine (the form) and the Technician (so it can
// name the right console URL and detect which provider a pasted key belongs
// to). One list, so the two can't drift.

export interface ProviderPreset {
  id: string;
  label: string;
  url: string;
  model: string;
  /** Where the user gets a key. Absent for `custom`. */
  consoleUrl?: string;
  /** Prefix that identifies a key as belonging to this provider. */
  keyPrefix?: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  { id: 'groq', label: 'Groq', url: 'https://api.groq.com/openai/v1', model: 'groq/compound-mini', consoleUrl: 'https://console.groq.com/keys', keyPrefix: 'gsk_' },
  { id: 'openrouter', label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-3-haiku', consoleUrl: 'https://openrouter.ai/keys', keyPrefix: 'sk-or-' },
  { id: 'google', label: 'Google AI Studio', url: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: 'gemini-2.5-flash', consoleUrl: 'https://aistudio.google.com/app/apikey', keyPrefix: 'AIza' },
  { id: 'kimi', label: 'Kimi', url: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', consoleUrl: 'https://platform.moonshot.cn/console/api-keys' },
  { id: 'glm', label: 'Zhipu AI', url: 'https://open.bigmodel.cn/api/paas/v4/', model: 'glm-4', consoleUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
  { id: 'minimax', label: 'Minimax', url: 'https://api.minimax.chat/v1', model: 'minimax-text-01', keyPrefix: 'eyJ' },
  { id: 'openai', label: 'OpenAI', url: 'https://api.openai.com/v1', model: 'gpt-4o-mini', consoleUrl: 'https://platform.openai.com/api-keys' },
  { id: 'custom', label: 'Custom Endpoint', url: '', model: '' },
];

export function providerForUrl(url: string): ProviderPreset | undefined {
  const normalized = normalizeBaseUrl(url);
  if (!normalized) return undefined;
  return PROVIDER_PRESETS.find(p => p.id !== 'custom' && normalizeBaseUrl(p.url) === normalized);
}

export function isLikelyApiKey(input: string): boolean {
  const trimmed = (input || '').trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  if (
    trimmed.startsWith('gsk_') ||
    trimmed.startsWith('sk-') ||
    trimmed.startsWith('AIza') ||
    trimmed.startsWith('eyJ')
  ) {
    return trimmed.length >= 16;
  }
  // Zhipu GLM keys use <id>.<secret> or >=32 opaque token chars with no spaces.
  return /^[a-zA-Z0-9._-]{32,}$/.test(trimmed);
}

export function detectProvider(key: string): ProviderPreset | undefined {
  const trimmed = key.trim();
  if (!trimmed || /\s/.test(trimmed)) return undefined;
  // Prefix-matched providers first so JWT tokens (`eyJ...`, which contain dots)
  // match Minimax before the dot-based Zhipu GLM heuristic runs.
  for (const preset of PROVIDER_PRESETS) {
    if (preset.keyPrefix && trimmed.startsWith(preset.keyPrefix)) return preset;
  }
  if (trimmed.startsWith('sk-')) return PROVIDER_PRESETS.find(p => p.id === 'openai');
  if (trimmed.includes('.') && /^[a-zA-Z0-9._-]+$/.test(trimmed)) {
    return PROVIDER_PRESETS.find(p => p.id === 'glm');
  }
  return undefined;
}

export const providerForKey = detectProvider;

// ─── FREE-TIER RATE LIMITS ────────────────────────────────────────────
// Published Groq free-tier ceilings. Only used to draw the gauges in
// Settings → Local AI Stats and to let the Technician warn before a 429 —
// the real headers are unreadable from the browser because of CORS.

export interface RateLimits { rpm: number; rpd: number; tpm: number; tpd: number }

export const GROQ_LIMITS: Record<string, RateLimits> = {
  'allam-2-7b': { rpm: 30, rpd: 7000, tpm: 6000, tpd: 500000 },
  'groq/compound': { rpm: 30, rpd: 250, tpm: 70000, tpd: Infinity },
  'groq/compound-mini': { rpm: 30, rpd: 250, tpm: 70000, tpd: Infinity },
  'meta-llama/llama-prompt-guard-2-22m': { rpm: 30, rpd: 14400, tpm: 15000, tpd: 500000 },
  'meta-llama/llama-prompt-guard-2-86m': { rpm: 30, rpd: 14400, tpm: 15000, tpd: 500000 },
  'openai/gpt-oss-120b': { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000 },
  'openai/gpt-oss-20b': { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000 },
  'openai/gpt-oss-safeguard-20b': { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000 },
  'qwen/qwen3.6-27b': { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000 },
  'qwen/qwen3.8-27b': { rpm: 30, rpd: 1000, tpm: 8000, tpd: 200000 },
  // Legacy / fallback models
  'llama-3.3-70b-versatile': { rpm: 30, rpd: 1000, tpm: 12000, tpd: 100000 },
  'llama-3.1-8b-instant': { rpm: 30, rpd: 14400, tpm: 6000, tpd: 500000 },
  'llama3-70b-8192': { rpm: 30, rpd: 14400, tpm: 6000, tpd: 500000 },
  'llama3-8b-8192': { rpm: 30, rpd: 14400, tpm: 30000, tpd: 500000 },
  'mixtral-8x7b-32768': { rpm: 30, rpd: 14400, tpm: 5000, tpd: 500000 },
  'gemma2-9b-it': { rpm: 30, rpd: 14400, tpm: 15000, tpd: 500000 },
};

const FALLBACK_LIMITS: RateLimits = { rpm: 30, rpd: 1000, tpm: 6000, tpd: 100000 };

export function limitsForModel(model: string): RateLimits {
  return GROQ_LIMITS[model] || FALLBACK_LIMITS;
}

export interface ModelSpecs {
  contextWindow: string;
  maxOutput: string;
  pricingLabel: string;
}

export function specsForModel(model: string, providerId: string): ModelSpecs {
  if (providerId === 'groq' || GROQ_LIMITS[model]) {
    const is8kLegacy = model === 'llama3-8b-8192' || model === 'llama3-70b-8192';
    const is32kLegacy = model === 'mixtral-8x7b-32768';
    return {
      contextWindow: is8kLegacy ? '8,192 Tokens' : is32kLegacy ? '32,768 Tokens' : '131,072 Tokens',
      maxOutput: is8kLegacy ? '8,192 Tokens' : '8,192 Tokens',
      pricingLabel: '$0 Free Tier',
    };
  }
  if (providerId === 'google' || model.includes('gemini')) {
    return {
      contextWindow: '1,000,000 Tokens',
      maxOutput: '8,192 Tokens',
      pricingLabel: '$0 Free Tier',
    };
  }
  if (providerId === 'openrouter') {
    return {
      contextWindow: 'Model-Dependent',
      maxOutput: 'Model-Dependent',
      pricingLabel: model.endsWith(':free') ? '$0 Free Tier' : 'OpenRouter Credits',
    };
  }
  return {
    contextWindow: 'Provider-Defined',
    maxOutput: 'Provider-Defined',
    pricingLabel: 'Provider Billing',
  };
}

export interface UsageSnapshot {
  totalTokens: number;
  totalRequests: number;
  dailyTokens: number;
  dailyRequests: number;
  /** Rolling 60-second window — what a TPM/RPM limit actually measures. */
  minuteTokens: number;
  minuteRequests: number;
}

export function readUsage(): UsageSnapshot {
  const num = (key: string) => parseInt(localStorage.getItem(key) || '0', 10) || 0;
  const today = new Date().toDateString();
  const storedDate = localStorage.getItem(AI_KEYS.usageDate);
  const isCurrentDay = !storedDate || storedDate === today;

  let minuteTokens = 0;
  let minuteRequests = 0;
  try {
    const history: Array<{ ts: number; t: number; r: number }> = JSON.parse(
      localStorage.getItem(AI_KEYS.rollingHistory) || '[]',
    );
    const now = Date.now();
    for (const ev of history) {
      if (now - ev.ts >= 60000) continue;
      minuteTokens += ev.t;
      minuteRequests += ev.r;
    }
  } catch { /* corrupt history — treat as idle */ }

  return {
    totalTokens: num(AI_KEYS.usageTokens),
    totalRequests: num(AI_KEYS.usageRequests),
    dailyTokens: isCurrentDay ? num(AI_KEYS.dailyTokens) : 0,
    dailyRequests: isCurrentDay ? num(AI_KEYS.dailyRequests) : 0,
    minuteTokens,
    minuteRequests,
  };
}

export function resetUsageData(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(AI_KEYS.usageTokens, '0');
    localStorage.setItem(AI_KEYS.usageRequests, '0');
    localStorage.setItem(AI_KEYS.dailyTokens, '0');
    localStorage.setItem(AI_KEYS.dailyRequests, '0');
    localStorage.setItem(AI_KEYS.usageDate, new Date().toDateString());
    localStorage.setItem(AI_KEYS.rollingHistory, '[]');
    window.dispatchEvent(new Event(USAGE_EVENT));
    emitAISync('usage_reset');
  } catch { /* ignore */ }
}

/** Emitted after every call so open UI (Settings → usage) can refresh in-tab.
 *  A real `storage` event never fires in the tab that wrote the value. */
const USAGE_EVENT = 'typenova:usage';

export type ChatRole = 'system' | 'user' | 'assistant';
export interface ChatMessage {
  role: ChatRole;
  content: string;
}

export interface AIConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
}

export function getKeyPersistence(): KeyPersistence {
  if (typeof window === 'undefined') return 'persistent';
  try {
    const val = localStorage.getItem(AI_KEYS.keyPersistence);
    return val === 'session' ? 'session' : 'persistent';
  } catch {
    return 'persistent';
  }
}

export function setKeyPersistence(mode: KeyPersistence): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(AI_KEYS.keyPersistence, mode);
    const currentKey = getStoredAIKey();
    if (mode === 'session') {
      if (currentKey) sessionStorage.setItem(AI_KEYS.byokKey, currentKey);
      localStorage.removeItem(AI_KEYS.byokKey);
    } else {
      if (currentKey) localStorage.setItem(AI_KEYS.byokKey, currentKey);
      sessionStorage.removeItem(AI_KEYS.byokKey);
    }
    emitAISync('persistence', { mode });
  } catch { /* ignore */ }
}

export function getStoredAIKey(): string {
  if (typeof window === 'undefined') return '';
  try {
    const persistence = getKeyPersistence();
    if (persistence === 'session') {
      return (sessionStorage.getItem(AI_KEYS.byokKey) || '').trim();
    }
    return (localStorage.getItem(AI_KEYS.byokKey) || sessionStorage.getItem(AI_KEYS.byokKey) || '').trim();
  } catch {
    return '';
  }
}

export function saveStoredAIKey(key: string): void {
  if (typeof window === 'undefined') return;
  const trimmed = key.trim();
  const persistence = getKeyPersistence();
  try {
    if (persistence === 'session') {
      sessionStorage.setItem(AI_KEYS.byokKey, trimmed);
      localStorage.removeItem(AI_KEYS.byokKey);
    } else {
      localStorage.setItem(AI_KEYS.byokKey, trimmed);
      sessionStorage.removeItem(AI_KEYS.byokKey);
    }
    emitAISync('key', { key: trimmed });
  } catch { /* ignore */ }
}

export function saveStoredBaseUrl(url: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(AI_KEYS.byokUrl, url);
    emitAISync('url', { url });
  } catch { /* ignore */ }
}

export function saveStoredModel(model: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(AI_KEYS.byokModel, model);
    emitAISync('model', { model });
  } catch { /* ignore */ }
}

export function clearAllAIData(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(AI_KEYS.byokKey);
    sessionStorage.removeItem(AI_KEYS.byokKey);
    localStorage.removeItem(AI_KEYS.workingModels);
    localStorage.removeItem(AI_KEYS.usageTokens);
    localStorage.removeItem(AI_KEYS.usageRequests);
    localStorage.removeItem(AI_KEYS.dailyTokens);
    localStorage.removeItem(AI_KEYS.dailyRequests);
    localStorage.removeItem(AI_KEYS.usageDate);
    localStorage.removeItem(AI_KEYS.rollingHistory);
    localStorage.removeItem('typenova_aru_history');
    localStorage.removeItem('typenova_tech_history');
    emitAISync('clear');
  } catch { /* ignore */ }
}

export function redactApiKey(key: string): string {
  if (!key) return '';
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '••••••••';
  const prefix = trimmed.slice(0, 4);
  const suffix = trimmed.slice(-4);
  return `${prefix}••••••••••••••••${suffix}`;
}

function getAIConfig(): AIConfig {
  const rawUrl = typeof window !== 'undefined' ? (localStorage.getItem(AI_KEYS.byokUrl) || DEFAULT_BASE_URL) : DEFAULT_BASE_URL;
  const model = typeof window !== 'undefined' ? (localStorage.getItem(AI_KEYS.byokModel) || DEFAULT_MODEL) : DEFAULT_MODEL;

  return {
    apiKey: getStoredAIKey(),
    baseUrl: normalizeBaseUrl(rawUrl),
    model,
  };
}

export function hasAIKey(): boolean {
  return getAIConfig().apiKey !== '';
}

/** Check if Chrome's built-in Gemini Nano Prompt API is available. */
export function hasNativeAI(): boolean {
  if (typeof window === 'undefined') return false;
  const winAi = (window as unknown as { ai?: WindowAI }).ai;
  return !!winAi && !!winAi.languageModel && typeof winAi.languageModel.create === 'function';
}

function markModelWorking(model: string): void {
  if (!model || model.trim() === '') return;
  try {
    let working: string[] = JSON.parse(localStorage.getItem(AI_KEYS.workingModels) || '[]');
    working = [model, ...working.filter(m => m !== model)].slice(0, 15);
    localStorage.setItem(AI_KEYS.workingModels, JSON.stringify(working));
  } catch { /* ignore */ }
}

/** Roughly 4 characters per token — only used when the provider omits `usage`. */
function estimateTokens(chars: number): number {
  return Math.ceil(chars / 4);
}

function trackUsage(usage: unknown, fallbackChars: number): void {
  try {
    const reported = (usage as { total_tokens?: number } | undefined)?.total_tokens;
    const tokensUsed = typeof reported === 'number' ? reported : estimateTokens(fallbackChars);

    const currentTokens = parseInt(localStorage.getItem(AI_KEYS.usageTokens) || '0', 10) || 0;
    const currentReqs = parseInt(localStorage.getItem(AI_KEYS.usageRequests) || '0', 10) || 0;
    localStorage.setItem(AI_KEYS.usageTokens, String(currentTokens + tokensUsed));
    localStorage.setItem(AI_KEYS.usageRequests, String(currentReqs + 1));

    // Track Daily Usage
    const today = new Date().toDateString();
    const storedDate = localStorage.getItem(AI_KEYS.usageDate);
    if (storedDate !== today) {
      localStorage.setItem(AI_KEYS.dailyTokens, '0');
      localStorage.setItem(AI_KEYS.dailyRequests, '0');
      localStorage.setItem(AI_KEYS.usageDate, today);
    }
    const currentDailyTokens = parseInt(localStorage.getItem(AI_KEYS.dailyTokens) || '0', 10) || 0;
    const currentDailyReqs = parseInt(localStorage.getItem(AI_KEYS.dailyRequests) || '0', 10) || 0;
    localStorage.setItem(AI_KEYS.dailyTokens, String(currentDailyTokens + tokensUsed));
    localStorage.setItem(AI_KEYS.dailyRequests, String(currentDailyReqs + 1));

    // Maintain a rolling 60-second window to estimate usage rates since CORS blocks actual headers
    const now = Date.now();
    let history: { ts: number; t: number; r: number }[] = [];
    try {
      history = JSON.parse(localStorage.getItem(AI_KEYS.rollingHistory) || '[]');
    } catch { /* ignore */ }

    // Filter out events older than 60 seconds
    history = history.filter(ev => now - ev.ts < 60000);
    history.push({ ts: now, t: tokensUsed, r: 1 });
    localStorage.setItem(AI_KEYS.rollingHistory, JSON.stringify(history));

    window.dispatchEvent(new Event(USAGE_EVENT));
    // Legacy listeners (SettingsModal) still watch for a synthetic `storage` event.
    window.dispatchEvent(new Event('storage'));
  } catch (e) {
    console.warn('Failed to track AI usage', e);
  }
}

export class AIError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'AIError';
    this.status = status;
  }
}

export class MissingKeyError extends AIError {
  constructor(message = 'No API key configured. Connect your free Groq key in Settings → Smart Engine.') {
    super(message);
    this.name = 'MissingKeyError';
  }
}

/** Turn a failed response into the provider's own message rather than a bare status code. */
async function toAIError(response: Response): Promise<AIError> {
  let detail = '';
  try {
    const body = await response.text();
    try {
      const parsed = JSON.parse(body);
      detail = parsed?.error?.message || parsed?.message || body;
    } catch {
      detail = body;
    }
  } catch {
    /* body already consumed or unreadable */
  }
  detail = detail.trim().slice(0, 300);
  const activeKey = getStoredAIKey();
  if (activeKey && activeKey.length >= 4 && detail.includes(activeKey)) {
    detail = detail.replaceAll(activeKey, redactApiKey(activeKey));
  }
  // Redact typical provider API key tokens (OpenAI sk-, Groq gsk_, Google AIza) to prevent leakage
  detail = detail.replace(/(?:sk-|gsk_|AIza)[a-zA-Z0-9_-]{8,}/g, (match) => redactApiKey(match));

  if (response.status === 401 || response.status === 403) {
    const errorMsg = detail || 'Your API key was rejected. Check it in Settings → Smart Engine.';
    emitHealthSignal({
      type: 'ai_auth_error',
      severity: 'error',
      subsystem: 'ai',
      message: errorMsg,
    });
    return new AIError(errorMsg, response.status);
  }
  if (response.status === 429) {
    const retry = response.headers.get('retry-after');
    const errorMsg = `Rate limited by your provider${retry ? ` — try again in ${retry}s` : ''}.${detail ? ` ${detail}` : ''}`;
    emitHealthSignal({
      type: 'ai_rate_limit',
      severity: 'warning',
      subsystem: 'ai',
      message: errorMsg,
    });
    return new AIError(errorMsg, 429);
  }
  if (response.status >= 500) {
    const errorMsg = detail || `AI provider service error (HTTP ${response.status}).`;
    emitHealthSignal({
      type: 'ai_network_error',
      severity: 'error',
      subsystem: 'ai',
      message: errorMsg,
    });
    return new AIError(errorMsg, response.status);
  }
  return new AIError(detail || `Request failed (HTTP ${response.status}).`, response.status);
}

export interface ChatOptions {
  signal?: AbortSignal;
  temperature?: number;
  maxTokens?: number;
  mode?: 'byok' | 'global';
  forceLocal?: boolean;
  stats?: { wpm?: number; accuracy?: number; streak?: number; weakKeys?: Array<{ key: string; errorRate?: number }> | string[] };
  persona?: AruPersona;
  /** Called with each incremental chunk of text when streaming. */
  onDelta?: (chunk: string) => void;
}

export interface ChatResult {
  text: string;
  /** `length` means the provider hit maxTokens and the reply is cut off. */
  finishReason: string | null;
}

/**
 * One non-streaming or streaming chat completion. Streaming is used whenever
 * `onDelta` is supplied; the full text is still returned at the end.
 */
export async function chatCompletion(messages: ChatMessage[], opts: ChatOptions = {}): Promise<ChatResult> {
  const config = getAIConfig();
  const mode = opts.mode || 'byok';

  // Route to local Gemini Nano if forced, OR if we have no cloud key but native AI exists
  if (opts.forceLocal || (!config.apiKey && hasNativeAI())) {
    if (opts.signal?.aborted) {
      throw opts.signal.reason ?? new DOMException('Aborted', 'AbortError');
    }
    try {
      const winAi = (window as unknown as { ai?: WindowAI }).ai;
      if (!winAi) throw new Error('window.ai not available');

      if (typeof winAi.languageModel.capabilities === 'function') {
        const caps = await winAi.languageModel.capabilities();
        if (caps?.available === 'no') throw new Error('Chrome Gemini Nano unavailable');
      }

      const session = await winAi.languageModel.create();
      const promptText = messages.map(m => `${m.role}: ${m.content}`).join('\n') + '\nassistant:';

      const promptPromise = session.prompt(promptText);
      const result = opts.signal
        ? await new Promise<string>((resolve, reject) => {
            const onAbort = () => reject(opts.signal?.reason ?? new DOMException('Aborted', 'AbortError'));
            if (opts.signal!.aborted) return onAbort();
            opts.signal!.addEventListener('abort', onAbort, { once: true });
            promptPromise.then(
              val => {
                opts.signal?.removeEventListener('abort', onAbort);
                resolve(val);
              },
              err => {
                opts.signal?.removeEventListener('abort', onAbort);
                reject(err);
              },
            );
          })
        : await promptPromise;

      return { text: result, finishReason: 'stop' };
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      console.warn('Native AI failed:', err);
      // Fall through to throw MissingKeyError if there's no key
      if (!config.apiKey && mode === 'byok') throw new MissingKeyError();
    }
  }

  let finalUrl = `${config.baseUrl}/chat/completions`;
  let finalKey = config.apiKey;
  // Use a sensible default model for global if the user hasn't selected one
  let finalModel = config.model;

  if (mode === 'global') {
    const { supabase } = await import('@/lib/supabase');
    if (!supabase) throw new AIError('Global engine unavailable (Supabase not initialized).');
    const { SUPABASE_URL } = await import('@/data/constants');
    const { data } = await supabase.auth.getSession();

    const accessToken = data.session?.access_token;
    if (!accessToken) {
      throw new AIError('Sign in required to use the cloud proxy.', 401);
    }
    finalKey = accessToken;
    finalUrl = `${SUPABASE_URL}/functions/v1/ai-proxy`;
    // Use the requested model for the Technician
    finalModel = 'llama-3.1-8b-instant';
  } else {
    if (!finalKey) {
      throw new MissingKeyError('No API key configured. Connect your free Groq API key to activate Aru AI.');
    }
  }

  const stream = typeof opts.onDelta === 'function';
  const payload = JSON.stringify({
    model: finalModel,
    messages,
    temperature: opts.temperature ?? 0.7,
    max_tokens: opts.maxTokens ?? 2500,
    ...(stream ? { stream: true } : {}),
  });

  const timeoutMs = 30000;
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => {
    timeoutController.abort(new Error('AI request timed out after 30 seconds'));
  }, timeoutMs);

  const effectiveSignal = timeoutController.signal;
  let cleanupSignalListener: (() => void) | undefined;
  if (opts.signal) {
    if (opts.signal.aborted) {
      clearTimeout(timeoutId);
      throw opts.signal.reason ?? new Error('Aborted');
    }
    const onParentAbort = () => timeoutController.abort(opts.signal?.reason);
    opts.signal.addEventListener('abort', onParentAbort, { once: true });
    cleanupSignalListener = () => opts.signal?.removeEventListener('abort', onParentAbort);
  }

  let response: Response;
  try {
    response = await fetch(finalUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${finalKey}` },
      body: payload,
      signal: effectiveSignal,
    });
  } catch (err: unknown) {
    if (opts.signal?.aborted) throw err;
    const msg = err instanceof Error ? err.message : 'Network failure';
    emitHealthSignal({
      type: 'ai_network_error',
      severity: 'error',
      subsystem: 'ai',
      message: `Failed to reach AI endpoint: ${msg}`,
    });
    throw new AIError(`Could not reach AI provider: ${msg}`);
  } finally {
    clearTimeout(timeoutId);
    cleanupSignalListener?.();
  }

  if (!response.ok) throw await toAIError(response);

  if (!stream) {
    let data: any;
    try {
      data = await response.json();
    } catch {
      throw new AIError('AI provider returned an unparseable or non-JSON response.');
    }
    const text: string = data.choices?.[0]?.message?.content ?? '';
    trackUsage(data.usage, payload.length + text.length);
    if (mode === 'byok') markModelWorking(finalModel);
    return { text, finishReason: data.choices?.[0]?.finish_reason ?? null };
  }

  const streamResult = await readStream(response, payload.length, opts.onDelta!);
  if (mode === 'byok') markModelWorking(finalModel);
  return streamResult;
}

async function readStream(
  response: Response,
  requestChars: number,
  onDelta: (chunk: string) => void,
): Promise<ChatResult> {
  const reader = response.body?.getReader();
  if (!reader) throw new AIError('Your provider returned an empty response stream.');

  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let finishReason: string | null = null;
  let usage: unknown;

  const processFrame = (frame: string) => {
    for (const line of frame.split('\n')) {
      const trimmedLine = line.trim();
      if (!trimmedLine.startsWith('data:')) continue;
      const data = trimmedLine.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      try {
        const parsed = JSON.parse(data);
        if (parsed.error) {
          const errMsg = typeof parsed.error === 'string' ? parsed.error : parsed.error.message || 'Stream error from AI provider';
          throw new AIError(errMsg);
        }
        const choice = parsed.choices?.[0];
        const delta: string | undefined = choice?.delta?.content;
        if (delta) {
          text += delta;
          onDelta(delta);
        }
        if (choice?.finish_reason) finishReason = choice.finish_reason;
        if (parsed.usage) usage = parsed.usage;
      } catch (e) {
        if (e instanceof AIError) throw e;
        /* a malformed frame shouldn't kill the whole reply */
      }
    }
  };

  try {
    for (; ;) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      // SSE frames are separated by a blank line (\n\n or \r\n\r\n); keep the trailing partial frame.
      const normalized = buffer.replace(/\r\n/g, '\n');
      const frames = normalized.split('\n\n');
      buffer = frames.pop() ?? '';

      for (const frame of frames) {
        processFrame(frame);
      }
    }

    if (buffer.trim()) {
      processFrame(buffer.replace(/\r\n/g, '\n'));
    }
  } finally {
    reader.releaseLock();
  }

  trackUsage(usage, requestChars + text.length);
  return { text, finishReason };
}

export interface EngineTierStatus {
  tier: 'cloud' | 'native_nano' | 'procedural';
  label: string;
  providerId: string;
  model: string;
  isReady: boolean;
  hasKey: boolean;
  hasNative: boolean;
}

export function getEngineTierStatus(): EngineTierStatus {
  const config = getAIConfig();
  const hasKey = !!config.apiKey;
  const hasNative = hasNativeAI();
  const provider = providerForUrl(config.baseUrl) || (config.baseUrl ? { id: 'custom', label: 'Custom' } : { id: 'groq', label: 'Groq' });

  if (hasKey) {
    return {
      tier: 'cloud',
      label: `Cloud AI (${provider.label})`,
      providerId: provider.id,
      model: config.model,
      isReady: true,
      hasKey: true,
      hasNative,
    };
  }

  if (hasNative) {
    return {
      tier: 'native_nano',
      label: 'Chrome Gemini Nano (Local)',
      providerId: 'google_nano',
      model: 'gemini-nano',
      isReady: true,
      hasKey: false,
      hasNative: true,
    };
  }

  return {
    tier: 'procedural',
    label: 'Local Typing Heuristics',
    providerId: 'local_heuristic',
    model: 'procedural-v2',
    isReady: true,
    hasKey: false,
    hasNative: false,
  };
}

interface KeyDiagnostic {
  key: string;
  errorRate: number;
  avgMs: number;
  finger: string;
  grade: KeyGrade;
  row: 'number' | 'top' | 'home' | 'bottom' | 'symbol';
}

interface BiomechanicalProfile {
  wpm: number;
  recentWpmDelta: number;
  accuracy: number;
  consistency: number;
  estimatedCpi: number;
  estimatedGrade: string;
  streak: number;
  testsCompleted: number;
  weakKeys: KeyDiagnostic[];
  slowestKeys: KeyDiagnostic[];
  weakestFinger: string;
  weakestRow: string;
  handSkewLabel: string;
  troubleWords: string[];
  dueReviewWords: string[];
}

const TOP_ROW_SET = new Set(['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P']);
const HOME_ROW_SET = new Set(['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ';', "'"]);
const BOTTOM_ROW_SET = new Set(['Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/']);
const NUM_ROW_SET = new Set(['`', '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '=']);

function classifyKeyRow(upperKey: string): KeyDiagnostic['row'] {
  if (HOME_ROW_SET.has(upperKey)) return 'home';
  if (TOP_ROW_SET.has(upperKey)) return 'top';
  if (BOTTOM_ROW_SET.has(upperKey)) return 'bottom';
  if (NUM_ROW_SET.has(upperKey)) return 'number';
  return 'symbol';
}

const ROW_LABELS: Record<KeyDiagnostic['row'], string> = {
  home: 'Home Row (ASDF–JKL;)',
  top: 'Upper Reach Row (QWERTY)',
  bottom: 'Bottom Curl Row (ZXCVB)',
  number: 'Number Row (1–0)',
  symbol: 'Outer Symbol Sector',
};

function buildBiomechanicalProfile(
  stats?: { wpm?: number; accuracy?: number; streak?: number; weakKeys?: Array<{ key: string; errorRate?: number }> | string[] }
): BiomechanicalProfile {
  try {
    const progress = readLocalProgress();
    const history = loadHistory();
    const recent = history.slice(-5);
    const baseline = history.slice(-20, -5);

    const recentAvgWpm = recent.length
      ? Math.round(recent.reduce((s, e) => s + e.wpm, 0) / recent.length)
      : 0;
    const baselineAvgWpm = baseline.length
      ? Math.round(baseline.reduce((s, e) => s + e.wpm, 0) / baseline.length)
      : recentAvgWpm;

    const recentAvgAcc = recent.length
      ? Math.round(recent.reduce((s, e) => s + e.acc, 0) / recent.length)
      : 96;
    const recentAvgCons = recent.length
      ? Math.round(recent.reduce((s, e) => s + (e.cons ?? 90), 0) / recent.length)
      : 88;

    const wpm = stats?.wpm && stats.wpm > 0 ? Math.round(stats.wpm) : (recentAvgWpm || 75);
    const accuracy = stats?.accuracy && stats.accuracy > 0 ? Math.round(stats.accuracy) : recentAvgAcc;
    const streak = stats?.streak ?? (progress.daily?.streak || 0);

    const rawHeatmap = (progress.heatmap || {}) as Record<string, { total: number; errors: number; totalMs?: number }>;
    const heatmapDiagnostics: KeyDiagnostic[] = Object.entries(rawHeatmap)
      .filter(([k, v]) => v && v.total >= 5 && k !== 'SPACE' && k !== 'ENTER')
      .map(([k, v]) => {
        const upper = k.toUpperCase();
        const errorRate = v.errors / Math.max(1, v.total);
        const avgMs = v.totalMs && v.totalMs > 0 ? Math.round(v.totalMs / v.total) : 142;
        const finger = fingerOf(upper).finger;
        return {
          key: k.toLowerCase(),
          errorRate,
          avgMs,
          finger,
          grade: gradeKey(errorRate, avgMs),
          row: classifyKeyRow(upper),
        };
      });

    // Respect explicit caller weakKeys first (ensures deterministic drill tags in tests & live sessions),
    // enriched with real latency/finger data from the heatmap when available.
    const byKey = new Map(heatmapDiagnostics.map(d => [d.key, d]));
    let weakKeys: KeyDiagnostic[] = [];

    if (stats?.weakKeys && stats.weakKeys.length > 0) {
      weakKeys = stats.weakKeys.slice(0, 4).map(item => {
        const rawKey = (typeof item === 'string' ? item : item.key).toLowerCase();
        const passedRate = typeof item === 'string' ? undefined : item.errorRate;
        const existing = byKey.get(rawKey);
        const upper = rawKey.toUpperCase();
        const errorRate = passedRate ?? existing?.errorRate ?? 0.08;
        const avgMs = existing?.avgMs ?? 155;
        return {
          key: rawKey,
          errorRate,
          avgMs,
          finger: existing?.finger ?? fingerOf(upper).finger,
          grade: gradeKey(errorRate, avgMs),
          row: classifyKeyRow(upper),
        };
      });
    } else {
      weakKeys = [...heatmapDiagnostics]
        .filter(k => k.errorRate > 0)
        .sort((a, b) => (b.errorRate * 1.5 + b.avgMs / 500) - (a.errorRate * 1.5 + a.avgMs / 500))
        .slice(0, 4);
    }

    if (weakKeys.length === 0) {
      weakKeys = [
        { key: 'e', errorRate: 0.05, avgMs: 145, finger: 'L-Middle', grade: 'A', row: 'top' },
        { key: 'r', errorRate: 0.05, avgMs: 152, finger: 'L-Index', grade: 'A', row: 'top' },
        { key: 't', errorRate: 0.04, avgMs: 160, finger: 'L-Index', grade: 'A', row: 'top' },
      ];
    }

    const slowestKeys = [...(heatmapDiagnostics.length > 0 ? heatmapDiagnostics : weakKeys)]
      .sort((a, b) => b.avgMs - a.avgMs)
      .slice(0, 3);

    // Compute finger strain index & row bottleneck
    const fingerStrain: Record<string, number> = {};
    const rowStrain: Record<KeyDiagnostic['row'], number> = { home: 0, top: 0, bottom: 0, number: 0, symbol: 0 };
    const sourceDiag = heatmapDiagnostics.length > 0 ? heatmapDiagnostics : weakKeys;

    for (const d of sourceDiag) {
      const strain = d.errorRate * 100 + Math.max(0, d.avgMs - 120) * 0.22;
      fingerStrain[d.finger] = (fingerStrain[d.finger] || 0) + strain;
      rowStrain[d.row] = (rowStrain[d.row] || 0) + strain;
    }

    const weakestFinger = Object.entries(fingerStrain).sort((a, b) => b[1] - a[1])[0]?.[0] || weakKeys[0].finger;
    const weakestRowKey = (Object.entries(rowStrain).sort((a, b) => b[1] - a[1])[0]?.[0] || 'top') as KeyDiagnostic['row'];

    const balance = computeHandBalance(rawHeatmap);
    const handSkewLabel = `${Math.round(balance.left * 100)}% Left / ${Math.round(balance.right * 100)}% Right`;

    const cpiObj = calculateCPI(wpm, accuracy, Math.max(25, progress.bestCombo || 40), recentAvgCons, 120);

    return {
      wpm,
      recentWpmDelta: recentAvgWpm - baselineAvgWpm,
      accuracy,
      consistency: recentAvgCons,
      estimatedCpi: cpiObj.cpi,
      estimatedGrade: cpiObj.grade,
      streak,
      testsCompleted: progress.tests || history.length,
      weakKeys,
      slowestKeys,
      weakestFinger,
      weakestRow: ROW_LABELS[weakestRowKey],
      handSkewLabel,
      troubleWords: weakestWords(progress.wordWeakness, 4),
      dueReviewWords: dueWords(progress.wordWeakness, todayKey()).slice(0, 4),
    };
  } catch {
    return {
      wpm: stats?.wpm ? Math.round(stats.wpm) : 75,
      recentWpmDelta: 0,
      accuracy: stats?.accuracy ? Math.round(stats.accuracy) : 96,
      consistency: 88,
      estimatedCpi: 78,
      estimatedGrade: 'A',
      streak: stats?.streak ?? 0,
      testsCompleted: 0,
      weakKeys: [
        { key: 'e', errorRate: 0.05, avgMs: 145, finger: 'L-Middle', grade: 'A', row: 'top' },
        { key: 'r', errorRate: 0.05, avgMs: 152, finger: 'L-Index', grade: 'A', row: 'top' },
        { key: 't', errorRate: 0.04, avgMs: 160, finger: 'L-Index', grade: 'A', row: 'top' },
      ],
      slowestKeys: [],
      weakestFinger: 'L-Index',
      weakestRow: 'Upper Reach Row (QWERTY)',
      handSkewLabel: '50% Left / 50% Right',
      troubleWords: [],
      dueReviewWords: [],
    };
  }
}

let proceduralTurnCounter = 0;

export function generateProceduralCoachResponse(
  userQuery: string,
  stats?: { wpm?: number; accuracy?: number; streak?: number; weakKeys?: Array<{ key: string; errorRate?: number }> | string[] },
  personaId: AruPersona = getAruPersona()
): string {
  const persona = ARU_PERSONAS[personaId] || ARU_PERSONAS.tactical;
  const lower = userQuery.toLowerCase().trim();
  const bio = buildBiomechanicalProfile(stats);
  const turn = proceduralTurnCounter++;

  const keysList = bio.weakKeys.map(k => k.key);
  const formattedKeys = bio.weakKeys
    .map(k => `[${k.key.toUpperCase()}] (${Math.round(k.errorRate * 100)}% err, ~${k.avgMs}ms)`)
    .join(', ');
  const compactKeys = keysList.map(k => `[${k.toUpperCase()}]`).join(', ');
  const drillArg = keysList.join(',');
  const trendStr = bio.recentWpmDelta > 2
    ? `+${bio.recentWpmDelta} WPM above your baseline`
    : bio.recentWpmDelta < -2
    ? `${bio.recentWpmDelta} WPM below your baseline`
    : 'holding steady at your baseline';

  // Intent 0: Connectivity / Ping Test
  if (lower.includes('calibrated') || lower.includes('online') || lower.includes('ping') || lower.includes('aru ai is')) {
    return 'Aru AI is online and ready!';
  }

  // Intent 1: Finger / Hand / Row / Ergonomics / Fatigue
  if (/\b(finger|fingers|pinky|ring|index|thumb|hand|hands|wrist|ergonomic|posture|fatigue|strain|row|reach)\b/.test(lower)) {
    return `Typing metrics show your highest error and latency load is on **${bio.weakestFinger}** across the **${bio.weakestRow}** (hand workload: **${bio.handSkewLabel}**). Primary trouble keys are ${formattedKeys}. Keep your wrists floating level rather than anchored to the desk so your ${bio.weakestFinger} pivots from the knuckle, then run this isolation set:\n\n[[action:drill:${drillArg}]]`;
  }

  // Intent 2: Leitner Word Weakness / Vocabulary / Spaced Repetition
  if (/\b(word|words|vocabulary|leitner|review|due|sequence|fumble|syllable)\b/.test(lower)) {
    const wordsToCite = bio.dueReviewWords.length > 0 ? bio.dueReviewWords : bio.troubleWords;
    if (wordsToCite.length > 0) {
      return `Your Leitner word-weakness map has flagged **${wordsToCite.join(', ')}** as motor-sequence bottlenecks (${bio.dueReviewWords.length} due for review today). Whole-word fumbles happen when one finger fires early in a digraph—type those words at 85% speed with uniform rhythm, or drill their core transition keys now:\n\n[[action:drill:${drillArg}]]`;
    }
    return `Your Leitner word-weakness queue is currently clear! Complete a few more standard runs so I can track which multi-letter word sequences cause stumbles. In the meantime, sharpen your top key transitions on ${compactKeys}:\n\n[[action:drill:${drillArg}]]`;
  }

  // Intent 3: Rhythm / Consistency / IKI / Cadence / Fluidity
  if (/\b(rhythm|cadence|consistency|iki|interval|fluidity|hesitation|pause|metronome|flow|stutter|variance)\b/.test(lower)) {
    const slowestLabel = bio.slowestKeys.length > 0
      ? bio.slowestKeys.map(k => `[${k.key.toUpperCase()}] (~${k.avgMs}ms)`).join(', ')
      : compactKeys;
    return `Your rhythm consistency is averaging **${bio.consistency}%** at **${bio.wpm} WPM**. Inter-keystroke interval (IKI) spikes are steepest on ${slowestLabel}. Sustained WPM comes from compressing your slowest 10% transitions rather than mashing easy words—slow your burst peaks by 5% and keep an even metronome beat across this drill:\n\n[[action:drill:${drillArg}]]`;
  }

  // Intent 4: Accuracy / Mistakes / Typos / Backspace Tax
  if (/\b(accuracy|mistake|mistakes|error|errors|typo|typos|backspace|sloppy|miss|precision)\b/.test(lower)) {
    return `Session precision is at **${bio.accuracy}%** with primary slip clusters on ${formattedKeys} (driven by **${bio.weakestFinger}**). Every uncorrected or backspaced typo costs ~3x the time of a slightly slower, clean keystroke. Drop your target pace to ${Math.max(30, bio.wpm - 8)} WPM, read 2 words ahead of your caret, and clean up these exact keys:\n\n[[action:drill:${drillArg}]]`;
  }

  // Intent 5: Practice / Drill / Weak Keys / What to train next
  if (/\b(practice|drill|weak|what should i|next|train|improve|focus|recommend)\b/.test(lower)) {
    const wordNote = bio.troubleWords.length > 0
      ? ` Trouble words in your Leitner log include **${bio.troubleWords.slice(0, 3).join(', ')}**.`
      : '';
    if (persona.id === 'zen') {
      return `Inter-keystroke intervals (${bio.wpm} WPM, ${bio.consistency}% consistency) show timing variance around ${formattedKeys} on **${bio.weakestFinger}**.${wordNote} Maintain a relaxed metronome rhythm and let transitions execute without force:\n\n[[action:drill:${drillArg}]]\n\nSpeed stabilizes when pacing variance flattens.`;
    }
    if (persona.id === 'cyberpunk') {
      return `Stats trace (${bio.wpm} WPM, ${trendStr}, CPI ~${bio.estimatedCpi}): transition latency spikes across ${formattedKeys} on **${bio.weakestFinger}** (${bio.weakestRow}).${wordNote} Start targeted drill:\n\n[[action:drill:${drillArg}]]`;
    }
    if (persona.id === 'hype') {
      return `Clocking **${bio.wpm} WPM** (${trendStr})! Burst velocity drops during transitions involving ${formattedKeys} on **${bio.weakestFinger}**.${wordNote} Attack these key combinations with high-frequency sprint sets:\n\n[[action:drill:${drillArg}]]`;
    }
    return `Run analysis complete (${bio.wpm} WPM | ${bio.accuracy}% acc | Grade ${bio.estimatedGrade}). Key transition delays are highest on ${formattedKeys} via **${bio.weakestFinger}**.${wordNote} Recommended practice drill:\n\n[[action:drill:${drillArg}]]\n\nPrioritize clean return to the home row over raw speed.`;
  }

  // Intent 6: Stop looking at keyboard / Touch Typing / Blind Mode
  if (/\b(look|looking|keyboard|screen|blind|sight|glance|touch typing|home row)\b/.test(lower)) {
    if (persona.id === 'cyberpunk') {
      return `Visual scanning creates a ~250ms optical context-switch latency penalty. Index hand position strictly via the tactile homing ridges on **F** and **J**, enable **Blind Mode** on the arena bar, and train **${bio.weakestFinger}** to locate ${compactKeys} by proprioception:\n\n[[action:drill:${drillArg}]]`;
    }
    return `To stop glancing at the keyboard, anchor your index fingers on the physical tactile ridges of **F** and **J** and keep your eyes 2 words ahead of the active caret. Enable **Blind Mode** or **Fog of War** for 5-minute sessions so **${bio.weakestFinger}** learns the exact reach to ${compactKeys}:\n\n[[action:drill:${drillArg}]]`;
  }

  // Intent 7: Hardware / Mechanical Keyboards / Switches / WebHID Polling
  if (/\b(switch|switches|mechanical|board|linear|tactile|clicky|polling|webhid|debounce|chatter|hz)\b/.test(lower)) {
    return `For high-speed touch typing, light linear switches (45g–50g actuation) minimize **${bio.weakestFinger}** fatigue during extended sessions, whereas subtle tactile switches help prevent accidental actuations if your accuracy (${bio.accuracy}%) dips below 95%. You can measure your keyboard's live USB polling rate (125Hz–8000Hz), jitter, and switch contact chatter in TypeNova's **WebHID Hardware Benchmark**.`;
  }

  // Intent 8: Speed / Cadence / WPM Plateaus / Burst Sprints
  if (/\b(speed|fast|faster|plateau|wpm|burst|slow|stuck|ceiling)\b/.test(lower)) {
    const precisionPace = Math.max(30, Math.round(bio.wpm * 0.85));
    const sprintPace = Math.round(bio.wpm * 1.15);
    return `Your current baseline is **${bio.wpm} WPM** (${trendStr}) at **${bio.consistency}%** consistency. Breaking a plateau requires separating accuracy control from focused speed sprints:\n1. **Consolidation (5 mins):** Type at **${precisionPace} WPM** holding 99%+ accuracy to eliminate hesitation on ${compactKeys}.\n2. **Over-Speed Burst (15s Timed):** Push to **${sprintPace} WPM** reading 2–3 words ahead so your fingers never wait on visual decoding.\n\n[[action:drill:${drillArg}]]`;
  }

  // Intent 9: CPI / Grades / Scoring / XP Progression
  if (/\b(cpi|grade|grades|score|scoring|s\+|xp|level|rank|accolade)\b/.test(lower)) {
    return `Your current profile projects a **CPI of ~${bio.estimatedCpi} (Grade ${bio.estimatedGrade})** at **${bio.wpm} WPM** and **${bio.accuracy}%** accuracy. Because CPI weights speed by \`(Accuracy / 100)²\` and adds a +20 to +35 bonus at ≥98% accuracy, raising precision on ${compactKeys} boosts your CPI and XP multiplier faster than raw speed alone:\n\n[[action:drill:${drillArg}]]`;
  }

  // Intent 10: Settings / AI Key / Configuration
  if (/\b(key|api|groq|openrouter|gemini|model|settings|byok|cloud)\b/.test(lower)) {
    return `You can switch coaching personas, test live inference latency, or connect a free Groq, OpenRouter, or Google AI Studio key in **Settings → Smart Engine**:\n\n[[action:settings:ai]]`;
  }

  // Fallback: Rotating, persona-aware, data-backed coaching
  const variants = [
    `Baseline metrics logged at **${bio.wpm} WPM** (${trendStr}) with **${bio.accuracy}%** accuracy and **${bio.consistency}%** rhythm consistency. Your main bottleneck is ${formattedKeys} on **${bio.weakestFinger}** (${bio.weakestRow}). Isolate those transitions below:\n\n[[action:drill:${drillArg}]]`,
    `Finger load summary: hand balance is **${bio.handSkewLabel}**, with **${bio.weakestFinger}** showing the steepest latency spikes on ${compactKeys}.${bio.troubleWords.length ? ` Watch your letter ordering on **${bio.troubleWords.slice(0, 2).join(', ')}**.` : ''} Launch a focused drill:\n\n[[action:drill:${drillArg}]]`,
    `Session profile: **${bio.wpm} WPM** baseline (projected **CPI ~${bio.estimatedCpi}, Grade ${bio.estimatedGrade}**) with a **${bio.streak}-day** streak. Smoothing transitions on ${formattedKeys} is your fastest path to the next tier:\n\n[[action:drill:${drillArg}]]`,
  ];

  const tip = (!hasAIKey() && !hasNativeAI() && turn % 2 === 0)
    ? '\n\n*Tip: Connect a free Groq API key in Settings → Smart Engine for unrestricted generative AI coaching.*'
    : '';

  return `${variants[turn % variants.length]}${tip}`;
}

export interface RaceTelemetry {
  wpm: number;
  accuracy: number;
  cpi?: number;
  grade?: string;
  consistency?: number;
  burstWpm?: number;
  weakKeys?: string[];
  mode?: string;
}

export function getProceduralDebriefInsight(
  telemetry: RaceTelemetry,
  persona: PersonaConfig,
  weakKeys: string[]
): string {
  const wpm = Math.round(telemetry.wpm);
  const acc = Math.round(telemetry.accuracy);
  const cons = Math.round(telemetry.consistency ?? 88);
  const burst = telemetry.burstWpm ? Math.round(telemetry.burstWpm) : wpm + 14;
  const keysStr = weakKeys.length > 0 ? weakKeys.map(k => k.toUpperCase()).join(', ') : 'home row';
  const primaryFinger = weakKeys[0] ? fingerOf(weakKeys[0].toUpperCase()).finger : 'index';

  // Regime 1: Precision breakdown (<92% accuracy)
  if (acc < 92) {
    return `Accuracy dipped to ${acc}% at ${wpm} WPM—slip clusters on [${keysStr}] (${primaryFinger}) triggered backspace drag; trim raw pace by 8% to lock in clean strikes.`;
  }

  // Regime 2: High burst ceiling but spiky rhythm consistency (<78% cons or >=28 WPM burst gap)
  if (cons < 78 || burst - wpm >= 28) {
    return `Peak burst hit ${burst} WPM but cadence variance (${cons}% consistency) cost ${Math.max(8, burst - wpm)} WPM across [${keysStr}]—keep a 2-word look-ahead to smooth out mid-run pauses.`;
  }

  // Regime 3: Apex S+/S execution (>=98% acc and >=90 WPM)
  if (acc >= 98 && wpm >= 90) {
    return `Apex ${wpm} WPM execution at ${acc}% precision (${cons}% consistency)—shave the last micro-delays off [${keysStr}] (${primaryFinger}) to push your ${burst} WPM burst ceiling even higher.`;
  }

  // Regime 4: Ultra-clean accuracy (>=97%) with room to push velocity (<75 WPM)
  if (acc >= 97 && wpm < 75) {
    return `Rock-solid ${acc}% precision at ${wpm} WPM—your ${primaryFinger} control is dialed in, so push raw sprint tempo by +10% across [${keysStr}] to convert accuracy into velocity.`;
  }

  // Regime 5: Persona-tailored standard debriefs
  if (persona.id === 'zen') {
    return `Centered ${wpm} WPM flow (${acc}% precision, ${cons}% consistency); soften ${primaryFinger} key releases across [${keysStr}] to sustain effortless metronome cadence.`;
  }
  if (persona.id === 'cyberpunk') {
    return `Run clocked at ${wpm} WPM (burst ${burst} WPM, CPI ${telemetry.cpi ?? 'standard'}) | ${acc}% precision; tighten ${primaryFinger} speed on [${keysStr}].`;
  }
  if (persona.id === 'hype') {
    return `Blazing ${wpm} WPM run (${burst} WPM peak, ${acc}% precision)! Attack [${keysStr}] on your ${primaryFinger} next sprint to push your speed ceiling!`;
  }
  return `Solid finger control at ${wpm} WPM (${acc}% accuracy, ${cons}% consistency); tighten ${primaryFinger} transitions on [${keysStr}] to close the ${Math.max(5, burst - wpm)} WPM gap to your burst peak.`;
}

export async function generateAruDebrief(
  telemetry: RaceTelemetry,
  personaOverride?: AruPersona
): Promise<{ insight: string; drillKeys: string[]; engineTier: string }> {
  const persona = ARU_PERSONAS[personaOverride || getAruPersona()] || ARU_PERSONAS.tactical;
  const weakKeys = (telemetry.weakKeys && telemetry.weakKeys.length > 0)
    ? telemetry.weakKeys.slice(0, 4)
    : ['e', 'r', 't'];

  const hasKey = hasAIKey();
  const hasNative = hasNativeAI();

  // 1. Live Generative AI (BYOK Cloud or Native Gemini Nano)
  if (hasKey || hasNative) {
    try {
      const prompt = `${persona.systemInstruction}
Provide a single punchy, highly-personalized 1-sentence post-race debrief based on this race telemetry:
WPM: ${Math.round(telemetry.wpm)}, Accuracy: ${Math.round(telemetry.accuracy)}%, CPI: ${telemetry.cpi ?? 'N/A'}, Consistency: ${telemetry.consistency ? Math.round(telemetry.consistency) + '%' : 'N/A'}, Weak Keys: [${weakKeys.join(', ')}].
Constraint: Output strictly ONE direct advice sentence under 25 words. No thinking tags, no conversational pleasantries, no quotes, no markdown headers. Direct sentence only.`;

      // 180 tokens allows ample headroom for model reasoning/thinking tokens without truncating
      const { text } = await chatCompletion(
        [{ role: 'user', content: prompt }],
        { maxTokens: 180, temperature: 0.6 }
      );

      // Strip reasoning/thinking tags (e.g. <think>...</think>, <thought>...</thought>)
      let clean = stripReasoningTags(text)
        .replace(/^["'`]|["'`]$/g, '')
        .trim();

      // Extract first complete line if multi-line output was returned
      const lines = clean.split('\n').map(l => l.trim()).filter(Boolean);
      if (lines.length > 0) {
        clean = lines[0].replace(/^[-*•]\s*/, '');
      }

      if (clean.length > 8) {
        return {
          insight: clean,
          drillKeys: weakKeys,
          engineTier: hasKey ? 'cloud' : 'native_nano',
        };
      }
    } catch (err) {
      console.warn('Live debrief generation failed, falling back to intelligent offline heuristics:', err);
    }
  }

  // 2. Fallback for Connected Key / Native AI users: Never show unconfigured message!
  if (hasKey || hasNative) {
    return {
      insight: getProceduralDebriefInsight(telemetry, persona, weakKeys),
      drillKeys: weakKeys,
      engineTier: 'procedural',
    };
  }

  // 3. Truly Unconfigured State (No API key and no window.ai)
  return {
    insight: 'Connect a free Groq API key in Settings or Aru Chat to unlock live AI post-race debriefs.',
    drillKeys: weakKeys,
    engineTier: 'unconfigured',
  };
}

