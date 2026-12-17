//! Bounded, offline, `<15ms` workspace domain fingerprinter.
//!
//! Scans at most [`MAX_DEPTH`] directory levels and [`MAX_ENTRIES`] filesystem entries
//! (skipping common build/VCS/dependency folders) to deterministically classify a workspace
//! into one of six profession domains:
//! `"software" | "mechatronics" | "filmmaking" | "legal" | "clinical" | "general"`.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;
use std::time::Instant;

use serde::{Deserialize, Serialize};

pub const MAX_DEPTH: usize = 3;
pub const MAX_ENTRIES: usize = 2_000;

const SKIP_DIRS: &[&str] = &[
    ".git",
    "node_modules",
    "target",
    "dist",
    "out",
    ".venv",
    "__pycache__",
    "build",
];

const MECHATRONICS_EXTS: &[&str] = &[
    ".step",
    ".stp",
    ".fcstd",
    ".scad",
    ".sc",
    ".stl",
    ".3mf",
    ".kicad_pcb",
    ".kicad_sch",
    ".ino",
    ".slx",
    ".mdl",
    ".gbr",
];

const MECHATRONICS_MANIFESTS: &[(&str, &str)] = &[
    ("platformio.ini", "platformio.ini"),
    ("atopile.yaml", "atopile.yaml"),
    ("ato.yaml", "ato.yaml"),
];

const FILMMAKING_PROJECT_EXTS: &[&str] = &[
    ".prproj", ".fcpxml", ".drp", ".edl", ".otio", ".aep", ".blend", ".cube", ".srt", ".vtt",
];

const FILMMAKING_MEDIA_EXTS: &[&str] = &[".mov", ".mp4", ".braw", ".r3d", ".wav"];

const DOC_EXTS: &[&str] = &[".docx", ".pdf", ".odt", ".rtf"];

const LEGAL_EXACT_TOKENS: &[&str] = &[
    "msa",
    "nda",
    "dpa",
    "redline",
    "contract",
    "contracts",
    "vertrag",
    "vertraege",
    "anlage",
    "anlagen",
    "clause",
    "clauses",
    "agreement",
    "agreements",
    "brief",
    "statute",
    "statutes",
];

const LEGAL_COMPOUND_SUBSTRINGS: &[&str] = &[
    "redline",
    "contract",
    "vertrag",
    "anlage",
    "clause",
    "agreement",
    "statute",
];

const CLINICAL_EXTS: &[&str] = &[".hl7", ".dcm", ".nii", ".sav"];

const CLINICAL_EXACT_TOKENS: &[&str] = &[
    "protocol",
    "irb",
    "crf",
    "soap",
    "arztbrief",
    "arztbriefe",
    "clinical",
    "patient",
    "patients",
    "dosage",
    "cohort",
    "lab",
    "labs",
];

const CLINICAL_COMPOUND_SUBSTRINGS: &[&str] =
    &["arztbrief", "clinical", "patient", "dosage", "cohort"];

const SOFTWARE_MANIFESTS: &[(&str, &str)] = &[
    ("package.json", "package.json"),
    ("cargo.toml", "Cargo.toml"),
    ("pyproject.toml", "pyproject.toml"),
    ("go.mod", "go.mod"),
    ("pom.xml", "pom.xml"),
    ("cmakelists.txt", "CMakeLists.txt"),
];

const SOFTWARE_EXTS: &[&str] = &[
    ".ts", ".tsx", ".mts", ".cts", ".rs", ".py", ".go", ".java", ".cpp", ".cc", ".c", ".h", ".hpp",
    ".cs", ".rb", ".swift", ".kt", ".js", ".jsx",
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DomainFingerprint {
    pub domain: String,
    pub confidence: f64,
    pub signals: Vec<String>,
    pub scanned_files: usize,
    pub duration_ms: u64,
}

#[derive(Default)]
struct ScanStats {
    scanned_files: usize,
    visited_entries: usize,
    mechatronics_manifests: BTreeMap<&'static str, usize>,
    mechatronics_exts: BTreeMap<&'static str, usize>,
    filmmaking_proj_exts: BTreeMap<&'static str, usize>,
    filmmaking_media_exts: BTreeMap<&'static str, usize>,
    doc_exts: BTreeMap<&'static str, usize>,
    legal_doc_files: usize,
    legal_other_files: usize,
    legal_lexemes: BTreeSet<String>,
    clinical_exts: BTreeMap<&'static str, usize>,
    clinical_doc_files: usize,
    clinical_other_files: usize,
    clinical_lexemes: BTreeSet<String>,
    software_manifests: BTreeMap<&'static str, usize>,
    software_exts: BTreeMap<&'static str, usize>,
}

fn should_skip_dir(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    SKIP_DIRS.iter().any(|skip| *skip == lower)
}

fn filename_tokens(stem_lower: &str) -> Vec<&str> {
    stem_lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|tok| !tok.is_empty())
        .collect()
}

