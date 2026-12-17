'use strict';

// Declarative domain lens loader and bounded offline workspace fingerprinter.
// Delegates `fingerprintWorkspace()` to Rust `clankerd` (`clanker/workspace.fingerprint`)
// when a daemon client is supplied and reachable, falling back to an identical bounded TS
// scanner (max depth 3, max 2,000 entries, <15ms).

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');

type DomainId = 'software' | 'mechatronics' | 'filmmaking' | 'legal' | 'clinical' | 'general';

interface DomainLens {
  id: DomainId;
  label: string;
  benchmarkFocus: string;
  defaultVisuals: string[];
  suppressCapabilities: string[];
  preferredSkills: string[];
  maxSkills: number;
  lensNote: string;
}

interface DomainFingerprint {
  domain: DomainId;
  confidence: number;
  signals: string[];
  scanned_files: number;
  duration_ms: number;
}

interface DaemonRpcLike {
  sendRpc(method: string, params?: Record<string, unknown>): Promise<unknown>;
  supportsService?(name: string, minVersion?: number): boolean;
}

interface FingerprintOptions {
  daemonClient?: DaemonRpcLike | null;
}

const DOMAIN_IDS: readonly DomainId[] = Object.freeze([
  'software',
  'mechatronics',
  'filmmaking',
  'legal',
  'clinical',
  'general',
]);

const MAX_DEPTH = 3;
const MAX_ENTRIES = 2_000;

const SKIP_DIRS = new Set<string>([
  '.git',
  'node_modules',
  'target',
  'dist',
  'out',
  '.venv',
  '__pycache__',
  'build',
]);

const MECHATRONICS_EXTS = new Set<string>([
  '.step',
  '.stp',
  '.fcstd',
  '.scad',
  '.sc',
  '.stl',
  '.3mf',
  '.kicad_pcb',
  '.kicad_sch',
  '.ino',
  '.slx',
  '.mdl',
  '.gbr',
]);

const MECHATRONICS_MANIFESTS: Readonly<Record<string, string>> = Object.freeze({
  'platformio.ini': 'platformio.ini',
  'atopile.yaml': 'atopile.yaml',
  'ato.yaml': 'ato.yaml',
});

const FILMMAKING_PROJECT_EXTS = new Set<string>([
  '.prproj',
  '.fcpxml',
  '.drp',
  '.edl',
  '.otio',
  '.aep',
  '.blend',
  '.cube',
  '.srt',
  '.vtt',
]);

const FILMMAKING_MEDIA_EXTS = new Set<string>(['.mov', '.mp4', '.braw', '.r3d', '.wav']);
const DOC_EXTS = new Set<string>(['.docx', '.pdf', '.odt', '.rtf']);

const LEGAL_EXACT_TOKENS = new Set<string>([
  'msa',
  'nda',
  'dpa',
  'redline',
  'contract',
  'contracts',
  'vertrag',
  'vertraege',
  'anlage',
  'anlagen',
  'clause',
  'clauses',
  'agreement',
  'agreements',
  'brief',
  'statute',
  'statutes',
]);

const LEGAL_COMPOUND_SUBSTRINGS: readonly string[] = Object.freeze([
  'redline',
  'contract',
  'vertrag',
  'anlage',
  'clause',
  'agreement',
  'statute',
]);

const CLINICAL_EXTS = new Set<string>(['.hl7', '.dcm', '.nii', '.sav']);

const CLINICAL_EXACT_TOKENS = new Set<string>([
  'protocol',
  'irb',
  'crf',
  'soap',
  'arztbrief',
  'arztbriefe',
  'clinical',
  'patient',
  'patients',
  'dosage',
  'cohort',
  'lab',
  'labs',
]);

const CLINICAL_COMPOUND_SUBSTRINGS: readonly string[] = Object.freeze([
  'arztbrief',
  'clinical',
  'patient',
  'dosage',
  'cohort',
]);

const SOFTWARE_MANIFESTS: Readonly<Record<string, string>> = Object.freeze({
  'package.json': 'package.json',
  'cargo.toml': 'Cargo.toml',
  'pyproject.toml': 'pyproject.toml',
  'go.mod': 'go.mod',
  'pom.xml': 'pom.xml',
  'cmakelists.txt': 'CMakeLists.txt',
});

