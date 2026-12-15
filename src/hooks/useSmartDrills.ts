import { useState, useCallback } from 'react';
import { NOVICE_SENTENCES, ADEPT_SENTENCES, MASTER_SENTENCES } from '@/data/constants';
import { toast } from 'sonner';
import { chatCompletion, hasAIKey, stripReasoningTags } from '@/lib/aiClient';
import {
  sanitizeDrillText, targetChars, targetDigraphs, ensureTargets,
  ensureWordTargets, targetWords, buildProceduralWordDrill,
} from '@/lib/drillText';

/** Chrome's on-device model. Not in lib.dom, and absent in every other browser. */
type WindowAI = {
  languageModel?: { create?: () => Promise<{ prompt: (input: string) => Promise<string> }> };
};

function stripThinking(raw: string): string {
  return stripReasoningTags(raw);
}

export function useSmartDrills() {
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generateProceduralDrill = (weakTargets: string[]): string => {
    const singleTargets = targetChars(weakTargets);
    const digraphTargets = targetDigraphs(weakTargets);
    const allTargets = [...digraphTargets, ...singleTargets];
    const wantsPunctuation = singleTargets.some(t => /[^a-z0-9]/.test(t));

    const corpus = wantsPunctuation
      ? [...ADEPT_SENTENCES, ...MASTER_SENTENCES, ...NOVICE_SENTENCES]
      : [...NOVICE_SENTENCES, ...ADEPT_SENTENCES];

    const cleanCorpusWords = Array.from(
      new Set(
        corpus
          .flatMap(s => s.split(/\s+/).map(w => w.replace(/[^a-z0-9'-]/gi, '').toLowerCase()))
          .filter(w => w.length >= 3)
      )
    );

    // 1. Score full sentences by target coverage (distinct targets hit) + density
    const scoredSentences = corpus
      .map(sentence => {
        const lower = sentence.toLowerCase();
        let score = 0;
        let distinctHits = 0;
        for (const d of digraphTargets) {
          if (lower.includes(d)) {
            distinctHits++;
            score += 6;
          }
        }
        for (const c of singleTargets) {
          const count = lower.split(c).length - 1;
          if (count > 0) {
            distinctHits++;
            score += Math.min(4, count) * 2;
          }
        }
        return { sentence, score: score + distinctHits * 4 };
      })
      .sort((a, b) => b.score - a.score);

    const topPool = scoredSentences.slice(0, Math.min(5, scoredSentences.length));
    const leadSentence =
      topPool[Math.floor(Math.random() * topPool.length)]?.sentence ||
      NOVICE_SENTENCES[0] ||
      'the quick brown fox jumps over the lazy dog';

    const baseWords = sanitizeDrillText(leadSentence)
      .split(/\s+/)
      .map(w => (wantsPunctuation ? w : w.replace(/[^a-z0-9'-]/gi, '')))
      .filter(Boolean)
      .slice(0, 9);

    // 2. Rank corpus words by how many distinct targets they contain
    const rankedWords = cleanCorpusWords
      .map(word => {
        let hits = 0;
        for (const d of digraphTargets) if (word.includes(d)) hits += 3;
        for (const c of singleTargets) if (word.includes(c)) hits += 1;
        return { word, hits };
      })
      .filter(item => item.hits > 0)
      .sort((a, b) => b.hits - a.hits);

    const highDensityPool =
      rankedWords.length >= 6
        ? rankedWords.slice(0, 24).map(r => r.word)
        : cleanCorpusWords;

    while (baseWords.length < 16 && highDensityPool.length > 0) {
      const pick = highDensityPool[Math.floor(Math.random() * highDensityPool.length)];
      if (pick && baseWords[baseWords.length - 1] !== pick) {
        baseWords.push(pick);
      } else if (highDensityPool.length === 1) {
        baseWords.push(pick);
      }
    }

    return ensureTargets(baseWords.join(' '), allTargets, cleanCorpusWords);
  };

  const generateDrill = useCallback(async (weakTargets: string[]): Promise<{ text: string, engine: 'cloud' | 'ai' | 'procedural' }> => {
    setIsGenerating(true);
    setError(null);

    const singleTargets = targetChars(weakTargets);
    const digraphTargets = targetDigraphs(weakTargets);
    const allTargets = [...digraphTargets, ...singleTargets];
    const isDigraphDrill = digraphTargets.length > 0;

    const keysStr = allTargets.length > 0 ? allTargets.join(', ') : 'a, e, i, o, u';
    const prompt = isDigraphDrill
      ? `Write a natural, rhythmic 15-word typing practice sentence that heavily features words containing these letter transitions: ${keysStr}. Include every transition naturally within common English words. Use proper punctuation, grammar and spacing. Do not include explanations, return only the sentence.`
      : `Write a natural, creative 15-word typing practice sentence that heavily features these characters: ${keysStr}. Include every one of them literally, digits and punctuation marks included. IMPORTANT: Use proper grammar and spacing. Never place punctuation inside of words (e.g. don't do "struc,ture"). Do not include any explanations, just return the sentence.`;

    try {
      // ─── TIER 1: CLOUD AI (Universal BYOK) ─────────────────────────
      if (hasAIKey()) {
        try {
          const { text: resultText } = await chatCompletion(
            [{ role: 'user', content: prompt }],
            { maxTokens: 250 },
          );

          const cleanText = ensureTargets(sanitizeDrillText(stripThinking(resultText)), allTargets);
          if (cleanText.length > 0) return { text: cleanText, engine: 'cloud' };
        } catch (cloudError) {
          const detail = cloudError instanceof Error ? cloudError.message : 'Unknown error';
          console.warn('Cloud AI failed, falling back to local...', cloudError);
          toast.error('Cloud API Error', { description: `${detail} Falling back to local engines...` });
        }
      }

      // ─── TIER 2: LOCAL AI (Gemini Nano via window.ai) ──────────────
      const winAi = (window as Window & { ai?: WindowAI }).ai;
      if (winAi?.languageModel && typeof winAi.languageModel.create === 'function') {
        try {
          const session = await winAi.languageModel.create();
          const result = await session.prompt(prompt);
          if (result) {
            const cleanText = ensureTargets(sanitizeDrillText(stripThinking(result)), allTargets);
            if (cleanText.length > 0) return { text: cleanText, engine: 'ai' };
          }
        } catch (aiError) {
          console.warn("window.ai failed, falling back to procedural...", aiError);
        }
      }

      // ─── TIER 3: PROCEDURAL FALLBACK ───────────────────────────────
      return { text: generateProceduralDrill(weakTargets), engine: 'procedural' };

    } catch (err) {
      console.error('Drill generation failed:', err);
      setError('Failed to generate drill.');
      return { text: generateProceduralDrill(weakTargets), engine: 'procedural' }; // Ultimate fallback
    } finally {
      setIsGenerating(false);
    }
  }, []);

  /**
   * Word-level counterpart of `generateDrill`. Where the key drill targets
   * single characters from the heatmap, this targets whole words from the
   * weakness map — the motor-sequence lens. Same three tiers, same fallback
   * discipline: cloud BYOK, then Gemini Nano, then the pure procedural
   * builder, and the returned text ALWAYS contains every target word.
   */
  const generateWordDrill = useCallback(async (weakWords: string[]): Promise<{ text: string; engine: 'cloud' | 'ai' | 'procedural' }> => {
    const targets = targetWords(weakWords);
    setIsGenerating(true);
    setError(null);

    const wordsStr = targets.length > 0 ? targets.join(', ') : 'structure, quiet, pattern, rhythm';
    const prompt = `Write a natural, flowing 30-word typing practice passage that uses each of these words at least twice: ${wordsStr}. Surround them with common English words. Use proper grammar and spacing. Do not include explanations, just return the passage.`;

    try {
      // ─── TIER 1: CLOUD AI (Universal BYOK) ─────────────────────────
      if (hasAIKey()) {
        try {
          const { text: resultText } = await chatCompletion(
            [{ role: 'user', content: prompt }],
            { maxTokens: 350 },
          );
          const cleanText = ensureWordTargets(sanitizeDrillText(stripThinking(resultText)), targets);
          if (cleanText.length > 0) return { text: cleanText, engine: 'cloud' };
        } catch (cloudError) {
          const detail = cloudError instanceof Error ? cloudError.message : 'Unknown error';
          console.warn('Cloud AI failed, falling back to local...', cloudError);
          toast.error('Cloud API Error', { description: `${detail} Falling back to local engines...` });
        }
      }

      // ─── TIER 2: LOCAL AI (Gemini Nano via window.ai) ──────────────
      const winAi = (window as Window & { ai?: WindowAI }).ai;
      if (winAi?.languageModel && typeof winAi.languageModel.create === 'function') {
        try {
          const session = await winAi.languageModel.create();
          const result = await session.prompt(prompt);
          if (result) {
            const cleanText = ensureWordTargets(sanitizeDrillText(stripThinking(result)), targets);
            if (cleanText.length > 0) return { text: cleanText, engine: 'ai' };
          }
        } catch (aiError) {
          console.warn("window.ai failed, falling back to procedural...", aiError);
        }
      }

      // ─── TIER 3: PROCEDURAL FALLBACK ───────────────────────────────
      const pool = NOVICE_SENTENCES.flatMap(sentence =>
        sentence.split(/\s+/).map(w => w.replace(/[^a-z0-9]/gi, '').toLowerCase())
      ).filter(w => w.length >= 3);
      const effectiveTargets = targets.length > 0 ? targets : ['structure', 'quiet', 'pattern', 'rhythm'];
      return { text: buildProceduralWordDrill(effectiveTargets, pool), engine: 'procedural' };

    } catch (err) {
      console.error('Word drill generation failed:', err);
      setError('Failed to generate word drill.');
      const pool = NOVICE_SENTENCES.flatMap(sentence =>
        sentence.split(/\s+/).map(w => w.replace(/[^a-z0-9]/gi, '').toLowerCase())
      ).filter(w => w.length >= 3);
      const effectiveTargets = targets.length > 0 ? targets : ['structure', 'quiet', 'pattern', 'rhythm'];
      return { text: buildProceduralWordDrill(effectiveTargets, pool), engine: 'procedural' }; // Ultimate fallback
    } finally {
      setIsGenerating(false);
    }
  }, []);

  return {
    generateDrill,
    generateWordDrill,
    isGenerating,
    error
  };
}
