/**
 * The Technician's hybrid & deep-offline brain.
 *
 * Combines three coordinated layers:
 *   1. TYPO-TOLERANT OFFLINE NLP + REASONING ENGINES: Morphological stemming,
 *      bounded Damerau-Levenshtein fuzzy matching, synonym expansion, stateful
 *      1-click control commands, side-by-side comparison synthesis, and
 *      personalized coaching computed directly from live browser telemetry.
 *   2. LIVE INSTALL READOUT + CLIENT HEALTH DIAGNOSTICS: Reads localStorage
 *      progress, Leitner due words, recent speed trends, health signals, and
 *      unsaved Settings form state to pinpoint root causes and emit 1-click
 *      repair actions.
 *   3. HYBRID LLM ESCALATION + ACTION PROTOCOL: When a healthy BYOK key or
 *      Chrome Gemini Nano is available, open-ended/analytical prompts escalate
 *      to `chatCompletion` with retrieved manual RAG sections + live snapshot,
 *      while keeping API key interception 100% local.
 */

import { ACHIEVEMENTS } from '@/data/constants';
import { CHANGELOG } from '@/data/changelog';
import { getRecentHealthSignals } from '@/lib/healthMonitor';
import { readLocalProgress } from '@/lib/progress';
import { dueWords, weakestWords } from '@/lib/wordWeakness';
import { isYesterday, todayKey } from '@/utils/seededRandom';
import {
  AI_KEYS,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  PROVIDER_PRESETS,
  getStoredAIKey,
  hasNativeAI,
  limitsForModel,
  providerForKey,
  providerForUrl,
  readUsage,
  type ChatMessage,
  type RateLimits,
  type UsageSnapshot,
} from '@/lib/aiClient';

// ─── ACTION PROTOCOL ──────────────────────────────────────────────────

export type ActionId =
  | 'open_tab'
  | 'set_provider'
  | 'set_model'
  | 'test_connection'
  | 'reset_usage'
  | 'open_console'
  | 'toggle'
  | 'fix_url'
  | 'wake_aru';

export interface TechAction {
  id: ActionId;
  arg: string;
  /** Button caption shown to the user. */
  label: string;
}

const TAB_LABELS: Record<string, string> = {
  gameplay: 'Gameplay',
  visuals: 'Audio & Visuals',
  system: 'System',
  ai: 'Smart Engine',
  usage: 'Local AI Stats',
  report: 'Report Issue',
};

const MODIFIER_LABELS: Record<string, string> = {
  sudden_death: 'Sudden Death',
  overclocked: 'Overclocked',
  blind: 'Blind Mode',
  fog: 'Fog of War',
  mirror: 'Mirrored Mode',
  ghost: 'Ghost Pacer',
  focus: 'Focus Mode',
  sticky: 'Sticky Keys',
};

const MODIFIER_PATTERNS: Array<{ id: string; terms: string[]; summary: string }> = [
  {
    id: 'sudden_death',
    terms: ['sudden death', 'sudden_death', 'instant fail', 'one typo', '1 typo'],
    summary: 'Aborts the run immediately on your very first typo — enforces zero-error discipline.',
  },
  {
    id: 'overclocked',
    terms: ['overclocked', 'overclock', '95%'],
    summary: 'Penalizes score/time whenever accuracy dips below 95% — builds high-speed stability.',
  },
  {
    id: 'blind',
    terms: ['blind mode', 'blind'],
    summary: 'Hides your typed characters so you type purely by proprioception without visual checking.',
  },
  {
    id: 'fog',
    terms: ['fog of war', 'fog mode', 'fog'],
    summary: 'Obscures upcoming words beyond the active cursor window to train look-ahead reading.',
  },
  {
    id: 'mirror',
    terms: ['mirrored mode', 'mirror mode', 'mirrored', 'mirror'],
    summary: 'Flips the canvas horizontally to break autopilot and sharpen deliberate character recognition.',
  },
  {
    id: 'ghost',
    terms: ['ghost pacer', 'ghost mode', 'pacer'],
    summary: 'Places a live pacing caret on track (fixed WPM target, PB Ghost, or rival curve).',
  },
  {
    id: 'focus',
    terms: ['focus mode', 'focus', 'zen mode'],
    summary: 'Strips peripheral HUD chrome so only the active passage remains on screen.',
  },
  {
    id: 'sticky',
    terms: ['sticky keys', 'sticky mode', 'sticky'],
    summary: 'Flags switch hesitation and bounce behavior across rapid keystrokes.',
  },
];

const MODEL_ALIASES: Array<{ id: string; phrases: string[]; desc: string }> = [
  { id: 'llama-3.1-8b-instant', phrases: ['8b', 'llama 3.1 8b', 'llama-3.1-8b-instant', 'instant', 'fastest groq'], desc: 'Ultra-fast Groq 8B model (high TPM/RPM headroom)' },
  { id: 'llama-3.3-70b-versatile', phrases: ['70b', 'llama 3.3', 'llama-3.3-70b-versatile', 'versatile'], desc: 'Flagship Groq 70B reasoning model' },
  { id: 'groq/compound-mini', phrases: ['compound', 'compound-mini', 'compound mini'], desc: 'Default balanced Groq compound model' },
  { id: 'gemini-2.5-flash', phrases: ['gemini 2.5', 'gemini-2.5-flash', 'gemini flash'], desc: 'Google AI Studio fast reasoning model' },
  { id: 'gpt-4o-mini', phrases: ['gpt-4o-mini', 'gpt 4o mini', '4o mini'], desc: 'OpenAI lightweight multimodal model' },
  { id: 'anthropic/claude-3-haiku', phrases: ['claude', 'haiku', 'claude-3-haiku'], desc: 'Fast Anthropic model via OpenRouter' },
];

const ACTION_RE = /\[\[\s*do\s*:\s*([a-z_]+)\s*(?::\s*([^\]]*?))?\s*\]\]/gi;

function labelForAction(id: ActionId, arg: string): string | null {
  switch (id) {
    case 'open_tab':
      return TAB_LABELS[arg] ? `Open ${TAB_LABELS[arg]}` : null;
    case 'set_provider': {
      const preset = PROVIDER_PRESETS.find(p => p.id === arg && p.id !== 'custom');
      return preset ? `Switch to ${preset.label}` : null;
    }
    case 'set_model':
      return arg ? `Use ${arg}` : null;
    case 'open_console': {
      const preset = PROVIDER_PRESETS.find(p => p.id === arg && p.consoleUrl);
      return preset ? `Get a ${preset.label} key` : null;
    }
    case 'test_connection':
      return 'Re-test connection';
    case 'reset_usage':
      return 'Reset usage counters';
    case 'fix_url':
      return 'Normalize Base URL';
    case 'wake_aru':
      return 'Switch to Aru Coach';
    case 'toggle':
      return MODIFIER_LABELS[arg] ? `Toggle ${MODIFIER_LABELS[arg]}` : null;
    default:
      return null;
  }
}

/**
 * Split a reply into the prose the user reads and the actions the UI offers.
 * Unknown or malformed directives are dropped from both — a half-streamed
 * `[[do:` tail is simply not matched yet, so nothing flickers.
 */