const SOFTWARE_EXTS = new Set<string>([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.rs',
  '.py',
  '.go',
  '.java',
  '.cpp',
  '.cc',
  '.c',
  '.h',
  '.hpp',
  '.cs',
  '.rb',
  '.swift',
  '.kt',
  '.js',
  '.jsx',
]);

const RAW_LENSES: Readonly<Record<DomainId, DomainLens>> = Object.freeze({
  software: require('./software.json') as DomainLens,
  mechatronics: require('./mechatronics.json') as DomainLens,
  filmmaking: require('./filmmaking.json') as DomainLens,
  legal: require('./legal.json') as DomainLens,
  clinical: require('./clinical.json') as DomainLens,
  general: require('./general.json') as DomainLens,
});

let cachedLenses: Map<DomainId, DomainLens> | null = null;

function loadLenses(): Map<DomainId, DomainLens> {
  if (cachedLenses) return cachedLenses;
  const map = new Map<DomainId, DomainLens>();
  for (const id of DOMAIN_IDS) {
    const raw = RAW_LENSES[id];
    map.set(id, Object.freeze({
      id: raw.id,
      label: String(raw.label || id),
      benchmarkFocus: String(raw.benchmarkFocus || 'general'),
      defaultVisuals: Array.isArray(raw.defaultVisuals) ? [...raw.defaultVisuals] : [],
      suppressCapabilities: Array.isArray(raw.suppressCapabilities) ? [...raw.suppressCapabilities] : [],
      preferredSkills: Array.isArray(raw.preferredSkills) ? [...raw.preferredSkills] : [],
      maxSkills: Number.isFinite(raw.maxSkills) ? Number(raw.maxSkills) : 2,
      lensNote: String(raw.lensNote || ''),
    }));
  }
  cachedLenses = map;
  return map;
}

function isDomainId(value: unknown): value is DomainId {
  return typeof value === 'string' && (DOMAIN_IDS as readonly string[]).includes(value);
}

/** Returns the declarative lens for `id`, falling back to `general` for unknown ids. */
function getDomainLens(id: unknown): DomainLens {
  const lenses = loadLenses();
  const normalized = typeof id === 'string' ? id.trim().toLowerCase() : '';
  if (isDomainId(normalized)) {
    return lenses.get(normalized)!;
  }
  return lenses.get('general')!;
}

/** Returns all 6 declarative domain lenses in canonical order. */
function listDomainLenses(): DomainLens[] {
  const lenses = loadLenses();
  return DOMAIN_IDS.map((id) => lenses.get(id)!);
}

function bump(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) || 0) + 1);
}

function sumValues(map: Map<string, number>): number {
  let total = 0;
  for (const v of map.values()) total += v;
  return total;
}

function scaledCountWeight(count: number, unitWeight: number, knee: number): number {
  const base = Math.min(count, knee) * unitWeight;
  const tail = Math.min(Math.max(0, count - knee), 80) * (unitWeight * 0.15);
  return base + tail;
}

function canonicalLexemeLabel(lex: string): string {
  switch (lex) {
    case 'msa': return 'MSA';
    case 'nda': return 'NDA';
    case 'dpa': return 'DPA';
    case 'irb': return 'IRB';
    case 'crf': return 'CRF';
    case 'soap': return 'SOAP';
    case 'arztbrief':
    case 'arztbriefe': return 'Arztbrief';
    case 'vertrag':
    case 'vertraege': return 'Vertrag';
    case 'anlage':
    case 'anlagen': return 'Anlage';
    default: return lex;
  }
}

function matchLexemes(stemLower: string, tokens: string[], exact: Set<string>, compound: readonly string[]): string[] {
  const hits: string[] = [];
  for (const tok of tokens) {
    if (exact.has(tok) && !hits.includes(tok)) hits.push(tok);
  }
  for (const sub of compound) {
    if (stemLower.includes(sub) && !hits.includes(sub)) hits.push(sub);
  }
  return hits;
}

function topSignals(items: Array<[number, string]>): string[] {
  items.sort((a, b) => (b[0] - a[0]) || a[1].localeCompare(b[1]));
  return items.slice(0, 5).map(([, label]) => label);
}

