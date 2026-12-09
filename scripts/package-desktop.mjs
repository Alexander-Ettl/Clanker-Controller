#!/usr/bin/env node
// Cross-platform installer & signing packager for Clanker Desktop (`apps/desktop/`).
//
// Usage:
//   node scripts/package-desktop.mjs \
//     --platform linux|win32|darwin \
//     --arch x64|arm64 \
//     --bin <path-to-clanker-desktop> \
//     --clankerd <path-to-clankerd> \
//     [--version <semver>] \
//     [--out <dir>] \
//     [--sign] \
//     [--require-sign] \
//     [--dry-run]
//
// Running `node scripts/package-desktop.mjs --dry-run` (with or without --platform)
// stages synthetic binaries into a temp directory outside the repo and validates all
// generated manifests, archives, and SHA-256 checksums without requiring real certs.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VALID_PLATFORMS = new Set(['linux', 'win32', 'darwin']);
const VALID_ARCHES = new Set(['x64', 'arm64']);
const APP_DISPLAY_NAME = 'Clanker Controller';
const APP_SHORT_NAME = 'Clanker';
const BUNDLE_ID = 'dev.clankercontroller.desktop';
const REPO_URL = 'https://github.com/Alexander-Ettl/Clanker-Controller';

const USAGE = `package-desktop.mjs — Cross-platform installer & signing packager for Clanker Desktop

USAGE:
  node scripts/package-desktop.mjs [OPTIONS]

OPTIONS:
  --platform <linux|win32|darwin>  Target OS (default: host OS; in --dry-run without --platform, tests all 3)
  --arch <x64|arm64>               Target CPU architecture (default: host arch)
  --bin <path>                     Path to clanker-desktop binary
  --clankerd <path>                Path to clankerd daemon binary
  --version <semver>               Package version (default: apps/desktop/Cargo.toml version)
  --out <dir>                      Output directory (default: <tmpdir>/clanker-desktop-dist)
  --sign                           Enable OS code signing / notarization hooks when secrets are set
  --require-sign                   Fail instead of skipping if --sign is set without credentials
  --dry-run                        Run end-to-end packaging & validation using synthetic binaries if omitted
  -h, --help                       Show this help message
`;

export function readDefaultVersion() {
  const cargoToml = path.join(REPO_ROOT, 'apps', 'desktop', 'Cargo.toml');
  const raw = fs.readFileSync(cargoToml, 'utf8');
  const match = raw.match(/^version\s*=\s*"([^"]+)"/m);
  if (!match) {
    throw new Error(`Could not determine version from ${cargoToml}`);
  }
  return match[1];
}

export function parseArgs(argv) {
  const opts = {
    platform: null,
    arch: null,
    bin: null,
    clankerd: null,
    version: null,
    out: null,
    sign: false,
    requireSign: false,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const nextValue = () => {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        throw new Error(`${arg} requires a value`);
      }
      return argv[++i];
    };

    if (arg === '-h' || arg === '--help') {
      opts.help = true;
    } else if (arg === '--sign') {
      opts.sign = true;
    } else if (arg === '--require-sign') {
      opts.requireSign = true;
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '--platform') {
      opts.platform = nextValue();
    } else if (arg.startsWith('--platform=')) {
      opts.platform = arg.slice('--platform='.length);
    } else if (arg === '--arch') {
      opts.arch = nextValue();
    } else if (arg.startsWith('--arch=')) {
      opts.arch = arg.slice('--arch='.length);
    } else if (arg === '--bin') {
      opts.bin = nextValue();
    } else if (arg.startsWith('--bin=')) {
      opts.bin = arg.slice('--bin='.length);
    } else if (arg === '--clankerd') {
      opts.clankerd = nextValue();
    } else if (arg.startsWith('--clankerd=')) {
      opts.clankerd = arg.slice('--clankerd='.length);
    } else if (arg === '--version') {
      opts.version = nextValue();
    } else if (arg.startsWith('--version=')) {
      opts.version = arg.slice('--version='.length);
    } else if (arg === '--out') {
      opts.out = nextValue();
    } else if (arg.startsWith('--out=')) {
      opts.out = arg.slice('--out='.length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return opts;
}

function commandExists(cmd) {
  const probe = process.platform === 'win32'
    ? spawnSync('where', [cmd], { stdio: 'ignore' })
    : spawnSync('sh', ['-c', `command -v "$1"`, '_', cmd], { stdio: 'ignore' });
  return probe.status === 0;
}

function runTool(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    ...options,
  });
  if (res.error) {
    throw new Error(`Failed to execute ${cmd}: ${res.error.message}`);
  }
  if (res.status !== 0) {
    const details = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    throw new Error(`${cmd} exited with code ${res.status}${details ? `:\n${details}` : ''}`);
  }
  return res;
}

function ensureSafeOutputDir(dir) {
  const resolved = path.resolve(dir);
  if (/[\\/](Nextcloud|OneDrive)[\\/]/i.test(resolved)) {
    throw new Error(`Refusing to stage desktop packages inside a synced folder: ${resolved}`);
  }
  fs.mkdirSync(resolved, { recursive: true });
  return resolved;
}

