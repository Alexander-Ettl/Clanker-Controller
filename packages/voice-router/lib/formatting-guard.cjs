'use strict';

// Deterministic, zero-dependency vocabulary scoping and post-cleanup artifact guards
// for dictation cleanup and composer Polish (FORMAT-01).
//
// Two responsibilities:
// 1. Pre-prompt scoping: select only vocabulary terms and phonetic aliases relevant to
//    <input> so large background dictionaries (especially seeded AI model labels) do not
//    bleed into unrelated dictations or Polish drafts.
// 2. Post-cleanup guard: catch unsolicited Markdown pipe tables and ungrounded/hallucinated
//    model identifiers introduced by the formatting LLM, while preserving genuine tables,
//    spoken model names, bullet lists, inline code, file paths, and EN/DE punctuation.

const DEFAULT_MAX_PROMPT_TERMS = 24;
const DEFAULT_MAX_PROMPT_ALIASES = 12;

const SPOKEN_DIGITS = Object.freeze({
  zero: '0', null: '0',
  one: '1', eins: '1',
  two: '2', zwei: '2', zwo: '2',
  three: '3', drei: '3',
  four: '4', vier: '4',
  five: '5', fuenf: '5', funf: '5',
  six: '6', sechs: '6',
  seven: '7', sieben: '7',
  eight: '8', acht: '8',
  nine: '9', neun: '9',
  ten: '10', zehn: '10',
});

const MODEL_FAMILIES = new Set([
  'claude', 'gpt', 'chatgpt', 'gemini', 'codex', 'grok', 'llama', 'qwen',
  'mistral', 'mixtral', 'codestral', 'devstral', 'deepseek', 'whisper',
  'gemma', 'phi', 'sonar',
]);

const DISTINCTIVE_SUBMODELS = new Set([
  'opus', 'sonnet', 'haiku', 'neon', 'hydrogen', 'codestral', 'devstral',
  'maverick', 'scout', 'r1', 'r2', 'o1', 'o3', 'o4',
]);

const MODEL_VARIANTS = new Set([
  'opus', 'sonnet', 'haiku', 'neon', 'hydrogen', 'flash', 'mini', 'nano',
  'turbo', 'instant', 'codestral', 'devstral', 'maverick', 'scout',
  'instruct', 'r1', 'r2', 'oss', 'codex', 'heavy', 'nemo',
]);

const GENERIC_MODIFIERS = new Set([
  'high', 'medium', 'low', 'fast', 'pro', 'max', 'plus', 'ultra', 'lite',
  'thinking', 'preview', 'latest', 'chat', 'code', 'coder', 'base', 'large',
  'small', 'tiny', 'exp', 'experimental', 'new', 'old', 'model', 'models',
  'agent', 'ai', 'llm', 'api', 'openai', 'anthropic', 'google', 'meta',
  'xai', 'local', 'cloud',
]);

const COVERAGE_STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'not', 'but',
  'are', 'was', 'were', 'been', 'will', 'can', 'could', 'would', 'should',
  'please', 'just', 'like', 'also', 'well', 'yeah', 'okay', 'actually',
  'und', 'oder', 'aber', 'der', 'die', 'das', 'den', 'dem', 'des', 'ein',
  'eine', 'einen', 'einem', 'einer', 'ist', 'sind', 'war', 'nicht', 'bitte',
  'mal', 'halt', 'aeh', 'aehm', 'ehm', 'also', 'ja', 'noch', 'schon', 'hier',
  'dort', 'fuer', 'mit', 'von', 'auf', 'aus', 'bei', 'nach', 'ueber', 'unter',
]);

// Explicit table-intent cues (EN & DE). English "table(s)" requires a word boundary so
// words like "stable" or "notable" do not match; German allows compound prefixes such
// as "Vergleichstabelle" or "Übersichtstabelle".
const TABLE_INTENT_RE = /(?:^|[^\p{L}])(?:tables?|tabular|columns?|matrix|spreadsheets?|tabellarisch\w*|\p{L}*tabelle\w*|(?:tabellen?)?spalten?)(?=$|[^\p{L}])/iu;

