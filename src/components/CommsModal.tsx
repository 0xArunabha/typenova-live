import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  X,
  Send,
  MessageSquare,
  Search,
  Swords,
  User,
} from 'lucide-react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { FriendData } from '@/hooks/useFriends';
import { useMessages, type UseMessagesReturn } from '@/hooks/useMessages';
import type { Theme } from '@/data/constants';

interface CommsModalProps {
  supabase: SupabaseClient | null;
  userId?: string;
  friends: FriendData[];
  onClose: () => void;
  theme?: Theme;
  comms?: UseMessagesReturn;
  onChallengeFriend?: (username: string) => void;
  onOpenProfile?: (username: string) => void;
}

/**
 * Play a synthetic cyber transmit chirp via Web Audio API.
 */
function playTransmitTone() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(1760, ctx.currentTime + 0.06);
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.06);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.06);
  } catch {
    // Autoplay or audio context guard
  }
}

/**
 * Format relative time for roster snippets.
 */
function formatRelativeTime(isoString: string): string {
  const now = Date.now();
  const time = new Date(isoString).getTime();
  const diff = Math.max(0, now - time);
  if (diff < 60_000) return 'now';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86400_000) {
    return new Date(isoString).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return new Date(isoString).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/**
 * Format date divider header.
 */
function formatDividerDate(isoString: string): string {
  const d = new Date(isoString);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return 'TODAY';
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'YESTERDAY';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }).toUpperCase();
}

