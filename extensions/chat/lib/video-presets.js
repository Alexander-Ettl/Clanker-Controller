'use strict';

// Curated Oct–Dec 2026 Video / Content-Harness presets for Clanker Controller:
// - Skills-first for stateless code & CLI video engines (Remotion Agent Skills, HyperFrames, ffmpeg-skill)
// - MCP-first for stateful external apps & guarded executors (Kinocut, DaVinci Resolve Studio, Jumper, Selects, ElevenLabs)

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { starterVideoHarnessDoc } = require('./media-bin.js');

const VIDEO_SKILL_PRESETS = Object.freeze([
  {
    id: 'remotion-skills',
    name: 'Remotion Agent Skills',
    kind: 'skill',
    installSource: 'remotion-dev/skills',
    command: 'npx skills add remotion-dev/skills',
    summary: 'Programmatic & interactive React video harness with Studio live preview and v4.0.544+ OpenTimelineIO (.otio) round-trip.',
    url: 'https://www.remotion.dev/docs/ai/skills',
  },
  {
    id: 'hyperframes',
    name: 'HyperFrames (HeyGen)',
    kind: 'skill',
    installSource: 'heygen-com/hyperframes',
    command: 'npx skills add heygen-com/hyperframes',
    summary: 'HTML/CSS-to-MP4 agent video harness with sealed previews and Studio server.',
    url: 'https://github.com/heygen-com/hyperframes',
  },
  {
    id: 'ffmpeg-skill',
    name: 'ffmpeg-skill',
    kind: 'skill',
    installSource: 'kajisho5/ffmpeg-skill',
    command: 'npx skills add kajisho5/ffmpeg-skill',
    summary: 'Local zero-cloud FFmpeg probe-edit-verify harness with OTIO, FCPXML, EDL, caption, and loudness workflows.',
    url: 'https://github.com/kajisho5/ffmpeg-skill',
  },
]);

const VIDEO_MCP_PRESETS = Object.freeze([
  {
    id: 'kinocut-mcp',
    name: 'Kinocut MCP',
    kind: 'mcp',
    transport: 'stdio',
    command: 'uvx',
    args: ['--from', 'kinocut==2.2.0', 'kino', '--mcp'],
    summary: 'Guarded local FFmpeg MCP server with pre-edit validation, non-destructive Video Receipts, and loudness gates.',
    url: 'https://github.com/KyaniteLabs/mcp-video',
  },
  {
    id: 'resolve-mcp',
    name: 'DaVinci Resolve Studio MCP',
    kind: 'mcp',
    transport: 'stdio',
    command: 'npx',
    args: ['-y', 'davinci-resolve-mcp'],
    requires: 'DaVinci Resolve Studio running locally',
    summary: 'Stateful bridge to a live DaVinci Resolve Studio timeline (conform, review markers, guarded export).',
    url: 'https://github.com/samuelgursky/davinci-resolve-mcp',
  },
  {
    id: 'jumper-mcp',
    name: 'Jumper MCP',
    kind: 'mcp',
    transport: 'http',
    url: 'https://getjumper.io/ai-agents',
    summary: 'Local semantic visual, speech, and people search across raw footage bins for Resolve, Premiere, and Final Cut.',
  },
  {
    id: 'selects-mcp',
    name: 'Selects MCP',
    kind: 'mcp',
    transport: 'http',
    url: 'https://tryselects.com/',
    summary: 'Word-level footage analysis and rough-cut selects builder with desktop NLE handoff.',
  },
  {
    id: 'elevenlabs-mcp',
    name: 'ElevenLabs Hosted MCP',
    kind: 'mcp',
    transport: 'http',
    endpoint: 'https://api.elevenlabs.io/v1/mcp',
    summary: 'Voiceover, voice design, SFX, and transcription via OAuth hosted MCP.',
    url: 'https://elevenlabs.io/docs',
  },
]);

function checkBinary(bin, args = ['-version'], { execImpl = execFile } = {}) {
  return new Promise((resolve) => {
    execImpl(bin, args, { timeout: 3000, windowsHide: true }, (error, stdout, stderr) => {
      if (error && error.code === 'ENOENT') { resolve({ available: false, version: '' }); return; }
      const firstLine = String(stdout || stderr || '').split(/\r?\n/).find((l) => l.trim()) || '';
      resolve({ available: !error || Boolean(firstLine), version: firstLine.trim().slice(0, 80) });
    });
  });
}

async function probeVideoTools({ execImpl = execFile } = {}) {
  const [ffmpeg, ffprobe, uvx] = await Promise.all([
    checkBinary('ffmpeg', ['-version'], { execImpl }),
    checkBinary('ffprobe', ['-version'], { execImpl }),
    checkBinary('uvx', ['--version'], { execImpl }),
  ]);
  return { ffmpeg, ffprobe, uvx };
}

function writeStarterVideoHarness(workspaceDir, { projectName = '', overwrite = false } = {}) {
  if (!workspaceDir) throw new Error('Open a project folder first to create VIDEO_HARNESS.md.');
  const target = path.join(workspaceDir, 'VIDEO_HARNESS.md');
  if (!overwrite && fs.existsSync(target)) {
    return { created: false, path: target, existed: true };
  }
  const name = projectName || path.basename(workspaceDir) || 'Video Project';
  fs.writeFileSync(target, starterVideoHarnessDoc(name), 'utf8');
  return { created: true, path: target, existed: false };
}

module.exports = {
  VIDEO_SKILL_PRESETS,
  VIDEO_MCP_PRESETS,
  probeVideoTools,
  writeStarterVideoHarness,
};