// Canonical AI model identifier patterns used to extract model mentions from cleanup output.
const CANONICAL_MODEL_RE = new RegExp(
  [
    // Claude family
    '\\bClaude(?:[\\s-]+(?:Opus|Sonnet|Haiku|Instant))?(?:[\\s-]+v?\\d+(?:\\.\\d+){0,2}[a-z]?)?(?:[\\s-]+(?:Opus|Sonnet|Haiku))?(?:[\\s-]+(?:High|Medium|Low|Fast|Max|Thinking|Lite))?\\b',
    // OpenAI Codex / ChatGPT / GPT / gpt-oss
    '\\bCodex(?:[\\s-]+(?:GPT[\\s-]*\\d+(?:\\.\\d+)*[a-z]?|\\d+(?:\\.\\d+)*[a-z]?|mini|max|high|medium|low|spark))?(?:[\\s-]+(?:mini|max|high|medium|low))?\\b',
    '\\bChatGPT(?:[\\s-]+\\d+(?:\\.\\d+)*[a-z]?)?\\b',
    '\\b(?:openai\\/)?GPT[\\s-]*(?:oss[\\s-]*\\d+[bB]|\\d+(?:\\.\\d+)*[a-z]?)(?:[\\s-]+(?:mini|nano|turbo|pro|codex|preview|oss|high|medium|low|chat|latest|\\d+[bB]))*\\b',
    '\\b(?:OpenAI[\\s-]+)?o[134](?:[\\s-]+(?:mini|pro|preview|high|medium|low))+\\b',
    '\\bOpenAI[\\s-]+o[134]\\b',
    // Gemini family
    '\\bGemini(?:[\\s-]+\\d+(?:\\.\\d+)*[a-z]?)?(?:[\\s-]+(?:Pro|Flash|Ultra|Nano|Neon|Hydrogen|Thinking|Lite|Exp))?(?:[\\s-]+(?:High|Medium|Low|Fast|Lite|Preview))?\\b',
    // Grok / Llama / Qwen / DeepSeek / Mistral / Mixtral / Whisper
    '\\bGrok(?:[\\s-]+\\d+(?:\\.\\d+)*[a-z]?)?(?:[\\s-]+(?:mini|fast|heavy|code|beta))?\\b',
    '\\bLlama(?:[\\s-]+\\d+(?:\\.\\d+)*)?(?:[\\s-]+\\d+(?:\\.\\d+)?[bB])?(?:[\\s-]+(?:Instruct|Scout|Maverick|Versatile|Instant|Turbo))*\\b',
    '\\bQwen(?:[\\s-]*\\d+(?:\\.\\d+)?)?(?:[\\s-]+(?:Coder|Max|Plus|Turbo|Instruct|VL|\\d+(?:\\.\\d+)?[bB]))+\\b',
    '\\bDeepSeek(?:[\\s-]+(?:R\\d+|V\\d+(?:\\.\\d+)?|Coder|Chat|Reasoner))?\\b',
    '\\bMistral(?:[\\s-]+(?:Large|Medium|Small|Nemo|Saba|\\d+(?:\\.\\d+)?[bB]))\\b',
    '\\b(?:Mixtral(?:[\\s-]+\\d+x\\d+[bB])?|Codestral|Devstral)\\b',
    '\\bWhisper(?:[\\s-]+(?:large|medium|small|base|tiny|turbo|v\\d+|\\d+))+\\b',
    // Standalone distinctive Claude sub-model with version (e.g. "Opus 4.6", "Haiku 3.5")
    '\\b(?:Opus|Sonnet|Haiku)[\\s-]+\\d+(?:\\.\\d+)*\\b',
  ].join('|'),
  'gi',
);

const MODEL_VERSION_SHAPE_RE = /\b[A-Za-z][A-Za-z0-9]{2,}(?:[\s-]+(?:v?\d+(?:\.\d+)+[a-z]?|\d+[a-z]\b|\d+(?:\.\d+)?[bB]\b))(?:[\s-]+(?:mini|nano|turbo|flash|pro|max|ultra|lite|instruct|chat|preview|high|medium|low|coder|reasoning))*\b/i;