export function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function dirSizeBytes(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      total += dirSizeBytes(full);
    } else if (entry.isFile()) {
      total += fs.statSync(full).size;
    }
  }
  return total;
}

function buildHicolorSvgIcon() {
  const logoPath = path.join(REPO_ROOT, 'assets', 'Clanker_Controller_logo.svg');
  let inner = '';
  if (fs.existsSync(logoPath)) {
    const raw = fs.readFileSync(logoPath, 'utf8');
    const match = raw.match(/<svg[^>]*>([\s\S]*?)<\/svg>/i);
    if (match) {
      inner = match[1].trim();
    }
  }
  if (!inner) {
    inner = '<rect x="52" y="64" width="270" height="168" rx="48" /><circle cx="136" cy="148" r="24" fill="#13151c" /><circle cx="238" cy="148" r="28" fill="#13151c" />';
  }
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">',
    '  <defs>',
    '    <linearGradient id="clanker-bg" x1="0" y1="0" x2="0" y2="1">',
    '      <stop offset="0%" stop-color="#1d212c" />',
    '      <stop offset="100%" stop-color="#101218" />',
    '    </linearGradient>',
    '  </defs>',
    '  <rect x="24" y="24" width="464" height="464" rx="108" fill="url(#clanker-bg)" stroke="#2f3545" stroke-width="10" />',
    '  <g transform="translate(86, 122) scale(0.907)" fill="#f3f3f7">',
    `    ${inner}`,
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

function buildDesktopEntry() {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    `Name=${APP_DISPLAY_NAME}`,
    'GenericName=AI Coding Workbench',
    'Comment=Native GPUI desktop client for Clanker Controller backed by clankerd',
    'Exec=clanker-desktop --shared %U',
    'Icon=clanker-desktop',
    'Terminal=false',
    'Categories=Development;IDE;Utility;',
    'Keywords=AI;Claude;Codex;Gemini;CAD;Developer;',
    'StartupWMClass=clanker-desktop',
    'StartupNotify=true',
    '',
  ].join('\n');
}

function buildDebianControl({ version, arch, installedSizeKb }) {
  const debArch = arch === 'arm64' ? 'arm64' : 'amd64';
  const debVersion = version.replace(/^v/, '');
  return [
    'Package: clanker-desktop',
    `Version: ${debVersion}`,
    'Section: devel',
    'Priority: optional',
    `Architecture: ${debArch}`,
    'Maintainer: Clanker Controller <releases@clanker-controller.dev>',
    `Installed-Size: ${Math.max(1, installedSizeKb)}`,
    `Homepage: ${REPO_URL}`,
    'Description: Native GPUI desktop client for Clanker Controller',
    ' Standalone native Rust GPUI desktop shell backed by the shared clankerd',
    ' daemon over local IPC with Hybrid 3D CAD and Blender preview support.',
    '',
  ].join('\n');
}

function buildInnoSetupScript({ version, arch, stageDirName, outputBaseName }) {
  const archAllowed = arch === 'arm64' ? 'arm64' : 'x64compatible';
  const safeVersion = version.replace(/^v/, '');
  return [
    '; Inno Setup 6 installer manifest for Clanker Desktop',
    '; Build on Windows with: iscc /O. ' + `${outputBaseName}.iss`,
    '',
    '[Setup]',
    'AppId={{7D58A164-9E0B-4F0F-9D6E-2E57F391C6A4}',
    `AppName=${APP_DISPLAY_NAME}`,
    `AppVersion=${safeVersion}`,
    `AppVerName=${APP_DISPLAY_NAME} ${safeVersion}`,
    `AppPublisher=${APP_DISPLAY_NAME}`,
    `AppPublisherURL=${REPO_URL}`,
    `AppSupportURL=${REPO_URL}/issues`,
    'DefaultDirName={autopf}\\Clanker Controller',
    'DefaultGroupName=Clanker Controller',
    'PrivilegesRequired=lowest',
    'PrivilegesRequiredOverridesAllowed=dialog',
    `ArchitecturesAllowed=${archAllowed}`,
    `ArchitecturesInstallIn64BitMode=${archAllowed}`,
    `OutputBaseFilename=${outputBaseName}-setup`,
    'Compression=lzma2/ultra64',
    'SolidCompression=yes',
    'WizardStyle=modern',
    'UninstallDisplayIcon={app}\\clanker-desktop.exe',
    '',
    '[Languages]',
    'Name: "english"; MessagesFile: "compiler:Default.isl"',
    '',
    '[Tasks]',
    'Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked',
    '',
    '[Files]',
    `Source: "${stageDirName}\\clanker-desktop.exe"; DestDir: "{app}"; Flags: ignoreversion`,
    `Source: "${stageDirName}\\clankerd.exe"; DestDir: "{app}"; Flags: ignoreversion`,
    `Source: "${stageDirName}\\clanker-desktop.svg"; DestDir: "{app}"; Flags: ignoreversion`,
    `Source: "${stageDirName}\\README.txt"; DestDir: "{app}"; Flags: ignoreversion`,
    '',
    '[Icons]',
    `Name: "{group}\\${APP_DISPLAY_NAME}"; Filename: "{app}\\clanker-desktop.exe"; Parameters: "--shared"`,
    `Name: "{autodesktop}\\${APP_DISPLAY_NAME}"; Filename: "{app}\\clanker-desktop.exe"; Parameters: "--shared"; Tasks: desktopicon`,
    '',
    '[Run]',
    `Filename: "{app}\\clanker-desktop.exe"; Parameters: "--shared"; Description: "{cm:LaunchProgram,${APP_DISPLAY_NAME}}"; Flags: nowait postinstall skipifsilent`,
    '',
  ].join('\r\n');
}

