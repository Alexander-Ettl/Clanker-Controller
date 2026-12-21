import type { ComponentGroup } from './component-specimens.js';

export type SearchItemKind = 'specimen' | 'cluster' | 'icon';

export type SearchEntry = {
  targetId: string;
  kind: SearchItemKind;
  callSign: string;
  id: string;
  title: string;
  group: string;
  when: string;
  tags: string[];
};

export type SearchResult = {
  entry: SearchEntry;
  score: number;
  matchedTags: string[];
};

export type SearchResponse = {
  results: SearchResult[];
  totalMatched: number;
  elapsedMs: number;
};

const NUMBER_WORDS: Record<string, string> = {
  one: '1', two: '2', three: '3', four: '4', five: '5',
  six: '6', seven: '7', eight: '8', nine: '9', ten: '10',
};

// Conversational filler stripped from multi-word natural-language queries.
// Modifiers like "without", "not", "no", "inline", "before", "after", "one", "many", "back", "all" are intentionally kept.
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'that', 'this', 'these', 'those', 'i', 'me', 'my', 'we', 'our', 'you', 'your',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'am', 'has', 'have', 'had', 'do', 'does', 'did',
  'to', 'of', 'in', 'on', 'for', 'at', 'by', 'from', 'as', 'it', 'its', 'with', 'into', 'about',
  'how', 'what', 'where', 'when', 'which', 'who', 'why', 'look', 'looks', 'looking', 'like',
  'want', 'see', 'show', 'find', 'search', 'jump', 'go', 'get', 'sent', 'send', 'im', 'going',
  'can', 'could', 'would', 'should', 'will', 'just', 'really', 'very', 'something', 'thing',
  'component', 'components', 'element', 'ui', 'widget', 'screen', 'part', 'and', 'or', 'but',
]);

function normalize(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/[^a-z0-9+/]+/g, ' ')
    .trim();
}

function stem(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith('ies') && token.length > 4) return token.slice(0, -3) + 'y';
  if (token.endsWith('ing') && token.length > 5) {
    let base = token.slice(0, -3);
    if (base.length > 3 && base[base.length - 1] === base[base.length - 2]) base = base.slice(0, -1);
    return base;
  }
  if (token.endsWith('ed') && token.length > 4) {
    let base = token.slice(0, -2);
    if (base.length > 3 && base[base.length - 1] === base[base.length - 2]) base = base.slice(0, -1);
    return base;
  }
  if (token.endsWith('es') && token.length > 4 && /(?:s|x|z|ch|sh)es$/.test(token)) return token.slice(0, -2);
  if (token.endsWith('s') && !token.endsWith('ss') && token.length > 3) return token.slice(0, -1);
  return token;
}

function tokenize(raw: string, dropStopWords = false): string[] {
  const norm = normalize(raw);
  if (!norm) return [];
  const rawTokens = norm.split(/\s+/).map(t => NUMBER_WORDS[t] ?? t);
  if (!dropStopWords) return rawTokens;
  const filtered = rawTokens.filter(t => !STOP_WORDS.has(t));
  return filtered.length ? filtered : rawTokens;
}

function damerauDistance(a: string, b: string, maxDist: number): number {
  const al = a.length, bl = b.length;
  if (Math.abs(al - bl) > maxDist) return maxDist + 1;
  if (a === b) return 0;
  const prev2 = new Array<number>(bl + 1);
  const prev = new Array<number>(bl + 1);
  const curr = new Array<number>(bl + 1);
  for (let j = 0; j <= bl; j++) prev[j] = j;
  for (let i = 1; i <= al; i++) {
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= bl; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, prev2[j - 2] + 1);
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j <= bl; j++) { prev2[j] = prev[j]; prev[j] = curr[j]; }
  }
  return prev[bl];
}

type IndexedTag = {
  raw: string;
  norm: string;
  tokens: string[];
  stems: string[];
};

type IndexedDoc = {
  entry: SearchEntry;
  callSignNorm: string;
  callSignTokens: string[];
  idNorm: string;
  idTokens: string[];
  titleNorm: string;
  titleTokens: string[];
  titleStems: string[];
  whenNorm: string;
  whenTokens: string[];
  whenStems: string[];
  groupNorm: string;
  groupTokens: string[];
  groupStems: string[];
  tags: IndexedTag[];
  allStems: Set<string>;
};