function foldDiacritics(str) {
  return String(str || '')
    .replace(/ß/g, 'ss')
    .replace(/ä/gi, 'ae')
    .replace(/ö/gi, 'oe')
    .replace(/ü/gi, 'ue')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

/**
 * Lightweight EN/DE phonetic folder for speech-to-text similarity.
 * Examples:
 * - "Claude" / "klod" / "cloud" -> "klod"
 * - "Groq" / "Grok" / "grock" -> "grok"
 * - "Codex" / "code x" -> "kodeks"
 * - "SimTalk" / "sim talk" -> "simtalk"
 */
function phoneticFold(text) {
  let s = foldDiacritics(text).replace(/[^a-z0-9]/g, '');
  if (!s) return '';
  s = s
    .replace(/ph/g, 'f')
    .replace(/sch/g, 'sh')
    .replace(/wh/g, 'v')
    .replace(/ck/g, 'k')
    .replace(/ch/g, 'k')
    .replace(/qu/g, 'kw')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/tz/g, 's')
    .replace(/z/g, 's')
    .replace(/w/g, 'v')
    .replace(/y/g, 'i')
    .replace(/au|ou|ow/g, 'o')
    .replace(/ae|ai|ay|ei|ey/g, 'e')
    .replace(/ee|ea|ie/g, 'i')
    .replace(/oo/g, 'u');
  if (s.length >= 4 && s.endsWith('e')) s = s.slice(0, -1);
  s = s.replace(/(.)\1+/g, '$1');
  return s;
}

/** Converts spoken EN/DE small numbers & decimal words into digit forms for version matching. */
function normalizeSpokenNumbers(text) {
  const folded = foldDiacritics(text);
  const replaced = folded.replace(/\b[a-z]+\b/g, (word) => SPOKEN_DIGITS[word] ?? word);
  return replaced
    .replace(/(\d)\s+(?:point|dot|punkt|komma)\s+(\d)/g, '$1.$2')
    .replace(/(\d)\s+(?:oh|o)\b/g, '$1o')
    .replace(/(\d+)\s+(?:b|billion)\b/g, '$1b');
}

function levenshtein(a, b, maxDist = 4) {
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  if (!la) return lb;
  if (!lb) return la;
  let prev = new Array(lb + 1);
  let curr = new Array(lb + 1);
  for (let j = 0; j <= lb; j += 1) prev[j] = j;
  for (let i = 1; i <= la; i += 1) {
    curr[0] = i;
    let rowMin = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[lb];
}

function phoneticSimilarity(a, b) {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen < 3) return 0;
  const maxDist = maxLen <= 4 ? 1 : maxLen <= 8 ? 2 : 3;
  const dist = levenshtein(a, b, maxDist);
  if (dist > maxDist) return 0;
  return 1 - dist / maxLen;
}

function splitParts(str) {
  const clean = foldDiacritics(str);
  return clean.match(/[a-z0-9]+(?:\.[0-9]+)?[a-z]?/g) || [];
}

function isVersionToken(tok) {
  return /^(?:v?\d+(?:\.\d+)*[a-z]?|\d+[a-z])$/i.test(tok);
}

/** Returns true if a vocabulary term looks like an AI model identifier. */
function isModelLikeTerm(term) {
  const s = String(term || '').trim();
  if (!s) return false;
  const parts = splitParts(s);
  for (const part of parts) {
    if (MODEL_FAMILIES.has(part) || DISTINCTIVE_SUBMODELS.has(part)) return true;
  }
  // Catch synthetic/unfamiliar model-version identifiers like "Nebula-7B-Instruct" or "Zephyr-3.2-Mini"
  // while avoiding filenames (with .js/.ts/.md) or measurements ("2.5 mm").
  if (/\.[a-z]{2,4}$/i.test(s) || /^\d/.test(s)) return false;
  return MODEL_VERSION_SHAPE_RE.test(s);
}