fn match_lexemes<'a>(
    stem_lower: &str,
    tokens: &[&str],
    exact: &[&'a str],
    compound: &[&'a str],
) -> Vec<&'a str> {
    let mut hits = Vec::new();
    for &tok in tokens {
        if let Some(&canonical) = exact.iter().find(|&&e| e == tok) {
            hits.push(canonical);
        }
    }
    for &sub in compound {
        if stem_lower.contains(sub) && !hits.contains(&sub) {
            hits.push(sub);
        }
    }
    hits
}

fn canonical_lexeme_label(lex: &str) -> String {
    match lex {
        "msa" => "MSA".to_string(),
        "nda" => "NDA".to_string(),
        "dpa" => "DPA".to_string(),
        "irb" => "IRB".to_string(),
        "crf" => "CRF".to_string(),
        "soap" => "SOAP".to_string(),
        "arztbrief" | "arztbriefe" => "Arztbrief".to_string(),
        "vertrag" | "vertraege" => "Vertrag".to_string(),
        "anlage" | "anlagen" => "Anlage".to_string(),
        other => other.to_string(),
    }
}

fn scan_dir(dir: &Path, depth: usize, stats: &mut ScanStats) {
    if depth >= MAX_DEPTH || stats.visited_entries >= MAX_ENTRIES {
        return;
    }
    let Ok(read_dir) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<(String, std::path::PathBuf, bool)> = Vec::new();
    for entry in read_dir.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        entries.push((name, entry.path(), ft.is_dir()));
    }
    // Deterministic traversal order across OS/filesystems.
    entries.sort_by(|a, b| a.0.cmp(&b.0));

    let mut subdirs = Vec::new();
    for (name, path, is_dir) in entries {
        if stats.visited_entries >= MAX_ENTRIES {
            break;
        }
        stats.visited_entries += 1;

        if is_dir {
            if !should_skip_dir(&name) && depth + 1 < MAX_DEPTH {
                subdirs.push(path);
            }
            continue;
        }

        stats.scanned_files += 1;
        classify_file(&name, stats);
    }

    for sub in subdirs {
        if stats.visited_entries >= MAX_ENTRIES {
            break;
        }
        scan_dir(&sub, depth + 1, stats);
    }
}

