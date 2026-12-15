/**
 * Text rules shared by the drill generators.
 *
 * Weak-key targets come from the typing heatmap, which buckets keystrokes by
 * the *expected character* — so `;`, `?`, `"` and `4` are all legitimate
 * practice targets. The drill sanitiser used to run `[^a-z\s]` over generated
 * text, which deleted exactly those characters: asking for a punctuation or
 * number drill produced plain letters and the weakness was never practised.
 *
 * Kept free of React and browser globals so it can be exercised on its own.
 */

/** One character that has no place in a drill. */
export const IS_DISALLOWED_CHAR = /[^a-z0-9 .,;:'"!?()[\]{}<>/\\=+\-_*&%$#@^~`|]/;

/** The same set, global, for stripping. Derived from the single-character form
 *  so the two cannot drift apart — and kept separate from it because `.test()`
 *  on a global regex advances `lastIndex` and would then answer differently on
 *  the next call. */
export const DISALLOWED_CHARS = new RegExp(IS_DISALLOWED_CHAR.source, 'g');

/** Models write prose, and prose uses characters no keyboard has a key for. */
const TYPOGRAPHIC_REPLACEMENTS: Array<[RegExp, string]> = [
    [/[\u2018\u2019\u201A\u201B]/g, "'"],
    [/[\u201C\u201D\u201E\u201F]/g, '"'],
    [/[\u2013\u2014\u2212]/g, '-'],
    [/\u2026/g, '...'],
];

/** How many copies of an injected target to place, so it is actually drilled. */
const INJECTIONS_PER_TARGET = 3;

/** Reduce generated text to characters that exist on the keyboard. */
export function sanitizeDrillText(raw: string): string {
    let text = raw;
    for (const [pattern, replacement] of TYPOGRAPHIC_REPLACEMENTS) {
        text = text.replace(pattern, replacement);
    }
    return text
        // Letters share a physical key regardless of case, and the heatmap merges
        // them, so a lowercase drill still trains the target key.
        .toLowerCase()
        // Collapse newlines/tabs first: deleting them outright would glue two
        // words together.
        .replace(/\s+/g, ' ')
        .replace(DISALLOWED_CHARS, '')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Heatmap keys reduced to the literal characters worth drilling. SPACE and
 * ENTER drop out: every drill already contains spaces, and a newline cannot be
 * spliced into a word without breaking the layout.
 */
export function targetChars(weakKeys: string[]): string[] {
    if (!Array.isArray(weakKeys)) return [];
    const chars = weakKeys
        .filter(k => k && k !== 'SPACE' && k !== 'ENTER')
        .map(k => k.toLowerCase())
        .filter(k => k.length === 1 && k !== ' ' && !IS_DISALLOWED_CHAR.test(k));
    return Array.from(new Set(chars));
}

/**
 * Normalizes digraph targets (2-character transition pairs e.g. "th", "pl").
 */
export function targetDigraphs(targets: string[]): string[] {
    const cleaned = targets
        .filter(t => t && t !== 'SPACE' && t !== 'ENTER')
        .map(t => t.toLowerCase().replace(/[^a-z0-9]/g, ''))
        .filter(t => t.length === 2);
    return Array.from(new Set(cleaned));
}

/**
 * Curated English vocabulary indexed by single characters and common digraphs
 * so offline drill injection uses real, rhythmic words instead of slicing words in half.
 */
const LEXICON_BY_TARGET: Record<string, readonly string[]> = {
  // Single letters a-z
  a: ['alpha', 'arcade', 'atlas', 'adapt', 'awake'],
  b: ['binary', 'beacon', 'buffer', 'bridge', 'bright'],
  c: ['cyber', 'circuit', 'cadence', 'cluster', 'crystal'],
  d: ['dynamic', 'digital', 'domain', 'decode', 'direct'],
  e: ['engine', 'element', 'energy', 'eclipse', 'execute'],
  f: ['fluent', 'focus', 'filter', 'fabric', 'future'],
  g: ['galaxy', 'gravity', 'signal', 'glowing', 'ground'],
  h: ['hybrid', 'horizon', 'harmony', 'hollow', 'habit'],
  i: ['impulse', 'indice', 'ignite', 'insight', 'inline'],
  j: ['jump', 'joint', 'project', 'major', 'object'],
  k: ['kernel', 'keystroke', 'spark', 'token', 'stack'],
  l: ['linear', 'logical', 'lattice', 'lumen', 'level'],
  m: ['matrix', 'memory', 'motion', 'module', 'modern'],
  n: ['neural', 'network', 'nexus', 'native', 'noble'],
  o: ['orbital', 'optical', 'origin', 'output', 'oxygen'],
  p: ['pattern', 'photon', 'pulse', 'packet', 'precise'],
  q: ['quick', 'quiet', 'quantum', 'query', 'quote'],
  r: ['rhythm', 'reflex', 'render', 'router', 'rapid'],
  s: ['system', 'stream', 'syntax', 'sensor', 'steady'],
  t: ['target', 'tempo', 'texture', 'thread', 'timing'],
  u: ['ultra', 'unique', 'update', 'uplink', 'urgent'],
  v: ['vector', 'velocity', 'verify', 'vivid', 'vertex'],
  w: ['window', 'weaver', 'waveform', 'shadow', 'ward'],
  x: ['exact', 'matrix', 'syntax', 'pixel', 'complex'],
  y: ['system', 'rhythm', 'dynamic', 'memory', 'cyber'],
  z: ['zero', 'zone', 'zeal', 'zenith', 'puzzle'],
  // Digits 0-9
  '0': ['100', '200', '404', '80', '60'],
  '1': ['10', '12', '15', '100', '21'],
  '2': ['20', '24', '25', '128', '32'],
  '3': ['30', '32', '63', '360', '13'],
  '4': ['40', '48', '64', '404', '14'],
  '5': ['50', '55', '15', '25', '75'],
  '6': ['60', '64', '16', '36', '96'],
  '7': ['70', '75', '17', '27', '47'],
  '8': ['80', '85', '128', '48', '98'],
  '9': ['90', '95', '99', '19', '29'],
  // High-frequency & bottleneck digraphs
  th: ['rhythm', 'thread', 'theory', 'within', 'smooth'],
  he: ['coherent', 'sphere', 'theme', 'gather', 'check'],
  in: ['inline', 'input', 'index', 'origin', 'window'],
  er: ['kernel', 'render', 'buffer', 'filter', 'modern'],
  an: ['quantum', 'channel', 'balance', 'planet', 'manual'],
  re: ['reflex', 'render', 'stream', 'direct', 'precise'],
  on: ['photon', 'beacon', 'motion', 'horizon', 'control'],
  at: ['pattern', 'matrix', 'lattice', 'status', 'create'],
  en: ['engine', 'sensor', 'zenith', 'token', 'center'],
  nd: ['window', 'render', 'index', 'ground', 'beyond'],
  ti: ['timing', 'optical', 'motion', 'active', 'native'],
  es: ['test', 'request', 'process', 'session', 'design'],
  or: ['orbital', 'vector', 'sensor', 'major', 'memory'],
  te: ['system', 'tempo', 'target', 'filter', 'cluster'],
  st: ['steady', 'stream', 'system', 'stack', 'status'],
  ar: ['target', 'spark', 'arcade', 'linear', 'binary'],
  ou: ['output', 'router', 'ground', 'count', 'source'],
  nt: ['quantum', 'fluent', 'point', 'control', 'client'],
  ng: ['engine', 'timing', 'signal', 'string', 'single'],
  pl: ['plat', 'simple', 'complex', 'sample', 'display'],
  pr: ['precise', 'project', 'profile', 'process', 'prompt'],
  tr: ['matrix', 'stream', 'control', 'trace', 'metric'],
  br: ['bridge', 'bright', 'branch', 'hybrid', 'calibrate'],
  cr: ['crystal', 'screen', 'script', 'create', 'micro'],
  dr: ['driver', 'drift', 'address', 'hundred', 'grid'],
  fr: ['frame', 'frequency', 'front', 'fresh', 'fraction'],
  gr: ['graph', 'gravity', 'ground', 'grade', 'group'],
  bl: ['stable', 'table', 'double', 'global', 'block'],
  cl: ['cluster', 'client', 'clean', 'clock', 'cloud'],
  fl: ['fluent', 'flow', 'flash', 'reflect', 'profile'],
  gl: ['glow', 'global', 'single', 'angle', 'signal'],
  sl: ['slice', 'slide', 'slow', 'slot', 'baseline'],
  sp: ['spark', 'speed', 'space', 'sphere', 'display'],
  sc: ['scale', 'screen', 'scope', 'score', 'script'],
  sk: ['skill', 'task', 'desk', 'mask', 'keystroke'],
  sm: ['smooth', 'small', 'smart', 'mechanism', 'prism'],
  sn: ['snapshot', 'snippet', 'signal', 'assign', 'design'],
  sw: ['switch', 'swift', 'sweep', 'answer', 'software'],
  qu: ['quick', 'quiet', 'quantum', 'query', 'quote'],
  ch: ['channel', 'check', 'anchor', 'switch', 'archive'],
  sh: ['shadow', 'shift', 'shape', 'finish', 'threshold'],
  wh: ['while', 'where', 'wheel', 'whole', 'white'],
  ph: ['photon', 'phase', 'alpha', 'graph', 'cipher'],
  gh: ['bright', 'light', 'insight', 'weight', 'through'],
  ck: ['packet', 'clock', 'stack', 'quick', 'track'],
};

function formatPunctuationToken(word: string, symbol: string): string {
  const base = word.replace(/[^a-z0-9'-]/gi, '') || 'token';
  switch (symbol) {
    case '(':
    case ')':
      return `(${base})`;
    case '[':
    case ']':
      return `[${base}]`;
    case '{':
    case '}':
      return `{${base}}`;
    case '<':
    case '>':
      return `<${base}>`;
    case '"':
    case "'":
      return `${symbol}${base}${symbol}`;
    case '#':
    case '@':
    case '$':
    case '~':
    case '^':
    case '`':
      return `${symbol}${base}`;
    case '=':
    case '+':
    case '-':
    case '*':
    case '/':
    case '\\':
    case '|':
    case '&':
    case '%':
    case '_':
      return `${base}${symbol}${base}`;
    default:
      return `${base}${symbol}`;
  }
}

/**
 * Splice in every target the text doesn't already contain using real words and
 * natural punctuation without overwriting words that carry earlier targets.
 */
export function ensureTargets(text: string, targets: string[], corpusPool: string[] = []): string {
  const normalizedTargets = targets.filter(Boolean).map(t => t.toLowerCase());
  const words = text.split(' ').filter(Boolean);
  const missing = normalizedTargets.filter(t => !text.toLowerCase().includes(t));
  if (missing.length === 0) return words.join(' ');
  if (words.length === 0) return missing.join(' ');

  // Mark indices that already contain any target so we never clobber them
  const protectedIndices = new Set<number>();
  words.forEach((w, idx) => {
    const lw = w.toLowerCase();
    if (normalizedTargets.some(t => lw.includes(t))) {
      protectedIndices.add(idx);
    }
  });

  let cursor = 0;
  for (const lowerTarget of missing) {
    const lexiconHits = (LEXICON_BY_TARGET[lowerTarget] || []).filter(w =>
      w.toLowerCase().includes(lowerTarget)
    );
    const corpusHits = corpusPool.filter(w => w.toLowerCase().includes(lowerTarget));
    const naturalMatches = [...lexiconHits, ...corpusHits];

    for (let n = 0; n < INJECTIONS_PER_TARGET; n++) {
      let replacement: string;
      if (naturalMatches.length > 0) {
        replacement = naturalMatches[(cursor + n) % naturalMatches.length];
      } else if (/^[a-z0-9]{1,2}$/.test(lowerTarget)) {
        const anchor = words[(cursor + n) % words.length].replace(/[^a-z0-9]/gi, '') || 'key';
        replacement = `${anchor}${lowerTarget}`;
      } else {
        const anchor = words[(cursor + n) % words.length];
        replacement = formatPunctuationToken(anchor, lowerTarget);
      }

      // Find an unprotected slot; if all slots are protected, insert into the array
      let placed = false;
      for (let probe = 0; probe < words.length; probe++) {
        const candidateIdx = (cursor * 3 + n * 2 + probe) % words.length;
        if (!protectedIndices.has(candidateIdx)) {
          words[candidateIdx] = replacement;
          protectedIndices.add(candidateIdx);
          placed = true;
          break;
        }
      }
      if (!placed) {
        const insertAt = Math.min(words.length, (cursor * 3 + n * 2) % (words.length + 1));
        words.splice(insertAt, 0, replacement);
        protectedIndices.add(insertAt);
      }
      cursor++;
    }
  }

  // Final invariant guarantee: verify every target is literally present
  const joinedLower = words.join(' ').toLowerCase();
  for (const lowerTarget of normalizedTargets) {
    if (!joinedLower.includes(lowerTarget)) {
      const fallback = LEXICON_BY_TARGET[lowerTarget]?.[0] || lowerTarget;
      words.push(fallback.toLowerCase().includes(lowerTarget) ? fallback : `${fallback}${lowerTarget}`);
    }
  }

  return words.join(' ');
}

/**
 * Weak-word targets reduced to clean drill words (the whole-word counterpart
 * of `targetChars`). Internal whitespace collapses to a hyphen so a stray
 * multi-word entry still produces one typeable token.
 */
export function targetWords(words: string[]): string[] {
    if (!Array.isArray(words)) return [];
    const cleaned = words
        .filter(Boolean)
        .map(w => w.toLowerCase().replace(/[^a-z0-9'\u2019 -]/g, '').trim())
        .map(w => w.replace(/\s+/g, '-'))
        .filter(w => w.length >= 3);
    return Array.from(new Set(cleaned));
}

/**
 * Whole-word counterpart of `ensureTargets`. A word drill must contain every
 * target as its own word — splicing letters inside random words (what
 * `ensureTargets` does for characters) would not rehearse the word's motor
 * sequence. Missing targets are inserted at spread positions, twice each, so
 * even a short review hits every word.
 */
export function ensureWordTargets(text: string, targets: string[]): string {
    const normalized = targetWords(targets);
    const parts = text.split(' ').filter(Boolean);
    const present = new Set(parts.map(p => p.toLowerCase()));
    const missing = normalized.filter(w => !present.has(w));
    if (missing.length === 0) return parts.join(' ');
    if (parts.length === 0) return missing.join(' ');

    let cursor = 0;
    for (const word of missing) {
        for (let n = 0; n < 2; n++) {
            cursor += 3;
            const at = Math.min(parts.length, cursor);
            parts.splice(at, 0, word);
        }
    }
    return parts.join(' ');
}

/**
 * Procedural word-drill builder. `pool` is an externally-supplied word source
 * (the caller derives it from NOVICE_SENTENCES) so this stays pure and
 * unit-testable. Related words — pool words that share a stem or appear as a
 * substring of a target — fill out the passage around the targets themselves;
 * `ensureWordTargets` then guarantees nothing was lost to the shuffle.
 */
export function buildProceduralWordDrill(targets: string[], pool: string[], length = 20): string {
    const cleaned = targetWords(targets);
    if (cleaned.length === 0) return '';

    const targetSet = new Set(cleaned);
    const stems = cleaned.map(t => t.slice(0, 3));
    const validPool = Array.isArray(pool) && pool.length > 0
        ? pool
        : ['the', 'quick', 'brown', 'fox', 'jumps', 'over', 'lazy', 'dog', 'keyboard', 'stream', 'flow', 'tempo'];

    const related = validPool.filter(w => {
        const word = w.toLowerCase();
        if (targetSet.has(word) || word.length < 3) return false;
        return stems.some(stem => word.includes(stem)) || cleaned.some(t => t.includes(word));
    });

    const base = related.length >= 10 ? [...cleaned, ...related] : [...cleaned, ...validPool];
    const drillWords: string[] = [];
    for (let i = 0; i < length; i++) {
        drillWords.push(base[Math.floor(Math.random() * base.length)] || cleaned[i % cleaned.length]);
    }
    return ensureWordTargets(drillWords.join(' '), cleaned);
}