function buildInputIndex(rawInput) {
  const raw = String(rawInput || '');
  const foldedRaw = foldDiacritics(raw);
  const numText = normalizeSpokenNumbers(raw);
  const rawTokens = numText.match(/[a-z0-9]+(?:\.[0-9]+)?[a-z]?/g) || [];
  const subTokens = [];
  for (const tok of rawTokens) {
    subTokens.push(tok);
    if (tok.includes('.')) {
      for (const piece of tok.split('.')) if (piece) subTokens.push(piece);
    }
  }
  const tokenNorms = new Set(subTokens);
  const wordFoldList = [];
  const wordFoldSet = new Set();
  const windowFoldList = [];
  const windowFoldSet = new Set();

  for (const tok of rawTokens) {
    const f = phoneticFold(tok);
    if (f) {
      if (!wordFoldSet.has(f)) {
        wordFoldSet.add(f);
        wordFoldList.push(f);
      }
      if (!windowFoldSet.has(f)) {
        windowFoldSet.add(f);
        windowFoldList.push(f);
      }
    }
  }
  for (let i = 0; i < rawTokens.length; i += 1) {
    if (i + 1 < rawTokens.length) {
      const w2 = phoneticFold(rawTokens[i] + rawTokens[i + 1]);
      if (w2 && !windowFoldSet.has(w2)) {
        windowFoldSet.add(w2);
        windowFoldList.push(w2);
      }
    }
    if (i + 2 < rawTokens.length) {
      const w3 = phoneticFold(rawTokens[i] + rawTokens[i + 1] + rawTokens[i + 2]);
      if (w3 && !windowFoldSet.has(w3)) {
        windowFoldSet.add(w3);
        windowFoldList.push(w3);
      }
    }
  }

  // Build version-token index including spoken adjacent single digits ("4 6" -> "4.6", "46")
  const versionSet = new Set();
  for (let i = 0; i < rawTokens.length; i += 1) {
    const t = rawTokens[i];
    if (isVersionToken(t)) {
      versionSet.add(t.replace(/^v/i, ''));
      if (/^\d$/.test(t) && i + 1 < rawTokens.length && /^\d$/.test(rawTokens[i + 1])) {
        versionSet.add(`${t}.${rawTokens[i + 1]}`);
        versionSet.add(`${t}${rawTokens[i + 1]}`);
      }
      if (/^\d$/.test(t) && i + 1 < rawTokens.length && rawTokens[i + 1] === 'o') {
        versionSet.add(`${t}o`);
      }
    }
  }

  return {
    raw,
    foldedRaw,
    numText,
    rawTokens,
    tokenNorms,
    wordFoldList,
    wordFoldSet,
    windowFoldList,
    windowFoldSet,
    versionSet,
  };
}

function bestTokenMatchScore(token, index, { allowWindows = true } = {}) {
  const norm = foldDiacritics(token).replace(/[^a-z0-9.]/g, '');
  if (!norm) return 0;
  if (index.tokenNorms.has(norm)) return 1.0;
  const fold = phoneticFold(norm);
  if (!fold) return 0;
  const set = allowWindows ? index.windowFoldSet : index.wordFoldSet;
  const list = allowWindows ? index.windowFoldList : index.wordFoldList;
  if (set.has(fold)) return 0.96;
  if (fold.length < 3) return 0;
  let best = 0;
  for (const cand of list) {
    if (cand.length < 3) continue;
    const sim = phoneticSimilarity(fold, cand);
    if (sim > best) best = sim;
    if (best >= 0.95) break;
  }
  return best;
}

function versionMatchesIndex(verToken, index) {
  const clean = foldDiacritics(verToken).replace(/^v/i, '');
  if (!clean) return true;
  if (index.versionSet.has(clean) || index.tokenNorms.has(clean)) return true;
  // Handle "4.6" matching spoken "4 6" or "46"
  if (clean.includes('.')) {
    const compact = clean.replace(/\./g, '');
    if (index.versionSet.has(compact) || index.tokenNorms.has(compact)) return true;
  }
  // Handle "3b" / "70b" when input has "70" + "b"
  const bMatch = clean.match(/^(\d+(?:\.\d+)?)b$/i);
  if (bMatch && index.tokenNorms.has(bMatch[1]) && (index.tokenNorms.has('b') || index.tokenNorms.has('billion'))) {
    return true;
  }
  return false;
}

