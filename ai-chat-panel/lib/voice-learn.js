'use strict';

// Compare short spelling replacements in a composer edit.
const WORD = /[\p{L}\p{N}][\p{L}\p{N}_.-]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu;
const MAX_TOKENS = 600;
const MAX_RUN = 3; // longer rewrites are rephrasing, not spelling fixes
const MAX_TERMS = 10;
const JARGON = /[a-z][A-Z]|^[A-Z][a-z]+[A-Z]|\p{L}-\p{L}|\p{L}\d|\d\p{L}/u;
const COMMON = new Set('the and for with that this from have what when your you are was were will would should could into then than them they there their about which also just like make made please can not but all any use using'.split(' '));

/**
 * Pasted links, e-mail addresses and file paths. Their pieces (host names, slugs, ids) are not words Whisper misheard, so
 * they must never reach the dictionary, whether the text was dictated, edited or typed.
 */
const LINK = /\b[a-z][a-z0-9+.-]*:\/\/\S*|\bwww\.\S+|\S+@\S+\.\S+|\b(?:[\w-]+\.)+(?:com|org|net|io|dev|ai|app|co|de|me|gg|so|sh|xyz|edu|gov|info)\b\S*|(?:[A-Za-z]:)?[\\/][\w.\\/-]{3,}|\b[\w.-]+\/[\w.\/-]+/gi;
const stripLinks = (text) => String(text || '').replace(LINK, ' ');

const words = (text) => (stripLinks(text).match(WORD) || []).slice(0, MAX_TOKENS);

/** Bigram Dice similarity: "technomatrix" vs "tecnomatix" is close, "fine" vs "great" is not. */
function similarity(a, b) {
  const grams = (s) => { const out = []; for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2)); return out; };
  const x = grams(a.toLowerCase());
  const y = grams(b.toLowerCase());
  if (!x.length || !y.length) return 0;
  const pool = [...y];
  let hits = 0;
  for (const gram of x) { const at = pool.indexOf(gram); if (at >= 0) { hits++; pool.splice(at, 1); } }
  return (2 * hits) / (x.length + y.length);
}

/** Replaced/inserted runs between two token lists, with their token offsets. */
function changedRuns(a, b) {
  const n = a.length;
  const m = b.length;
  const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  }
  const runs = [];
  let removed = [];
  let added = [];
  let aStart = 0;
  let bStart = 0;
  const flush = () => { if (removed.length || added.length) runs.push({ removed, added, aStart, bStart }); removed = []; added = []; };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { flush(); i++; j++; }
    else {
      if (!removed.length && !added.length) { aStart = i; bStart = j; }
      if (j < m && (i >= n || lcs[i][j + 1] >= lcs[i + 1][j])) added.push(b[j++]);
      else removed.push(a[i++]);
    }
  }
  flush();
  return runs;
}

const isProperWord = (word) => typeof word === 'string' && word.length >= 3 && /^\p{Lu}\p{Ll}/u.test(word) && !COMMON.has(word.toLowerCase());

/**
 * Corrections `{ term, misheard? }` the user made in `edited` relative to `original`, including multi-word names.
 * `source` is the text dictation or Polish produced. When given, only a replaced word that came from it counts: rewording
 * text the user typed or pasted is not a transcription fix. Omitted, every replacement is considered.
 */
function learnedCorrections(original, edited, source) {
  const before = words(original);
  const after = words(edited);
  if (!before.length || !after.length) return [];
  const machine = typeof source === 'string' ? new Set(words(source).map((word) => word.toLowerCase())) : null;
  if (machine && !machine.size) return [];
  const known = new Set(before);
  const seen = new Map();
  const add = (term, misheard = '') => {
    const cleanTerm = String(term || '').trim();
    if (!cleanTerm || cleanTerm.length < 3) return;
    const cleanMisheard = String(misheard || '').trim();
    const key = cleanTerm.toLowerCase();
    const pair = cleanMisheard && cleanMisheard.toLowerCase() !== key ? cleanMisheard : '';
    if (!seen.has(key) || (pair && !seen.get(key).misheard)) seen.set(key, { term: cleanTerm, ...(pair ? { misheard: pair } : {}) });
  };

  for (const { removed, added, aStart, bStart } of changedRuns(before, after)) {
    if (!removed.length || !added.length || removed.length > MAX_RUN || added.length > MAX_RUN) continue;
    if (machine && !removed.every((word) => machine.has(word.toLowerCase()))) continue;
    const heardJoined = removed.join('');
    const heardPhrase = removed.join(' ');

    if (added.length >= 2 && added.every(isProperWord) && similarity(added.join(''), heardJoined) >= 0.45) {
      add(added.join(' '), heardPhrase);
      continue;
    }

    if (removed.length === 1 && added.length === 1 && isProperWord(added[0]) && similarity(added[0], removed[0]) >= 0.4) {
      const nextWord = after[bStart + 1];
      const prevWord = bStart > 0 ? after[bStart - 1] : '';
      if (isProperWord(nextWord) && before[aStart + 1] === nextWord) {
        add(`${added[0]} ${nextWord}`, `${removed[0]} ${nextWord}`);
        continue;
      }
      if (isProperWord(prevWord) && aStart > 0 && before[aStart - 1] === prevWord) {
        add(`${prevWord} ${added[0]}`, `${prevWord} ${removed[0]}`);
        continue;
      }
    }

    for (const word of added) {
      if (word.length < 3 || known.has(word) || COMMON.has(word.toLowerCase()) || /^\d+$/.test(word)) continue;
      const casing = removed.some((gone) => gone.toLowerCase() === word.toLowerCase());
      const replaced = similarity(word, heardJoined) >= 0.4;
      if (replaced || casing || (added.length === 1 && JARGON.test(word))) add(word, replaced ? heardPhrase : '');
    }
  }
  return [...seen.values()].slice(0, MAX_TERMS);
}

/** Terms the user corrected in `edited` relative to the dictated `original`. */
function learnedTerms(original, edited, source) {
  return learnedCorrections(original, edited, source).map((item) => item.term);
}

module.exports = { learnedTerms, learnedCorrections, stripLinks };
