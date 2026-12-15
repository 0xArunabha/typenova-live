import { useState, useEffect, useRef, useCallback, useContext } from 'react';
import {
  AI_KEYS,
  PROVIDER_PRESETS,
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  getAruPersona,
  setAruPersona as saveAruPersona,
  getAruDebriefPolicy,
  setAruDebriefPolicy as saveAruDebriefPolicy,
  getEngineTierStatus,
  chatCompletion,
  getKeyPersistence,
  setKeyPersistence as saveKeyPersistence,
  getStoredAIKey,
  saveStoredAIKey,
  saveStoredBaseUrl,
  saveStoredModel,
  clearAllAIData,
  redactApiKey,
  normalizeBaseUrl,
  providerForUrl,
  detectProvider,
  stripReasoningTags,
  readUsage,
  resetUsageData,
  type KeyPersistence,
  type AruPersona,
  type DebriefPolicy,
  type EngineTierStatus,
  type UsageSnapshot,
} from '@/lib/aiClient';
import { SmartEngineContext } from '@/context/SmartEngineContext';

export interface TestConnectionResult {
  ok: boolean;
  error?: string;
  modelCount: number;
  latencyMs: number | null;
}

export interface SmartEngineConfig {
  byokKey: string;
  setByokKey: React.Dispatch<React.SetStateAction<string>>;
  byokUrl: string;
  setByokUrl: React.Dispatch<React.SetStateAction<string>>;
  byokModel: string;
  setByokModel: React.Dispatch<React.SetStateAction<string>>;
  selectedProvider: string;
  setSelectedProvider: React.Dispatch<React.SetStateAction<string>>;
  isAmbiguousSk: boolean;
  setIsAmbiguousSk: React.Dispatch<React.SetStateAction<boolean>>;
  showGlow: boolean;
  setShowGlow: React.Dispatch<React.SetStateAction<boolean>>;
  connectionStatus: 'idle' | 'testing' | 'success' | 'error';
  connectionError: string;
  availableModels: string[];
  workingModels: string[];
  latencyMs: number | null;
  isAutoFetching: boolean;
  persona: AruPersona;
  setPersona: (p: AruPersona) => void;
  debriefPolicy: DebriefPolicy;
  setDebriefPolicy: (p: DebriefPolicy) => void;
  engineTier: EngineTierStatus;
  keyPersistence: KeyPersistence;
  setKeyPersistence: (mode: KeyPersistence) => void;
  usage: UsageSnapshot;
  resetUsage: () => void;
  clearKeyAndHistory: () => void;
  testConnection: (keyToUse?: string, urlToUse?: string) => Promise<TestConnectionResult>;
  triggerAruPing: () => Promise<{ success: boolean; latency: number; reply: string }>;
  handleProviderSelect: (id: string) => void;
  handleKeyChange: (val: string) => void;
  handleModelChange: (val: string) => void;
  handleUrlChange: (val: string) => void;
}

const PREFERRED_CHAT_MODELS = [
  'groq/compound-mini',
  'groq/compound',
  'qwen/qwen3.8-27b',
  'qwen/qwen3.6-27b',
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'allam-2-7b',
  'gemini-2.5-flash',
  'models/gemini-2.5-flash',
  'gemini-2.0-flash',
  'models/gemini-2.0-flash',
  'gpt-4o-mini',
];

const NON_CHAT_MODEL_PATTERNS = [
  'prompt-guard',
  'safeguard',
  'whisper',
  'embedding',
  'tts',
  'dall-e',
  'sora',
  'imagen',
  'veo',
  'aqa',
  'moderation',
  'babbage',
  'davinci',
];

