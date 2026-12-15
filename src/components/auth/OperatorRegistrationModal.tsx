import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Dices, Check, AlertCircle, Loader2, Sparkles, LogOut, Shield } from 'lucide-react';
import { AvatarArt } from '@/components/profile/AvatarKeycap';
import { TITLE_BADGES, getActiveTitleId } from '@/data/titles';
import { TITLE_MARK } from '@/lib/titleIcons';
import { appStorage, StorageKeys } from '@/lib/storage';
import { supabase } from '@/lib/supabase';
import type { Theme } from '@/data/themes';

export interface OperatorRegistrationModalProps {
  auth: {
    session: any;
    signOut: () => Promise<void>;
  };
  rpg: {
    userLevel: number;
    xp: number;
    xpNeeded: number;
    currentLevelProgress: number;
  };
  theme: Theme;
  nameInput: string;
  nameErr: string;
  savingName: boolean;
  onSetNameInput: (val: string) => void;
  onSetNameErr: (val: string) => void;
  onSubmitUsername: () => void;
  onPlayPreviewSound?: (profileKey?: string) => void;
}

const CYBERPUNK_CALLSIGNS = [
  'ThockMaster',
  'ZeroLatency',
  'PulseRunner',
  'NeonKeys',
  'ApexSwitch',
  'CyberGhost',
  'HyperDrive',
  'QuantumKey',
  'MachTypist',
  'Vanguard99',
  'EchoBlade',
  'BitDrifter',
  'HexPilot',
  'ChronoType',
  'FluxVector',
  'VoltCaret',
  'Synapse9',
  'GhostPacer',
  'MatrixZen',
  'AeroType',
  'Overclock',
  'Keyforge',
  'Velox',
  'Spectre',
  'NovaPrime',
  'ShiftLock',
  'GlyphRunner',
  'MechPilot',
];

interface StarterAvatar {
  id: string;
  name: string;
  isOAuth?: boolean;
}

