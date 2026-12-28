#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PROTOCOL_VERSION = 1;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUST_DIR = path.join(ROOT, 'core');
const DEFAULT_OUT_DIR = path.join(ROOT, 'extensions', 'chat', 'bin');

const TARGET_MAP = {
  'x86_64-unknown-linux-musl': { platformKey: 'linux-x64', binName: 'clanker-core', daemonBinName: 'clankerd', isWindows: false, isMusl: true, isMsvc: false },
  'x86_64-unknown-linux-gnu': { platformKey: 'linux-x64', binName: 'clanker-core', daemonBinName: 'clankerd', isWindows: false, isMusl: false, isMsvc: false },
  'aarch64-unknown-linux-musl': { platformKey: 'linux-arm64', binName: 'clanker-core', daemonBinName: 'clankerd', isWindows: false, isMusl: true, isMsvc: false },
  'aarch64-unknown-linux-gnu': { platformKey: 'linux-arm64', binName: 'clanker-core', daemonBinName: 'clankerd', isWindows: false, isMusl: false, isMsvc: false },
  'x86_64-pc-windows-msvc': { platformKey: 'win32-x64', binName: 'clanker-core.exe', daemonBinName: 'clankerd.exe', isWindows: true, isMusl: false, isMsvc: true },
  'x86_64-pc-windows-gnu': { platformKey: 'win32-x64', binName: 'clanker-core.exe', daemonBinName: 'clankerd.exe', isWindows: true, isMusl: false, isMsvc: false },
  'aarch64-pc-windows-msvc': { platformKey: 'win32-arm64', binName: 'clanker-core.exe', daemonBinName: 'clankerd.exe', isWindows: true, isMusl: false, isMsvc: true },
  'x86_64-apple-darwin': { platformKey: 'darwin-x64', binName: 'clanker-core', daemonBinName: 'clankerd', isWindows: false, isMusl: false, isMsvc: false },
  'aarch64-apple-darwin': { platformKey: 'darwin-arm64', binName: 'clanker-core', daemonBinName: 'clankerd', isWindows: false, isMusl: false, isMsvc: false },
};

const PLATFORM_KEY_RE = /^(linux|win32|darwin)-(x64|arm64)$/;

export function readCargoVersion(rustDir = RUST_DIR) {
  const workspaceToml = fs.readFileSync(path.join(rustDir, 'Cargo.toml'), 'utf8');
  const wsSection = workspaceToml.match(/\[workspace\.package\]([\s\S]*?)(?:\r?\n\[|$)/);
  if (wsSection) {
    const ver = wsSection[1].match(/^\s*version\s*=\s*"([^"]+)"/m);
    if (ver) return ver[1];
  }
  const coreToml = fs.readFileSync(path.join(rustDir, 'clanker-core', 'Cargo.toml'), 'utf8');
  const ver = coreToml.match(/^\s*version\s*=\s*"([^"]+)"/m);
  if (ver) return ver[1];
  throw new Error(`Could not determine clanker-core version from ${path.join(rustDir, 'Cargo.toml')}`);
}

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function resolveTargetSpec(targetArg) {
  if (!targetArg || targetArg === 'host') {
    const isWindows = process.platform === 'win32';
    return {
      cargoTarget: null,
      platformKey: `${process.platform}-${process.arch}`,
      binName: isWindows ? 'clanker-core.exe' : 'clanker-core',
      daemonBinName: isWindows ? 'clankerd.exe' : 'clankerd',
      isWindows,
      isMusl: false,
      isMsvc: isWindows,
    };
  }
  const mapped = TARGET_MAP[targetArg];
  if (!mapped) {
    throw new Error(`Unsupported --target "${targetArg}". Supported: host, ${Object.keys(TARGET_MAP).join(', ')}`);
  }
  return { cargoTarget: targetArg, ...mapped };
}

