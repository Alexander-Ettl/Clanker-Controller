'use strict';

// A CLI can be installed and signed in and still be unusable: the subscription ended, credits ran out, or the sign-in was
// rejected. `login status` does not notice, so Clanker learns it the way you would: from the failed turn. This reads the
// last line of a reply (where the engines append "<CLI> error: ...") and says what kind of failure it is, for any provider.
// A usage limit that resets is not one of them: that keeps its own flow (scheduled continue) and its gauge at 0%.

const dns = require('node:dns');
const os = require('node:os');
const { LIMIT_RE } = require('../webview-src/scripts/limit-notice.ts');

const KINDS: Array<[string, RegExp, string]> = [
  ['blocked', /\b403\b.*(?:Cloudflare|Attention Required)|Cloudflare.*\b403\b/i,
    'Request blocked by Cloudflare (HTTP 403).'],
  ['plan', /not supported when using [^\n]{0,40}(account|plan|subscription)|\b(subscription|plan|trial|membership)\b[^\n]{0,60}\b(expired|ended|lapsed|cancell?ed|inactive|required|(?:does(?: not|n['’]t)|do not) include)|requires? (?:a |an )?(?:paid|active|pro|plus|premium)\b|\b(?:upgrade|subscribe)\b[^\n]{0,40}\b(?:plan|subscription|pro|plus)\b|not included in your (?:plan|subscription)|organization has been disabled|does not have access to claude|account ineligible/i,
    'Your plan or subscription no longer covers it.'],
  ['credits', /credit balance is too low|insufficient (?:credits|funds)|out of credits|billing (?:hard )?limit|payment required|billing (?:is )?(?:inactive|not active)/i,
    'Out of credits, or billing is inactive.'],
  ['auth', /failed to authenticate|not (?:logged|signed) in|please (?:log|sign) in|\b(?:log|sign) in again|invalid (?:api key|token|credentials)|authentication (?:failed|required|error)|token (?:has )?expired|session (?:has )?expired|unauthorized|eligibility check failed/i,
    'The sign-in was rejected or has expired. Sign in again in the CLI, then try again.'],
];

const NETWORK_RE = /\b(?:ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EPIPE|ERR_NETWORK|ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_ADDRESS_UNREACHABLE|ECONNABORTED)\b|fetch failed|failed to fetch|socket hang up|network (?:is )?(?:unreachable|down|error|offline|changed)|no internet|no such host|could not resolve host|temporary failure in name resolution|dial tcp|failed to lookup address|dns (?:error|lookup|resolution)|connection (?:refused|reset|timed out|closed|error)|unable to connect|stream disconnected before completion|error sending request|transport is closing|context deadline exceeded|api ?connection ?error|no response from [\w.-]+ after \d+s/i;
const ENGINE_ERROR_LINE = /^(?:unable to start [\w.-]+:|[\w.-]+(?: [\w.-]+){0,2} error:|upstream unavailable|failed to authenticate\.\s*api error:|e\d{4}\s|rpc error:|api(?:connection)?error:|connection error|error:|fetch failed|dial tcp|stream disconnected)/i;
const VIRTUAL_IFACE_RE = /^(?:lo\d*|tailscale\d*|docker\d*|br-|virbr\d*|veth|vmnet\d*|vboxnet\d*|utun\d*|tun\d*|tap\d*|wg\d*|zt|wsl|vEthernet|Loopback)/i;

/** @returns {{ kind: 'plan' | 'credits' | 'auth' | 'blocked', reason: string, detail: string } | null} */
function accessFailure(raw) {
  const lines = String(raw || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const last = lines.at(-1) || '';
  if (!last || last.length > 600 || !/^(?:unable to start [\w.-]+:|[\w.-]+(?: [\w.-]+){0,2} error:|upstream unavailable|Failed to authenticate\.\s*API Error:)/i.test(last)) return null;
  if (LIMIT_RE.test(last)) return null;
  const hit = KINDS.find(([, pattern]) => pattern.test(last));
  if (!hit) return null;
  const detail = last.replace(/^[\w.-]+(?: [\w.-]+){0,2} error:\s*/i, '').replace(/^\{.*?"message":\s*"(.*?)"\}*\s*$/s, '$1').slice(0, 240);
  return { kind: hit[0], reason: hit[2], detail };
}

/** @returns {{ line: string, onlyLine: boolean } | null} */
function cliErrorLine(raw) {
  const lines = String(raw || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const last = lines.at(-1) || '';
  if (!last || last.length > 600 || !ENGINE_ERROR_LINE.test(last) || LIMIT_RE.test(last)) return null;
  return { line: last, onlyLine: lines.length === 1 };
}

/** @returns {{ kind: 'network', detail: string, onlyLine: boolean } | null} */
function networkFailure(raw) {
  const err = cliErrorLine(raw);
  if (!err || !NETWORK_RE.test(err.line)) return null;
  const detail = err.line.replace(/^[\w.-]+(?: [\w.-]+){0,2} error:\s*/i, '').slice(0, 240);
  return { kind: 'network', detail, onlyLine: err.onlyLine };
}

/** True when at least one non-virtual, non-loopback interface carries a routable IP. */
function hasPhysicalNetworkInterface(interfaces = os.networkInterfaces()) {
  for (const [name, addrs] of Object.entries(interfaces || {})) {
    if (VIRTUAL_IFACE_RE.test(name) || !Array.isArray(addrs)) continue;
    for (const addr of addrs) {
      if (!addr || addr.internal) continue;
      const ip = String(addr.address || '');
      if (!ip || ip.startsWith('169.254.') || /^fe80:/i.test(ip) || ip === '::1' || ip === '127.0.0.1') continue;
      return true;
    }
  }
  return false;
}

/** Fast DNS probe to distinguish an offline/no-Wi-Fi device from a real provider error. */
async function checkOnline({ interfaces, lookup = dns.promises.lookup, timeoutMs = 1500, host = 'dns.google' }: Record<string, any> = {}) {
  const physical = hasPhysicalNetworkInterface(interfaces);
  let timer;
  try {
    await Promise.race([
      Promise.resolve().then(() => lookup(host)),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err: any = new Error('Network check timed out');
          err.code = 'ETIMEDOUT';
          reject(err);
        }, timeoutMs);
        timer.unref?.();
      }),
    ]);
    return { online: true, physical };
  } catch (err) {
    return { online: false, code: err?.code || 'OFFLINE', physical };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

module.exports = { accessFailure, cliErrorLine, networkFailure, hasPhysicalNetworkInterface, checkOnline, NETWORK_RE };