export function parseActions(text: string): { body: string; actions: TechAction[] } {
  const actions: TechAction[] = [];
  const seen = new Set<string>();

  for (const match of text.matchAll(ACTION_RE)) {
    const id = match[1].toLowerCase() as ActionId;
    const arg = (match[2] || '').trim();
    const label = labelForAction(id, arg);
    const dedupe = `${id}:${arg}`;
    if (!label || seen.has(dedupe)) continue;
    seen.add(dedupe);
    actions.push({ id, arg, label });
  }

  // Strip every directive-looking token, including trailing partials mid-stream,
  // so the raw syntax never lands in the transcript.
  const body = text
    .replace(ACTION_RE, '')
    .replace(/\[\[\s*do\s*:[^\]]*$/i, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { body, actions: actions.slice(0, 4) };
}

// ─── LIVE READOUT ─────────────────────────────────────────────────────

export interface TechAiState {
  apiKey: string;
  baseUrl: string;
  model: string;
  connectionStatus: 'idle' | 'testing' | 'success' | 'error';
  connectionError: string;
  modelCount: number;
}

export interface TechSnapshot {
  version: string;
  hasKey: boolean;
  nativeAiAvailable: boolean;
  providerLabel: string;
  model: string;
  baseUrl: string;
  urlLooksWrong: boolean;
  keyProviderMismatch: string | null;
  keyProviderMismatchId: string | null;
  connectionStatus: TechAiState['connectionStatus'];
  connectionError: string;
  modelCount: number;
  usage: UsageSnapshot;
  limits: RateLimits;
  dailyTokenPct: number;
  dailyRequestPct: number;
  minuteTokenPct: number;
  level: number;
  xp: number;
  xpToNext: number;
  tests: number;
  streak: number;
  racesWon: number;
  bestCombo: number;
  academyLessonsCleared: number;
  trophies: number;
  totalTrophies: number;
  bestWpm: number;
  recentWpm: number | null;
  recentAcc: number | null;
  avgWpm: number | null;
  wpmTrend: number | null;
  weakKeys: Array<{ key: string; errorRate: number }>;
  dueWordsCount: number;
  topWeakWords: string[];
  activeModifiers: string[];
  activeModifierIds: string[];
  recentHealthIssues: string[];
}

function pct(value: number, ceiling: number): number {
  if (!isFinite(ceiling) || ceiling <= 0) return 0;
  return Math.round((value / ceiling) * 100);
}

function readStorageItem(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Everything the Technician knows about this install. Reads localStorage for
 * operator progress/usage/Leitner queue/health signals and merges live unsaved
 * Settings form edits.
 */
export function readTechSnapshot(
  ai?: Partial<TechAiState>,
  modifiers?: Record<string, boolean>,
): TechSnapshot {
  const apiKey = (ai?.apiKey ?? getStoredAIKey() ?? '').trim();
  const baseUrl = (ai?.baseUrl ?? readStorageItem(AI_KEYS.byokUrl) ?? DEFAULT_BASE_URL).trim();
  const model = (ai?.model ?? readStorageItem(AI_KEYS.byokModel) ?? DEFAULT_MODEL).trim();

  const urlPreset = providerForUrl(baseUrl);
  const keyPreset = providerForKey(apiKey);

  const progress = readLocalProgress();
  const level = Math.floor(Math.sqrt(progress.xp / 100)) + 1;
  const xpToNext = Math.max(0, Math.pow(level, 2) * 100 - progress.xp);

  const history = progress.history;
  const last = history.length ? history[history.length - 1] : null;
  const recent = history.slice(-10);
  const avgWpm = recent.length
    ? Math.round(recent.reduce((sum, entry) => sum + entry.wpm, 0) / recent.length)
    : null;

  // Trend delta across recent 5 vs prior 5 runs so coaching sees momentum.
  let wpmTrend: number | null = null;
  if (history.length >= 6) {
    const lastFive = history.slice(-5);
    const prevFive = history.slice(-10, -5);
    const avgLast = lastFive.reduce((s, r) => s + r.wpm, 0) / lastFive.length;
    const avgPrev = prevFive.reduce((s, r) => s + r.wpm, 0) / prevFive.length;
    wpmTrend = Math.round(avgLast - avgPrev);
  }

  const weakKeys = Object.entries(progress.heatmap)
    .filter(([key, data]) => data.total >= 10 && key !== 'SPACE' && key !== 'ENTER' && data.errors > 0)
    .map(([key, data]) => ({ key, errorRate: data.errors / data.total }))
    .sort((a, b) => b.errorRate - a.errorRate)
    .slice(0, 5);

  const dueList = dueWords(progress.wordWeakness, todayIso());
  const topWeakWords = weakestWords(progress.wordWeakness, 4);

  const usage = readUsage();
  const limits = limitsForModel(model);

  // A streak only counts while unbroken — matches the header flame badge.
  const daily = progress.daily;
  const streak =
    daily && (daily.lastDay === todayKey() || isYesterday(daily.lastDay)) ? daily.streak : 0;

  const mismatch =
    apiKey && keyPreset && urlPreset && keyPreset.id !== urlPreset.id ? keyPreset : null;

  const activeModifierEntries = Object.entries(modifiers ?? {}).filter(([, on]) => on);

  const recentHealthIssues = getRecentHealthSignals()
    .filter(s => s.severity === 'error' || s.severity === 'warning')
    .slice(0, 3)
    .map(s => `${s.subsystem}: ${s.message}`);

  return {
    version: CHANGELOG[0]?.version ?? 'unknown',
    hasKey: apiKey !== '',
    nativeAiAvailable: hasNativeAI(),
    providerLabel: urlPreset?.label ?? 'Custom Endpoint',
    model,
    baseUrl,
    // `/chat/completions` or `/models` suffixes are the classic paste mistake.
    urlLooksWrong: /\/(chat\/completions|models)\/?$/.test(baseUrl),
    keyProviderMismatch: mismatch?.label ?? null,
    keyProviderMismatchId: mismatch?.id ?? null,
    connectionStatus: ai?.connectionStatus ?? 'idle',
    connectionError: ai?.connectionError ?? '',
    modelCount: ai?.modelCount ?? 0,
    usage,
    limits,
    dailyTokenPct: pct(usage.dailyTokens, limits.tpd),
    dailyRequestPct: pct(usage.dailyRequests, limits.rpd),
    minuteTokenPct: pct(usage.minuteTokens, limits.tpm),
    level,
    xp: progress.xp,
    xpToNext,
    tests: progress.tests,
    streak,
    racesWon: progress.racesWon ?? 0,
    bestCombo: progress.bestCombo ?? 0,
    academyLessonsCleared: Object.values(progress.academyRecords ?? {}).filter(r => r && r.stars > 0).length,
    trophies: progress.achievements.length,
    totalTrophies: ACHIEVEMENTS.length,
    bestWpm: history.length ? Math.max(...history.map(entry => entry.wpm)) : 0,
    recentWpm: last?.wpm ?? null,
    recentAcc: last?.acc ?? null,
    avgWpm,
    wpmTrend,
    weakKeys,
    dueWordsCount: dueList.length,
    topWeakWords,
    activeModifiers: activeModifierEntries.map(([id]) => MODIFIER_LABELS[id] ?? id),
    activeModifierIds: activeModifierEntries.map(([id]) => id),
    recentHealthIssues,
  };
}

// ─── OFFLINE NLP UTILITIES (STEMMING + BOUNDED FUZZY MATCHING) ───────

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokenize(q: string): string[] {
  return q
    .toLowerCase()
    .replace(/[^a-z0-9_+.-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function stemWord(word: string): string {
  if (word.length <= 3) return word;
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  if (word.endsWith('ing') && word.length > 5) return word.slice(0, -3);
  if (word.endsWith('ed') && word.length > 4) return word.slice(0, -2);
  if (word.endsWith('es') && word.length > 4) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss') && word.length > 3) return word.slice(0, -1);
  return word;
}

/** Damerau-Levenshtein distance treating adjacent transpositions as cost 1. */
function damerauDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > 2) return 99;
  const d: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  for (let i = 0; i <= m; i++) d[i][0] = i;
  for (let j = 0; j <= n; j++) d[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, d[i - 2][j - 2] + 1);
      }
      d[i][j] = val;
    }
  }
  return d[m][n];
}

function singleWordFuzzyHit(tokens: string[], target: string): boolean {
  if (target.length < 3) return false;
  const stemmedTarget = stemWord(target);
  const maxDist = target.length >= 7 ? 2 : target.length >= 5 ? 1 : 0;

  for (const tok of tokens) {
    if (tok === target || tok === stemmedTarget || stemWord(tok) === stemmedTarget) return true;
    if (maxDist > 0 && tok.length >= 4) {
      const sameInitialOrTransposed =
        tok[0] === target[0] ||
        (tok.length >= 2 && target.length >= 2 && tok[0] === target[1] && tok[1] === target[0]);
      if (sameInitialOrTransposed && damerauDistance(tok, target) <= maxDist) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Match a phrase or single term against the query:
 * - Multi-word phrases match word boundaries or adjacent fuzzy words
 *   (e.g., `"sduden death"` matches `"sudden death"`).
 * - Single terms match exact/stemmed words, plus typo-tolerant Damerau distance
 *   on 5+ letter terms.
 */
function matchesTerm(q: string, term: string, tokens?: string[]): boolean {
  if (new RegExp(`\\b${escapeRegExp(term)}\\b`, 'i').test(q)) return true;
  const qTokens = tokens ?? tokenize(q);

  if (!term.includes(' ')) {
    return singleWordFuzzyHit(qTokens, term.toLowerCase());
  }

  const parts = term.toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return false;
  return parts.every(part => singleWordFuzzyHit(qTokens, part));
}

// ─── STRUCTURED MANUAL + MULTI-INTENT SCORING ─────────────────────────

interface ManualSection {
  id: string;
  title: string;
  primaryTerms: string[];
  secondaryTerms: string[];
  antiTerms?: string[];
  manual: string;
  render: (snapshot: TechSnapshot) => string;
}

function diagnoseErrors(snapshot: TechSnapshot): string {
  if (!snapshot.hasKey && !snapshot.nativeAiAvailable) {
    const netNote =
      typeof navigator !== 'undefined' && navigator.onLine === false
        ? ' Your device also appears offline right now, so only local heuristics can run.'
        : '';
    return `You don't have a cloud API key saved yet, rookie — so cloud features can't authenticate.${netNote}\n\n[[do:open_console:groq]] [[do:open_tab:ai]]`;
  }
  if (!snapshot.hasKey && snapshot.nativeAiAvailable) {
    return `No cloud BYOK key is saved, so requests fall back to Chrome Gemini Nano. If cloud probes fail or you want stronger reasoning, connect a free Groq key.\n\n[[do:open_console:groq]] [[do:open_tab:ai]]`;
  }
  if (snapshot.urlLooksWrong) {
    return `Your Base URL (\`${snapshot.baseUrl}\`) includes an endpoint suffix like \`/chat/completions\` or \`/models\`. Hit **Normalize Base URL** below to strip it automatically, then re-test.\n\n[[do:fix_url:]] [[do:test_connection:]]`;
  }
  if (snapshot.keyProviderMismatch && snapshot.keyProviderMismatchId) {
    return `Key/provider mismatch detected: your key looks like a **${snapshot.keyProviderMismatch}** key, but your endpoint is set to **${snapshot.providerLabel}**.\n\n[[do:set_provider:${snapshot.keyProviderMismatchId}]] [[do:test_connection:]]`;
  }
  if (snapshot.connectionStatus === 'error') {
    const err = snapshot.connectionError || 'Unknown connection error';
    const isAuth = /401|403|invalid|unauthoriz|expired|revoked/i.test(err);
    const isRate = /429|rate|limit|quota/i.test(err);
    const isNotFound = /404|not found/i.test(err);
    const actions: string[] = ['[[do:test_connection:]]', '[[do:open_tab:ai]]'];
    if (isAuth) actions.push('[[do:open_console:groq]]');
    if (isNotFound) actions.unshift('[[do:fix_url:]]');
    if (isRate && snapshot.providerLabel === 'Groq' && snapshot.model !== 'llama-3.1-8b-instant') {
      actions.unshift('[[do:set_model:llama-3.1-8b-instant]]');
    }
    return `Connection probe failed with: **"${err}"**.\n\n${
      isAuth
        ? 'The provider rejected your key. Confirm you copied the full secret and match the right provider preset.'
        : isRate
          ? 'You hit a provider rate limit — drop to `llama-3.1-8b-instant` or pause briefly.'
          : 'Verify your Base URL and model name in Smart Engine settings.'
    }\n\n${actions.join(' ')}`;
  }

  const healthNote = snapshot.recentHealthIssues.length
    ? `\n\nRecent health signals:\n${snapshot.recentHealthIssues.map(s => `- \`${s}\``).join('\n')}`
    : '';
  return `No obvious misconfiguration detected (${snapshot.providerLabel} · \`${snapshot.model || 'default'}\`).${healthNote}\n\nRun a live probe to verify endpoint latency and model availability.\n\n[[do:test_connection:]] [[do:open_tab:ai]]`;
}

function formatStatusReadout(snapshot: TechSnapshot): string {
  const aiStatus = !snapshot.hasKey
    ? (snapshot.nativeAiAvailable ? 'Chrome Gemini Nano Ready (No Cloud Key)' : 'Offline Mode (Scored Local Brain)')
    : snapshot.urlLooksWrong
      ? `URL Error (${snapshot.baseUrl})`
      : snapshot.keyProviderMismatch
        ? `Mismatch: ${snapshot.keyProviderMismatch} key on ${snapshot.providerLabel}`
        : `${snapshot.providerLabel} · \`${snapshot.model || 'default'}\` (${snapshot.connectionStatus})`;

  const trendStr =
    snapshot.wpmTrend === null
      ? ''
      : snapshot.wpmTrend >= 0
        ? ` (+${snapshot.wpmTrend} WPM trend)`
        : ` (${snapshot.wpmTrend} WPM trend)`;

  const lines = [
    `**System Readout (TypeNova ${snapshot.version})**`,
    `- **AI Engine**: ${aiStatus}`,
    `- **Usage Today**: ${snapshot.dailyTokenPct}% tokens (${snapshot.usage.dailyTokens.toLocaleString()}) · ${snapshot.dailyRequestPct}% requests · ${snapshot.minuteTokenPct}%/min burst`,
    `- **Operator**: Lv.${snapshot.level} (${snapshot.xp.toLocaleString()} XP, ${snapshot.xpToNext.toLocaleString()} to next) · ${snapshot.tests} tests · ${snapshot.streak}d streak · ${snapshot.racesWon} wins · ${snapshot.trophies}/${snapshot.totalTrophies} trophies`,
    `- **Speed**: Peak ${snapshot.bestWpm} WPM${snapshot.avgWpm !== null ? ` · 10-run Avg ${snapshot.avgWpm} WPM${trendStr}` : ''}${snapshot.recentWpm !== null ? ` · Last ${snapshot.recentWpm} WPM (${snapshot.recentAcc ?? 0}%)` : ''}`,
    `- **Leitner Queue**: ${snapshot.dueWordsCount} word${snapshot.dueWordsCount === 1 ? '' : 's'} due today${snapshot.topWeakWords.length ? ` (${snapshot.topWeakWords.map(w => `\`${w}\``).join(', ')})` : ''}`,
    `- **Active Modifiers**: ${snapshot.activeModifiers.length ? snapshot.activeModifiers.join(', ') : 'None'}`,
    `- **Flagged Weak Keys**: ${snapshot.weakKeys.length ? snapshot.weakKeys.map(k => `${k.key} (${Math.round(k.errorRate * 100)}%)`).join(', ') : 'None yet (need 10+ presses/key)'}`,
  ];

  if (snapshot.recentHealthIssues.length) {
    lines.push(`- **Health Warnings**: ${snapshot.recentHealthIssues.join(' | ')}`);
  }

  const actions: string[] = [];
  if (snapshot.urlLooksWrong) actions.push('[[do:fix_url:]]');
  if (snapshot.keyProviderMismatchId) actions.push(`[[do:set_provider:${snapshot.keyProviderMismatchId}]]`);
  if (snapshot.hasKey) actions.push('[[do:test_connection:]]');
  else actions.push('[[do:open_console:groq]]');
  actions.push('[[do:open_tab:ai]]');

  return `${lines.join('\n')}\n\n${actions.join(' ')}`;
}

// ─── SPECIALIZED OFFLINE REASONING ENGINES ────────────────────────────

function detectModifierIds(q: string, tokens: string[]): string[] {
  const hits: string[] = [];
  for (const mod of MODIFIER_PATTERNS) {
    if (mod.terms.some(t => matchesTerm(q, t, tokens))) {
      hits.push(mod.id);
    }
  }
  return hits;
}

function tryDirectControlResponse(
  q: string,
  tokens: string[],
  snapshot: TechSnapshot,
  lastTopic: string | null,
): OfflineResponse | null {
  const enableIntent = /\b(enable|turn on|activate|switch on|put on)\b/i.test(q);
  const disableIntent = /\b(disable|turn off|deactivate|switch off|remove)\b/i.test(q);
  const toggleIntent = enableIntent || disableIntent || matchesTerm(q, 'toggle', tokens);

  // Support pronoun follow-up ("turn it on" / "disable it" after discussing modifiers)
  let requestedModifiers = detectModifierIds(q, tokens);
  if (requestedModifiers.length === 0 && toggleIntent && /\bit\b/.test(q) && lastTopic === 'modifiers') {
    requestedModifiers = snapshot.activeModifierIds.length ? [snapshot.activeModifierIds[0]] : ['sudden_death'];
  }

  if (requestedModifiers.length > 0 && toggleIntent) {
    const picked = requestedModifiers.slice(0, 3);
    const toFlip: string[] = [];
    const notes: string[] = [];

    for (const id of picked) {
      const label = MODIFIER_LABELS[id] || id;
      const isOn = snapshot.activeModifierIds.includes(id);
      const meta = MODIFIER_PATTERNS.find(m => m.id === id);
      const hitIndices = (meta?.terms ?? [])
        .map(t => q.indexOf(t))
        .filter(idx => idx >= 0);
      const hitIdx = hitIndices.length ? Math.min(...hitIndices) : -1;
      const preceding = hitIdx > 0 ? q.slice(Math.max(0, hitIdx - 28), hitIdx) : '';

      let desired: 'on' | 'off' | 'toggle' = enableIntent ? 'on' : disableIntent ? 'off' : 'toggle';
      if (/\b(toggle)\b/i.test(preceding)) desired = 'toggle';
      else if (/\b(enable|turn on|activate|switch on|put on)\b/i.test(preceding)) desired = 'on';
      else if (/\b(disable|turn off|deactivate|switch off|remove)\b/i.test(preceding)) desired = 'off';

      if (desired === 'on' && isOn) {
        notes.push(`**${label}** is already ON.`);
      } else if (desired === 'off' && !isOn) {
        notes.push(`**${label}** is already OFF.`);
      } else {
        notes.push(`**${label}** (${isOn ? 'ON → OFF' : 'OFF → ON'})`);
        toFlip.push(id);
      }
    }

    const actions = [
      ...toFlip.map(id => `[[do:toggle:${id}]]`),
      '[[do:open_tab:gameplay]]',
    ];
    const headline = toFlip.length
      ? `Ready to switch ${notes.join(' · ')} — click below to apply.`
      : `${notes.join(' ')} No toggle needed.`;

    return {
      text: `${headline}\n\n${actions.join(' ')}`,
      topic: 'modifiers',
      confidence: 'high',
      isDeterministic: true,
    };
  }

  // Switch provider command offline ("switch to google", "use openrouter", etc.)
  const switchVerb = /\b(switch|use|change|select|set)\b/i.test(q);
  if (switchVerb && !/\bvs\b|\bversus\b|\bcompare\b/i.test(q)) {
    const providerMatch = PROVIDER_PRESETS.find(
      p => p.id !== 'custom' && (matchesTerm(q, p.id, tokens) || matchesTerm(q, p.label.toLowerCase(), tokens)),
    );
    if (providerMatch && (matchesTerm(q, 'provider', tokens) || !matchesTerm(q, 'model', tokens))) {
      // Check if user actually asked for a specific model name first
      const modelMatch = MODEL_ALIASES.find(m => m.phrases.some(ph => matchesTerm(q, ph, tokens)));
      if (modelMatch) {
        return {
          text: `To switch active model to **${modelMatch.id}** (${modelMatch.desc}), click below and re-test.\n\n[[do:set_model:${modelMatch.id}]] [[do:test_connection:]]`,
          topic: 'models',
          confidence: 'high',
          isDeterministic: true,
        };
      }
      return {
        text: `Ready to switch AI provider to **${providerMatch.label}** (\`${providerMatch.url}\`, default \`${providerMatch.model}\`).\n\n[[do:set_provider:${providerMatch.id}]] [[do:open_tab:ai]]`,
        topic: 'models',
        confidence: 'high',
        isDeterministic: true,
      };
    }

    const modelMatch = MODEL_ALIASES.find(m => m.phrases.some(ph => matchesTerm(q, ph, tokens)));
    if (modelMatch) {
      return {
        text: `**${modelMatch.id}** — ${modelMatch.desc}. Apply it cleanly with one click:\n\n[[do:set_model:${modelMatch.id}]] [[do:test_connection:]]`,
        topic: 'models',
        confidence: 'high',
        isDeterministic: true,
      };
    }
  }

  // Direct navigation / wake Aru commands
  if (
    (/\b(switch|open|talk|ask|wake|go to)\b/i.test(q) && matchesTerm(q, 'aru', tokens)) ||
    matchesTerm(q, 'open coach', tokens) ||
    matchesTerm(q, 'switch to coach', tokens)
  ) {
    return {
      text: `Handing the helm to **Aru Coach** for typing drills and debrief analysis.\n\n[[do:wake_aru:]]`,
      topic: 'engine',
      confidence: 'high',
      isDeterministic: true,
    };
  }

  if (/\b(open|go to|show)\b/i.test(q)) {
    if (matchesTerm(q, 'visuals', tokens) || matchesTerm(q, 'appearance', tokens)) {
      return { text: `Opening **Audio & Visuals** for themes, fonts, and sound profiles.\n\n[[do:open_tab:visuals]]`, topic: 'appearance', confidence: 'high', isDeterministic: true };
    }
    if (matchesTerm(q, 'gameplay', tokens)) {
      return { text: `Opening **Gameplay** configuration.\n\n[[do:open_tab:gameplay]]`, topic: 'modifiers', confidence: 'high', isDeterministic: true };
    }
    if (matchesTerm(q, 'smart engine', tokens)) {
      return { text: `Opening **Smart Engine** settings.\n\n[[do:open_tab:ai]]`, topic: 'models', confidence: 'high', isDeterministic: true };
    }
    if (matchesTerm(q, 'ai stats', tokens)) {
      return { text: `Opening **Local AI Stats** usage & quotas.\n\n[[do:open_tab:usage]]`, topic: 'usage', confidence: 'high', isDeterministic: true };
    }
    if (matchesTerm(q, 'report', tokens)) {
      return { text: `Opening **Report Issue** diagnostics tab.\n\n[[do:open_tab:report]]`, topic: 'errors', confidence: 'high', isDeterministic: true };
    }
  }

  return null;
}

function tryComparisonResponse(q: string, tokens: string[], snapshot: TechSnapshot): OfflineResponse | null {
  const isComparison = /\b(vs|versus|compare|difference|differ|better than|which one)\b/i.test(q);
  if (!isComparison) return null;

  // 1. Modifier comparisons (e.g. Sudden Death vs Overclocked vs Blind vs Fog)
  const modIds = detectModifierIds(q, tokens);
  if (modIds.length >= 2) {
    const picked = modIds.slice(0, 3);
    const rows = picked
      .map(id => {
        const meta = MODIFIER_PATTERNS.find(m => m.id === id);
        const state = snapshot.activeModifierIds.includes(id) ? 'ON' : 'OFF';
        return `- **${MODIFIER_LABELS[id]}** *(${state})*: ${meta?.summary ?? ''}`;
      })
      .join('\n');
    const toggles = picked.slice(0, 2).map(id => `[[do:toggle:${id}]]`).join(' ');
    return {
      text: `**Modifier Comparison:**\n${rows}\n\n**Pick by goal:** Want strict 100% precision habits? Go **Sudden Death**. Want speed + ≥95% control? Go **Overclocked**. Want visual look-ahead training? Pair **Fog** or **Blind**.\n\n${toggles} [[do:open_tab:gameplay]]`,
      topic: 'modifiers',
      confidence: 'high',
    };
  }

  // 2. AI Engine / Provider comparisons (Groq vs OpenRouter vs Gemini Nano vs Offline)
  const providerHits = [
    matchesTerm(q, 'groq', tokens) && 'Groq (`groq/compound-mini`, `llama-3.3-70b`) — Free tier keys, ultra-low token latency, strict RPD/TPD quotas.',
    matchesTerm(q, 'openrouter', tokens) && 'OpenRouter — Unified gateway across Claude, GPT, Llama, DeepSeek; paid/free multi-model routing.',
    (matchesTerm(q, 'google', tokens) || matchesTerm(q, 'gemini', tokens)) && 'Google AI Studio (`gemini-2.5-flash`) — Large context window, free dev tier key (`AIza...`).',
    (matchesTerm(q, 'nano', tokens) || matchesTerm(q, 'local ai', tokens)) && 'Chrome Gemini Nano (`window.ai`) — Runs locally in Chromium with zero API key or cloud latency.',
    matchesTerm(q, 'offline', tokens) && 'Tier 3 Offline / Procedural — Zero-latency deterministic NLU & bigram drills with zero rate limits.',
  ].filter(Boolean) as string[];

  if (providerHits.length >= 2 || (providerHits.length === 1 && (matchesTerm(q, 'aru', tokens) || matchesTerm(q, 'provider', tokens)))) {
    const lines = providerHits.length >= 2
      ? providerHits.map(p => `- **${p.split(' — ')[0]}**: ${p.split(' — ')[1]}`).join('\n')
      : `- ${providerHits[0]}\n- **Groq / Google AI Studio**: Free BYOK keys for fast cloud inference.\n- **Local Offline Engine**: Always works instantly with zero quotas.`;
    return {
      text: `**Engine & Provider Comparison:**\n${lines}\n\nCurrently wired to **${snapshot.providerLabel}** (\`${snapshot.model || 'default'}\`).\n\n[[do:open_tab:ai]]`,
      topic: 'models',
      confidence: 'high',
    };
  }

  // 3. Scoring Metrics comparison (CPI vs WPM vs IKI)
  const hasCpi = matchesTerm(q, 'cpi', tokens);
  const hasWpm = matchesTerm(q, 'wpm', tokens) || matchesTerm(q, 'burst', tokens);
  const hasIki = matchesTerm(q, 'iki', tokens) || matchesTerm(q, 'fluidity', tokens);
  if ([hasCpi, hasWpm, hasIki].filter(Boolean).length >= 2) {
    return {
      text: `**Metric Breakdown:**\n- **WPM / Burst**: Raw speed (sustained words/min vs 5-key peak burst velocity).\n- **CPI (0–999)**: Master grade rating = \`WPM × (Acc/100)² × Consistency[0.80–1.20x] + Precision Bonus\`. A sloppy 100 WPM run at 85% accuracy loses heavily in CPI.\n- **IKI Fluidity (0–100%)**: Measures millisecond rhythm variance across consecutive digraphs (ignoring >1500ms pauses).`,
      topic: 'cpi',
      confidence: 'high',
    };
  }

  // 4. Coach vs Technician OR Smart Drill vs Word Drill
  if ((matchesTerm(q, 'aru', tokens) && matchesTerm(q, 'technician', tokens)) || matchesTerm(q, 'coach', tokens)) {
    return {
      text: `**Aru Coach vs Dumb Technician:**\n- **Aru Coach**: Analyzes your WPM, weak key clusters, generates targeted drills, and delivers performance debriefs.\n- **Technician (\`tech@local\`)**: Inspects live app telemetry, diagnoses failing keys/URLs/quotas, toggles modifiers, and knows every TypeNova subsystem.\n\n[[do:wake_aru:]]`,
      topic: 'engine',
      confidence: 'high',
    };
  }
  if (matchesTerm(q, 'smart drill', tokens) && (matchesTerm(q, 'word drill', tokens) || matchesTerm(q, 'leitner', tokens))) {
    return {
      text: `**Smart Drills vs Leitner Word Drills:**\n- **Smart Drills**: Target weak *characters/digraphs* from your 60% ANSI heatmap via the Triple Threat engine.\n- **Word Drills (Leitner)**: Target specific *full words* you mistyped across runs on a 6-box spaced-repetition schedule (0/1/3/7/14/30 days).${snapshot.dueWordsCount ? ` You have **${snapshot.dueWordsCount} due word(s)** right now.` : ''}`,
      topic: 'leitner',
      confidence: 'high',
    };
  }

  return null;
}

function tryCoachingResponse(q: string, tokens: string[], snapshot: TechSnapshot): OfflineResponse | null {
  const isCoachingAsk =
    /\b(get faster|faster|improve|plateau|stuck|optimize|strategy|what should i practice|coach me|why did my|push cpi|reach s\+|grade [abcd]|grade s|accuracy drop|accuracy sucks|why am i slow)\b/i.test(q) ||
    (matchesTerm(q, 'slow', tokens) && !matchesTerm(q, 'model', tokens)) ||
    (matchesTerm(q, 'accuracy', tokens) && /\b(fix|improve|drop|low|help|bad|sucks)\b/i.test(q));

  if (!isCoachingAsk) return null;

  const actions: string[] = [];
  if (snapshot.tests === 0) {
    return {
      text: `Zero completed runs logged on this browser yet — complete **one 25-word test** at natural rhythm first so the IKI and heatmap engines can calibrate your weak keys.\n\nIf you're transitioning from hunt-and-peck, clear **Academy** Foundations first; otherwise keep **Sudden Death** off until you hold 95%+ accuracy.`,
      topic: 'stats',
      confidence: 'high',
    };
  }

  const parts: string[] = [];
  const lastAcc = snapshot.recentAcc;
  const avg = snapshot.avgWpm ?? snapshot.recentWpm ?? snapshot.bestWpm;
  const trendNote =
    snapshot.wpmTrend === null
      ? ''
      : snapshot.wpmTrend >= 2
        ? ` (+${snapshot.wpmTrend} WPM momentum over recent runs)`
        : snapshot.wpmTrend <= -2
          ? ` (${snapshot.wpmTrend} WPM dip vs your earlier 5 runs)`
          : ' (flat plateau across your last 10 runs)';

  parts.push(
    `**Offline Performance Diagnosis** (${snapshot.tests} tests · Peak **${snapshot.bestWpm} WPM** · Recent Avg **${avg} WPM**${trendNote}${lastAcc !== null ? ` · Last Acc **${lastAcc}%**` : ''}):`,
  );

  if (lastAcc !== null && lastAcc < 94) {
    const accRatio = ((lastAcc / 100) * (lastAcc / 100)).toFixed(2);
    parts.push(
      `1. **Accuracy is capping your CPI/Grade**: At ${lastAcc}% accuracy, \`(Acc/100)² = ${accRatio}×\` wipes out speed gains and locks out the +20/+35 CPI precision bonuses (Grade **S** requires ≥95% Acc, **S+** requires ≥98%). Slow down ~10% and aim clean.`,
    );
    if (snapshot.activeModifierIds.includes('overclocked')) {
      parts.push(`2. **Turn off Overclocked temporarily**: Overclocked is stacking extra penalties below 95% accuracy.`);
      actions.push('[[do:toggle:overclocked]]');
    }
  } else {
    parts.push(
      `1. **Push look-ahead speed**: Your precision is clean — push speed bursts with **Ghost Pacer** set +5–10 WPM above ${avg} WPM, or toggle **Fog of War** to train reading 1–2 words ahead.`,
    );
    if (!snapshot.activeModifierIds.includes('ghost')) actions.push('[[do:toggle:ghost]]');
  }

  if (snapshot.weakKeys.length > 0) {
    const keys = snapshot.weakKeys.map(k => `\`${k.key}\` (${Math.round(k.errorRate * 100)}%)`).join(', ');
    parts.push(`- **Problem Keys**: Focus drills on ${keys}.`);
  }
  if (snapshot.dueWordsCount > 0) {
    parts.push(`- **Leitner Queue**: Clear your **${snapshot.dueWordsCount} due word(s)**${snapshot.topWeakWords.length ? ` (${snapshot.topWeakWords.join(', ')})` : ''} via Word Drill to eliminate repeat stumbles.`);
  }
  if (!snapshot.activeModifierIds.includes('focus')) {
    actions.push('[[do:toggle:focus]]');
  }
  actions.push('[[do:wake_aru:]]');

  return {
    text: `${parts.join('\n')}\n\n${actions.slice(0, 3).join(' ')}`,
    topic: 'stats',
    confidence: 'high',
  };
}

const MANUAL_SECTIONS: ManualSection[] = [
  {
    id: 'errors',
    title: 'AI Troubleshooting & Connection Errors',
    primaryTerms: ['failing', 'failed', 'error', 'reject', 'rejected', '401', '403', '404', 'not working', 'busted', 'broken', 'mismatch', 'malformed url', 'bad url'],
    secondaryTerms: ['fail', 'issue', 'bug', 'connect', 'ping', 'timeout', 'fix', 'troubleshoot', 'debug'],
    manual: 'Connection troubleshooting: 401/403 means invalid/revoked key or provider mismatch (`detectProvider` checks gsk_=Groq, sk-or-=OpenRouter, AIza=Google, eyJ=Minimax, sk-=OpenAI, dot=GLM). Base URL must NOT end with `/chat/completions` or `/models`.',
    render: diagnoseErrors,
  },
  {
    id: 'modifiers',
    title: 'Gameplay Modifiers',
    primaryTerms: ['modifier', 'modifiers', 'sudden death', 'overclocked', 'blind mode', 'fog of war', 'mirrored mode', 'ghost pacer', 'focus mode', 'sticky keys', 'handicap'],
    secondaryTerms: ['blind', 'fog', 'mirror', 'mirrored', 'focus', 'sticky', 'toggle', 'difficulty chip', 'harder'],
    manual: 'Gameplay modifiers: Sudden Death (first typo aborts run), Overclocked (<95% accuracy penalizes score/time), Blind Mode (hides typed chars), Fog of War (hides upcoming text), Mirrored Mode (reversed canvas), Ghost Pacer, Focus Mode (minimalist Zen chrome), Sticky Keys. Toggled in Gameplay settings or control dock.',
    render: (snapshot) => {
      const activeText = snapshot.activeModifiers.length
        ? `\n\nCurrently active: **${snapshot.activeModifiers.join(', ')}**.`
        : '';
      return `Modifiers are handicap chips you plug into the engine to sharpen control or push difficulty.\n\nSudden Death kills your run on the first typo. Overclocked penalizes dropping below 95% accuracy. Blind hides your typed text. Fog hides upcoming words. Mirror reverses text. Ghost Pacer races a target pace. Focus strips chrome. Sticky catches key bounce.${activeText}\n\n[[do:open_tab:gameplay]]`;
    },
  },
  {
    id: 'status',
    title: 'Live System Status & Operator Stats',
    primaryTerms: ['status', 'system check', 'health check', 'my stats', 'my level', 'best wpm', 'my wpm', 'whats active', "what's active", 'readout', 'diagnose my setup', 'audit'],
    secondaryTerms: ['level', 'xp', 'streak', 'avg', 'diagnostic', 'diagnostics', 'installed', 'active', 'telemetry'],
    antiTerms: ['trophy', 'trophies', 'cpi', 'iki', 'sabotage'],
    manual: 'System readout includes current app version, AI provider/model/connection status, daily & per-minute token quotas, operator level/XP/streak, best/avg WPM, weak keys, due Leitner words, and active modifiers.',
    render: formatStatusReadout,
  },
  {
    id: 'api_keys',
    title: 'API Key & Cloud Setup',
    primaryTerms: ['api key', 'apikey', 'free api key', 'wake up aru', 'setup aru', 'configure aru', 'configure ai', 'byok'],
    secondaryTerms: ['setup', 'key', 'groq console', 'activate', 'onboarding', 'free', 'pricing', 'cost', 'pay', 'credit card'],
    antiTerms: ['modifier', 'modifiers', 'sudden death', 'overclocked', 'failing', 'failed', '401', '403', 'rate limit'],
    manual: 'Setup flow: Keys stay strictly in browser localStorage (`typenova_byok_key`). Free Groq keys can be created at console.groq.com/keys and pasted straight into Technician or Smart Engine settings. OpenRouter, Google AI Studio, OpenAI, Kimi, Zhipu GLM, Minimax, and custom OpenAI-compatible URLs are supported.',
    render: () =>
      `Alright rookie, here's how to wire up a free cloud key (Groq & Google AI Studio both offer $0 free tiers with no credit card):\n\n1. Open the Groq console below and sign in.\n2. Under **API Keys**, click **Create API Key** and copy the full \`gsk_...\` string.\n3. Paste it straight into this box (validated locally without leaking) or configure any OpenAI-compatible provider in **Smart Engine**.\n\n[[do:open_console:groq]] [[do:open_tab:ai]]`,
  },
  {
    id: 'usage',
    title: 'Rate Limits, Quotas & Usage Tracking',
    primaryTerms: ['rate limit', '429', 'budget', 'usage', 'token', 'tokens', 'quota', 'tpm', 'rpm', 'rpd', 'tpd', 'throttle'],
    secondaryTerms: ['reset usage', 'daily limit', 'resets', 'midnight', 'cost', 'billing'],
    manual: 'Usage tracking: Local counters track lifetime tokens/requests, daily tokens/requests (resetting automatically at local midnight via `usageDate`), and a rolling 60-second window for RPM/TPM rate-limit protection.',
    render: (snapshot) => {
      const actions = ['[[do:open_tab:usage]]', '[[do:reset_usage:]]'];
      if (snapshot.providerLabel === 'Groq' && snapshot.model !== 'llama-3.1-8b-instant') {
        actions.push('[[do:set_model:llama-3.1-8b-instant]]');
      }
      return `Today's local usage sits at **${snapshot.dailyTokenPct}%** of your daily token ceiling (${snapshot.usage.dailyTokens.toLocaleString()} tokens) and **${snapshot.dailyRequestPct}%** of requests (${snapshot.minuteTokenPct}%/min rolling burst).\n\nIf you start hitting \`429\` rate limits, switch to \`llama-3.1-8b-instant\` or reset local counters.\n\n${actions.join(' ')}`;
    },
  },
  {
    id: 'stats',
    title: 'Weak Keys & Heatmap Algorithm',
    primaryTerms: ['worst keys', 'weak keys', 'weak key', 'heatmap', 'algorithm', 'accuracy drop'],
    secondaryTerms: ['weak', 'accuracy', 'offenders', 'drill keys', 'per-finger', 'typo', 'typos', 'mistakes', 'fumble'],
    manual: 'Weak-key detection aggregates per-key counts across runs; keys with >=10 total presses and >10% error rate (excluding SPACE/ENTER) or high IKI latency variance are flagged for Smart Drills and Neuro-Debrief.',
    render: (snapshot) => {
      if (snapshot.weakKeys.length === 0) {
        return `You don't have enough keystroke samples yet (need 10+ presses per key) for weak-key flagging. Finish a couple runs and inspect again.\n\n[[do:open_tab:gameplay]]`;
      }
      const keys = snapshot.weakKeys
        .map(k => `\`${k.key}\` (${Math.round(k.errorRate * 100)}% err)`)
        .join(', ');
      return `The engine looks at any key pressed at least 10 times. Keys exceeding a 10% error rate or slow IKI transitions get flagged.\n\nYour current top offenders: ${keys}. Use **Smart Drill** or **Aru Coach** for targeted practice.\n\n[[do:wake_aru:]]`;
    },
  },
  {
    id: 'progression',
    title: 'Trophies & Achievements',
    primaryTerms: ['trophy', 'trophies', 'achievement', 'achievements', 'badge', 'badges', 'hidden trophy'],
    secondaryTerms: ['unlock', 'hidden', 'fashionista', 'speed demon', 'daredevil'],
    manual: '17 Trophies track milestones like Speed Demon (100 WPM), Daredevil (Sudden Death finish), Fashionista (previewing themes), flawless runs, streaks, and mastery challenges.',
    render: (snapshot) =>
      `There are **${snapshot.totalTrophies} trophies** in total — you've unlocked **${snapshot.trophies}** of them.\n\nSome require raw velocity (like Speed Demon at 100 WPM), while others reward clean runs under heavy modifiers (like Daredevil with Sudden Death). Sign in or check your Operator Dossier to inspect locked badges.`,
  },
  {
    id: 'engine',
    title: 'Triple Threat AI Engine Architecture',
    primaryTerms: ['triple threat', 'fallback engine', 'offline engine', 'how drills work'],
    secondaryTerms: ['engine', 'fallback', 'procedural', 'gemini nano', 'tier', 'aru', 'offline'],
    manual: 'Triple Threat Engine runs 3 tiers: Tier 1 = Cloud OpenAI-compatible BYOK API; Tier 2 = Chrome built-in Gemini Nano (`window.ai.languageModel`); Tier 3 = local procedural word-stitcher & heuristic analyzer running zero-latency offline.',
    render: () =>
      `The **Triple Threat Engine** guarantees Aru coaching and Smart Drills never stall:\n\n1. **Tier 1 (Cloud)**: Uses your BYOK provider (Groq, OpenRouter, Google AI Studio, OpenAI, etc.).\n2. **Tier 2 (Local AI)**: Falls back to Chrome's built-in **Gemini Nano** if enabled.\n3. **Tier 3 (Procedural)**: Falls back to our deterministic heuristic & bigram-drill engine right in your browser.\n\n[[do:open_tab:ai]]`,
  },
  {
    id: 'models',
    title: 'AI Models & Providers',
    primaryTerms: ['switch model', 'change model', 'target model', 'which model', 'best model', 'provider', 'groq', 'openrouter', 'openai', 'gemini', 'glm', 'minimax', 'kimi'],
    secondaryTerms: ['model', 'models', 'switch', 'base url', 'custom url', 'endpoint'],
    antiTerms: ['failing', 'failed', 'error', '401', '403', 'mismatch'],
    manual: 'Providers supported: Groq (`llama-3.3-70b-versatile`, `llama-3.1-8b-instant`, `groq/compound-mini`), OpenRouter, Google AI Studio (`gemini-2.5-flash`), OpenAI (`gpt-4o-mini`), Kimi, Zhipu GLM, Minimax, plus custom OpenAI-compatible base URLs.',
    render: (snapshot) =>
      `Current engine: **${snapshot.providerLabel}** using \`${snapshot.model || 'default'}\`.\n\nYou can switch providers, paste a custom OpenAI-compatible Base URL, or pull live models in **Smart Engine** settings. Smaller models like \`llama-3.1-8b-instant\` give faster feedback and higher rate limits; larger models give deeper debriefs.\n\n[[do:open_tab:ai]]`,
  },
  {
    id: 'data',
    title: 'Local Storage, Privacy & Cloud Sync',
    primaryTerms: ['saved locally', 'privacy', 'cloud sync', 'sync', 'localstorage', 'data', 'account sync', 'login', 'sign in'],
    secondaryTerms: ['saved', 'locally', 'cloud', 'export', 'import', 'backup', 'account'],
    manual: 'Privacy & persistence: API keys stay strictly in browser localStorage and never leave to TypeNova servers or Supabase cloud sync. Typing stats, RPG progression, quests, and heatmaps sync cleanly when signed in.',
    render: () =>
      `Your typing stats, history, settings, and API keys are stored locally in this browser. Your API keys **never** sync to the cloud — only your typing progression, quests, and heatmap merge into Supabase when you sign in.\n\n[[do:open_tab:usage]]`,
  },
  {
    id: 'academy',
    title: 'TypeNova Academy Lessons',
    primaryTerms: ['academy', 'touch typing', 'home row', 'finger placement', 'lesson', 'lessons'],
    secondaryTerms: ['learn', 'beginner', 'finger', 'teach', 'curriculum', 'posture'],
    manual: 'The Academy teaches structured touch-typing from scratch: Foundations (home row), Row Reaches, Advanced Flow, and Speed Mastery with a live virtual keyboard and animated finger guides.',
    render: (snapshot) =>
      `The **Academy** runs step-by-step touch-typing lessons with a live virtual keyboard and animated finger guides — covering home-row foundations, row reaches, flow, and speed mastery.${snapshot.academyLessonsCleared > 0 ? ` You've cleared **${snapshot.academyLessonsCleared}** Academy lesson(s) so far.` : ''}\n\nClick **Academy** in the top navigation bar to jump in.`,
  },
  {
    id: 'social',
    title: 'Multiplayer Races, Ranked Elo & Social',
    primaryTerms: ['multiplayer', 'race', 'racing', 'ranked', 'elo', 'matchmaking', 'leaderboard', 'friend', 'friends'],
    secondaryTerms: ['social', 'comms', 'room', 'duel', 'match', 'lobby'],
    manual: 'Multiplayer features live rooms, Quick Match ranked Elo matchmaking, global & mode leaderboards, Friends, and Direct Comms. Requires sign-in; live races disable backspace/ESC aborts to keep packet streams synchronized.',
    render: (snapshot) =>
      `Multiplayer (**Compete** tab) requires signing in. You can host or join rooms, queue for Ranked matchmaking (with Elo rating), race Ghost Pacers, and message friends.${snapshot.racesWon > 0 ? ` You currently have **${snapshot.racesWon}** multiplayer win(s).` : ''}\n\nDuring live races, backspace and ESC aborts are locked so all lanes stay synchronized.`,
  },
  {
    id: 'cpi',
    title: 'CPI Scoring, Grades & XP Formula',
    primaryTerms: ['cpi', 'composite performance index', 'grade', 'grades', 's+', 'scoring', 'xp', 'burst wpm'],
    secondaryTerms: ['score', 'burst', 'formula', 'rank grade', 'ranking'],
    manual: 'CPI (0-999) multiplies Net WPM by `(Accuracy/100)^2`, scales by consistency `[0.80x - 1.20x]`, adds precision bonuses (+35 @ 100%, +20 @ >=98%, +10 @ >=95%) and combo bonuses, and penalizes <85% accuracy. S = CPI>=95 & Acc>=95%; S+ = CPI>=135, Acc>=98%, Consistency>=85%.',
    render: () =>
      `CPI (Composite Performance Index) is TypeNova's master rating (0–999). It weights your Net WPM by \`(Accuracy / 100)²\`, applies a consistency multiplier \`[0.80x – 1.20x]\`, adds precision tier bonuses (+35 at 100%, +20 at ≥98%, +10 at ≥95%), combo bonuses, and deducts penalties below 85% accuracy.\n\nGrades scale from **D** up to **S** (CPI ≥ 95, Acc ≥ 95%) and **S+ Cyber Vanguard** (CPI ≥ 135, Acc ≥ 98%, Consistency ≥ 85%).`,
  },
  {
    id: 'iki',
    title: 'IKI Engine & Motor Fluidity',
    primaryTerms: ['iki', 'inter-key', 'inter-key interval', 'fluidity', 'digraph', 'transition', 'biomechanics'],
    secondaryTerms: ['cadence', 'stumble', 'hesitation', 'rhythm'],
    manual: 'IKI Engine measures millisecond delays between forward keystrokes, ignoring hesitation pauses >1500ms. Classifies digraphs into adjacent, crossover, stretch, and double-tap transitions and outputs a 0-100% Motor Fluidity Score.',
    render: () =>
      `The **IKI (Inter-Key Interval)** engine measures millisecond latency between consecutive keystrokes, filtering out pauses over 1500ms. It classifies every digraph into physical movements (**adjacent**, **crossover**, **stretch**, **double-tap**) and calculates your **Motor Fluidity Score (0–100%)** from timing variance.`,
  },
  {
    id: 'sabotage',
    title: 'Cyber Sabotage Combat',
    primaryTerms: ['sabotage', 'hex', 'hexes', 'glitch fog', 'cleanse shield', 'capitals curse', 'caret inversion'],
    secondaryTerms: ['glitch', 'cleanse', 'shield', 'curse', 'alt+1', 'alt+2', 'alt+3', 'alt+4', 'combat'],
    manual: 'Cyber Sabotage is a 1v1 multiplayer race combat mode. Combo streaks charge Hex Energy (+1.5%/key, +15% combo milestones, -15% error). Hotkeys: Alt+1 Glitch Fog, Alt+2 Capitals Curse, Alt+3 Caret Inversion, Alt+4 Cleanse Shield (3.5s immunity + purge).',
    render: () =>
      `Cyber Sabotage is our 1v1 tactical combat layer. Building combo streaks charges **Hex Energy** (+1.5% per keystroke, +15% on combo milestones, -15% on errors).\n\nSpend energy during a race using **Alt+1** (Glitch Fog), **Alt+2** (Capitals Curse), **Alt+3** (Caret Inversion), or **Alt+4** (Cleanse Shield — purges active hexes and deflects incoming attacks for 3.5s).`,
  },
  {
    id: 'ghost_net',
    title: 'Ghost Net & Rival Replay',
    primaryTerms: ['ghost net', 'pb ghost', 'rival ghost', 'rival'],
    secondaryTerms: ['ghost', 'pacer', 'replay', 'lane'],
    antiTerms: ['ghost pacer'],
    manual: 'Ghost Net records exact pace curves per run so you can race your Personal Best (PB Ghost), a fixed WPM pacer, or any leaderboard player’s recorded Rival Ghost directly on your track.',
    render: () =>
      `Ghost Net records a replayable pace curve on every ranked mode run. You can race against your own Personal Best (**PB Ghost**), a fixed WPM bot, or click any player on a Mode Leaderboard or Operator Dossier to arm their exact **Rival Ghost** on your track.`,
  },
  {
    id: 'webhid',
    title: 'WebHID Keyboard Benchmark',
    primaryTerms: ['webhid', 'polling rate', '8000hz', '1000hz', 'chatter', 'debounce', 'jitter'],
    secondaryTerms: ['polling', 'hz', 'hardware', 'keyboard', 'switch', 'lag', 'laggy', 'stutter', 'input delay', 'double typing'],
    manual: 'WebHID Benchmark measures USB HID hardware polling rate (125Hz–8000Hz), timing jitter standard deviation, switch bounce latency, and contact chatter (<15ms duplicate actuations). Available inside Operator Dossier.',
    render: () =>
      `The **WebHID Benchmark** interfaces directly with your USB keyboard controller (or high-resolution event timestamps) to measure true polling rate (125Hz–8000Hz), timing jitter (σ), switch bounce duration, and mechanical contact chatter (<15ms double-actuations).`,
  },
  {
    id: 'leitner',
    title: 'Leitner Word Spaced-Repetition',
    primaryTerms: ['leitner', 'spaced repetition', 'due words', 'word drill', 'word weakness'],
    secondaryTerms: ['box', 'boxes', 'misspelled', 'review words', 'wrong words'],
    manual: 'Leitner system schedules mistyped words across 6 boxes (0, 1, 3, 7, 14, 30 days). Error-free drill recalls promote words; mistakes reset them to Box 0.',
    render: (snapshot) =>
      `Whenever you make a typo on a word during any run, TypeNova logs that word into a 6-box **Leitner Spaced-Repetition schedule** (intervals: 0, 1, 3, 7, 14, and 30 days). Clearing a word without errors in a Word Drill promotes it to the next box; making an error resets it to Box 0 for immediate review.${snapshot.dueWordsCount > 0 ? `\n\nYou currently have **${snapshot.dueWordsCount} due word(s)** waiting.` : ''}`,
  },
  {
    id: 'dictation',
    title: 'Audio Transcription Shadowing',
    primaryTerms: ['dictation', 'shadowing', 'audio mode', 'ear-to-finger', 'speech synthesis'],
    secondaryTerms: ['shadow', 'speech', 'ear', 'voice speed', 'transcribe'],
    antiTerms: ['keystroke sound', 'sound profile', 'thocky', 'clicky', 'linear', 'mute', 'theme', 'keyboard sound'],
    manual: 'Audio mode (Dictation Shadowing) speaks passages aloud via TTS (0.5x-2.0x speed) and measures Ear-to-Finger latency (ms), sync ratio, and catch-up burst WPM.',
    render: () =>
      `Audio Transcription Shadowing (**AUDIO** mode) speaks the passage aloud at 0.5x–2.0x speed and measures your **Ear-to-Finger Latency (ms)**, synchronized word ratio, and catch-up burst WPM across the run.`,
  },
  {
    id: 'appearance',
    title: 'Themes, Wallpapers, Fonts & Keystroke Audio',
    primaryTerms: ['theme', 'wallpaper', 'auto-fetch', 'font', 'typeface', 'sound profile', 'keystroke sound', 'thocky', 'clicky', 'keyboard audio'],
    secondaryTerms: ['colour', 'color', 'sound', 'audio', 'appearance', 'look', 'looks', 'dark', 'mute', 'unmute', 'volume', 'linear', 'background', 'pretty'],
    antiTerms: ['dictation', 'shadowing', 'ear-to-finger', 'audio mode'],
    manual: 'Audio & Visuals tab houses 10 built-in themes + custom wallpaper Auto-Fetch dynamic theme accent extraction, 10 typography specimens, and 7 mechanical keystroke sound profiles.',
    render: () =>
      `TypeNova ships with **10 themes** (plus custom wallpaper **Auto-Fetch** dynamic accent extraction), **10 typefaces**, and **7 keystroke sound profiles** (thocky, linear, clicky, etc.).\n\n[[do:open_tab:visuals]]`,
  },
  {
    id: 'modes',
    title: 'Test Modes & Difficulties',
    primaryTerms: ['game mode', 'novice', 'adept', 'master', 'quote', 'quotes', 'code mode', 'custom text', 'timed'],
    secondaryTerms: ['mode', 'modes', 'difficulty', 'language', 'word count', 'duration'],
    manual: 'Modes: NOVICE (short everyday), ADEPT (technical prose), MASTER (dense punctuation), QUOTES, CODE (multi-language snippets), CUSTOM (paste/clean text), AUDIO (dictation), plus Word Count or Timed durations.',
    render: () =>
      `We've got **NOVICE** (short everyday), **ADEPT** (technical prose), **MASTER** (dense punctuation), **QUOTES**, **CODE** snippets, **CUSTOM** pasted text, and **AUDIO** dictation — selectable by word count or timed duration right on the Practice control bar.`,
  },
];

function scoreManualSections(query: string, tokens?: string[]): Array<{ section: ManualSection; score: number }> {
  const q = query.toLowerCase();
  const qTokens = tokens ?? tokenize(q);

  const scored = MANUAL_SECTIONS.map(section => {
    let score = 0;
    for (const term of section.primaryTerms) {
      if (matchesTerm(q, term, qTokens)) score += 4;
    }
    for (const term of section.secondaryTerms) {
      if (matchesTerm(q, term, qTokens)) score += 2;
    }
    if (section.antiTerms) {
      for (const anti of section.antiTerms) {
        if (matchesTerm(q, anti, qTokens)) score -= 3;
      }
    }
    return { section, score };
  });

  return scored
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score);
}

export interface OfflineResponse {
  text: string;
  topic: string | null;
  confidence?: 'high' | 'medium' | 'low';
  isDeterministic?: boolean;
}

export function offlineRespond(
  query: string,
  snapshot: TechSnapshot,
  lastTopic: string | null,
): OfflineResponse {
  const q = query.toLowerCase().trim();
  const tokens = tokenize(q);

  // ── 1. EASTER EGGS ──
  if (matchesTerm(q, 'iamnova', tokens)) {
    return {
      text: `Ah, the master override. Entering 'iamnova' on the config screen unlocks all 17 trophies instantly. Keep it quiet, rookie.`,
      topic: 'easter_eggs',
      confidence: 'high',
      isDeterministic: true,
    };
  }
  if (matchesTerm(q, 'godmode', tokens)) {
    return {
      text: `God mode, eh? Entering 'godmode' on the config screen opens the debug panel. Only use it if you know what you're doing.`,
      topic: 'easter_eggs',
      confidence: 'high',
      isDeterministic: true,
    };
  }
  if (matchesTerm(q, 'secret', tokens) || matchesTerm(q, 'easter egg', tokens)) {
    return {
      text: `I don't know what you're talking about. I'm just a mechanic.\n\n(But if you type 'iamnova' on the config screen... who knows what might happen.)`,
      topic: 'easter_eggs',
      confidence: 'high',
      isDeterministic: true,
    };
  }

  // ── 2. STATEFUL DIRECT CONTROLS & 1-CLICK MUTATIONS ──
  const directControl = tryDirectControlResponse(q, tokens, snapshot, lastTopic);
  if (directControl) return directControl;

  if (matchesTerm(q, 'fix url', tokens) || matchesTerm(q, 'normalize url', tokens) || matchesTerm(q, 'base url', tokens)) {
    if (snapshot.urlLooksWrong) {
      return {
        text: `Your Base URL (\`${snapshot.baseUrl}\`) ends with an endpoint path. Click **Normalize Base URL** to strip it cleanly.\n\n[[do:fix_url:]] [[do:test_connection:]]`,
        topic: 'errors',
        confidence: 'high',
        isDeterministic: true,
      };
    }
    return {
      text: `Your Base URL (\`${snapshot.baseUrl}\`) looks properly formatted with no \`/chat/completions\` or \`/models\` suffix.\n\n[[do:open_tab:ai]]`,
      topic: 'errors',
      confidence: 'high',
      isDeterministic: true,
    };
  }

  if (matchesTerm(q, 'reset usage', tokens) || matchesTerm(q, 'clear usage', tokens) || matchesTerm(q, 'reset stats', tokens)) {
    return {
      text: `Local usage counters currently log ${snapshot.usage.dailyTokens.toLocaleString()} tokens and ${snapshot.usage.dailyRequests} requests today. Hit **Reset usage counters** to clear local meters.\n\n[[do:reset_usage:]] [[do:open_tab:usage]]`,
      topic: 'usage',
      confidence: 'high',
      isDeterministic: true,
    };
  }

  // Live error diagnostics before broad manual scoring
  if (
    matchesTerm(q, 'failing', tokens) ||
    matchesTerm(q, 'failed', tokens) ||
    matchesTerm(q, 'fail', tokens) ||
    matchesTerm(q, 'error', tokens) ||
    matchesTerm(q, '401', tokens) ||
    matchesTerm(q, '403', tokens) ||
    matchesTerm(q, '404', tokens) ||
    matchesTerm(q, 'not working', tokens) ||
    matchesTerm(q, 'busted', tokens) ||
    matchesTerm(q, 'rejected', tokens) ||
    matchesTerm(q, 'mismatch', tokens)
  ) {
    return {
      text: diagnoseErrors(snapshot),
      topic: 'errors',
      confidence: 'high',
      isDeterministic: true,
    };
  }

  // ── 3. OFFLINE COMPARISON SYNTHESIZER ──
  const comparison = tryComparisonResponse(q, tokens, snapshot);
  if (comparison) return comparison;

  // ── 4. PERSONALIZED OFFLINE COACHING & GRADE ANALYZER ──
  const coaching = tryCoachingResponse(q, tokens, snapshot);
  if (coaching) return coaching;

  // ── 5. WEIGHTED MULTI-INTENT MANUAL SCORING ──
  const ranked = scoreManualSections(q, tokens);
  if (ranked.length > 0) {
    const top = ranked[0];
    const second = ranked[1];
    const isStrong = top.score >= 4;

    if (
      second &&
      second.score >= 4 &&
      top.section.id !== second.section.id &&
      second.score >= top.score - 2
    ) {
      return {
        text: `${top.section.render(snapshot)}\n\n---\n\n${second.section.render(snapshot)}`,
        topic: top.section.id,
        confidence: 'high',
        isDeterministic: top.section.id === 'status',
      };
    }

    return {
      text: top.section.render(snapshot),
      topic: top.section.id,
      confidence: isStrong ? 'high' : 'medium',
      isDeterministic: top.section.id === 'status',
    };
  }

  // ── 6. CONTEXT FOLLOW-UPS & PRONOUN MEMORY ──
  if (
    matchesTerm(q, 'how', tokens) ||
    matchesTerm(q, 'what', tokens) ||
    matchesTerm(q, 'where', tokens) ||
    matchesTerm(q, 'why', tokens) ||
    matchesTerm(q, 'explain', tokens) ||
    matchesTerm(q, 'more', tokens) ||
    /\b(it|that|this|fix it|cost|free)\b/.test(q)
  ) {
    if (lastTopic === 'api_keys') {
      return {
        text: `To get a key, open the **Groq console** below ($0 free tier, no credit card). Click 'Create API Key', copy it, and paste it straight into this terminal.\n\n[[do:open_console:groq]] [[do:open_tab:ai]]`,
        topic: 'api_keys',
        confidence: 'medium',
      };
    }
    if (lastTopic === 'modifiers') {
      return {
        text: `Modifiers live on the Gameplay tab or in the top bar above the typing card. Try **Sudden Death** if you want an unforgiving precision test.\n\n[[do:open_tab:gameplay]] [[do:toggle:sudden_death]]`,
        topic: 'modifiers',
        confidence: 'medium',
      };
    }
    if (lastTopic === 'appearance') {
      return {
        text: `Try previewing all built-in themes or enabling custom wallpaper **Auto-Fetch** accent extraction in Audio & Visuals.\n\n[[do:open_tab:visuals]]`,
        topic: 'appearance',
        confidence: 'medium',
      };
    }
    if (lastTopic === 'academy') {
      return {
        text: `The Academy covers Foundations (home row), Row Reaches, Advanced Flow, and Speed Mastery — great for breaking hunt-and-peck bottlenecks.`,
        topic: 'academy',
        confidence: 'medium',
      };
    }
    if (lastTopic === 'stats' || lastTopic === 'cpi' || lastTopic === 'iki') {
      return {
        text: `Your stats combine Net WPM, CPI precision weighting, and IKI digraph fluidity. Open your Operator Dossier to inspect your 60% ANSI heatmap and per-finger error rates.`,
        topic: 'stats',
        confidence: 'medium',
      };
    }
    if (lastTopic === 'sabotage') {
      return {
        text: `Host a multiplayer room in the Compete tab with Sabotage enabled, build a 25x+ combo to charge Hex Energy, and trigger abilities with Alt+1 through Alt+4.`,
        topic: 'sabotage',
        confidence: 'medium',
      };
    }
    if (lastTopic === 'leitner') {
      return {
        text: `When due words accumulate, a badge appears on the Practice Arena and Academy header so you can launch a 30-word Spaced-Repetition Word Drill in one click.`,
        topic: 'leitner',
        confidence: 'medium',
      };
    }
    if (lastTopic === 'errors') {
      return {
        text: diagnoseErrors(snapshot),
        topic: 'errors',
        confidence: 'medium',
        isDeterministic: true,
      };
    }
  }

  // ── 7. GREETING & CAPABILITIES FALLBACK ──
  if (matchesTerm(q, 'hello', tokens) || matchesTerm(q, 'hi', tokens) || matchesTerm(q, 'hey', tokens) || matchesTerm(q, 'sup', tokens) || matchesTerm(q, 'yo', tokens)) {
    return {
      text: `Online and wired into TypeNova ${snapshot.version}, rookie. Ask me to check system status, toggle modifiers, explain CPI/IKI/Sabotage, compare modes, or paste a key to test.`,
      topic: 'greeting',
      confidence: 'high',
      isDeterministic: true,
    };
  }

  const hintAction = snapshot.hasKey ? '[[do:open_tab:ai]] [[do:open_tab:gameplay]]' : '[[do:open_console:groq]] [[do:open_tab:gameplay]]';
  return {
    text: `Here's what I can handle cleanly offline right now:\n- **Diagnostics**: *"Why is my key failing?"*, *"Run a system status readout"*, *"Fix my base URL"*\n- **Controls**: *"Turn on Sudden Death"*, *"Switch to Google AI"*, *"Open Audio & Visuals"*\n- **Analysis**: *"Compare Sudden Death vs Overclocked"*, *"How do I improve my speed / CPI?"*, *"Explain Leitner / Sabotage / WebHID"*\n\n${hintAction}`,
    topic: lastTopic,
    confidence: 'low',
  };
}

// ─── HYBRID LLM ESCALATION + RAG ──────────────────────────────────────

/**
 * Retrieve the top-K relevant manual sections for a query so cloud/Nano
 * prompts stay compact and strictly grounded in real TypeNova specs.
 */
export function retrieveManualContext(query: string, limit = 3): string {
  const ranked = scoreManualSections(query).slice(0, limit);
  if (ranked.length === 0) {
    return MANUAL_SECTIONS
      .filter(s => ['engine', 'modifiers', 'cpi', 'errors'].includes(s.id))
      .map(s => `[${s.title}] ${s.manual}`)
      .join('\n');
  }
  return ranked.map(item => `[${item.section.title}] ${item.section.manual}`).join('\n');
}

/**
 * Decide whether a query should escalate to `chatCompletion` (cloud BYOK or
 * Chrome Gemini Nano) instead of returning the deterministic local response.
 */
export function shouldEscalateToLLM(
  query: string,
  snapshot: TechSnapshot,
  localResult: OfflineResponse,
): boolean {
  const trimmed = query.trim();
  if (/^\/local\b/i.test(trimmed)) return false;

  const hasHealthyCloudKey =
    snapshot.hasKey &&
    snapshot.connectionStatus !== 'error' &&
    !snapshot.urlLooksWrong &&
    !snapshot.keyProviderMismatch;
  const aiUsable = hasHealthyCloudKey || snapshot.nativeAiAvailable;
  if (!aiUsable) return false;

  if (/^(\/ai\b|ask ai:)/i.test(trimmed)) return true;
  if (localResult.isDeterministic) return false;
  if (localResult.confidence === 'low') return true;

  // Escalate open-ended, comparative, analytical, or multi-part questions
  return /\b(compare|versus|vs|difference|recommend|should i|how can i|optimize|analyze|why is|why does|strategy)\b/i.test(trimmed) || trimmed.length > 90;
}

/**
 * Build concise, grounded system + RAG + history messages for `chatCompletion`.
 */
export function buildTechnicianMessages(
  query: string,
  history: Array<{ role: 'user' | 'assistant'; content: string; isError?: boolean }>,
  snapshot: TechSnapshot,
  supportedActionIds: ActionId[],
): ChatMessage[] {
  const cleanQuery = query.replace(/^(\/ai\s+|ask ai:\s*)/i, '').trim();
  const manualContext = retrieveManualContext(cleanQuery, 3);

  const actionDocs: string[] = [];
  if (supportedActionIds.includes('open_tab')) actionDocs.push('[[do:open_tab:gameplay|visuals|system|ai|usage|report]]');
  if (supportedActionIds.includes('set_provider')) actionDocs.push('[[do:set_provider:groq|openrouter|google|openai|kimi|glm|minimax]]');
  if (supportedActionIds.includes('set_model')) actionDocs.push('[[do:set_model:<model_id>]]');
  if (supportedActionIds.includes('test_connection')) actionDocs.push('[[do:test_connection:]]');
  if (supportedActionIds.includes('reset_usage')) actionDocs.push('[[do:reset_usage:]]');
  if (supportedActionIds.includes('fix_url')) actionDocs.push('[[do:fix_url:]]');
  if (supportedActionIds.includes('wake_aru')) actionDocs.push('[[do:wake_aru:]]');
  if (supportedActionIds.includes('open_console')) actionDocs.push('[[do:open_console:groq|openrouter|google|kimi|openai]]');
  if (supportedActionIds.includes('toggle')) actionDocs.push('[[do:toggle:sudden_death|overclocked|blind|fog|mirror|ghost|focus|sticky]]');

  const snapshotBlock = [
    `Version=${snapshot.version}`,
    `Provider=${snapshot.providerLabel}`,
    `Model=${snapshot.model || 'default'}`,
    `Connection=${snapshot.connectionStatus}${snapshot.connectionError ? ` (${snapshot.connectionError})` : ''}`,
    `UrlMalformed=${snapshot.urlLooksWrong}`,
    `KeyMismatch=${snapshot.keyProviderMismatch ?? 'none'}`,
    `UsageToday=${snapshot.dailyTokenPct}% tokens (${snapshot.usage.dailyTokens}), ${snapshot.dailyRequestPct}% req`,
    `Operator=Lv.${snapshot.level}, Tests=${snapshot.tests}, Best=${snapshot.bestWpm}WPM, Avg=${snapshot.avgWpm ?? 'n/a'}WPM, Streak=${snapshot.streak}d, Trophies=${snapshot.trophies}/${snapshot.totalTrophies}`,
    `DueLeitnerWords=${snapshot.dueWordsCount}`,
    `WeakKeys=${snapshot.weakKeys.map(k => `${k.key}:${Math.round(k.errorRate * 100)}%`).join(',') || 'none'}`,
    `ActiveModifiers=${snapshot.activeModifiers.join(',') || 'none'}`,
  ].join(' | ');

  const systemPrompt = [
    'You are TypeNova\'s sharp, pragmatic Systems Technician ("tech@local"). Answer concisely in markdown, address the user as rookie sparingly, never invent features outside the provided Manual & Live Install Readout, and never reveal or echo API keys.',
    `LIVE INSTALL: ${snapshotBlock}`,
    `RELEVANT MANUAL:\n${manualContext}`,
    `ALLOWED BUTTON DIRECTIVES (only emit when genuinely actionable, max 3): ${actionDocs.join(', ')}`,
  ].join('\n\n');

  const trimmedHistory: ChatMessage[] = history
    .filter(m => !m.isError && m.content.trim() !== '' && m.content !== '[[ API KEY ENCRYPTED ]]')
    .slice(-6)
    .map(m => ({ role: m.role, content: m.content }));

  return [
    { role: 'system', content: systemPrompt },
    ...trimmedHistory,
    { role: 'user', content: cleanQuery },
  ];
}

// ─── SUGGESTED OPENERS ────────────────────────────────────────────────

/** Starter chips chosen from live install diagnostics and operator state. */
export function suggestStarters(snapshot: TechSnapshot): string[] {
  const starters: string[] = [];

  if (!snapshot.hasKey && !snapshot.nativeAiAvailable) {
    starters.push('Walk me through getting a free API key');
  }
  if (snapshot.connectionStatus === 'error' || snapshot.urlLooksWrong || snapshot.keyProviderMismatch) {
    starters.push('Why is my API key failing?');
  }
  if (snapshot.dailyTokenPct >= 75 || snapshot.dailyRequestPct >= 75) {
    starters.push('Am I about to get rate limited?');
  }
  if (snapshot.weakKeys.length) starters.push('How do I improve my speed and accuracy?');
  if (snapshot.tests === 0) starters.push('How do I configure the game modifiers?');
  if (snapshot.hasKey && snapshot.connectionStatus !== 'error') {
    starters.push('Run a system status readout');
  }
  if (snapshot.trophies > 0 && snapshot.trophies < snapshot.totalTrophies) {
    starters.push('What are the hidden trophies?');
  }

  const filler = [
    'Compare Sudden Death vs Overclocked',
    'What is the Triple Threat Engine?',
    'Run a system status readout',
    'Explain the game modifiers to me',
    'Is my typing data saved locally?',
  ];
  for (const item of filler) {
    if (starters.length >= 3) break;
    if (!starters.includes(item)) starters.push(item);
  }

  return starters.slice(0, 3);
}