function appendRustFlag(existing, flag) {
  const cur = (existing || '').trim();
  if (!cur) return flag;
  if (cur.includes(flag)) return cur;
  return `${cur} ${flag}`;
}

function resolveCargoTargetDir() {
  if (process.env.CARGO_TARGET_DIR) {
    return path.resolve(process.env.CARGO_TARGET_DIR);
  }
  // Never build into a synced cloud folder if the repo happens to live inside one.
  if (!process.env.CI && /[\\/](Nextcloud|OneDrive)[\\/]/i.test(ROOT)) {
    return path.join(os.tmpdir(), 'clanker-cargo-target', path.basename(ROOT));
  }
  return path.join(RUST_DIR, 'target');
}

export function verifyLinuxMuslStatic(binPath) {
  if (process.platform !== 'linux') {
    console.log(`[musl-check] Skipping ldd/readelf check on non-Linux host (${process.platform}).`);
    return;
  }

  let checked = 0;

  const readelf = spawnSync('readelf', ['-d', binPath], { encoding: 'utf8' });
  if (!readelf.error) {
    checked += 1;
    const output = `${readelf.stdout || ''}\n${readelf.stderr || ''}`.trim();
    const needed = output
      .split(/\r?\n/)
      .filter((line) => /\(NEEDED\)/i.test(line));
    if (needed.length > 0) {
      throw new Error(
        `Static musl check failed (readelf -d found dynamic NEEDED dependencies in ${binPath}):\n${needed.join('\n')}`,
      );
    }
    console.log(`[musl-check] readelf -d OK (${output.split(/\r?\n/)[0] || 'no NEEDED entries'})`);
  }

  const ldd = spawnSync('ldd', [binPath], { encoding: 'utf8' });
  if (!ldd.error) {
    checked += 1;
    const output = `${ldd.stdout || ''}\n${ldd.stderr || ''}`.trim();
    const hasDynamicLink = /=>\s*\S+|libc\.so|ld-linux|glibc/i.test(output);
    const isStatic = /not a dynamic executable|statically linked/i.test(output);
    if (hasDynamicLink || !isStatic) {
      throw new Error(`Static musl check failed (ldd output for ${binPath}):\n${output}`);
    }
    console.log(`[musl-check] ldd OK (${output.replace(/\s+/g, ' ').trim()})`);
  }

  if (checked === 0) {
    console.warn('[musl-check] Warning: neither readelf nor ldd found in PATH; skipping static link verification.');
  }
}

export function generateManifest(outDir, { version = readCargoVersion(), fixUnixPermissions = true } = {}) {
  const absOut = path.resolve(outDir);
  if (!fs.existsSync(absOut)) {
    throw new Error(`Output directory does not exist: ${absOut}`);
  }

  const binaries = {};
  const daemons = {};
  const entries = fs.readdirSync(absOut, { withFileTypes: true })
    .filter((d) => d.isDirectory() && PLATFORM_KEY_RE.test(d.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const dir of entries) {
    const platformKey = dir.name;
    const isWin = platformKey.startsWith('win32-');
    const binName = isWin ? 'clanker-core.exe' : 'clanker-core';
    const fullPath = path.join(absOut, platformKey, binName);
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      if (fixUnixPermissions && !isWin && process.platform !== 'win32') {
        fs.chmodSync(fullPath, 0o755);
      }
      const stat = fs.statSync(fullPath);
      binaries[platformKey] = {
        path: `${platformKey}/${binName}`,
        sha256: sha256File(fullPath),
        size: stat.size,
      };
    }

    const daemonName = isWin ? 'clankerd.exe' : 'clankerd';
    const daemonPath = path.join(absOut, platformKey, daemonName);
    if (fs.existsSync(daemonPath) && fs.statSync(daemonPath).isFile()) {
      if (fixUnixPermissions && !isWin && process.platform !== 'win32') {
        fs.chmodSync(daemonPath, 0o755);
      }
      const stat = fs.statSync(daemonPath);
      const sha = sha256File(daemonPath);
      daemons[platformKey] = {
        path: `${platformKey}/${daemonName}`,
        sha256: sha,
        size: stat.size,
      };
      if (!binaries[platformKey]) {
        binaries[platformKey] = {
          path: `${platformKey}/${daemonName}`,
          args: ['core'],
          sha256: sha,
          size: stat.size,
        };
      }
    }
  }

  if (Object.keys(binaries).length === 0) {
    throw new Error(`No staged clanker-core binaries found under ${absOut}`);
  }

  const manifest = {
    protocolVersion: PROTOCOL_VERSION,
    version,
    binaries,
    ...(Object.keys(daemons).length > 0 ? { daemons } : {}),
  };

  const manifestPath = path.join(absOut, 'manifest.json');
  fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { manifestPath, manifest };
}

