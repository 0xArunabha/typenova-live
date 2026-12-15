/**
 * Batch 5 Unit Tests: AI Streaming, Smart Drills, Dictation & Hardware Resilience
 */

import { describe, it, expect } from './testHarness.ts';
import {
  targetChars,
  targetWords,
  buildProceduralWordDrill,
  ensureTargets,
} from '../lib/drillText.ts';
import {
  AI_KEYS,
  detectProvider,
  extractAruActions,
  generateProceduralCoachResponse,
  getProceduralDebriefInsight,
  isLikelyApiKey,
  normalizeBaseUrl,
  readUsage,
  stripReasoningTags,
} from '../lib/aiClient.ts';
import {
  buildTechnicianMessages,
  offlineRespond,
  parseActions,
  readTechSnapshot,
  retrieveManualContext,
  shouldEscalateToLLM,
} from '../lib/technicianBrain.ts';
import {
  generateSimulatedBoundaries,
  AudioDictationController,
} from '../lib/audioDictationEngine.ts';

export function registerBatch5AiHardwareTests(): void {
  describe('Batch 5: AI Streaming, Smart Drills, Dictation & Hardware Resilience', () => {
    it('DRILL-01: buildProceduralWordDrill handles empty pool gracefully and obeys empty targets contract', () => {
      const drillEmpty = buildProceduralWordDrill([], ['quick', 'brown', 'fox']);
      expect(drillEmpty).toBe('');

      const drillValid = buildProceduralWordDrill(['rhythm', 'pattern'], []);
      expect(drillValid.length > 0).toBe(true);
      expect(drillValid.includes('rhythm')).toBe(true);
      expect(drillValid.includes('pattern')).toBe(true);
    });

    it('DRILL-02: targetChars and targetWords safely handle nullish or irregular inputs', () => {
      // @ts-expect-error test irregular input
      expect(targetChars(null)).toEqual([]);
      // @ts-expect-error test irregular input
      expect(targetWords(undefined)).toEqual([]);
      expect(targetChars(['a', 'SPACE', 'ENTER', 'b', ''])).toEqual(['a', 'b']);
      expect(targetWords(['', 'a', 'to', 'word', 'practice'])).toEqual(['word', 'practice']);
    });

    it('DICT-01: generateSimulatedBoundaries handles extreme speeds and invalid inputs without NaN or Infinity', () => {
      const empty = generateSimulatedBoundaries('');
      expect(empty).toEqual([]);

      const nanSpeed = generateSimulatedBoundaries('The quick brown fox', NaN);
      expect(nanSpeed.length).toBe(4);
      expect(Number.isFinite(nanSpeed[0].spokenTimestamp)).toBe(true);

      const zeroSpeed = generateSimulatedBoundaries('The quick brown fox', 0);
      expect(zeroSpeed.length).toBe(4);
      expect(Number.isFinite(zeroSpeed[0].spokenTimestamp)).toBe(true);

      const highSpeed = generateSimulatedBoundaries('The quick brown fox', 100);
      expect(highSpeed.length).toBe(4);
      expect(highSpeed[3].spokenTimestamp > highSpeed[0].spokenTimestamp).toBe(true);
    });

    it('DICT-02: AudioDictationController clamps invalid speed values safely', () => {
      const controller = new AudioDictationController(1.0);
      controller.setSpeed(NaN);
      const b1 = controller.getBoundaries('Hello world test');
      expect(b1.length).toBe(3);
      expect(b1[0].spokenTimestamp >= 0).toBe(true);

      controller.setSpeed(-10);
      const b2 = controller.getBoundaries('Hello world test');
      expect(b2.length).toBe(3);
      expect(b2[0].spokenTimestamp >= 0).toBe(true);
    });

    it('AI-01: Reasoning thinking tags are properly stripped before drill sanitization', () => {
      const raw = '<think>I need to generate a 15-word sentence with key e.</think>The quick brown fox jumps over the river.';
      const stripped = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
      expect(stripped).toBe('The quick brown fox jumps over the river.');
    });

    it('DRILL-03: ensureTargets injects real lexicon words without gibberish slicing and guarantees all targets are present', () => {
      const baseText = 'clean simple flow motion focus';
      const targets = ['z', 'q', ';'];
      const result = ensureTargets(baseText, targets);

      // Verify every target is literally in the text
      for (const t of targets) {
        expect(result.toLowerCase().includes(t.toLowerCase())).toBe(true);
      }
      // Verify real words from lexicon are used for targets (e.g. z -> zero/zone, q -> quick/quiet)
      const words = result.split(' ');
      const hasRealZWord = words.some(w => ['zero', 'zone', 'zeal', 'zenith', 'puzzle'].includes(w.toLowerCase()));
      expect(hasRealZWord).toBe(true);
      const hasRealQWord = words.some(w => ['quick', 'quiet', 'quantum', 'query', 'quote'].includes(w.toLowerCase()));
      expect(hasRealQWord).toBe(true);
      // Punctuation token was formatted cleanly without mid-word corruption
      expect(result.includes(';')).toBe(true);
      expect(/;\w+;/.test(result)).toBe(false);

      // Verify non-destructive target injection with dense targets into short text
      const denseTargets = ['x', 'z', 'q', 'j', 'k', 'v', 'b'];
      const denseResult = ensureTargets('cat dog run jump', denseTargets);
      for (const t of denseTargets) {
        expect(denseResult.toLowerCase().includes(t.toLowerCase())).toBe(true);
      }
    });

    it('AI-02: generateProceduralCoachResponse evaluates biomechanics and handles all 11 intents without throwing', () => {
      const stats = { wpm: 88, accuracy: 97, streak: 5, weakKeys: ['x', 'q', 'p'] };

      // Intent 0: Ping Test
      expect(generateProceduralCoachResponse('ping calibrated online', stats)).toBe('Aru AI is online and ready!');

      // Intent 1: Ergonomics / Finger Strain
      const rErgo = generateProceduralCoachResponse('my wrist and pinky finger feel strain', stats);
      expect(rErgo.includes('[[action:drill:')).toBe(true);
      expect(rErgo.includes('Typing metrics show')).toBe(true);

      // Intent 2: Leitner
      const rLeitner = generateProceduralCoachResponse('which words are due in my leitner queue?', stats);
      expect(rLeitner.includes('Leitner')).toBe(true);

      // Intent 3: Rhythm
      const rRhythm = generateProceduralCoachResponse('how is my rhythm and consistency?', stats);
      expect(rRhythm.includes('rhythm consistency')).toBe(true);

      // Intent 4: Accuracy
      const rAcc = generateProceduralCoachResponse('too many typos and backspace errors', stats);
      expect(rAcc.includes('Session precision')).toBe(true);

      // Intent 5: Practice
      const rPractice = generateProceduralCoachResponse('what should i practice next?', stats);
      expect(rPractice.includes('[[action:drill:')).toBe(true);

      // Intent 6: Blind mode / look
      const rLook = generateProceduralCoachResponse('stop looking at keyboard', stats);
      expect(rLook.includes('Blind Mode') || rLook.includes('ridges')).toBe(true);

      // Intent 7: Hardware
      const rHw = generateProceduralCoachResponse('what switch polling rate is best?', stats);
      expect(rHw.includes('WebHID')).toBe(true);

      // Intent 8: Speed Plateau
      const rSpeed = generateProceduralCoachResponse('how to break past my speed plateau?', stats);
      expect(rSpeed.includes('baseline')).toBe(true);

      // Intent 9: CPI
      const rCpi = generateProceduralCoachResponse('explain my cpi grade and scoring', stats);
      expect(rCpi.includes('CPI')).toBe(true);

      // Intent 10: Settings
      const rSettings = generateProceduralCoachResponse('how to add an api key', stats);
      expect(rSettings.includes('[[action:settings:ai]]')).toBe(true);
    });

    it('AI-03: getProceduralDebriefInsight covers all performance regimes', () => {
      const persona = { id: 'tactical' as const, name: 'Precision', subtitle: '', tagline: '', badge: '', systemInstruction: '' };

      // Low accuracy (<92%)
      const rLow = getProceduralDebriefInsight({ wpm: 70, accuracy: 89, weakKeys: ['z'] }, persona, ['z']);
      expect(rLow.includes('Accuracy dipped to 89%')).toBe(true);

      // High burst gap
      const rSpiky = getProceduralDebriefInsight({ wpm: 80, accuracy: 96, consistency: 70, burstWpm: 115, weakKeys: ['e'] }, persona, ['e']);
      expect(rSpiky.includes('Peak burst hit')).toBe(true);

      // Apex execution (>=98% acc and >=90 WPM)
      const rApex = getProceduralDebriefInsight({ wpm: 95, accuracy: 99, consistency: 92, burstWpm: 110, weakKeys: ['t'] }, persona, ['t']);
      expect(rApex.includes('Apex 95 WPM execution')).toBe(true);

      // High accuracy low speed (>=97% acc, <75 WPM)
      const rClean = getProceduralDebriefInsight({ wpm: 60, accuracy: 98, consistency: 90, burstWpm: 72, weakKeys: ['r'] }, persona, ['r']);
      expect(rClean.includes('Rock-solid 98% precision')).toBe(true);
    });

    it('TECH-01: offlineRespond handles new topics: cpi, iki, sabotage, ghost_net, webhid, leitner, and dictation', () => {
      const snap = readTechSnapshot();

      const rCpi = offlineRespond('what is cpi scoring?', snap, null);
      expect(rCpi.topic).toBe('cpi');
      expect(rCpi.text.includes('Composite Performance Index')).toBe(true);

      const rIki = offlineRespond('how does iki fluidity work?', snap, null);
      expect(rIki.topic).toBe('iki');
      expect(rIki.text.includes('Inter-Key Interval')).toBe(true);

      const rSab = offlineRespond('how does sabotage hex work?', snap, null);
      expect(rSab.topic).toBe('sabotage');
      expect(rSab.text.includes('Cyber Sabotage')).toBe(true);

      const rGhost = offlineRespond('tell me about pb ghost net', snap, null);
      expect(rGhost.topic).toBe('ghost_net');
      expect(rGhost.text.includes('Ghost Net')).toBe(true);

      const rHid = offlineRespond('how does webhid polling benchmark work?', snap, null);
      expect(rHid.topic).toBe('webhid');
      expect(rHid.text.includes('WebHID Benchmark')).toBe(true);

      const rLeit = offlineRespond('what is leitner spaced repetition?', snap, null);
      expect(rLeit.topic).toBe('leitner');
      expect(rLeit.text.includes('Leitner Spaced-Repetition')).toBe(true);

      const rDict = offlineRespond('how does audio dictation shadowing work?', snap, null);
      expect(rDict.topic).toBe('dictation');
      expect(rDict.text.includes('Audio Transcription Shadowing')).toBe(true);

      // Context follow-up
      const rFollow = offlineRespond('explain more', snap, 'sabotage');
      expect(rFollow.text.includes('Alt+1 through Alt+4')).toBe(true);

      // Priority ordering: failing API key & modifier setup starters shouldn't be hijacked by onboarding
      const rErr = offlineRespond('Why is my API key failing?', snap, null);
      expect(rErr.topic).toBe('errors');

      const rMod = offlineRespond('How do I configure the game modifiers?', snap, null);
      expect(rMod.topic).toBe('modifiers');
      expect(rMod.text.includes('[[do:open_tab:gameplay]]')).toBe(true);
    });
  });

  describe('AI Client Helpers & Wiring Guards', () => {
    it('normalizes OpenAI-compatible base URLs and strips endpoint suffixes', () => {
      expect(normalizeBaseUrl('https://api.groq.com/openai/v1/')).toBe('https://api.groq.com/openai/v1');
      expect(normalizeBaseUrl('https://api.openai.com/v1/chat/completions')).toBe('https://api.openai.com/v1');
      expect(normalizeBaseUrl('https://openrouter.ai/api/v1/models/')).toBe('https://openrouter.ai/api/v1');
    });

    it('detects provider presets in safe precedence order (JWT Minimax before dot-based GLM)', () => {
      expect(detectProvider('gsk_1234567890abcdef')?.id).toBe('groq');
      expect(detectProvider('sk-or-v1-1234567890abcdef')?.id).toBe('openrouter');
      expect(detectProvider('AIzaSyD1234567890abcdef')?.id).toBe('google');
      expect(detectProvider('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NSJ9.sig')?.id).toBe('minimax');
      expect(detectProvider('sk-proj-1234567890abcdef')?.id).toBe('openai');
      expect(detectProvider('user1234567890abcdef.secret1234567890')?.id).toBe('glm');
      expect(detectProvider('why am i making mistakes on e and r today?')).toBeUndefined();
    });

    it('distinguishes likely API keys from normal natural-language prompts', () => {
      expect(isLikelyApiKey('gsk_1234567890abcdef')).toBe(true);
      expect(isLikelyApiKey('sk-or-v1-1234567890abcdef')).toBe(true);
      expect(isLikelyApiKey('user1234567890abcdef.secret1234567890')).toBe(true);
      expect(isLikelyApiKey('why am i making mistakes on e and r today?')).toBe(false);
      expect(isLikelyApiKey('gsk_ short')).toBe(false);
      expect(isLikelyApiKey('short')).toBe(false);
    });

    it('extracts Aru actions and strips closed and unclosed reasoning tags', () => {
      const parsed = extractAruActions('Focus on bottom row. [[action:drill:z,x,c]] [[action:settings:ai]]');
      expect(parsed.cleanText).toBe('Focus on bottom row.');
      expect(parsed.actions).toEqual([
        { type: 'drill', param: 'z,x,c' },
        { type: 'settings', param: 'ai' },
      ]);

      expect(stripReasoningTags('<think>internal plan</think>Final answer')).toBe('Final answer');
      expect(stripReasoningTags('<thought>draft</thought>Ready\n<think>unclosed tail')).toBe('Ready');
    });

    it('zeroes daily usage counters when AI_KEYS.usageDate belongs to a prior day', () => {
      const backing = new Map<string, string>();
      const mockStorage: Storage = {
        get length() {
          return backing.size;
        },
        clear() {
          backing.clear();
        },
        getItem(key: string) {
          return backing.has(key) ? (backing.get(key) ?? null) : null;
        },
        key(index: number) {
          return Array.from(backing.keys())[index] ?? null;
        },
        removeItem(key: string) {
          backing.delete(key);
        },
        setItem(key: string, value: string) {
          backing.set(key, String(value));
        },
      };

      const desc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
      Object.defineProperty(globalThis, 'localStorage', {
        value: mockStorage,
        configurable: true,
        writable: true,
      });

      try {
        mockStorage.setItem(AI_KEYS.usageDate, 'Mon Jan 01 1990');
        mockStorage.setItem(AI_KEYS.dailyTokens, '500');
        mockStorage.setItem(AI_KEYS.dailyRequests, '7');
        mockStorage.setItem(AI_KEYS.usageTokens, '1200');
        mockStorage.setItem(AI_KEYS.usageRequests, '15');

        const stale = readUsage();
        expect(stale.dailyTokens).toBe(0);
        expect(stale.dailyRequests).toBe(0);
        expect(stale.totalTokens).toBe(1200);
        expect(stale.totalRequests).toBe(15);

        mockStorage.setItem(AI_KEYS.usageDate, new Date().toDateString());
        const current = readUsage();
        expect(current.dailyTokens).toBe(500);
        expect(current.dailyRequests).toBe(7);
      } finally {
        if (desc) {
          Object.defineProperty(globalThis, 'localStorage', desc);
        } else {
          delete (globalThis as { localStorage?: Storage }).localStorage;
        }
      }
    });
  });

  describe('Technician Hybrid Brain (NLU, Auto-Fixes & LLM Gating)', () => {
    it('parses expanded 1-click directives and strips trailing partial tokens', () => {
      const parsed = parseActions(
        'Check config. [[do:open_tab:ai]] [[do:fix_url:]] [[do:toggle:sudden_death]] [[do:set_provider:groq]] [[do:open_tab:gam',
      );
      expect(parsed.body).toBe('Check config.');
      expect(parsed.actions).toEqual([
        { id: 'open_tab', arg: 'ai', label: 'Open Smart Engine' },
        { id: 'fix_url', arg: '', label: 'Normalize Base URL' },
        { id: 'toggle', arg: 'sudden_death', label: 'Toggle Sudden Death' },
        { id: 'set_provider', arg: 'groq', label: 'Switch to Groq' },
      ]);
    });

    it('emits deterministic 1-click auto-fix actions for URL, provider mismatch, and modifier toggles', () => {
      const baseSnap = readTechSnapshot();

      const badUrlSnap = { ...baseSnap, hasKey: true, urlLooksWrong: true, baseUrl: 'https://api.groq.com/openai/v1/chat/completions' };
      const rUrl = offlineRespond('fix my base url', badUrlSnap, null);
      expect(rUrl.isDeterministic).toBe(true);
      expect(rUrl.text.includes('[[do:fix_url:]]')).toBe(true);

      const mismatchSnap = { ...baseSnap, hasKey: true, keyProviderMismatch: 'Groq', keyProviderMismatchId: 'groq', providerLabel: 'OpenRouter' };
      const rMismatch = offlineRespond('why is my key failing?', mismatchSnap, null);
      expect(rMismatch.isDeterministic).toBe(true);
      expect(rMismatch.text.includes('[[do:set_provider:groq]]')).toBe(true);

      const modSnap = { ...baseSnap, activeModifiers: ['Focus Mode'], activeModifierIds: ['focus'] };
      const rToggle = offlineRespond('turn on sudden death and toggle focus mode', modSnap, null);
      expect(rToggle.isDeterministic).toBe(true);
      expect(rToggle.text.includes('[[do:toggle:sudden_death]]')).toBe(true);
      expect(rToggle.text.includes('[[do:toggle:focus]]')).toBe(true);

      const rAudio = offlineRespond('how do I mute keyboard thocky sound?', baseSnap, null);
      expect(rAudio.topic).toBe('appearance');

      const rStatus = offlineRespond('run a system status readout', baseSnap, null);
      expect(rStatus.topic).toBe('status');
      expect(rStatus.text.includes('Active Modifiers')).toBe(true);
    });

    it('gates LLM escalation safely and builds redacted RAG prompt context', () => {
      const baseSnap = readTechSnapshot();
      const unconfigured = { ...baseSnap, hasKey: false, nativeAiAvailable: false };
      const compareLocal = offlineRespond('compare sudden death vs overclocked for improving accuracy', unconfigured, null);
      expect(shouldEscalateToLLM('compare sudden death vs overclocked for improving accuracy', unconfigured, compareLocal)).toBe(false);

      const brokenKey = { ...baseSnap, hasKey: true, connectionStatus: 'error' as const, connectionError: 'HTTP 401' };
      expect(shouldEscalateToLLM('compare sudden death vs overclocked', brokenKey, compareLocal)).toBe(false);

      const healthyKey = { ...baseSnap, hasKey: true, connectionStatus: 'success' as const, providerLabel: 'Groq' };
      expect(shouldEscalateToLLM('compare sudden death vs overclocked for accuracy', healthyKey, compareLocal)).toBe(true);

      const deterministicToggle = offlineRespond('turn on sudden death', healthyKey, null);
      expect(shouldEscalateToLLM('turn on sudden death', healthyKey, deterministicToggle)).toBe(false);
      expect(shouldEscalateToLLM('/local explain cpi', healthyKey, offlineRespond('explain cpi', healthyKey, null))).toBe(false);

      const manual = retrieveManualContext('why did my cpi grade drop below S+?', 2);
      expect(manual.includes('CPI Scoring')).toBe(true);

      const messages = buildTechnicianMessages(
        'how can I push my grade higher?',
        [
          { role: 'user', content: '[[ API KEY ENCRYPTED ]]' },
          { role: 'assistant', content: 'Failed network call', isError: true },
          { role: 'user', content: 'what is my best wpm?' },
          { role: 'assistant', content: 'Peak is recorded.' },
        ],
        healthyKey,
        ['open_tab', 'toggle', 'fix_url'],
      );
      expect(messages[0].role).toBe('system');
      expect(messages[0].content.includes('LIVE INSTALL:')).toBe(true);
      expect(messages[0].content.includes('[[do:fix_url:]]')).toBe(true);
      // Redacted key placeholder and error turns must not be forwarded to the LLM
      expect(messages.some(m => m.content === '[[ API KEY ENCRYPTED ]]')).toBe(false);
      expect(messages.some(m => m.content === 'Failed network call')).toBe(false);
    });

    it('handles typos, state-aware toggles, provider/model switches, comparisons, and offline coaching', () => {
      const baseSnap = readTechSnapshot();

      // Typo-tolerant NLP matching ("configre sduden death modifers")
      const rTypoToggle = offlineRespond('turn on sduden death', baseSnap, null);
      expect(rTypoToggle.text.includes('[[do:toggle:sudden_death]]')).toBe(true);

      // State-aware guard: turning off an already-OFF modifier should say no toggle needed
      const rAlreadyOff = offlineRespond('turn off sudden death', { ...baseSnap, activeModifierIds: [] }, null);
      expect(rAlreadyOff.text.includes('already OFF')).toBe(true);
      expect(rAlreadyOff.text.includes('[[do:toggle:sudden_death]]')).toBe(false);

      // Turning off an active modifier DOES emit the toggle
      const rTurnOffActive = offlineRespond('turn off sudden death', { ...baseSnap, activeModifierIds: ['sudden_death'], activeModifiers: ['Sudden Death'] }, null);
      expect(rTurnOffActive.text.includes('[[do:toggle:sudden_death]]')).toBe(true);

      // Provider, model & Coach handoff commands offline
      const rProv = offlineRespond('switch provider to google', baseSnap, null);
      expect(rProv.text.includes('[[do:set_provider:google]]')).toBe(true);

      const rMod = offlineRespond('use llama 3.3 70b', baseSnap, null);
      expect(rMod.text.includes('[[do:set_model:llama-3.3-70b-versatile]]')).toBe(true);

      const rWake = offlineRespond('switch to aru coach', baseSnap, null);
      expect(rWake.text.includes('[[do:wake_aru:]]')).toBe(true);

      // Comparison synthesizer offline
      const rComp = offlineRespond('compare sudden death vs overclocked', baseSnap, null);
      expect(rComp.text.includes('Modifier Comparison')).toBe(true);
      expect(rComp.text.includes('[[do:toggle:sudden_death]]')).toBe(true);
      expect(rComp.text.includes('[[do:toggle:overclocked]]')).toBe(true);

      const rProvComp = offlineRespond('compare groq vs gemini nano vs offline', baseSnap, null);
      expect(rProvComp.text.includes('Engine & Provider Comparison')).toBe(true);

      // Personalized offline performance diagnosis using live telemetry
      const diagSnap = {
        ...baseSnap,
        tests: 12,
        bestWpm: 94,
        avgWpm: 78,
        wpmTrend: 4,
        recentWpm: 80,
        recentAcc: 89,
        weakKeys: [{ key: 'E', errorRate: 0.16 }],
        dueWordsCount: 3,
        topWeakWords: ['receive', 'algorithm'],
        activeModifierIds: ['overclocked'],
        activeModifiers: ['Overclocked'],
      };
      const rCoach = offlineRespond('why did my accuarcy drop and how do i push cpi?', diagSnap, null);
      expect(rCoach.topic).toBe('stats');
      expect(rCoach.text.includes('89%')).toBe(true);
      expect(rCoach.text.includes('[[do:toggle:overclocked]]')).toBe(true);
      expect(rCoach.text.includes('3 due word(s)')).toBe(true);
    });
  });
}