function decomposeModelTerm(term) {
  const parts = splitParts(term);
  const families = [];
  const submodels = [];
  const variants = [];
  const versions = [];
  const otherBrands = [];

  for (const part of parts) {
    if (isVersionToken(part)) {
      versions.push(part);
    } else if (MODEL_FAMILIES.has(part)) {
      families.push(part);
    } else if (DISTINCTIVE_SUBMODELS.has(part)) {
      submodels.push(part);
      if (MODEL_VARIANTS.has(part)) variants.push(part);
    } else if (MODEL_VARIANTS.has(part)) {
      variants.push(part);
    } else if (!GENERIC_MODIFIERS.has(part) && part.length >= 3) {
      otherBrands.push(part);
    }
  }
  return { parts, families, submodels, variants, versions, otherBrands };
}

function scoreModelTerm(term, index, { strict = true } = {}) {
  const { families, submodels, variants, versions, otherBrands } = decomposeModelTerm(term);
  const anchors = families.length ? families : (submodels.length ? submodels : otherBrands);
  if (!anchors.length) return 0;

  // Check primary family/brand anchor OR distinctive submodel match in <input>.
  // When multiple families appear (e.g. "Codex GPT-5"), every family must match.
  let anchorScore = 0;
  if (families.length > 1) {
    let minFam = Infinity;
    for (const f of families) {
      const s = bestTokenMatchScore(f, index);
      const req = f.length <= 3 ? 0.95 : 0.78;
      if (s < req) return 0;
      if (s < minFam) minFam = s;
    }
    anchorScore = minFam;
  } else {
    for (const a of anchors) {
      const s = bestTokenMatchScore(a, index);
      if (s > anchorScore) anchorScore = s;
    }
  }
  // Also allow a distinctive submodel (e.g. "Opus" in input -> "Claude Opus") when no version is invented.
  let subAnchorScore = 0;
  for (const sub of submodels) {
    const s = bestTokenMatchScore(sub, index);
    if (s > subAnchorScore) subAnchorScore = s;
  }
  const effectiveAnchor = Math.max(anchorScore, subAnchorScore);
  const minAnchor = anchors.every((a) => a.length <= 3) ? 0.95 : 0.78;
  if (effectiveAnchor < minAnchor) return 0;

  // Every distinctive sub-model / variant token in the candidate MUST be grounded in <input>
  // so "Claude" never pulls in "Claude-3.5-Haiku" and "GPT-5" never pulls in "GPT-4o-mini".
  let matchedDetails = 0;
  for (const v of variants) {
    const threshold = v.length <= 3 ? 0.95 : 0.78;
    const score = bestTokenMatchScore(v, index);
    if (score < threshold) {
      if (strict) return 0;
    } else {
      matchedDetails += score;
    }
  }

  // Every version number in the candidate MUST be grounded in <input> (after spoken-number normalization).
  for (const ver of versions) {
    if (!versionMatchesIndex(ver, index)) {
      if (strict) return 0;
    } else {
      matchedDetails += 1.0;
    }
  }

  // Also check custom brand anchors for synthetic model terms like "Nebula-7B-Instruct".
  for (const brand of otherBrands) {
    const score = bestTokenMatchScore(brand, index);
    if (score < 0.78) return 0;
    matchedDetails += score;
  }

  return effectiveAnchor + matchedDetails * 0.5;
}