/** Bounded synchronous TypeScript fallback fingerprinter matching Rust `workspace_fingerprint.rs`. */
function fingerprintWorkspaceSync(root: string | null | undefined): DomainFingerprint {
  const started = Date.now();
  const rootPath = typeof root === 'string' ? root.trim() : '';
  if (!rootPath) {
    return { domain: 'general', confidence: 0, signals: [], scanned_files: 0, duration_ms: 0 };
  }
  let stat: import('node:fs').Stats;
  try {
    stat = fs.statSync(rootPath);
  } catch {
    return { domain: 'general', confidence: 0, signals: [], scanned_files: 0, duration_ms: Date.now() - started };
  }
  if (!stat.isDirectory()) {
    return { domain: 'general', confidence: 0, signals: [], scanned_files: 0, duration_ms: Date.now() - started };
  }

  let scannedFiles = 0;
  let visitedEntries = 0;
  const mechatronicsManifests = new Map<string, number>();
  const mechatronicsExts = new Map<string, number>();
  const filmmakingProjExts = new Map<string, number>();
  const filmmakingMediaExts = new Map<string, number>();
  const docExts = new Map<string, number>();
  let legalDocFiles = 0;
  let legalOtherFiles = 0;
  const legalLexemes = new Set<string>();
  const clinicalExts = new Map<string, number>();
  let clinicalDocFiles = 0;
  let clinicalOtherFiles = 0;
  const clinicalLexemes = new Set<string>();
  const softwareManifests = new Map<string, number>();
  const softwareExts = new Map<string, number>();

  const classifyFile = (name: string): void => {
    const lower = name.toLowerCase();
    if (MECHATRONICS_MANIFESTS[lower]) bump(mechatronicsManifests, MECHATRONICS_MANIFESTS[lower]);
    if (SOFTWARE_MANIFESTS[lower]) bump(softwareManifests, SOFTWARE_MANIFESTS[lower]);

    if (lower.endsWith('.fhir.json')) {
      bump(clinicalExts, '.fhir.json');
      return;
    }
    if (lower.endsWith('.nii.gz')) {
      bump(clinicalExts, '.nii');
      return;
    }

    const ext = path.extname(lower);
    const stemLower = ext ? lower.slice(0, -ext.length) : lower;
    let isSoftwareSource = false;
    let isDoc = false;

    if (ext) {
      if (MECHATRONICS_EXTS.has(ext)) bump(mechatronicsExts, ext);
      if (FILMMAKING_PROJECT_EXTS.has(ext)) bump(filmmakingProjExts, ext);
      if (FILMMAKING_MEDIA_EXTS.has(ext)) bump(filmmakingMediaExts, ext);
      if (CLINICAL_EXTS.has(ext)) bump(clinicalExts, ext);
      if (DOC_EXTS.has(ext)) {
        bump(docExts, ext);
        isDoc = true;
      }
      if (SOFTWARE_EXTS.has(ext)) {
        bump(softwareExts, ext);
        isSoftwareSource = true;
      }
    }

    if (!isSoftwareSource) {
      const tokens = stemLower.split(/[^a-z0-9]+/).filter(Boolean);
      const cHits = matchLexemes(stemLower, tokens, CLINICAL_EXACT_TOKENS, CLINICAL_COMPOUND_SUBSTRINGS);
      const lHits = matchLexemes(stemLower, tokens, LEGAL_EXACT_TOKENS, LEGAL_COMPOUND_SUBSTRINGS);
      if (cHits.length > 0) {
        if (isDoc) clinicalDocFiles += 1;
        else clinicalOtherFiles += 1;
        for (const h of cHits) clinicalLexemes.add(canonicalLexemeLabel(h));
      }
      if (lHits.length > 0) {
        if (isDoc) legalDocFiles += 1;
        else legalOtherFiles += 1;
        for (const h of lHits) legalLexemes.add(canonicalLexemeLabel(h));
      }
    }
  };

  const walk = (dir: string, depth: number): void => {
    if (depth >= MAX_DEPTH || visitedEntries >= MAX_ENTRIES) return;
    let entries: import('node:fs').Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const subdirs: string[] = [];
    for (const entry of entries) {
      if (visitedEntries >= MAX_ENTRIES) break;
      if (entry.isSymbolicLink()) continue;
      visitedEntries += 1;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name.toLowerCase()) && depth + 1 < MAX_DEPTH) {
          subdirs.push(path.join(dir, entry.name));
        }
        continue;
      }
      if (entry.isFile()) {
        scannedFiles += 1;
        classifyFile(entry.name);
      }
    }
    for (const sub of subdirs) {
      if (visitedEntries >= MAX_ENTRIES) break;
      walk(sub, depth + 1);
    }
  };

  walk(rootPath, 0);

  if (scannedFiles === 0) {
    return { domain: 'general', confidence: 0, signals: [], scanned_files: 0, duration_ms: Date.now() - started };
  }

  const codeManifestCount = sumValues(softwareManifests);
  const softwareFileCount = sumValues(softwareExts);
  const mechManifestCount = sumValues(mechatronicsManifests);
  const mechFileCount = sumValues(mechatronicsExts);
  const filmProjCount = sumValues(filmmakingProjExts);
  const filmMediaCount = sumValues(filmmakingMediaExts);
  const docCount = sumValues(docExts);
  const clinicalExtCount = sumValues(clinicalExts);

  let mechScore = mechManifestCount * 6.5 + scaledCountWeight(mechFileCount, 3.0, 12);
  if (mechManifestCount > 0 && mechFileCount > 0) mechScore += 2.5;

  const mediaRatio = filmMediaCount / scannedFiles;
  let filmScore = scaledCountWeight(filmProjCount, 3.6, 10);
  if (filmMediaCount >= 2 && mediaRatio >= 0.40) {
    filmScore += scaledCountWeight(filmMediaCount, 2.2, 12) + mediaRatio * 4.0;
  } else if (filmProjCount > 0 && filmMediaCount > 0) {
    filmScore += scaledCountWeight(filmMediaCount, 1.2, 10);
  }

  let legalScore = 0;
  if (legalDocFiles > 0 || (legalLexemes.size > 0 && docCount > 0)) {
    legalScore = scaledCountWeight(legalDocFiles, 3.6, 10)
      + scaledCountWeight(legalOtherFiles, 1.4, 8)
      + Math.min(legalLexemes.size, 6) * 1.4
      + scaledCountWeight(docCount, 0.7, 12);
  } else if (legalOtherFiles >= 2 && codeManifestCount === 0) {
    legalScore = scaledCountWeight(legalOtherFiles, 2.0, 8) + Math.min(legalLexemes.size, 5) * 1.1;
  }
  if (codeManifestCount > 0) legalScore *= 0.15;
  else if (softwareFileCount > docCount * 2 + 4) legalScore *= 0.35;

  let clinicalScore = scaledCountWeight(clinicalExtCount, 4.2, 10);
  let clinicalLexScore = 0;
  if (clinicalDocFiles > 0 || (clinicalLexemes.size > 0 && docCount > 0)) {
    clinicalLexScore = scaledCountWeight(clinicalDocFiles, 3.5, 10)
      + scaledCountWeight(clinicalOtherFiles, 1.6, 8)
      + Math.min(clinicalLexemes.size, 6) * 1.4
      + scaledCountWeight(docCount, 0.5, 10);
  } else if (clinicalOtherFiles >= 2 && codeManifestCount === 0) {
    clinicalLexScore = scaledCountWeight(clinicalOtherFiles, 2.0, 8) + Math.min(clinicalLexemes.size, 5) * 1.1;
  }
  if (codeManifestCount > 0) clinicalLexScore *= 0.12;
  else if (softwareFileCount > docCount * 2 + 4) clinicalLexScore *= 0.30;
  clinicalScore += clinicalLexScore;

  let swScore = codeManifestCount * 5.5 + scaledCountWeight(softwareFileCount, 1.15, 25);
  if (mechManifestCount > 0 && codeManifestCount === 0) swScore *= 0.55;

  const ranked: Array<[DomainId, number]> = [
    ['mechatronics', mechScore],
    ['filmmaking', filmScore],
    ['legal', legalScore],
    ['clinical', clinicalScore],
    ['software', swScore],
  ];
  ranked.sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]));

  const [topDomain, topScore] = ranked[0];
  const secondScore = ranked[1][1];
  const isAmbiguous = topScore < 2.5 || (secondScore > 0 && secondScore / topScore > 0.85 && topScore < 8.0);

  let domain: DomainId = 'general';
  let confidence = 0.4;
  let signals: string[] = [];

  if (isAmbiguous) {
    const generic: Array<[number, string]> = [];
    for (const [m, c] of softwareManifests) generic.push([c * 2, m]);
    for (const [ext, c] of docExts) generic.push([c, `${ext} (${c})`]);
    for (const [ext, c] of softwareExts) generic.push([c, `${ext} (${c})`]);
    confidence = topScore < 0.5 ? 0.4 : 0.45;
    signals = topSignals(generic);
  } else {
    domain = topDomain;
    const strength = 1 - Math.exp(-topScore / 7.5);
    const margin = topScore > 0 ? Math.max(0, Math.min(1, (topScore - secondScore) / topScore)) : 0;
    confidence = Math.round(Math.max(0, Math.min(0.99, 0.45 + 0.35 * strength + 0.20 * margin)) * 100) / 100;
    const items: Array<[number, string]> = [];
    if (domain === 'mechatronics') {
      for (const [m, c] of mechatronicsManifests) items.push([100 + c, m]);
      for (const [ext, c] of mechatronicsExts) items.push([10 + c, `${ext} (${c})`]);
    } else if (domain === 'filmmaking') {
      for (const [ext, c] of filmmakingProjExts) items.push([50 + c, `${ext} (${c})`]);
      for (const [ext, c] of filmmakingMediaExts) items.push([10 + c, `${ext} (${c})`]);
    } else if (domain === 'legal') {
      if (legalLexemes.size > 0) {
        const sample = [...legalLexemes].sort().slice(0, 4).join('/');
        items.push([100 + legalDocFiles, `legal filenames (${sample})`]);
      }
      for (const [ext, c] of docExts) items.push([10 + c, `${ext} (${c})`]);
    } else if (domain === 'clinical') {
      for (const [ext, c] of clinicalExts) items.push([100 + c, `${ext} (${c})`]);
      if (clinicalLexemes.size > 0) {
        const sample = [...clinicalLexemes].sort().slice(0, 4).join('/');
        items.push([60 + clinicalDocFiles, `clinical filenames (${sample})`]);
      }
      for (const [ext, c] of docExts) items.push([10 + c, `${ext} (${c})`]);
    } else if (domain === 'software') {
      for (const [m, c] of softwareManifests) items.push([100 + c, m]);
      for (const [ext, c] of softwareExts) items.push([10 + c, `${ext} (${c})`]);
    }
    signals = topSignals(items);
  }

  return {
    domain,
    confidence,
    signals,
    scanned_files: scannedFiles,
    duration_ms: Date.now() - started,
  };
}