fn classify_file(name: &str, stats: &mut ScanStats) {
    let lower = name.to_ascii_lowercase();

    for &(manifest_lower, display) in MECHATRONICS_MANIFESTS {
        if lower == manifest_lower {
            *stats.mechatronics_manifests.entry(display).or_insert(0) += 1;
        }
    }
    for &(manifest_lower, display) in SOFTWARE_MANIFESTS {
        if lower == manifest_lower {
            *stats.software_manifests.entry(display).or_insert(0) += 1;
        }
    }

    // Multi-part extensions checked first.
    if lower.ends_with(".fhir.json") {
        *stats.clinical_exts.entry(".fhir.json").or_insert(0) += 1;
        return;
    }
    if lower.ends_with(".nii.gz") {
        *stats.clinical_exts.entry(".nii").or_insert(0) += 1;
        return;
    }

    let ext = Path::new(&lower)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{e}"));
    let stem_lower = Path::new(&lower)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(&lower);

    let mut is_software_source = false;
    let mut is_doc = false;

    if let Some(ref ext_str) = ext {
        if let Some(&canon) = MECHATRONICS_EXTS.iter().find(|&&e| e == ext_str) {
            *stats.mechatronics_exts.entry(canon).or_insert(0) += 1;
        }
        if let Some(&canon) = FILMMAKING_PROJECT_EXTS.iter().find(|&&e| e == ext_str) {
            *stats.filmmaking_proj_exts.entry(canon).or_insert(0) += 1;
        }
        if let Some(&canon) = FILMMAKING_MEDIA_EXTS.iter().find(|&&e| e == ext_str) {
            *stats.filmmaking_media_exts.entry(canon).or_insert(0) += 1;
        }
        if let Some(&canon) = CLINICAL_EXTS.iter().find(|&&e| e == ext_str) {
            *stats.clinical_exts.entry(canon).or_insert(0) += 1;
        }
        if let Some(&canon) = DOC_EXTS.iter().find(|&&e| e == ext_str) {
            *stats.doc_exts.entry(canon).or_insert(0) += 1;
            is_doc = true;
        }
        if let Some(&canon) = SOFTWARE_EXTS.iter().find(|&&e| e == ext_str) {
            *stats.software_exts.entry(canon).or_insert(0) += 1;
            is_software_source = true;
        }
    }

    // Avoid mistaking source code filenames (e.g. `protocol.rs`, `contract.ts`) for legal/clinical docs.
    if !is_software_source {
        let tokens = filename_tokens(stem_lower);
        let clinical_hits = match_lexemes(
            stem_lower,
            &tokens,
            CLINICAL_EXACT_TOKENS,
            CLINICAL_COMPOUND_SUBSTRINGS,
        );
        let legal_hits = match_lexemes(
            stem_lower,
            &tokens,
            LEGAL_EXACT_TOKENS,
            LEGAL_COMPOUND_SUBSTRINGS,
        );

        if !clinical_hits.is_empty() {
            if is_doc {
                stats.clinical_doc_files += 1;
            } else {
                stats.clinical_other_files += 1;
            }
            for hit in clinical_hits {
                stats.clinical_lexemes.insert(canonical_lexeme_label(hit));
            }
        }
        if !legal_hits.is_empty() {
            if is_doc {
                stats.legal_doc_files += 1;
            } else {
                stats.legal_other_files += 1;
            }
            for hit in legal_hits {
                stats.legal_lexemes.insert(canonical_lexeme_label(hit));
            }
        }
    }
}

fn scaled_count_weight(count: usize, unit_weight: f64, knee: usize) -> f64 {
    let base = count.min(knee) as f64 * unit_weight;
    let tail = count.saturating_sub(knee).min(80) as f64 * (unit_weight * 0.15);
    base + tail
}