function scoreGeneralTerm(term, index) {
  const clean = foldDiacritics(term).trim();
  if (!clean || clean.length < 2) return 0;

  // Exact word/phrase substring match (word-bounded for short tokens).
  if (clean.length >= 4 && index.foldedRaw.includes(clean)) {
    return 1.2;
  }
  if (index.tokenNorms.has(clean)) {
    return 1.2;
  }

  // Concatenated phonetic match (catches "sim talk" -> "SimTalk", "tech no matrix" -> "Tecnomatix").
  const concatFold = phoneticFold(clean);
  if (concatFold.length >= 3) {
    if (index.windowFoldSet.has(concatFold)) return 1.05;
    let bestConcat = 0;
    for (const w of index.windowFoldList) {
      if (w.length < 3) continue;
      const sim = phoneticSimilarity(concatFold, w);
      if (sim > bestConcat) bestConcat = sim;
    }
    const threshold = concatFold.length <= 5 ? 0.8 : 0.78;
    if (bestConcat >= threshold) return bestConcat;
  }

  // Multi-word term: require at least one distinctive non-generic word to match strongly.
  const parts = splitParts(clean).filter((p) => p.length >= 4 && !GENERIC_MODIFIERS.has(p) && !COVERAGE_STOPWORDS.has(p));
  if (parts.length >= 2) {
    let hits = 0;
    let total = 0;
    for (const p of parts) {
      const s = bestTokenMatchScore(p, index);
      if (s >= 0.8) {
        hits += 1;
        total += s;
      }
    }
    if (hits > 0 && hits / parts.length >= 0.5) {
      return (total / parts.length) * 0.9;
    }
  }
  return 0;
}

/**
 * Filters and ranks background vocabulary terms against `rawInput`, returning only
 * phonetically or lexically relevant hints capped at `maxTerms`.
 */
function selectRelevantVocabulary(rawInput, terms = [], { maxTerms = DEFAULT_MAX_PROMPT_TERMS, projectName = '' } = {}) {
  if (!Array.isArray(terms) || !terms.length) return [];
  const index = buildInputIndex(rawInput);
  if (!index.rawTokens.length) return [];

  const projectKey = foldDiacritics(projectName).trim();
  const seen = new Set();
  const scored = [];

  for (let i = 0; i < terms.length; i += 1) {
    const term = String(terms[i] || '').replace(/\s+/g, ' ').trim();
    if (!term) continue;
    const k = term.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    // Avoid duplicating the active projectName already announced on its own line.
    if (projectKey && foldDiacritics(term) === projectKey) continue;

    const score = isModelLikeTerm(term)
      ? scoreModelTerm(term, index, { strict: true })
      : scoreGeneralTerm(term, index);
    if (score > 0) {
      scored.push({ term, score, order: i });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, Math.max(0, maxTerms)).map((item) => item.term);
}

/**
 * Filters learned `[misheard, correct]` aliases to those relevant to `rawInput`
 * (or targeting the active `projectName`), capped at `maxAliases`.
 */
function selectRelevantAliases(rawInput, aliases = [], { maxAliases = DEFAULT_MAX_PROMPT_ALIASES, projectName = '' } = {}) {
  if (!Array.isArray(aliases) || !aliases.length) return [];
  const index = buildInputIndex(rawInput);
  const projectKey = foldDiacritics(projectName).trim();
  const scored = [];
  const seen = new Set();

  for (let i = 0; i < aliases.length; i += 1) {
    const pair = aliases[i];
    if (!Array.isArray(pair) || pair.length < 2) continue;
    const wrong = String(pair[0] || '').trim();
    const right = String(pair[1] || '').trim();
    if (!wrong || !right) continue;
    const k = `${wrong.toLowerCase()}=>${right.toLowerCase()}`;
    if (seen.has(k)) continue;
    seen.add(k);

    const wrongScore = scoreGeneralTerm(wrong, index);
    const rightScore = isModelLikeTerm(right)
      ? scoreModelTerm(right, index, { strict: true })
      : scoreGeneralTerm(right, index);
    const isProjectAlias = Boolean(projectKey && foldDiacritics(right) === projectKey);
    const score = Math.max(wrongScore, rightScore, isProjectAlias ? 0.5 : 0);
    if (score > 0) {
      scored.push({ pair: [wrong, right], score, order: i });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.order - b.order);
  return scored.slice(0, Math.max(0, maxAliases)).map((item) => item.pair);
}

const TABLE_SEP_LINE_RE = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)+\|?\s*$/;
const SINGLE_COL_TABLE_SEP_RE = /^\s*\|\s*:?-{3,}:?\s*\|\s*$/;

function isTableSeparatorLine(line) {
  return TABLE_SEP_LINE_RE.test(line) || SINGLE_COL_TABLE_SEP_RE.test(line);
}

function isTableRowLine(line) {
  const trimmed = line.trim();
  if (!trimmed || !trimmed.includes('|')) return false;
  // Require at least one non-pipe, non-space character so bare pipes don't qualify.
  return /[^|\s]/.test(trimmed);
}

/** Finds line-index ranges `[start, end)` of Markdown GFM pipe tables outside fenced code blocks. */
function findMarkdownTableRanges(text) {
  const lines = String(text || '').split(/\r?\n/);
  const ranges = [];
  let inFence = false;
  let fenceChar = '';
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      if (!inFence) {
        inFence = true;
        fenceChar = fenceMatch[1][0];
      } else if (fenceMatch[1][0] === fenceChar) {
        inFence = false;
        fenceChar = '';
      }
      i += 1;
      continue;
    }
    if (!inFence && i + 1 < lines.length && isTableRowLine(line) && isTableSeparatorLine(lines[i + 1])) {
      const start = i;
      let end = i + 2;
      while (end < lines.length && isTableRowLine(lines[end])) {
        end += 1;
      }
      ranges.push([start, end]);
      i = end;
      continue;
    }
    i += 1;
  }
  return { lines, ranges };
}

