'use strict';

const os = require('node:os');

const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|spec|e2e|fixtures?|docs?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const FILE_ENDING = /^(?:png|jpe?g|gif|svg|webp|avif|ico|css|scss|js|mjs|cjs|jsx|tsx?|json|html?|woff2?|ttf|otf|map|mp[34]|webm|pdf)$/i;
const SAFE_DOMAIN = /(?:^|\.)(?:example\.(?:com|org|net)|localhost|invalid|test|local|users\.noreply\.github\.com)$/i;
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.([A-Za-z]{2,24}))\b/g;
const IBAN = /\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/g;
const PHONE = /(?:\+|00)[1-9]\d{0,2}[ -]?\(?\d{1,5}\)?(?:[ -]?\d{2,}){2,}|\b0[1-9]\d{1,4}[ /-]\d{4,}(?:[ -]\d{1,5})?\b/g;
const ANY = new RegExp(`(${EMAIL.source})|(${IBAN.source})|${PHONE.source}`, 'g');
// Documentation examples are not real accounts.
const EXAMPLE_IBAN = new Set(['DE89370400440532013000', 'GB82WEST12345698765432', 'FR1420041010050500013M02606']);

/** ISO 7064 mod 97-10, so ordinary words and ids shaped like an IBAN are not mistaken for one. */
function validIban(raw) {
  const text = raw.replace(/ /g, '');
  if (text.length < 15 || text.length > 34 || EXAMPLE_IBAN.has(text)) return false;
  let remainder = 0;
  for (const char of `${text.slice(4)}${text.slice(0, 4)}`) {
    const value = char >= 'A' ? char.charCodeAt(0) - 55 : Number(char);
    remainder = Number(`${remainder}${value}`) % 97;
  }
  return remainder === 1;
}
const realEmail = (domain, ending) => !SAFE_DOMAIN.test(domain) && !FILE_ENDING.test(ending) && !/^\d+x$/i.test(domain.split('.')[0]);
const digits = text => text.replace(/\D/g, '').length;

/** `Map(file -> text)` with personal data replaced by [email], [iban] and [phone], plus what was found. Pure: the input is not changed. */
function redactPersonalData(contents, { skipFixtures = true } = {}) {
  const counts: Record<string, number> = { email: 0, iban: 0, phone: 0 };
  const found = [];
  const out = new Map();
  for (const [file, body] of contents) {
    if (skipFixtures && TEST_PATH.test(file) && !/\.(?:html?|astro)$/i.test(file)) { out.set(file, body); continue; }
    const protectedBody = redactSecrets(body, (match, offset) => {
      counts.secret = (counts.secret || 0) + 1;
      if (found.length < 40) found.push({ file, line: body.slice(0, offset).split('\n').length, kind: 'secret' });
    }, true);
    let changed = protectedBody !== body;
    const lines = protectedBody.split('\n').map((line, index) => {
      if (skipFixtures && line.length > 4000) return line;
      let next = line;
      const note = kind => { counts[kind]++; changed = true; if (found.length < 40) found.push({ file, line: index + 1, kind }); };
      // One pass, so a text taken as an IBAN (even a documentation example) is never read again as a phone number.
      next = next.replace(ANY, (match, email, domain, ending, iban) => {
        if (email) return realEmail(domain, ending) ? (note('email'), '[email]') : match;
        if (iban) return validIban(match) ? (note('iban'), '[iban]') : match;
        return digits(match) >= 8 && digits(match) <= 15 && !/^\d{4}-\d{2}-\d{2}/.test(match) ? (note('phone'), '[phone]') : match;
      });
      return next;
    });
    out.set(file, changed ? lines.join('\n') : body);
  }
  return { contents: out, counts, found, total: Object.values(counts).reduce((sum, count) => sum + count, 0) };
}

const SECRET_RULES = [
  /\bclk_[A-Za-z0-9_-]{32}/g,
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g,
  /\b(?:ssh-(?:rsa|ed25519|dss)|ecdsa-sha2-nistp(?:256|384|521))\s+[A-Za-z0-9+/=]{24,}(?:\s+\S+)?/g,
  /\bhttps:\/\/(?:hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+|discord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9._-]+)/gi,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
  /\b((?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?|amqps?|mssql|rediss|https?):\/\/)[^\s/@]+@/gi,
  /\b((?:AccountKey|SharedAccessKey|SharedAccessSignature|AWS_SECRET_ACCESS_KEY|Password|Pwd)\s*=\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^;\s]+)/gi,
  /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|AQ\.[0-9A-Za-z_-]{27,}|xox[abprs]-[A-Za-z0-9-]{10,}|gsk_[A-Za-z0-9]{20,}|rk_live_[A-Za-z0-9]{16,}|pk_live_[A-Za-z0-9]{16,})\b/g,
  /\b((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
  /((?:api[_-]?key|token|secret|password|passwd|authorization)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*')/gi,
  /((?:api[_-]?key|token|secret|password|passwd|authorization)["']?\s*[:=]\s*)[^\s"',;]{6,}/gi,
];

function redactSecrets(text, note, preserveLines = false) {
  for (const rule of SECRET_RULES) {
    text = text.replace(rule, (match, ...args) => {
      const prefix = args.length === 3 ? args[0] : '';
      const offset = args.at(-2);
      if (match.slice(prefix.length) === '[secret]' || match.slice(prefix.length) === '[secret]@') return match;
      note?.(match, offset);
      const lines = preserveLines ? match.match(/\n/g)?.length || 0 : 0;
      const at = prefix.endsWith('://') ? '@' : '';
      return prefix + '[secret]' + at + '\n'.repeat(lines);
    });
  }
  return text;
}

const LAN_IP = /\b(?:10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g;

function scrubWithStats(value, { extraRules = false } = {}) {
  const counts = { secret: 0, email: 0, iban: 0, phone: 0, path: 0, ip: 0 };
  let text = redactSecrets(String(value ?? ''), () => { counts.secret++; });
  const home = os.homedir();
  if (home.length > 2) {
    for (const prefix of new Set([home, home.replaceAll('\\', '/')])) {
      if (text.includes(prefix)) {
        const parts = text.split(prefix);
        counts.path += parts.length - 1;
        text = parts.join('~');
      }
    }
  }
  if (extraRules) {
    text = text.replace(/file:\/\/\/[^\s)"'>]+/gi, () => { counts.path++; return '[local-path]'; });
    text = text.replace(LAN_IP, () => { counts.ip++; return '[lan-ip]'; });
  }
  text = text.replace(/[\w.+-]+@(?:[\w-]+\.)+[\w-]+/g, () => { counts.email++; return '[email]'; });
  const res = redactPersonalData(new Map([['text', text]]), { skipFixtures: false });
  counts.email += res.counts.email || 0;
  counts.iban += res.counts.iban || 0;
  counts.phone += res.counts.phone || 0;
  counts.secret += res.counts.secret || 0;
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return { text: res.contents.get('text'), counts, total };
}

function scrub(value, options) {
  return scrubWithStats(value, options).text;
}

module.exports = { scrub, scrubWithStats, redactPersonalData, redactSecrets, validIban, TEST_PATH };