export function verifyManifestDir(binDir, {
  requirePlatforms = [],
  verifyHostBinary = true,
  checkUnixExecutableBit = true,
} = {}) {
  const absDir = path.resolve(binDir);
  const manifestPath = path.join(absDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`Missing manifest.json in ${absDir}`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.protocolVersion !== PROTOCOL_VERSION) {
    throw new Error(`manifest.json protocolVersion=${manifest.protocolVersion} (expected ${PROTOCOL_VERSION})`);
  }
  if (typeof manifest.version !== 'string' || !manifest.version.trim()) {
    throw new Error('manifest.json missing non-empty version string');
  }
  if (!manifest.binaries || typeof manifest.binaries !== 'object' || Array.isArray(manifest.binaries)) {
    throw new Error('manifest.json missing binaries map');
  }

  const platformKeys = Object.keys(manifest.binaries);
  if (platformKeys.length === 0) {
    throw new Error('manifest.json contains no binaries');
  }

  for (const required of requirePlatforms) {
    if (!manifest.binaries[required]) {
      throw new Error(`manifest.json missing required platform "${required}" (found: ${platformKeys.join(', ')})`);
    }
    if (manifest.daemons && !manifest.daemons[required]) {
      throw new Error(`manifest.json missing required clankerd platform "${required}"`);
    }
  }

  const verifyEntry = (label, platformKey, entry) => {
    if (!entry || typeof entry.path !== 'string' || typeof entry.sha256 !== 'string' || !Number.isInteger(entry.size)) {
      throw new Error(`Invalid manifest ${label} entry for ${platformKey}`);
    }
    if (path.isAbsolute(entry.path) || entry.path.includes('..')) {
      throw new Error(`Unsafe relative path in manifest ${label} for ${platformKey}: ${entry.path}`);
    }
    const resolved = path.resolve(absDir, ...entry.path.split('/'));
    if (!resolved.startsWith(absDir + path.sep)) {
      throw new Error(`Manifest ${label} path escapes bin directory for ${platformKey}: ${entry.path}`);
    }
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      throw new Error(`Missing ${label} binary for ${platformKey}: ${resolved}`);
    }

    const stat = fs.statSync(resolved);
    if (stat.size !== entry.size) {
      throw new Error(`Size mismatch for ${label} ${platformKey}: expected ${entry.size}, got ${stat.size}`);
    }

    const actualSha = sha256File(resolved);
    if (actualSha !== entry.sha256.toLowerCase()) {
      throw new Error(`SHA-256 mismatch for ${label} ${platformKey}: expected ${entry.sha256}, got ${actualSha}`);
    }

    if (checkUnixExecutableBit && process.platform !== 'win32' && !platformKey.startsWith('win32-')) {
      if ((stat.mode & 0o111) === 0) {
        throw new Error(`Unix ${label} binary is missing executable permission (+x): ${resolved}`);
      }
    }

    return { platformKey, kind: label, path: resolved, size: stat.size, sha256: actualSha };
  };

  const verified = [];
  for (const [platformKey, entry] of Object.entries(manifest.binaries)) {
    verified.push(verifyEntry('clanker-core', platformKey, entry));
  }
  const verifiedDaemons = [];
  if (manifest.daemons && typeof manifest.daemons === 'object' && !Array.isArray(manifest.daemons)) {
    for (const [platformKey, entry] of Object.entries(manifest.daemons)) {
      verifiedDaemons.push(verifyEntry('clankerd', platformKey, entry));
    }
  }

  let handshake = null;
  let daemonHandshake = null;
  if (verifyHostBinary) {
    const hostKey = `${process.platform}-${process.arch}`;
    const hostEntry = manifest.binaries[hostKey];
    if (!hostEntry) {
      throw new Error(`manifest.json has no binary for current host platform "${hostKey}" (available: ${platformKeys.join(', ')})`);
    }
    const hostBin = path.resolve(absDir, ...hostEntry.path.split('/'));
    const coreArgs = Array.isArray(hostEntry.args) ? hostEntry.args.map(String) : [];
    const raw = execFileSync(hostBin, [...coreArgs, '--version'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const line = raw.split(/\r?\n/).find((l) => l.trim());
    if (!line) {
      throw new Error(`${hostBin} --version produced empty output`);
    }
    handshake = JSON.parse(line);
    if (handshake.protocolVersion !== PROTOCOL_VERSION) {
      throw new Error(`Handshake protocolVersion=${handshake.protocolVersion} (expected ${PROTOCOL_VERSION})`);
    }
    if (handshake.version !== manifest.version) {
      throw new Error(`Handshake version=${handshake.version} does not match manifest.json version=${manifest.version}`);
    }
    if (!Array.isArray(handshake.providers) || handshake.providers.length === 0) {
      throw new Error('Handshake missing non-empty providers array');
    }

    const hostDaemonEntry = manifest.daemons?.[hostKey];
    if (hostDaemonEntry) {
      const hostDaemon = path.resolve(absDir, ...hostDaemonEntry.path.split('/'));
      const rawDaemon = execFileSync(hostDaemon, ['--version'], {
        encoding: 'utf8',
        timeout: 5000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const daemonLine = rawDaemon.split(/\r?\n/).find((l) => l.trim());
      if (!daemonLine) {
        throw new Error(`${hostDaemon} --version produced empty output`);
      }
      daemonHandshake = JSON.parse(daemonLine);
      if (daemonHandshake.name !== 'clankerd') {
        throw new Error(`Daemon handshake name=${daemonHandshake.name} (expected clankerd)`);
      }
      if (daemonHandshake.protocolVersion !== PROTOCOL_VERSION) {
        throw new Error(`Daemon handshake protocolVersion=${daemonHandshake.protocolVersion} (expected ${PROTOCOL_VERSION})`);
      }
      if (daemonHandshake.version !== manifest.version) {
        throw new Error(`Daemon handshake version=${daemonHandshake.version} does not match manifest.json version=${manifest.version}`);
      }
      if (daemonHandshake.web === false) {
        throw new Error('clankerd was built without the hub\'s web page: core/clankerd/build.rs needs Node 24 (see the cargo warning).');
      }
      if (daemonHandshake.authMethod !== 'clankerd/authenticate') {
        throw new Error(`Daemon handshake authMethod=${daemonHandshake.authMethod} (expected clankerd/authenticate)`);
      }
    }
  }

  return { manifest, verified, verifiedDaemons, handshake, daemonHandshake };
}

function extractVsix(vsixPath, destDir) {
  const absVsix = path.resolve(vsixPath);
  if (!fs.existsSync(absVsix)) {
    throw new Error(`VSIX file not found: ${absVsix}`);
  }
  fs.mkdirSync(destDir, { recursive: true });

  if (process.platform === 'win32') {
    const psScript = [
      'Add-Type -AssemblyName System.IO.Compression.FileSystem;',
      '[System.IO.Compression.ZipFile]::ExtractToDirectory($env:CLANKER_VSIX_SRC, $env:CLANKER_VSIX_DST)',
    ].join(' ');
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      env: { ...process.env, CLANKER_VSIX_SRC: absVsix, CLANKER_VSIX_DST: destDir },
      encoding: 'utf8',
    });
    if (r.status !== 0) {
      throw new Error(`Failed to extract VSIX on Windows: ${r.stderr || r.stdout || `exit ${r.status}`}`);
    }
    return;
  }

  const r = spawnSync('unzip', ['-q', '-o', absVsix, '-d', destDir], { encoding: 'utf8' });
  if (r.status !== 0) {
    throw new Error(`Failed to extract VSIX via unzip: ${r.stderr || r.stdout || `exit ${r.status}`}`);
  }
}

function resolveVsixFile(vsixPathOrDir) {
  const abs = path.resolve(vsixPathOrDir);
  if (!fs.existsSync(abs)) {
    throw new Error(`VSIX path not found: ${abs}`);
  }
  if (fs.statSync(abs).isDirectory()) {
    const matches = fs.readdirSync(abs)
      .filter((name) => /^ai-chat-panel-.*\.vsix$/i.test(name))
      .sort();
    if (matches.length !== 1) {
      throw new Error(`Expected exactly 1 ai-chat-panel-*.vsix in ${abs}, found ${matches.length} (${matches.join(', ')})`);
    }
    return path.join(abs, matches[0]);
  }
  return abs;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

function verifyVendorManifestInVsix(tempDir) {
  const manifestRel = 'extension/media/vendor/vendor-manifest.json';
  const manifestPath = path.join(tempDir, manifestRel);
  if (!fs.existsSync(manifestPath) || fs.statSync(manifestPath).size === 0) {
    throw new Error(`Packaged VSIX is missing required vendor manifest: ${manifestRel}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (manifest.schemaVersion !== 1 || !manifest.assets || typeof manifest.assets !== 'object') {
    throw new Error(`Invalid vendor-manifest.json schema in VSIX: ${manifestRel}`);
  }
  const occt = manifest.assets.occt;
  if (!occt || !SHA256_HEX_RE.test(String(occt.sha256 || '')) || !Array.isArray(occt.urls) || occt.urls.length === 0) {
    throw new Error('vendor-manifest.json missing valid occt asset entry (sha256 + urls).');
  }
  const pdfExtras = manifest.assets['pdfjs-extras'];
  const pdfFiles = pdfExtras?.files && typeof pdfExtras.files === 'object' ? Object.entries(pdfExtras.files) : [];
  if (!pdfExtras || !Array.isArray(pdfExtras.urls) || pdfExtras.urls.length === 0 || pdfFiles.length === 0) {
    throw new Error('vendor-manifest.json missing valid pdfjs-extras asset entry (urls + files).');
  }
  for (const [rel, hash] of pdfFiles) {
    if (!SHA256_HEX_RE.test(String(hash || ''))) {
      throw new Error(`vendor-manifest.json has invalid SHA-256 for pdfjs-extras file "${rel}"`);
    }
  }
  if (manifest.stripped === true) {
    for (const excluded of [
      'extension/media/vendor/occt/occt-import-js.wasm',
      'extension/media/vendor/pdfjs/cmaps',
      'extension/media/vendor/pdfjs/standard_fonts',
    ]) {
      if (fs.existsSync(path.join(tempDir, excluded))) {
        throw new Error(`Diet VSIX should not contain stripped heavy vendor asset: ${excluded}`);
      }
    }
  }
  return {
    stripped: Boolean(manifest.stripped),
    occtVersion: occt.version,
    pdfjsVersion: pdfExtras.version,
    pdfjsExtraFileCount: pdfFiles.length,
  };
}

/** Every module the package offers must lie beside it with the hash it expects, or installing it fails for everyone. */
function verifyModuleCatalog(extensionDir, archiveDir) {
  const { modules } = JSON.parse(fs.readFileSync(path.join(extensionDir, 'modules', 'catalog.json'), 'utf8'));
  if (!modules?.length) throw new Error('Packaged VSIX has an empty module catalog.');
  for (const m of modules) {
    if (!/^https:\/\//.test(m.url || '')) throw new Error(`Module "${m.id}" has no download address.`);
    const archive = path.join(archiveDir, path.basename(m.url));
    if (!fs.existsSync(archive)) throw new Error(`Module archive missing beside the VSIX: ${path.basename(m.url)}`);
    const hash = crypto.createHash('sha256').update(fs.readFileSync(archive)).digest('hex');
    if (hash !== m.sha256) throw new Error(`Module archive ${path.basename(m.url)} does not match the catalog in the VSIX.`);
  }
  console.log(`[vsix-verify] Module archives match the catalog (${modules.map((m) => m.id).join(', ')})`);
}

export function verifyVsix(vsixPathOrDir, { requirePlatforms = [], skipBin = false } = {}) {
  const vsixPath = resolveVsixFile(vsixPathOrDir);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-vsix-verify-'));
  try {
    extractVsix(vsixPath, tempDir);
    const binDir = path.join(tempDir, 'extension', 'bin');
    const hostKey = `${process.platform}-${process.arch}`;
    let result = { manifest: null, verified: [], verifiedDaemons: [], handshake: null, daemonHandshake: null };
    if (!skipBin) {
      const shouldVerifyHost = requirePlatforms.length === 0 || requirePlatforms.includes(hostKey);
      result = verifyManifestDir(binDir, {
        requirePlatforms,
        verifyHostBinary: shouldVerifyHost,
        checkUnixExecutableBit: true,
      });
      if (!shouldVerifyHost) {
        console.log(`[vsix-verify] Skipping host binary handshake on ${hostKey} for target VSIX (${requirePlatforms.join(', ')})`);
      }
    }
    for (const rel of [
      'extension/media/vendor/pdfjs/pdf.min.mjs',
      'extension/media/vendor/pdfjs/pdf.worker.min.mjs',
      'extension/media/vendor/occt/occt-import-js.js',
      'extension/media/vendor/vendor-manifest.json',
      'extension/media/context-icons.json',
      'extension/lib/blender_kit.py',
      'extension/modules/catalog.json',
    ]) {
      const full = path.join(tempDir, rel);
      if (!fs.existsSync(full) || fs.statSync(full).size === 0) {
        throw new Error(`Packaged VSIX is missing required runtime asset: ${rel}`);
      }
    }
    const vendorCheck = verifyVendorManifestInVsix(tempDir);
    verifyModuleCatalog(path.join(tempDir, 'extension'), path.dirname(vsixPath));
    const binSummary = skipBin ? 'no-bin (universal JS fallback)' : result.verified.map((v) => v.platformKey).join(', ');
    console.log(
      `[vsix-verify] Verified ${path.basename(vsixPath)} (${binSummary}; PDF.js core + vendor-manifest.json [occt@${vendorCheck.occtVersion}, pdfjs-extras@${vendorCheck.pdfjsVersion} (${vendorCheck.pdfjsExtraFileCount} hashed), stripped=${vendorCheck.stripped}] OK)`,
    );
    if (result.handshake) {
      console.log(`[vsix-verify] Handshake OK: ${result.handshake.name}@${result.handshake.version} protocolVersion=${result.handshake.protocolVersion} providers=[${result.handshake.providers.join(', ')}]`);
    }
    if (result.daemonHandshake) {
      console.log(`[vsix-verify] Daemon OK: ${result.daemonHandshake.name}@${result.daemonHandshake.version} transport=${result.daemonHandshake.transport} auth=${result.daemonHandshake.authMethod}`);
    }
    return { ...result, vendorCheck };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function buildTarget(spec, outDir) {
  const cargoTargetDir = resolveCargoTargetDir();
  const env = {
    ...process.env,
    CARGO_TARGET_DIR: cargoTargetDir,
    CARGO_PROFILE_RELEASE_STRIP: 'symbols',
  };

  if (spec.isMusl || spec.isMsvc) {
    env.RUSTFLAGS = appendRustFlag(env.RUSTFLAGS, '-C target-feature=+crt-static');
  }

  const cargoArgs = ['build', '--release', '--bin', 'clankerd'];
  if (spec.cargoTarget) {
    cargoArgs.push('--target', spec.cargoTarget);
  }

  console.log(`[build-rust-core] cargo ${cargoArgs.join(' ')}`);
  console.log(`[build-rust-core] CARGO_TARGET_DIR=${cargoTargetDir}`);
  if (env.RUSTFLAGS) console.log(`[build-rust-core] RUSTFLAGS=${env.RUSTFLAGS}`);

  const build = spawnSync('cargo', cargoArgs, {
    cwd: RUST_DIR,
    env,
    stdio: 'inherit',
  });
  if (build.error) {
    throw new Error(`Failed to invoke cargo: ${build.error.message}`);
  }
  if (build.status !== 0) {
    throw new Error(`cargo build failed with exit code ${build.status}`);
  }

  const releaseDir = spec.cargoTarget
    ? path.join(cargoTargetDir, spec.cargoTarget, 'release')
    : path.join(cargoTargetDir, 'release');
  const builtDaemon = path.join(releaseDir, spec.daemonBinName);

  if (!fs.existsSync(builtDaemon)) {
    throw new Error(`Expected built multi-call binary not found: ${builtDaemon}`);
  }

  if (spec.isMusl) {
    verifyLinuxMuslStatic(builtDaemon);
  }
  if (process.platform === 'darwin' && spec.cargoTarget?.endsWith('-apple-darwin')) {
    const expectedArch = spec.cargoTarget.startsWith('aarch64-') ? 'arm64' : 'x86_64';
    const lipo = spawnSync('lipo', ['-archs', builtDaemon], { encoding: 'utf8' });
    if (lipo.error || lipo.status !== 0) {
      throw new Error(`Mach-O arch check failed (lipo -archs ${builtDaemon}): ${lipo.stderr || lipo.error?.message || lipo.status}`);
    }
    const archs = String(lipo.stdout || '').trim().split(/\s+/).filter(Boolean);
    if (!archs.includes(expectedArch)) {
      throw new Error(`Mach-O arch mismatch for ${spec.cargoTarget}: expected "${expectedArch}", got "${archs.join(' ')}"`);
    }
    console.log(`[macho-check] lipo -archs OK (${archs.join(' ')})`);
  }

  const absOut = path.resolve(outDir);
  const destDir = path.join(absOut, spec.platformKey);
  fs.mkdirSync(destDir, { recursive: true });
  const staleBin = path.join(destDir, spec.binName);
  if (fs.existsSync(staleBin)) fs.rmSync(staleBin, { force: true });
  const destDaemon = path.join(destDir, spec.daemonBinName);
  const tmpDaemon = `${destDaemon}.tmp-${process.pid}`;
  fs.copyFileSync(builtDaemon, tmpDaemon);
  if (!spec.isWindows && process.platform !== 'win32') {
    fs.chmodSync(tmpDaemon, 0o755);
  }
  fs.renameSync(tmpDaemon, destDaemon);

  const { manifestPath, manifest } = generateManifest(absOut);
  const daemonEntry = manifest.daemons?.[spec.platformKey];
  if (daemonEntry) {
    console.log(`[build-rust-core] Staged multi-call ${destDaemon} (${daemonEntry.size} bytes, sha256=${daemonEntry.sha256})`);
  }
  console.log(`[build-rust-core] Updated ${manifestPath}`);
}

function parseCliArgs(argv) {
  const opts = {
    target: null,
    outDir: DEFAULT_OUT_DIR,
    manifestOnly: false,
    verify: false,
    verifyVsixPath: null,
    requirePlatforms: [],
    skipBin: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--target') {
      opts.target = argv[++i];
    } else if (arg === '--out-dir') {
      opts.outDir = path.resolve(argv[++i]);
    } else if (arg === '--manifest-only') {
      opts.manifestOnly = true;
    } else if (arg === '--verify') {
      opts.verify = true;
    } else if (arg === '--verify-vsix') {
      opts.verifyVsixPath = path.resolve(argv[++i]);
    } else if (arg === '--require-platforms') {
      const raw = argv[++i] || '';
      opts.requirePlatforms = raw.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg === '--skip-bin') {
      opts.skipBin = true;
    } else if (arg === '--help' || arg === '-h') {
      console.log([
        'Usage: node scripts/build-rust-core.mts [options]',
        '  --target <triple|host>         Rust target triple (e.g. x86_64-unknown-linux-musl, x86_64-pc-windows-msvc, host)',
        '  --out-dir <dir>                Staging directory for <platform>-<arch>/clanker-core[.exe] + manifest.json (default: ai-chat-panel/bin)',
        '  --manifest-only                Generate/update manifest.json by scanning staged binaries in --out-dir',
        '  --verify                       Verify manifest.json SHA-256 checksums and run --version handshake on host binary',
        '  --verify-vsix <file.vsix>      Extract VSIX to temp dir, verify extension/bin/manifest.json SHA-256 + --version handshake',
        '  --require-platforms <csv>      Require platform keys in manifest.json (e.g. linux-x64,win32-x64)',
      ].join('\n'));
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));

  if (opts.verifyVsixPath) {
    verifyVsix(opts.verifyVsixPath, { requirePlatforms: opts.requirePlatforms, skipBin: opts.skipBin });
    return;
  }

  if (opts.manifestOnly && opts.target) {
    throw new Error('Cannot combine --manifest-only with --target');
  }

  if (opts.manifestOnly) {
    const { manifestPath, manifest } = generateManifest(opts.outDir);
    console.log(`[build-rust-core] Wrote ${manifestPath} (${Object.keys(manifest.binaries).join(', ')})`);
    if (opts.verify) {
      const result = verifyManifestDir(opts.outDir, { requirePlatforms: opts.requirePlatforms });
      console.log(`[build-rust-core] Verified ${result.verified.length} binary checksum(s) + handshake protocolVersion=${result.handshake.protocolVersion}`);
    }
    return;
  }

  if (opts.verify && !opts.target) {
    const result = verifyManifestDir(opts.outDir, { requirePlatforms: opts.requirePlatforms });
    console.log(`[build-rust-core] Verified ${result.verified.length} binary checksum(s) in ${opts.outDir}`);
    if (result.handshake) {
      console.log(`[build-rust-core] Handshake OK: ${result.handshake.name}@${result.handshake.version} protocolVersion=${result.handshake.protocolVersion}`);
    }
    return;
  }

  const spec = resolveTargetSpec(opts.target || 'host');
  buildTarget(spec, opts.outDir);

  if (opts.verify) {
    const hostKey = `${process.platform}-${process.arch}`;
    const verifyHostBinary = spec.platformKey === hostKey;
    const result = verifyManifestDir(opts.outDir, { requirePlatforms: opts.requirePlatforms, verifyHostBinary });
    if (result.handshake) {
      console.log(`[build-rust-core] Verified ${result.verified.length} binary checksum(s) + handshake protocolVersion=${result.handshake.protocolVersion}`);
    } else {
      console.log(`[build-rust-core] Verified ${result.verified.length} cross-compiled binary checksum(s) for ${spec.platformKey} on ${hostKey}`);
    }
  }
}

const isEntrypoint = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    return path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);
  }
})();

if (isEntrypoint) {
  try {
    main();
  } catch (err) {
    console.error(`[build-rust-core] ERROR: ${err?.message || err}`);
    process.exit(1);
  }
}