function buildInfoPlist({ version }) {
  const cleanVersion = version.replace(/^v/, '');
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>CFBundleDevelopmentRegion</key>',
    '  <string>en</string>',
    '  <key>CFBundleDisplayName</key>',
    `  <string>${APP_DISPLAY_NAME}</string>`,
    '  <key>CFBundleExecutable</key>',
    '  <string>clanker-desktop</string>',
    '  <key>CFBundleIdentifier</key>',
    `  <string>${BUNDLE_ID}</string>`,
    '  <key>CFBundleInfoDictionaryVersion</key>',
    '  <string>6.0</string>',
    '  <key>CFBundleName</key>',
    `  <string>${APP_SHORT_NAME}</string>`,
    '  <key>CFBundlePackageType</key>',
    '  <string>APPL</string>',
    '  <key>CFBundleShortVersionString</key>',
    `  <string>${cleanVersion}</string>`,
    '  <key>CFBundleVersion</key>',
    `  <string>${cleanVersion}</string>`,
    '  <key>LSApplicationCategoryType</key>',
    '  <string>public.app-category.developer-tools</string>',
    '  <key>LSMinimumSystemVersion</key>',
    '  <string>13.0</string>',
    '  <key>NSHighResolutionCapable</key>',
    '  <true/>',
    '  <key>NSSupportsAutomaticGraphicsSwitching</key>',
    '  <true/>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function collectFilesRecursive(rootDir, baseDir = rootDir) {
  const files = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFilesRecursive(full, baseDir));
    } else if (entry.isFile()) {
      files.push({
        full,
        rel: path.relative(baseDir, full).replace(/\\/g, '/'),
      });
    }
  }
  return files;
}

