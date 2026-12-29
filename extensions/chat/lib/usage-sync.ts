'use strict';

// Syncs compact aggregated usage-history snapshots across machines sharing a Clanker hub
// via clanker/nodes.usage (with direct clanker/hub.shelf fallback and local disk cache).

const crypto = require('node:crypto') as typeof import('node:crypto');
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path');
const { compactUsageForSync } = require('./usage-history.ts');

type Json = Record<string, any>;

const RANGES = ['7d', '30d', 'all'] as const;
const codeOf = (error: unknown): string => String((error as { code?: unknown } | null)?.code || '');

function localDeviceName(device?: string): string {
  return String(device || os.hostname().replace(/\.(local|lan|home|fritz\.box)$/i, '') || 'This computer');
}

function readLocalComputerId(sessionDir: string): string {
  try {
    const idFile = path.join(sessionDir, 'chat-sync', 'computer');
    const raw = fs.readFileSync(idFile, 'utf8').trim();
    if (/^[\w-]{4,80}$/.test(raw)) return raw;
  } catch { /* fallback below */ }
  return localDeviceName().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'local';
}

function cacheFilePath(sessionDir: string): string {
  return path.join(sessionDir, 'chat-sync', 'usage-machines.json');
}

function readCachedMachines(sessionDir: string): Json[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFilePath(sessionDir), 'utf8'));
    return Array.isArray(parsed?.machines) ? parsed.machines : [];
  } catch {
    return [];
  }
}

function writeCachedMachines(sessionDir: string, machines: Json[]): void {
  try {
    const file = cacheFilePath(sessionDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify({ updatedAt: Date.now(), machines }));
    fs.renameSync(`${file}.${process.pid}`, file);
  } catch { /* non-fatal cache */ }
}

const lastSentByNode = new Map<string, string>();

/**
 * Publishes this computer's 7d/30d/all usage snapshots (deduplicated by hash) and returns all synced machines.
 * Falls back cleanly to cached machines when the hub is temporarily unreachable.
 */
async function syncMachineUsage({
  nodes,
  nodeId,
  sessionDir,
  device = '',
  platform = process.platform,
  aggregator,
  chatStore,
  projects = [],
  livePrices = {},
  liveAt = null,
  localSummaries = {},
  now = Date.now(),
}: Json): Promise<{ computer: string; device: string; platform: string; machines: Json[]; synced: boolean }> {
  const devName = localDeviceName(device);
  let computer = readLocalComputerId(sessionDir);
  if (!nodeId || !nodes) {
    return { computer, device: devName, platform, machines: [], synced: false };
  }

  const ranges: Record<string, any> = {};
  for (const r of RANGES) {
    const summary = localSummaries[r] || await aggregator.computeFromStoreAsync({
      chatStore,
      projects,
      livePrices,
      liveAt,
      range: r,
      now,
    });
    if (summary) ranges[r] = compactUsageForSync(summary);
  }
  const payload = { version: 1, ranges };
  const hash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 24);
  const cacheKey = `${nodeId}:${sessionDir}`;
  const sendPayload = lastSentByNode.get(cacheKey) === hash ? null : payload;

  try {
    let res: any;
    try {
      res = await nodes.call('clanker/nodes.usage', {
        nodeId,
        sessionDir,
        device: devName,
        platform,
        hash,
        ...(sendPayload ? { payload: sendPayload } : {}),
      });
    } catch (error) {
      if (codeOf(error) !== 'UNKNOWN_METHOD') throw error;
      res = await nodes.link(nodeId).call('clanker/hub.shelf', {
        op: 'syncUsage',
        computer,
        device: devName,
        platform,
        hash,
        updatedAt: now,
        ...(sendPayload ? { payload: sendPayload } : {}),
      });
    }
    if (res?.computer) computer = String(res.computer);
    if (res?.unsupported) {
      return { computer, device: devName, platform, machines: readCachedMachines(sessionDir), synced: false };
    }
    if (sendPayload) lastSentByNode.set(cacheKey, hash);
    const machines = Array.isArray(res?.machines) ? res.machines : [];
    writeCachedMachines(sessionDir, machines);
    return { computer, device: devName, platform, machines, synced: true };
  } catch {
    return { computer, device: devName, platform, machines: readCachedMachines(sessionDir), synced: false };
  }
}

module.exports = {
  syncMachineUsage,
  readCachedMachines,
  readLocalComputerId,
  localDeviceName,
};