export function useSmartEngineConfigCore(): SmartEngineConfig {
  const [byokKey, setByokKey] = useState(() => getStoredAIKey());
  const [keyPersistence, setKeyPersistenceState] = useState<KeyPersistence>(() => getKeyPersistence());
  const [byokUrl, setByokUrl] = useState(() => localStorage.getItem(AI_KEYS.byokUrl) || DEFAULT_BASE_URL);
  const [byokModel, setByokModel] = useState(() => localStorage.getItem(AI_KEYS.byokModel) || DEFAULT_MODEL);

  const [selectedProvider, setSelectedProvider] = useState(() => {
    const savedUrl = localStorage.getItem(AI_KEYS.byokUrl) || DEFAULT_BASE_URL;
    const preset = providerForUrl(savedUrl);
    return preset ? preset.id : 'custom';
  });

  const [isAmbiguousSk, setIsAmbiguousSk] = useState(false);
  const [showGlow, setShowGlow] = useState(false);

  const [connectionStatus, setConnectionStatus] = useState<'idle' | 'testing' | 'success' | 'error'>('idle');
  const [connectionError, setConnectionError] = useState('');
  const [availableModels, setAvailableModels] = useState<string[]>([]);
  const [workingModels, setWorkingModels] = useState<string[]>(() => {
    try {
      return JSON.parse(localStorage.getItem(AI_KEYS.workingModels) || '[]');
    } catch {
      return [];
    }
  });
  const [usage, setUsage] = useState<UsageSnapshot>(() => readUsage());
  const glowTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (glowTimeoutRef.current) clearTimeout(glowTimeoutRef.current);
    };
  }, []);

  const [persona, setPersonaState] = useState<AruPersona>(() => getAruPersona());
  const [debriefPolicy, setDebriefPolicyState] = useState<DebriefPolicy>(() => getAruDebriefPolicy());
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [isAutoFetching, setIsAutoFetching] = useState(false);

  const byokKeyRef = useRef(byokKey);
  const byokUrlRef = useRef(byokUrl);
  const byokModelRef = useRef(byokModel);
  useEffect(() => {
    byokKeyRef.current = byokKey;
    byokUrlRef.current = byokUrl;
    byokModelRef.current = byokModel;
  }, [byokKey, byokUrl, byokModel]);

  useEffect(() => {
    const handleSync = () => {
      const nextKey = getStoredAIKey();
      setByokKey(nextKey);
      setKeyPersistenceState(getKeyPersistence());
      const savedUrl = localStorage.getItem(AI_KEYS.byokUrl) || DEFAULT_BASE_URL;
      setByokUrl(savedUrl);
      const preset = providerForUrl(savedUrl);
      setSelectedProvider(preset ? preset.id : 'custom');
      const savedModel = localStorage.getItem(AI_KEYS.byokModel) || DEFAULT_MODEL;
      setByokModel(savedModel);
      setPersonaState(getAruPersona());
      setDebriefPolicyState(getAruDebriefPolicy());
      setUsage(readUsage());
      if (!nextKey.trim()) {
        setConnectionStatus('idle');
        setConnectionError('');
        setAvailableModels([]);
      }
      try {
        setWorkingModels(JSON.parse(localStorage.getItem(AI_KEYS.workingModels) || '[]'));
      } catch {
        setWorkingModels([]);
      }
    };

    const handleUsage = () => setUsage(readUsage());
    const interval = setInterval(() => setUsage(readUsage()), 5000);

    window.addEventListener('storage', handleSync);
    window.addEventListener('typenova_ai_sync', handleSync);
    window.addEventListener('typenova:usage', handleUsage);
    return () => {
      clearInterval(interval);
      window.removeEventListener('storage', handleSync);
      window.removeEventListener('typenova_ai_sync', handleSync);
      window.removeEventListener('typenova:usage', handleUsage);
    };
  }, []);

  const setPersona = useCallback((p: AruPersona) => {
    setPersonaState(p);
    saveAruPersona(p);
  }, []);

  const setDebriefPolicy = useCallback((p: DebriefPolicy) => {
    setDebriefPolicyState(p);
    saveAruDebriefPolicy(p);
  }, []);

  const engineTier = getEngineTierStatus();

  const probeIdRef = useRef(0);

  const testConnection = useCallback(async (
    keyToUse = byokKeyRef.current,
    urlToUse = byokUrlRef.current,
  ): Promise<TestConnectionResult> => {
    const trimmedKey = (keyToUse || '').trim();
    if (!trimmedKey) {
      setConnectionStatus('idle');
      setConnectionError('');
      setAvailableModels([]);
      setIsAutoFetching(false);
      return { ok: false, error: 'Missing API key', modelCount: 0, latencyMs: null };
    }

    const probeId = ++probeIdRef.current;
    setConnectionStatus('testing');
    setIsAutoFetching(true);
    setConnectionError('');
    const startTime = performance.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);

    try {
      const baseUrl = normalizeBaseUrl(urlToUse);
      if (!baseUrl || !/^https?:\/\//i.test(baseUrl)) {
        throw new Error('Base URL must start with http:// or https://');
      }
      const endpoint = `${baseUrl}/models`;

      const response = await fetch(endpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${trimmedKey}`,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
      });

      if (probeId !== probeIdRef.current) {
        return { ok: false, error: 'Superseded', modelCount: 0, latencyMs: null };
      }

      const elapsed = Math.round(performance.now() - startTime);
      setLatencyMs(elapsed);

      if (!response.ok) {
        let errData = `HTTP ${response.status}`;
        try {
          const errObj = await response.json() as { error?: { message?: string } | string };
          errData = (typeof errObj?.error === 'string' ? errObj.error : errObj?.error?.message) || errData;
        } catch {
          errData = `HTTP ${response.status}`;
        }
        if (trimmedKey.length >= 8 && errData.includes(trimmedKey)) {
          errData = errData.replaceAll(trimmedKey, redactApiKey(trimmedKey));
        }
        throw new Error(errData);
      }

      const data = await response.json() as { data?: Array<{ id?: unknown }> };
      if (probeId !== probeIdRef.current) {
        return { ok: false, error: 'Superseded', modelCount: 0, latencyMs: elapsed };
      }

      if (data && Array.isArray(data.data)) {
        const rawModels: string[] = data.data
          .map((m) => (typeof m?.id === 'string' ? m.id : ''))
          .filter(Boolean);

        const chatModels = rawModels.filter((m) => {
          const lower = m.toLowerCase();
          return !NON_CHAT_MODEL_PATTERNS.some((pat) => lower.includes(pat));
        });
        const models = chatModels.length > 0 ? chatModels : rawModels;

        let working: string[] = [];
        try {
          working = JSON.parse(localStorage.getItem(AI_KEYS.workingModels) || '[]');
          setWorkingModels(working);
        } catch { /* ignore */ }

        models.sort((a, b) => {
          const aPref = PREFERRED_CHAT_MODELS.indexOf(a);
          const bPref = PREFERRED_CHAT_MODELS.indexOf(b);
          if (aPref !== -1 && bPref !== -1) return aPref - bPref;
          if (aPref !== -1) return -1;
          if (bPref !== -1) return 1;

          const aIdx = working.indexOf(a);
          const bIdx = working.indexOf(b);
          if (aIdx !== -1 && bIdx !== -1) return aIdx - bIdx;
          if (aIdx !== -1) return -1;
          if (bIdx !== -1) return 1;
          return a.localeCompare(b);
        });

        setAvailableModels(models);
        setConnectionStatus('success');

        const currentModel = localStorage.getItem(AI_KEYS.byokModel) || byokModelRef.current;
        const hasMatch =
          Boolean(currentModel) &&
          (models.includes(currentModel) || models.includes(`models/${currentModel}`));

        if (!hasMatch && models.length > 0) {
          const bestModel = models[0] || DEFAULT_MODEL;
          setByokModel(bestModel);
          saveStoredModel(bestModel);
        }

        return { ok: true, modelCount: models.length, latencyMs: elapsed };
      }

      throw new Error('Invalid response format');
    } catch (err: unknown) {
      if (probeId !== probeIdRef.current) {
        return { ok: false, error: 'Superseded', modelCount: 0, latencyMs: null };
      }
      const isAbort = err instanceof Error && err.name === 'AbortError';
      const msg = isAbort
        ? 'Connection timed out (10s)'
        : err instanceof Error
          ? err.message
          : 'Connection failed';
      setConnectionStatus('error');
      setConnectionError(msg);
      return { ok: false, error: msg, modelCount: 0, latencyMs: null };
    } finally {
      clearTimeout(timeout);
      if (probeId === probeIdRef.current) {
        setIsAutoFetching(false);
      }
    }
  }, []);

  const triggerAruPing = useCallback(async () => {
    const start = performance.now();
    try {
      const res = await chatCompletion([
        { role: 'user', content: 'Say "Aru AI is online and ready!" in 6 words.' },
      ], { maxTokens: 120 });
      const lat = Math.round(performance.now() - start);
      const cleaned = stripReasoningTags(res.text);
      if (!cleaned) {
        return {
          success: false,
          latency: lat,
          reply: 'Model returned an empty reply (reasoning tokens may have consumed maxTokens).',
        };
      }
      setLatencyMs(lat);
      return { success: true, latency: lat, reply: cleaned };
    } catch (e: unknown) {
      const lat = Math.round(performance.now() - start);
      const msg = e instanceof Error ? e.message : 'Inference failed';
      return { success: false, latency: lat, reply: msg };
    }
  }, []);

  useEffect(() => {
    if (!byokKey.trim()) return;
    const timer = setTimeout(() => {
      void testConnection(byokKey, byokUrl);
    }, 450);
    return () => clearTimeout(timer);
  }, [byokKey, byokUrl, testConnection]);

  const handleProviderSelect = useCallback((id: string) => {
    setSelectedProvider(id);
    const preset = PROVIDER_PRESETS.find(p => p.id === id);
    if (preset && id !== 'custom') {
      const cleanUrl = normalizeBaseUrl(preset.url);
      setByokUrl(cleanUrl);
      saveStoredBaseUrl(cleanUrl);
      setByokModel(preset.model);
      saveStoredModel(preset.model);
    }
  }, []);

  const handleUrlChange = useCallback((val: string) => {
    setByokUrl(val);
    saveStoredBaseUrl(val);
    const preset = providerForUrl(val);
    setSelectedProvider(preset ? preset.id : 'custom');
  }, []);

  const handlePersistenceChange = useCallback((mode: KeyPersistence) => {
    setKeyPersistenceState(mode);
    saveKeyPersistence(mode);
  }, []);

  const resetUsage = useCallback(() => {
    resetUsageData();
    setUsage(readUsage());
  }, []);

  const clearKeyAndHistory = useCallback(() => {
    probeIdRef.current++;
    clearAllAIData();
    setByokKey('');
    setConnectionStatus('idle');
    setConnectionError('');
    setAvailableModels([]);
    setWorkingModels([]);
    setLatencyMs(null);
    setUsage(readUsage());
  }, []);

  const handleKeyChange = useCallback((val: string) => {
    setByokKey(val);
    saveStoredAIKey(val);

    if (!val.trim()) {
      probeIdRef.current++;
      setConnectionStatus('idle');
      setConnectionError('');
      setAvailableModels([]);
      setIsAmbiguousSk(false);
      return;
    }

    const detected = detectProvider(val);
    let newProviderId = selectedProvider;

    if (detected) {
      if (detected.id === 'openai' && (selectedProvider === 'kimi' || selectedProvider === 'minimax')) {
        setIsAmbiguousSk(false);
      } else {
        newProviderId = detected.id;
        setIsAmbiguousSk(detected.id === 'openai');
      }
    } else {
      setIsAmbiguousSk(false);
    }

    if (newProviderId !== selectedProvider) {
      handleProviderSelect(newProviderId);
      setShowGlow(true);
      if (glowTimeoutRef.current) clearTimeout(glowTimeoutRef.current);
      glowTimeoutRef.current = setTimeout(() => setShowGlow(false), 1500);
    }
  }, [selectedProvider, handleProviderSelect]);

  const handleModelChange = useCallback((val: string) => {
    setByokModel(val);
    saveStoredModel(val);
  }, []);

  return {
    byokKey,
    setByokKey,
    byokUrl,
    setByokUrl,
    byokModel,
    setByokModel,
    selectedProvider,
    setSelectedProvider,
    isAmbiguousSk,
    setIsAmbiguousSk,
    showGlow,
    setShowGlow,
    connectionStatus,
    connectionError,
    availableModels,
    workingModels,
    latencyMs,
    isAutoFetching,
    persona,
    setPersona,
    debriefPolicy,
    setDebriefPolicy,
    engineTier,
    keyPersistence,
    setKeyPersistence: handlePersistenceChange,
    usage,
    resetUsage,
    clearKeyAndHistory,
    testConnection,
    triggerAruPing,
    handleProviderSelect,
    handleKeyChange,
    handleModelChange,
    handleUrlChange,
  };
}

export function useSmartEngineConfig(): SmartEngineConfig {
  const ctx = useContext(SmartEngineContext);
  if (!ctx) {
    throw new Error('useSmartEngineConfig must be used inside SmartEngineProvider');
  }
  return ctx;
}