function containsMarkdownTable(text) {
  return findMarkdownTableRanges(text).ranges.length > 0;
}

function hasExplicitTableIntent(text) {
  return TABLE_INTENT_RE.test(String(text || ''));
}

function stripMarkdownTables(text) {
  const { lines, ranges } = findMarkdownTableRanges(text);
  if (!ranges.length) return String(text || '').trim();
  const skip = new Set();
  for (const [start, end] of ranges) {
    for (let idx = start; idx < end; idx += 1) skip.add(idx);
  }
  const kept = lines.filter((_, idx) => !skip.has(idx));
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Extracts canonical AI model identifiers plus any verbatim model-like terms from `vocabulary`. */
function extractModelMentions(text, vocabulary = []) {
  const source = String(text || '');
  if (!source) return [];
  const found = [];
  const seen = new Set();
  const push = (val) => {
    const clean = String(val || '').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const k = clean.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    found.push(clean);
  };

  for (const match of source.matchAll(CANONICAL_MODEL_RE)) {
    push(match[0]);
  }

  if (Array.isArray(vocabulary) && vocabulary.length) {
    const lowerSource = source.toLowerCase();
    for (const rawTerm of vocabulary) {
      const term = String(rawTerm || '').trim();
      if (!term || !isModelLikeTerm(term)) continue;
      const termLower = term.toLowerCase();
      if (!lowerSource.includes(termLower)) continue;
      if (found.some((existing) => existing.toLowerCase().includes(termLower))) continue;
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`(?:^|[^\\p{L}\\p{N}_-])${escaped}(?=$|[^\\p{L}\\p{N}_-])`, 'iu');
      if (re.test(source)) push(term);
    }
  }
  return found;
}

/** Returns true if `mention` is phonetically or lexically grounded in `rawInput` (or an explicit alias). */
function isModelMentionGrounded(mention, rawInput, aliases = []) {
  const cleanMention = String(mention || '').trim();
  if (!cleanMention) return true;
  const index = buildInputIndex(rawInput);
  if (!index.rawTokens.length) return false;

  // Direct substring match in rawInput.
  if (index.foldedRaw.includes(foldDiacritics(cleanMention))) return true;

  // Check if a learned alias explicitly maps a spoken mishearing present in rawInput to this mention.
  if (Array.isArray(aliases)) {
    const mentionFold = foldDiacritics(cleanMention);
    for (const pair of aliases) {
      if (!Array.isArray(pair) || pair.length < 2) continue;
      if (foldDiacritics(pair[1]).trim() === mentionFold && scoreGeneralTerm(pair[0], index) >= 0.8) {
        return true;
      }
    }
  }

  return scoreModelTerm(cleanMention, index, { strict: true }) > 0;
}