export const CommsModal = React.memo(function CommsModal({
  supabase,
  userId,
  friends,
  onClose,
  theme,
  comms,
  onChallengeFriend,
  onOpenProfile,
}: CommsModalProps) {
  const [activeFriendId, setActiveFriendId] = useState<string | null>(() => {
    return friends.length > 0 ? friends[0].id : null;
  });
  const [inputText, setInputText] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const chatContainerRef = useRef<HTMLDivElement>(null);
  const glowPrimary = theme?.glowPrimary || '34, 211, 238';

  const fallbackComms = useMessages({
    supabase: comms ? null : supabase,
    userId: comms ? undefined : userId,
  });
  const { messages, unreadCounts, sendMessage, markAsRead } = comms ?? fallbackComms;

  // Auto-scroll chat on new messages or friend switch
  useEffect(() => {
    if (chatContainerRef.current && activeFriendId) {
      chatContainerRef.current.scrollTop = chatContainerRef.current.scrollHeight;
    }
  }, [messages, activeFriendId]);

  // Mark as read when opening a chat or when new messages arrive while open
  useEffect(() => {
    if (activeFriendId && unreadCounts[activeFriendId] > 0) {
      markAsRead(activeFriendId);
    }
  }, [activeFriendId, messages, unreadCounts, markAsRead]);

  // Map latest message per friend for roster snippet
  const latestMessagesMap = useMemo(() => {
    const map: Record<string, { content: string; created_at: string; isSelf: boolean }> = {};
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      const friendId =
        m.sender_id === userId ? m.receiver_id : m.receiver_id === userId ? m.sender_id : null;
      if (friendId && !map[friendId]) {
        map[friendId] = {
          content: m.content,
          created_at: m.created_at,
          isSelf: m.sender_id === userId,
        };
      }
    }
    return map;
  }, [messages, userId]);

  // Filtered & sorted roster
  const filteredFriends = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    const list = query
      ? friends.filter((f) => f.username.toLowerCase().includes(query))
      : [...friends];

    return list.sort((a, b) => {
      // Online first
      if (a.isOnline !== b.isOnline) return a.isOnline ? -1 : 1;

      // Most recent message timestamp
      const aTime = latestMessagesMap[a.id]?.created_at
        ? new Date(latestMessagesMap[a.id].created_at).getTime()
        : 0;
      const bTime = latestMessagesMap[b.id]?.created_at
        ? new Date(latestMessagesMap[b.id].created_at).getTime()
        : 0;
      if (aTime !== bTime) return bTime - aTime;

      // Alphabetical
      return a.username.localeCompare(b.username);
    });
  }, [friends, searchQuery, latestMessagesMap]);

  const activeFriend = useMemo(() => {
    return friends.find((f) => f.id === activeFriendId);
  }, [friends, activeFriendId]);

  const activeMessages = useMemo(() => {
    if (!activeFriendId) return [];
    return messages.filter(
      (m) =>
        (m.sender_id === userId && m.receiver_id === activeFriendId) ||
        (m.sender_id === activeFriendId && m.receiver_id === userId)
    );
  }, [messages, userId, activeFriendId]);

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim() || !activeFriendId) return;
    sendMessage(activeFriendId, inputText.trim());
    playTransmitTone();
    setInputText('');
  };

  if (!supabase || !userId) return null;

  return (
    <div className="fixed inset-0 z-[500] flex items-center justify-center bg-black/85 backdrop-blur-md animate-in fade-in duration-300 p-4 sm:p-8">
      {/* Outer HUD Container */}
      <div
        className="relative w-full max-w-5xl h-[86vh] max-h-[820px] lucid-scale flex flex-col"
        style={{ '--glow-primary-rgb': glowPrimary } as React.CSSProperties}
      >
        <div className="hud-panel-border" />
        <div className="hud-panel w-full h-full flex overflow-hidden">
          {/* Left Panel - Friends Roster */}
          <div
            className="w-[280px] sm:w-[310px] shrink-0 border-r bg-black/40 flex flex-col relative z-10 shadow-[20px_0_30px_-10px_rgba(0,0,0,0.5)]"
            style={{ borderColor: `rgba(${glowPrimary}, 0.2)` }}
          >
            {/* Roster Header */}
            <div className="px-5 py-4 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <MessageSquare size={15} style={{ color: `rgb(${glowPrimary})` }} />
                <h2
                  className="font-black tracking-widest uppercase text-xs font-mono"
                  style={{
                    color: `rgb(${glowPrimary})`,
                    textShadow: `0 0 8px rgba(${glowPrimary}, 0.5)`,
                  }}
                >
                  Communications
                </h2>
              </div>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded border border-white/10 bg-black/50 text-zinc-400">
                {friends.length}
              </span>
            </div>

            {/* Compact Filter Input (only when multiple friends exist) */}
            {friends.length > 3 && (
              <div className="px-3 py-2 border-b border-white/5 bg-black/20">
                <div
                  className="flex items-center gap-2 px-2.5 py-1.5 rounded-lg border bg-black/50"
                  style={{ borderColor: `rgba(${glowPrimary}, 0.15)` }}
                >
                  <Search size={12} className="text-zinc-500 shrink-0" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search comms..."
                    className="w-full bg-transparent text-xs text-zinc-200 placeholder:text-zinc-600 font-mono focus:outline-none"
                  />
                  {searchQuery && (
                    <button
                      onClick={() => setSearchQuery('')}
                      className="text-zinc-500 hover:text-zinc-300 transition-colors p-0.5"
                    >
                      <X size={11} />
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Roster List */}
            <div className="flex-1 overflow-y-auto p-2.5 custom-scrollbar flex flex-col gap-1.5">
              {filteredFriends.length === 0 ? (
                <div
                  className="h-full flex flex-col items-center justify-center text-xs font-bold tracking-wider uppercase gap-2 p-4 text-center font-mono opacity-50"
                  style={{ color: `rgb(${glowPrimary})` }}
                >
                  <span>{searchQuery ? 'No contacts found' : 'No comms links'}</span>
                </div>
              ) : (
                filteredFriends.map((friend) => {
                  const isActive = friend.id === activeFriendId;
                  const latestMsg = latestMessagesMap[friend.id];
                  const unread = unreadCounts[friend.id] || 0;

                  return (
                    <button
                      key={friend.id}
                      onClick={() => setActiveFriendId(friend.id)}
                      className={`relative flex items-center justify-between w-full p-2.5 rounded-xl cursor-pointer transition-all text-left ${
                        isActive ? 'hud-tab-active' : 'hud-tab-inactive hover:bg-white/5'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        {/* Avatar */}
                        <div
                          className="relative w-9 h-9 rounded-full flex flex-shrink-0 items-center justify-center font-black text-xs uppercase transition-all"
                          style={
                            isActive
                              ? {
                                  backgroundColor: 'transparent',
                                  border: `2px solid rgb(${glowPrimary})`,
                                  color: `rgb(${glowPrimary})`,
                                  boxShadow: `0 0 12px rgba(${glowPrimary}, 0.35)`,
                                }
                              : {
                                  backgroundColor: 'rgba(0,0,0,0.6)',
                                  border: `1px solid rgba(${glowPrimary}, 0.25)`,
                                  color: `rgba(${glowPrimary}, 0.6)`,
                                }
                          }
                        >
                          {friend.username.charAt(0)}

                          {/* Inner glowing ring for active state */}
                          {isActive && (
                            <div
                              className="absolute inset-0.5 rounded-full"
                              style={{
                                border: `1px solid rgba(${glowPrimary}, 0.35)`,
                                boxShadow: `inset 0 0 6px rgba(${glowPrimary}, 0.35)`,
                              }}
                            />
                          )}

                          {/* Status Dot */}
                          <div
                            className={`absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full border border-black transition-colors ${
                              friend.isOnline
                                ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,1)]'
                                : 'bg-zinc-700'
                            }`}
                          />
                        </div>

                        {/* Name & Snippet */}
                        <div className="flex flex-col min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-1">
                            <span
                              className={`font-mono text-xs font-bold truncate transition-colors ${
                                isActive ? 'text-white' : 'text-zinc-300'
                              }`}
                            >
                              {friend.username}
                            </span>
                            {latestMsg && (
                              <span className="text-[9px] font-mono text-zinc-500 shrink-0">
                                {formatRelativeTime(latestMsg.created_at)}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center justify-between gap-1 mt-0.5">
                            <span className="text-[11px] font-mono text-zinc-500 truncate">
                              {latestMsg ? (
                                <>
                                  <span className="text-zinc-400">
                                    {latestMsg.isSelf ? 'You: ' : ''}
                                  </span>
                                  {latestMsg.content}
                                </>
                              ) : (
                                <span className="text-zinc-600">
                                  {friend.elo ? `${friend.elo} elo` : 'idle'}
                                </span>
                              )}
                            </span>

                            {unread > 0 && (
                              <span
                                className="flex-shrink-0 flex items-center justify-center min-w-[18px] h-4 px-1 text-[9px] font-black rounded-full"
                                style={{
                                  backgroundColor: `rgb(${glowPrimary})`,
                                  boxShadow: `0 0 10px rgba(${glowPrimary}, 0.8)`,
                                  color: '#0a0a0a',
                                }}
                              >
                                {unread}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Panel - Chat Feed */}
          <div className="flex-1 flex flex-col relative bg-transparent z-10 min-w-0">
            {!activeFriend ? (
              <div
                className="flex-1 flex flex-col items-center justify-center gap-3 p-8 font-mono text-center"
                style={{ color: `rgba(${glowPrimary}, 0.4)` }}
              >
                <MessageSquare size={48} className="opacity-20" />
                <span className="text-xs uppercase tracking-widest">
                  Select a comms link to begin
                </span>
              </div>
            ) : (
              <>
                {/* Chat Header */}
                <div
                  className="px-6 py-4 flex items-center justify-between border-b gap-3 relative z-30"
                  style={{
                    borderColor: `rgba(${glowPrimary}, 0.2)`,
                    backgroundColor: `rgba(${glowPrimary}, 0.04)`,
                  }}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className="w-2 h-2 rounded-full shrink-0"
                      style={
                        activeFriend.isOnline
                          ? {
                              backgroundColor: `rgb(${glowPrimary})`,
                              boxShadow: `0 0 8px rgba(${glowPrimary}, 1)`,
                            }
                          : { backgroundColor: 'rgb(82, 82, 91)' }
                      }
                    />
                    <div className="flex items-center gap-2 min-w-0">
                      <h3 className="text-base font-black tracking-widest uppercase font-mono text-white truncate drop-shadow-[0_0_8px_rgba(255,255,255,0.2)]">
                        {activeFriend.username}
                      </h3>
                      <span className="text-xs font-mono text-zinc-500">·</span>
                      <span className="text-xs font-mono text-zinc-400">
                        {activeFriend.elo ? `${activeFriend.elo} ELO` : '1000 ELO'}
                      </span>
                    </div>
                  </div>

                  {/* Header Actions */}
                  <div className="flex items-center gap-2 shrink-0">
                    {/* Challenge 1v1 Race Button */}
                    {onChallengeFriend && activeFriend.isOnline && (
                      <button
                        type="button"
                        onClick={() => {
                          onChallengeFriend(activeFriend.username);
                          sendMessage(
                            activeFriend.id,
                            '⚡ Sent you a 1v1 Race challenge! Waiting in lobby...'
                          );
                          playTransmitTone();
                        }}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-[11px] font-bold font-mono tracking-wider uppercase transition-all cursor-pointer hover:brightness-125"
                        style={{
                          borderColor: `rgba(${glowPrimary}, 0.5)`,
                          backgroundColor: `rgba(${glowPrimary}, 0.1)`,
                          color: `rgb(${glowPrimary})`,
                          boxShadow: `0 0 12px rgba(${glowPrimary}, 0.2)`,
                        }}
                        title={`Challenge ${activeFriend.username} to a 1v1 Race`}
                      >
                        <Swords size={13} />
                        <span className="hidden sm:inline">1v1 Duel</span>
                      </button>
                    )}

                    {/* View Profile */}
                    {onOpenProfile && (
                      <button
                        type="button"
                        onClick={() => onOpenProfile(activeFriend.username)}
                        className="p-1.5 rounded-lg border text-zinc-400 hover:text-white transition-all cursor-pointer"
                        style={{
                          borderColor: `rgba(${glowPrimary}, 0.2)`,
                          backgroundColor: `rgba(${glowPrimary}, 0.04)`,
                        }}
                        title={`View ${activeFriend.username}'s Profile`}
                      >
                        <User size={14} />
                      </button>
                    )}

                    {/* Close Button */}
                    <button
                      onClick={onClose}
                      className="w-8 h-8 flex items-center justify-center rounded-full transition-all cursor-pointer ml-1"
                      style={{
                        backgroundColor: `rgba(${glowPrimary}, 0.08)`,
                        border: `1px solid rgba(${glowPrimary}, 0.3)`,
                        color: `rgb(${glowPrimary})`,
                      }}
                      onMouseEnter={(e) => {
                        e.currentTarget.style.backgroundColor = `rgb(${glowPrimary})`;
                        e.currentTarget.style.color = '#0a0a0a';
                        e.currentTarget.style.boxShadow = `0 0 15px rgba(${glowPrimary}, 0.6)`;
                      }}
                      onMouseLeave={(e) => {
                        e.currentTarget.style.backgroundColor = `rgba(${glowPrimary}, 0.08)`;
                        e.currentTarget.style.color = `rgb(${glowPrimary})`;
                        e.currentTarget.style.boxShadow = '';
                      }}
                    >
                      <X size={15} strokeWidth={2.5} />
                    </button>
                  </div>
                </div>

                {/* Chat Feed */}
                <div className="flex-1 relative overflow-hidden flex flex-col">
                  {/* Clean terminal empty state (no overlapping background watermark) */}
                  {activeMessages.length === 0 ? (
                    <div className="flex-1 flex flex-col items-center justify-center p-8 text-center font-mono opacity-40">
                      <span
                        className="text-[10px] tracking-[0.25em] uppercase"
                        style={{ color: `rgb(${glowPrimary})` }}
                      >
                        // P2P ENCRYPTED CHANNEL INITIALIZED //
                      </span>
                    </div>
                  ) : (
                    <div
                      ref={chatContainerRef}
                      className="flex-1 overflow-y-auto p-6 sm:p-8 flex flex-col gap-4 custom-scrollbar z-10"
                    >
                      {activeMessages.map((msg, idx) => {
                        const isSelf = msg.sender_id === userId;
                        const timeString = new Date(msg.created_at).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        });

                        // Date divider check
                        const prevMsg = activeMessages[idx - 1];
                        const showDateDivider =
                          !prevMsg ||
                          new Date(prevMsg.created_at).toDateString() !==
                            new Date(msg.created_at).toDateString();

                        return (
                          <React.Fragment key={msg.id}>
                            {showDateDivider && (
                              <div className="flex items-center gap-3 my-2 opacity-50">
                                <div className="h-px flex-1 bg-white/10" />
                                <span
                                  className="text-[9px] font-mono tracking-widest uppercase px-2 py-0.5 rounded border border-white/5 bg-black/40 text-zinc-400"
                                >
                                  {formatDividerDate(msg.created_at)}
                                </span>
                                <div className="h-px flex-1 bg-white/10" />
                              </div>
                            )}

                            <div
                              className={`flex w-full gap-3 ${
                                isSelf ? 'justify-end' : 'justify-start'
                              }`}
                            >
                              {/* Avatar for received messages */}
                              {!isSelf && (
                                <div
                                  className="flex-shrink-0 w-8 h-8 rounded-full flex items-center justify-center font-black text-xs mt-1"
                                  style={{
                                    border: `1px solid rgba(${glowPrimary}, 0.4)`,
                                    color: `rgba(${glowPrimary}, 0.85)`,
                                    backgroundColor: `rgba(${glowPrimary}, 0.08)`,
                                    boxShadow: `0 0 10px rgba(${glowPrimary}, 0.2)`,
                                  }}
                                >
                                  {activeFriend.username.charAt(0)}
                                </div>
                              )}

                              <div
                                className={`flex flex-col max-w-[75%] sm:max-w-[70%] ${
                                  isSelf ? 'items-end' : 'items-start'
                                }`}
                              >
                                <div
                                  className={`px-4 py-2.5 text-[13px] font-mono leading-relaxed break-words shadow-lg ${
                                    isSelf
                                      ? 'hud-bubble-self text-zinc-100'
                                      : 'hud-bubble-other text-zinc-200'
                                  }`}
                                >
                                  {isSelf && <div className="hud-bubble-self-border" />}
                                  {!isSelf && <div className="hud-bubble-other-border" />}
                                  <span className="relative z-10 whitespace-pre-wrap">
                                    {msg.content}
                                  </span>
                                </div>

                                {/* Timestamp & Read Status */}
                                <div className="flex items-center gap-1.5 mt-1 font-mono">
                                  <span className="text-[9px] text-zinc-500 uppercase tracking-widest">
                                    {timeString}
                                  </span>
                                  {isSelf && (
                                    <span
                                      className="text-[9px] font-black tracking-widest"
                                      style={
                                        msg.read
                                          ? {
                                              color: `rgb(${glowPrimary})`,
                                              textShadow: `0 0 8px rgba(${glowPrimary}, 0.8)`,
                                            }
                                          : { color: 'rgb(113, 113, 122)' }
                                      }
                                      title={msg.read ? 'Read' : 'Delivered'}
                                    >
                                      {msg.read ? '✔✔' : '✔'}
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </React.Fragment>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Minimalist Input Area */}
                <div
                  className="p-4 sm:p-5 pb-6 border-t z-20 flex justify-center"
                  style={{
                    borderColor: `rgba(${glowPrimary}, 0.2)`,
                    backgroundColor: `rgba(${glowPrimary}, 0.03)`,
                  }}
                >
                  <div className="relative w-full max-w-3xl flex items-center gap-3">
                    <form onSubmit={handleSend} className="flex-1 hud-input-wrapper flex items-center">
                      <div className="hud-input-wrapper-border" />
                      <input
                        type="text"
                        value={inputText}
                        onChange={(e) => setInputText(e.target.value)}
                        placeholder="Transmit message..."
                        className="w-full bg-transparent text-zinc-100 placeholder:text-zinc-600 font-mono text-sm px-5 py-3.5 focus:outline-none relative z-10"
                      />
                    </form>

                    <button
                      type="submit"
                      disabled={!inputText.trim()}
                      onClick={handleSend}
                      style={{
                        borderColor: `rgba(${glowPrimary}, 0.6)`,
                        color: `rgb(${glowPrimary})`,
                        boxShadow: inputText.trim()
                          ? `0 0 14px rgba(${glowPrimary}, 0.4)`
                          : 'none',
                      }}
                      className="flex-shrink-0 w-11 h-11 rounded-full border bg-black/60 flex items-center justify-center hover:bg-white/10 transition-all disabled:opacity-30 disabled:cursor-not-allowed group cursor-pointer"
                      title="Transmit Message"
                    >
                      <Send
                        size={16}
                        className="transform translate-x-[1px] -translate-y-[1px] group-hover:scale-110 transition-transform"
                      />
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