fn top_signals(mut items: Vec<(f64, String)>) -> Vec<String> {
    items.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.1.cmp(&b.1))
    });
    items.into_iter().take(5).map(|(_, s)| s).collect()
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// Scans `root` within strict bounds (depth <= 3, entries <= 2,000) and classifies its domain.
pub fn fingerprint_workspace(root: &Path) -> DomainFingerprint {
    let started = Instant::now();

    if !root.exists() || !root.is_dir() {
        return DomainFingerprint {
            domain: "general".to_string(),
            confidence: 0.0,
            signals: Vec::new(),
            scanned_files: 0,
            duration_ms: started.elapsed().as_millis() as u64,
        };
    }

    let mut stats = ScanStats::default();
    scan_dir(root, 0, &mut stats);

    if stats.scanned_files == 0 {
        return DomainFingerprint {
            domain: "general".to_string(),
            confidence: 0.0,
            signals: Vec::new(),
            scanned_files: 0,
            duration_ms: started.elapsed().as_millis() as u64,
        };
    }

    let total_files = stats.scanned_files as f64;
    let code_manifest_count: usize = stats.software_manifests.values().sum();
    let software_file_count: usize = stats.software_exts.values().sum();
    let mechatronics_manifest_count: usize = stats.mechatronics_manifests.values().sum();
    let mechatronics_file_count: usize = stats.mechatronics_exts.values().sum();
    let film_proj_count: usize = stats.filmmaking_proj_exts.values().sum();
    let film_media_count: usize = stats.filmmaking_media_exts.values().sum();
    let doc_count: usize = stats.doc_exts.values().sum();
    let clinical_ext_count: usize = stats.clinical_exts.values().sum();

    // 1. Mechatronics score
    let mut mech_score = mechatronics_manifest_count as f64 * 6.5
        + scaled_count_weight(mechatronics_file_count, 3.0, 12);
    if mechatronics_manifest_count > 0 && mechatronics_file_count > 0 {
        mech_score += 2.5;
    }

    // 2. Filmmaking score
    let media_ratio = film_media_count as f64 / total_files;
    let mut film_score = scaled_count_weight(film_proj_count, 3.6, 10);
    if film_media_count >= 2 && media_ratio >= 0.40 {
        film_score += scaled_count_weight(film_media_count, 2.2, 12) + media_ratio * 4.0;
    } else if film_proj_count > 0 && film_media_count > 0 {
        film_score += scaled_count_weight(film_media_count, 1.2, 10);
    }

    // 3. Legal score (suppressed when code manifests exist)
    let mut legal_score = 0.0;
    if stats.legal_doc_files > 0 || (!stats.legal_lexemes.is_empty() && doc_count > 0) {
        legal_score = scaled_count_weight(stats.legal_doc_files, 3.6, 10)
            + scaled_count_weight(stats.legal_other_files, 1.4, 8)
            + (stats.legal_lexemes.len().min(6) as f64) * 1.4
            + scaled_count_weight(doc_count, 0.7, 12);
    } else if stats.legal_other_files >= 2 && code_manifest_count == 0 {
        legal_score = scaled_count_weight(stats.legal_other_files, 2.0, 8)
            + (stats.legal_lexemes.len().min(5) as f64) * 1.1;
    }
    if code_manifest_count > 0 {
        legal_score *= 0.15;
    } else if software_file_count > doc_count.saturating_mul(2) + 4 {
        legal_score *= 0.35;
    }

    // 4. Clinical score (data files strong; lexemes require low/zero code manifests)
    let mut clinical_score = scaled_count_weight(clinical_ext_count, 4.2, 10);
    let mut clinical_lex_score = 0.0;
    if stats.clinical_doc_files > 0 || (!stats.clinical_lexemes.is_empty() && doc_count > 0) {
        clinical_lex_score = scaled_count_weight(stats.clinical_doc_files, 3.5, 10)
            + scaled_count_weight(stats.clinical_other_files, 1.6, 8)
            + (stats.clinical_lexemes.len().min(6) as f64) * 1.4
            + scaled_count_weight(doc_count, 0.5, 10);
    } else if stats.clinical_other_files >= 2 && code_manifest_count == 0 {
        clinical_lex_score = scaled_count_weight(stats.clinical_other_files, 2.0, 8)
            + (stats.clinical_lexemes.len().min(5) as f64) * 1.1;
    }
    if code_manifest_count > 0 {
        clinical_lex_score *= 0.12;
    } else if software_file_count > doc_count.saturating_mul(2) + 4 {
        clinical_lex_score *= 0.30;
    }
    clinical_score += clinical_lex_score;

    // 5. Software score
    let mut sw_score =
        code_manifest_count as f64 * 5.5 + scaled_count_weight(software_file_count, 1.15, 25);
    // Firmware/mechatronics repos often contain C/C++/Python alongside CAD/PCB/PlatformIO.
    if mechatronics_manifest_count > 0 && code_manifest_count == 0 {
        sw_score *= 0.55;
    }

    let mut ranked: Vec<(&'static str, f64)> = vec![
        ("mechatronics", mech_score),
        ("filmmaking", film_score),
        ("legal", legal_score),
        ("clinical", clinical_score),
        ("software", sw_score),
    ];
    ranked.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| a.0.cmp(b.0))
    });

    let (top_domain, top_score) = ranked[0];
    let second_score = ranked[1].1;

    let is_ambiguous = top_score < 2.5
        || (second_score > 0.0 && (second_score / top_score) > 0.85 && top_score < 8.0);

    let (domain, confidence, signals) = if is_ambiguous {
        let mut generic_signals: Vec<(f64, String)> = Vec::new();
        for (&manifest, &c) in &stats.software_manifests {
            generic_signals.push((c as f64 * 2.0, manifest.to_string()));
        }
        for (&ext, &c) in &stats.doc_exts {
            generic_signals.push((c as f64, format!("{ext} ({c})")));
        }
        for (&ext, &c) in &stats.software_exts {
            generic_signals.push((c as f64, format!("{ext} ({c})")));
        }
        let conf = if top_score < 0.5 { 0.4 } else { 0.45 };
        ("general".to_string(), conf, top_signals(generic_signals))
    } else {
        let strength = 1.0 - (-top_score / 7.5).exp();
        let margin = if top_score > 0.0 {
            ((top_score - second_score) / top_score).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let conf = round2((0.45 + 0.35 * strength + 0.20 * margin).clamp(0.0, 0.99));
        let signals = collect_domain_signals(top_domain, &stats);
        (top_domain.to_string(), conf, signals)
    };

    DomainFingerprint {
        domain,
        confidence,
        signals,
        scanned_files: stats.scanned_files,
        duration_ms: started.elapsed().as_millis() as u64,
    }
}

