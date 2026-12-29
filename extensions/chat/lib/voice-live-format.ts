'use strict';

// Fast, zero-LLM deterministic live speech formatter for real-time dictation
// (runs synchronously on both gray interim frames and committed phrases in < 1 ms).
//
// Pipeline per utterance (protected spans like code, URLs, paths, @mentions, /commands are preserved):
//   1. Bilingual EN + DE hesitation filler & stutter scrubber + orphaned punctuation repair
//   2. Bilingual EN + DE Inverse Text Normalization (numbers, decimals, years, %, units, currency, versions)
//   3. Mid-sentence breath-pause clause stitcher (fixes bogus periods after dangling words)
//   4. Full-dictionary live spelling, alias & phonetic correction (optional injected corrector)

const PROTECTED_RE = /```[\s\S]*?(?:```|$)|`[^`\r\n]+`|https?:\/\/[^\s<>()]+|\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|(?:[A-Za-z]:\\|\/(?:[\w.-]+\/)+)[^\s<>()]+|(?:^|(?<=\s))[@/][A-Za-z0-9._:/-]+/g;

// Words that almost never legally end a sentence before a breath-pause period.
const DANGLING_CLAUSE_WORDS = new Set([
  // English
  'a', 'an', 'the', 'my', 'our', 'your', 'his', 'her', 'its', 'their', 'this', 'these', 'those',
  'i', 'we', 'you', 'he', 'she', 'they',
  'and', 'but', 'or', 'nor', 'so', 'yet', 'because', 'since', 'while', 'when', 'if', 'unless', 'until', 'although', 'though', 'whereas',
  'that', 'which', 'who', 'whom', 'whose', 'where',
  'to', 'for', 'with', 'without', 'from', 'into', 'onto', 'of', 'in', 'on', 'at', 'by', 'about', 'through', 'between', 'among', 'under', 'over', 'than', 'as',
  'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must',
  'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'do', 'does', 'did',
  // German
  'der', 'die', 'das', 'den', 'dem', 'des', 'ein', 'eine', 'einen', 'einem', 'einer', 'eines',
  'mein', 'meine', 'dein', 'deine', 'unser', 'unsere', 'ihr', 'ihre',
  'ich', 'du', 'er', 'sie', 'es', 'wir', 'man',
  'und', 'oder', 'aber', 'denn', 'weil', 'dass', 'ob', 'wenn', 'falls', 'während', 'bevor', 'nachdem', 'sobald', 'obwohl', 'damit',
  'mit', 'ohne', 'für', 'von', 'vom', 'zu', 'zum', 'zur', 'im', 'am', 'auf', 'aus', 'bei', 'beim', 'nach', 'über', 'unter', 'vor', 'zwischen', 'durch', 'gegen', 'als', 'wie',
  'kann', 'können', 'könnte', 'soll', 'sollen', 'sollte', 'muss', 'müssen', 'will', 'wollen', 'wird', 'werden', 'wurde', 'ist', 'sind', 'war', 'hat', 'haben', 'hatte',
]);

// High-frequency English words that strongly indicate "um" is an English filler, not the German preposition "um".
const EN_CONTEXT_AFTER_UM = new Set([
  'i', 'we', 'you', 'he', 'she', 'it', 'they', 'this', 'that', 'these', 'those', 'there', 'here',
  'the', 'a', 'an', 'my', 'our', 'your', 'and', 'but', 'or', 'so', 'then', 'if', 'when', 'while', 'because',
  'to', 'for', 'with', 'in', 'on', 'of', 'at', 'from', 'about', 'into', 'just', 'like', 'actually', 'basically',
  'honestly', 'really', 'probably', 'maybe', 'also', 'still', 'even', 'only', 'not', 'no', 'yes', 'yeah', 'okay', 'ok', 'right',
  'can', 'could', 'will', 'would', 'should', 'do', 'does', 'did', 'have', 'has', 'had', 'is', 'are', 'was', 'were',
  'make', 'get', 'let', 'go', 'see', 'look', 'use', 'need', 'want', 'think', 'know', 'add', 'fix', 'change', 'build', 'check', 'put', 'set', 'keep', 'try', 'give', 'take', 'say', 'tell', 'show', 'open', 'run', 'stop', 'start', 'send',
  'what', 'which', 'who', 'where', 'why', 'how',
]);

const EN_CONTEXT_BEFORE_UM = new Set([
  'i', 'we', 'you', 'it', 'they', 'that', 'this', 'so', 'and', 'but', 'or', 'like', 'just', 'then', 'now',
  'to', 'for', 'with', 'of', 'in', 'on', 'about', 'is', 'are', 'was', 'were', 'be', 'have', 'can', 'could', 'would', 'should',
  'okay', 'ok', 'yeah', 'yes', 'no', 'well', 'right', 'actually', 'basically', 'honestly', 'maybe', 'really', 'think', 'mean', 'saying', 'using', 'doing', 'want', 'need', 'have', 'because', 'when', 'if', 'what', 'how',
]);

// Words immediately after German preposition "um" (never strip "um" before these).
const DE_PREP_AFTER_UM = new Set([
  'zu', 'den', 'die', 'das', 'dem', 'der', 'des', 'ein', 'eine', 'einen', 'einem', 'einer', 'eines',
  'uns', 'mich', 'dich', 'sich', 'euch', 'ihn', 'ihnen', 'ihr', 'wie', 'was', 'wen', 'welches', 'welche', 'welchen',
  'so', 'etwa', 'circa', 'ca', 'punkt', 'halb', 'viertel', 'dreiviertel', 'uhr', 'null', 'eins', 'zwei', 'drei',
  'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn', 'elf', 'zwölf', 'dreizehn', 'vierzehn', 'fünfzehn',
  'sechzehn', 'siebzehn', 'achtzehn', 'neunzehn', 'zwanzig',
]);

// Words that are almost always accidental stutters when repeated verbatim back-to-back.
const STUTTER_WORDS = new Set([
  // English
  'a', 'an', 'the', 'i', 'we', 'you', 'he', 'she', 'it', 'they', 'this', 'that', 'these', 'those',
  'to', 'of', 'in', 'on', 'at', 'for', 'with', 'from', 'by', 'as', 'into', 'about',
  'and', 'but', 'or', 'so', 'if', 'when', 'while', 'because', 'than', 'then',
  'is', 'are', 'was', 'were', 'be', 'been', 'am', 'have', 'has', 'had', 'do', 'does', 'did',
  'can', 'could', 'will', 'would', 'should', 'must', 'may', 'might', 'just', 'like', 'not', 'my', 'our', 'your', 'its', 'their',
  // German
  'ich', 'du', 'er', 'sie', 'es', 'wir', 'ihr', 'man', 'der', 'die', 'das', 'den', 'dem', 'des',
  'ein', 'eine', 'einen', 'einem', 'einer', 'und', 'oder', 'aber', 'weil', 'dass', 'wenn', 'also',
  'zu', 'zum', 'zur', 'mit', 'für', 'von', 'vom', 'im', 'am', 'auf', 'aus', 'bei', 'in', 'an',
  'ist', 'sind', 'war', 'hat', 'haben', 'kann', 'können', 'will', 'muss', 'soll', 'nicht',
]);

// Unambiguous hesitation fillers in both English and German.
const HARD_FILLERS = new Set(['uh', 'uhh', 'uhhh', 'uhm', 'umm', 'ummm', 'erm', 'er', 'ah', 'ahh', 'äh', 'ähh', 'ähm', 'hm', 'hmm', 'mhm']);

const EN_UNITS: Record<string, number> = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const EN_TENS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const EN_SCALES: Record<string, number> = {
  hundred: 100, thousand: 1000,
};

const DE_UNITS: Record<string, number> = {
  null: 0, eins: 1, ein: 1, eine: 1, zwei: 2, zwo: 2, drei: 3, vier: 4, fünf: 5, fuenf: 5,
  sechs: 6, sieben: 7, acht: 8, neun: 9, zehn: 10, elf: 11, zwölf: 12, zwoelf: 12,
  dreizehn: 13, vierzehn: 14, fünfzehn: 15, fuenfzehn: 15, sechzehn: 16, siebzehn: 17, achtzehn: 18, neunzehn: 19,
};
const DE_TENS: Record<string, number> = {
  zwanzig: 20, dreißig: 30, dreissig: 30, vierzig: 40, fünfzig: 50, fuenfzig: 50,
  sechzig: 60, siebzig: 70, achtzig: 80, neunzig: 90,
};

// Context labels that make even small numbers (0-9) natural as digits ("level 2", "step 3", "option 1").
const NUMBER_LABEL_PREFIXES = new Set([
  'level', 'detail', 'stage', 'step', 'phase', 'layer', 'tier', 'option', 'concept', 'variant',
  'version', 'v', 'part', 'chapter', 'section', 'slide', 'page', 'line', 'row', 'column', 'col',
  'port', 'node', 'item', 'task', 'rule', 'slice', 'round', 'attempt', 'pass', 'rank', 'mode',
  'punkt', 'schritt', 'stufe', 'ebene', 'phase', 'option', 'kapitel', 'seite', 'zeile', 'teil',
]);

// Spoken units that follow a number (compact to standard symbol/unit).
const UNIT_PATTERNS: Array<{ re: RegExp; fmt: (num: string) => string }> = [
  { re: /^(?:percent|per\s+cent|prozent)\b/i, fmt: (n) => `${n}%` },
  { re: /^(?:milliseconds?|millisekunden?|msec)\b/i, fmt: (n) => `${n} ms` },
  { re: /^(?:microseconds?|mikrosekunden?)\b/i, fmt: (n) => `${n} µs` },
  { re: /^(?:nanoseconds?|nanosekunden?)\b/i, fmt: (n) => `${n} ns` },
  { re: /^(?:seconds?|sekunden?)\b/i, fmt: (n) => `${n} s` },
  { re: /^(?:minutes?|minuten?)\b/i, fmt: (n) => `${n} min` },
  { re: /^(?:hours?|stunden?)\b/i, fmt: (n) => `${n} h` },
  { re: /^(?:pixels?|px)\b/i, fmt: (n) => `${n}px` },
  { re: /^(?:kilohertz|khz)\b/i, fmt: (n) => `${n} kHz` },
  { re: /^(?:megahertz|mhz)\b/i, fmt: (n) => `${n} MHz` },
  { re: /^(?:gigahertz|ghz)\b/i, fmt: (n) => `${n} GHz` },
  { re: /^(?:hertz|hz)\b/i, fmt: (n) => `${n} Hz` },
  { re: /^(?:terabytes?|tb)\b/i, fmt: (n) => `${n} TB` },
  { re: /^(?:gigabytes?|gb)\b/i, fmt: (n) => `${n} GB` },
  { re: /^(?:megabytes?|mb)\b/i, fmt: (n) => `${n} MB` },
  { re: /^(?:kilobytes?|kb)\b/i, fmt: (n) => `${n} KB` },
  { re: /^(?:millimeters?|millimetres?|millimetern?)\b/i, fmt: (n) => `${n} mm` },
  { re: /^(?:centimeters?|centimetres?|zentimetern?|zentimeter)\b/i, fmt: (n) => `${n} cm` },
  { re: /^(?:kilometers?|kilometres?|kilometern?)\b/i, fmt: (n) => `${n} km` },
  { re: /^(?:meters?|metres?|metern?)\b/i, fmt: (n) => `${n} m` },
  { re: /^(?:kilograms?|kilogramm)\b/i, fmt: (n) => `${n} kg` },
  { re: /^(?:grams?|gramm)\b/i, fmt: (n) => `${n} g` },
  { re: /^(?:degrees?|grad)\b/i, fmt: (n) => `${n}°` },
  { re: /^(?:euros?|eur)\b/i, fmt: (n) => `${n} €` },
  { re: /^(?:dollars?|usd)\b/i, fmt: (n) => `$${n}` },
];

const FOLLOWING_UNIT_HINT_RE = /^(?:percent|per\s+cent|prozent|million|billion|millionen|milliarden|milliseconds?|millisekunden?|microseconds?|mikrosekunden?|nanoseconds?|nanosekunden?|seconds?|sekunden?|minutes?|minuten?|hours?|stunden?|days?|tage|tagen|weeks?|wochen|months?|monate|monaten|years?|jahre|jahren|pixels?|px|kilohertz|khz|megahertz|mhz|gigahertz|ghz|hertz|hz|terabytes?|tb|gigabytes?|gb|megabytes?|mb|kilobytes?|kb|bytes?|millimeters?|millimetres?|millimetern?|centimeters?|centimetres?|zentimetern?|zentimeter|kilometers?|kilometres?|kilometern?|meters?|metres?|metern?|kilograms?|kilogramm|grams?|gramm|degrees?|grad|euros?|eur|dollars?|usd|uhr|am|pm|x|times|mal|fps|dpi|tokens?|words?|items?|nodes?|files?|lines?|rows?|cols?|columns?|tabs?|cards?|blocks?|steps?|stages?|layers?|models?|agents?|accounts?|devices?|users?|tests?|errors?|bugs?|issues?|warnings?|commits?|branches?|prs?)\b/i;

function isAcronymOrMixedCase(word: string): boolean {
  if (/^[A-Z0-9]{2,}$/.test(word)) return true; // UI, API, LLM, ITN, CSS
  if (/[a-z][A-Z]/.test(word)) return true; // aiChatPanel, GitHub, Onshape
  if (/\d/.test(word)) return true;
  return false;
}

function lowercaseFirst(word: string): string {
  if (!word || word === 'I' || word === "I'm" || word === "I've" || word === "I'll" || word === "I'd" || isAcronymOrMixedCase(word)) {
    return word;
  }
  return word[0].toLowerCase() + word.slice(1);
}

function uppercaseFirst(word: string): string {
  if (!word) return word;
  return word[0].toUpperCase() + word.slice(1);
}

/** Parses a single German compound number word (e.g. "dreiundzwanzig" -> 23, "zweitausendsechsundzwanzig" -> 2026). */
function parseGermanCompoundNumber(raw: string): number | null {
  const s = raw.toLowerCase().trim();
  if (!s || !/^[a-zäöüß]+$/.test(s)) return null;
  if (s in DE_UNITS) return DE_UNITS[s];
  if (s in DE_TENS) return DE_TENS[s];
  if (s === 'hundert' || s === 'einhundert') return 100;
  if (s === 'tausend' || s === 'eintausend') return 1000;

  let rest = s;
  let total = 0;
  let matched = false;

  const tIdx = rest.indexOf('tausend');
  if (tIdx >= 0) {
    const before = rest.slice(0, tIdx);
    const mult = before === '' || before === 'ein' ? 1 : parseGermanCompoundNumber(before);
    if (mult === null || mult <= 0 || mult >= 1000) return null;
    total += mult * 1000;
    rest = rest.slice(tIdx + 'tausend'.length);
    matched = true;
    if (!rest) return total;
  }

  const hIdx = rest.indexOf('hundert');
  if (hIdx >= 0) {
    const before = rest.slice(0, hIdx);
    const mult = before === '' || before === 'ein' ? 1 : parseGermanUnder100(before);
    if (mult === null || mult <= 0 || mult >= 100) return null;
    total += mult * 100;
    rest = rest.slice(hIdx + 'hundert'.length);
    matched = true;
    if (!rest) return total;
  }

  const under = parseGermanUnder100(rest);
  if (under === null) return null;
  return matched ? total + under : under;
}

function parseGermanUnder100(s: string): number | null {
  if (!s) return null;
  if (s in DE_UNITS) return DE_UNITS[s];
  if (s in DE_TENS) return DE_TENS[s];
  const undIdx = s.indexOf('und');
  if (undIdx > 0) {
    const unitPart = s.slice(0, undIdx);
    const tensPart = s.slice(undIdx + 3);
    const unit = unitPart === 'ein' ? 1 : DE_UNITS[unitPart];
    const tens = DE_TENS[tensPart];
    if (unit !== undefined && unit >= 1 && unit <= 9 && tens !== undefined) {
      return tens + unit;
    }
  }
  return null;
}

/** Parses an English number token sequence (e.g. ["twenty", "five"], ["two", "thousand", "twenty", "six"]). */
function parseEnglishNumberTokens(words: string[]): { value: number; consumed: number; isYear?: boolean } | null {
  if (!words.length) return null;

  // Special spoken year forms: "twenty twenty-six" -> 2026, "nineteen ninety-nine" -> 1999.
  if (words.length >= 2) {
    const w0 = words[0];
    const w1 = words[1];
    if ((w0 === 'twenty' || w0 === 'nineteen') && (w1 in EN_TENS || (w1 in EN_UNITS && EN_UNITS[w1] >= 10))) {
      const century = w0 === 'twenty' ? 20 : 19;
      if (w1 in EN_TENS) {
        const w2 = words[2];
        if (w2 && w2 in EN_UNITS && EN_UNITS[w2] >= 1 && EN_UNITS[w2] <= 9) {
          return { value: century * 100 + EN_TENS[w1] + EN_UNITS[w2], consumed: 3, isYear: true };
        }
        return { value: century * 100 + EN_TENS[w1], consumed: 2, isYear: true };
      }
      if (w1 in EN_UNITS && EN_UNITS[w1] >= 10) {
        return { value: century * 100 + EN_UNITS[w1], consumed: 2, isYear: true };
      }
    }
  }

  let total = 0;
  let current = 0;
  let consumed = 0;
  let sawNumber = false;
  let lastKind: 'none' | 'unit' | 'teen' | 'tens' | 'hundred' | 'scale' = 'none';

  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === 'and' && sawNumber && (lastKind === 'hundred' || lastKind === 'scale') && i + 1 < words.length) {
      const next = words[i + 1];
      if (next in EN_UNITS || next in EN_TENS) {
        consumed = i + 1;
        continue;
      }
      break;
    }
    if (w === 'a' && i === 0 && words[1] && words[1] in EN_SCALES) {
      current = 1;
      sawNumber = true;
      lastKind = 'unit';
      consumed = i + 1;
      continue;
    }
    if (w === 'oh' && i === 0) break; // standalone "oh" is an interjection, not 0

    if (w in EN_UNITS) {
      const v = EN_UNITS[w];
      if (lastKind === 'tens' && v >= 1 && v <= 9) {
        current += v;
        lastKind = 'unit';
      } else if (lastKind === 'none' || lastKind === 'hundred' || lastKind === 'scale') {
        current += v;
        lastKind = v >= 10 ? 'teen' : 'unit';
      } else {
        break;
      }
      sawNumber = true;
      consumed = i + 1;
      continue;
    }
    if (w in EN_TENS) {
      if (lastKind === 'none' || lastKind === 'hundred' || lastKind === 'scale') {
        current += EN_TENS[w];
        lastKind = 'tens';
        sawNumber = true;
        consumed = i + 1;
        continue;
      }
      break;
    }
    if (w === 'hundred') {
      if (!sawNumber) {
        current = 100;
      } else if (lastKind === 'unit' || lastKind === 'teen' || lastKind === 'tens') {
        current *= 100;
      } else {
        break;
      }
      lastKind = 'hundred';
      sawNumber = true;
      consumed = i + 1;
      continue;
    }
    if (w in EN_SCALES) {
      const scale = EN_SCALES[w];
      if (!sawNumber) {
        total += scale;
      } else {
        total += (current || 1) * scale;
        current = 0;
      }
      lastKind = 'scale';
      sawNumber = true;
      consumed = i + 1;
      continue;
    }
    break;
  }

  if (!sawNumber || consumed === 0) return null;
  // Don't leave a dangling trailing "and".
  while (consumed > 0 && words[consumed - 1] === 'and') consumed -= 1;
  if (consumed === 0) return null;
  return { value: total + current, consumed };
}

/** Stage 1: Strips EN+DE hesitation fillers, repairs breath-pause punctuation splits, and removes word stutters. */
function scrubFillersAndStutters(segment: string): string {
  if (!segment || !segment.trim()) return segment;
  let text = segment;

  // 1a. Collapse repeated 2-word stutters: "I want I want" -> "I want", "we can we can" -> "we can".
  text = text.replace(
    /(?<![\p{L}\p{N}_])((?:I|we|you|it|they|he|she|so|and|but|to|that|this|ich|wir|es|das|und|wenn)\s+[\p{L}'’]{2,12})(?:,?\s+)\1(?![\p{L}\p{N}_])/giu,
    '$1',
  );

  // 1b. Collapse immediate single-word stutters on function words: "it it" -> "it", "the, the" -> "the".
  text = text.replace(
    /(?<![\p{L}\p{N}_])([\p{L}'’]+)(?:\s+|,\s+)\1(?![\p{L}\p{N}_])/giu,
    (full, word: string) => (STUTTER_WORDS.has(word.toLowerCase()) ? word : full),
  );

  // 1c. Tokenize words with positions so filler removal is context-aware (especially for bilingual "um").
  const wordRe = /[\p{L}]+(?:['’-][\p{L}]+)?/gu;
  const tokens: Array<{ raw: string; lower: string; start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = wordRe.exec(text)) !== null) {
    tokens.push({ raw: m[0], lower: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });
  }
  if (!tokens.length) return text;

  const drop = new Array<boolean>(tokens.length).fill(false);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (HARD_FILLERS.has(tok.lower)) {
      drop[i] = true;
      continue;
    }
    if (tok.lower === 'um') {
      const prev = i > 0 ? tokens[i - 1] : null;
      const next = i + 1 < tokens.length ? tokens[i + 1] : null;
      const beforeGap = prev ? text.slice(prev.end, tok.start) : text.slice(0, tok.start);
      const afterGap = next ? text.slice(tok.end, next.start) : text.slice(tok.end);
      const nextIsDePrepTarget = Boolean(
        (next && DE_PREP_AFTER_UM.has(next.lower))
        || /^\s+\d/.test(afterGap),
      );
      if (nextIsDePrepTarget) continue;

      const isolatedByPunct = (/[.,;:!?—–-]\s*$/.test(beforeGap) || !prev) && (/^\s*[.,;:!?—–-]/.test(afterGap) || !next);
      const afterSentenceBreak = /[.!?]\s+$/.test(beforeGap) || !prev;
      const commaAfter = /^\s*,/.test(afterGap);
      const enAfter = Boolean(next && EN_CONTEXT_AFTER_UM.has(next.lower));
      const enBefore = Boolean(prev && EN_CONTEXT_BEFORE_UM.has(prev.lower));
      if (isolatedByPunct || (afterSentenceBreak && (commaAfter || enAfter)) || enAfter || enBefore) {
        drop[i] = true;
      }
    }
  }

  if (drop.some(Boolean)) {
    let out = '';
    let cursor = 0;
    let capitalizeNext = false;
    let lowercaseNext = false;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!drop[i]) {
        let gap = text.slice(cursor, tok.start);
        let word = tok.raw;
        if (capitalizeNext) {
          word = uppercaseFirst(word);
          capitalizeNext = false;
        } else if (lowercaseNext) {
          word = lowercaseFirst(word);
          lowercaseNext = false;
        }
        out += gap + word;
        cursor = tok.end;
        continue;
      }

      // Dropping token `i`: inspect surrounding punctuation so we don't leave orphaned commas or broken periods.
      let gapBefore = text.slice(cursor, tok.start);
      const nextTok = i + 1 < tokens.length ? tokens[i + 1] : null;
      const gapAfter = nextTok ? text.slice(tok.end, nextTok.start) : text.slice(tok.end);

      // Look back at the last kept word before this filler.
      const prevKeptMatch = (out + gapBefore).match(/([\p{L}\p{N}]+)\s*([.,;:!?]*)\s*$/u);
      const prevWordLower = prevKeptMatch ? prevKeptMatch[1].toLowerCase() : '';
      const prevPunct = prevKeptMatch ? prevKeptMatch[2] : '';

      // Case 1: Breath-pause split right before a filler ("so that we. Um can Do it." -> "so that we can do it.")
      if (prevPunct === '.' && DANGLING_CLAUSE_WORDS.has(prevWordLower) && nextTok) {
        const combined = out + gapBefore;
        const trimmed = combined.replace(/\.\s*$/, '');
        out = trimmed;
        cursor = tok.end;
        // Consume any comma right after the dropped filler.
        if (/^\s*,\s*/.test(gapAfter)) {
          cursor += gapAfter.match(/^\s*,\s*/)![0].length;
        } else if (/^\s+/.test(gapAfter)) {
          cursor += gapAfter.match(/^\s+/)![0].length;
        }
        out += ' ';
        lowercaseNext = true;
        continue;
      }

      // Case 2: Filler at start of sentence ("Um, make it faster" -> "Make it faster").
      const atSentenceStart = !out.trim() || /[.!?]\s*$/.test(out + gapBefore);
      if (atSentenceStart) {
        out += gapBefore;
        cursor = tok.end;
        const trailingPunct = gapAfter.match(/^\s*[,;:.!?—–-]\s*/);
        if (trailingPunct) cursor += trailingPunct[0].length;
        else {
          const trailingSpace = gapAfter.match(/^\s+/);
          if (trailingSpace) cursor += trailingSpace[0].length;
        }
        capitalizeNext = true;
        continue;
      }

      // Case 3: Mid-sentence filler (", uh, " or " uh " -> ", " or " ").
      const hasCommaBefore = /,\s*$/.test(gapBefore);
      const hasCommaAfter = /^\s*,/.test(gapAfter);
      if (hasCommaBefore && hasCommaAfter) {
        out += gapBefore.replace(/,\s*$/, ',');
        cursor = tok.end + gapAfter.match(/^\s*,/)![0].length;
      } else if (hasCommaBefore && /^\s*[.!?]/.test(gapAfter)) {
        out += gapBefore.replace(/,\s*$/, '');
        cursor = tok.end;
      } else if (hasCommaBefore) {
        out += gapBefore.replace(/,\s*$/, '');
        cursor = tok.end;
      } else if (hasCommaAfter) {
        out += gapBefore;
        cursor = tok.end + gapAfter.match(/^\s*,/)![0].length;
      } else {
        out += gapBefore;
        cursor = tok.end;
        if (/\s$/.test(out) && /^\s+/.test(gapAfter)) {
          cursor += gapAfter.match(/^\s+/)![0].length;
        }
      }
    }
    out += text.slice(cursor);
    text = out;
  }

  // 1d. Fix breath-split periods even without a filler: "so that we. Can do it." -> "so that we can do it."
  text = text.replace(
    /(?<![\p{L}\p{N}_])([\p{L}]+)\.\s+([\p{L}][\p{L}'’-]*)/gu,
    (full, prevWord: string, nextWord: string) => {
      if (!DANGLING_CLAUSE_WORDS.has(prevWord.toLowerCase())) return full;
      // Don't stitch if nextWord is a sentence-leading discourse marker that usually starts a new thought.
      const nextLower = nextWord.toLowerCase();
      if (['however', 'also', 'actually', 'okay', 'ok', 'yes', 'no', 'wait', 'please', 'thanks', 'sorry', 'ja', 'nein', 'danke', 'bitte'].includes(nextLower)) {
        return full;
      }
      return `${prevWord} ${lowercaseFirst(nextWord)}`;
    },
  );

  // 1e. Clean up spacing and orphaned punctuation.
  text = text
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,\s*,+/g, ',')
    .replace(/^\s*[,;:]\s+/, '')
    .replace(/\s{2,}/g, ' ');

  return text;
}

/** Stage 2: Bilingual EN + DE Inverse Text Normalization for spoken numbers, decimals, versions, and units. */
function normalizeSpokenNumbersAndUnits(segment: string): string {
  if (!segment || !segment.trim()) return segment;
  let text = segment;

  // 2a. Spoken version shorthand: "version three" -> "v3", "v three" -> "v3", "Version zwei Komma fünf" -> "v2.5".
  text = text.replace(
    /\b(?:version|v)\s+(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|null|eins|zwei|zwo|drei|vier|fünf|fuenf|sechs|sieben|acht|neun|zehn|\d+)(?:\s+(?:point|dot|komma)\s+(zero|one|two|three|four|five|six|seven|eight|nine|null|eins|zwei|zwo|drei|vier|fünf|fuenf|sechs|sieben|acht|neun|\d+))?\b/gi,
    (_full, major: string, minor?: string) => {
      const mLow = major.toLowerCase();
      const maj = /^\d+$/.test(major) ? major : String(EN_UNITS[mLow] ?? DE_UNITS[mLow] ?? major);
      if (minor !== undefined) {
        const nLow = minor.toLowerCase();
        const min = /^\d+$/.test(minor) ? minor : String(EN_UNITS[nLow] ?? DE_UNITS[nLow] ?? minor);
        return `v${maj}.${min}`;
      }
      return `v${maj}`;
    },
  );

  // 2b. Spoken English decimals: "three point five" -> "3.5", "zero point zero five" -> "0.05".
  text = text.replace(
    /\b((?:(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\s-]+(?:one|two|three|four|five|six|seven|eight|nine))?)|\d+)\s+point\s+((?:zero|oh|one|two|three|four|five|six|seven|eight|nine)(?:\s+(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)){0,3}|\d+)\b/gi,
    (full, intRaw: string, fracRaw: string) => {
      const intVal = /^\d+$/.test(intRaw)
        ? intRaw
        : (() => {
          const parts = intRaw.toLowerCase().split(/[\s-]+/).filter(Boolean);
          const parsed = parseEnglishNumberTokens(parts);
          return parsed && parsed.consumed === parts.length ? String(parsed.value) : null;
        })();
      if (intVal === null) return full;
      const fracVal = /^\d+$/.test(fracRaw.trim())
        ? fracRaw.trim()
        : fracRaw.toLowerCase().trim().split(/\s+/).map((w) => String(EN_UNITS[w] ?? '')).join('');
      if (!fracVal) return full;
      return `${intVal}.${fracVal}`;
    },
  );

  // 2c. Spoken German decimals: "drei Komma fünf" -> "3,5", "null Komma null fünf" -> "0,05".
  text = text.replace(
    /\b([a-zäöüß]+|\d+)\s+komma\s+((?:null|eins|ein|zwei|zwo|drei|vier|fünf|fuenf|sechs|sieben|acht|neun)(?:\s+(?:null|eins|ein|zwei|zwo|drei|vier|fünf|fuenf|sechs|sieben|acht|neun)){0,3}|\d+)\b/gi,
    (full, intRaw: string, fracRaw: string) => {
      const intVal = /^\d+$/.test(intRaw)
        ? intRaw
        : (() => {
          const v = parseGermanCompoundNumber(intRaw);
          return v !== null ? String(v) : null;
        })();
      if (intVal === null) return full;
      const fracVal = /^\d+$/.test(fracRaw.trim())
        ? fracRaw.trim()
        : fracRaw.toLowerCase().trim().split(/\s+/).map((w) => String(DE_UNITS[w] ?? '')).join('');
      if (!fracVal) return full;
      return `${intVal},${fracVal}`;
    },
  );

  // 2d. Spoken English number word sequences & German compound number words.
  const tokRe = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)?/gu;
  const tokens: Array<{ raw: string; lower: string; start: number; end: number }> = [];
  let m: RegExpExecArray | null;
  while ((m = tokRe.exec(text)) !== null) {
    tokens.push({ raw: m[0], lower: m[0].toLowerCase(), start: m.index, end: m.index + m[0].length });
  }

  if (tokens.length) {
    let out = '';
    let cursor = 0;
    let i = 0;

    while (i < tokens.length) {
      const tok = tokens[i];
      const prevTok = i > 0 ? tokens[i - 1] : null;
      const prevPrefix = prevTok && /^[\s:-]*$/.test(text.slice(prevTok.end, tok.start))
        ? prevTok.lower
        : '';

      // Try German compound number (single token like "dreiundzwanzig", "zweitausendsechsundzwanzig", "fünfzig", "fünf").
      const deVal = parseGermanCompoundNumber(tok.lower);
      if (deVal !== null && !(tok.lower in EN_UNITS) && !(tok.lower in EN_TENS) && tok.lower !== 'a') {
        const afterText = text.slice(tok.end).replace(/^\s+/, '');
        const hasUnitAfter = FOLLOWING_UNIT_HINT_RE.test(afterText);
        const hasLabelBefore = NUMBER_LABEL_PREFIXES.has(prevPrefix);
        // Never convert German indefinite article "ein"/"eine" unless paired with a unit/label or compound >= 10.
        const isBareArticle = tok.lower === 'ein' || tok.lower === 'eine';
        const shouldConvertDe = !isBareArticle && (deVal >= 10 || hasUnitAfter || hasLabelBefore);
        if (shouldConvertDe) {
          out += text.slice(cursor, tok.start) + String(deVal);
          cursor = tok.end;
          i += 1;
          continue;
        }
      }

      // Try English number sequence starting at token i (expand hyphenated tokens like "twenty-five").
      const firstSub = tok.lower.split('-');
      const isEnStart = (
        firstSub[0] in EN_UNITS
        || firstSub[0] in EN_TENS
        || firstSub[0] in EN_SCALES
        || (firstSub[0] === 'a' && i + 1 < tokens.length && tokens[i + 1].lower in EN_SCALES)
      );

      if (isEnStart) {
        // Collect contiguous space-separated candidate tokens (up to 7 words).
        const flatWords: string[] = [];
        const flatTokenEnd: number[] = [];
        for (let j = i; j < Math.min(tokens.length, i + 7); j++) {
          if (j > i && !/^\s+$/.test(text.slice(tokens[j - 1].end, tokens[j].start))) break;
          const subs = tokens[j].lower.split('-');
          for (const sub of subs) {
            flatWords.push(sub);
            flatTokenEnd.push(j);
          }
        }

        const parsed = parseEnglishNumberTokens(flatWords);
        if (parsed && parsed.consumed > 0) {
          const endTokenIdx = flatTokenEnd[parsed.consumed - 1];
          const spanStart = tokens[i].start;
          const spanEnd = tokens[endTokenIdx].end;
          const afterText = text.slice(spanEnd).replace(/^\s+/, '');
          const hasUnitAfter = FOLLOWING_UNIT_HINT_RE.test(afterText);
          const hasLabelBefore = NUMBER_LABEL_PREFIXES.has(prevPrefix);
          const singleBareOne = parsed.consumed === 1 && flatWords[0] === 'one';
          const singleZero = parsed.consumed === 1 && flatWords[0] === 'zero';
          const shouldConvertEn = (
            parsed.isYear
            || parsed.value >= 10
            || hasUnitAfter
            || hasLabelBefore
            || (singleZero && (hasUnitAfter || hasLabelBefore))
          ) && !(singleBareOne && !hasUnitAfter && !hasLabelBefore);

          if (shouldConvertEn) {
            out += text.slice(cursor, spanStart) + String(parsed.value);
            cursor = spanEnd;
            i = endTokenIdx + 1;
            continue;
          }
        }
      }

      i += 1;
    }

    if (cursor > 0) {
      out += text.slice(cursor);
      text = out;
    }
  }

  // 2e. Compact number + spoken unit ("15 percent" -> "15%", "10 milliseconds" -> "10 ms", "440 pixels" -> "440px", "20 dollars" -> "$20").
  text = text.replace(
    /(?<![\p{L}\p{N}_$€])(\d+(?:[.,]\d+)?)\s+([a-zA-ZäöüÄÖÜß]+(?:\s+cent)?)\b/gu,
    (full, num: string, unitRaw: string) => {
      for (const rule of UNIT_PATTERNS) {
        if (rule.re.test(unitRaw)) return rule.fmt(num);
      }
      return full;
    },
  );

  return text;
}

/**
 * Stitches a newly transcribed chunk onto `committed` text when a breath pause split a sentence mid-clause
 * (e.g. "so that we." + "Can do it." -> "so that we can do it.").
 */
function stitchLiveBoundary(committed: string, addition: string): { committed: string; addition: string } {
  const base = String(committed || '').trim();
  const next = String(addition || '').trim();
  if (!base || !next) return { committed: base, addition: next };

  // Case 1: Committed ended with "." right after a dangling clause word ("so that we." + "Can do it.").
  const trailingPeriod = base.match(/([\p{L}]+)\.$/u);
  if (trailingPeriod) {
    const lastWord = trailingPeriod[1].toLowerCase();
    const firstWordMatch = next.match(/^([\p{L}][\p{L}'’-]*)/u);
    if (firstWordMatch) {
      const firstWord = firstWordMatch[1];
      const firstLower = firstWord.toLowerCase();
      const startsLower = firstWord === firstLower && /^\p{Ll}/u.test(firstWord);
      const isNewThought = ['however', 'also', 'actually', 'okay', 'ok', 'yes', 'no', 'wait', 'please', 'thanks', 'sorry', 'ja', 'nein', 'danke', 'bitte'].includes(firstLower);
      if (startsLower || (DANGLING_CLAUSE_WORDS.has(lastWord) && !isNewThought)) {
        const strippedBase = base.slice(0, -1);
        const fixedNext = startsLower
          ? next
          : lowercaseFirst(firstWord) + next.slice(firstWord.length);
        return { committed: strippedBase, addition: fixedNext };
      }
    }
  }

  return { committed: base, addition: next };
}

function transformProtected(text: string, fn: (prose: string) => string): string {
  const input = String(text || '');
  if (!input.trim()) return input;
  const out: string[] = [];
  let lastIndex = 0;
  PROTECTED_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROTECTED_RE.exec(input)) !== null) {
    if (match.index > lastIndex) out.push(fn(input.slice(lastIndex, match.index)));
    out.push(match[0]);
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < input.length) out.push(fn(input.slice(lastIndex)));
  return out.join('');
}

interface LiveSpeechFormatterOptions {
  /** Optional live dictionary corrector (from createLiveDictionaryCorrector). */
  corrector?: { correct: (text: string) => string } | null;
}

interface LiveSpeechFormatter {
  format: (text: string, opts?: { interim?: boolean }) => string;
}

function createLiveSpeechFormatter({ corrector = null }: LiveSpeechFormatterOptions = {}): LiveSpeechFormatter {
  function format(text: string): string {
    const raw = String(text || '').trim();
    if (!raw) return '';
    // 1. Scrub fillers, stutters & breath-split periods, then run bilingual ITN on prose segments.
    let out = transformProtected(raw, (seg) => normalizeSpokenNumbersAndUnits(scrubFillersAndStutters(seg)));
    out = out.replace(/\s{2,}/g, ' ').trim();
    // 2. Apply full-dictionary spelling, learned aliases, and phonetic corrections.
    if (out && corrector && typeof corrector.correct === 'function') {
      out = corrector.correct(out).trim();
    }
    return out;
  }

  return { format };
}

module.exports = {
  createLiveSpeechFormatter,
  scrubFillersAndStutters,
  normalizeSpokenNumbersAndUnits,
  stitchLiveBoundary,
  parseGermanCompoundNumber,
  parseEnglishNumberTokens,
};