export const OperatorRegistrationModal = React.memo(function OperatorRegistrationModal({
  auth,
  rpg,
  theme,
  nameInput,
  nameErr,
  savingName,
  onSetNameInput,
  onSetNameErr,
  onSubmitUsername,
  onPlayPreviewSound,
}: OperatorRegistrationModalProps) {
  const user = auth.session?.user;
  // Google OAuth profile picture if present
  const googleAvatarUrl =
    user?.user_metadata?.avatar_url ?? user?.user_metadata?.picture ?? null;

  // Selected avatar state (synced with appStorage.StorageKeys.AVATAR_ID)
  const [selectedAvatarId, setSelectedAvatarId] = useState<string>(() => {
    return appStorage.getString(StorageKeys.AVATAR_ID, 'default') || 'default';
  });

  // Track if user explicitly selected their Google OAuth avatar
  const [isOAuthSelected, setIsOAuthSelected] = useState<boolean>(() => {
    const saved = appStorage.getString(StorageKeys.AVATAR_ID, '');
    // If no explicit keycap saved, and user has an OAuth photo, default to OAuth photo
    return (!saved || saved === 'default') && Boolean(googleAvatarUrl);
  });

  // Active Title Badge
  const activeTitleId = useMemo(() => getActiveTitleId(), []);
  const activeBadge = useMemo(() => {
    return TITLE_BADGES.find((b) => b.id === activeTitleId) || TITLE_BADGES[0];
  }, [activeTitleId]);
  const ActiveTitleIcon = useMemo(() => {
    return TITLE_MARK[activeBadge?.id ?? 'novice'] || Shield;
  }, [activeBadge]);

  // Starter Avatar List (5 ABS keycaps + Google OAuth if available)
  const starterAvatars = useMemo<StarterAvatar[]>(() => {
    const list: StarterAvatar[] = [];
    if (googleAvatarUrl) {
      list.push({ id: 'google_photo', name: 'Google', isOAuth: true });
    }
    list.push(
      { id: 'default', name: 'Caret' },
      { id: 'cat', name: 'Backspace' },
      { id: 'dog', name: 'Return' },
      { id: 'bird', name: 'Shift' },
      { id: 'rocket', name: 'Spacebar' }
    );
    return list;
  }, [googleAvatarUrl]);

  const handleSelectAvatar = useCallback((item: StarterAvatar) => {
    onPlayPreviewSound?.();
    if (item.isOAuth) {
      setIsOAuthSelected(true);
      setSelectedAvatarId('default');
      appStorage.set(StorageKeys.AVATAR_ID, 'default');
    } else {
      setIsOAuthSelected(false);
      setSelectedAvatarId(item.id);
      appStorage.set(StorageKeys.AVATAR_ID, item.id);
    }
    window.dispatchEvent(new Event('cosmeticsChanged'));
  }, [onPlayPreviewSound]);

  // Callsign Randomizer with tactile rotation animation
  const [isRolling, setIsRolling] = useState(false);
  const handleRandomizeCallsign = useCallback(() => {
    onPlayPreviewSound?.();
    setIsRolling(true);
    setTimeout(() => setIsRolling(false), 500);

    const candidates = CYBERPUNK_CALLSIGNS.filter((c) => c !== nameInput);
    const chosen = candidates[Math.floor(Math.random() * candidates.length)] || 'PulseRunner';
    onSetNameInput(chosen);
    onSetNameErr('');
  }, [nameInput, onPlayPreviewSound, onSetNameInput, onSetNameErr]);

  // 300ms Debounced Race-Safe & Fail-Open Availability Check
  type AvailabilityStatus = 'idle' | 'checking' | 'available' | 'taken' | 'invalid';
  const [availability, setAvailability] = useState<AvailabilityStatus>('idle');
  const [availabilityText, setAvailabilityText] = useState<string>('');

  useEffect(() => {
    let active = true;
    const trimmed = nameInput.trim();

    if (!trimmed) {
      setAvailability('idle');
      setAvailabilityText('');
      return;
    }

    if (trimmed.length < 2) {
      setAvailability('invalid');
      setAvailabilityText('MIN 2 CHARACTERS');
      return;
    }

    if (trimmed.length > 12) {
      setAvailability('invalid');
      setAvailabilityText('MAX 12 CHARACTERS');
      return;
    }

    if (!/^[a-zA-Z0-9_]+$/.test(trimmed)) {
      setAvailability('invalid');
      setAvailabilityText('LETTERS, NUMBERS & _ ONLY');
      return;
    }

    setAvailability('checking');
    setAvailabilityText('CHECKING...');

    const timer = setTimeout(async () => {
      if (!active) return;

      if (!supabase) {
        // Fail-open when Supabase client is uninitialized or offline
        if (active) {
          setAvailability('available');
          setAvailabilityText('AVAILABLE');
        }
        return;
      }

      try {
        const match = trimmed.replace(/[\\%_]/g, (m) => `\\${m}`);
        const { data, error } = await supabase
          .from('public_profiles')
          .select('id, username')
          .ilike('username', match)
          .maybeSingle();

        if (!active) return;

        if (error) {
          // Fail-open on network/query failure
          console.warn('[OperatorRegistration] availability query failed:', error);
          setAvailability('available');
          setAvailabilityText('');
          return;
        }

        if (data) {
          if (user?.id && data.id === user.id) {
            setAvailability('available');
            setAvailabilityText('YOUR CURRENT CALLSIGN');
          } else {
            setAvailability('taken');
            setAvailabilityText('CALLSIGN TAKEN');
          }
        } else {
          setAvailability('available');
          setAvailabilityText('CALLSIGN AVAILABLE');
        }
      } catch (err) {
        console.warn('[OperatorRegistration] availability check error:', err);
        if (active) {
          setAvailability('available');
          setAvailabilityText('');
        }
      }
    }, 300);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [nameInput, user?.id]);

  const isSubmitDisabled =
    savingName ||
    availability === 'taken' ||
    availability === 'invalid' ||
    nameInput.trim().length < 2 ||
    nameInput.trim().length > 12;

  // Level progress calculation
  const xpProgressPercent = useMemo(() => {
    const progress = rpg.currentLevelProgress || 0;
    const needed = Math.max(1, rpg.xpNeeded || 100);
    return Math.min(100, Math.max(0, Math.round((progress / needed) * 100)));
  }, [rpg.currentLevelProgress, rpg.xpNeeded]);

  return (
    <div
      className="fixed inset-0 z-[700] flex items-center justify-center bg-black/85 backdrop-blur-xl p-4 overflow-y-auto animate-in fade-in duration-300 select-none"
      onClick={(e) => e.stopPropagation()}
    >
      {/* Background ambient lighting */}
      <div
        className="absolute w-96 h-96 rounded-full blur-[140px] pointer-events-none opacity-20"
        style={{
          background: `radial-gradient(circle, rgb(${theme.glowPrimary}), transparent 70%)`,
        }}
      />

      {/* Main Glass Dossier Container */}
      <div
        className="relative w-full max-w-lg rounded-[2.5rem] p-6 sm:p-9 shadow-2xl overflow-hidden border transition-all duration-300 lucid-scale"
        style={{
          background:
            'linear-gradient(180deg, rgba(12, 15, 24, 0.90) 0%, rgba(6, 8, 14, 0.96) 100%)',
          backdropFilter: 'blur(28px) saturate(140%)',
          WebkitBackdropFilter: 'blur(28px) saturate(140%)',
          borderColor: 'rgba(255, 255, 255, 0.12)',
          boxShadow: `0 35px 80px -20px rgba(0, 0, 0, 0.95), 0 0 35px rgba(${theme.glowPrimary}, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.15)`,
          '--delay': '0ms',
        } as React.CSSProperties}
      >
        {/* Top Header Tag */}
        <div className="flex items-center justify-between gap-2 mb-5">
          <div className="flex items-center gap-2">
            <span
              className="w-2 h-2 rounded-full animate-pulse"
              style={{
                backgroundColor: `rgb(${theme.glowPrimary})`,
                boxShadow: `0 0 8px rgb(${theme.glowPrimary})`,
              }}
            />
            <span
              className="text-[10px] font-mono font-black uppercase tracking-widest"
              style={{ color: `rgb(${theme.glowPrimary})` }}
            >
              Operator Identity Registration
            </span>
          </div>
          <span className="text-[10px] font-mono text-zinc-500 uppercase tracking-wider">
            Protocol v3.3
          </span>
        </div>

        {/* ── LIVE OPERATOR IDENTITY CAPSULE (Mirrors CosmicNavBar) ── */}
        <div
          className="relative overflow-hidden rounded-2xl p-4 mb-6 border transition-all bg-black/40 backdrop-blur-md"
          style={{
            borderColor: `rgba(${theme.glowPrimary}, 0.35)`,
            boxShadow: `0 0 24px rgba(${theme.glowPrimary}, 0.12), inset 0 0 16px rgba(255, 255, 255, 0.03)`,
          }}
        >
          {/* Subtle inner ambient tint */}
          <div
            className="absolute inset-0 opacity-10 pointer-events-none"
            style={{
              background: `radial-gradient(circle at top right, rgb(${theme.glowPrimary}), transparent 70%)`,
            }}
          />

          <div className="relative z-10 flex items-center gap-4">
            {/* Live Avatar Preview */}
            <div className="relative shrink-0 flex items-center justify-center">
              {isOAuthSelected && googleAvatarUrl ? (
                <img
                  src={googleAvatarUrl}
                  alt="Avatar"
                  className="w-12 h-12 rounded-2xl object-cover border-2 shadow-lg"
                  style={{ borderColor: `rgb(${theme.glowPrimary})` }}
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div className="drop-shadow-[0_4px_12px_rgba(0,0,0,0.8)] flex items-center justify-center">
                  <AvatarArt id={selectedAvatarId} size={48} />
                </div>
              )}
            </div>

            {/* Operator Details */}
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-base font-bold text-white tracking-wide truncate max-w-[190px]">
                  {nameInput.trim() || 'OPERATOR'}
                </span>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-black font-mono bg-white/10 text-zinc-300 border border-white/10">
                  LVL {rpg.userLevel || 1}
                </span>
                {activeBadge && (
                  <div className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold flex items-center gap-1 bg-white/5 border border-white/10 text-zinc-300 whitespace-nowrap shrink-0">
                    <ActiveTitleIcon size={11} className="shrink-0" style={{ color: `rgb(${theme.glowPrimary})` }} />
                    <span className="whitespace-nowrap">{activeBadge.name}</span>
                  </div>
                )}
              </div>

              {/* XP Progress Bar */}
              <div className="mt-2.5">
                <div className="flex items-center justify-between text-[9px] font-mono text-zinc-400 mb-1">
                  <span>SYNC PROGRESS</span>
                  <span>{rpg.xp || 0} XP ({xpProgressPercent}%)</span>
                </div>
                <div className="w-full h-1.5 bg-white/10 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all duration-500"
                    style={{
                      width: `${xpProgressPercent}%`,
                      background: `linear-gradient(to right, rgb(${theme.glowPrimary}), rgb(${theme.glowSecondary}))`,
                      boxShadow: `0 0 10px rgba(${theme.glowPrimary}, 0.7)`,
                    }}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Sync Guarantee Footer */}
          <div className="mt-3 pt-2.5 border-t border-white/10 flex items-center justify-between gap-3 text-[9px] font-mono text-zinc-500">
            <span className="flex items-center gap-1.5 min-w-0 truncate">
              <Sparkles size={11} className="shrink-0" style={{ color: `rgb(${theme.glowPrimary})` }} />
              <span className="truncate">Local guest history & records will bind to this callsign</span>
            </span>
            <span className="font-semibold text-zinc-400 whitespace-nowrap shrink-0 text-right">
              CLOUD SYNC READY
            </span>
          </div>
        </div>

        {/* ── CALLSIGN INPUT & RANDOMIZER ── */}
        <div className="space-y-2 mb-5">
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-mono font-bold uppercase tracking-wider text-zinc-300">
              Choose Callsign
            </label>
            <span className="text-[10px] font-mono text-zinc-500">
              {nameInput.length}/12 CHARS
            </span>
          </div>

          <div className="relative">
            <input
              type="text"
              value={nameInput}
              onChange={(e) => {
                onSetNameInput(e.target.value);
                onSetNameErr('');
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                onPlayPreviewSound?.();
                if (e.key === 'Enter' && !isSubmitDisabled) {
                  onSubmitUsername();
                }
              }}
              placeholder="e.g. ThockMaster"
              maxLength={12}
              autoFocus
              className="w-full bg-white/[0.04] border border-white/15 rounded-2xl pl-4 pr-12 py-3.5 text-white font-mono font-bold text-base focus:outline-none transition-all placeholder:text-zinc-600"
              style={{
                boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.4)',
              }}
              onFocus={(e) => {
                e.currentTarget.style.borderColor = `rgba(${theme.glowPrimary}, 0.6)`;
                e.currentTarget.style.boxShadow = `0 0 20px rgba(${theme.glowPrimary}, 0.2), inset 0 2px 4px rgba(0,0,0,0.4)`;
              }}
              onBlur={(e) => {
                e.currentTarget.style.borderColor = 'rgba(255, 255, 255, 0.15)';
                e.currentTarget.style.boxShadow = 'inset 0 2px 4px rgba(0,0,0,0.4)';
              }}
            />

            {/* Randomizer Dice Button */}
            <button
              type="button"
              onClick={handleRandomizeCallsign}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 p-2 rounded-xl bg-white/5 hover:bg-white/15 border border-white/10 text-zinc-300 hover:text-white transition-all cursor-pointer active:scale-95 group"
              title="Roll random cyberpunk callsign"
            >
              <Dices
                size={18}
                className={`transition-transform duration-500 ${isRolling ? 'rotate-180' : 'group-hover:rotate-45'}`}
                style={{ color: `rgb(${theme.glowPrimary})` }}
              />
            </button>
          </div>

          {/* Availability Status & Validation Row */}
          <div className="flex items-center justify-between min-h-[22px] px-1 pt-1">
            <div className="flex items-center gap-1.5 text-[10px] font-mono">
              {availability === 'checking' && (
                <span className="flex items-center gap-1.5 text-amber-400">
                  <Loader2 size={12} className="animate-spin" />
                  CHECKING AVAILABILITY...
                </span>
              )}
              {availability === 'available' && (
                <span className="flex items-center gap-1.5 text-emerald-400 font-bold">
                  <Check size={13} strokeWidth={3} />
                  {availabilityText || 'CALLSIGN AVAILABLE'}
                </span>
              )}
              {availability === 'taken' && (
                <span className="flex items-center gap-1.5 text-rose-400 font-bold">
                  <AlertCircle size={13} />
                  CALLSIGN IS ALREADY TAKEN
                </span>
              )}
              {availability === 'invalid' && (
                <span className="flex items-center gap-1.5 text-zinc-400">
                  <AlertCircle size={13} className="text-amber-400" />
                  {availabilityText}
                </span>
              )}
              {availability === 'idle' && (
                <span className="text-zinc-500">2–12 letters, numbers, or underscores</span>
              )}
            </div>

            {nameErr && (
              <span className="text-rose-400 text-[10px] font-mono font-bold uppercase tracking-wider">
                {nameErr}
              </span>
            )}
          </div>
        </div>

        {/* ── INLINE STARTER KEYCAP AVATARS ROW ── */}
        <div className="mb-6">
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-zinc-300">
              Starter Keycap Avatar
            </span>
            <span className="text-[10px] font-mono text-zinc-500">
              Customize anytime in Loadout Forge
            </span>
          </div>

          <div className="grid grid-cols-6 gap-2">
            {starterAvatars.map((item) => {
              const isSelected = item.isOAuth
                ? isOAuthSelected
                : !isOAuthSelected && selectedAvatarId === item.id;

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectAvatar(item)}
                  className={`group relative flex flex-col items-center justify-center p-2 rounded-2xl border transition-all cursor-pointer active:scale-95 ${
                    isSelected
                      ? 'bg-white/10'
                      : 'bg-white/[0.03] hover:bg-white/[0.08] border-white/10'
                  }`}
                  style={
                    isSelected
                      ? {
                          borderColor: `rgb(${theme.glowPrimary})`,
                          boxShadow: `0 0 16px rgba(${theme.glowPrimary}, 0.35)`,
                        }
                      : undefined
                  }
                  title={item.name}
                >
                  <div className="w-8 h-8 flex items-center justify-center mb-1">
                    {item.isOAuth && googleAvatarUrl ? (
                      <img
                        src={googleAvatarUrl}
                        alt="Google"
                        className="w-7 h-7 rounded-lg object-cover"
                        referrerPolicy="no-referrer"
                      />
                    ) : (
                      <AvatarArt id={item.id} size={30} />
                    )}
                  </div>
                  <span
                    className={`text-[9px] font-mono font-bold tracking-tight truncate max-w-full ${
                      isSelected ? 'text-white' : 'text-zinc-400 group-hover:text-zinc-200'
                    }`}
                  >
                    {item.name}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* ── ACTIONS ── */}
        <div className="space-y-2.5 pt-1">
          <button
            type="button"
            onClick={onSubmitUsername}
            disabled={isSubmitDisabled}
            className="w-full py-4 px-6 rounded-2xl font-mono font-black text-sm uppercase tracking-widest transition-all cursor-pointer shadow-lg active:scale-[0.98] disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            style={{
              backgroundColor: isSubmitDisabled
                ? 'rgba(255, 255, 255, 0.1)'
                : `rgb(${theme.glowPrimary})`,
              color: isSubmitDisabled ? '#71717a' : '#080809',
              boxShadow: isSubmitDisabled
                ? 'none'
                : `0 0 28px rgba(${theme.glowPrimary}, 0.45)`,
            }}
          >
            {savingName ? (
              <>
                <Loader2 size={16} className="animate-spin text-zinc-900" />
                <span>SYNCHRONIZING CALLSIGN…</span>
              </>
            ) : (
              <>
                <span>CONFIRM IDENTITY & SYNC</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              void auth.signOut();
            }}
            className="w-full py-2.5 px-4 text-zinc-500 hover:text-zinc-300 text-[10px] font-mono font-bold tracking-widest uppercase transition-colors cursor-pointer flex items-center justify-center gap-1.5"
          >
            <LogOut size={12} />
            <span>Cancel & sign out</span>
          </button>
        </div>
      </div>
    </div>
  );
});