/** Finds model identifiers present in `output` that have no grounding in `rawInput`. */
function findHallucinatedModelMentions(rawInput, output, { dictionaryTerms = [], aliases = [] } = {}) {
  const mentions = extractModelMentions(output, dictionaryTerms);
  const ungrounded = [];
  for (const mention of mentions) {
    if (!isModelMentionGrounded(mention, rawInput, aliases)) {
      ungrounded.push(mention);
    }
  }
  return ungrounded;
}

function contentCoverage(rawInput, candidateOutput) {
  const rawTokens = splitParts(rawInput).filter((t) => t.length >= 3 && !COVERAGE_STOPWORDS.has(t));
  if (!rawTokens.length) return 1;
  const outIndex = buildInputIndex(candidateOutput);
  let covered = 0;
  for (const tok of rawTokens) {
    if (bestTokenMatchScore(tok, outIndex) >= 0.78) covered += 1;
  }
  return covered / rawTokens.length;
}

/**
 * Deterministic post-cleanup guard.
 * Protects against:
 * 1. Unsolicited Markdown pipe tables when neither rawInput nor customPrompt has a table or table-intent cue.
 * 2. Ungrounded / hallucinated model identifiers bled in from background vocabulary or LLM priors.
 *
 * Returns `{ text, triggered, reasons, action, blockedModels }`.
 */
function guardCleanupOutput(rawInput, cleanedOutput, { dictionaryTerms = [], aliases = [], customPrompt = '' } = {}) {
  const raw = String(rawInput || '').trim();
  const out = String(cleanedOutput || '').trim();
  if (!out) {
    return { text: out, triggered: false, reasons: [], action: 'pass', blockedModels: [] };
  }

  const reasons = [];
  let candidate = out;
  let action = 'pass';

  const outputHasTable = containsMarkdownTable(candidate);
  const tableAllowed = containsMarkdownTable(raw) || hasExplicitTableIntent(raw) || hasExplicitTableIntent(customPrompt);

  if (outputHasTable && !tableAllowed) {
    reasons.push('unsolicited_markdown_table');
    const stripped = stripMarkdownTables(candidate);
    const strippedHallucinations = findHallucinatedModelMentions(raw, stripped, { dictionaryTerms, aliases });
    const coverage = stripped ? contentCoverage(raw, stripped) : 0;
    const preservesProse = Boolean(
      stripped
      && strippedHallucinations.length === 0
      && coverage >= 0.7
      && stripped.length >= raw.length * 0.55,
    );
    if (preservesProse) {
      candidate = stripped;
      action = 'strip_unsolicited_table';
    } else {
      const blockedModels = findHallucinatedModelMentions(raw, out, { dictionaryTerms, aliases });
      if (blockedModels.length) reasons.push('hallucinated_model_name');
      return {
        text: raw,
        triggered: true,
        reasons,
        action: 'fallback_raw',
        blockedModels,
      };
    }
  }

  const blockedModels = findHallucinatedModelMentions(raw, candidate, { dictionaryTerms, aliases });
  if (blockedModels.length) {
    reasons.push('hallucinated_model_name');
    return {
      text: raw,
      triggered: true,
      reasons,
      action: 'fallback_raw',
      blockedModels,
    };
  }

  return {
    text: candidate,
    triggered: reasons.length > 0,
    reasons,
    action,
    blockedModels: [],
  };
}

module.exports = {
  DEFAULT_MAX_PROMPT_TERMS,
  DEFAULT_MAX_PROMPT_ALIASES,
  phoneticFold,
  normalizeSpokenNumbers,
  isModelLikeTerm,
  selectRelevantVocabulary,
  selectRelevantAliases,
  containsMarkdownTable,
  hasExplicitTableIntent,
  stripMarkdownTables,
  extractModelMentions,
  isModelMentionGrounded,
  findHallucinatedModelMentions,
  guardCleanupOutput,
};