export type AtlasSearchIndex = {
  addEntries(extra: SearchEntry[]): void;
  search(query: string, limit?: number): SearchResponse;
};

function indexEntry(entry: SearchEntry): IndexedDoc {
  const callSignNorm = normalize(entry.callSign);
  const callSignTokens = tokenize(entry.callSign);
  const idNorm = normalize(entry.id);
  const idTokens = tokenize(entry.id);
  const titleNorm = normalize(entry.title);
  const titleTokens = tokenize(entry.title);
  const titleStems = titleTokens.map(stem);
  const whenNorm = normalize(entry.when);
  const whenTokens = tokenize(entry.when);
  const whenStems = whenTokens.map(stem);
  const groupNorm = normalize(entry.group);
  const groupTokens = tokenize(entry.group);
  const groupStems = groupTokens.map(stem);
  const tags: IndexedTag[] = entry.tags.map(raw => {
    const norm = normalize(raw);
    const tokens = tokenize(raw);
    return { raw, norm, tokens, stems: tokens.map(stem) };
  });
  const allStems = new Set<string>([
    ...callSignTokens.map(stem),
    ...idTokens.map(stem),
    ...titleStems,
    ...whenStems,
    ...groupStems,
    ...tags.flatMap(t => t.stems),
  ]);
  return {
    entry, callSignNorm, callSignTokens, idNorm, idTokens,
    titleNorm, titleTokens, titleStems, whenNorm, whenTokens, whenStems,
    groupNorm, groupTokens, groupStems, tags, allStems,
  };
}

function tokenMatchStrength(qTok: string, qStem: string, targetTokens: string[], targetStems: string[]): number {
  let best = 0;
  for (let i = 0; i < targetTokens.length; i++) {
    const t = targetTokens[i];
    const ts = targetStems[i];
    if (t === qTok) return 1.0;
    if (ts === qStem) { best = Math.max(best, 0.92); continue; }
    if (qTok.length >= 2 && t.startsWith(qTok)) { best = Math.max(best, 0.84); continue; }
    if (qStem.length >= 3 && ts.startsWith(qStem)) { best = Math.max(best, 0.78); continue; }
    if (qTok.length >= 4 && t.includes(qTok)) { best = Math.max(best, 0.62); continue; }
    if (qTok.length >= 4 && t.length >= 4) {
      const maxD = qTok.length >= 7 ? 2 : 1;
      const d = damerauDistance(qTok, t, maxD);
      if (d <= maxD) best = Math.max(best, d === 1 ? 0.64 : 0.48);
      else if (qStem.length >= 4 && ts.length >= 4) {
        const ds = damerauDistance(qStem, ts, 1);
        if (ds === 1) best = Math.max(best, 0.56);
      }
    }
  }
  return best;
}

export function entriesFromGroups(groups: ComponentGroup[]): SearchEntry[] {
  const out: SearchEntry[] = [];
  for (const g of groups) {
    out.push({
      targetId: 'cluster:' + g.id,
      kind: 'cluster',
      callSign: '',
      id: g.id,
      title: g.title,
      group: 'Section',
      when: `${g.items.length} components in ${g.title}.`,
      tags: [g.id, g.title.toLowerCase(), 'section', 'group', 'category'],
    });
    for (const s of g.items) {
      out.push({
        targetId: 'specimen:' + s.id,
        kind: 'specimen',
        callSign: s.callSign,
        id: s.id,
        title: s.title,
        group: g.title,
        when: s.when,
        tags: s.tags,
      });
    }
  }
  out.push({
    targetId: 'cluster:icons',
    kind: 'cluster',
    callSign: '',
    id: 'icons',
    title: 'Icon inventory',
    group: 'Section',
    when: 'All named shipped icons, provider logos, and UI glyphs.',
    tags: ['icons', 'glyphs', 'logos', 'svgs', 'symbols', 'brand marks', 'provider icons', 'icon catalog'],
  });
  return out;
}