// Pure-Node ZIP archive writer (deflate + CRC32) so portable Windows `.zip`
// archives work identically on Linux, macOS, and Windows with zero extra deps.
function createZipFromDirectory(sourceDir, zipPath, rootPrefix) {
  const entries = collectFilesRecursive(sourceDir);
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  for (const entry of entries) {
    const relName = rootPrefix ? `${rootPrefix}/${entry.rel}` : entry.rel;
    const nameBuf = Buffer.from(relName, 'utf8');
    const raw = fs.readFileSync(entry.full);
    const compressed = zlib.deflateRawSync(raw);
    const useDeflate = compressed.length < raw.length;
    const payload = useDeflate ? compressed : raw;
    const method = useDeflate ? 8 : 0;
    const crc = zlib.crc32(raw) >>> 0;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0x5421, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localChunks.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x5421, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralChunks.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  fs.writeFileSync(zipPath, Buffer.concat([...localChunks, centralDir, eocd]));
}

function createTarGz(parentDir, entryName, outTarGz) {
  if (!commandExists('tar')) {
    return false;
  }
  runTool('tar', ['-czf', outTarGz, '-C', parentDir, entryName]);
  return true;
}

function copyLicenseIfPresent(destFile) {
  const candidates = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'];
  for (const name of candidates) {
    const src = path.join(REPO_ROOT, name);
    if (fs.existsSync(src) && fs.statSync(src).isFile()) {
      fs.copyFileSync(src, destFile);
      return true;
    }
  }
  fs.writeFileSync(
    destFile,
    `Clanker Controller — MPL-2.0\n${REPO_URL}\n`,
    'utf8',
  );
  return false;
}

function maybeSignWindowsFiles(files, { sign, requireSign, dryRun }) {
  if (!sign) {
    return { requested: false, status: 'disabled', signedFiles: [] };
  }
  const pfxInput = process.env.WINDOWS_CERT_PFX;
  const password = process.env.WINDOWS_CERT_PASSWORD;
  const timestampUrl = process.env.WINDOWS_TIMESTAMP_URL || 'http://timestamp.digicert.com';

  if (dryRun) {
    console.log(`[package-desktop] [dry-run] Would Authenticode-sign ${files.length} Windows binary file(s) via signtool.`);
    return { requested: true, status: 'dry-run', signedFiles: [] };
  }
  if (!pfxInput || !password) {
    const msg = 'WINDOWS_CERT_PFX / WINDOWS_CERT_PASSWORD not set; skipping Authenticode signing.';
    if (requireSign) {
      throw new Error(msg);
    }
    console.warn(`[package-desktop] ${msg}`);
    return { requested: true, status: 'skipped-no-credentials', signedFiles: [] };
  }
  if (process.platform !== 'win32' || !commandExists('signtool')) {
    const msg = 'signtool is unavailable on this runner; skipping Authenticode signing.';
    if (requireSign) {
      throw new Error(msg);
    }
    console.warn(`[package-desktop] ${msg}`);
    return { requested: true, status: 'skipped-tool-missing', signedFiles: [] };
  }

  let tempPfx = null;
  let pfxPath = pfxInput;
  try {
    if (!fs.existsSync(pfxInput)) {
      tempPfx = path.join(os.tmpdir(), `clanker-cert-${process.pid}-${Date.now()}.pfx`);
      fs.writeFileSync(tempPfx, Buffer.from(pfxInput, 'base64'), { mode: 0o600 });
      pfxPath = tempPfx;
    }
    for (const file of files) {
      runTool('signtool', [
        'sign',
        '/fd', 'SHA256',
        '/tr', timestampUrl,
        '/td', 'SHA256',
        '/f', pfxPath,
        '/p', password,
        file,
      ]);
    }
    return { requested: true, status: 'signed', signedFiles: files.map((f) => path.basename(f)) };
  } finally {
    if (tempPfx && fs.existsSync(tempPfx)) {
      fs.rmSync(tempPfx, { force: true });
    }
  }
}

function maybeSignAndNotarizeMacOs(appBundlePath, dmgPath, { sign, requireSign, dryRun }) {
  if (!sign) {
    return { requested: false, status: 'disabled', notarized: false };
  }
  const identity = process.env.APPLE_SIGN_IDENTITY;
  const notaryProfile = process.env.APPLE_NOTARY_PROFILE;

  if (dryRun) {
    console.log(`[package-desktop] [dry-run] Would run codesign on ${path.basename(appBundlePath)} and notarytool/stapler on DMG.`);
    return { requested: true, status: 'dry-run', notarized: false };
  }
  if (!identity) {
    const msg = 'APPLE_SIGN_IDENTITY not set; skipping macOS codesign and notarization.';
    if (requireSign) {
      throw new Error(msg);
    }
    console.warn(`[package-desktop] ${msg}`);
    return { requested: true, status: 'skipped-no-credentials', notarized: false };
  }
  if (process.platform !== 'darwin' || !commandExists('codesign')) {
    const msg = 'codesign is unavailable on this runner; skipping macOS signing.';
    if (requireSign) {
      throw new Error(msg);
    }
    console.warn(`[package-desktop] ${msg}`);
    return { requested: true, status: 'skipped-tool-missing', notarized: false };
  }

  const macosDir = path.join(appBundlePath, 'Contents', 'MacOS');
  for (const binName of ['clankerd', 'clanker-desktop']) {
    const target = path.join(macosDir, binName);
    runTool('codesign', ['--force', '--options', 'runtime', '--timestamp', '--sign', identity, target]);
  }
  runTool('codesign', ['--force', '--options', 'runtime', '--timestamp', '--sign', identity, appBundlePath]);
  runTool('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appBundlePath]);

  let notarized = false;
  if (dmgPath && fs.existsSync(dmgPath)) {
    runTool('codesign', ['--force', '--timestamp', '--sign', identity, dmgPath]);
    if (notaryProfile && commandExists('xcrun')) {
      runTool('xcrun', ['notarytool', 'submit', dmgPath, '--keychain-profile', notaryProfile, '--wait']);
      runTool('xcrun', ['stapler', 'staple', dmgPath]);
      notarized = true;
    } else {
      console.warn('[package-desktop] APPLE_NOTARY_PROFILE not set; DMG is signed but not notarized.');
    }
  }
  return { requested: true, status: 'signed', notarized };
}

function packageLinux({ version, arch, binPath, clankerdPath, outDir }) {
  const cleanVersion = version.replace(/^v/, '');
  const debArch = arch === 'arm64' ? 'arm64' : 'amd64';
  const baseName = `clanker-desktop-${cleanVersion}-linux-${arch}`;
  const stageRoot = path.join(outDir, 'stage-linux-' + arch);
  fs.rmSync(stageRoot, { recursive: true, force: true });

  const bundleDir = path.join(stageRoot, baseName);
  fs.mkdirSync(path.join(bundleDir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(bundleDir, 'share', 'applications'), { recursive: true });
  fs.mkdirSync(path.join(bundleDir, 'share', 'icons', 'hicolor', 'scalable', 'apps'), { recursive: true });

  const desktopEntry = buildDesktopEntry();
  const svgIcon = buildHicolorSvgIcon();

  const stagedDesktopBin = path.join(bundleDir, 'bin', 'clanker-desktop');
  const stagedDaemonBin = path.join(bundleDir, 'bin', 'clankerd');
  fs.copyFileSync(binPath, stagedDesktopBin);
  fs.copyFileSync(clankerdPath, stagedDaemonBin);
  if (process.platform !== 'win32') {
    fs.chmodSync(stagedDesktopBin, 0o755);
    fs.chmodSync(stagedDaemonBin, 0o755);
  }

  const desktopEntryPath = path.join(bundleDir, 'share', 'applications', 'clanker-desktop.desktop');
  const iconPath = path.join(bundleDir, 'share', 'icons', 'hicolor', 'scalable', 'apps', 'clanker-desktop.svg');
  fs.writeFileSync(desktopEntryPath, desktopEntry, 'utf8');
  fs.writeFileSync(iconPath, svgIcon, 'utf8');
  copyLicenseIfPresent(path.join(bundleDir, 'LICENSE'));
  fs.writeFileSync(
    path.join(bundleDir, 'README.txt'),
    [
      `${APP_DISPLAY_NAME} ${cleanVersion} (Linux ${arch})`,
      '',
      'User-local install:',
      '  install -Dm755 bin/clanker-desktop ~/.local/bin/clanker-desktop',
      '  install -Dm755 bin/clankerd ~/.local/bin/clankerd',
      '  install -Dm644 share/applications/clanker-desktop.desktop ~/.local/share/applications/clanker-desktop.desktop',
      '  install -Dm644 share/icons/hicolor/scalable/apps/clanker-desktop.svg ~/.local/share/icons/hicolor/scalable/apps/clanker-desktop.svg',
      '',
    ].join('\n'),
    'utf8',
  );

  const artifacts = [];
  const tarGzPath = path.join(outDir, `${baseName}.tar.gz`);
  if (createTarGz(stageRoot, baseName, tarGzPath)) {
    artifacts.push(tarGzPath);
  } else {
    // Fallback archive when tar is missing (e.g. minimal Windows cross-staging).
    const zipFallback = path.join(outDir, `${baseName}.zip`);
    createZipFromDirectory(bundleDir, zipFallback, baseName);
    artifacts.push(zipFallback);
  }

  // Stage Debian package tree.
  const debStageDir = path.join(outDir, `clanker-desktop_${cleanVersion}_${debArch}.deb-stage`);
  fs.rmSync(debStageDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(debStageDir, 'DEBIAN'), { recursive: true });
  fs.mkdirSync(path.join(debStageDir, 'usr', 'bin'), { recursive: true });
  fs.mkdirSync(path.join(debStageDir, 'usr', 'share', 'applications'), { recursive: true });
  fs.mkdirSync(path.join(debStageDir, 'usr', 'share', 'icons', 'hicolor', 'scalable', 'apps'), { recursive: true });
  fs.mkdirSync(path.join(debStageDir, 'usr', 'share', 'doc', 'clanker-desktop'), { recursive: true });

  const debDesktopBin = path.join(debStageDir, 'usr', 'bin', 'clanker-desktop');
  const debDaemonBin = path.join(debStageDir, 'usr', 'bin', 'clankerd');
  fs.copyFileSync(binPath, debDesktopBin);
  fs.copyFileSync(clankerdPath, debDaemonBin);
  if (process.platform !== 'win32') {
    fs.chmodSync(debDesktopBin, 0o755);
    fs.chmodSync(debDaemonBin, 0o755);
  }

  const debDesktopFile = path.join(debStageDir, 'usr', 'share', 'applications', 'clanker-desktop.desktop');
  const debIconFile = path.join(debStageDir, 'usr', 'share', 'icons', 'hicolor', 'scalable', 'apps', 'clanker-desktop.svg');
  fs.writeFileSync(debDesktopFile, desktopEntry, 'utf8');
  fs.writeFileSync(debIconFile, svgIcon, 'utf8');
  copyLicenseIfPresent(path.join(debStageDir, 'usr', 'share', 'doc', 'clanker-desktop', 'copyright'));

  const installedSizeKb = Math.ceil(dirSizeBytes(path.join(debStageDir, 'usr')) / 1024);
  const controlPath = path.join(debStageDir, 'DEBIAN', 'control');
  fs.writeFileSync(controlPath, buildDebianControl({ version: cleanVersion, arch, installedSizeKb }), 'utf8');

  let debPath = null;
  let debBuilt = false;
  if (commandExists('dpkg-deb')) {
    debPath = path.join(outDir, `clanker-desktop_${cleanVersion}_${debArch}.deb`);
    runTool('dpkg-deb', ['--build', '--root-owner-group', debStageDir, debPath]);
    artifacts.push(debPath);
    debBuilt = true;
  }

  // Keep standalone metadata copies for direct inspection/CI verification.
  const outDesktopEntry = path.join(outDir, 'clanker-desktop.desktop');
  const outIconSvg = path.join(outDir, 'clanker-desktop.svg');
  fs.writeFileSync(outDesktopEntry, desktopEntry, 'utf8');
  fs.writeFileSync(outIconSvg, svgIcon, 'utf8');

  return {
    platform: 'linux',
    arch,
    artifacts,
    signing: { requested: false, status: 'not-applicable' },
    metadata: {
      desktopEntry: outDesktopEntry,
      iconSvg: outIconSvg,
      debControl: controlPath,
      debStageDir,
      debBuilt,
      debPath,
    },
  };
}

function packageWindows({ version, arch, binPath, clankerdPath, outDir, sign, requireSign, dryRun }) {
  const cleanVersion = version.replace(/^v/, '');
  const baseName = `clanker-desktop-${cleanVersion}-win32-${arch}`;
  const stageDir = path.join(outDir, baseName);
  fs.rmSync(stageDir, { recursive: true, force: true });
  fs.mkdirSync(stageDir, { recursive: true });

  const destDesktop = path.join(stageDir, 'clanker-desktop.exe');
  const destDaemon = path.join(stageDir, 'clankerd.exe');
  fs.copyFileSync(binPath, destDesktop);
  fs.copyFileSync(clankerdPath, destDaemon);
  fs.writeFileSync(path.join(stageDir, 'clanker-desktop.svg'), buildHicolorSvgIcon(), 'utf8');
  copyLicenseIfPresent(path.join(stageDir, 'LICENSE'));
  fs.writeFileSync(
    path.join(stageDir, 'README.txt'),
    [
      `${APP_DISPLAY_NAME} ${cleanVersion} (Windows ${arch})`,
      '',
      'Run clanker-desktop.exe --shared to launch the native desktop app.',
      'clankerd.exe must remain alongside clanker-desktop.exe.',
      '',
    ].join('\r\n'),
    'utf8',
  );

  const signing = maybeSignWindowsFiles([destDesktop, destDaemon], { sign, requireSign, dryRun });

  const zipPath = path.join(outDir, `${baseName}.zip`);
  createZipFromDirectory(stageDir, zipPath, baseName);

  const issPath = path.join(outDir, `${baseName}.iss`);
  fs.writeFileSync(
    issPath,
    buildInnoSetupScript({
      version: cleanVersion,
      arch,
      stageDirName: baseName,
      outputBaseName: baseName,
    }),
    'utf8',
  );

  const artifacts = [zipPath, issPath];
  let installerExe = null;
  if (!dryRun && process.platform === 'win32' && commandExists('iscc')) {
    runTool('iscc', ['/O' + outDir, issPath], { cwd: outDir });
    const expectedExe = path.join(outDir, `${baseName}-setup.exe`);
    if (fs.existsSync(expectedExe)) {
      maybeSignWindowsFiles([expectedExe], { sign, requireSign, dryRun });
      artifacts.push(expectedExe);
      installerExe = expectedExe;
    }
  }

  return {
    platform: 'win32',
    arch,
    artifacts,
    signing,
    metadata: {
      stageDir,
      issPath,
      installerExe,
    },
  };
}

function packageDarwin({ version, arch, binPath, clankerdPath, outDir, sign, requireSign, dryRun }) {
  const cleanVersion = version.replace(/^v/, '');
  const baseName = `clanker-desktop-${cleanVersion}-darwin-${arch}`;
  const stageRoot = path.join(outDir, `stage-darwin-${arch}`);
  fs.rmSync(stageRoot, { recursive: true, force: true });

  const appDir = path.join(stageRoot, `${APP_SHORT_NAME}.app`);
  const contentsDir = path.join(appDir, 'Contents');
  const macosDir = path.join(contentsDir, 'MacOS');
  const resourcesDir = path.join(contentsDir, 'Resources');
  fs.mkdirSync(macosDir, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });

  const infoPlistPath = path.join(contentsDir, 'Info.plist');
  fs.writeFileSync(infoPlistPath, buildInfoPlist({ version: cleanVersion }), 'utf8');

  const destDesktop = path.join(macosDir, 'clanker-desktop');
  const destDaemon = path.join(macosDir, 'clankerd');
  fs.copyFileSync(binPath, destDesktop);
  fs.copyFileSync(clankerdPath, destDaemon);
  if (process.platform !== 'win32') {
    fs.chmodSync(destDesktop, 0o755);
    fs.chmodSync(destDaemon, 0o755);
  }

  fs.writeFileSync(path.join(resourcesDir, 'clanker-desktop.svg'), buildHicolorSvgIcon(), 'utf8');
  copyLicenseIfPresent(path.join(resourcesDir, 'LICENSE'));

  let dmgPath = null;
  if (!dryRun && process.platform === 'darwin' && commandExists('hdiutil')) {
    const dmgStage = path.join(stageRoot, 'dmg-root');
    fs.mkdirSync(dmgStage, { recursive: true });
    fs.cpSync(appDir, path.join(dmgStage, `${APP_SHORT_NAME}.app`), { recursive: true });
    fs.symlinkSync('/Applications', path.join(dmgStage, 'Applications'));
    dmgPath = path.join(outDir, `${baseName}.dmg`);
    runTool('hdiutil', [
      'create',
      '-volname', APP_DISPLAY_NAME,
      '-srcfolder', dmgStage,
      '-ov',
      '-format', 'UDZO',
      dmgPath,
    ]);
  }

  const signing = maybeSignAndNotarizeMacOs(appDir, dmgPath, { sign, requireSign, dryRun });

  const artifacts = [];
  if (dmgPath && fs.existsSync(dmgPath)) {
    artifacts.push(dmgPath);
  }
  const tarGzPath = path.join(outDir, `${baseName}.tar.gz`);
  if (createTarGz(stageRoot, `${APP_SHORT_NAME}.app`, tarGzPath)) {
    artifacts.push(tarGzPath);
  } else {
    const zipFallback = path.join(outDir, `${baseName}.zip`);
    createZipFromDirectory(appDir, zipFallback, `${APP_SHORT_NAME}.app`);
    artifacts.push(zipFallback);
  }

  // Copy Info.plist alongside artifacts for direct inspection.
  const outPlist = path.join(outDir, `${baseName}-Info.plist`);
  fs.copyFileSync(infoPlistPath, outPlist);

  return {
    platform: 'darwin',
    arch,
    artifacts,
    signing,
    metadata: {
      appBundle: appDir,
      infoPlist: infoPlistPath,
      copiedPlist: outPlist,
      dmgPath,
    },
  };
}

function updateSha256Sums(outDir, newFiles) {
  const sumsPath = path.join(outDir, 'SHA256SUMS.txt');
  const map = new Map();

  if (fs.existsSync(sumsPath)) {
    for (const line of fs.readFileSync(sumsPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
      if (m) {
        map.set(m[2].trim(), m[1].toLowerCase());
      }
    }
  }

  const recorded = [];
  for (const filePath of newFiles) {
    const rel = path.basename(filePath);
    const digest = sha256File(filePath);
    map.set(rel, digest);
    recorded.push({
      file: rel,
      bytes: fs.statSync(filePath).size,
      sha256: digest,
    });
  }

  const lines = Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, digest]) => `${digest}  ${file}`);
  fs.writeFileSync(sumsPath, lines.join('\n') + '\n', 'utf8');
  return { sumsPath, recorded };
}

