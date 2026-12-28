'use strict';

// Stage 1.5 deterministic Whisper hallucination, repetition-loop, and prompt-echo filter.
//
// Combines the proven defenses from faster-whisper, whisper.cpp, VoiceInk, and Handy:
// 1. Segment-level Whisper confidence gating (`verbose_json` metrics:
//    `compression_ratio`, `no_speech_prob`, `avg_logprob`) with retry signaling when
//    a conditioning prompt trapped Whisper in an echo loop.
// 2. Text-level scrubbing of:
//    - Known Whisper silence-boilerplate outros (EN/DE).
//    - Runaway n-gram repetition loops (e.g. "Claude Opus, Claude Opus, Claude Opus...").
//    - Prompt-echo / model-gibberish comma runs (e.g. "Prowund Sondrini, Claude, Claude Huma,
//      Claude Sondrini, Claude Opus." before real speech starts).

const DEFAULT_MAX_COMPRESSION_RATIO = 2.4;
const DEFAULT_MAX_NO_SPEECH_PROB = 0.85;
const DEFAULT_SOFT_NO_SPEECH_PROB = 0.6;
const DEFAULT_SOFT_MIN_LOGPROB = -0.7;
const DEFAULT_HARD_MIN_LOGPROB = -1.15;

// Known Whisper silence/outro hallucinations (standalone or at start/end of a segment).
const BOILERPLATE_EXACT_RE = /^(?:thank(?:s|\s+you)(?:\s+so\s+much|\s+very\s+much)?\s+for\s+watching[.!]?|please\s+(?:like\s+and\s+)?subscribe[.!]?|subtitles?\s+by\b[^.!?]{0,80}[.!]?|transcribed\s+by\s+(?:https?:\/\/|www\.|amara|otter|rev\.com|youtube|sonix|castingwords)[^.!?]{0,80}[.!]?|vielen\s+dank\s+f(?:ü|ue)r(?:s|'s)?\s+zuschauen[.!]?|danke\s+f(?:ü|ue)r(?:s|'s)?\s+zuschauen[.!]?|untertitel\s+(?:von|der)\b[^.!?]{0,80}[.!]?|bis\s+zum\s+n(?:ä|ae)chsten\s+mal[.!]?|tsch(?:ü|ue)ss[.!]?|\.+|\s*\[(?:music|musik|applause|applaus|silence|stille|blank_audio)\]\s*)$/iu;