function normalizeRemoteFingerprint(raw: unknown): DomainFingerprint | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isDomainId(r.domain)) return null;
  return {
    domain: r.domain,
    confidence: Number.isFinite(Number(r.confidence)) ? Number(r.confidence) : 0,
    signals: Array.isArray(r.signals) ? r.signals.map(String).slice(0, 5) : [],
    scanned_files: Number.isFinite(Number(r.scanned_files ?? r.scannedFiles)) ? Number(r.scanned_files ?? r.scannedFiles) : 0,
    duration_ms: Number.isFinite(Number(r.duration_ms ?? r.durationMs)) ? Number(r.duration_ms ?? r.durationMs) : 0,
  };
}

/**
 * Classifies a workspace root via Rust `clankerd` (`clanker/workspace.fingerprint`) when available,
 * with automatic offline TypeScript fallback when `clankerd` is not running.
 */
async function fingerprintWorkspace(root: string | null | undefined, opts: FingerprintOptions = {}): Promise<DomainFingerprint> {
  const rootPath = typeof root === 'string' ? root.trim() : '';
  const client = opts.daemonClient;
  if (rootPath && client && typeof client.sendRpc === 'function') {
    const supported = typeof client.supportsService === 'function' ? client.supportsService('workspace', 1) : true;
    if (supported) {
      try {
        const raw = await client.sendRpc('clanker/workspace.fingerprint', { root: rootPath });
        const normalized = normalizeRemoteFingerprint(raw);
        if (normalized) return normalized;
      } catch {
        // Fall back seamlessly to local bounded TS scanner.
      }
    }
  }
  return fingerprintWorkspaceSync(rootPath);
}

module.exports = {
  DOMAIN_IDS,
  getDomainLens,
  listDomainLenses,
  fingerprintWorkspace,
  fingerprintWorkspaceSync,
};