export function createAtlasSearchIndex(initialEntries: SearchEntry[]): AtlasSearchIndex {
  const docs: IndexedDoc[] = [];
  const seenTargets = new Set<string>();
  const df = new Map<string, number>();

  const recomputeDf = () => {
    df.clear();
    for (const doc of docs) {
      for (const s of doc.allStems) df.set(s, (df.get(s) ?? 0) + 1);
    }
  };

  const addEntries = (list: SearchEntry[]) => {
    let changed = false;
    for (const entry of list) {
      if (seenTargets.has(entry.targetId)) continue;
      seenTargets.add(entry.targetId);
      docs.push(indexEntry(entry));
      changed = true;
    }
    if (changed) recomputeDf();
  };

  addEntries(initialEntries);

  const idf = (st: string): number => {
    const n = docs.length || 1;
    const count = df.get(st) ?? 0;
    // Smooth IDF: rare specific concepts (~3.5-4.8), common generic terms (~0.7-1.4).
    return Math.log((n + 1) / (count + 0.75)) + 0.6;
  };

  const search = (rawQuery: string, limit = 8): SearchResponse => {
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const normQuery = normalize(rawQuery);
    if (!normQuery) return { results: [], totalMatched: 0, elapsedMs: 0 };

    const rawTokens = tokenize(rawQuery, false);
    const contentTokens = tokenize(rawQuery, true);
    const contentStems = contentTokens.map(stem);
    const contentIdfs = contentStems.map(idf);
    const totalIdf = contentIdfs.reduce((a, b) => a + b, 0) || 1;
    const contentPhrase = contentTokens.join(' ');
    const contentStemPhrase = contentStems.join(' ');
    const queryBigrams: string[] = [];
    const queryStemBigrams: string[] = [];
    for (let i = 0; i + 1 < contentTokens.length; i++) {
      queryBigrams.push(contentTokens[i] + ' ' + contentTokens[i + 1]);
      queryStemBigrams.push(contentStems[i] + ' ' + contentStems[i + 1]);
    }
    const rawPhrase = rawTokens.join(' ');

    const scored: SearchResult[] = [];

    for (const doc of docs) {
      let score = 0;
      const matchedTagSet = new Set<string>();
      let directPhraseHit = false;

      // 1. Call sign match (exact, prefix, or phonetic+number)
      if (doc.callSignNorm) {
        if (doc.callSignNorm === rawPhrase || doc.callSignNorm === contentPhrase) {
          score += 140;
          directPhraseHit = true;
        } else if (rawTokens.length === 2 && doc.callSignTokens.length === 2 &&
          doc.callSignTokens[1] === rawTokens[1] &&
          (doc.callSignTokens[0].startsWith(rawTokens[0]) || damerauDistance(rawTokens[0], doc.callSignTokens[0], 1) <= 1)) {
          score += 115;
          directPhraseHit = true;
        } else if (doc.callSignNorm.startsWith(rawPhrase) && rawPhrase.length >= 2) {
          score += 55;
        }
      }

      // 2. Exact ID or Title phrase match
      if (doc.idNorm === rawPhrase || doc.idNorm === contentPhrase) {
        score += 95;
        directPhraseHit = true;
      } else if (contentPhrase.length >= 3 && doc.titleNorm === contentPhrase) {
        score += 85;
        directPhraseHit = true;
      } else if (contentPhrase.length >= 3 && doc.titleNorm.includes(contentPhrase)) {
        score += 36;
        directPhraseHit = true;
      }

      // 3. Invisible tag phrase & bigram matching (the secret sauce for natural-language search)
      for (const tag of doc.tags) {
        if (!tag.norm) continue;
        const tagStemPhrase = tag.stems.join(' ');
        if (tag.norm === rawPhrase || tag.norm === contentPhrase) {
          score += 58;
          matchedTagSet.add(tag.raw);
          directPhraseHit = true;
        } else if (tag.tokens.length >= 2 && (
          rawPhrase.includes(tag.norm) ||
          contentPhrase.includes(tag.norm) ||
          (tagStemPhrase.length >= 5 && contentStemPhrase.includes(tagStemPhrase))
        )) {
          // A multi-word invisible tag appeared directly inside the user's sentence!
          const tagWeight = tag.stems.reduce((sum, s) => sum + idf(s), 0);
          score += 18 + tagWeight * 5.2;
          matchedTagSet.add(tag.raw);
          directPhraseHit = true;
        } else if (queryBigrams.length && tag.tokens.length >= 2) {
          for (let bi = 0; bi < queryBigrams.length; bi++) {
            if (tag.norm.includes(queryBigrams[bi]) || tagStemPhrase.includes(queryStemBigrams[bi])) {
              score += 16;
              matchedTagSet.add(tag.raw);
              directPhraseHit = true;
              break;
            }
          }
        }
      }

      // 4. Title & description contiguous bigram bonus
      if (queryBigrams.length) {
        const titleStemStr = doc.titleStems.join(' ');
        const whenStemStr = doc.whenStems.join(' ');
        for (let bi = 0; bi < queryBigrams.length; bi++) {
          if (doc.titleNorm.includes(queryBigrams[bi]) || titleStemStr.includes(queryStemBigrams[bi])) {
            score += 20;
            directPhraseHit = true;
          } else if (doc.whenNorm.includes(queryBigrams[bi]) || whenStemStr.includes(queryStemBigrams[bi])) {
            score += 10;
          }
        }
      }

      // 5. IDF-weighted per-token scoring across all fields
      let matchedIdf = 0;
      let matchedTokenCount = 0;
      for (let i = 0; i < contentTokens.length; i++) {
        const qTok = contentTokens[i];
        const qStem = contentStems[i];
        const w = contentIdfs[i];

        const callM = doc.callSignTokens.length ? tokenMatchStrength(qTok, qStem, doc.callSignTokens, doc.callSignTokens.map(stem)) : 0;
        const idM = tokenMatchStrength(qTok, qStem, doc.idTokens, doc.idTokens.map(stem));
        const titleM = tokenMatchStrength(qTok, qStem, doc.titleTokens, doc.titleStems);
        const whenM = tokenMatchStrength(qTok, qStem, doc.whenTokens, doc.whenStems);
        const groupM = tokenMatchStrength(qTok, qStem, doc.groupTokens, doc.groupStems);

        let tagM = 0;
        let bestTagRaw = '';
        for (const tag of doc.tags) {
          const m = tokenMatchStrength(qTok, qStem, tag.tokens, tag.stems);
          if (m > tagM) { tagM = m; bestTagRaw = tag.raw; }
        }
        if (tagM >= 0.78 && titleM < 0.8 && bestTagRaw) matchedTagSet.add(bestTagRaw);

        const bestField = Math.max(callM * 11, idM * 9.5, titleM * 10, tagM * 8.6, whenM * 4.4, groupM * 2.8);
        const bestStrength = Math.max(callM, idM, titleM, tagM, whenM, groupM);
        if (bestStrength > 0) {
          matchedTokenCount++;
          matchedIdf += w * bestStrength;
          score += bestField * w;
        }
      }

      if (score <= 0) continue;

      const idfCoverage = matchedIdf / totalIdf;
      // Reward covering more of the user's concepts, penalize single generic-word noise in long queries.
      if (contentTokens.length >= 2) {
        if (!directPhraseHit && matchedTokenCount === 1 && idfCoverage < 0.34) continue;
        score *= 0.45 + 0.95 * Math.pow(idfCoverage, 1.3);
      }

      // Slight preference for actual specimens over broad section headers unless the section was an exact match.
      if (doc.entry.kind === 'cluster' && !directPhraseHit) score *= 0.72;
      // Keep icons secondary unless icon-specific or call-sign match
      if (doc.entry.kind === 'icon' && !directPhraseHit) score *= 0.68;

      if (score >= 4.5) {
        scored.push({
          entry: doc.entry,
          score,
          matchedTags: [...matchedTagSet].slice(0, 3),
        });
      }
    }

    scored.sort((a, b) =>
      b.score - a.score ||
      (a.entry.kind === 'specimen' ? 0 : 1) - (b.entry.kind === 'specimen' ? 0 : 1) ||
      a.entry.title.localeCompare(b.entry.title)
    );

    if (!scored.length) {
      const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
      return { results: [], totalMatched: 0, elapsedMs };
    }

    // Adaptive relevance cutoff ("right balance"): avoid dumping 40 weak hits while preserving real siblings.
    const topScore = scored[0].score;
    const isExactCallSign = topScore >= 130;
    const cutoffRatio = isExactCallSign ? 0.62 : contentTokens.length >= 3 ? 0.34 : 0.28;
    const minScore = Math.max(5.5, topScore * cutoffRatio);

    const balanced = scored.filter((item, idx) => idx === 0 || item.score >= minScore);
    const results = balanced.slice(0, limit);
    const elapsedMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
    return { results, totalMatched: balanced.length, elapsedMs };
  };

  return { addEntries, search };
}
