import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { Send, Bot, RotateCcw, AlertTriangle, Square, Copy, Check, Zap } from 'lucide-react';
import { ChatMarkdown } from '@/components/ChatMarkdown';
import {
  AIError,
  chatCompletion,
  detectProvider,
  isLikelyApiKey,
  normalizeBaseUrl,
  PROVIDER_PRESETS,
  saveStoredAIKey,
  stripReasoningTags,
} from '@/lib/aiClient';
import {
  buildTechnicianMessages,
  offlineRespond,
  parseActions,
  readTechSnapshot,
  shouldEscalateToLLM,
  suggestStarters,
  type ActionId,
  type TechAction,
  type TechAiState,
} from '@/lib/technicianBrain';

type Role = 'user' | 'assistant';

interface Message {
  id: string;
  role: Role;
  content: string;
  /** Locally-generated failure notice — shown, never replayed to the model. */
  isError?: boolean;
}

/** Actions the Technician can offer. Anything the host doesn't wire up is
 *  silently dropped from its reply, so the chat never dangles a dead button. */
export interface TechnicianCapabilities {
  openTab?: (tab: string) => void;
  setProvider?: (providerId: string) => void;
  setModel?: (model: string) => void;
  testConnection?: () => void;
  fixUrl?: () => void;
  resetUsage?: () => void;
  toggleModifier?: (id: string) => void;
}

interface SupportTechnicianProps {
  /** Live Smart Engine form state — includes edits not yet in localStorage. */
  ai?: Partial<TechAiState>;
  /** Which gameplay modifiers are currently on, keyed by action id. */
  modifiers?: Record<string, boolean>;
  capabilities?: TechnicianCapabilities;
  embedded?: boolean;
  onWakeAru?: () => void;
  initialQuery?: string | null;
  onQuerySent?: () => void;
  onClearRegister?: (fn: (() => void) | null) => void;
}

/** Key-console destinations for `open_console`. An explicit allowlist rather
 *  than a lookup over PROVIDER_PRESETS, so a bogus argument from the model can
 *  never open an arbitrary URL. */
const CONSOLE_URLS: Record<string, string> = {
  groq: 'https://console.groq.com/keys',
  openrouter: 'https://openrouter.ai/keys',
  google: 'https://aistudio.google.com/app/apikey',
  kimi: 'https://platform.moonshot.cn/console/api-keys',
  openai: 'https://platform.openai.com/api-keys',
};

const HISTORY_KEY = 'typenova_tech_history';
const MAX_STORED = 40;

const GREETING = "Look, rookie, I don't have all day. What's broke? Need an API key? Don't know what a Ghost Pacer is? Ask away so I can get back to checking the engine.";


let idCounter = 0;
function newId(): string {
  idCounter += 1;
  return `tech-${Date.now().toString(36)}-${idCounter}`;
}

function greetingMessage(): Message {
  return { id: newId(), role: 'assistant', content: GREETING };
}

function loadHistory(): Message[] {
  try {
    const raw = localStorage.getItem(HISTORY_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length) {
        const valid = parsed
          .filter((m: StoredRawMessage) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .slice(-MAX_STORED);
        if (valid.length) return valid as Message[];
      }
    }
  } catch {
    /* corrupt transcript isn't worth crashing the settings modal over */
  }
  return [greetingMessage()];
}

interface StoredRawMessage {
  role?: unknown;
  content?: unknown;
}