export function validatePackageResult(result, outDir) {
  const checks = [];
  const assertCheck = (ok, label) => {
    if (!ok) {
      throw new Error(`Validation failed: ${label}`);
    }
    checks.push(label);
  };

  assertCheck(result.artifacts.length > 0, `${result.platform}/${result.arch} produced >=1 artifact`);
  for (const filePath of result.artifacts) {
    assertCheck(fs.existsSync(filePath) && fs.statSync(filePath).size > 0, `artifact non-empty: ${path.basename(filePath)}`);
  }

  if (result.platform === 'linux') {
    const desktopRaw = fs.readFileSync(result.metadata.desktopEntry, 'utf8');
    assertCheck(desktopRaw.includes('[Desktop Entry]') && desktopRaw.includes('Exec=clanker-desktop'), 'Linux .desktop entry valid');
    const svgRaw = fs.readFileSync(result.metadata.iconSvg, 'utf8');
    assertCheck(svgRaw.includes('<svg') && svgRaw.includes('</svg>'), 'Linux hicolor SVG icon valid');
    const controlRaw = fs.readFileSync(result.metadata.debControl, 'utf8');
    assertCheck(controlRaw.includes('Package: clanker-desktop') && controlRaw.includes('Architecture:'), 'Linux DEBIAN/control valid');
  } else if (result.platform === 'win32') {
    const issRaw = fs.readFileSync(result.metadata.issPath, 'utf8');
    assertCheck(issRaw.includes('[Setup]') && issRaw.includes('clanker-desktop.exe') && issRaw.includes('clankerd.exe'), 'Windows Inno Setup .iss valid');
    const zipPath = result.artifacts.find((a) => a.endsWith('.zip'));
    assertCheck(Boolean(zipPath), 'Windows portable .zip created');
    const header = fs.readFileSync(zipPath).subarray(0, 4);
    assertCheck(header.equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])), 'Windows .zip magic header PK\\x03\\x04');
  } else if (result.platform === 'darwin') {
    const plistRaw = fs.readFileSync(result.metadata.infoPlist, 'utf8');
    assertCheck(plistRaw.includes(BUNDLE_ID) && plistRaw.includes('<string>clanker-desktop</string>'), 'macOS Info.plist valid');
    assertCheck(fs.existsSync(path.join(result.metadata.appBundle, 'Contents', 'MacOS', 'clanker-desktop')), 'macOS Clanker.app/Contents/MacOS/clanker-desktop present');
    assertCheck(fs.existsSync(path.join(result.metadata.appBundle, 'Contents', 'MacOS', 'clankerd')), 'macOS Clanker.app/Contents/MacOS/clankerd present');
  }

  // Re-verify every entry in SHA256SUMS.txt matches the file on disk.
  const sumsPath = path.join(outDir, 'SHA256SUMS.txt');
  assertCheck(fs.existsSync(sumsPath), 'SHA256SUMS.txt exists');
  const lines = fs.readFileSync(sumsPath, 'utf8').trim().split(/\r?\n/).filter(Boolean);
  assertCheck(lines.length >= result.artifacts.length, 'SHA256SUMS.txt covers all artifacts');
  for (const line of lines) {
    const m = line.match(/^([a-f0-9]{64})\s+(.+)$/);
    assertCheck(Boolean(m), `SHA256SUMS.txt line formatted: ${line}`);
    const target = path.join(outDir, m[2]);
    assertCheck(fs.existsSync(target), `SHA256SUMS.txt target exists: ${m[2]}`);
    const actual = sha256File(target);
    assertCheck(actual === m[1], `SHA-256 matches for ${m[2]}`);
  }

  return checks;
}