const BOILERPLATE_EDGE_RE = /(?:^|(?<=[.!?]\s+))(?:thank(?:s|\s+you)(?:\s+so\s+much|\s+very\s+much)?\s+for\s+watching[.!]?|please\s+(?:like\s+and\s+)?subscribe[.!]?|subtitles?\s+by\b[^.!?]{0,80}[.!]?|vielen\s+dank\s+f(?:ü|ue)r(?:s|'s)?\s+zuschauen[.!]?|untertitel\s+(?:von|der)\b[^.!?]{0,80}[.!]?)\s*$/iu;

const MODEL_ECHO_TOKEN_RE = /^(?:c[lr]?[aeo]*u?d[aeo]*|k?laude?|opus|o[pbm]us|sonnet|soneller|sondrini|haiku|aiku|huma|gemini|codex|grok|gpt|chatgpt|whisper|llama|qwen|mistral|deepseek)$/i;

// Spoken sentences are full of these, invented ones are not (normalized: "für" is "fur").
const ORDINARY_WORDS = new Set(('a an and are at be but can do for from have how i if in is it just like not of on or so that the then there they this to us use want was we what when which with you your '
  + 'aber als auch auf aus bei das dass dem den der die doch du ein eine einen er es fur hat haben ich im ist kann man mit nicht noch nur oder sich sie sind so um und von war was wenn wie wir zu zum').split(' '));

function normalizeWord(w) {
  return String(w || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Evaluates a single Whisper `verbose_json` segment.
 * Returns `{ keep, reason }` using faster-whisper / whisper.cpp thresholds.
 */
function evaluateWhisperSegment(seg, opts = {}) {
  const text = String(seg?.text || '').trim();
  if (!text) return { keep: false, reason: 'empty' };
  if (BOILERPLATE_EXACT_RE.test(text)) return { keep: false, reason: 'boilerplate' };

  const maxCompression = Number.isFinite(opts.maxCompressionRatio) ? opts.maxCompressionRatio : DEFAULT_MAX_COMPRESSION_RATIO;
  const maxNoSpeech = Number.isFinite(opts.maxNoSpeechProb) ? opts.maxNoSpeechProb : DEFAULT_MAX_NO_SPEECH_PROB;
  const softNoSpeech = Number.isFinite(opts.softNoSpeechProb) ? opts.softNoSpeechProb : DEFAULT_SOFT_NO_SPEECH_PROB;
  const softLogprob = Number.isFinite(opts.softMinLogprob) ? opts.softMinLogprob : DEFAULT_SOFT_MIN_LOGPROB;
  const hardLogprob = Number.isFinite(opts.hardMinLogprob) ? opts.hardMinLogprob : DEFAULT_HARD_MIN_LOGPROB;

  const compression = Number(seg?.compression_ratio);
  const noSpeech = Number(seg?.no_speech_prob);
  const avgLogprob = Number(seg?.avg_logprob);

  if (Number.isFinite(compression) && compression > maxCompression) {
    return { keep: false, reason: 'compression_ratio' };
  }
  if (Number.isFinite(noSpeech) && noSpeech > maxNoSpeech) {
    return { keep: false, reason: 'no_speech' };
  }
  if (Number.isFinite(noSpeech) && Number.isFinite(avgLogprob) && noSpeech > softNoSpeech && avgLogprob < softLogprob) {
    return { keep: false, reason: 'no_speech_low_prob' };
  }
  if (Number.isFinite(avgLogprob) && avgLogprob < hardLogprob) {
    return { keep: false, reason: 'low_logprob' };
  }
  return { keep: true, reason: '' };
}

/**
 * Filters a Whisper `verbose_json` payload's `segments` array and indicates whether
 * the caller should retry without `prompt` because Whisper appears trapped in a prompt echo.
 */
function filterVerboseWhisperResult(payload, { vocabularyPrompt = '' } = {}) {
  const rawFallback = String(payload?.text || '').trim();
  const segments = Array.isArray(payload?.segments) ? payload.segments : null;
  if (!segments || !segments.length) {
    const cleaned = scrubWhisperText(rawFallback, { vocabularyPrompt });
    return {
      text: cleaned.text,
      droppedCount: 0,
      totalCount: 0,
      shouldRetryWithoutPrompt: Boolean(vocabularyPrompt && cleaned.strippedHeavy),
    };
  }

  const keptTexts = [];
  let droppedCount = 0;
  let droppedLoopOrLowProb = 0;
  for (const seg of segments) {
    const verdict = evaluateWhisperSegment(seg);
    if (!verdict.keep) {
      droppedCount += 1;
      if (verdict.reason === 'compression_ratio' || verdict.reason === 'low_logprob' || verdict.reason === 'no_speech_low_prob') {
        droppedLoopOrLowProb += 1;
      }
      continue;
    }
    const piece = String(seg.text || '').trim();
    if (piece) keptTexts.push(piece);
  }

  const joined = keptTexts.join(' ').trim();
  const scrubbed = scrubWhisperText(joined, { vocabularyPrompt });
  const droppedRatio = segments.length ? droppedCount / segments.length : 0;
  const shouldRetryWithoutPrompt = Boolean(
    vocabularyPrompt
    && (
      (droppedLoopOrLowProb >= 1 && (droppedRatio >= 0.4 || !scrubbed.text))
      || scrubbed.strippedHeavy
    ),
  );

  return {
    text: scrubbed.text,
    droppedCount,
    totalCount: segments.length,
    shouldRetryWithoutPrompt,
  };
}

/**
 * Detects whether a comma-separated clause sequence looks like a Whisper prompt-echo or
 * model-name gibberish burst (e.g. "Claude Opus, Claude Opus, Claude Ous, Claude Opa..."
 * or "Prowund Sondrini, Claude, Claude Huma, Claude Sondrini, Claude Opus").
 */
function isEchoOrGibberishRun(clauses, promptWordSet) {
  if (clauses.length < 4) return false;
  const leadCounts = new Map();
  let modelOrPromptHits = 0;
  let shortClauses = 0;
  let allWords = 0;
  let markerWords = 0;

  for (const clause of clauses) {
    const words = clause.trim().split(/\s+/).map(normalizeWord).filter(Boolean);
    if (!words.length) continue;
    if (words.length <= 5) shortClauses += 1;
    const lead = words[0];
    if (lead.length >= 3) {
      leadCounts.set(lead, (leadCounts.get(lead) || 0) + 1);
    }
    const markers = words.filter((w) => MODEL_ECHO_TOKEN_RE.test(w) || (promptWordSet.size > 0 && w.length >= 4 && promptWordSet.has(w))).length;
    // Somebody who lists tools also says what to do with them. An echo has no such clause, and it must not be lost.
    if (words.length >= 6 && markers / words.length < 0.4 && words.filter((w) => ORDINARY_WORDS.has(w)).length >= 2) return false;
    if (markers) modelOrPromptHits += 1;
    allWords += words.length;
    markerWords += markers;
  }

  const maxLeadRepeat = Math.max(0, ...leadCounts.values());
  const shortRatio = shortClauses / clauses.length;
  const markerRatio = modelOrPromptHits / clauses.length;

  // Classic Whisper echo loop: 4+ short comma-separated clauses where >=55% repeat the same
  // lead token (e.g. "Claude ...") OR >=65% hit model/prompt tokens.
  if (shortRatio >= 0.7 && maxLeadRepeat >= 3 && maxLeadRepeat / clauses.length >= 0.5) return true;
  if (shortRatio >= 0.7 && clauses.length >= 4 && markerRatio >= 0.65 && maxLeadRepeat >= 2) return true;
  // The vocabulary itself, term after term. "I use Claude, Codex, Gemini, Grok and so on" has other words between them.
  if (clauses.length >= 6 && markerRatio >= 0.6 && markerWords / allWords >= 0.75) return true;
  return false;
}

/**
 * Strips Whisper prompt-echo comma bursts, runaway n-gram repetition loops, and
 * silence-boilerplate artifacts from a raw transcript string.
 */
function scrubWhisperText(rawText, { vocabularyPrompt = '' } = {}) {
  let text = String(rawText || '').trim();
  if (!text) return { text: '', strippedHeavy: false };
  const originalLen = text.length;

  // 1. Standalone silence boilerplate -> empty.
  if (BOILERPLATE_EXACT_RE.test(text)) {
    return { text: '', strippedHeavy: false };
  }

  // 2. Trailing boilerplate outro -> strip.
  text = text.replace(BOILERPLATE_EDGE_RE, '').trim();

  // Build normalized prompt-term word set for echo detection.
  const promptWordSet = new Set(
    String(vocabularyPrompt || '')
      .split(/[\s,.;:()[\]/"'`]+/)
      .map(normalizeWord)
      .filter((w) => w.length >= 4),
  );

  // 3. Sentence-by-sentence prompt-echo / gibberish-list filter.
  //    Also catches mid-sentence trailing echo runs after ", und Claude Opus, Claude Opus..."
  const sentences = text.split(/(?<=[.!?])\s+/);
  const keptSentences = [];
  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    if (BOILERPLATE_EXACT_RE.test(trimmed)) continue;

    const clauses = trimmed.split(/\s*,\s*/).filter(Boolean);
    // First check if a real leading clause is followed by a trailing echo/gibberish tail
    // (e.g. "...liest halt dann genauer aus, und Claude Opus, Claude Opus, Claude Ous...").
    const isRealLeadClause = (clause) => {
      const words = clause.trim().split(/\s+/).map(normalizeWord).filter(Boolean);
      if (words.length <= 4) return false;
      const modelHits = words.filter((w) => MODEL_ECHO_TOKEN_RE.test(w)).length;
      return modelHits === 0;
    };
    if (clauses.length >= 5 && isRealLeadClause(clauses[0])) {
      let cutAt = -1;
      for (let i = 1; i <= clauses.length - 4; i += 1) {
        if (isEchoOrGibberishRun(clauses.slice(i), promptWordSet)) {
          cutAt = i;
          break;
        }
      }
      if (cutAt > 0) {
        const prefix = clauses.slice(0, cutAt).join(', ').replace(/(?:,?\s+(?:and|und|oder|or|so|also))+\s*$/i, '').trim();
        if (prefix) keptSentences.push(prefix);
        continue;
      }
    }
    if (isEchoOrGibberishRun(clauses, promptWordSet)) {
      continue;
    }

    keptSentences.push(trimmed);
  }
  text = keptSentences.join(' ').trim();

  // 4. Collapse runaway consecutive n-gram repetitions (4+ identical repeats in a row).
  //    Examples: "Claude Opus, Claude Opus, Claude Opus, Claude Opus" or "the the the the".
  text = text.replace(
    /\b((?:[\p{L}\p{N}_'-]+(?:\s+|,\s*)){1,4}?[\p{L}\p{N}_'-]+)(?:(?:\s+|,\s*)\1){3,}\b/giu,
    (match, phrase) => {
      const words = phrase.split(/[\s,]+/).map(normalizeWord).filter(Boolean);
      const isModelEcho = words.some((w) => MODEL_ECHO_TOKEN_RE.test(w));
      return isModelEcho ? '' : phrase;
    },
  );

  // Clean stray punctuation left after stripping an echo segment.
  text = text
    .replace(/\s{2,}/g, ' ')
    .replace(/^\s*[,;:\-–—]+\s*/, '')
    .replace(/\s*,\s*(?=[.!?]|$)/g, '')
    .trim();

  const strippedRatio = originalLen > 0 ? (originalLen - text.length) / originalLen : 0;
  const strippedHeavy = originalLen >= 40 && strippedRatio >= 0.4;
  return { text, strippedHeavy };
}

module.exports = {
  DEFAULT_MAX_COMPRESSION_RATIO,
  DEFAULT_MAX_NO_SPEECH_PROB,
  DEFAULT_SOFT_NO_SPEECH_PROB,
  DEFAULT_SOFT_MIN_LOGPROB,
  DEFAULT_HARD_MIN_LOGPROB,
  evaluateWhisperSegment,
  filterVerboseWhisperResult,
  scrubWhisperText,
};