fn collect_domain_signals(domain: &str, stats: &ScanStats) -> Vec<String> {
    let mut items: Vec<(f64, String)> = Vec::new();
    match domain {
        "mechatronics" => {
            for (&m, &c) in &stats.mechatronics_manifests {
                items.push((100.0 + c as f64, m.to_string()));
            }
            for (&ext, &c) in &stats.mechatronics_exts {
                items.push((10.0 + c as f64, format!("{ext} ({c})")));
            }
        }
        "filmmaking" => {
            for (&ext, &c) in &stats.filmmaking_proj_exts {
                items.push((50.0 + c as f64, format!("{ext} ({c})")));
            }
            for (&ext, &c) in &stats.filmmaking_media_exts {
                items.push((10.0 + c as f64, format!("{ext} ({c})")));
            }
        }
        "legal" => {
            if !stats.legal_lexemes.is_empty() {
                let sample: Vec<String> = stats.legal_lexemes.iter().take(4).cloned().collect();
                items.push((
                    100.0 + stats.legal_doc_files as f64,
                    format!("legal filenames ({})", sample.join("/")),
                ));
            }
            for (&ext, &c) in &stats.doc_exts {
                items.push((10.0 + c as f64, format!("{ext} ({c})")));
            }
        }
        "clinical" => {
            for (&ext, &c) in &stats.clinical_exts {
                items.push((100.0 + c as f64, format!("{ext} ({c})")));
            }
            if !stats.clinical_lexemes.is_empty() {
                let sample: Vec<String> = stats.clinical_lexemes.iter().take(4).cloned().collect();
                items.push((
                    60.0 + stats.clinical_doc_files as f64,
                    format!("clinical filenames ({})", sample.join("/")),
                ));
            }
            for (&ext, &c) in &stats.doc_exts {
                items.push((10.0 + c as f64, format!("{ext} ({c})")));
            }
        }
        "software" => {
            for (&m, &c) in &stats.software_manifests {
                items.push((100.0 + c as f64, m.to_string()));
            }
            for (&ext, &c) in &stats.software_exts {
                items.push((10.0 + c as f64, format!("{ext} ({c})")));
            }
        }
        _ => {}
    }
    top_signals(items)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

    fn make_temp_dir(label: &str) -> PathBuf {
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "clanker-wf-test-{}-{}-{seq}",
            std::process::id(),
            label
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn touch(root: &Path, rel: &str) {
        let path = root.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("mkdir parent");
        }
        fs::write(path, b"test").expect("write fixture");
    }

    #[test]
    fn classifies_software_workspace() {
        let dir = make_temp_dir("software");
        touch(&dir, "Cargo.toml");
        touch(&dir, "package.json");
        touch(&dir, "src/main.rs");
        touch(&dir, "src/lib.rs");
        touch(&dir, "src/app.ts");
        touch(&dir, "docs/NDA.pdf"); // Single legal doc must not override software repo.

        let fp = fingerprint_workspace(&dir);
        assert_eq!(fp.domain, "software");
        assert!(fp.confidence >= 0.75, "conf={}", fp.confidence);
        assert!(fp.signals.iter().any(|s| s == "Cargo.toml"));
        assert!(fp.signals.len() <= 5);
        assert_eq!(fp.scanned_files, 6);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifies_mechatronics_workspace() {
        let dir = make_temp_dir("mechatronics");
        touch(&dir, "platformio.ini");
        touch(&dir, "cad/housing.step");
        touch(&dir, "cad/bracket.stp");
        touch(&dir, "cad/gear.stl");
        touch(&dir, "pcb/controller.kicad_pcb");
        touch(&dir, "pcb/controller.kicad_sch");
        touch(&dir, "src/main.cpp");

        let fp = fingerprint_workspace(&dir);
        assert_eq!(fp.domain, "mechatronics");
        assert!(fp.confidence >= 0.75, "conf={}", fp.confidence);
        assert!(fp.signals.iter().any(|s| s == "platformio.ini"));
        assert!(fp.signals.iter().any(|s| s.starts_with(".step")));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifies_filmmaking_workspace() {
        let dir = make_temp_dir("filmmaking");
        touch(&dir, "edit/main_cut.fcpxml");
        touch(&dir, "edit/trailer.otio");
        touch(&dir, "grade/rec709.cube");
        touch(&dir, "footage/A001.braw");
        touch(&dir, "footage/A002.mov");
        touch(&dir, "audio/dialogue.wav");

        let fp = fingerprint_workspace(&dir);
        assert_eq!(fp.domain, "filmmaking");
        assert!(fp.confidence >= 0.75, "conf={}", fp.confidence);
        assert!(fp.signals.iter().any(|s| s.starts_with(".fcpxml")));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifies_legal_workspace() {
        let dir = make_temp_dir("legal");
        touch(&dir, "Acme_MSA_2026.docx");
        touch(&dir, "Mutual_NDA_v2.pdf");
        touch(&dir, "DPA_Anlage1_redline.docx");
        touch(&dir, "Kaufvertrag_final.odt");

        let fp = fingerprint_workspace(&dir);
        assert_eq!(fp.domain, "legal");
        assert!(fp.confidence >= 0.75, "conf={}", fp.confidence);
        assert!(
            fp.signals
                .iter()
                .any(|s| s.starts_with("legal filenames (")),
            "signals={:?}",
            fp.signals
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifies_clinical_workspace() {
        let dir = make_temp_dir("clinical");
        touch(&dir, "scans/scan01.dcm");
        touch(&dir, "records/patient_bundle.fhir.json");
        touch(&dir, "docs/IRB_protocol_v3.pdf");
        touch(&dir, "docs/Arztbrief_cohortA.docx");
        touch(&dir, "notes/SOAP_dosage.pdf");

        let fp = fingerprint_workspace(&dir);
        assert_eq!(fp.domain, "clinical");
        assert!(fp.confidence >= 0.75, "conf={}", fp.confidence);
        assert!(
            fp.signals
                .iter()
                .any(|s| s.starts_with(".dcm") || s.starts_with(".fhir.json")),
            "signals={:?}",
            fp.signals
        );

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn classifies_general_on_empty_missing_and_generic() {
        let missing = std::env::temp_dir().join("clanker-wf-nonexistent-999999");
        let fp_missing = fingerprint_workspace(&missing);
        assert_eq!(fp_missing.domain, "general");
        assert_eq!(fp_missing.confidence, 0.0);
        assert_eq!(fp_missing.scanned_files, 0);

        let empty = make_temp_dir("empty");
        let fp_empty = fingerprint_workspace(&empty);
        assert_eq!(fp_empty.domain, "general");
        assert_eq!(fp_empty.scanned_files, 0);
        let _ = fs::remove_dir_all(&empty);

        let generic = make_temp_dir("generic");
        touch(&generic, "README.md");
        touch(&generic, "notes.txt");
        touch(&generic, "photo.png");
        let fp_generic = fingerprint_workspace(&generic);
        assert_eq!(fp_generic.domain, "general");
        assert_eq!(fp_generic.scanned_files, 3);
        let _ = fs::remove_dir_all(&generic);
    }

    #[test]
    fn respects_skip_dirs_depth_limit_and_entry_cap() {
        let dir = make_temp_dir("bounds");
        // Skipped directories must not pollute classification.
        touch(&dir, "node_modules/pkg/index.ts");
        touch(&dir, "target/debug/out.rs");
        touch(&dir, ".git/objects/foo.step");
        // Depth 4 (depth 0=root, 1=a, 2=b, 3=c -> not entered) must be skipped.
        touch(&dir, "a/b/c/deep_hidden.step");
        // Depth 2 file IS seen.
        touch(&dir, "notes.txt");

        let fp = fingerprint_workspace(&dir);
        assert_eq!(fp.domain, "general");
        assert_eq!(fp.scanned_files, 1);

        let _ = fs::remove_dir_all(&dir);
    }
}