export function packageTarget(config) {
  const { platform, arch, binPath, clankerdPath, version, outDir, sign, requireSign, dryRun } = config;
  if (!VALID_PLATFORMS.has(platform)) {
    throw new Error(`Invalid --platform "${platform}". Expected linux, win32, or darwin.`);
  }
  if (!VALID_ARCHES.has(arch)) {
    throw new Error(`Invalid --arch "${arch}". Expected x64 or arm64.`);
  }
  if (!fs.existsSync(binPath) || !fs.statSync(binPath).isFile()) {
    throw new Error(`--bin does not exist or is not a file: ${binPath}`);
  }
  if (!fs.existsSync(clankerdPath) || !fs.statSync(clankerdPath).isFile()) {
    throw new Error(`--clankerd does not exist or is not a file: ${clankerdPath}`);
  }

  ensureSafeOutputDir(outDir);

  let result;
  if (platform === 'linux') {
    result = packageLinux({ version, arch, binPath, clankerdPath, outDir });
  } else if (platform === 'win32') {
    result = packageWindows({ version, arch, binPath, clankerdPath, outDir, sign, requireSign, dryRun });
  } else {
    result = packageDarwin({ version, arch, binPath, clankerdPath, outDir, sign, requireSign, dryRun });
  }

  const { sumsPath, recorded } = updateSha256Sums(outDir, result.artifacts);
  const checks = validatePackageResult(result, outDir);

  const manifestPath = path.join(outDir, `package-manifest-${platform}-${arch}.json`);
  const manifest = {
    name: 'clanker-desktop',
    version: version.replace(/^v/, ''),
    platform,
    arch,
    dryRun: Boolean(dryRun),
    signing: result.signing,
    artifacts: recorded,
    sha256Sums: path.basename(sumsPath),
    validationChecks: checks,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

  return { ...result, manifestPath, sumsPath, checks, recorded };
}

function createSyntheticBinaries(dir, platform) {
  fs.mkdirSync(dir, { recursive: true });
  const ext = platform === 'win32' ? '.exe' : '';
  const desktopBin = path.join(dir, `clanker-desktop${ext}`);
  const daemonBin = path.join(dir, `clankerd${ext}`);
  const stub = platform === 'win32'
    ? Buffer.from('MZ\x90\x00clanker-synthetic-pe-stub\n', 'latin1')
    : Buffer.from('#!/bin/sh\necho "clanker-synthetic-stub"\n', 'utf8');
  fs.writeFileSync(desktopBin, stub);
  fs.writeFileSync(daemonBin, stub);
  if (process.platform !== 'win32') {
    fs.chmodSync(desktopBin, 0o755);
    fs.chmodSync(daemonBin, 0o755);
  }
  return { desktopBin, daemonBin };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(USAGE);
    return;
  }

  const version = opts.version || readDefaultVersion();
  const defaultArch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const arch = opts.arch || defaultArch;

  if (opts.dryRun && !opts.bin && !opts.clankerd) {
    const platforms = opts.platform ? [opts.platform] : ['linux', 'win32', 'darwin'];
    const baseOut = ensureSafeOutputDir(
      opts.out || fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-desktop-dryrun-')),
    );
    const synthRoot = path.join(baseOut, '_synthetic-bins');
    const summaries = [];
    for (const platform of platforms) {
      const { desktopBin, daemonBin } = createSyntheticBinaries(path.join(synthRoot, platform), platform);
      const outDir = path.join(baseOut, `${platform}-${arch}`);
      const res = packageTarget({
        platform,
        arch,
        binPath: desktopBin,
        clankerdPath: daemonBin,
        version,
        outDir,
        sign: opts.sign,
        requireSign: false,
        dryRun: true,
      });
      summaries.push(res);
      console.log(
        `[package-desktop] OK dry-run ${platform}/${arch}: ${res.recorded.map((r) => r.file).join(', ')} (${res.checks.length} checks verified)`,
      );
    }
    console.log(`[package-desktop] Dry-run staged and verified in: ${baseOut}`);
    return;
  }

  const platform = opts.platform || process.platform;
  if (!opts.bin || !opts.clankerd) {
    throw new Error('Both --bin <path> and --clankerd <path> are required (or pass --dry-run to validate with synthetic binaries).');
  }
  const outDir = ensureSafeOutputDir(opts.out || path.join(os.tmpdir(), 'clanker-desktop-dist'));
  const res = packageTarget({
    platform,
    arch,
    binPath: path.resolve(opts.bin),
    clankerdPath: path.resolve(opts.clankerd),
    version,
    outDir,
    sign: opts.sign,
    requireSign: opts.requireSign,
    dryRun: opts.dryRun,
  });
  console.log(
    `[package-desktop] Packaged ${platform}/${arch} v${version}: ${res.recorded.map((r) => `${r.file} (${r.bytes}B)`).join(', ')}`,
  );
  console.log(`[package-desktop] Checksums: ${res.sumsPath}`);
  console.log(`[package-desktop] Manifest:  ${res.manifestPath}`);
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  try {
    main();
  } catch (err) {
    console.error(`[package-desktop] Error: ${err.message}`);
    process.exit(1);
  }
}