export function SupportTechnician({ ai, modifiers, capabilities, embedded, onWakeAru, initialQuery, onQuerySent, onClearRegister }: SupportTechnicianProps) {
  const [messages, setMessages] = useState<Message[]>(loadHistory);
  const [input, setInput] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [ranAction, setRanAction] = useState<string | null>(null);
  const [lastTopic, setLastTopic] = useState<string | null>(null);

  const listRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const typingIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const messagesRef = useRef(messages);
  const stickToBottom = useRef(true);
  const ranActionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wakeAruTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Persist across the settings modal being closed and reopened.
  useEffect(() => {
    messagesRef.current = messages;
    if (!isTyping) {
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(messages.slice(-MAX_STORED)));
      } catch {
        /* quota — the transcript is disposable */
      }
    }
  }, [messages, isTyping]);

  const handleScroll = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  }, []);

  useEffect(() => {
    if (stickToBottom.current) bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isTyping]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (typingIntervalRef.current) clearInterval(typingIntervalRef.current);
      if (ranActionTimeoutRef.current) clearTimeout(ranActionTimeoutRef.current);
      if (wakeAruTimeoutRef.current) clearTimeout(wakeAruTimeoutRef.current);
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
      try {
        localStorage.setItem(HISTORY_KEY, JSON.stringify(messagesRef.current.slice(-MAX_STORED)));
      } catch {
        /* ignore */
      }
    };
  }, []);

  // Rebuilt per send, not per render — it reads localStorage and the heatmap.
  const snapshotInputs = useRef({ ai, modifiers });
  const latestRef = useRef({ lastTopic, capabilities, onWakeAru });
  useEffect(() => {
    snapshotInputs.current = { ai, modifiers };
    latestRef.current = { lastTopic, capabilities, onWakeAru };
  });

  const liveSnapshot = useMemo(() => readTechSnapshot(ai, modifiers), [ai, modifiers]);

  // Suggestions are drawn from what's actually wrong with this install, so they
  // are built fresh.
  const starters = useMemo(() => suggestStarters(liveSnapshot), [liveSnapshot]);

  const engineModeBadge = useMemo(() => {
    if (!liveSnapshot.hasKey && liveSnapshot.nativeAiAvailable) {
      return { label: 'HYBRID • GEMINI NANO', tone: 'text-cyan-300 border-cyan-500/30 bg-cyan-500/10' };
    }
    if (!liveSnapshot.hasKey) {
      return { label: 'LOCAL ENGINE', tone: 'text-amber-300/80 border-amber-500/20 bg-amber-500/5' };
    }
    if (liveSnapshot.connectionStatus === 'error' || liveSnapshot.urlLooksWrong || liveSnapshot.keyProviderMismatch) {
      return { label: 'DIAGNOSTIC • CHECK CONFIG', tone: 'text-rose-300 border-rose-500/30 bg-rose-500/10' };
    }
    return {
      label: `HYBRID • ${liveSnapshot.providerLabel.toUpperCase()}`,
      tone: 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10',
    };
  }, [liveSnapshot]);

  const showStarters = !isTyping && messages.length <= 1;

  const supportedActionIds = useMemo<ActionId[]>(() => {
    const ids: ActionId[] = ['open_console'];
    if (capabilities?.openTab) ids.push('open_tab');
    if (capabilities?.setProvider) ids.push('set_provider');
    if (capabilities?.setModel) ids.push('set_model');
    if (capabilities?.testConnection) ids.push('test_connection');
    if (capabilities?.fixUrl) ids.push('fix_url');
    if (capabilities?.resetUsage) ids.push('reset_usage');
    if (capabilities?.toggleModifier) ids.push('toggle');
    if (onWakeAru) ids.push('wake_aru');
    return ids;
  }, [capabilities, onWakeAru]);

  const executeAction = useCallback((action: TechAction) => {
    if (action.id === 'wake_aru') {
      onWakeAru?.();
    } else if (action.id === 'open_console') {
      const url = CONSOLE_URLS[action.arg];
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    } else if (capabilities) {
      switch (action.id) {
        case 'open_tab': capabilities.openTab?.(action.arg); break;
        case 'set_provider': capabilities.setProvider?.(action.arg); break;
        case 'set_model': capabilities.setModel?.(action.arg); break;
        case 'test_connection': capabilities.testConnection?.(); break;
        case 'fix_url': capabilities.fixUrl?.(); break;
        case 'reset_usage': capabilities.resetUsage?.(); break;
        case 'toggle': capabilities.toggleModifier?.(action.arg); break;
      }
    } else {
      return;
    }

    const token = `${action.id}:${action.arg}`;
    setRanAction(token);
    if (ranActionTimeoutRef.current) clearTimeout(ranActionTimeoutRef.current);
    ranActionTimeoutRef.current = setTimeout(() => setRanAction(current => (current === token ? null : current)), 2000);
  }, [capabilities, onWakeAru]);

  /** Drop actions this host can't perform so the model can't promise vapour. */
  const supported = useCallback((action: TechAction): boolean => {
    const caps = capabilities;
    switch (action.id) {
      case 'open_tab': return !!caps?.openTab;
      case 'set_provider': return !!caps?.setProvider;
      case 'set_model': return !!caps?.setModel;
      case 'test_connection': return !!caps?.testConnection;
      case 'fix_url': return !!caps?.fixUrl;
      case 'reset_usage': return !!caps?.resetUsage;
      case 'toggle': return !!caps?.toggleModifier;
      case 'wake_aru': return !!onWakeAru;
      case 'open_console': return !!CONSOLE_URLS[action.arg];
      default: return false;
    }
  }, [capabilities, onWakeAru]);

  const send = useCallback(async (rawText: string, opts: { replaceLast?: boolean } = {}) => {
    const text = rawText.trim();
    if (!text || isTyping) return;

    abortRef.current?.abort();

    // LOCAL INTERCEPTOR: If the user pasted an API key, we hijack the chat locally
    // to prevent the key from being sent to the LLM cloud proxy.
    const { capabilities: liveCapabilities, onWakeAru: liveOnWakeAru, lastTopic: liveLastTopic } = latestRef.current;
    if (isLikelyApiKey(text) && liveCapabilities?.setProvider && !opts.replaceLast) {
      const replyId = newId();
      const withUser: Message[] = [...messagesRef.current, { id: newId(), role: 'user', content: "[[ API KEY ENCRYPTED ]]" }];

      setMessages([...withUser, { id: replyId, role: 'assistant', content: '' }]);
      setInput('');
      setIsTyping(true);
      stickToBottom.current = true;

      const detected = detectProvider(text);
      const providerId = detected?.id || 'groq';
      const fallbackUrl = PROVIDER_PRESETS.find(p => p.id === 'groq')?.url || 'https://api.groq.com/openai/v1';
      const baseUrl = normalizeBaseUrl(detected?.url || fallbackUrl);

      let responseText = "Got it. Saving and testing this key now...\n\nConnection ready. Aru is active.";
      let isValid = true;

      if (text.length < 20) {
        isValid = false;
        responseText = "That doesn't look like a full key, rookie. API keys are usually 40+ characters. Make sure you copied the whole thing.";
      } else {
        try {
          const res = await fetch(`${baseUrl}/models`, {
            headers: { Authorization: `Bearer ${text}` },
          });
          if (!res.ok) {
            isValid = false;
            if (res.status === 401 || res.status === 403) {
              responseText = `That key got rejected, rookie. Either it's expired, you didn't copy the whole thing, or it's been revoked. Go back and generate a fresh one.${CONSOLE_URLS[providerId] ? `\n\n[[do:open_console:${providerId}]]` : ''}`;
            } else if (res.status === 404) {
              responseText = "Key connected but the models endpoint returned 404. Head to Settings to verify your Base URL and model.\n\n[[do:open_tab:ai]]";
            } else {
              responseText = `Provider returned HTTP ${res.status}. Double-check your key or try again.\n\n[[do:open_tab:ai]]`;
            }
          }
        } catch {
          isValid = false;
          responseText = "Can't reach the provider, rookie. Check your internet connection. If it persists, try a different provider.";
        }
      }

      if (isValid) {
        liveCapabilities.setProvider(providerId);
        saveStoredAIKey(text);
      }

      let i = 0;
      if (typingIntervalRef.current) clearInterval(typingIntervalRef.current);
      const interval = setInterval(() => {
        if (i < responseText.length) {
          const chunk = responseText.slice(i, i + 4);
          setMessages(prev => prev.map(m => (m.id === replyId ? { ...m, content: m.content + chunk } : m)));
          i += 4;
        } else {
          clearInterval(interval);
          if (typingIntervalRef.current === interval) typingIntervalRef.current = null;
          setIsTyping(false);
          if (isValid && liveOnWakeAru) {
            if (wakeAruTimeoutRef.current) clearTimeout(wakeAruTimeoutRef.current);
            wakeAruTimeoutRef.current = setTimeout(liveOnWakeAru, 1200);
          }
        }
      }, 25);
      typingIntervalRef.current = interval;
      return;
    }

    // On a regenerate, peel the trailing assistant turn(s) back off so the same
    // question gets asked again rather than answered twice.
    let baseHistory = messagesRef.current;
    if (opts.replaceLast) {
      while (baseHistory.length && baseHistory[baseHistory.length - 1].role === 'assistant') {
        baseHistory = baseHistory.slice(0, -1);
      }
    }

    const replyId = newId();
    const withUser: Message[] = opts.replaceLast
      ? baseHistory
      : [...baseHistory, { id: newId(), role: 'user', content: text }];

    setMessages([...withUser, { id: replyId, role: 'assistant', content: '' }]);
    setInput('');
    setIsTyping(true);
    stickToBottom.current = true;

    const { ai: liveAi, modifiers: liveModifiers } = snapshotInputs.current;
    const snapshot = readTechSnapshot(liveAi, liveModifiers);
    const localResult = offlineRespond(text, snapshot, liveLastTopic);

    if (localResult.topic) {
      setLastTopic(localResult.topic);
    }

    const controller = new AbortController();
    abortRef.current = controller;

    // Stream via Cloud BYOK / Chrome Gemini Nano when configured & healthy and
    // the query warrants deeper reasoning beyond deterministic local rules.
    if (shouldEscalateToLLM(text, snapshot, localResult)) {
      let rawStream = '';
      try {
        const llmMessages = buildTechnicianMessages(text, baseHistory, snapshot, supportedActionIds);
        const result = await chatCompletion(llmMessages, {
          signal: controller.signal,
          temperature: 0.45,
          maxTokens: 650,
          onDelta: (chunk) => {
            if (controller.signal.aborted) return;
            rawStream += chunk;
            const cleaned = stripReasoningTags(rawStream);
            setMessages(prev => prev.map(m => (m.id === replyId ? { ...m, content: cleaned } : m)));
          },
        });
        if (controller.signal.aborted) return;
        const finalText = stripReasoningTags(result.text || rawStream).trim() || localResult.text;
        setMessages(prev => prev.map(m => (m.id === replyId ? { ...m, content: finalText } : m)));
        if (abortRef.current === controller) abortRef.current = null;
        setIsTyping(false);
        inputRef.current?.focus();
        return;
      } catch (err) {
        if (controller.signal.aborted || (err as { name?: string })?.name === 'AbortError') {
          if (abortRef.current === controller) abortRef.current = null;
          setIsTyping(false);
          inputRef.current?.focus();
          return;
        }
        const isAuthFail = err instanceof AIError && (err.status === 401 || err.status === 403);
        const fallbackNote = isAuthFail
          ? `\n\n*(Cloud key rejected HTTP ${err.status} — answered locally. Check Smart Engine settings.)*\n[[do:open_tab:ai]] [[do:test_connection:]]`
          : `\n\n*(Cloud link unavailable — answered via local engine.)*`;
        const fallbackText = `${localResult.text}${fallbackNote}`;
        setMessages(prev => prev.map(m => (m.id === replyId ? { ...m, content: fallbackText } : m)));
        if (abortRef.current === controller) abortRef.current = null;
        setIsTyping(false);
        inputRef.current?.focus();
        return;
      }
    }

    const responseText = localResult.text;

    // Simulate typing character by character for instant local replies
    let i = 0;
    const CHUNKS = 4;

    if (typingIntervalRef.current) clearInterval(typingIntervalRef.current);
    const interval = setInterval(() => {
      if (controller.signal.aborted) {
        clearInterval(interval);
        if (typingIntervalRef.current === interval) typingIntervalRef.current = null;
        return;
      }

      if (i < responseText.length) {
        const chunk = responseText.slice(i, i + CHUNKS);
        setMessages(prev => prev.map(m => (m.id === replyId ? { ...m, content: m.content + chunk } : m)));
        i += CHUNKS;
      } else {
        clearInterval(interval);
        if (typingIntervalRef.current === interval) typingIntervalRef.current = null;
        if (abortRef.current === controller) abortRef.current = null;
        setIsTyping(false);
        inputRef.current?.focus();
      }
    }, 15);
    typingIntervalRef.current = interval;
  }, [isTyping, supportedActionIds]);

  const regenerate = useCallback(() => {
    const lastUser = [...messagesRef.current].reverse().find(m => m.role === 'user');
    if (lastUser) send(lastUser.content, { replaceLast: true });
  }, [send]);

  useEffect(() => {
    if (initialQuery) {
      send(initialQuery);
      if (onQuerySent) onQuerySent();
    }
  }, [initialQuery, send, onQuerySent]);

  const clearChat = useCallback(() => {
    abortRef.current?.abort();
    if (typingIntervalRef.current) {
      clearInterval(typingIntervalRef.current);
      typingIntervalRef.current = null;
    }
    setIsTyping(false);
    setLastTopic(null);
    setMessages([greetingMessage()]);
  }, []);

  useEffect(() => {
    if (!onClearRegister) return;
    onClearRegister(clearChat);
    return () => {
      onClearRegister(null);
    };
  }, [onClearRegister, clearChat]);

  const copyMessage = useCallback(async (msg: Message) => {
    try {
      await navigator.clipboard.writeText(msg.content);
      setCopiedId(msg.id);
      if (copyTimeoutRef.current) clearTimeout(copyTimeoutRef.current);
      copyTimeoutRef.current = setTimeout(() => setCopiedId(id => (id === msg.id ? null : id)), 1500);
    } catch {
      /* clipboard blocked — nothing useful to say about it here */
    }
  }, []);

  const canRegenerate = !isTyping && messages.some(m => m.role === 'user');

  return (
    <div
      data-keyboard-isolated
      className={embedded ? "flex flex-col h-full w-full" : "border border-amber-500/20 rounded-2xl bg-zinc-950/80 overflow-hidden flex flex-col h-full"}
    >
      {/* Header */}
      {!embedded && (
        <div className="bg-amber-500/10 border-b border-amber-500/20 px-4 py-3 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-full bg-amber-500/20 flex items-center justify-center border border-amber-500/30 text-amber-400">
              <AlertTriangle size={16} />
            </div>
            <div>
              <h4 className="text-sm font-black text-amber-400 uppercase tracking-widest leading-none mb-1">
                Dumb Technician
              </h4>
              <p className="text-[10px] text-amber-400/50 uppercase tracking-wider font-mono">
                Local Diagnostics &amp; Setup Assistant
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {canRegenerate && (
              <button
                onClick={regenerate}
                className="p-2 text-zinc-500 hover:text-amber-400 hover:bg-amber-400/10 rounded-lg transition-colors"
                title="Ask that again"
                aria-label="Regenerate last reply"
              >
                <Zap size={15} />
              </button>
            )}
            <button
              onClick={clearChat}
              className="p-2 text-zinc-500 hover:text-amber-400 hover:bg-amber-400/10 rounded-lg transition-colors"
              title="Reset Console"
              aria-label="Reset console"
            >
              <RotateCcw size={16} />
            </button>
          </div>
        </div>
      )}

      {/* Chat History */}
      <div
        ref={listRef}
        onScroll={handleScroll}
        role="log"
        aria-live="polite"
        className="flex-1 overflow-y-auto p-4 space-y-4 font-mono text-sm custom-scrollbar"
      >
        {messages.map(msg => {
          const isUser = msg.role === 'user';
          const { body, actions } = isUser || msg.isError
            ? { body: msg.content, actions: [] as TechAction[] }
            : parseActions(msg.content);
          const runnable = actions.filter(supported);
          // Nothing has streamed in yet. A reply that turns out to be nothing
          // BUT a directive is not pending — it just has no prose, so it skips
          // the bubble and shows its buttons alone.
          const isPending = !isUser && !msg.isError && msg.content.trim() === '';

          return (
            <div key={msg.id} className={`group flex gap-3 max-w-[85%] ${isUser ? 'ml-auto flex-row-reverse' : ''}`}>
              {!isUser && (
                <div className="w-6 h-6 shrink-0 rounded bg-amber-500/20 border border-amber-500/30 flex items-center justify-center text-amber-500 mt-1">
                  <Bot size={14} />
                </div>
              )}

              <div className="flex flex-col gap-2 min-w-0">
                {(isPending || body) && (
                  <div
                    className={`p-3 rounded-xl ${
                      msg.isError
                        ? 'bg-red-950/50 border border-red-500/30 text-red-400'
                        : isUser
                          ? 'bg-amber-500/20 border border-amber-500/30 text-amber-100'
                          : 'bg-zinc-900 border border-amber-500/20 text-zinc-300'
                    }`}
                  >
                    {msg.isError || isUser ? (
                      <span className="whitespace-pre-wrap">{msg.content}</span>
                    ) : isPending ? (
                      <span className="opacity-50 animate-pulse">Typing...</span>
                    ) : (
                      <ChatMarkdown content={body} />
                    )}
                  </div>
                )}

                {/* Directives the model emitted, as buttons the user presses */}
                {runnable.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {runnable.map(action => {
                      const token = `${action.id}:${action.arg}`;
                      const done = ranAction === token;
                      return (
                        <button
                          key={token}
                          onClick={() => executeAction(action)}
                          className={`px-3 py-1.5 rounded-lg border text-[10px] font-black uppercase tracking-widest transition-colors flex items-center gap-1.5 ${
                            done
                              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                              : 'bg-amber-500/10 hover:bg-amber-500/20 border-amber-500/30 text-amber-300'
                          }`}
                        >
                          {done ? <Check size={11} /> : <Zap size={11} />}
                          {done ? 'Done' : action.label}
                        </button>
                      );
                    })}
                  </div>
                )}

                {!isUser && !msg.isError && body && (
                  <button
                    onClick={() => copyMessage(msg)}
                    aria-label="Copy message"
                    className="self-start px-1 text-[10px] font-bold uppercase tracking-wider text-zinc-600 hover:text-zinc-300 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity flex items-center gap-1"
                  >
                    {copiedId === msg.id ? <Check size={10} /> : <Copy size={10} />}
                    {copiedId === msg.id ? 'Copied' : 'Copy'}
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {showStarters && (
          <div className="flex flex-wrap gap-2 mt-4 ml-9">
            {starters.map(starter => (
              <button
                key={starter}
                onClick={() => send(starter)}
                className="px-3 py-1.5 bg-amber-500/5 hover:bg-amber-500/10 border border-amber-500/20 text-amber-300/80 rounded-full text-[10px] transition-colors"
              >
                {starter}
              </button>
            ))}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Engine Status Strip */}
      <div className="px-3 py-1 bg-black/50 border-t border-white/5 flex items-center justify-between gap-2 text-[10px] font-mono shrink-0">
        <span className={`px-2 py-0.5 rounded border font-bold tracking-wider uppercase ${engineModeBadge.tone}`}>
          {engineModeBadge.label}
        </span>
        <span className="text-zinc-500 truncate">
          {liveSnapshot.hasKey || liveSnapshot.nativeAiAvailable
            ? 'Hybrid RAG + Local Diagnostics · prefix /local or /ai'
            : 'Scored Local NLU · paste an API key anytime'}
        </span>
      </div>

      {/* Input */}
      <form
        onSubmit={e => {
          e.preventDefault();
          send(input);
        }}
        className={`bg-zinc-950/80 border-t border-amber-500/20 flex gap-2 shrink-0 ${embedded ? 'p-1' : 'p-3 bg-zinc-900/50'}`}
      >
        <div className={`flex-1 flex items-center bg-black/60 border border-amber-500/30 text-amber-500 focus-within:border-amber-400 focus-within:bg-black/80 transition-all font-mono text-sm ${embedded ? 'rounded-lg px-3 py-1' : 'rounded-xl px-4 py-2'}`}>
          <span className="opacity-50 select-none mr-2 font-black tracking-widest text-[10px]">tech@local:~#</span>
          <input
            ref={inputRef}
            type="text"
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder={
              liveSnapshot.hasKey || liveSnapshot.nativeAiAvailable
                ? 'Ask diagnostics, toggle modifiers, or compare modes...'
                : 'Paste your API key here, or ask me anything...'
            }
            aria-label="Message the Technician"
            className="flex-1 bg-transparent text-zinc-200 placeholder:text-amber-500/30 focus:outline-none"
          />
        </div>
        {isTyping ? (
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            aria-label="Stop generating"
            title="Stop generating"
            className={`bg-red-500/20 hover:bg-red-500/30 text-red-400 transition-colors flex items-center justify-center ${embedded ? 'p-2 rounded-lg' : 'p-3 rounded-xl'}`}
          >
            <Square size={embedded ? 14 : 16} fill="currentColor" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!input.trim()}
            aria-label="Send message"
            className={`bg-amber-500/20 hover:bg-amber-500 hover:text-black text-amber-500 transition-all disabled:opacity-30 disabled:cursor-not-allowed flex items-center justify-center ${embedded ? 'p-2 rounded-lg' : 'p-3 rounded-xl'}`}
          >
            <Send size={embedded ? 14 : 18} />
          </button>
        )}
      </form>
    </div>
  );
}
