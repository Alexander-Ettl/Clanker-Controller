(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof root === 'object') root.ClankerUiBlocks = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const MAX_JSON_BYTES = 64 * 1024;
  const MAX_JSON_DEPTH = 32;
  const MAX_EXPR_CHARS = 320;
  const MAX_EXPR_TOKENS = 128;
  const MAX_EXPR_DEPTH = 24;
  const MAX_GROUP_ITEMS = 6;
  const MAX_ACTIONS = 4;
  const MAX_ACTION_PROMPT = 1200;
  const MAX_STATE_KEYS = 16;
  const SUPPORTED_TYPES = new Set([
    'chart',
    'plot',
    'calc',
    'metric',
    'compare',
    'flowchart',
    'map',
    'timeline',
    'diff',
    'checklist',
    'group',
    'secure',
  ]);
  const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const AGE_RECIPIENT = /^age1[023456789acdefghjklmnpqrstuvwxyz]{58}$/;
  const SECURE_MAX_BYTES = 1024 * 1024;
  const UTF8_ENCODER = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;

  function utf8ByteLength(str) {
    if (UTF8_ENCODER) return UTF8_ENCODER.encode(str).length;
    if (typeof Buffer !== 'undefined') return Buffer.byteLength(str, 'utf8');
    let bytes = 0;
    for (let i = 0; i < str.length; i += 1) {
      const code = str.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; i += 1; continue; }
        bytes += 3;
      } else bytes += 3;
    }
    return bytes;
  }

  const PALETTE = [
    'var(--cui-blue, #2f81f7)',
    'var(--cui-sage, #6aa08c)',
    'var(--cui-amber, #d6984f)',
    'var(--cui-slate, #7d8592)',
    'var(--cui-violet, #8c7be8)',
    'var(--cui-coral, #dd6b6b)',
  ];

  const MATH_CONSTANTS = Object.freeze({
    pi: Math.PI,
    PI: Math.PI,
    e: Math.E,
    E: Math.E,
    tau: Math.PI * 2,
    TAU: Math.PI * 2,
  });

  const MATH_FUNCS = Object.freeze({
    sin: (x) => Math.sin(x),
    cos: (x) => Math.cos(x),
    tan: (x) => Math.tan(x),
    asin: (x) => Math.asin(x),
    acos: (x) => Math.acos(x),
    atan: (x) => Math.atan(x),
    atan2: (y, x) => Math.atan2(y, x),
    sinh: (x) => Math.sinh(x),
    cosh: (x) => Math.cosh(x),
    tanh: (x) => Math.tanh(x),
    sqrt: (x) => Math.sqrt(x),
    cbrt: (x) => Math.cbrt(x),
    abs: (x) => Math.abs(x),
    ln: (x) => Math.log(x),
    log: (x, base) => (base === undefined ? Math.log(x) : Math.log(x) / Math.log(base)),
    log10: (x) => Math.log10(x),
    log2: (x) => Math.log2(x),
    exp: (x) => Math.exp(x),
    floor: (x) => Math.floor(x),
    ceil: (x) => Math.ceil(x),
    round: (x) => Math.round(x),
    trunc: (x) => Math.trunc(x),
    sign: (x) => Math.sign(x),
    pow: (a, b) => Math.pow(a, b),
    min: (...xs) => (xs.length ? Math.min(...xs) : NaN),
    max: (...xs) => (xs.length ? Math.max(...xs) : NaN),
    clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
  });

  const FORBIDDEN_IDENT = new Set(['__proto__', 'constructor', 'prototype', 'window', 'globalThis', 'Function', 'eval']);

  function tokenizeMath(raw) {
    const src = String(raw || '').trim();
    if (!src || src.length > MAX_EXPR_CHARS) throw new Error('Math expression empty or too long.');
    const tokens = [];
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (/\s/.test(ch)) { i += 1; continue; }
      if (tokens.length >= MAX_EXPR_TOKENS) throw new Error('Math expression has too many tokens.');
      if ((ch >= '0' && ch <= '9') || (ch === '.' && src[i + 1] >= '0' && src[i + 1] <= '9')) {
        let j = i;
        while (j < src.length && ((src[j] >= '0' && src[j] <= '9') || src[j] === '.')) j += 1;
        if (j < src.length && (src[j] === 'e' || src[j] === 'E')) {
          let k = j + 1;
          if (src[k] === '+' || src[k] === '-') k += 1;
          if (k < src.length && src[k] >= '0' && src[k] <= '9') {
            while (k < src.length && src[k] >= '0' && src[k] <= '9') k += 1;
            j = k;
          }
        }
        const num = Number(src.slice(i, j));
        if (!Number.isFinite(num)) throw new Error('Invalid numeric literal.');
        tokens.push({ kind: 'num', value: num });
        i = j;
        continue;
      }
      if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_') {
        let j = i + 1;
        while (j < src.length && /[a-zA-Z0-9_]/.test(src[j])) j += 1;
        const name = src.slice(i, j);
        if (FORBIDDEN_IDENT.has(name)) throw new Error(`Forbidden identifier: ${name}`);
        tokens.push({ kind: 'id', value: name });
        i = j;
        continue;
      }
      if (ch === '*' && src[i + 1] === '*') {
        tokens.push({ kind: 'op', value: '^' });
        i += 2;
        continue;
      }
      if ('+-*/%^(),'.includes(ch)) {
        tokens.push({ kind: ch === '(' || ch === ')' || ch === ',' ? ch : 'op', value: ch });
        i += 1;
        continue;
      }
      throw new Error(`Unexpected character "${ch}" in math expression.`);
    }
    return tokens;
  }

  function compileMath(expr) {
    const tokens = tokenizeMath(expr);
    let pos = 0;
    const peek = () => tokens[pos] || null;
    const take = () => tokens[pos++] || null;

    function parseExpr(depth) {
      if (depth > MAX_EXPR_DEPTH) throw new Error('Math expression nesting limit exceeded.');
      let left = parseTerm(depth + 1);
      while (peek()?.kind === 'op' && (peek().value === '+' || peek().value === '-')) {
        const op = take().value;
        const right = parseTerm(depth + 1);
        const l = left;
        const r = right;
        left = op === '+' ? (v) => l(v) + r(v) : (v) => l(v) - r(v);
      }
      return left;
    }

    function canImplicitMul(next) {
      return Boolean(next && (next.kind === 'id' || next.kind === '('));
    }

    function parseTerm(depth) {
      if (depth > MAX_EXPR_DEPTH) throw new Error('Math expression nesting limit exceeded.');
      let left = parseUnary(depth + 1);
      while (true) {
        const next = peek();
        if (next?.kind === 'op' && (next.value === '*' || next.value === '/' || next.value === '%')) {
          const op = take().value;
          const right = parseUnary(depth + 1);
          const l = left;
          const r = right;
          left = op === '*'
            ? (v) => l(v) * r(v)
            : op === '/'
              ? (v) => l(v) / r(v)
              : (v) => l(v) % r(v);
        } else if (canImplicitMul(next)) {
          const right = parseUnary(depth + 1);
          const l = left;
          const r = right;
          left = (v) => l(v) * r(v);
        } else {
          break;
        }
      }
      return left;
    }

    function parseUnary(depth) {
      if (depth > MAX_EXPR_DEPTH) throw new Error('Math expression nesting limit exceeded.');
      if (peek()?.kind === 'op' && (peek().value === '+' || peek().value === '-')) {
        const op = take().value;
        const operand = parseUnary(depth + 1);
        return op === '-' ? (v) => -operand(v) : operand;
      }
      return parsePower(depth + 1);
    }

    function parsePower(depth) {
      if (depth > MAX_EXPR_DEPTH) throw new Error('Math expression nesting limit exceeded.');
      const base = parsePrimary(depth + 1);
      if (peek()?.kind === 'op' && peek().value === '^') {
        take();
        const exp = parseUnary(depth + 1);
        return (v) => Math.pow(base(v), exp(v));
      }
      return base;
    }

    function parsePrimary(depth) {
      if (depth > MAX_EXPR_DEPTH) throw new Error('Math expression nesting limit exceeded.');
      const tok = take();
      if (!tok) throw new Error('Unexpected end of math expression.');
      if (tok.kind === 'num') {
        const val = tok.value;
        return () => val;
      }
      if (tok.kind === '(') {
        const inner = parseExpr(depth + 1);
        if (take()?.kind !== ')') throw new Error('Unclosed parenthesis in math expression.');
        return inner;
      }
      if (tok.kind === 'id') {
        const name = tok.value;
        if (peek()?.kind === '(') {
          if (!Object.prototype.hasOwnProperty.call(MATH_FUNCS, name)) {
            throw new Error(`Unsupported math function "${name}".`);
          }
          take();
          const args = [];
          if (peek()?.kind !== ')') {
            args.push(parseExpr(depth + 1));
            while (peek()?.kind === ',') {
              take();
              args.push(parseExpr(depth + 1));
            }
          }
          if (take()?.kind !== ')') throw new Error(`Unclosed call to ${name}().`);
          const fn = MATH_FUNCS[name];
          return (v) => fn(...args.map((a) => a(v)));
        }
        return (v) => {
          if (v && Object.prototype.hasOwnProperty.call(v, name)) {
            const val = Number(v[name]);
            return Number.isFinite(val) ? val : NaN;
          }
          if (Object.prototype.hasOwnProperty.call(MATH_CONSTANTS, name)) {
            return MATH_CONSTANTS[name];
          }
          return NaN;
        };
      }
      throw new Error(`Unexpected token "${tok.value}".`);
    }

    const fn = parseExpr(0);
    if (pos !== tokens.length) throw new Error('Trailing tokens in math expression.');
    return fn;
  }

  function evalMath(expr, vars = {}) {
    const fn = compileMath(expr);
    return fn(vars);
  }

  function clampNum(v, lo, hi, fallback) {
    const n = Number(v);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(hi, Math.max(lo, n));
  }

  function sanitizeColor(color, index) {
    if (typeof color === 'string') {
      const c = color.trim();
      if (/^#[0-9a-fA-F]{3,8}$/.test(c) || /^rgb\([0-9,\s.%/]+\)$/.test(c) || /^hsl\([0-9,\s.%deg/]+\)$/.test(c)) {
        return c;
      }
    }
    return PALETTE[index % PALETTE.length];
  }

  function formatNumber(n: number, { decimals, prefix = '', unit = '' }: { decimals?: number; prefix?: string; unit?: string } = {}) {
    if (!Number.isFinite(n)) return '—';
    let body;
    if (Number.isInteger(decimals) && decimals >= 0 && decimals <= 8) {
      body = n.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
    } else if (Math.abs(n) >= 1000) {
      body = n.toLocaleString(undefined, { maximumFractionDigits: 1 });
    } else if (Math.abs(n) >= 10) {
      body = Number(n.toFixed(2)).toString();
    } else if (Math.abs(n) >= 0.01 || n === 0) {
      body = Number(n.toFixed(3)).toString();
    } else {
      body = n.toExponential(2);
    }
    const tightSuffix = /^(?:%|°|[kKMBT]|x|×|pp)$/.test(unit);
    const suffix = unit ? (tightSuffix || unit.startsWith(' ') ? unit : ` ${unit}`) : '';
    return `${prefix}${body}${suffix}`;
  }

  function haversineKm(a, b) {
    const R = 6371;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(b.lat - a.lat);
    const dLng = toRad(b.lng - a.lng);
    const lat1 = toRad(a.lat);
    const lat2 = toRad(b.lat);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function normalizePins(rawPins) {
    if (!Array.isArray(rawPins)) return [];
    const out = [];
    for (const p of rawPins.slice(0, 40)) {
      const lat = Number(p?.lat);
      const lng = Number(p?.lng ?? p?.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
      out.push({
        lat,
        lng,
        label: String(p?.label || p?.name || `Pin ${out.length + 1}`).trim().slice(0, 80),
        note: String(p?.note || p?.description || '').trim().slice(0, 180),
        color: p?.color || '',
      });
    }
    return out;
  }

  function buildMapLinks(pins, { route = false } = {}) {
    const clean = normalizePins(pins);
    if (!clean.length) return [];
    const fmt = (p) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`;
    if (route && clean.length >= 2) {
      const origin = clean[0];
      const dest = clean[clean.length - 1];
      const mids = clean.slice(1, -1).slice(0, 8);
      const gParams = new URLSearchParams({ api: '1', origin: fmt(origin), destination: fmt(dest) });
      if (mids.length) gParams.set('waypoints', mids.map(fmt).join('|'));
      const aParams = new URLSearchParams({ saddr: fmt(origin), daddr: fmt(dest) });
      const osmRoute = `${fmt(origin)};${fmt(dest)}`;
      return [
        { id: 'google', label: 'Google Maps', url: `https://www.google.com/maps/dir/?${gParams.toString()}` },
        { id: 'apple', label: 'Apple Maps', url: `https://maps.apple.com/?${aParams.toString()}` },
        { id: 'osm', label: 'OpenStreetMap', url: `https://www.openstreetmap.org/directions?engine=fossgis_osrm_car&route=${encodeURIComponent(osmRoute)}` },
      ];
    }
    const focus = clean[0];
    const gParams = new URLSearchParams({ api: '1', query: fmt(focus) });
    const aParams = new URLSearchParams({ ll: fmt(focus), q: focus.label });
    return [
      { id: 'google', label: 'Google Maps', url: `https://www.google.com/maps/search/?${gParams.toString()}` },
      { id: 'apple', label: 'Apple Maps', url: `https://maps.apple.com/?${aParams.toString()}` },
      { id: 'osm', label: 'OpenStreetMap', url: `https://www.openstreetmap.org/?mlat=${focus.lat.toFixed(6)}&mlon=${focus.lng.toFixed(6)}#map=13/${focus.lat.toFixed(6)}/${focus.lng.toFixed(6)}` },
    ];
  }

  function healPartialJson(raw) {
    const src = String(raw || '').trimStart();
    if (!src || src[0] !== '{') return null;
    if (utf8ByteLength(src) > MAX_JSON_BYTES) return null;

    const tokens = [];
    const stack = [];
    let i = 0;
    const len = src.length;

    while (i < len) {
      const ch = src[i];
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') { i += 1; continue; }
      if (stack.length === 0 && tokens.length > 0) return null;

      if (ch === '{' || ch === '[') {
        if (stack.length >= MAX_JSON_DEPTH) return null;
        stack.push(ch);
        tokens.push({ kind: ch, raw: ch });
        i += 1;
        continue;
      }
      if (ch === '}' || ch === ']') {
        const open = stack.pop();
        if ((ch === '}' && open !== '{') || (ch === ']' && open !== '[')) return null;
        tokens.push({ kind: ch, raw: ch });
        i += 1;
        continue;
      }
      if (ch === ':' || ch === ',') {
        tokens.push({ kind: ch, raw: ch });
        i += 1;
        continue;
      }
      if (ch === '"') {
        let j = i + 1;
        let escaped = false;
        let unicodeLeft = 0;
        let unicodeStart = -1;
        let closed = false;
        while (j < len) {
          const c = src[j];
          const code = c.charCodeAt(0);
          if (code < 0x20) return null;
          if (unicodeLeft > 0) {
            if (!/[0-9a-fA-F]/.test(c)) return null;
            unicodeLeft -= 1;
            j += 1;
            continue;
          }
          if (escaped) {
            if (c === 'u') { unicodeStart = j - 1; unicodeLeft = 4; }
            else if (!'"\\/bfnrt'.includes(c)) return null;
            escaped = false;
            j += 1;
            continue;
          }
          if (c === '\\') { escaped = true; j += 1; continue; }
          if (c === '"') { closed = true; j += 1; break; }
          j += 1;
        }
        if (closed) {
          tokens.push({ kind: 'string', raw: src.slice(i, j), partial: false });
          i = j;
        } else {
          let end = len;
          if (unicodeLeft > 0 && unicodeStart >= i) end = unicodeStart;
          else if (escaped) end = len - 1;
          tokens.push({ kind: 'string', raw: `${src.slice(i, end)}"`, partial: true });
          i = len;
        }
        continue;
      }
      if (ch === '-' || (ch >= '0' && ch <= '9')) {
        let j = i;
        let partial = false;
        if (src[j] === '-') {
          j += 1;
          if (j >= len) partial = true;
        }
        if (!partial) {
          if (src[j] === '0') {
            j += 1;
          } else if (src[j] >= '1' && src[j] <= '9') {
            while (j < len && src[j] >= '0' && src[j] <= '9') j += 1;
          } else {
            return null;
          }
          if (j < len && src[j] === '.') {
            j += 1;
            if (j >= len) partial = true;
            else if (src[j] >= '0' && src[j] <= '9') {
              while (j < len && src[j] >= '0' && src[j] <= '9') j += 1;
            } else {
              return null;
            }
          }
          if (!partial && j < len && (src[j] === 'e' || src[j] === 'E')) {
            j += 1;
            if (j < len && (src[j] === '+' || src[j] === '-')) j += 1;
            if (j >= len) partial = true;
            else if (src[j] >= '0' && src[j] <= '9') {
              while (j < len && src[j] >= '0' && src[j] <= '9') j += 1;
            } else {
              return null;
            }
          }
        }
        if (!partial && j < len && !' \t\n\r,}]'.includes(src[j])) return null;
        tokens.push({ kind: 'number', raw: src.slice(i, j), partial });
        i = j;
        continue;
      }
      if (ch >= 'a' && ch <= 'z') {
        let j = i + 1;
        while (j < len && src[j] >= 'a' && src[j] <= 'z') j += 1;
        const word = src.slice(i, j);
        if (word === 'true' || word === 'false' || word === 'null') {
          tokens.push({ kind: 'literal', raw: word, partial: false });
          i = j;
          continue;
        }
        if (j === len && ('true'.startsWith(word) || 'false'.startsWith(word) || 'null'.startsWith(word))) {
          tokens.push({ kind: 'literal', raw: word, partial: true });
          i = j;
          continue;
        }
        return null;
      }
      return null;
    }

    if (!tokens.length) return null;

    // Pop incomplete trailing primitive (e.g. "1e-", "tru") so it never corrupts a value.
    const lastTok = tokens[tokens.length - 1];
    if (lastTok && lastTok.partial && (lastTok.kind === 'number' || lastTok.kind === 'literal')) {
      tokens.pop();
    }

    let changed = true;
    while (changed && tokens.length > 0) {
      changed = false;
      const top = tokens[tokens.length - 1];
      const container = stack[stack.length - 1];
      if (top.kind === ',') {
        tokens.pop();
        changed = true;
      } else if (top.kind === ':') {
        tokens.pop();
        if (tokens[tokens.length - 1]?.kind === 'string') tokens.pop();
        changed = true;
      } else if (container === '{' && top.kind === 'string') {
        const prev = tokens[tokens.length - 2];
        if (prev && (prev.kind === '{' || prev.kind === ',')) {
          tokens.pop();
          changed = true;
        }
      }
    }

    if (!tokens.length) return null;
    let out = tokens.map((t) => t.raw).join('');
    for (let s = stack.length - 1; s >= 0; s -= 1) {
      out += stack[s] === '{' ? '}' : ']';
    }
    return out;
  }

  function parseSpec(raw) {
    const text = String(raw || '').trim();
    if (!text) return { ok: false, error: 'Empty block.' };
    if (utf8ByteLength(text) > MAX_JSON_BYTES) return { ok: false, error: 'Visual spec exceeds 64 KiB limit.' };
    let data;
    try { data = JSON.parse(text); } catch (err) {
      return { ok: false, error: err?.message || 'Invalid JSON.' };
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: 'Visual spec must be a JSON object.' };
    }
    const type = String(data.type || '').trim().toLowerCase();
    if (!SUPPORTED_TYPES.has(type)) {
      return { ok: false, error: `Unsupported clanker-ui type "${type || 'none'}".` };
    }
    return { ok: true, spec: { ...data, type }, partial: false };
  }

  function parsePartialSpec(raw) {
    const strict = parseSpec(raw);
    if (strict.ok) return strict;
    const text = String(raw || '').trim();
    if (!text) return { ok: false, error: 'Empty block.' };
    if (utf8ByteLength(text) > MAX_JSON_BYTES) return { ok: false, error: 'Visual spec exceeds 64 KiB limit.' };
    const healed = healPartialJson(text);
    if (!healed) return strict;
    let data;
    try { data = JSON.parse(healed); } catch {
      return strict;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, error: 'Visual spec must be a JSON object.' };
    }
    const type = String(data.type || '').trim().toLowerCase();
    if (!SUPPORTED_TYPES.has(type)) {
      return { ok: false, error: `Unsupported clanker-ui type "${type || 'none'}".` };
    }
    return { ok: true, spec: { ...data, type }, partial: true };
  }

  function isFiniteValue(v) {
    if (v === null || v === undefined || v === '' || typeof v === 'boolean') return false;
    return Number.isFinite(Number(v));
  }

  function isForbiddenProtoKey(raw) {
    return FORBIDDEN_PROTO_KEYS.has(String(raw ?? '').trim());
  }

  function containsForbiddenProtoKey(val, depth = 0) {
    if (!val || typeof val !== 'object' || depth > MAX_JSON_DEPTH) return false;
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) {
        if (containsForbiddenProtoKey(val[i], depth + 1)) return true;
      }
      return false;
    }
    for (const key of Object.keys(val)) {
      if (FORBIDDEN_PROTO_KEYS.has(key)) return true;
      if (containsForbiddenProtoKey(val[key], depth + 1)) return true;
    }
    return false;
  }

  function parseTimelinePoint(raw) {
    if (raw === null || raw === undefined || typeof raw === 'boolean') return null;
    if (typeof raw === 'number') {
      return Number.isFinite(raw) ? { kind: 'number', value: raw, display: null } : null;
    }
    const text = String(raw).trim();
    if (!text || text.length > 36) return null;
    if (/^-?\d+(?:\.\d+)?$/.test(text)) {
      const n = Number(text);
      return Number.isFinite(n) ? { kind: 'number', value: n, display: null } : null;
    }
    const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
    if (timeMatch) {
      const hh = Number(timeMatch[1]);
      const mm = Number(timeMatch[2]);
      const ss = timeMatch[3] !== undefined ? Number(timeMatch[3]) : 0;
      if (hh >= 0 && hh <= 48 && mm >= 0 && mm < 60 && ss >= 0 && ss < 60) {
        return { kind: 'time', value: hh * 3600 + mm * 60 + ss, display: text, hasSeconds: timeMatch[3] !== undefined };
      }
    }
    if (/^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(text)) {
      const ms = Date.parse(text);
      if (Number.isFinite(ms)) return { kind: 'date', value: ms, display: text };
    }
    return null;
  }

  function formatTimelineTick(val, kind, unit) {
    if (kind === 'time') {
      const totalSec = Math.max(0, Math.round(val));
      const hh = Math.floor(totalSec / 3600);
      const mm = Math.floor((totalSec % 3600) / 60);
      const ss = totalSec % 60;
      const pad2 = (n) => String(n).padStart(2, '0');
      return ss > 0 ? `${pad2(hh)}:${pad2(mm)}:${pad2(ss)}` : `${pad2(hh)}:${pad2(mm)}`;
    }
    if (kind === 'date') {
      const d = new Date(val);
      if (!Number.isFinite(d.getTime())) return '—';
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      return `${months[d.getUTCMonth()]} ${d.getUTCDate()}`;
    }
    return formatNumber(val, { unit });
  }

  function computeWordDiff(beforeText, afterText) {
    const aStr = String(beforeText ?? '');
    const bStr = String(afterText ?? '');
    if (aStr === bStr) {
      return {
        before: aStr ? [{ op: 'eq', text: aStr }] : [],
        after: bStr ? [{ op: 'eq', text: bStr }] : [],
      };
    }
    const splitTokens = (s) => (s ? s.split(/(\s+)/).filter((t) => t.length > 0) : []);
    const a = splitTokens(aStr);
    const b = splitTokens(bStr);
    if (a.length * b.length > 48000) {
      return {
        before: aStr ? [{ op: 'del', text: aStr }] : [],
        after: bStr ? [{ op: 'ins', text: bStr }] : [],
      };
    }
    const n = a.length;
    const m = b.length;
    const dp = new Array(n + 1);
    for (let i = 0; i <= n; i += 1) dp[i] = new Uint16Array(m + 1);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
        else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
    const beforeSegs = [];
    const afterSegs = [];
    const pushSeg = (arr, op, text) => {
      if (!text) return;
      const last = arr[arr.length - 1];
      if (last && last.op === op) last.text += text;
      else arr.push({ op, text });
    };
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        pushSeg(beforeSegs, 'eq', a[i]);
        pushSeg(afterSegs, 'eq', b[j]);
        i += 1;
        j += 1;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        pushSeg(beforeSegs, 'del', a[i]);
        i += 1;
      } else {
        pushSeg(afterSegs, 'ins', b[j]);
        j += 1;
      }
    }
    while (i < n) { pushSeg(beforeSegs, 'del', a[i]); i += 1; }
    while (j < m) { pushSeg(afterSegs, 'ins', b[j]); j += 1; }
    return { before: beforeSegs, after: afterSegs };
  }

  function sanitizeIdent(raw) {
    const clean = String(raw || '').replace(/[^a-zA-Z0-9_]/g, '');
    if (!clean || /^[0-9]/.test(clean) || FORBIDDEN_IDENT.has(clean)) return '';
    return clean;
  }

  function normalizeState(rawState, skip) {
    const out = Object.create(null);
    if (!rawState || typeof rawState !== 'object' || Array.isArray(rawState)) return out;
    let count = 0;
    for (const [rawKey, rawVal] of Object.entries(rawState)) {
      if (count >= MAX_STATE_KEYS) break;
      const key = sanitizeIdent(rawKey);
      if (!key || !isFiniteValue(rawVal)) {
        skip?.(`State "${String(rawKey)}" invalid`);
        continue;
      }
      out[key] = clampNum(rawVal, -1e12, 1e12, 0);
      count += 1;
    }
    return out;
  }

  function normalizeActions(rawActions, skip) {
    if (!Array.isArray(rawActions) || !rawActions.length) return [];
    const actions = [];
    for (const [idx, raw] of rawActions.slice(0, MAX_ACTIONS).entries()) {
      if (!raw || typeof raw !== 'object') { skip?.(`Action ${idx + 1} invalid`); continue; }
      const label = String(raw.label || '').trim().slice(0, 48);
      const prompt = String(raw.prompt || '').trim().slice(0, MAX_ACTION_PROMPT);
      if (!label || !prompt) { skip?.(`Action ${idx + 1} missing label or prompt`); continue; }
      actions.push({
        label,
        prompt,
        variant: raw.variant === 'primary' ? 'primary' : 'secondary',
      });
    }
    return actions;
  }

  function interpolateTemplate(template, state) {
    return String(template || '').replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (full, name) => {
      if (!state || !Object.prototype.hasOwnProperty.call(state, name)) return full;
      const val = Number(state[name]);
      if (!Number.isFinite(val)) return full;
      return formatNumber(val);
    });
  }

  function createNumericStore(initial = null) {
    const values = Object.create(null);
    if (initial && typeof initial === 'object') {
      for (const [k, v] of Object.entries(initial)) {
        if (sanitizeIdent(k) && isFiniteValue(v)) values[k] = Number(v);
      }
    }
    const listeners = new Set<(name: string, val: number, source: any) => void>();
    return {
      get: () => values,
      read: (name) => (Object.prototype.hasOwnProperty.call(values, name) ? values[name] : undefined),
      seed: (name, val) => {
        if (!sanitizeIdent(name) || !Number.isFinite(val)) return;
        if (!Object.prototype.hasOwnProperty.call(values, name)) values[name] = val;
      },
      set: (name, val, source = null) => {
        if (!sanitizeIdent(name) || !Number.isFinite(val)) return;
        if (values[name] === val) return;
        values[name] = val;
        for (const fn of listeners) fn(name, val, source);
      },
      subscribe: (fn) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    };
  }

  const UNIT_SCALE = Object.freeze({ k: 1e3, m: 1e6, b: 1e9, g: 1e9, kb: 1e3, mb: 1e6, gb: 1e9, ms: 1e-3, s: 1 });

  function parseCompareSortKey(val) {
    if (val === true) return { rank: 0, num: 1, str: '1' };
    if (val === false) return { rank: 0, num: 0, str: '0' };
    if (val === null || val === undefined || val === '' || val === '—' || val === '-') {
      return { rank: 3, num: 0, str: '' };
    }
    if (typeof val === 'number' && Number.isFinite(val)) return { rank: 1, num: val, str: String(val) };
    const text = String(val).trim();
    const m = /^[<>~≈$€£+\s]*(-?\d+(?:[.,]\d+)?)\s*(%|kb|mb|gb|ms|[kmbg s])?\b/i.exec(text);
    if (m) {
      const n = Number(m[1].replace(',', '.'));
      if (Number.isFinite(n)) {
        const suffix = (m[2] || '').trim().toLowerCase();
        const mult = UNIT_SCALE[suffix] || 1;
        return { rank: 1, num: n * mult, str: text.toLowerCase() };
      }
    }
    return { rank: 2, num: 0, str: text.toLowerCase() };
  }

  /**
   * Normalizes and validates a parsed spec with per-item error recovery.
   * Invalid items/curves/rows/pins are dropped individually and counted in `skipped`
   * rather than failing the whole visual block.
   */
  function prepareSpec(spec, { allowGroup = true } = {}) {
    if (!spec || typeof spec !== 'object') return { ok: false, error: 'Invalid spec.' };
    const type = String(spec.type || '').trim().toLowerCase();
    if (!SUPPORTED_TYPES.has(type)) return { ok: false, error: `Unsupported clanker-ui type "${type || 'none'}".` };
    const warnings = [];
    let skipped = 0;
    const skip = (reason) => { skipped += 1; if (warnings.length < 6) warnings.push(reason); };
    const actions = normalizeActions(spec.actions, skip);

    if (type === 'group') {
      if (!allowGroup) return { ok: false, error: 'Nested group blocks are not supported.' };
      const layout = ['stack', 'grid', 'tabs'].includes(spec.layout) ? spec.layout : 'stack';
      const state = normalizeState(spec.state, skip);
      const rawChildren = Array.isArray(spec.items) ? spec.items : (Array.isArray(spec.blocks) ? spec.blocks : []);
      const items = [];
      for (const [idx, child] of rawChildren.slice(0, MAX_GROUP_ITEMS).entries()) {
        if (String(child?.type || '').toLowerCase() === 'secure') { skip(`Child ${idx + 1}: a secure box cannot sit inside a group`); continue; }
        const res = prepareSpec(child, { allowGroup: false });
        if (!res.ok) {
          skip(`Child ${idx + 1}: ${res.error}`);
          continue;
        }
        if (res.skipped > 0) {
          skipped += res.skipped;
          for (const w of res.warnings) if (warnings.length < 6) warnings.push(w);
        }
        items.push({
          ...res.normalized,
          tabLabel: String(child?.tabLabel || child?.title || res.normalized.type || `Panel ${items.length + 1}`).trim().slice(0, 36),
        });
      }
      if (!items.length) return { ok: false, error: 'Group block requires at least one valid child block.' };
      return { ok: true, skipped, warnings, normalized: { ...spec, type, layout, state, items, actions } };
    }

    if (type === 'chart') {
      const variant = ['bar', 'hbar', 'line', 'area', 'donut', 'stacked', 'waterfall', 'dumbbell'].includes(spec.variant)
        ? spec.variant
        : 'bar';
      const unit = String(spec.unit || '');
      const prefix = String(spec.prefix || '');
      const decimals = Number.isInteger(spec.decimals) ? spec.decimals : undefined;
      const headline = spec.headline !== undefined && spec.headline !== null && spec.headline !== false && String(spec.headline).trim()
        ? String(spec.headline).trim().slice(0, 48)
        : '';
      const delta = typeof spec.delta === 'string' && spec.delta.trim() ? spec.delta.trim().slice(0, 32) : '';
      const deltaTrend = ['up', 'down', 'neutral', 'positive', 'negative', 'info'].includes(spec.deltaTrend)
        ? spec.deltaTrend
        : (delta.startsWith('+') ? 'up' : delta.startsWith('-') || delta.startsWith('−') ? 'down' : 'neutral');
      const badge = typeof spec.badge === 'string' && spec.badge.trim() ? spec.badge.trim().slice(0, 32) : '';
      const note = typeof spec.note === 'string' && spec.note.trim() ? spec.note.trim().slice(0, 260) : '';
      const highlightIndex = Number.isInteger(spec.highlightIndex) ? spec.highlightIndex : null;
      const forecastFrom = Number.isInteger(spec.forecastFrom) && spec.forecastFrom >= 0 ? spec.forecastFrom : null;
      const target = spec.target && typeof spec.target === 'object' && isFiniteValue(spec.target.value)
        ? {
          value: Number(spec.target.value),
          label: String(spec.target.label || '').trim().slice(0, 48),
          color: spec.target.color ? sanitizeColor(spec.target.color, 1) : 'var(--cui-pos, #34c77b)',
        }
        : null;
      const annotations = Array.isArray(spec.annotations)
        ? spec.annotations
          .slice(0, 6)
          .filter((a) => a && typeof a === 'object' && Number.isInteger(a.index) && String(a.label || '').trim())
          .map((a) => ({
            index: Number(a.index),
            label: String(a.label).trim().slice(0, 48),
            color: a.color ? sanitizeColor(a.color, 0) : null,
          }))
        : [];
      const breakdown = Array.isArray(spec.breakdown)
        ? spec.breakdown
          .slice(0, 8)
          .filter((b) => b && typeof b === 'object' && isFiniteValue(b.value) && Number(b.value) > 0)
          .map((b, bi) => ({
            label: String(b.label || b.name || `Part ${bi + 1}`).trim().slice(0, 36),
            value: Number(b.value),
            valueLabel: typeof b.valueLabel === 'string' && b.valueLabel.trim() ? b.valueLabel.trim().slice(0, 24) : '',
            color: b.color ? sanitizeColor(b.color, bi) : PALETTE[bi % PALETTE.length],
          }))
        : [];

      if (variant === 'dumbbell') {
        const rawRows = Array.isArray(spec.data) ? spec.data.slice(0, 16) : [];
        const dumbbellRows = [];
        for (const [idx, d] of rawRows.entries()) {
          if (!d || typeof d !== 'object' || !isFiniteValue(d.before) || !isFiniteValue(d.after)) {
            skip(`Row ${idx + 1} requires numeric before and after values`);
            continue;
          }
          const before = Number(d.before);
          const after = Number(d.after);
          const rawDelta = typeof d.delta === 'string' && d.delta.trim() ? d.delta.trim().slice(0, 20) : '';
          const positive = typeof d.positive === 'boolean'
            ? d.positive
            : (d.trend === 'up' ? true : d.trend === 'down' ? false : after <= before);
          dumbbellRows.push({
            label: String(d.label ?? d.name ?? `Metric ${dumbbellRows.length + 1}`).trim().slice(0, 48),
            before,
            after,
            beforeLabel: typeof d.beforeLabel === 'string' && d.beforeLabel.trim() ? d.beforeLabel.trim().slice(0, 24) : '',
            afterLabel: typeof d.afterLabel === 'string' && d.afterLabel.trim() ? d.afterLabel.trim().slice(0, 24) : '',
            delta: rawDelta,
            positive,
            unit: typeof d.unit === 'string' ? d.unit : unit,
            prefix: typeof d.prefix === 'string' ? d.prefix : prefix,
            decimals: Number.isInteger(d.decimals) ? d.decimals : decimals,
            color: d.color ? sanitizeColor(d.color, 0) : null,
          });
        }
        if (!dumbbellRows.length) return { ok: false, error: 'Dumbbell chart requires data rows with numeric before and after.' };
        return {
          ok: true,
          skipped,
          warnings,
          normalized: {
            ...spec,
            type,
            variant,
            unit,
            prefix,
            decimals,
            headline,
            delta,
            deltaTrend,
            badge,
            note,
            beforeLegend: String(spec.beforeLegend || 'Before').trim().slice(0, 24),
            afterLegend: String(spec.afterLegend || 'After').trim().slice(0, 24),
            sharedScale: Boolean(spec.sharedScale),
            dumbbellRows,
            labels: dumbbellRows.map((r) => r.label),
            series: [{ name: 'After', color: PALETTE[0], values: dumbbellRows.map((r) => r.after) }],
            actions,
          },
        };
      }

      if (variant === 'waterfall') {
        const rawRows = Array.isArray(spec.data) ? spec.data.slice(0, 24) : [];
        const steps = [];
        for (const [idx, d] of rawRows.entries()) {
          if (!d || typeof d !== 'object') { skip(`Step ${idx + 1} invalid`); continue; }
          const rawKind = d.kind === 'baseline' || d.kind === 'total' || d.kind === 'delta'
            ? d.kind
            : (d.isTotal ? 'total' : d.isBaseline ? 'baseline' : null);
          const hasNum = isFiniteValue(d.value);
          if (!hasNum && rawKind !== 'total') {
            skip(`Step ${idx + 1} missing numeric value`);
            continue;
          }
          steps.push({
            label: String(d.label ?? d.name ?? `Step ${steps.length + 1}`).trim().slice(0, 28),
            value: hasNum ? Number(d.value) : null,
            kind: rawKind,
            color: d.color ? sanitizeColor(d.color, steps.length) : null,
          });
        }
        if (!steps.length) return { ok: false, error: 'Waterfall chart requires non-empty data steps.' };
        const waterfallSteps = steps.map((st, idx) => ({
          ...st,
          kind: st.kind || (idx === 0 ? 'baseline' : 'delta'),
        }));
        return {
          ok: true,
          skipped,
          warnings,
          normalized: {
            ...spec,
            type,
            variant,
            unit,
            prefix,
            decimals,
            headline,
            delta,
            deltaTrend,
            badge,
            note,
            waterfallSteps,
            labels: waterfallSteps.map((s) => s.label),
            series: [{ name: String(spec.title || 'Bridge'), color: PALETTE[0], values: waterfallSteps.map((s) => s.value ?? 0) }],
            actions,
          },
        };
      }

      let labels = [];
      let series = [];

      if (Array.isArray(spec.series) && spec.series.length) {
        labels = Array.isArray(spec.labels) ? spec.labels.slice(0, 60).map((x) => String(x)) : [];
        for (const [idx, s] of spec.series.slice(0, 6).entries()) {
          if (!s || typeof s !== 'object' || !Array.isArray(s.values)) {
            skip(`Series ${idx + 1} missing values`);
            continue;
          }
          const vals = s.values.slice(0, 60).map((n) => (isFiniteValue(n) ? Number(n) : NaN));
          if (!vals.some(Number.isFinite)) {
            skip(`Series "${String(s.name || idx + 1)}" has no finite numbers`);
            continue;
          }
          series.push({
            name: String(s.name || `Series ${series.length + 1}`),
            color: sanitizeColor(s.color, series.length),
            values: vals.map((n) => (Number.isFinite(n) ? n : 0)),
          });
        }
        if (!labels.length && series[0]) labels = series[0].values.map((_, i) => String(i + 1));
      } else if (Array.isArray(spec.data) && spec.data.length) {
        const rows = [];
        for (const [idx, d] of spec.data.slice(0, 60).entries()) {
          if (!d || typeof d !== 'object' || !isFiniteValue(d.value)) {
            skip(`Row ${idx + 1} missing numeric value`);
            continue;
          }
          rows.push({
            label: String(d.label ?? d.name ?? rows.length + 1),
            value: Number(d.value),
            color: d.color ? sanitizeColor(d.color, rows.length) : null,
          });
        }
        if (rows.length) {
          labels = rows.map((r) => r.label);
          series = [{
            name: String(spec.seriesName || spec.title || 'Value'),
            color: sanitizeColor(spec.color, 0),
            values: rows.map((r) => r.value),
            itemColors: rows.map((r) => r.color),
          }];
        }
      }
      if (!labels.length || !series.length) return { ok: false, error: 'Chart requires non-empty data or series.' };
      return {
        ok: true,
        skipped,
        warnings,
        normalized: {
          ...spec,
          type,
          variant,
          unit,
          prefix,
          decimals,
          headline,
          delta,
          deltaTrend,
          badge,
          note,
          highlightIndex,
          forecastFrom,
          target,
          annotations,
          breakdown,
          labels,
          series,
          actions,
        },
      };
    }

    if (type === 'plot') {
      const rawCurves = Array.isArray(spec.curves) && spec.curves.length
        ? spec.curves.slice(0, 8)
        : (spec.fn || spec.expr)
          ? [{ expr: spec.fn || spec.expr, label: spec.label || `f(x) = ${spec.fn || spec.expr}` }]
          : [];
      const compiled = [];
      for (const [idx, c] of rawCurves.entries()) {
        const expr = typeof c === 'string' ? c : String(c?.expr || c?.fn || '');
        try {
          const evalFn = compileMath(expr);
          compiled.push({
            expr,
            label: String((typeof c === 'object' && c?.label) || expr || `f${compiled.length + 1}(x)`),
            color: sanitizeColor(typeof c === 'object' ? c?.color : null, compiled.length),
            evalFn,
          });
        } catch (err) {
          skip(`Curve ${idx + 1}: ${err?.message || 'invalid expression'}`);
        }
      }
      if (!compiled.length) return { ok: false, error: 'Plot requires at least one valid math expression.' };

      const xMin = clampNum(spec.domain?.[0], -1e6, 1e6, -10);
      const xMax = clampNum(spec.domain?.[1], -1e6, 1e6, 10);
      if (xMax <= xMin) return { ok: false, error: 'Plot domain must satisfy xMax > xMin.' };

      const hasCustomRange = Array.isArray(spec.range) && spec.range.length === 2
        && isFiniteValue(spec.range[0]) && isFiniteValue(spec.range[1])
        && Number(spec.range[1]) > Number(spec.range[0]);

      const params = [];
      if (Array.isArray(spec.params)) {
        for (const [idx, p] of spec.params.slice(0, 6).entries()) {
          if (!p || typeof p !== 'object') { skip(`Param ${idx + 1} invalid`); continue; }
          const name = String(p.name || `p${params.length + 1}`).replace(/[^a-zA-Z0-9_]/g, '') || `p${params.length + 1}`;
          if (FORBIDDEN_IDENT.has(name)) { skip(`Param "${name}" forbidden`); continue; }
          const min = clampNum(p.min, -1e6, 1e6, -5);
          const max = clampNum(p.max, -1e6, 1e6, 5);
          const lo = Math.min(min, max);
          const hi = Math.max(min, max);
          const step = clampNum(p.step, 1e-6, Math.max(1e-6, hi - lo), (hi - lo) / 100 || 0.1);
          const value = clampNum(p.value, lo, hi, (lo + hi) / 2);
          params.push({ name, label: String(p.label || name), min: lo, max: hi, step, value, unit: String(p.unit || '') });
        }
      }
      return { ok: true, skipped, warnings, normalized: { ...spec, type, compiled, xMin, xMax, hasCustomRange, params, actions } };
    }

    if (type === 'calc') {
      const rawInputs = Array.isArray(spec.inputs) ? spec.inputs.slice(0, 12) : [];
      const rawOutputs = Array.isArray(spec.outputs) ? spec.outputs.slice(0, 12) : [];
      const inputs = [];
      for (const [idx, inp] of rawInputs.entries()) {
        if (!inp || typeof inp !== 'object') { skip(`Input ${idx + 1} invalid`); continue; }
        const name = String(inp.name || `v${inputs.length + 1}`).replace(/[^a-zA-Z0-9_]/g, '') || `v${inputs.length + 1}`;
        if (FORBIDDEN_IDENT.has(name)) { skip(`Input "${name}" forbidden`); continue; }
        const min = clampNum(inp.min, -1e12, 1e12, 0);
        const max = clampNum(inp.max, -1e12, 1e12, 100);
        const lo = Math.min(min, max);
        const hi = Math.max(min, max);
        const value = clampNum(inp.value, lo, hi, lo);
        const step = clampNum(inp.step, 1e-6, Math.max(1e-6, hi - lo), (hi - lo) / 100 || 1);
        inputs.push({
          name,
          label: String(inp.label || name),
          min: lo,
          max: hi,
          step,
          value,
          unit: String(inp.unit || ''),
          prefix: String(inp.prefix || ''),
          kind: inp.type === 'number' ? 'number' : 'slider',
        });
      }
      const outputs = [];
      for (const [idx, o] of rawOutputs.entries()) {
        if (!o || typeof o !== 'object') { skip(`Output ${idx + 1} invalid`); continue; }
        const expr = String(o.expr || o.formula || '');
        try {
          const evalFn = compileMath(expr);
          outputs.push({
            label: String(o.label || `Result ${outputs.length + 1}`),
            expr,
            evalFn,
            unit: String(o.unit || ''),
            prefix: String(o.prefix || ''),
            decimals: Number.isInteger(o.decimals) ? o.decimals : undefined,
            highlight: Boolean(o.highlight || outputs.length === 0),
          });
        } catch (err) {
          skip(`Output ${idx + 1}: ${err?.message || 'invalid formula'}`);
        }
      }
      if (!outputs.length) return { ok: false, error: 'Calc block requires at least one valid output expression.' };
      return { ok: true, skipped, warnings, normalized: { ...spec, type, inputs, outputs, actions } };
    }

    if (type === 'metric') {
      const rawItems = Array.isArray(spec.items) ? spec.items.slice(0, 12) : [];
      const items = [];
      for (const [idx, item] of rawItems.entries()) {
        if (!item || typeof item !== 'object') { skip(`Item ${idx + 1} invalid`); continue; }
        let evalFn = null;
        const expr = typeof item.expr === 'string' && item.expr.trim() ? item.expr.trim() : '';
        if (expr) {
          try { evalFn = compileMath(expr); } catch (err) { skip(`Item ${idx + 1}: ${err?.message || 'invalid expr'}`); continue; }
        }
        const hasVal = item.value !== undefined && item.value !== null && String(item.value).trim() !== '';
        if (!hasVal && !evalFn) { skip(`Item ${idx + 1} missing value`); continue; }
        items.push({
          label: String(item.label || 'Metric'),
          value: hasVal ? String(item.value) : '',
          expr,
          evalFn,
          prefix: String(item.prefix || ''),
          unit: String(item.unit || ''),
          decimals: Number.isInteger(item.decimals) ? item.decimals : undefined,
          delta: item.delta ? String(item.delta) : '',
          trend: item.trend === 'up' || item.trend === 'down' ? item.trend : 'flat',
          sparkline: Array.isArray(item.sparkline) ? item.sparkline.slice(0, 40).filter(isFiniteValue).map(Number) : [],
          note: item.note ? String(item.note) : '',
        });
      }
      if (!items.length) return { ok: false, error: 'Metric block requires at least one valid item.' };
      return { ok: true, skipped, warnings, normalized: { ...spec, type, items, actions } };
    }

    if (type === 'secure') {
      // Recipient may be a valid native age1… public key or a saved recipient name (resolved host-side);
      // reject malformed/plugin age1… strings and never accept a private key.
      const rawRecipient = typeof spec.recipient === 'string' ? spec.recipient.trim().slice(0, 100) : '';
      const recipient = !rawRecipient || /age-secret-key-/i.test(rawRecipient)
        ? ''
        : /^age1/i.test(rawRecipient)
          ? (AGE_RECIPIENT.test(rawRecipient) ? rawRecipient : '')
          : rawRecipient;
      const note = typeof spec.note === 'string' ? spec.note.trim().slice(0, 240) : '';
      return { ok: true, skipped, warnings, normalized: { ...spec, type, title: String(spec.title || 'Secure Text Transfer').slice(0, 60), recipient, note, actions: [] } };
    }

    if (type === 'flowchart') {
      if (!Array.isArray(spec.nodes) || spec.nodes.length < 2 || spec.nodes.length > 32 ||
          !Array.isArray(spec.edges) || !spec.edges.length || spec.edges.length > 64 || containsForbiddenProtoKey(spec)) {
        return { ok: false, error: 'Flowchart requires 2–32 nodes and 1–64 edges.' };
      }
      const ids = new Set<string>();
      const nodes = [];
      const edges = [];
      for (const n of spec.nodes) {
        if (typeof n?.id !== 'string' || !n.id.trim() || n.id.length > 64 || ids.has(n.id) ||
            typeof n.label !== 'string' || !n.label.trim() || n.label.length > 100 ||
            (n.detail != null && (typeof n.detail !== 'string' || n.detail.length > 200))) {
          return { ok: false, error: 'Each flowchart step needs a unique id and a short label.' };
        }
        ids.add(n.id);
        nodes.push({ id: n.id, label: n.label.trim(), detail: n.detail?.trim() || '', decision: n.kind === 'decision' });
      }
      for (const e of spec.edges) {
        const [from, to, label = ''] = Array.isArray(e) ? e : [e?.from, e?.to, e?.label];
        if ((Array.isArray(e) && e.length > 3) || !ids.has(from) || !ids.has(to) || from === to || typeof label !== 'string' || label.length > 40 ||
            edges.some(edge => edge.from === from && edge.to === to)) {
          return { ok: false, error: 'Flowchart edges must connect distinct known steps once.' };
        }
        edges.push({ from, to, label: label.trim() });
      }
      return { ok: true, skipped, warnings, normalized: { ...spec, type, nodes, edges, actions } };
    }

    if (type === 'compare') {
      const rawCols = Array.isArray(spec.columns) ? spec.columns.slice(0, 8) : [];
      const rawRows = Array.isArray(spec.rows) ? spec.rows.slice(0, 40) : [];
      const cols = [];
      for (const [idx, c] of rawCols.entries()) {
        if (typeof c === 'string' && c.trim()) {
          cols.push({ label: c.trim(), badge: '', highlight: false });
        } else if (c && typeof c === 'object' && String(c.label || '').trim()) {
          cols.push({ label: String(c.label).trim(), badge: String(c.badge || ''), highlight: Boolean(c.highlight) });
        } else {
          skip(`Column ${idx + 1} invalid`);
        }
      }
      const rows = [];
      for (const [idx, r] of rawRows.entries()) {
        if (!r || typeof r !== 'object') { skip(`Row ${idx + 1} invalid`); continue; }
        const feature = String(r.feature ?? r.label ?? '').trim();
        const vals = Array.isArray(r.values) ? r.values : null;
        if (!feature || !vals || !vals.length) { skip(`Row ${idx + 1} incomplete`); continue; }
        rows.push({ feature, values: vals });
      }
      if (!cols.length || !rows.length) return { ok: false, error: 'Compare block requires columns and rows.' };
      const sortable = spec.sortable !== false && rows.length >= 2;
      return { ok: true, skipped, warnings, normalized: { ...spec, type, cols, rows, sortable, actions } };
    }

    if (type === 'map') {
      const rawPins = spec.pins || spec.points || spec.markers;
      const sliced = Array.isArray(rawPins) ? rawPins.slice(0, 40) : [];
      const pins = normalizePins(sliced);
      if (sliced.length > pins.length) {
        const diff = sliced.length - pins.length;
        for (let k = 0; k < diff; k += 1) skip('Pin has out-of-range or missing coordinates');
      }
      if (!pins.length) return { ok: false, error: 'Map block requires at least one pin with valid lat/lng.' };
      return { ok: true, skipped, warnings, normalized: { ...spec, type, pins, isRoute: Boolean(spec.route) && pins.length >= 2, actions } };
    }

    if (type === 'timeline') {
      if (containsForbiddenProtoKey(spec)) {
        return { ok: false, error: 'Timeline block contains a forbidden prototype key.' };
      }
      const VALID_STATUS = new Set(['done', 'active', 'risk', 'info']);
      const unit = typeof spec.unit === 'string' ? spec.unit.trim().slice(0, 16) : '';
      const rawTracks = Array.isArray(spec.tracks) ? spec.tracks.slice(0, 12) : [];
      const tracks = [];
      let axisKind = null;
      let minVal = Infinity;
      let maxVal = -Infinity;

      for (const [tIdx, rawTrack] of rawTracks.entries()) {
        if (!rawTrack || typeof rawTrack !== 'object' || Array.isArray(rawTrack)) {
          skip(`Track ${tIdx + 1} invalid`);
          continue;
        }
        const trackLabel = String(rawTrack.label ?? rawTrack.name ?? `Track ${tracks.length + 1}`).trim().slice(0, 48);
        const rawItems = Array.isArray(rawTrack.items) ? rawTrack.items.slice(0, 24) : [];
        const items = [];
        for (const [iIdx, rawItem] of rawItems.entries()) {
          if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
            skip(`Track ${tIdx + 1} item ${iIdx + 1} invalid`);
            continue;
          }
          const label = String(rawItem.label ?? rawItem.name ?? '').trim().slice(0, 72);
          const startPt = parseTimelinePoint(rawItem.start ?? rawItem.at);
          if (!label || !startPt) {
            skip(`Track ${tIdx + 1} item ${iIdx + 1} missing label or valid start`);
            continue;
          }
          if (axisKind === null) axisKind = startPt.kind;
          else if (axisKind !== startPt.kind) {
            skip(`Track ${tIdx + 1} item ${iIdx + 1} incompatible start format`);
            continue;
          }
          let endPt = null;
          if (rawItem.end !== undefined && rawItem.end !== null && rawItem.end !== '') {
            const parsedEnd = parseTimelinePoint(rawItem.end);
            if (parsedEnd && parsedEnd.kind === axisKind) {
              endPt = parsedEnd;
            } else {
              skip(`Track ${tIdx + 1} item ${iIdx + 1} invalid end value`);
            }
          }
          const startVal = startPt.value;
          const endVal = endPt ? Math.max(startVal, endPt.value) : startVal;
          const isMilestone = !endPt || endVal <= startVal;
          minVal = Math.min(minVal, startVal);
          maxVal = Math.max(maxVal, endVal);
          const rawStatus = String(rawItem.status || 'info').trim().toLowerCase();
          const status = VALID_STATUS.has(rawStatus) ? rawStatus : 'info';
          items.push({
            label,
            start: startVal,
            end: endVal,
            startDisplay: startPt.display || formatTimelineTick(startVal, axisKind, unit),
            endDisplay: endPt ? (endPt.display || formatTimelineTick(endVal, axisKind, unit)) : '',
            isMilestone,
            note: String(rawItem.note ?? rawItem.detail ?? '').trim().slice(0, 220),
            status,
          });
        }
        if (items.length) {
          tracks.push({ label: trackLabel, items });
        } else {
          skip(`Track "${trackLabel}" has no valid items`);
        }
      }

      const rawEvents = Array.isArray(spec.events) ? spec.events.slice(0, 32) : [];
      const events = [];
      for (const [eIdx, rawEv] of rawEvents.entries()) {
        if (!rawEv || typeof rawEv !== 'object' || Array.isArray(rawEv)) {
          skip(`Event ${eIdx + 1} invalid`);
          continue;
        }
        const label = String(rawEv.label ?? rawEv.name ?? '').trim().slice(0, 88);
        const rawAt = rawEv.at ?? rawEv.start ?? rawEv.time ?? rawEv.date;
        const at = rawAt !== undefined && rawAt !== null && typeof rawAt !== 'boolean'
          ? String(rawAt).trim().slice(0, 36)
          : '';
        if (!label || !at) {
          skip(`Event ${eIdx + 1} missing label or timestamp`);
          continue;
        }
        const rawStatus = String(rawEv.status || 'info').trim().toLowerCase();
        const status = VALID_STATUS.has(rawStatus) ? rawStatus : 'info';
        events.push({
          label,
          at,
          note: String(rawEv.note ?? rawEv.detail ?? '').trim().slice(0, 220),
          status,
        });
      }

      if (!tracks.length && !events.length) {
        return { ok: false, error: 'Timeline block requires at least one valid track item or event.' };
      }

      const mode = tracks.length ? 'tracks' : 'events';
      if (mode === 'tracks' && (!Number.isFinite(minVal) || !Number.isFinite(maxVal))) {
        minVal = 0;
        maxVal = 1;
      }
      if (mode === 'tracks' && maxVal <= minVal) {
        maxVal = minVal + (axisKind === 'date' ? 86400000 : axisKind === 'time' ? 3600 : 1);
      }

      return {
        ok: true,
        skipped,
        warnings,
        normalized: {
          ...spec,
          type,
          mode,
          unit,
          axisKind: axisKind || 'number',
          minVal: Number.isFinite(minVal) ? minVal : 0,
          maxVal: Number.isFinite(maxVal) ? maxVal : 1,
          tracks,
          events,
          actions,
        },
      };
    }

    if (type === 'diff') {
      if (containsForbiddenProtoKey(spec)) {
        return { ok: false, error: 'Diff block contains a forbidden prototype key.' };
      }
      const VALID_SEVERITY = new Set(['high', 'medium', 'low']);
      const beforeLabel = String(spec.beforeLabel || 'Before').trim().slice(0, 36) || 'Before';
      const afterLabel = String(spec.afterLabel || 'After').trim().slice(0, 36) || 'After';
      const items = [];

      if (Array.isArray(spec.items) && spec.items.length) {
        for (const [idx, rawItem] of spec.items.slice(0, 24).entries()) {
          if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
            skip(`Diff item ${idx + 1} invalid`);
            continue;
          }
          if (rawItem.id !== undefined && isForbiddenProtoKey(rawItem.id)) {
            skip(`Diff item ${idx + 1} has forbidden id`);
            continue;
          }
          const hasBefore = typeof rawItem.before === 'string';
          const hasAfter = typeof rawItem.after === 'string';
          const before = hasBefore ? rawItem.before.slice(0, 1600) : '';
          const after = hasAfter ? rawItem.after.slice(0, 1600) : '';
          if (!before.trim() && !after.trim()) {
            skip(`Diff item ${idx + 1} missing before/after text`);
            continue;
          }
          const id = rawItem.id !== undefined && String(rawItem.id).trim()
            ? String(rawItem.id).trim().slice(0, 48)
            : `clause-${items.length + 1}`;
          const label = String(rawItem.label ?? rawItem.title ?? id).trim().slice(0, 84);
          const rawSev = typeof rawItem.severity === 'string' ? rawItem.severity.trim().toLowerCase() : '';
          const severity = VALID_SEVERITY.has(rawSev) ? rawSev : '';
          const note = String(rawItem.note ?? '').trim().slice(0, 240);
          items.push({ id, label, before, after, note, severity });
        }
      } else if (typeof spec.before === 'string' || typeof spec.after === 'string') {
        const before = typeof spec.before === 'string' ? spec.before.slice(0, 1600) : '';
        const after = typeof spec.after === 'string' ? spec.after.slice(0, 1600) : '';
        if (before.trim() || after.trim()) {
          const rawSev = typeof spec.severity === 'string' ? spec.severity.trim().toLowerCase() : '';
          items.push({
            id: 'diff-1',
            label: String(spec.label || spec.title || 'Revision').trim().slice(0, 84),
            before,
            after,
            note: String(spec.note || '').trim().slice(0, 240),
            severity: VALID_SEVERITY.has(rawSev) ? rawSev : '',
          });
        }
      }

      if (!items.length) {
        return { ok: false, error: 'Diff block requires at least one valid item or before/after text.' };
      }
      return {
        ok: true,
        skipped,
        warnings,
        normalized: { ...spec, type, beforeLabel, afterLabel, items, actions },
      };
    }

    if (type === 'checklist') {
      if (containsForbiddenProtoKey(spec)) {
        return { ok: false, error: 'Checklist block contains a forbidden prototype key.' };
      }
      const VALID_SEVERITY = new Set(['blocker', 'warn', 'info']);
      const rawItems = Array.isArray(spec.items) ? spec.items.slice(0, 32) : [];
      const items = [];
      for (const [idx, rawItem] of rawItems.entries()) {
        if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
          skip(`Checklist item ${idx + 1} invalid`);
          continue;
        }
        if (rawItem.id !== undefined && isForbiddenProtoKey(rawItem.id)) {
          skip(`Checklist item ${idx + 1} has forbidden id`);
          continue;
        }
        const label = String(rawItem.label ?? rawItem.title ?? '').trim().slice(0, 128);
        if (!label) {
          skip(`Checklist item ${idx + 1} missing label`);
          continue;
        }
        const id = rawItem.id !== undefined && String(rawItem.id).trim()
          ? String(rawItem.id).trim().slice(0, 48)
          : `item-${items.length + 1}`;
        const detail = String(rawItem.detail ?? rawItem.note ?? '').trim().slice(0, 240);
        const rawSev = typeof rawItem.severity === 'string' ? rawItem.severity.trim().toLowerCase() : '';
        const severity = VALID_SEVERITY.has(rawSev) ? rawSev : '';
        const badge = String(rawItem.badge ?? '').trim().slice(0, 28);
        items.push({
          id,
          label,
          detail,
          checked: Boolean(rawItem.checked),
          severity,
          badge,
        });
      }
      if (!items.length) {
        return { ok: false, error: 'Checklist block requires at least one valid item.' };
      }
      return {
        ok: true,
        skipped,
        warnings,
        normalized: { ...spec, type, items, actions },
      };
    }

    return { ok: false, error: `Unsupported clanker-ui type "${type}".` };
  }

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    return node;
  }

  function el(tag, className = '', text = '') {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== '') node.textContent = text;
    return node;
  }

  function niceTicks(minVal, maxVal, count = 4) {
    if (!Number.isFinite(minVal) || !Number.isFinite(maxVal)) return [0, 1];
    if (minVal === maxVal) return [minVal - 1, minVal, minVal + 1];
    const span = maxVal - minVal;
    const rawStep = span / Math.max(2, count);
    const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
    const norm = rawStep / mag;
    const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
    const start = Math.floor(minVal / step) * step;
    const end = Math.ceil(maxVal / step) * step;
    const ticks = [];
    for (let v = start; v <= end + step * 0.25 && ticks.length < 12; v += step) {
      ticks.push(Math.abs(v) < step * 1e-9 ? 0 : Number(v.toPrecision(10)));
    }
    return ticks;
  }

  let cuiUidSeq = 0;
  function nextUid(prefix) {
    cuiUidSeq += 1;
    return `cui-${prefix}-${cuiUidSeq}`;
  }

  function setRangeFill(input, val, min, max) {
    const span = max - min;
    const pct = span > 0 ? Math.max(0, Math.min(100, ((val - min) / span) * 100)) : 0;
    input.style.setProperty('--cui-pct', `${pct.toFixed(2)}%`);
  }

  function smoothSplinePath(pts) {
    if (!pts.length) return '';
    if (pts.length === 1) return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    if (pts.length === 2) {
      return `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L ${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`;
    }
    // Fritsch-Carlson monotone cubic Hermite spline: silky curves that never overshoot data bounds.
    const n = pts.length;
    const dx = new Array(n - 1);
    const dy = new Array(n - 1);
    const m = new Array(n - 1);
    for (let i = 0; i < n - 1; i += 1) {
      dx[i] = Math.max(1e-6, pts[i + 1].x - pts[i].x);
      dy[i] = pts[i + 1].y - pts[i].y;
      m[i] = dy[i] / dx[i];
    }
    const tangents = new Array(n);
    tangents[0] = m[0];
    tangents[n - 1] = m[n - 2];
    for (let i = 1; i < n - 1; i += 1) {
      if (m[i - 1] * m[i] <= 0) {
        tangents[i] = 0;
      } else {
        const w1 = 2 * dx[i] + dx[i - 1];
        const w2 = dx[i] + 2 * dx[i - 1];
        tangents[i] = (w1 + w2) / (w1 / m[i - 1] + w2 / m[i]);
      }
    }
    let d = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
    for (let i = 0; i < n - 1; i += 1) {
      const h = dx[i] / 3;
      const cp1x = pts[i].x + h;
      const cp1y = pts[i].y + tangents[i] * h;
      const cp2x = pts[i + 1].x - h;
      const cp2y = pts[i + 1].y - tangents[i + 1] * h;
      d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${pts[i + 1].x.toFixed(1)} ${pts[i + 1].y.toFixed(1)}`;
    }
    return d;
  }

  function renderBreakdownStrip(items, fmt) {
    if (!items || !items.length) return null;
    const total = items.reduce((acc, it) => acc + Math.max(0, it.value), 0);
    if (total <= 0) return null;
    const block = el('div', 'cui-split-block');
    const bar = el('div', 'cui-split-bar');
    const legend = el('div', 'cui-split-legend');
    items.forEach((it) => {
      const frac = Math.max(0, it.value) / total;
      const seg = el('span', 'cui-split-seg');
      seg.style.flexGrow = String(Math.max(0.01, frac));
      seg.style.background = it.color;
      bar.appendChild(seg);

      const chip = el('span', 'cui-split-chip');
      const dot = el('span', 'cui-swatch');
      dot.style.background = it.color;
      const valText = it.valueLabel || (fmt ? fmt(it.value) : `${Math.round(frac * 100)}%`);
      chip.append(dot, el('span', 'cui-split-name', it.label), el('span', 'cui-split-val', valText));
      legend.appendChild(chip);
    });
    block.append(bar, legend);
    return block;
  }

  function renderChart(spec) {
    const { variant, unit, prefix, decimals, labels, series } = spec;
    const fmt = (v) => formatNumber(v, { decimals, prefix, unit });

    const wrap = el('div', 'cui-chart-wrap');
    const readout = el('div', 'cui-readout');
    readout.setAttribute('aria-live', 'polite');

    if (variant === 'donut') {
      const vals = series[0].values.map((v) => Math.max(0, v));
      const total = vals.reduce((a, b) => a + b, 0) || 1;
      const box = el('div', 'cui-donut-layout');
      const svg = svgEl('svg', { viewBox: '0 0 180 180', class: 'cui-svg cui-donut-svg', role: 'img', 'aria-label': spec.title || 'Donut chart' });
      const cx = 90; const cy = 90; const r = 68; const strokeW = 15;
      const circ = 2 * Math.PI * r;
      const gap = vals.filter((v) => v > 0).length > 1 ? 3.2 : 0;
      svg.appendChild(svgEl('circle', { cx, cy, r, fill: 'none', class: 'cui-donut-track', 'stroke-width': strokeW }));
      let offset = 0;
      const legend = el('div', 'cui-donut-legend');
      const segEls = [];
      const rowEls = [];
      const centerVal = svgEl('text', { x: cx, y: cy - 1, 'text-anchor': 'middle', class: 'cui-donut-total' });
      centerVal.textContent = fmt(total);
      const centerSub = svgEl('text', { x: cx, y: cy + 15, 'text-anchor': 'middle', class: 'cui-donut-sub' });
      centerSub.textContent = 'TOTAL';

      const setActive = (activeIdx) => {
        const has = activeIdx >= 0;
        svg.classList.toggle('has-active', has);
        legend.classList.toggle('has-active', has);
        segEls.forEach((s, idx) => s.classList.toggle('is-active', idx === activeIdx));
        rowEls.forEach((rw, idx) => rw.classList.toggle('is-active', idx === activeIdx));
        if (has) {
          const v = vals[activeIdx];
          const pct = `${((v / total) * 100).toFixed(1)}%`;
          centerVal.textContent = fmt(v);
          centerSub.textContent = `${labels[activeIdx].length > 14 ? `${labels[activeIdx].slice(0, 13)}…` : labels[activeIdx]} · ${pct}`;
          readout.textContent = `${labels[activeIdx]}: ${fmt(v)} (${pct})`;
        } else {
          centerVal.textContent = fmt(total);
          centerSub.textContent = 'TOTAL';
          readout.textContent = '';
        }
      };

      vals.forEach((v, i) => {
        const frac = v / total;
        const rawDash = frac * circ;
        const color = series[0].itemColors?.[i] || sanitizeColor(null, i);
        // Office importers can ignore dash offsets on circles and overlap all the
        // slices. Use two arcs per slice so even a full 360° ring is unambiguous.
        const inset = Math.min(gap / 2, rawDash / 4);
        const point = (length: number) => {
          const angle = length / r - Math.PI / 2;
          return `${cx + Math.cos(angle) * r} ${cy + Math.sin(angle) * r}`;
        };
        const arc = `A ${r} ${r} 0 0 1`;
        const seg = svgEl('path', {
          d: `M ${point(offset + inset)} ${arc} ${point(offset + rawDash / 2)} ${arc} ${point(offset + rawDash - inset)}`,
          fill: 'none', stroke: color, 'stroke-width': strokeW,
          class: 'cui-donut-seg', tabindex: '0',
        });
        const pct = `${(frac * 100).toFixed(0)}%`;
        seg.addEventListener('pointerenter', () => setActive(i));
        seg.addEventListener('focus', () => setActive(i));
        seg.addEventListener('pointerleave', () => setActive(-1));
        seg.addEventListener('blur', () => setActive(-1));
        svg.appendChild(seg);
        segEls.push(seg);
        offset += rawDash;

        const row = el('div', 'cui-legend-row');
        const dot = el('span', 'cui-swatch');
        dot.style.background = color;
        row.append(
          dot,
          el('span', 'cui-legend-name', labels[i]),
          el('span', 'cui-legend-val', fmt(v)),
          el('span', 'cui-legend-pct', pct),
        );
        row.addEventListener('pointerenter', () => setActive(i));
        row.addEventListener('pointerleave', () => setActive(-1));
        legend.appendChild(row);
        rowEls.push(row);
      });
      svg.append(centerVal, centerSub);
      box.append(svg, legend);
      wrap.append(box);
      return wrap;
    }

    if (variant === 'hbar') {
      const multi = series.length > 1;
      const allVals = series.flatMap((s) => s.values);
      const maxVal = Math.max(1e-9, ...allVals.map((v) => Math.abs(v)));
      let peakIdx = spec.highlightIndex;
      if (peakIdx === null || peakIdx < 0 || peakIdx >= labels.length) {
        peakIdx = labels.reduce((best, _, idx) => {
          const sum = series.reduce((a, s) => a + Math.abs(s.values[idx] ?? 0), 0);
          const bestSum = series.reduce((a, s) => a + Math.abs(s.values[best] ?? 0), 0);
          return sum > bestSum ? idx : best;
        }, 0);
      }
      const list = el('div', `cui-hbar-list${multi ? ' is-multi' : ''}`);
      labels.forEach((lbl, i) => {
        const isSpot = i === peakIdx;
        if (multi) {
          const row = el('div', `cui-hbar-pair${isSpot ? ' is-spotlight' : ''}`);
          row.appendChild(el('span', 'cui-hbar-label', lbl));
          const bars = el('div', 'cui-hbar-pair-bars');
          series.forEach((s) => {
            const v = s.values[i] ?? 0;
            const barRow = el('div', 'cui-hbar-bar-row');
            const track = el('div', 'cui-hbar-track');
            const fill = el('div', 'cui-hbar-fill');
            fill.style.width = `${Math.max(2, (Math.abs(v) / maxVal) * 100).toFixed(1)}%`;
            fill.style.background = s.itemColors?.[i] || s.color;
            track.appendChild(fill);
            barRow.append(track, el('span', 'cui-hbar-val', fmt(v)));
            bars.appendChild(barRow);
          });
          row.appendChild(bars);
          list.appendChild(row);
        } else {
          const v = series[0].values[i] ?? 0;
          const row = el('div', `cui-hbar-row${isSpot ? ' is-spotlight' : ''}`);
          const head = el('div', 'cui-hbar-head');
          head.append(el('span', 'cui-hbar-label', lbl), el('span', 'cui-hbar-val', fmt(v)));
          const track = el('div', 'cui-hbar-track');
          const fill = el('div', 'cui-hbar-fill');
          fill.style.width = `${Math.max(2, (Math.abs(v) / maxVal) * 100).toFixed(1)}%`;
          fill.style.background = series[0].itemColors?.[i] || (isSpot ? series[0].color : 'var(--cui-bar-muted, #6a7280)');
          track.appendChild(fill);
          row.append(head, track);
          list.appendChild(row);
        }
      });
      wrap.appendChild(list);
      if (multi) {
        const legend = el('div', 'cui-legend-inline cui-legend-centered');
        for (const s of series) {
          const item = el('span', 'cui-legend-chip');
          const sw = el('span', 'cui-swatch');
          sw.style.background = s.color;
          item.append(sw, el('span', 'cui-legend-series-name', s.name));
          legend.appendChild(item);
        }
        wrap.appendChild(legend);
      }
      return wrap;
    }

    if (variant === 'dumbbell') {
      const rows = spec.dumbbellRows || [];
      const legend = el('div', 'cui-dumbbell-legend');
      const beforeItem = el('span', 'cui-dumbbell-leg-item');
      beforeItem.append(el('span', 'cui-dumbbell-dot is-before'), document.createTextNode(spec.beforeLegend || 'Before'));
      const afterItem = el('span', 'cui-dumbbell-leg-item');
      afterItem.append(el('span', 'cui-dumbbell-dot is-after'), document.createTextNode(spec.afterLegend || 'After'));
      legend.append(beforeItem, afterItem);

      const allNums = rows.flatMap((r) => [r.before, r.after]);
      const globalMax = Math.max(1e-9, ...allNums.map((v) => Math.abs(v)));
      const globalMin = Math.min(0, ...allNums);
      const list = el('div', 'cui-dumbbell-list');
      rows.forEach((r) => {
        const rowFmt = (v) => formatNumber(v, { decimals: r.decimals, prefix: r.prefix, unit: r.unit });
        const bText = r.beforeLabel || rowFmt(r.before);
        const aText = r.afterLabel || rowFmt(r.after);
        let deltaText = r.delta;
        if (!deltaText && r.before !== 0) {
          const ratio = r.after / r.before;
          if (ratio >= 2.5) deltaText = `${Math.round(ratio)}×`;
          else {
            const pct = Math.round(((r.after - r.before) / Math.abs(r.before)) * 100);
            deltaText = `${pct > 0 ? '+' : ''}${pct}%`;
          }
        }
        const rowEl = el('div', 'cui-dumbbell-row');
        rowEl.appendChild(el('div', 'cui-dumbbell-label', r.label));

        const lo = spec.sharedScale ? globalMin : Math.min(0, r.before, r.after);
        const hi = spec.sharedScale ? globalMax : Math.max(1e-9, r.before, r.after) * 1.12;
        const span = Math.max(1e-9, hi - lo);
        const TW = 270;
        const TH = 28;
        const railL = 56;
        const railR = TW - 56;
        const railW = railR - railL;
        const mapX = (v) => railL + Math.max(0, Math.min(1, (v - lo) / span)) * railW;
        const bx = mapX(r.before);
        const ax = mapX(r.after);
        const cy = TH / 2;
        const accent = r.color || (r.positive ? 'var(--cui-blue, #2f81f7)' : 'var(--cui-coral, #dd6b6b)');

        const svg = svgEl('svg', { viewBox: `0 0 ${TW} ${TH}`, class: 'cui-dumbbell-svg', 'aria-hidden': 'true' });
        svg.appendChild(svgEl('line', { x1: railL, y1: cy, x2: railR, y2: cy, class: 'cui-dumbbell-rail' }));
        svg.appendChild(svgEl('line', { x1: bx.toFixed(1), y1: cy, x2: ax.toFixed(1), y2: cy, stroke: accent, 'stroke-width': 2.2, 'stroke-linecap': 'round' }));
        svg.appendChild(svgEl('circle', { cx: bx.toFixed(1), cy, r: 4, class: 'cui-dumbbell-before-node' }));
        svg.appendChild(svgEl('circle', { cx: ax.toFixed(1), cy, r: 4.5, fill: accent }));

        // Place before/after value labels cleanly on outer sides of the two dots so they never collide
        const beforeIsLeft = bx <= ax;
        const bLblX = beforeIsLeft ? Math.max(2, bx - 9) : Math.min(TW - 2, bx + 9);
        const aLblX = beforeIsLeft ? Math.min(TW - 2, ax + 9) : Math.max(2, ax - 9);
        const bLbl = svgEl('text', {
          x: bLblX.toFixed(1),
          y: (cy + 3.6).toFixed(1),
          'text-anchor': beforeIsLeft ? 'end' : 'start',
          class: 'cui-dumbbell-val is-before',
        });
        bLbl.textContent = bText;
        const aLbl = svgEl('text', {
          x: aLblX.toFixed(1),
          y: (cy + 3.6).toFixed(1),
          'text-anchor': beforeIsLeft ? 'start' : 'end',
          class: 'cui-dumbbell-val is-after',
        });
        aLbl.textContent = aText;
        svg.append(bLbl, aLbl);
        rowEl.appendChild(svg);

        const pill = el('span', `cui-dumbbell-delta ${r.positive ? 'is-pos' : 'is-neg'}`, deltaText || '—');
        rowEl.appendChild(pill);
        list.appendChild(rowEl);
      });
      wrap.append(list, legend);
      return wrap;
    }

    if (variant === 'waterfall') {
      const steps = spec.waterfallSteps || [];
      let running = 0;
      const computed = steps.map((st) => {
        if (st.kind === 'baseline') {
          const val = st.value ?? 0;
          running = val;
          return { ...st, start: 0, end: val, displayVal: val };
        }
        if (st.kind === 'total') {
          const endVal = st.value !== null ? st.value : running;
          running = endVal;
          return { ...st, start: 0, end: endVal, displayVal: endVal };
        }
        const delta = st.value ?? 0;
        const start = running;
        const end = running + delta;
        running = end;
        return { ...st, start, end, displayVal: delta };
      });

      const W = 520;
      const H = 204;
      const pad = { top: 24, right: 12, bottom: 26, left: 12 };
      const plotW = W - pad.left - pad.right;
      const plotH = H - pad.top - pad.bottom;
      const allY = computed.flatMap((c) => [c.start, c.end, 0]);
      const rawMin = Math.min(0, ...allY);
      const rawMax = Math.max(0, ...allY);
      const spanY = Math.max(1e-6, rawMax - rawMin);
      const yMin = rawMin < 0 ? rawMin - spanY * 0.1 : 0;
      const yMax = rawMax + spanY * 0.14;
      const mapY = (v) => pad.top + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

      const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'cui-svg', role: 'img', 'aria-label': spec.title || 'Waterfall chart' });
      const zeroY = mapY(0);
      svg.appendChild(svgEl('line', { x1: pad.left, y1: zeroY.toFixed(1), x2: W - pad.right, y2: zeroY.toFixed(1), class: 'cui-axis-zero' }));

      const n = computed.length;
      const stepX = plotW / Math.max(1, n);
      const barW = Math.max(18, Math.min(48, stepX * 0.54));
      const barGroup = svgEl('g', { class: 'cui-bar-group' });
      const barEls = [];

      computed.forEach((c, i) => {
        const cx = pad.left + (i + 0.5) * stepX;
        const x = cx - barW / 2;
        const topVal = Math.max(c.start, c.end);
        const botVal = Math.min(c.start, c.end);
        const yTop = mapY(topVal);
        const yBot = mapY(botVal);
        const h = Math.max(3, yBot - yTop);

        let fill = c.color;
        if (!fill) {
          if (c.kind === 'baseline') fill = 'var(--cui-slate, #7d8592)';
          else if (c.kind === 'total') fill = 'var(--cui-blue, #2f81f7)';
          else fill = c.displayVal >= 0 ? 'var(--cui-sage-pos, #569e7d)' : 'var(--cui-coral, #dd6b6b)';
        }

        if (i > 0) {
          const prevXRight = pad.left + (i - 0.5) * stepX + barW / 2;
          const connY = mapY(c.kind === 'total' ? c.end : c.start);
          svg.appendChild(svgEl('line', {
            x1: (prevXRight + 2).toFixed(1),
            y1: connY.toFixed(1),
            x2: (x - 2).toFixed(1),
            y2: connY.toFixed(1),
            class: 'cui-wf-conn',
          }));
        }

        const bar = svgEl('rect', {
          x: x.toFixed(1), y: yTop.toFixed(1), width: barW.toFixed(1), height: h.toFixed(1),
          rx: Math.min(barW, h) / 2, fill, class: 'cui-bar', tabindex: '0',
        });

        const valStr = c.kind === 'delta'
          ? `${c.displayVal >= 0 ? '+' : '−'}${formatNumber(Math.abs(c.displayVal), { decimals: decimals ?? 1, prefix })}`
          : fmt(c.displayVal);
        const valCls = c.kind === 'total'
          ? 'cui-bar-val is-emphasis'
          : (c.kind === 'delta' ? (c.displayVal >= 0 ? 'cui-bar-val is-pos' : 'cui-bar-val is-neg') : 'cui-bar-val');
        const valLbl = svgEl('text', { x: cx.toFixed(1), y: Math.max(12, yTop - 6).toFixed(1), 'text-anchor': 'middle', class: valCls });
        valLbl.textContent = valStr;
        svg.appendChild(valLbl);

        const xLbl = svgEl('text', { x: cx.toFixed(1), y: H - 6, 'text-anchor': 'middle', class: c.kind === 'total' ? 'cui-axis-label is-emphasis' : 'cui-axis-label' });
        xLbl.textContent = c.label.length > 10 ? `${c.label.slice(0, 9)}…` : c.label;
        svg.appendChild(xLbl);

        const activate = () => {
          barGroup.classList.add('has-active');
          barEls.forEach((b) => b.classList.toggle('is-active', b === bar));
          readout.textContent = `${c.label}: ${valStr}${c.kind === 'delta' ? ` → ${fmt(c.end)}` : ''}`;
        };
        const clear = () => {
          barGroup.classList.remove('has-active');
          bar.classList.remove('is-active');
          readout.textContent = '';
        };
        bar.addEventListener('pointerenter', activate);
        bar.addEventListener('focus', activate);
        bar.addEventListener('pointerleave', clear);
        bar.addEventListener('blur', clear);
        barGroup.appendChild(bar);
        barEls.push(bar);
      });
      svg.appendChild(barGroup);
      wrap.append(svg, readout);
      return wrap;
    }

    if (variant === 'stacked') {
      const n = labels.length;
      const totals = labels.map((_, i) => series.reduce((sum, s) => sum + Math.max(0, s.values[i] ?? 0), 0));
      const maxTotal = Math.max(1e-9, ...totals);
      const hasForecast = spec.forecastFrom !== null && spec.forecastFrom < n;
      const W = 520;
      const H = 204;
      const pad = { top: hasForecast ? 34 : 24, right: 12, bottom: 26, left: 12 };
      const plotW = W - pad.left - pad.right;
      const plotH = H - pad.top - pad.bottom;
      const yMax = maxTotal * (hasForecast ? 1.24 : 1.15);
      const mapY = (v) => pad.top + plotH - (v / yMax) * plotH;

      const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'cui-svg', role: 'img', 'aria-label': spec.title || 'Stacked chart' });
      const stepX = plotW / Math.max(1, n);
      const barW = Math.min(32, stepX * 0.54);

      if (hasForecast) {
        const hatchId = nextUid('hatch');
        const defs = svgEl('defs');
        const pat = svgEl('pattern', { id: hatchId, width: 7, height: 7, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
        pat.appendChild(svgEl('line', { x1: 0, y1: 0, x2: 0, y2: 7, class: 'cui-hatch-line' }));
        defs.appendChild(pat);
        svg.appendChild(defs);
        const fx = pad.left + spec.forecastFrom * stepX;
        const fw = W - pad.right - fx;
        svg.appendChild(svgEl('rect', { x: fx.toFixed(1), y: '2', width: fw.toFixed(1), height: (pad.top + plotH - 2).toFixed(1), rx: 8, fill: `url(#${hatchId})`, class: 'cui-forecast-zone' }));
        const estLbl = svgEl('text', { x: (W - pad.right - 8).toFixed(1), y: '15.5', 'text-anchor': 'end', class: 'cui-forecast-label' });
        estLbl.textContent = 'EST.';
        svg.appendChild(estLbl);
      }

      svg.appendChild(svgEl('line', { x1: pad.left, y1: (pad.top + plotH).toFixed(1), x2: W - pad.right, y2: (pad.top + plotH).toFixed(1), class: 'cui-axis-zero' }));

      const barGroup = svgEl('g', { class: 'cui-bar-group' });
      const colEls = [];
      const clips = svgEl('defs');
      svg.appendChild(clips);
      const lastIdx = n - 1;

      for (let i = 0; i < n; i += 1) {
        const cx = pad.left + (i + 0.5) * stepX;
        const x = cx - barW / 2;
        // A single silhouette preserves the relative heights even for very small segments.
        const topY = mapY(totals[i]);
        const height = mapY(0) - topY;
        const id = nextUid('stack');
        const clip = svgEl('clipPath', { id });
        clip.appendChild(svgEl('rect', { x, y: topY, width: barW, height, rx: Math.min(barW, height) / 2 }));
        clips.appendChild(clip);
        const colG = svgEl('g', { class: 'cui-bar', tabindex: '0', 'clip-path': `url(#${id})` });
        let acc = 0;
        const parts = [];
        series.forEach((s) => {
          const v = Math.max(0, s.values[i] ?? 0);
          if (v <= 0) return;
          const y = mapY(acc + v);
          colG.appendChild(svgEl('rect', { x, y, width: barW, height: mapY(acc) - y, fill: s.color }));
          parts.push(`${s.name} ${fmt(v)}`);
          acc += v;
        });

        const totLbl = svgEl('text', {
          x: cx.toFixed(1),
          y: Math.max(12, topY - 7).toFixed(1),
          'text-anchor': 'middle',
          class: i === lastIdx ? 'cui-bar-val is-emphasis' : 'cui-bar-val',
        });
        totLbl.textContent = fmt(totals[i]);
        svg.appendChild(totLbl);

        const xLbl = svgEl('text', { x: cx.toFixed(1), y: H - 6, 'text-anchor': 'middle', class: i === lastIdx ? 'cui-axis-label is-emphasis' : 'cui-axis-label' });
        xLbl.textContent = labels[i].length > 10 ? `${labels[i].slice(0, 9)}…` : labels[i];
        svg.appendChild(xLbl);

        const activate = () => {
          barGroup.classList.add('has-active');
          colEls.forEach((c) => c.classList.toggle('is-active', c === colG));
          readout.textContent = `${labels[i]} (${fmt(totals[i])}) · ${parts.join(' · ')}`;
        };
        const clear = () => {
          barGroup.classList.remove('has-active');
          colG.classList.remove('is-active');
          readout.textContent = '';
        };
        colG.addEventListener('pointerenter', activate);
        colG.addEventListener('focus', activate);
        colG.addEventListener('pointerleave', clear);
        colG.addEventListener('blur', clear);
        barGroup.appendChild(colG);
        colEls.push(colG);
      }
      svg.appendChild(barGroup);
      wrap.appendChild(svg);

      const splitItems = spec.breakdown && spec.breakdown.length
        ? spec.breakdown
        : series.map((s) => ({
          label: s.name,
          value: Math.max(0, s.values[lastIdx] ?? 0),
          valueLabel: fmt(s.values[lastIdx] ?? 0),
          color: s.color,
        }));
      const splitStrip = renderBreakdownStrip(splitItems, fmt);
      if (splitStrip) wrap.appendChild(splitStrip);
      wrap.appendChild(readout);
      return wrap;
    }

    const isSingleSpotlightBar = variant === 'bar' && series.length === 1;
    const W = 520;
    const H = isSingleSpotlightBar ? 196 : 208;
    const hasAnnotations = (variant === 'line' || variant === 'area') && Array.isArray(spec.annotations) && spec.annotations.length > 0;
    const pad = {
      top: hasAnnotations ? 26 : (isSingleSpotlightBar ? 20 : 14),
      right: isSingleSpotlightBar ? 10 : 48,
      bottom: 26,
      left: isSingleSpotlightBar ? 10 : 8,
    };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;
    const allVals = series.flatMap((s) => s.values);
    if (spec.target) allVals.push(spec.target.value);
    const rawMin = variant === 'bar' ? Math.min(0, ...allVals) : Math.min(...allVals);
    const rawMax = Math.max(0, ...allVals);
    const ticks = niceTicks(rawMin, rawMax, 4);
    const yMin = ticks[0];
    const yMax = ticks[ticks.length - 1] === yMin ? yMin + 1 : ticks[ticks.length - 1];
    const mapY = (v) => pad.top + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'cui-svg', role: 'img', 'aria-label': spec.title || 'Chart' });
    const defs = svgEl('defs');
    const seriesGrads = series.map((s, si) => {
      const id = nextUid(`sg${si}`);
      const g = svgEl('linearGradient', { id, x1: '0', y1: '0', x2: '0', y2: '1' });
      g.appendChild(svgEl('stop', { offset: '0%', 'stop-color': s.color, 'stop-opacity': variant === 'bar' ? '0.96' : '0.24' }));
      g.appendChild(svgEl('stop', { offset: '100%', 'stop-color': s.color, 'stop-opacity': variant === 'bar' ? '0.78' : '0' }));
      defs.appendChild(g);
      return id;
    });
    svg.appendChild(defs);

    const yTickDec = decimals ?? (ticks.some((v) => Math.abs(v - Math.round(v)) > 1e-6) ? 1 : 0);
    if (!isSingleSpotlightBar) {
      for (const t of ticks) {
        const y = mapY(t);
        svg.appendChild(svgEl('line', {
          x1: pad.left,
          y1: y.toFixed(1),
          x2: W - pad.right,
          y2: y.toFixed(1),
          class: t === 0 ? 'cui-axis-zero' : 'cui-grid-line cui-grid-dotted',
        }));
        const lbl = svgEl('text', { x: W - pad.right + 13, y: (y + 3.5).toFixed(1), 'text-anchor': 'start', class: 'cui-axis-label' });
        lbl.textContent = formatNumber(t, { decimals: yTickDec, prefix });
        svg.appendChild(lbl);
      }
    }

    const n = labels.length;
    const stepX = plotW / Math.max(1, variant === 'bar' ? n : Math.max(1, n - 1));
    const labelStride = Math.max(1, Math.ceil(n / 8));
    let spotlightIdx = spec.highlightIndex;
    if (isSingleSpotlightBar && (spotlightIdx === null || spotlightIdx < 0 || spotlightIdx >= n)) {
      spotlightIdx = series[0].values.reduce((best, v, idx) => (v > series[0].values[best] ? idx : best), 0);
    }

    for (let i = 0; i < n; i += labelStride) {
      const x = variant === 'bar' ? pad.left + (i + 0.5) * stepX : pad.left + (n === 1 ? plotW / 2 : i * stepX);
      const isEmph = isSingleSpotlightBar && i === spotlightIdx;
      const anchor = variant === 'bar' || n === 1 ? 'middle' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle';
      const lbl = svgEl('text', { x: x.toFixed(1), y: H - 6, 'text-anchor': anchor, class: isEmph ? 'cui-axis-label is-emphasis' : 'cui-axis-label' });
      lbl.textContent = labels[i].length > 12 ? `${labels[i].slice(0, 11)}…` : labels[i];
      svg.appendChild(lbl);
    }

    if (variant === 'bar') {
      const zeroY = mapY(0);
      const barGroup = svgEl('g', { class: 'cui-bar-group' });
      const barEls = [];

      if (isSingleSpotlightBar) {
        const s = series[0];
        const capW = Math.max(10, Math.min(28, stepX * 0.44));
        const hasNegative = s.values.some((v) => v < 0);
        const trackTop = pad.top;
        const trackH = plotH;
        s.values.forEach((v, i) => {
          const cx = pad.left + (i + 0.5) * stepX;
          const x = cx - capW / 2;
          const isSpot = i === spotlightIdx;
          if (!hasNegative) {
            svg.appendChild(svgEl('rect', {
              x: x.toFixed(1),
              y: trackTop.toFixed(1),
              width: capW.toFixed(1),
              height: trackH.toFixed(1),
              rx: (capW / 2).toFixed(1),
              class: 'cui-bar-track',
            }));
          }
          const y = mapY(Math.max(0, v));
          const h = Math.max(capW * 0.7, Math.abs(mapY(v) - zeroY));
          const clampedY = v >= 0 ? Math.min(zeroY - h, y) : zeroY;
          const fill = s.itemColors?.[i] || (isSpot ? s.color : 'var(--cui-bar-muted, #3b404c)');
          const bar = svgEl('rect', {
            x: x.toFixed(1),
            y: clampedY.toFixed(1),
            width: capW.toFixed(1),
            height: h.toFixed(1),
            rx: (capW / 2).toFixed(1),
            fill,
            class: `cui-bar${isSpot ? ' is-spotlight' : ''}`,
            tabindex: '0',
          });
          if (n <= 10 && (isSpot || !spec.headline)) {
            const vLbl = svgEl('text', {
              x: cx.toFixed(1),
              y: Math.max(12, clampedY - 6).toFixed(1),
              'text-anchor': 'middle',
              class: isSpot ? 'cui-bar-val is-emphasis' : 'cui-bar-val',
            });
            vLbl.textContent = fmt(v);
            svg.appendChild(vLbl);
          }
          const activate = () => {
            barGroup.classList.add('has-active');
            barEls.forEach((elBar) => elBar.classList.toggle('is-active', elBar === bar));
            readout.textContent = `${labels[i]} — ${fmt(v)}`;
          };
          const clear = () => {
            barGroup.classList.remove('has-active');
            bar.classList.remove('is-active');
            readout.textContent = '';
          };
          bar.addEventListener('pointerenter', activate);
          bar.addEventListener('focus', activate);
          bar.addEventListener('pointerleave', clear);
          bar.addEventListener('blur', clear);
          barGroup.appendChild(bar);
          barEls.push(bar);
        });
      } else {
        const groupW = Math.min(stepX * 0.64, series.length * 34 + (series.length - 1) * 4);
        const barGap = series.length > 1 ? 3.5 : 0;
        const barW = Math.max(6, (groupW - barGap * (series.length - 1)) / series.length);
        series.forEach((s, si) => {
          s.values.forEach((v, i) => {
            const x = pad.left + (i + 0.5) * stepX - groupW / 2 + si * (barW + barGap);
            const y = mapY(Math.max(0, v));
            const h = Math.max(2, Math.abs(mapY(v) - zeroY));
            const bar = svgEl('rect', {
              x, y: v >= 0 ? y : zeroY, width: barW, height: h, rx: Math.min(barW, h) / 2,
              fill: s.itemColors?.[i] || s.color,
              class: 'cui-bar',
              tabindex: '0',
            });
            const activate = () => {
              barGroup.classList.add('has-active');
              barEls.forEach((elBar) => elBar.classList.toggle('is-active', elBar === bar));
              readout.textContent = `${labels[i]} · ${s.name} — ${fmt(v)}`;
            };
            const clear = () => {
              barGroup.classList.remove('has-active');
              bar.classList.remove('is-active');
              readout.textContent = '';
            };
            bar.addEventListener('pointerenter', activate);
            bar.addEventListener('focus', activate);
            bar.addEventListener('pointerleave', clear);
            bar.addEventListener('blur', clear);
            barGroup.appendChild(bar);
            barEls.push(bar);
          });
        });
      }
      svg.appendChild(barGroup);
    } else {
      const zeroY = mapY(Math.max(yMin, 0));

      if (spec.target) {
        const ty = mapY(spec.target.value);
        svg.appendChild(svgEl('line', {
          x1: pad.left,
          y1: ty.toFixed(1),
          x2: W - pad.right,
          y2: ty.toFixed(1),
          stroke: spec.target.color,
          'stroke-width': 1.25,
          'stroke-dasharray': '4 3.5',
          opacity: '0.85',
        }));
        if (spec.target.label) {
          const lastVal = series[0]?.values?.[series[0].values.length - 1];
          const nearEnd = Number.isFinite(lastVal) && Math.abs(mapY(lastVal) - ty) < 18;
          const tLbl = svgEl('text', {
            x: (W - pad.right - (nearEnd ? 12 : 4)).toFixed(1),
            y: (ty - 7).toFixed(1),
            'text-anchor': 'end',
            fill: spec.target.color,
            class: 'cui-target-label',
          });
          tLbl.textContent = spec.target.label;
          svg.appendChild(tLbl);
        }
      }

      series.forEach((s, si) => {
        const pts = s.values.map((v, i) => ({
          x: pad.left + (n === 1 ? plotW / 2 : i * stepX),
          y: mapY(v),
          v,
          i,
        }));
        const d = smoothSplinePath(pts);
        if ((variant === 'area' || series.length === 1) && pts.length >= 2) {
          const areaD = `${d} L ${pts[pts.length - 1].x.toFixed(1)} ${zeroY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${zeroY.toFixed(1)} Z`;
          svg.appendChild(svgEl('path', { d: areaD, fill: `url(#${seriesGrads[si]})`, class: 'cui-area-grad' }));
        }
        svg.appendChild(svgEl('path', {
          d,
          fill: 'none',
          stroke: s.color,
          'stroke-width': si === 0 ? 2.4 : 1.9,
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }));

        if (si === 0 && Array.isArray(spec.annotations) && spec.annotations.length) {
          for (const ann of spec.annotations) {
            const pt = pts[ann.index];
            if (!pt) continue;
            const annColor = ann.color || s.color;
            svg.appendChild(svgEl('line', {
              x1: pt.x.toFixed(1),
              y1: (pad.top - 4).toFixed(1),
              x2: pt.x.toFixed(1),
              y2: (pt.y - 5).toFixed(1),
              class: 'cui-ann-line',
            }));
            svg.appendChild(svgEl('circle', { cx: pt.x.toFixed(1), cy: pt.y.toFixed(1), r: 3.4, fill: annColor, class: 'cui-pt-ring' }));
            const nearRight = pt.x > pad.left + plotW * 0.68;
            const dotX = nearRight ? pt.x - 4 : pt.x + 5;
            const txtX = nearRight ? pt.x - 10 : pt.x + 11;
            svg.appendChild(svgEl('circle', { cx: dotX.toFixed(1), cy: (pad.top - 12).toFixed(1), r: 2.6, fill: annColor }));
            const aLbl = svgEl('text', {
              x: txtX.toFixed(1),
              y: (pad.top - 8.5).toFixed(1),
              'text-anchor': nearRight ? 'end' : 'start',
              class: 'cui-ann-label',
            });
            aLbl.textContent = ann.label;
            svg.appendChild(aLbl);
          }
        }

        const focusIdx = spec.highlightIndex !== null && spec.highlightIndex >= 0 && spec.highlightIndex < pts.length
          ? spec.highlightIndex
          : pts.length - 1;
        const focusPt = pts[focusIdx];
        if (focusPt) {
          if (si === 0) {
            svg.appendChild(svgEl('circle', { cx: focusPt.x.toFixed(1), cy: focusPt.y.toFixed(1), r: 9.5, fill: s.color, opacity: '0.18', class: 'cui-pt-halo' }));
            svg.appendChild(svgEl('circle', { cx: focusPt.x.toFixed(1), cy: focusPt.y.toFixed(1), r: 4.4, fill: s.color, class: 'cui-pt-ring' }));
            svg.appendChild(svgEl('circle', { cx: focusPt.x.toFixed(1), cy: focusPt.y.toFixed(1), r: 2, class: 'cui-pt-core' }));
          } else {
            svg.appendChild(svgEl('circle', { cx: focusPt.x.toFixed(1), cy: focusPt.y.toFixed(1), r: 3.4, fill: s.color, class: 'cui-pt-ring' }));
          }
        }

        for (const p of pts) {
          const hit = svgEl('circle', { cx: p.x.toFixed(1), cy: p.y.toFixed(1), r: 9, fill: 'transparent', class: 'cui-pt-hit', tabindex: '0' });
          const hoverDot = svgEl('circle', { cx: p.x.toFixed(1), cy: p.y.toFixed(1), r: 3.8, fill: s.color, class: 'cui-pt-hover', visibility: 'hidden' });
          const show = () => {
            hoverDot.setAttribute('visibility', 'visible');
            readout.textContent = `${labels[p.i]}${series.length > 1 ? ` · ${s.name}` : ''} — ${fmt(p.v)}`;
          };
          const clear = () => {
            hoverDot.setAttribute('visibility', 'hidden');
            readout.textContent = '';
          };
          hit.addEventListener('pointerenter', show);
          hit.addEventListener('focus', show);
          hit.addEventListener('pointerleave', clear);
          hit.addEventListener('blur', clear);
          svg.append(hoverDot, hit);
        }
      });
    }

      if (series.length > 1) {
      const metaRow = el('div', 'cui-chart-meta');
      const legend = el('div', 'cui-legend-inline cui-legend-centered');
      for (const s of series) {
        const item = el('span', 'cui-legend-chip');
        const sw = el('span', 'cui-swatch');
        sw.style.background = s.color;
        const lastVal = s.values[s.values.length - 1];
        item.append(sw, el('span', 'cui-legend-series-name', s.name));
        if ((variant === 'line' || variant === 'area') && Number.isFinite(lastVal)) {
          item.appendChild(el('span', 'cui-legend-series-val', fmt(lastVal)));
        }
        legend.appendChild(item);
      }
      metaRow.append(legend, readout);
      wrap.append(svg, metaRow);
    } else {
      wrap.append(svg);
      if (spec.breakdown && spec.breakdown.length) {
        const strip = renderBreakdownStrip(spec.breakdown, null);
        if (strip) wrap.appendChild(strip);
      }
      wrap.appendChild(readout);
    }
    return wrap;
  }

  function renderPlot(spec, { streaming = false, store = null, emitState = null } = {}) {
    const { compiled, xMin, xMax, hasCustomRange, params } = spec;

    const numericStore = store || createNumericStore();
    for (const p of params) numericStore.seed(p.name, p.value);
    const paramInputs = new Map();

    const wrap = el('div', 'cui-plot-wrap');
    const W = 520; const H = 208;
    const pad = { top: 12, right: 44, bottom: 26, left: 10 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'cui-svg cui-plot-svg', role: 'img', 'aria-label': spec.title || 'Math plot' });
    const readout = el('div', 'cui-readout');
    const SAMPLES = 200;

    let currentYMin = -1;
    let currentYMax = 1;
    let crosshair = null;
    let trackerDots = [];

    function paint() {
      svg.replaceChildren();
      const vars = numericStore.get();
      const sampled = compiled.map((c) => {
        const pts = [];
        for (let i = 0; i <= SAMPLES; i += 1) {
          const x = xMin + (i / SAMPLES) * (xMax - xMin);
          const y = c.evalFn({ ...vars, x });
          pts.push({ x, y: Number.isFinite(y) && Math.abs(y) < 1e9 ? y : NaN });
        }
        return { ...c, pts };
      });

      let yMin; let yMax;
      if (hasCustomRange) {
        yMin = Number(spec.range[0]);
        yMax = Number(spec.range[1]);
      } else {
        const ys = sampled.flatMap((s) => s.pts.map((p) => p.y)).filter(Number.isFinite).sort((a, b) => a - b);
        if (!ys.length) { yMin = -1; yMax = 1; }
        else {
          const lo = ys[Math.floor(ys.length * 0.02)] ?? ys[0];
          const hi = ys[Math.min(ys.length - 1, Math.ceil(ys.length * 0.98))] ?? ys[ys.length - 1];
          const span = Math.max(1e-6, hi - lo);
          yMin = lo - span * 0.1;
          yMax = hi + span * 0.1;
        }
      }
      const yTicks = niceTicks(yMin, yMax, 4);
      currentYMin = yTicks[0];
      currentYMax = yTicks[yTicks.length - 1] === currentYMin ? currentYMin + 1 : yTicks[yTicks.length - 1];
      const xTicks = niceTicks(xMin, xMax, 5);

      const mapX = (x) => pad.left + ((x - xMin) / (xMax - xMin)) * plotW;
      const mapY = (y) => pad.top + plotH - ((y - currentYMin) / (currentYMax - currentYMin)) * plotH;

      const yDec = yTicks.some((v) => Math.abs(v - Math.round(v)) > 1e-6) ? 1 : 0;
      const xDec = xTicks.some((v) => Math.abs(v - Math.round(v)) > 1e-6) ? 1 : 0;
      for (const yt of yTicks) {
        const y = mapY(yt);
        if (y < pad.top - 2 || y > pad.top + plotH + 2) continue;
        svg.appendChild(svgEl('line', { x1: pad.left, y1: y.toFixed(1), x2: W - pad.right, y2: y.toFixed(1), class: yt === 0 ? 'cui-axis-zero' : 'cui-grid-line cui-grid-dotted' }));
        const lbl = svgEl('text', { x: W - pad.right + 13, y: (y + 3.5).toFixed(1), 'text-anchor': 'start', class: 'cui-axis-label' });
        lbl.textContent = formatNumber(yt, { decimals: yDec });
        svg.appendChild(lbl);
      }
      for (const xt of xTicks) {
        if (xt < xMin - 1e-9 || xt > xMax + 1e-9) continue;
        const x = mapX(xt);
        svg.appendChild(svgEl('line', { x1: x.toFixed(1), y1: pad.top, x2: x.toFixed(1), y2: pad.top + plotH, class: xt === 0 ? 'cui-axis-zero' : 'cui-grid-line cui-grid-v' }));
        const lbl = svgEl('text', { x: x.toFixed(1), y: H - 6, 'text-anchor': 'middle', class: 'cui-axis-label' });
        lbl.textContent = formatNumber(xt, { decimals: xDec });
        svg.appendChild(lbl);
      }

      const clipId = nextUid('clip');
      const areaGradId = nextUid('pgrad');
      const defs = svgEl('defs');
      const clip = svgEl('clipPath', { id: clipId });
      clip.appendChild(svgEl('rect', { x: pad.left, y: pad.top, width: plotW, height: plotH }));
      defs.appendChild(clip);
      if (sampled[0]) {
        const grad = svgEl('linearGradient', { id: areaGradId, x1: '0', y1: '0', x2: '0', y2: '1' });
        grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': sampled[0].color, 'stop-opacity': '0.13' }));
        grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': sampled[0].color, 'stop-opacity': '0' }));
        defs.appendChild(grad);
      }
      svg.appendChild(defs);

      const curvesGroup = svgEl('g', { 'clip-path': `url(#${clipId})` });
      const ySpan = currentYMax - currentYMin;
      const zeroClampedY = Math.max(pad.top, Math.min(pad.top + plotH, mapY(0)));
      sampled.forEach((s, si) => {
        let d = '';
        let firstX = null;
        let lastX = null;
        let prevY = null;
        for (const p of s.pts) {
          if (!Number.isFinite(p.y) || (prevY !== null && Math.abs(p.y - prevY) > ySpan * 2.5)) {
            prevY = null;
            continue;
          }
          const px = mapX(p.x);
          const py = mapY(p.y);
          if (firstX === null) firstX = px;
          lastX = px;
          const cmd = prevY === null ? 'M' : 'L';
          d += `${cmd} ${px.toFixed(1)} ${py.toFixed(1)} `;
          prevY = p.y;
        }
        if (d) {
          if (si === 0 && firstX !== null && lastX !== null && !d.includes('M ', 2)) {
            const areaD = `${d.trim()} L ${lastX.toFixed(1)} ${zeroClampedY.toFixed(1)} L ${firstX.toFixed(1)} ${zeroClampedY.toFixed(1)} Z`;
            curvesGroup.appendChild(svgEl('path', { d: areaD, fill: `url(#${areaGradId})` }));
          }
          curvesGroup.appendChild(svgEl('path', { d: d.trim(), fill: 'none', stroke: s.color, 'stroke-width': si === 0 ? 2 : 1.65, 'stroke-dasharray': si > 0 && /envelope/i.test(s.label) ? '4 3' : undefined, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'cui-plot-curve' }));
        }
      });
      svg.appendChild(curvesGroup);

      crosshair = svgEl('line', { x1: pad.left, y1: pad.top, x2: pad.left, y2: pad.top + plotH, class: 'cui-crosshair', visibility: 'hidden' });
      svg.appendChild(crosshair);
      trackerDots = compiled.map((c) => {
        const dot = svgEl('circle', { cx: pad.left, cy: pad.top, r: 3.8, fill: c.color, class: 'cui-plot-dot', visibility: 'hidden' });
        svg.appendChild(dot);
        return dot;
      });
    }

    svg.addEventListener('pointermove', (e) => {
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return;
      const sx = ((e.clientX - rect.left) / rect.width) * W;
      if (sx < pad.left || sx > W - pad.right) return;
      const x = xMin + ((sx - pad.left) / plotW) * (xMax - xMin);
      if (crosshair) {
        crosshair.setAttribute('x1', sx.toFixed(1));
        crosshair.setAttribute('x2', sx.toFixed(1));
        crosshair.setAttribute('visibility', 'visible');
      }
      const vars = numericStore.get();
      const mapY = (y) => pad.top + plotH - ((y - currentYMin) / (currentYMax - currentYMin)) * plotH;
      const bits = compiled.map((c, idx) => {
        const y = c.evalFn({ ...vars, x });
        const dot = trackerDots[idx];
        if (dot && Number.isFinite(y) && y >= currentYMin && y <= currentYMax) {
          dot.setAttribute('cx', sx.toFixed(1));
          dot.setAttribute('cy', mapY(y).toFixed(1));
          dot.setAttribute('visibility', 'visible');
        } else if (dot) {
          dot.setAttribute('visibility', 'hidden');
        }
        return `${c.label} = ${formatNumber(y, { decimals: 3 })}`;
      });
      readout.textContent = `x = ${formatNumber(x, { decimals: 2 })} · ${bits.join(' · ')}`;
    });
    svg.addEventListener('pointerleave', () => {
      if (crosshair) crosshair.setAttribute('visibility', 'hidden');
      for (const dot of trackerDots) dot.setAttribute('visibility', 'hidden');
      readout.textContent = '';
    });

    const metaRow = el('div', 'cui-chart-meta');
    if (compiled.length > 1) {
      const legend = el('div', 'cui-legend-inline');
      for (const c of compiled) {
        const chip = el('span', 'cui-legend-chip');
        const sw = el('span', 'cui-swatch');
        sw.style.background = c.color;
        chip.append(sw, document.createTextNode(c.label));
        legend.appendChild(chip);
      }
      metaRow.appendChild(legend);
    }
    metaRow.appendChild(readout);
    wrap.append(metaRow, svg);

    if (params.length) {
      const controls = el('div', 'cui-controls');
      for (const p of params) {
        const currentVal = numericStore.read(p.name) ?? p.value;
        const row = el('label', 'cui-slider-row');
        const head = el('span', 'cui-slider-head');
        const valEl = el('span', 'cui-slider-val', formatNumber(currentVal, { unit: p.unit }));
        head.append(el('span', 'cui-slider-name', p.label), valEl);
        const input = document.createElement('input');
        input.type = 'range';
        input.className = 'cui-range';
        input.min = String(p.min);
        input.max = String(p.max);
        input.step = String(p.step);
        input.value = String(currentVal);
        setRangeFill(input, currentVal, p.min, p.max);
        input.dataset.param = p.name;
        if (streaming) input.disabled = true;
        input.addEventListener('input', () => {
          const v = Number(input.value);
          setRangeFill(input, v, p.min, p.max);
          valEl.textContent = formatNumber(v, { unit: p.unit });
          numericStore.set(p.name, v, input);
          if (!store) paint();
          if (emitState) {
            const values: Record<string, unknown> = {};
            const parts = [];
            for (const pr of params) {
              const cur = numericStore.read(pr.name) ?? pr.value;
              values[pr.name] = cur;
              parts.push(`${pr.name}=${formatNumber(cur, { unit: pr.unit })}`);
            }
            emitState(parts.join(', '), values);
          }
        });
        paramInputs.set(p.name, { input, valEl, unit: p.unit, min: p.min, max: p.max });
        row.append(head, input);
        controls.appendChild(row);
      }
      wrap.appendChild(controls);
    }

    if (store) {
      numericStore.subscribe((name, v, source) => {
        const ref = paramInputs.get(name);
        if (ref && source !== ref.input) {
          ref.input.value = String(v);
          setRangeFill(ref.input, v, ref.min, ref.max);
          ref.valEl.textContent = formatNumber(v, { unit: ref.unit });
        }
        paint();
      });
    }

    paint();
    return wrap;
  }

  function renderCalc(spec, { streaming = false, store = null, emitState = null } = {}) {
    const { inputs, outputs } = spec;

    const numericStore = store || createNumericStore();
    for (const inp of inputs) numericStore.seed(inp.name, inp.value);
    const inputRefs = new Map();

    const wrap = el('div', 'cui-calc-wrap');
    const outGrid = el('div', 'cui-calc-outputs');
    const outNodes = outputs.map((o) => {
      const box = el('div', `cui-calc-out${o.highlight ? ' is-primary' : ''}`);
      const valEl = el('div', 'cui-calc-out-val');
      box.append(el('div', 'cui-calc-out-label', o.label), valEl);
      outGrid.appendChild(box);
      return { ...o, valEl };
    });

    const recompute = () => {
      const vars = numericStore.get();
      for (const o of outNodes) {
        const v = o.evalFn(vars);
        o.valEl.textContent = formatNumber(v, { decimals: o.decimals, prefix: o.prefix, unit: o.unit });
      }
    };

    if (inputs.length) {
      const controls = el('div', 'cui-controls');
      for (const inp of inputs) {
        const currentVal = numericStore.read(inp.name) ?? inp.value;
        const row = el('label', 'cui-slider-row');
        const head = el('span', 'cui-slider-head');
        const valEl = el('span', 'cui-slider-val', formatNumber(currentVal, { prefix: inp.prefix, unit: inp.unit }));
        head.append(el('span', 'cui-slider-name', inp.label), valEl);
        const input = document.createElement('input');
        input.type = inp.kind === 'number' ? 'number' : 'range';
        input.className = inp.kind === 'number' ? 'cui-number-input' : 'cui-range';
        input.min = String(inp.min);
        input.max = String(inp.max);
        input.step = String(inp.step);
        input.value = String(currentVal);
        if (inp.kind !== 'number') setRangeFill(input, currentVal, inp.min, inp.max);
        input.dataset.input = inp.name;
        if (streaming) input.disabled = true;
        input.addEventListener('input', () => {
          const v = Number(input.value);
          if (!Number.isFinite(v)) return;
          if (inp.kind !== 'number') setRangeFill(input, v, inp.min, inp.max);
          valEl.textContent = formatNumber(v, { prefix: inp.prefix, unit: inp.unit });
          numericStore.set(inp.name, v, input);
          if (!store) recompute();
          if (emitState) {
            const values: Record<string, unknown> = {};
            const parts = [];
            for (const item of inputs) {
              const cur = numericStore.read(item.name) ?? item.value;
              values[item.name] = cur;
              parts.push(`${item.name}=${formatNumber(cur, { prefix: item.prefix, unit: item.unit })}`);
            }
            emitState(parts.join(', '), values);
          }
        });
        inputRefs.set(inp.name, { input, valEl, prefix: inp.prefix, unit: inp.unit, kind: inp.kind, min: inp.min, max: inp.max });
        row.append(head, input);
        controls.appendChild(row);
      }
      wrap.appendChild(controls);
    }

    if (store) {
      numericStore.subscribe((name, v, source) => {
        const ref = inputRefs.get(name);
        if (ref && source !== ref.input) {
          ref.input.value = String(v);
          if (ref.kind !== 'number') setRangeFill(ref.input, v, ref.min, ref.max);
          ref.valEl.textContent = formatNumber(v, { prefix: ref.prefix, unit: ref.unit });
        }
        recompute();
      });
    }

    recompute();
    wrap.appendChild(outGrid);
    return wrap;
  }

  function renderMetric(spec, { store = null } = {}) {
    const { items } = spec;
    const grid = el('div', 'cui-metric-grid');
    const dynamicVals = [];
    for (const item of items) {
      const card = el('div', 'cui-metric-item');
      card.appendChild(el('div', 'cui-metric-label', item.label));
      const valRow = el('div', 'cui-metric-val-row');
      const valEl = el('span', 'cui-metric-val', item.value);
      if (item.evalFn) {
        const compute = () => {
          const v = item.evalFn(store ? store.get() : {});
          valEl.textContent = Number.isFinite(v)
            ? formatNumber(v, { decimals: item.decimals, prefix: item.prefix, unit: item.unit })
            : (item.value || '—');
        };
        compute();
        dynamicVals.push(compute);
      }
      valRow.appendChild(valEl);
      if (item.delta) {
        valRow.appendChild(el('span', `cui-metric-delta is-${item.trend}`, item.delta));
      }
      card.appendChild(valRow);
      if (item.sparkline.length >= 2) {
        const nums = item.sparkline;
        const lo = Math.min(...nums);
        const hi = Math.max(...nums);
        const span = hi - lo || 1;
        const svg = svgEl('svg', { viewBox: '0 0 100 26', class: `cui-sparkline is-${item.trend}`, 'aria-hidden': 'true' });
        const gradId = nextUid('spk');
        const defs = svgEl('defs');
        const grad = svgEl('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' });
        grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': 'currentColor', 'stop-opacity': '0.18' }));
        grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': 'currentColor', 'stop-opacity': '0' }));
        defs.appendChild(grad);
        svg.appendChild(defs);
        const pts = nums.map((n, idx) => ({
          x: (idx / (nums.length - 1)) * 90 + 3,
          y: 21 - ((n - lo) / span) * 16,
        }));
        const d = smoothSplinePath(pts);
        const lastPt = pts[pts.length - 1];
        const areaD = `${d} L ${lastPt.x.toFixed(1)} 24 L ${pts[0].x.toFixed(1)} 24 Z`;
        svg.appendChild(svgEl('path', { d: areaD, fill: `url(#${gradId})` }));
        svg.appendChild(svgEl('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
        svg.appendChild(svgEl('circle', { cx: lastPt.x.toFixed(1), cy: lastPt.y.toFixed(1), r: 5, fill: 'currentColor', opacity: '0.18' }));
        svg.appendChild(svgEl('circle', { cx: lastPt.x.toFixed(1), cy: lastPt.y.toFixed(1), r: 2.4, fill: 'currentColor' }));
        card.appendChild(svg);
      }
      if (item.note) card.appendChild(el('div', 'cui-metric-note', item.note));
      grid.appendChild(card);
    }
    if (store && dynamicVals.length) {
      store.subscribe(() => { for (const fn of dynamicVals) fn(); });
    }
    return grid;
  }

  function compareSortKeys(a, b) {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.rank === 0 || a.rank === 1) return a.num - b.num;
    return a.str.localeCompare(b.str, undefined, { numeric: true, sensitivity: 'base' });
  }

  function renderFlowchart(spec, { streaming = false } = {}) {
    const wrap = el('div', 'cui-flow');
    const board = el('div', 'cui-flow-board');
    wrap.append(board);
    board.setAttribute('role', 'group');
    board.setAttribute('aria-label', spec.title || 'Flowchart');
    const nodes = spec.nodes.map(n => ({ ...n, rank: 0, visiting: false, visited: false }));
    const byId = new Map<string, any>(nodes.map(n => [n.id, n]));
    const edges = spec.edges.map(e => ({ ...e, source: byId.get(e.from), target: byId.get(e.to), points: [] }));

    const order = [];
    function visit(n) {
      if (n.visited) return;
      n.visiting = true;
      for (const e of edges) {
        if (e.source !== n) continue;
        if (e.target.visiting) e.back = true;
        else visit(e.target);
      }
      n.visiting = false;
      n.visited = true;
      order.push(n);
    }
    nodes.filter(n => !edges.some(e => e.target === n)).forEach(visit);
    nodes.forEach(visit);
    for (const n of order.reverse()) {
      for (const e of edges) {
        if (e.source === n && !e.back) e.target.rank = Math.max(e.target.rank, n.rank + 1);
      }
    }
    const returns = edges.filter(e => e.back);
    const gutter = returns.length ? 18 + returns.length * 18 : 0;
    if (returns.length) board.style.paddingBlock = '18px';
    board.style.paddingRight = gutter + 'px';
    const svg = svgEl('svg', { class: 'cui-flow-links', 'aria-hidden': 'true' });
    board.append(svg);
    const rows = Array.from({ length: Math.max(...nodes.map(n => n.rank)) + 1 }, (_, i) =>
      nodes.filter(n => n.rank === i));
    // Reserve a slot through each intermediate rank so long arrows never run through a node.
    for (const edge of edges) {
      let prev = edge.source;
      for (let r = prev.rank + 1; r < edge.target.rank; r++) {
        const slot = { element: el('span', 'cui-flow-slot') };
        rows[r].splice(rows[r - 1].indexOf(prev), 0, slot);
        edge.points.push(slot);
        prev = slot;
      }
    }
    const columns = Math.max(...rows.map(row => row.length));
    board.style.minWidth = (columns * 110 + gutter + 8) + 'px';
    let selected = null;
    function select(node) {
      selected = selected === node ? null : node;
      const active = new Set([selected]);
      for (const [from, to] of [['source', 'target'], ['target', 'source']]) {
        const seen = new Set([selected]);
        for (const step of seen) {
          for (const edge of edges) {
            if (edge[from] === step) {
              active.add(edge);
              active.add(edge[to]);
              if (!edge.back) seen.add(edge[to]);
            }
          }
        }
      }
      for (const item of [...nodes, ...edges]) {
        item.element.classList.toggle('is-muted', !!selected && !active.has(item));
        item.element.classList.toggle('is-traced', !!selected && active.has(item));
      }
      for (const n of nodes) n.element.setAttribute('aria-pressed', String(n === selected));
    }
    board.addEventListener('keydown', event => { if (event.key === 'Escape') select(null); });
    for (const [i, row] of rows.entries()) {
      const line = el('div', 'cui-flow-row');
      if (i && edges.some(e => e.target.rank === i && e.label && !e.back)) line.classList.add('has-label');
      board.append(line);
      for (const [j, n] of row.entries()) {
        if (n.element) { line.append(n.element); continue; }
        const incoming = edges.filter(e => e.target === n && !e.back);
        const outgoing = edges.filter(e => e.source === n);
        const end = !outgoing.length;
        const btn = el('button', 'cui-flow-node');
        btn.type = 'button';
        btn.disabled = streaming;
        btn.style.setProperty('--flow-tone', end ? 'var(--cui-sage-pos)' : n.decision ? 'var(--cui-amber)' : PALETTE[row.length === 1 ? 0 : [4, 1, 2, 5][j % 4]]);
        const title = el('span', 'cui-flow-title', n.label);
        const icon = n.decision ? 'M8 1.5 14.5 8 8 14.5 1.5 8Z' : end ? 'M3 8l3.5 3.5L13 5' :
          !incoming.length ? 'M5 2.5 13 8 5 13.5Z' : incoming.length > 1 ? 'M3 2v3l5 4 5-4V2M8 9v5' :
          'M3 8h10m-4-4 4 4-4 4';
        title.prepend(svgIcon([icon]));
        btn.append(title);
        if (n.detail) btn.append(el('span', 'cui-flow-detail', n.detail));
        btn.setAttribute('aria-pressed', 'false');
        const next = outgoing.map(e => [e.label, e.target.label].filter(Boolean).join(' → '));
        btn.setAttribute('aria-label', [n.label, n.detail, next.length && 'Next: ' + next.join(', ')].filter(Boolean).join('. '));
        btn.title = 'Highlight path through ' + n.label;
        btn.addEventListener('click', () => select(n));
        n.element = btn;
        line.append(btn);
      }
    }
    for (const e of edges) {
      e.element = svgEl('g');
      e.path = svgEl('path', { fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 });
      e.tip = svgEl('path', { fill: 'currentColor', d: 'M-4 -6L0 0L4 -6Z' });
      e.element.append(e.path, e.tip);
      if (e.label) {
        e.text = svgEl('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central' });
        e.text.textContent = e.label;
        e.element.append(e.text);
      }
      svg.append(e.element);
    }
    function draw() {
      if (!board.offsetWidth) return;
      const center = n => n.element.offsetLeft + n.element.offsetWidth / 2;
      const top = n => n.element.offsetTop;
      const bottom = n => top(n) + n.element.offsetHeight;
      for (const e of edges) {
        let x = center(e.source), y = bottom(e.source);
        let d = 'M' + x + ' ' + y;
        let tx, ty;
        if (e.back) {
          const right = board.clientWidth - 12 - returns.indexOf(e) * 18;
          x = center(e.target);
          const endY = top(e.target) - 12;
          d += ' v12 H' + right + ' V' + endY + ' H' + x;
          tx = right;
          ty = (y + endY) / 2;
          e.text?.setAttribute('transform', 'rotate(-90 ' + tx + ' ' + ty + ')');
        } else {
          for (const step of [...e.points, e.target]) {
            const dx = center(step) - x;
            const mid = Math.round((top(step) + y) / 2);
            const bend = Math.sign(dx) * Math.min(7, Math.abs(dx) / 2);
            if (dx) d += ' V' + (mid - 7) + ' q0 7 ' + bend + ' 7 h' + (dx - 2 * bend) + ' q' + bend + ' 0 ' + bend + ' 7';
            tx = (x + center(step)) / 2;
            ty = mid;
            x = center(step);
            y = bottom(step);
            if (step !== e.target) d += ' V' + y;
          }
        }
        const tipY = top(e.target) - 2;
        e.path.setAttribute('d', d + ' V' + (tipY - 4));
        e.tip.setAttribute('transform', 'translate(' + x + ' ' + tipY + ')');
        if (e.text) {
          e.text.setAttribute('x', tx);
          e.text.setAttribute('y', ty);
        }
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(board);
    nodes.forEach(n => observer.observe(n.element));
    return wrap;
  }

  function renderCompare(spec, { streaming = false } = {}) {
    const { cols, rows, sortable } = spec;

    const scroller = el('div', 'cui-table-scroll');
    const table = el('table', 'cui-compare-table');
    const thead = document.createElement('thead');
    const trHead = document.createElement('tr');
    const tbody = document.createElement('tbody');

    let sortCol = null;
    let sortDir = 'none';
    const headerButtons = [];

    function renderRows() {
      tbody.replaceChildren();
      const indexed = rows.map((r, idx) => ({ r, idx }));
      if (sortCol !== null && sortDir !== 'none') {
        const mult = sortDir === 'asc' ? 1 : -1;
        indexed.sort((a, b) => {
          const ka = parseCompareSortKey(sortCol === -1 ? a.r.feature : a.r.values[sortCol]);
          const kb = parseCompareSortKey(sortCol === -1 ? b.r.feature : b.r.values[sortCol]);
          const diff = compareSortKeys(ka, kb);
          return diff !== 0 ? diff * mult : a.idx - b.idx;
        });
      }
      for (const { r } of indexed) {
        const tr = document.createElement('tr');
        tr.appendChild(el('td', 'cui-td-feature', r.feature));
        cols.forEach((c, idx) => {
          const td = el('td', c.highlight ? 'is-highlight' : '');
          const v = r.values[idx];
          if (v === true) {
            const checkYes = el('span', 'cui-bool is-yes');
            checkYes.setAttribute('aria-label', 'Yes');
            checkYes.appendChild(svgIcon(['M3 8.5l3.2 3.2L13 4.8']));
            td.appendChild(checkYes);
          } else if (v === false) {
            const checkNo = el('span', 'cui-bool is-no');
            checkNo.setAttribute('aria-label', 'No');
            checkNo.appendChild(svgIcon(['M4.5 4.5l7 7', 'M11.5 4.5l-7 7']));
            td.appendChild(checkNo);
          } else td.textContent = String(v ?? '—');
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      }
    }

    function updateSortHeaders() {
      for (const h of headerButtons) {
        const active = sortCol === h.colIndex && sortDir !== 'none';
        h.th.setAttribute('aria-sort', active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none');
        h.btn.classList.toggle('is-sorted', active);
        h.ico.textContent = active ? (sortDir === 'asc' ? '↑' : '↓') : '↕';
      }
    }

    function appendHeaderCell(th, label, badge, colIndex) {
      if (!sortable) {
        th.appendChild(el('span', 'cui-col-label', label));
        if (badge) th.appendChild(el('span', 'cui-col-badge', badge));
        return;
      }
      th.setAttribute('aria-sort', 'none');
      const btn = el('button', 'cui-sort-btn');
      btn.type = 'button';
      btn.dataset.sortCol = String(colIndex);
      if (streaming) btn.disabled = true;
      btn.appendChild(el('span', 'cui-col-label', label));
      if (badge) btn.appendChild(el('span', 'cui-col-badge', badge));
      const ico = el('span', 'cui-sort-ico', '↕');
      ico.setAttribute('aria-hidden', 'true');
      btn.appendChild(ico);
      btn.addEventListener('click', () => {
        if (sortCol !== colIndex) {
          sortCol = colIndex;
          sortDir = 'asc';
        } else if (sortDir === 'asc') {
          sortDir = 'desc';
        } else {
          sortCol = null;
          sortDir = 'none';
        }
        updateSortHeaders();
        renderRows();
      });
      headerButtons.push({ th, btn, ico, colIndex });
      th.appendChild(btn);
    }

    const thFeat = el('th', 'cui-th-feature');
    appendHeaderCell(thFeat, String(spec.featureLabel || 'Criteria'), '', -1);
    trHead.appendChild(thFeat);
    cols.forEach((c, idx) => {
      const th = el('th', c.highlight ? 'is-highlight' : '');
      appendHeaderCell(th, c.label, c.badge, idx);
      trHead.appendChild(th);
    });
    thead.appendChild(trHead);
    table.append(thead, tbody);
    renderRows();
    scroller.appendChild(table);
    return scroller;
  }

  const MAP_TILE_SIZE = 256;
  const MAP_MIN_ZOOM = 1;
  const MAP_MAX_ZOOM = 17;
  const MAP_MAX_LAT = 85.05112878;
  const MAP_PIN_PALETTE = ['#ef4444', '#38bdf8', '#34d399', '#f59e0b', '#a78bfa', '#f472b6'];
  const mapDecodedTiles = new Map<string, HTMLImageElement | 'loading' | 'error'>();

  function mapLatToWorldY(lat: number, zoom: number): number {
    const clamped = Math.max(-MAP_MAX_LAT, Math.min(MAP_MAX_LAT, lat));
    const rad = (clamped * Math.PI) / 180;
    const n = Math.log(Math.tan(Math.PI / 4 + rad / 2));
    return ((1 - n / Math.PI) / 2) * MAP_TILE_SIZE * Math.pow(2, zoom);
  }

  function mapLngToWorldX(lng: number, zoom: number): number {
    return ((lng + 180) / 360) * MAP_TILE_SIZE * Math.pow(2, zoom);
  }

  function mapWorldToLatLng(wx: number, wy: number, zoom: number): { lat: number; lng: number } {
    const worldSize = MAP_TILE_SIZE * Math.pow(2, zoom);
    const lng = (wx / worldSize) * 360 - 180;
    const n = Math.PI - (2 * Math.PI * wy) / worldSize;
    const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
    return {
      lat: Math.max(-MAP_MAX_LAT, Math.min(MAP_MAX_LAT, lat)),
      lng: ((((lng + 180) % 360) + 360) % 360) - 180,
    };
  }

  function niceScaleKm(targetKm: number): { km: number; label: string } {
    if (!Number.isFinite(targetKm) || targetKm <= 0) return { km: 1, label: '1 km' };
    const meters = targetKm * 1000;
    const steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000, 2000000, 5000000];
    let best = steps[0];
    for (const s of steps) {
      if (s <= meters * 1.15) best = s;
      else break;
    }
    return {
      km: best / 1000,
      label: best >= 1000 ? `${formatNumber(best / 1000, { decimals: 0 })} km` : `${best} m`,
    };
  }

  function mapPinColor(raw: any, idx: number): string {
    if (typeof raw === 'string') {
      const c = raw.trim();
      if (/^#[0-9a-fA-F]{3,8}$/.test(c) || /^rgb\([0-9,\s.%/]+\)$/.test(c) || /^hsl\([0-9,\s.%deg/]+\)$/.test(c)) return c;
    }
    return MAP_PIN_PALETTE[idx % MAP_PIN_PALETTE.length];
  }

  function renderMap(spec: any, { openExternal, fetchMapTile = null, streaming = false }: { openExternal?: (url: string) => void; fetchMapTile?: ((req: { theme: string; z: number; x: number; y: number }) => Promise<string | null>) | null; streaming?: boolean } = {}) {
    const { pins, isRoute } = spec;
    const links = buildMapLinks(pins, { route: isRoute });
    const styledPins = pins.map((p, idx) => ({ ...p, idx, color: mapPinColor(p.color, idx) }));

    let totalKm = 0;
    if (isRoute) {
      for (let i = 1; i < styledPins.length; i += 1) totalKm += haversineKm(styledPins[i - 1], styledPins[i]);
    }

    const wrap = el('div', 'cui-map-wrap');
    const stage = el('div', 'cui-map-stage');
    stage.tabIndex = 0;
    stage.setAttribute('role', 'region');
    stage.setAttribute('aria-label', spec.title || 'Interactive coordinate map');

    const canvas = document.createElement('canvas');
    canvas.className = 'cui-map-canvas';
    canvas.setAttribute('aria-hidden', 'true');

    const overlay = svgEl('svg', { class: 'cui-map-overlay', 'aria-hidden': 'true' });
    const routeGlow = isRoute ? svgEl('path', { fill: 'none', class: 'cui-map-route-glow' }) : null;
    const routePath = isRoute ? svgEl('path', { fill: 'none', class: 'cui-map-route' }) : null;
    if (routeGlow && routePath) overlay.append(routeGlow, routePath);

    const pinLayer = el('div', 'cui-map-pins');

    // Bottom-left scale bar + attribution (attribution shows automatically once real tiles paint)
    const scaleBox = el('div', 'cui-map-scale');
    const scaleBar = el('span', 'cui-map-scale-line');
    const scaleText = el('span', 'cui-map-scale-text');
    scaleBox.append(scaleBar, scaleText);

    const attrib = el('div', 'cui-map-attrib', '© Esri · © OpenStreetMap');
    attrib.hidden = true;

    const hud = el('div', 'cui-map-hud');
    const fitBtn = el('button', 'cui-map-hud-btn cui-map-fit-btn');
    fitBtn.type = 'button';
    fitBtn.title = 'Fit all pins (0)';
    fitBtn.setAttribute('aria-label', 'Fit all pins');
    fitBtn.appendChild(svgIcon(['M2.5 6V3.5a1 1 0 0 1 1-1H6', 'M10 2.5h2.5a1 1 0 0 1 1 1V6', 'M13.5 10v2.5a1 1 0 0 1-1 1H10', 'M6 13.5H3.5a1 1 0 0 1-1-1V10', 'M8 6.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z']));

    const zoomGroup = el('div', 'cui-map-zoom-stack');
    const zoomInBtn = el('button', 'cui-map-hud-btn');
    zoomInBtn.type = 'button';
    zoomInBtn.title = 'Zoom in (+)';
    zoomInBtn.setAttribute('aria-label', 'Zoom in');
    zoomInBtn.appendChild(svgIcon(['M8 3.5v9', 'M3.5 8h9']));

    const zoomOutBtn = el('button', 'cui-map-hud-btn');
    zoomOutBtn.type = 'button';
    zoomOutBtn.title = 'Zoom out (-)';
    zoomOutBtn.setAttribute('aria-label', 'Zoom out');
    zoomOutBtn.appendChild(svgIcon(['M3.5 8h9']));
    zoomGroup.append(zoomInBtn, zoomOutBtn);
    hud.append(fitBtn, zoomGroup);

    stage.append(canvas, overlay, pinLayer, scaleBox, attrib, hud);

    const detail = el('div', 'cui-readout');
    let selectedIdx = 0;
    const pinButtons: HTMLButtonElement[] = [];

    const selectPin = (idx: number) => {
      selectedIdx = idx;
      const p = styledPins[idx];
      if (!p) return;
      detail.textContent = `${p.label} · ${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}${p.note ? ` · ${p.note}` : ''}`;
      pinButtons.forEach((btn, i) => {
        btn.classList.toggle('is-active', i === idx);
        btn.setAttribute('aria-pressed', String(i === idx));
      });
    };

    for (const p of styledPins) {
      const btn = el('button', 'cui-map-pin-btn') as HTMLButtonElement;
      btn.type = 'button';
      btn.setAttribute('aria-label', `${p.label}${p.note ? ` — ${p.note}` : ''}`);
      btn.style.setProperty('--pin-color', p.color);

      const marker = svgEl('svg', { viewBox: '0 0 24 30', class: 'cui-map-pin-svg', 'aria-hidden': 'true' });
      marker.appendChild(svgEl('ellipse', { cx: 12, cy: 27.5, rx: 4.5, ry: 1.6, class: 'cui-map-pin-shadow' }));
      marker.appendChild(svgEl('path', { d: 'M12 2C6.9 2 3 5.9 3 11c0 6.2 7.5 14.3 8.4 15.2a.85.85 0 0 0 1.2 0C13.5 25.3 21 17.2 21 11c0-5.1-3.9-9-9-9Z', fill: p.color, class: 'cui-map-pin-body' }));
      marker.appendChild(svgEl('circle', { cx: 12, cy: 10.6, r: 3.3, class: 'cui-map-pin-core' }));

      const pill = el('span', 'cui-map-pin-pill', p.label.length > 24 ? `${p.label.slice(0, 23)}…` : p.label);
      btn.append(marker, pill);

      btn.addEventListener('pointerenter', () => selectPin(p.idx));
      btn.addEventListener('focus', () => selectPin(p.idx));
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectPin(p.idx);
      });
      btn.addEventListener('dblclick', (ev) => {
        ev.stopPropagation();
        centerLat = p.lat;
        centerLng = p.lng;
        zoom = Math.min(MAP_MAX_ZOOM, Math.max(zoom + 1.25, 13));
        scheduleRender();
      });
      pinButtons.push(btn);
      pinLayer.appendChild(btn);
    }
    selectPin(0);

    let centerLat = styledPins[0].lat;
    let centerLng = styledPins[0].lng;
    let zoom = 12;
    let fittedOnce = false;
    let stageW = 520;
    let stageH = 300;
    let rafId = 0;
    let anyTileDrawn = false;

    const currentTheme = (): 'light' | 'dark' => (
      typeof document !== 'undefined' && document.body?.classList?.contains('vscode-light') ? 'light' : 'dark'
    );

    const fitAllPins = (w = stageW, h = stageH) => {
      if (styledPins.length === 1) {
        centerLat = styledPins[0].lat;
        centerLng = styledPins[0].lng;
        zoom = 13;
        return;
      }
      const xs = styledPins.map((p) => mapLngToWorldX(p.lng, 0));
      const ys = styledPins.map((p) => mapLatToWorldY(p.lat, 0));
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const spanX = Math.max(1e-5, maxX - minX);
      const spanY = Math.max(1e-5, maxY - minY);
      const padX = Math.min(120, Math.max(76, w * 0.16));
      const padY = Math.min(110, Math.max(72, h * 0.24));
      const availW = Math.max(80, w - padX * 2);
      const availH = Math.max(70, h - padY * 2);
      const scaleZ = Math.min(availW / spanX, availH / spanY);
      const nextZ = Math.log2(Math.max(1, scaleZ));
      zoom = Math.max(MAP_MIN_ZOOM, Math.min(15.5, nextZ));
      const mid = mapWorldToLatLng((minX + maxX) / 2, (minY + maxY) / 2, 0);
      centerLat = mid.lat;
      centerLng = mid.lng;
    };

    const requestTile = (theme: 'dark' | 'light', z: number, x: number, y: number) => {
      if (streaming || typeof fetchMapTile !== 'function') return;
      const key = `${z}/${x}/${y}`;
      if (mapDecodedTiles.has(key)) return;
      mapDecodedTiles.set(key, 'loading');
      void Promise.resolve(fetchMapTile({ theme, z, x, y })).then((dataUrl) => {
        if (!dataUrl || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
          mapDecodedTiles.set(key, 'error');
          return;
        }
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => {
          if (mapDecodedTiles.size >= 240) {
            const oldest = mapDecodedTiles.keys().next().value;
            if (oldest !== undefined) mapDecodedTiles.delete(oldest);
          }
          mapDecodedTiles.set(key, img);
          if (stage.isConnected) scheduleRender();
        };
        img.onerror = () => { mapDecodedTiles.set(key, 'error'); };
        img.src = dataUrl;
      }).catch(() => {
        mapDecodedTiles.set(key, 'error');
      });
    };

    const drawFallbackGrid = (ctx: CanvasRenderingContext2D, w: number, h: number, light: boolean) => {
      ctx.strokeStyle = light ? 'rgba(22, 26, 36, 0.055)' : 'rgba(255, 255, 255, 0.045)';
      ctx.lineWidth = 1;
      const step = 64;
      const cx = mapLngToWorldX(centerLng, zoom);
      const cy = mapLatToWorldY(centerLat, zoom);
      const ox = -(((cx - w / 2) % step) + step) % step;
      const oy = -(((cy - h / 2) % step) + step) % step;
      ctx.beginPath();
      for (let x = ox; x <= w; x += step) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, h); }
      for (let y = oy; y <= h; y += step) { ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); }
      ctx.stroke();
    };

    const drawFrame = () => {
      rafId = 0;
      const rect = stage.getBoundingClientRect();
      const w = Math.max(220, Math.round(rect.width || stageW));
      const h = Math.max(180, Math.round(rect.height || stageH));
      stageW = w;
      stageH = h;
      if (!fittedOnce) {
        fittedOnce = true;
        fitAllPins(w, h);
      }

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const targetCw = Math.round(w * dpr);
      const targetCh = Math.round(h * dpr);
      if (canvas.width !== targetCw || canvas.height !== targetCh) {
        canvas.width = targetCw;
        canvas.height = targetCh;
      }

      const ctx = canvas.getContext('2d');
      const theme = currentTheme();
      const light = theme === 'light';
      if (ctx) {
        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.fillStyle = light ? '#e8eef3' : '#0f1720';
        ctx.fillRect(0, 0, w, h);

        const tileZ = Math.max(MAP_MIN_ZOOM, Math.min(18, Math.round(zoom)));
        const scaleFactor = Math.pow(2, zoom - tileZ);
        const tilePx = MAP_TILE_SIZE * scaleFactor;
        const nTiles = 1 << tileZ;
        const worldCenterX = mapLngToWorldX(centerLng, zoom);
        const worldCenterY = mapLatToWorldY(centerLat, zoom);
        const topLeftX = worldCenterX - w / 2;
        const topLeftY = worldCenterY - h / 2;

        const txMin = Math.floor(topLeftX / tilePx);
        const txMax = Math.floor((topLeftX + w) / tilePx);
        const tyMin = Math.max(0, Math.floor(topLeftY / tilePx));
        const tyMax = Math.min(nTiles - 1, Math.floor((topLeftY + h) / tilePx));

        let tilesPaintedThisFrame = 0;
        for (let ty = tyMin; ty <= tyMax; ty += 1) {
          for (let tx = txMin; tx <= txMax; tx += 1) {
            const txWrap = ((tx % nTiles) + nTiles) % nTiles;
            const dx = tx * tilePx - topLeftX;
            const dy = ty * tilePx - topLeftY;
            const drawX = Math.floor(dx);
            const drawY = Math.floor(dy);
            const drawW = Math.ceil(dx + tilePx) - drawX;
            const drawH = Math.ceil(dy + tilePx) - drawY;
            const key = `${tileZ}/${txWrap}/${ty}`;
            const cached = mapDecodedTiles.get(key);
            if (cached && typeof cached !== 'string') {
              ctx.drawImage(cached, drawX, drawY, drawW, drawH);
              tilesPaintedThisFrame += 1;
            } else {
              let drewParent = false;
              for (let dz = 1; dz <= 2 && tileZ - dz >= MAP_MIN_ZOOM; dz += 1) {
                const pz = tileZ - dz;
                const shift = 1 << dz;
                const px = Math.floor(txWrap / shift);
                const py = Math.floor(ty / shift);
                const parent = mapDecodedTiles.get(`${pz}/${px}/${py}`);
                if (parent && typeof parent !== 'string') {
                  const subX = (txWrap - px * shift) / shift;
                  const subY = (ty - py * shift) / shift;
                  const sw = parent.naturalWidth / shift;
                  const sh = parent.naturalHeight / shift;
                  ctx.drawImage(parent, subX * parent.naturalWidth, subY * parent.naturalHeight, sw, sh, drawX, drawY, drawW, drawH);
                  drewParent = true;
                  tilesPaintedThisFrame += 1;
                  break;
                }
              }
              if (!drewParent && !anyTileDrawn) {
                // Keep background quiet; fallback graticule draws below if no tiles painted
              }
              if (!cached) requestTile(theme, tileZ, txWrap, ty);
            }
          }
        }
        if (tilesPaintedThisFrame > 0) {
          anyTileDrawn = true;
          attrib.hidden = false;
          stage.classList.add('has-tiles');
        } else {
          drawFallbackGrid(ctx, w, h, light);
        }
        ctx.restore();
      }

      const worldCenterX = mapLngToWorldX(centerLng, zoom);
      const worldCenterY = mapLatToWorldY(centerLat, zoom);
      const worldSize = MAP_TILE_SIZE * Math.pow(2, zoom);
      const screenPts: Array<{ x: number; y: number }> = [];
      for (let i = 0; i < styledPins.length; i += 1) {
        const p = styledPins[i];
        let wx = mapLngToWorldX(p.lng, zoom);
        while (wx - worldCenterX > worldSize / 2) wx -= worldSize;
        while (wx - worldCenterX < -worldSize / 2) wx += worldSize;
        const wy = mapLatToWorldY(p.lat, zoom);
        const sx = wx - worldCenterX + w / 2;
        const sy = wy - worldCenterY + h / 2;
        screenPts.push({ x: sx, y: sy });
        const btn = pinButtons[i];
        if (btn) {
          btn.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`;
          btn.classList.toggle('is-offscreen', sx < -40 || sx > w + 40 || sy < -40 || sy > h + 40);
        }
      }

      if (isRoute && routeGlow && routePath) {
        overlay.setAttribute('viewBox', `0 0 ${w} ${h}`);
        const d = screenPts.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`).join(' ');
        routeGlow.setAttribute('d', d);
        routePath.setAttribute('d', d);
      }

      const metersPerPx = (156543.03392 * Math.cos((centerLat * Math.PI) / 180)) / Math.pow(2, zoom);
      const targetKm = (metersPerPx * 72) / 1000;
      const nice = niceScaleKm(targetKm);
      const barPx = Math.max(28, Math.min(110, Math.round((nice.km * 1000) / Math.max(0.001, metersPerPx))));
      scaleBar.style.width = `${barPx}px`;
      scaleText.textContent = isRoute
        ? `${nice.label} · ${formatNumber(totalKm, { decimals: totalKm < 10 ? 1 : 0 })} km direct`
        : nice.label;

      zoomInBtn.disabled = zoom >= MAP_MAX_ZOOM - 0.01;
      zoomOutBtn.disabled = zoom <= MAP_MIN_ZOOM + 0.01;
    };

    const scheduleRender = () => {
      if (rafId) return;
      rafId = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(drawFrame) : (setTimeout(drawFrame, 16) as unknown as number);
    };

    const zoomBy = (delta: number, anchorX = stageW / 2, anchorY = stageH / 2) => {
      const nextZ = Math.max(MAP_MIN_ZOOM, Math.min(MAP_MAX_ZOOM, zoom + delta));
      if (Math.abs(nextZ - zoom) < 1e-4) return;
      const oldWorldX = mapLngToWorldX(centerLng, zoom) + (anchorX - stageW / 2);
      const oldWorldY = mapLatToWorldY(centerLat, zoom) + (anchorY - stageH / 2);
      const anchorGeo = mapWorldToLatLng(oldWorldX, oldWorldY, zoom);
      zoom = nextZ;
      const newAnchorX = mapLngToWorldX(anchorGeo.lng, zoom);
      const newAnchorY = mapLatToWorldY(anchorGeo.lat, zoom);
      const nextCenter = mapWorldToLatLng(newAnchorX - (anchorX - stageW / 2), newAnchorY - (anchorY - stageH / 2), zoom);
      centerLat = nextCenter.lat;
      centerLng = nextCenter.lng;
      scheduleRender();
    };

    let dragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragWorldX = 0;
    let dragWorldY = 0;

    stage.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      if ((ev.target as Element | null)?.closest('.cui-map-hud, .cui-map-pin-btn')) return;
      dragging = true;
      dragStartX = ev.clientX;
      dragStartY = ev.clientY;
      dragWorldX = mapLngToWorldX(centerLng, zoom);
      dragWorldY = mapLatToWorldY(centerLat, zoom);
      stage.classList.add('is-dragging');
      try { stage.setPointerCapture(ev.pointerId); } catch {   }
    });
    stage.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      const next = mapWorldToLatLng(dragWorldX - (ev.clientX - dragStartX), dragWorldY - (ev.clientY - dragStartY), zoom);
      centerLat = next.lat;
      centerLng = next.lng;
      scheduleRender();
    });
    const endDrag = (ev?: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      stage.classList.remove('is-dragging');
      if (ev) { try { stage.releasePointerCapture(ev.pointerId); } catch {   } }
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    stage.addEventListener('dblclick', (ev) => {
      if ((ev.target as Element | null)?.closest('.cui-map-hud, .cui-map-pin-btn')) return;
      const r = stage.getBoundingClientRect();
      zoomBy(1, ev.clientX - r.left, ev.clientY - r.top);
    });

    stage.addEventListener('wheel', (ev) => {
      if (!(ev.ctrlKey || ev.metaKey)) return;
      ev.preventDefault();
      const r = stage.getBoundingClientRect();
      zoomBy(ev.deltaY < 0 ? 0.65 : -0.65, ev.clientX - r.left, ev.clientY - r.top);
    }, { passive: false });

    stage.addEventListener('keydown', (ev) => {
      if (ev.key === '+' || ev.key === '=') { ev.preventDefault(); zoomBy(1); }
      else if (ev.key === '-' || ev.key === '_') { ev.preventDefault(); zoomBy(-1); }
      else if (ev.key === '0') { ev.preventDefault(); fitAllPins(); scheduleRender(); }
      else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight' || ev.key === 'ArrowUp' || ev.key === 'ArrowDown') {
        ev.preventDefault();
        const step = 48;
        const dx = ev.key === 'ArrowLeft' ? -step : ev.key === 'ArrowRight' ? step : 0;
        const dy = ev.key === 'ArrowUp' ? -step : ev.key === 'ArrowDown' ? step : 0;
        const next = mapWorldToLatLng(mapLngToWorldX(centerLng, zoom) + dx, mapLatToWorldY(centerLat, zoom) + dy, zoom);
        centerLat = next.lat;
        centerLng = next.lng;
        scheduleRender();
      }
    });

    fitBtn.addEventListener('click', () => { fitAllPins(); scheduleRender(); });
    zoomInBtn.addEventListener('click', () => zoomBy(1));
    zoomOutBtn.addEventListener('click', () => zoomBy(-1));

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        if (!stage.isConnected) { ro.disconnect(); return; }
        scheduleRender();
      });
      ro.observe(stage);
    }
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined' && document.body) {
      let lastTheme = currentTheme();
      const mo = new MutationObserver(() => {
        if (!stage.isConnected) { mo.disconnect(); return; }
        const nextTheme = currentTheme();
        if (nextTheme !== lastTheme) {
          lastTheme = nextTheme;
          scheduleRender();
        }
      });
      mo.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }

    fitAllPins(stageW, stageH);
    scheduleRender();

    const foot = el('div', 'cui-map-foot');
    const actions = el('div', 'cui-map-actions');
    for (const link of links) {
      const btn = el('button', 'cui-map-link', `${link.label} ↗`);
      btn.type = 'button';
      if (streaming) btn.disabled = true;
      btn.dataset.mapProvider = link.id;
      btn.dataset.href = link.url;
      btn.addEventListener('click', () => {
        if (typeof openExternal === 'function') openExternal(link.url);
      });
      actions.appendChild(btn);
    }
    foot.append(detail, actions);
    wrap.append(stage, foot);
    return wrap;
  }

  function renderActions(actions: any, store: any, { onPrefillPrompt, streaming = false }: { onPrefillPrompt?: (text: string) => void; streaming?: boolean } = {}) {
    if (!Array.isArray(actions) || !actions.length) return null;
    const bar = el('div', 'cui-actions');
    for (const [idx, action] of actions.entries()) {
      const btn = el('button', `cui-action-btn${action.variant === 'primary' ? ' is-primary' : ''}`, action.label);
      btn.type = 'button';
      btn.dataset.cuiAction = String(idx);
      btn.title = 'Prefill prompt in composer (does not auto-send)';
      if (streaming) btn.disabled = true;
      btn.addEventListener('click', () => {
        const text = interpolateTemplate(action.prompt, store ? store.get() : null);
        if (!text) return;
        if (typeof onPrefillPrompt === 'function') onPrefillPrompt(text);
        btn.classList.add('is-confirmed');
        const original = action.label;
        btn.textContent = 'Prefilled ✓';
        setTimeout(() => {
          btn.textContent = original;
          btn.classList.remove('is-confirmed');
        }, 1200);
      });
      bar.appendChild(btn);
    }
    return bar;
  }

  const SECURE_HOW = [
    'Your text is encrypted on this computer with the recipient\u2019s public key (age). It is not sent anywhere.',
    'Only the encrypted file is saved, in your home folder under \u201cClanker Secure Transfer\u201d. The text never enters the chat or its history, and the agent cannot read it.',
    'Only the holder of the matching private key can open it, for example with age -d -i key.txt file.age.',
  ];

  function svgIcon(paths) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.4');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
      const path = document.createElementNS(SVG_NS, 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    }
    return svg;
  }

  function truncateAgeKey(recipient) {
    const s = String(recipient || '').trim();
    return s.length > 22 ? `${s.slice(0, 14)}\u2026${s.slice(-8)}` : s;
  }

  /**
   * The inline Secure Text Transfer box. It only collects a public key (or saved recipient name) and some text and hands
   * both to `onSecureSave` (the host encrypts and writes the file); the text is never put in the block, the chat or any
   * state, and the field is emptied once saved. `body.cuiHeadTool` is the eye button that explains how it works, placed
   * in the card header.
   */
  function renderSecure(spec: any, { onSecureSave, getSecureRecipients = null, streaming = false }: { onSecureSave?: (payload: any) => Promise<any>; getSecureRecipients?: (() => Promise<any>) | null; streaming?: boolean } = {}) {
    const wrap = el('div', 'cui-secure');
    const eye = el('button', 'cui-secure-eye');
    eye.type = 'button';
    eye.title = 'How it works';
    eye.setAttribute('aria-label', 'How Secure Text Transfer works');
    eye.setAttribute('aria-expanded', 'false');
    eye.appendChild(svgIcon(['M1.5 8s2.3-4.5 6.5-4.5S14.5 8 14.5 8s-2.3 4.5-6.5 4.5S1.5 8 1.5 8Z', 'M8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6Z']));
    const how = el('ul', 'cui-secure-how');
    how.hidden = true;
    for (const line of SECURE_HOW) how.appendChild(el('li', '', line));
    eye.addEventListener('click', () => {
      how.hidden = !how.hidden;
      eye.setAttribute('aria-expanded', String(!how.hidden));
      eye.classList.toggle('is-open', !how.hidden);
    });

    const keyLabel = el('label', 'cui-secure-label');
    const keyLabelText = el('span', 'cui-secure-label-text', 'Recipient\u2019s age public key');
    const select = el('select', 'cui-secure-input cui-secure-select');
    select.hidden = true;
    const key = el('input', 'cui-secure-input');
    key.type = 'text';
    key.placeholder = 'age1\u2026';
    key.spellcheck = false;
    key.autocomplete = 'off';
    key.autocapitalize = 'off';
    const remembered = (() => {
      try { return localStorage.getItem('clanker.secureTransfer.recipient') || ''; } catch { return ''; }
    })();
    key.value = spec.recipient || remembered || '';
    keyLabel.append(keyLabelText, select, key);

    let savedRecipients = [];
    const readRecipients = () => {
      const raw = typeof getSecureRecipients === 'function' ? getSecureRecipients() : [];
      return Array.isArray(raw) ? raw.filter((r) => r && typeof r.name === 'string' && typeof r.recipient === 'string' && AGE_RECIPIENT.test(r.recipient)) : [];
    };

    const syncSelectVisibility = () => {
      if (savedRecipients.length === 0) {
        select.hidden = true;
        key.hidden = false;
        keyLabelText.textContent = 'Recipient\u2019s age public key';
        return;
      }
      select.hidden = false;
      const custom = select.value === '__custom__';
      key.hidden = !custom;
      keyLabelText.textContent = 'Recipient';
    };

    const populateRecipients = (list, preserveChoice = false) => {
      savedRecipients = Array.isArray(list) ? list.filter((r) => r && typeof r.name === 'string' && typeof r.recipient === 'string' && AGE_RECIPIENT.test(r.recipient)) : [];
      const prevVal = preserveChoice && !select.hidden ? select.value : '';
      select.textContent = '';
      if (!savedRecipients.length) {
        syncSelectVisibility();
        return;
      }
      for (const r of savedRecipients) {
        const opt = document.createElement('option');
        opt.value = r.recipient;
        opt.textContent = `${r.name} (${truncateAgeKey(r.recipient)})`;
        select.appendChild(opt);
      }
      const customOpt = document.createElement('option');
      customOpt.value = '__custom__';
      customOpt.textContent = 'Paste another age1\u2026 key\u2026';
      select.appendChild(customOpt);

      const target = (preserveChoice && prevVal) ? prevVal : (spec.recipient || remembered || '');
      const match = savedRecipients.find((r) => r.recipient === target || r.name.toLowerCase() === String(target).toLowerCase());
      if (match) {
        select.value = match.recipient;
      } else if (target === '__custom__' || (target && AGE_RECIPIENT.test(target))) {
        select.value = '__custom__';
        if (target !== '__custom__') key.value = target;
      } else if (spec.recipient && !AGE_RECIPIENT.test(spec.recipient)) {
        select.value = '__custom__';
        key.value = spec.recipient;
      } else {
        select.value = savedRecipients[0].recipient;
      }
      syncSelectVisibility();
    };

    select.addEventListener('change', () => {
      syncSelectVisibility();
      if (select.value === '__custom__') key.focus();
    });
    populateRecipients(readRecipients(), false);

    const onRecipientsUpdated = (ev) => {
      if (!wrap.isConnected) {
        window.removeEventListener('clanker-secure-recipients-changed', onRecipientsUpdated);
        return;
      }
      populateRecipients(ev?.detail || readRecipients(), true);
    };
    window.addEventListener('clanker-secure-recipients-changed', onRecipientsUpdated);

    const textLabel = el('label', 'cui-secure-label', 'Private text');
    const text = el('textarea', 'cui-secure-input cui-secure-text is-masked');
    text.rows = 3;
    text.placeholder = 'Paste a token or multiline text';
    text.spellcheck = false;
    text.autocomplete = 'off';
    text.autocapitalize = 'off';
    textLabel.appendChild(text);

    const note = spec.note ? el('div', 'cui-secure-note', spec.note) : null;
    const status = el('div', 'cui-secure-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const reveal = el('button', 'cui-action-btn', 'Show');
    reveal.type = 'button';
    reveal.addEventListener('click', () => {
      const masked = text.classList.toggle('is-masked');
      reveal.textContent = masked ? 'Show' : 'Hide';
    });
    const save = el('button', 'cui-action-btn is-primary', 'Encrypt and save');
    save.type = 'button';
    const bar = el('div', 'cui-secure-bar');
    bar.append(reveal, save);

    const setStatus = (message: string, kind?: string) => {
      status.textContent = message;
      status.className = `cui-secure-status${kind ? ` is-${kind}` : ''}`;
    };
    const busy = (on) => { select.disabled = key.disabled = text.disabled = save.disabled = reveal.disabled = on || streaming; };
    busy(false);
    if (streaming) setStatus('Waiting for the full message\u2026');
    save.addEventListener('click', async (event) => {
      if (!event.isTrusted || save.disabled) return;
      const usingDropdown = !select.hidden && select.value !== '__custom__';
      const recipient = (usingDropdown ? select.value : key.value).trim();
      if (/age-secret-key-/i.test(recipient)) {
        setStatus('Never paste a private key here. Use an age1\u2026 public key.', 'error');
        (usingDropdown ? select : key).focus();
        return;
      }
      const isNamedSpec = Boolean(spec.recipient && recipient.toLowerCase() === spec.recipient.toLowerCase());
      const matchesSaved = savedRecipients.some((r) => r.recipient === recipient || r.name.toLowerCase() === recipient.toLowerCase());
      if (!AGE_RECIPIENT.test(recipient) && !matchesSaved && !isNamedSpec) {
        setStatus('Enter a native age public key starting with age1.', 'error');
        (usingDropdown ? select : key).focus();
        return;
      }
      if (!text.value.length) { setStatus('Enter the text you want to encrypt.', 'error'); text.focus(); return; }
      if (utf8ByteLength(text.value) > SECURE_MAX_BYTES) { setStatus('Secure transfers are limited to 1 MiB.', 'error'); return; }
      if (typeof onSecureSave !== 'function') { setStatus('Secure Text Transfer is not available here.', 'error'); return; }
      busy(true);
      setStatus('Encrypting\u2026');
      let result;
      try { result = await onSecureSave({ recipient, text: text.value }); } catch { result = { ok: false, error: 'Could not save the encrypted file.' }; }
      busy(false);
      if (result && result.ok) {
        text.value = '';
        if (AGE_RECIPIENT.test(recipient)) {
          try { localStorage.setItem('clanker.secureTransfer.recipient', recipient); } catch {   }
        }
        setStatus(`Saved encrypted file: ${result.file}`, 'ok');
      } else {
        setStatus((result && result.error) || 'Could not save the encrypted file.', 'error');
      }
    });

    wrap.append(how, keyLabel, textLabel);
    if (note) wrap.appendChild(note);
    wrap.append(bar, status);
    wrap.cuiHeadTool = eye;
    return wrap;
  }

  const TIMELINE_STATUS_LABELS: Record<string, string> = {
    done: 'Done',
    active: 'Active',
    risk: 'Risk',
    info: 'Info',
  };

  function renderTimeline(spec, { streaming = false, emitState = null } = {}) {
    const wrap = el('div', 'cui-timeline');
    const readout = el('div', 'cui-readout cui-tl-detail');
    readout.setAttribute('aria-live', 'polite');

    const statusSet = new Set<string>();
    if (spec.mode === 'tracks') {
      for (const tr of spec.tracks) {
        for (const it of tr.items) statusSet.add(it.status);
      }
    } else {
      for (const ev of spec.events) statusSet.add(ev.status);
    }

    if (statusSet.size > 1) {
      const legend = el('div', 'cui-tl-legend');
      for (const st of ['done', 'active', 'risk', 'info']) {
        if (!statusSet.has(st)) continue;
        const chip = el('span', `cui-tl-leg-item is-${st}`);
        chip.append(el('span', `cui-tl-dot is-${st}`), document.createTextNode(TIMELINE_STATUS_LABELS[st]));
        legend.appendChild(chip);
      }
      wrap.appendChild(legend);
    }

    let selectedId: string | null = null;
    let pinnedText = '';
    const interactiveButtons: Array<{ id: string; btn: HTMLButtonElement }> = [];

    const setHoverReadout = (text: string) => {
      readout.textContent = text;
    };
    const clearHoverReadout = () => {
      readout.textContent = pinnedText;
    };

    const toggleSelect = (id: string, text: string, payload: { label: string; track: string | null; span: string; status: string; note: string }) => {
      if (streaming) return;
      if (selectedId === id) {
        selectedId = null;
        pinnedText = '';
      } else {
        selectedId = id;
        pinnedText = text;
      }
      for (const entry of interactiveButtons) {
        const active = entry.id === selectedId;
        entry.btn.classList.toggle('is-selected', active);
        entry.btn.setAttribute('aria-pressed', String(active));
      }
      readout.textContent = pinnedText;
      if (emitState) {
        if (selectedId) {
          emitState(`selected: ${payload.label} (${payload.span})`, {
            selected: payload.label,
            track: payload.track,
            span: payload.span,
            status: payload.status,
            note: payload.note,
          });
        } else {
          emitState('', { selected: null });
        }
      }
    };

    if (spec.mode === 'tracks') {
      const { minVal, maxVal, axisKind, unit, tracks } = spec;
      const span = Math.max(1e-9, maxVal - minVal);
      const tickCount = 4;
      const axisRow = el('div', 'cui-tl-axis-row');
      axisRow.appendChild(el('div', 'cui-tl-axis-spacer'));
      const axisTrack = el('div', 'cui-tl-axis-track');
      for (let i = 0; i <= tickCount; i += 1) {
        const frac = i / tickCount;
        const val = minVal + frac * span;
        const tick = el('span', `cui-tl-tick${i === 0 ? ' is-start' : i === tickCount ? ' is-end' : ''}`, formatTimelineTick(val, axisKind, unit));
        tick.style.left = `${(frac * 100).toFixed(2)}%`;
        axisTrack.appendChild(tick);
      }
      axisRow.appendChild(axisTrack);
      wrap.appendChild(axisRow);

      const tracksEl = el('div', 'cui-tl-tracks');
      tracks.forEach((tr, tIdx) => {
        const row = el('div', 'cui-tl-track-row');
        const trackLbl = el('div', 'cui-tl-track-label', tr.label);
        trackLbl.title = tr.label;
        const lane = el('div', 'cui-tl-lane');

        for (let i = 1; i < tickCount; i += 1) {
          const guide = el('span', 'cui-tl-guide');
          guide.style.left = `${((i / tickCount) * 100).toFixed(2)}%`;
          lane.appendChild(guide);
        }

        tr.items.forEach((it, iIdx) => {
          const itemId = `t${tIdx}-i${iIdx}`;
          const leftPct = Math.max(0, Math.min(100, ((it.start - minVal) / span) * 100));
          const spanText = it.isMilestone
            ? it.startDisplay
            : `${it.startDisplay}–${it.endDisplay}`;
          const detailText = `${tr.label} · ${it.label} · ${spanText}${it.note ? ` — ${it.note}` : ''}`;

          const btn = el('button', `cui-tl-item is-${it.status}${it.isMilestone ? ' is-milestone' : ' is-bar'}`) as HTMLButtonElement;
          btn.type = 'button';
          btn.dataset.tlItem = it.label;
          btn.setAttribute('aria-pressed', 'false');
          btn.setAttribute('aria-label', detailText);
          btn.title = detailText;
          if (streaming) btn.disabled = true;

          if (it.isMilestone) {
            btn.style.left = `${leftPct.toFixed(2)}%`;
            btn.appendChild(el('span', 'cui-tl-diamond'));
          } else {
            const rawWidthPct = ((it.end - it.start) / span) * 100;
            const widthPct = Math.max(3.5, Math.min(100 - leftPct, rawWidthPct));
            btn.style.left = `${leftPct.toFixed(2)}%`;
            btn.style.width = `${widthPct.toFixed(2)}%`;
            const iconPath = it.status === 'done'
              ? ['M3.5 8.5l3 3L12.5 5']
              : it.status === 'active'
                ? ['M8 3.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0 -9', 'M8 5.5v2.6l1.8 1.2']
                : it.status === 'risk'
                  ? ['M8 4.2v4.2', 'M8 11.4v.4']
                  : null;
            if (iconPath) {
              const ico = svgIcon(iconPath);
              ico.classList.add('cui-tl-bar-ico');
              btn.appendChild(ico);
            }
            btn.appendChild(el('span', 'cui-tl-bar-label', it.label));
          }

          btn.addEventListener('pointerenter', () => setHoverReadout(detailText));
          btn.addEventListener('focus', () => setHoverReadout(detailText));
          btn.addEventListener('pointerleave', clearHoverReadout);
          btn.addEventListener('blur', clearHoverReadout);
          btn.addEventListener('click', () => toggleSelect(itemId, detailText, {
            label: it.label,
            track: tr.label,
            span: spanText,
            status: it.status,
            note: it.note,
          }));

          interactiveButtons.push({ id: itemId, btn });
          lane.appendChild(btn);
        });

        row.append(trackLbl, lane);
        tracksEl.appendChild(row);
      });
      wrap.appendChild(tracksEl);
    } else {
      const list = el('div', 'cui-tl-events');
      spec.events.forEach((ev, idx) => {
        const itemId = `e${idx}`;
        const detailText = `${ev.at} · ${ev.label}${ev.note ? ` — ${ev.note}` : ''}`;
        const btn = el('button', `cui-tl-event is-${ev.status}`) as HTMLButtonElement;
        btn.type = 'button';
        btn.dataset.tlItem = ev.label;
        btn.setAttribute('aria-pressed', 'false');
        btn.setAttribute('aria-label', detailText);
        if (streaming) btn.disabled = true;

        const rail = el('span', 'cui-tl-event-rail');
        rail.appendChild(el('span', `cui-tl-dot is-${ev.status}`));
        const body = el('span', 'cui-tl-event-body');
        const head = el('span', 'cui-tl-event-head');
        head.append(el('span', 'cui-tl-event-at', ev.at), el('span', 'cui-tl-event-label', ev.label));
        body.appendChild(head);
        if (ev.note) body.appendChild(el('span', 'cui-tl-event-note', ev.note));
        btn.append(rail, body);

        btn.addEventListener('pointerenter', () => setHoverReadout(detailText));
        btn.addEventListener('focus', () => setHoverReadout(detailText));
        btn.addEventListener('pointerleave', clearHoverReadout);
        btn.addEventListener('blur', clearHoverReadout);
        btn.addEventListener('click', () => toggleSelect(itemId, detailText, {
          label: ev.label,
          track: null,
          span: ev.at,
          status: ev.status,
          note: ev.note,
        }));

        interactiveButtons.push({ id: itemId, btn });
        list.appendChild(btn);
      });
      wrap.appendChild(list);
    }

    wrap.appendChild(readout);
    return wrap;
  }

  function renderDiff(spec, { streaming = false, emitState = null } = {}) {
    const { items, beforeLabel, afterLabel } = spec;
    const wrap = el('div', 'cui-diff');
    const summaryRow = el('div', 'cui-diff-summary');
    summaryRow.setAttribute('aria-live', 'polite');

    const decisions = new Map<string, 'accepted' | 'flagged'>();

    const updateSummary = (notify = false) => {
      const accepted: string[] = [];
      const flagged: string[] = [];
      const plainDecisions: Record<string, string> = {};
      for (const it of items) {
        const d = decisions.get(it.id);
        if (d === 'accepted') {
          accepted.push(it.label);
          plainDecisions[it.id] = 'accepted';
        } else if (d === 'flagged') {
          flagged.push(it.label);
          plainDecisions[it.id] = 'flagged';
        }
      }
      const pending = items.length - accepted.length - flagged.length;
      const parts: string[] = [];
      if (flagged.length) parts.push(`${flagged.length} flagged`);
      if (accepted.length) parts.push(`${accepted.length} accepted`);
      if (pending > 0) parts.push(`${pending} pending`);
      summaryRow.textContent = parts.join(' · ') || `${items.length} ${items.length === 1 ? 'change' : 'changes'}`;

      if (notify && emitState) {
        const deltaParts: string[] = [];
        if (flagged.length) {
          const preview = flagged.slice(0, 2).join(', ') + (flagged.length > 2 ? ` +${flagged.length - 2}` : '');
          deltaParts.push(`${flagged.length} flagged (${preview})`);
        }
        if (accepted.length) deltaParts.push(`${accepted.length} accepted`);
        emitState(deltaParts.join(', '), {
          accepted,
          flagged,
          acceptedCount: accepted.length,
          flaggedCount: flagged.length,
          pendingCount: pending,
          decisions: plainDecisions,
        });
      }
    };

    wrap.appendChild(summaryRow);

    const list = el('div', 'cui-diff-list');
    for (const item of items) {
      const hunk = el('div', 'cui-diff-hunk');
      hunk.dataset.diffId = item.id;

      const hunkHead = el('div', 'cui-diff-hunk-head');
      const titleGroup = el('div', 'cui-diff-hunk-titles');
      titleGroup.appendChild(el('span', 'cui-diff-hunk-label', item.label));
      if (item.severity) {
        const sevLabel = item.severity[0].toUpperCase() + item.severity.slice(1);
        titleGroup.appendChild(el('span', `cui-diff-sev is-${item.severity}`, sevLabel));
      }

      const controls = el('div', 'cui-diff-pills');
      const acceptBtn = el('button', 'cui-diff-pill is-accept', 'Accept') as HTMLButtonElement;
      acceptBtn.type = 'button';
      acceptBtn.dataset.diffAction = 'accept';
      acceptBtn.setAttribute('aria-pressed', 'false');
      const flagBtn = el('button', 'cui-diff-pill is-flag', 'Flag') as HTMLButtonElement;
      flagBtn.type = 'button';
      flagBtn.dataset.diffAction = 'flag';
      flagBtn.setAttribute('aria-pressed', 'false');
      if (streaming) {
        acceptBtn.disabled = true;
        flagBtn.disabled = true;
      }

      const syncHunkState = () => {
        const cur = decisions.get(item.id) || null;
        hunk.classList.toggle('is-accepted', cur === 'accepted');
        hunk.classList.toggle('is-flagged', cur === 'flagged');
        acceptBtn.classList.toggle('is-active', cur === 'accepted');
        acceptBtn.setAttribute('aria-pressed', String(cur === 'accepted'));
        flagBtn.classList.toggle('is-active', cur === 'flagged');
        flagBtn.setAttribute('aria-pressed', String(cur === 'flagged'));
      };

      acceptBtn.addEventListener('click', () => {
        if (streaming) return;
        if (decisions.get(item.id) === 'accepted') decisions.delete(item.id);
        else decisions.set(item.id, 'accepted');
        syncHunkState();
        updateSummary(true);
      });
      flagBtn.addEventListener('click', () => {
        if (streaming) return;
        if (decisions.get(item.id) === 'flagged') decisions.delete(item.id);
        else decisions.set(item.id, 'flagged');
        syncHunkState();
        updateSummary(true);
      });

      controls.append(acceptBtn, flagBtn);
      hunkHead.append(titleGroup, controls);
      hunk.appendChild(hunkHead);

      const diffSegs = computeWordDiff(item.before, item.after);
      const isCompactInline = item.before.length <= 48 && item.after.length <= 48 && !item.before.includes('\n') && !item.after.includes('\n');
      if (isCompactInline) {
        hunk.classList.add('is-inline');
        const inlineRow = el('div', 'cui-diff-inline');
        const delSpan = el('del', 'cui-diff-del', item.before || '—');
        const arrow = el('span', 'cui-diff-arrow', '→');
        arrow.setAttribute('aria-hidden', 'true');
        const insSpan = el('ins', 'cui-diff-ins', item.after || '—');
        inlineRow.append(delSpan, arrow, insSpan);
        hunk.appendChild(inlineRow);
      } else {
        const grid = el('div', 'cui-diff-panes');

        const beforePane = el('div', 'cui-diff-pane is-before');
        beforePane.appendChild(el('div', 'cui-diff-pane-label', beforeLabel));
        const beforeBody = el('div', 'cui-diff-pane-body');
        if (diffSegs.before.length) {
          for (const seg of diffSegs.before) {
            if (seg.op === 'del') beforeBody.appendChild(el('del', 'cui-diff-del', seg.text));
            else beforeBody.appendChild(document.createTextNode(seg.text));
          }
        } else {
          beforeBody.appendChild(el('span', 'cui-diff-empty', '—'));
        }
        beforePane.appendChild(beforeBody);

        const afterPane = el('div', 'cui-diff-pane is-after');
        afterPane.appendChild(el('div', 'cui-diff-pane-label', afterLabel));
        const afterBody = el('div', 'cui-diff-pane-body');
        if (diffSegs.after.length) {
          for (const seg of diffSegs.after) {
            if (seg.op === 'ins') afterBody.appendChild(el('ins', 'cui-diff-ins', seg.text));
            else afterBody.appendChild(document.createTextNode(seg.text));
          }
        } else {
          afterBody.appendChild(el('span', 'cui-diff-empty', '—'));
        }
        afterPane.appendChild(afterBody);

        grid.append(beforePane, afterPane);
        hunk.appendChild(grid);
      }
      if (item.note) hunk.appendChild(el('div', 'cui-diff-note', item.note));
      list.appendChild(hunk);
    }

    wrap.appendChild(list);
    updateSummary(false);
    return wrap;
  }

  const CHECK_SEV_LABELS: Record<string, string> = {
    blocker: 'Blocker',
    warn: 'Warn',
    info: 'Info',
  };

  function renderChecklist(spec, { streaming = false, emitState = null } = {}) {
    const { items } = spec;
    const wrap = el('div', 'cui-checklist');

    const progressHead = el('div', 'cui-check-progress');
    const progressText = el('span', 'cui-check-progress-text');
    progressText.setAttribute('aria-live', 'polite');
    const blockerText = el('span', 'cui-check-blocker-text');
    progressHead.append(progressText, blockerText);

    const barTrack = el('div', 'cui-check-bar-track');
    const barFill = el('div', 'cui-check-bar-fill');
    barTrack.appendChild(barFill);

    const state = items.map((it) => Boolean(it.checked));

    const updateProgress = (notify = false) => {
      const checked: string[] = [];
      const unchecked: string[] = [];
      let openBlockers = 0;
      items.forEach((it, idx) => {
        if (state[idx]) {
          checked.push(it.label);
        } else {
          unchecked.push(it.label);
          if (it.severity === 'blocker') openBlockers += 1;
        }
      });
      const done = checked.length;
      const total = items.length;
      const remaining = total - done;
      const pct = total > 0 ? (done / total) * 100 : 0;

      progressText.textContent = `${done} / ${total} done`;
      blockerText.textContent = openBlockers > 0
        ? `${openBlockers} ${openBlockers === 1 ? 'blocker' : 'blockers'} open`
        : (remaining === 0 ? 'All clear' : '');
      blockerText.className = `cui-check-blocker-text${openBlockers > 0 ? ' is-blocker' : remaining === 0 ? ' is-clear' : ''}`;
      barFill.style.width = `${pct.toFixed(1)}%`;
      barFill.classList.toggle('is-complete', remaining === 0);

      if (notify && emitState) {
        const suffix = openBlockers > 0
          ? `, ${openBlockers} ${openBlockers === 1 ? 'blocker' : 'blockers'} open`
          : (remaining === 0 ? ', all clear' : '');
        emitState(`${done}/${total} checked${suffix}`, {
          checked,
          unchecked,
          done,
          total,
          remaining,
          openBlockers,
        });
      }
    };

    const list = el('div', 'cui-check-list');
    items.forEach((item, idx) => {
      const row = el('label', `cui-check-row${state[idx] ? ' is-checked' : ''}${item.severity ? ` is-sev-${item.severity}` : ''}`);
      row.dataset.checkId = item.id;

      const input = document.createElement('input');
      input.type = 'checkbox';
      input.className = 'cui-check-input';
      input.checked = state[idx];
      if (streaming) input.disabled = true;

      const body = el('span', 'cui-check-body');
      body.appendChild(el('span', 'cui-check-label', item.label));
      if (item.detail) body.appendChild(el('span', 'cui-check-detail', item.detail));

      const tags = el('span', 'cui-check-tags');
      if (item.severity && CHECK_SEV_LABELS[item.severity]) {
        tags.appendChild(el('span', `cui-check-sev is-${item.severity}`, CHECK_SEV_LABELS[item.severity]));
      }
      if (item.badge) {
        tags.appendChild(el('span', 'cui-check-badge', item.badge));
      }

      input.addEventListener('change', () => {
        if (streaming) return;
        state[idx] = input.checked;
        row.classList.toggle('is-checked', input.checked);
        updateProgress(true);
      });

      row.append(input, body);
      if (tags.childNodes.length) row.appendChild(tags);
      list.appendChild(row);
    });

    wrap.append(progressHead, barTrack, list);
    updateProgress(false);
    return wrap;
  }

  function renderLeafBody(spec: any, { openExternal, onPrefillPrompt, onSecureSave, getSecureRecipients, fetchMapTile, streaming = false, store = null, emitState = null }: { openExternal?: any; onPrefillPrompt?: any; onSecureSave?: any; getSecureRecipients?: any; fetchMapTile?: any; streaming?: boolean; store?: any; emitState?: any } = {}) {
    if (spec.type === 'secure') return renderSecure(spec, { onSecureSave, getSecureRecipients, streaming });
    if (spec.type === 'chart') return renderChart(spec);
    if (spec.type === 'plot') return renderPlot(spec, { streaming, store, emitState });
    if (spec.type === 'calc') return renderCalc(spec, { streaming, store, emitState });
    if (spec.type === 'metric') return renderMetric(spec, { store });
    if (spec.type === 'compare') return renderCompare(spec, { streaming });
    if (spec.type === 'flowchart') return renderFlowchart(spec, { streaming });
    if (spec.type === 'map') return renderMap(spec, { openExternal, fetchMapTile, streaming });
    if (spec.type === 'timeline') return renderTimeline(spec, { streaming, emitState });
    if (spec.type === 'diff') return renderDiff(spec, { streaming, emitState });
    if (spec.type === 'checklist') return renderChecklist(spec, { streaming, emitState });
    return null;
  }

  function renderGroup(spec: any, { openExternal, onPrefillPrompt, fetchMapTile, streaming = false, store = null, onStateChange = null, blockId = '' }: { openExternal?: any; onPrefillPrompt?: any; fetchMapTile?: any; streaming?: boolean; store?: any; onStateChange?: any; blockId?: string } = {}) {
    const groupStore = store || createNumericStore(spec.state);
    for (const child of spec.items) {
      if (child.type === 'plot' && Array.isArray(child.params)) {
        for (const p of child.params) groupStore.seed(p.name, p.value);
      } else if (child.type === 'calc' && Array.isArray(child.inputs)) {
        for (const inp of child.inputs) groupStore.seed(inp.name, inp.value);
      }
    }

    const wrap = el('div', `cui-group cui-group-${spec.layout}`);

    const buildSubcard = (child, { showTitle = true, childIndex = 0 } = {}) => {
      const sub = el('div', `cui-subcard cui-type-${child.type}${child.variant ? ` cui-variant-${child.variant}` : ''}`);
      sub.dataset.cuiType = child.type;
      if (!streaming && ['chart', 'plot', 'flowchart', 'timeline'].includes(child.type)) sub.tabIndex = 0;
      if (showTitle && (child.title || child.subtitle || child.headline || child.delta || child.badge)) {
        const subHead = el('div', 'cui-subhead');
        const subTitles = el('div', 'cui-titles');
        if (child.title || child.delta) {
          const tRow = el('div', 'cui-title-row');
          if (child.title) tRow.appendChild(el('div', 'cui-subtitle-head', String(child.title)));
          if (child.delta) {
            const rawDelta = String(child.delta);
            const inferred = rawDelta.startsWith('+') ? 'up' : (rawDelta.startsWith('-') || rawDelta.startsWith('−') ? 'down' : 'neutral');
            const trendKey = child.deltaTrend === 'positive' ? 'up' : child.deltaTrend === 'negative' ? 'down' : (child.deltaTrend || inferred);
            tRow.appendChild(el('span', `cui-head-delta is-${trendKey}`, rawDelta));
          }
          subTitles.appendChild(tRow);
        }
        if (child.headline) {
          const heroRow = el('div', 'cui-hero-row is-compact');
          heroRow.appendChild(el('span', 'cui-hero-val', String(child.headline)));
          if (child.subtitle) heroRow.appendChild(el('span', 'cui-hero-sub', String(child.subtitle)));
          subTitles.appendChild(heroRow);
        } else if (child.subtitle) {
          subTitles.appendChild(el('div', 'cui-subtitle', String(child.subtitle)));
        }
        subHead.appendChild(subTitles);
        if (child.badge) subHead.appendChild(el('span', 'cui-head-badge', String(child.badge)));
        sub.appendChild(subHead);
      }
      const childEmitState = typeof onStateChange === 'function'
        ? (summary: string, values: Record<string, unknown>) => {
          if (streaming) return;
          const fallbackTitle = child.type ? child.type[0].toUpperCase() + child.type.slice(1) : 'Widget';
          const title = String(child.title || child.tabLabel || spec.title || fallbackTitle).trim().slice(0, 64);
          try {
            onStateChange({
              blockId: `${blockId || 'cui-grp'}:${childIndex}`,
              title,
              type: child.type,
              summary: String(summary || '').trim(),
              values: values && typeof values === 'object' ? values : {},
            });
          } catch {   }
        }
        : null;
      const childBody = renderLeafBody(child, { openExternal, onPrefillPrompt, fetchMapTile, streaming, store: groupStore, emitState: childEmitState });
      if (childBody) sub.appendChild(childBody);
      if (child.type === 'chart' && child.note) sub.appendChild(el('div', 'cui-card-note', String(child.note)));
      const childActions = renderActions(child.actions, groupStore, { onPrefillPrompt, streaming });
      if (childActions) sub.appendChild(childActions);
      return sub;
    };

    if (spec.layout === 'tabs') {
      const tabBar = el('div', 'cui-tabs');
      tabBar.setAttribute('role', 'tablist');
      const panels = [];
      const tabButtons = [];
      const groupUid = `cui-t-${Math.random().toString(36).slice(2, 8)}`;

      const activate = (idx) => {
        tabButtons.forEach((btn, i) => {
          const active = i === idx;
          btn.setAttribute('aria-selected', String(active));
          btn.tabIndex = active ? 0 : -1;
          btn.classList.toggle('is-active', active);
          panels[i].hidden = !active;
        });
      };

      spec.items.forEach((child, idx) => {
        const tabId = `${groupUid}-tab-${idx}`;
        const panelId = `${groupUid}-panel-${idx}`;
        const btn = el('button', `cui-tab${idx === 0 ? ' is-active' : ''}`, child.tabLabel);
        btn.type = 'button';
        btn.id = tabId;
        btn.setAttribute('role', 'tab');
        btn.setAttribute('aria-selected', idx === 0 ? 'true' : 'false');
        btn.setAttribute('aria-controls', panelId);
        btn.tabIndex = idx === 0 ? 0 : -1;
        btn.dataset.tabIndex = String(idx);
        btn.addEventListener('click', () => activate(idx));
        btn.addEventListener('keydown', (e) => {
          let next = null;
          if (e.key === 'ArrowRight') next = (idx + 1) % tabButtons.length;
          else if (e.key === 'ArrowLeft') next = (idx - 1 + tabButtons.length) % tabButtons.length;
          else if (e.key === 'Home') next = 0;
          else if (e.key === 'End') next = tabButtons.length - 1;
          if (next !== null) {
            e.preventDefault();
            activate(next);
            tabButtons[next].focus();
          }
        });
        tabButtons.push(btn);
        tabBar.appendChild(btn);

        const panel = el('div', 'cui-tab-panel');
        panel.id = panelId;
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', tabId);
        panel.hidden = idx !== 0;
        panel.appendChild(buildSubcard(child, { showTitle: Boolean(child.subtitle), childIndex: idx }));
        panels.push(panel);
      });

      wrap.append(tabBar, ...panels);
      return wrap;
    }

    spec.items.forEach((child, idx) => {
      wrap.appendChild(buildSubcard(child, { showTitle: true, childIndex: idx }));
    });
    return wrap;
  }

  /**
   * Renders a fenced `clanker-ui` block into a DOM element.
   * When `complete` is false (streaming), progressively renders healed partial JSON once valid
   * items arrive, falling back to an informative `.cui-pending` pill until enough data is present.
   * Returns a DOM node (or `null` when callers should fall back to a plain code block).
   */
  // Keep the original fence out of transcript selection and copy operations.
  const blockSources = new WeakMap<HTMLElement, string>();

  // PowerPoint has no webview stylesheet or HTML layout engine. Keep paths and
  // gradients as vectors, and turn HTML labels, keys and tracks into SVG too.
  function chartSvg(card: HTMLElement) {
    const bounds = card.getBoundingClientRect();
    const pad = 16;
    const width = Math.ceil(bounds.width) + 2 * pad;
    const height = Math.ceil(bounds.height) + 2 * pad;
    const out = svgEl('svg', { width, height, viewBox: `0 0 ${width} ${height}`, 'font-family': 'Arial, sans-serif' });
    const theme = getComputedStyle(card);
    const background = theme.getPropertyValue('--cui-surface').trim() || '#111216';
    // Normalize color-mix(), alpha and wide-gamut theme colors to SVG 1.1 paints.
    const pixel = document.createElement('canvas');
    pixel.width = pixel.height = 1;
    const ctx = pixel.getContext('2d', { willReadFrequently: true });
    const colors = new Map<string, Uint8ClampedArray>();
    function paint(node: Element, key: string, value: string, opacity = 1) {
      if (!value || value === 'none') return node.setAttribute(key, 'none');
      if (value.startsWith('url(')) {
        const id = /#([\w-]+)/.exec(value)?.[1];
        if (id) node.setAttribute(key, `url(#${id})`);
        return;
      }
      if (!colors.has(value)) {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = value;
        ctx.fillRect(0, 0, 1, 1);
        colors.set(value, ctx.getImageData(0, 0, 1, 1).data);
      }
      const [r, g, b, a] = colors.get(value);
      node.setAttribute(key, `rgb(${r},${g},${b})`);
      if (a !== 255 || opacity !== 1) node.setAttribute(key === 'stop-color' ? 'stop-opacity' : key + '-opacity', String(a / 255 * opacity));
    }
    const paper = svgEl('rect', { width, height });
    paint(paper, 'fill', background);
    out.append(paper);
    function font(node: Element, style: CSSStyleDeclaration) {
      node.setAttribute('font-size', String(parseFloat(style.fontSize)));
      node.setAttribute('font-weight', Number(style.fontWeight) >= 550 ? 'bold' : 'normal');
    }
    function vector(src: Element): Element | null {
      if (src.matches('.cui-pt-hit,.cui-pt-hover,.cui-crosshair,.cui-plot-dot')) return null;
      const style = getComputedStyle(src);
      if (style.visibility === 'hidden' || style.display === 'none') return null;
      const node = svgEl(src.localName);
      for (const attr of Array.from(src.attributes)) {
        if (/^(id|d|viewBox|preserveAspectRatio|x[12]?|y[12]?|c[xy]|r[xy]?|width|height|points|transform|offset|gradientUnits|patternUnits|patternTransform|text-anchor|dominant-baseline|fill-rule)$/.test(attr.name)
          || (attr.name === 'clip-path' && /^url\(#[\w-]+\)$/.test(attr.value))) node.setAttribute(attr.name, attr.value);
      }
      if (src.localName === 'stop') paint(node, 'stop-color', style.stopColor, Number(style.stopOpacity));
      if (src.matches('path,rect,line,circle,ellipse,polyline,polygon,text')) {
        paint(node, 'fill', style.fill, Number(style.fillOpacity));
        paint(node, 'stroke', style.stroke, Number(style.strokeOpacity));
        if (style.stroke !== 'none') {
          for (const key of ['stroke-width','stroke-dasharray','stroke-dashoffset','stroke-linejoin','stroke-linecap','paint-order']) {
            node.setAttribute(key, style.getPropertyValue(key).replaceAll('px', ''));
          }
        }
      }
      if (style.opacity !== '1' && !src.matches('.cui-bar,.cui-donut-seg')) node.setAttribute('opacity', style.opacity);
      if (src.localName === 'text') {
        font(node, style);
        node.textContent = src.textContent;
      }
      for (const child of Array.from(src.children)) {
        const copy = vector(child);
        if (copy) node.appendChild(copy);
      }
      return node;
    }
    const left = (rect: DOMRect) => rect.left - bounds.left + pad;
    const top = (rect: DOMRect) => rect.top - bounds.top + pad;
    function label(text: Text, style: CSSStyleDeclaration) {
      // Preserve wrapping without relying on SVG text layout support in Office.
      const range = document.createRange();
      range.selectNodeContents(text);
      const lines = range.getClientRects();
      let start = 0;
      for (let i = 0; i < lines.length; i++) {
        const rect = lines[i];
        let end = text.length;
        if (i + 1 < lines.length) {
          let lo = start;
          while (lo < end) {
            const mid = Math.ceil((lo + end) / 2);
            range.setEnd(text, mid);
            if (range.getClientRects().length > i + 1) end = mid - 1;
            else lo = mid;
          }
        }
        const t = svgEl('text', { x: left(rect), y: top(rect) + rect.height / 2 + parseFloat(style.fontSize) * 0.34 });
        font(t, style);
        paint(t, 'fill', style.color);
        t.textContent = text.data.slice(start, end).trim();
        start = end;
        out.append(t);
      }
    }
    function visit(src: Element) {
      if (src.matches('.cui-actions,.cui-head-tools,.cui-readout,.cui-controls,.cui-tl-detail,[hidden]')) return;
      const box = src.getBoundingClientRect();
      if (!box.width || !box.height) return;
      const pos = { x: left(box), y: top(box), width: box.width, height: box.height };
      if (src instanceof SVGSVGElement) {
        const copy = vector(src);
        if (copy) {
          for (const [k,v] of Object.entries(pos)) copy.setAttribute(k, String(v));
          out.append(copy);
        }
        return;
      }
      const style = getComputedStyle(src);
      if (style.backgroundColor !== 'rgba(0, 0, 0, 0)' || src.matches('.cui-flow-node')) {
        const rect = svgEl('rect', { ...pos, rx: Math.min(box.height / 2, box.width / 2, parseFloat(style.borderRadius) || 0) });
        paint(rect, 'fill', style.backgroundColor);
        if (src.matches('.cui-flow-node,.cui-dumbbell-dot.is-before')) paint(rect, 'stroke', style.borderTopColor);
        out.append(rect);
      }
      for (const child of Array.from(src.childNodes)) {
        if (child instanceof Text && child.data.trim()) label(child, style);
        else if (child instanceof Element) visit(child);
      }
    }
    visit(card);
    return new XMLSerializer().serializeToString(out).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  }


  function render(rawCode, { complete = true, openExternal = null, onPrefillPrompt = null, onSecureSave = null, getSecureRecipients = null, fetchMapTile = null, buildFallback = null, onStateChange = null, blockId = null } = {}) {
    const streaming = !complete;
    const parsed = streaming ? parsePartialSpec(rawCode) : parseSpec(rawCode);
    if (!parsed.ok) {
      if (streaming) {
        const pending = el('div', 'cui-pending');
        pending.append(el('span', 'cui-pending-dot'), el('span', 'cui-pending-text', 'Rendering visual…'));
        return pending;
      }
      return typeof buildFallback === 'function' ? buildFallback() : null;
    }

    const prepared = prepareSpec(parsed.spec);
    if (!prepared.ok) {
      if (streaming) {
        const title = parsed.spec.title ? String(parsed.spec.title).trim().slice(0, 48) : '';
        const pending = el('div', 'cui-pending');
        pending.append(
          el('span', 'cui-pending-dot'),
          el('span', 'cui-pending-text', title ? `Rendering ${parsed.spec.type} · ${title}…` : `Rendering ${parsed.spec.type}…`),
        );
        return pending;
      }
      return typeof buildFallback === 'function' ? buildFallback() : null;
    }

    const spec = prepared.normalized;
    const resolvedBlockId = typeof blockId === 'string' && blockId.trim() ? blockId.trim() : nextUid('blk');
    const blockStore = createNumericStore(spec.type === 'group' ? spec.state : null);
    const emitState = typeof onStateChange === 'function'
      ? (summary: string, values: Record<string, unknown>) => {
        if (streaming) return;
        const fallbackTitle = spec.type ? spec.type[0].toUpperCase() + spec.type.slice(1) : 'Widget';
        const title = String(spec.title || fallbackTitle).trim().slice(0, 64);
        try {
          onStateChange({
            blockId: resolvedBlockId,
            title,
            type: spec.type,
            summary: String(summary || '').trim(),
            values: values && typeof values === 'object' ? values : {},
          });
        } catch {   }
      }
      : null;

    let body;
    try {
      if (spec.type === 'group') body = renderGroup(spec, { openExternal, onPrefillPrompt, fetchMapTile, streaming, store: blockStore, onStateChange, blockId: resolvedBlockId });
      else body = renderLeafBody(spec, { openExternal, onPrefillPrompt, onSecureSave, getSecureRecipients, fetchMapTile, streaming, store: blockStore, emitState });
      if (!body) return typeof buildFallback === 'function' ? buildFallback() : null;
    } catch {
      if (streaming) {
        const pending = el('div', 'cui-pending');
        pending.append(el('span', 'cui-pending-dot'), el('span', 'cui-pending-text', `Rendering ${spec.type}…`));
        return pending;
      }
      return typeof buildFallback === 'function' ? buildFallback() : null;
    }

    const card = el('section', `cui-card cui-type-${spec.type}${spec.type === 'chart' && spec.variant ? ` cui-variant-${spec.variant}` : ''}${spec.type === 'group' ? ` cui-layout-${spec.layout}` : ''}${streaming ? ' is-streaming' : ''}`);
    card.dataset.cuiType = spec.type;
    card.dataset.cuiBlockId = resolvedBlockId;
    if (streaming) card.dataset.cuiStreaming = '1';
    const head = el('header', 'cui-head');
    const titles = el('div', 'cui-titles');
    if (spec.title || spec.delta) {
      const titleRow = el('div', 'cui-title-row');
      if (spec.title) {
        const iconKey = spec.type === 'chart' ? (spec.variant || 'bar') : spec.type;
        const headIconPaths: Record<string, string[]> = {
          metric: ['M8 2.2a5.8 5.8 0 1 0 5.8 5.8', 'M6 8.2l1.6 1.6L11.5 6'],
          bar: ['M2.8 8.8h2.6v4.4H2.8z', 'M6.7 3.8h2.6v9.4H6.7z', 'M10.6 6.2h2.6v7H10.6z', 'M2.2 13.2h11.6'],
          hbar: ['M2.8 3.2h8.2v2.4H2.8z', 'M2.8 6.8h10.4v2.4H2.8z', 'M2.8 10.4h5.6v2.4H2.8z'],
          line: ['M2.5 11.2l3.4-3.6 3.1 2.2 4.5-5.2'],
          area: ['M2.5 12.6V9.2l3.5-3.2 3.2 2.4 4.3-4.6v8.8z'],
          donut: ['M8 2.4a5.6 5.6 0 1 0 5.6 5.6H10a2 2 0 1 1-2-2V2.4z', 'M10 2.8a5.4 5.4 0 0 1 3.2 3.2H10V2.8z'],
          stacked: ['M5.5 4.2h6.8v6.8H5.5z', 'M3.6 7.4v4.4h4.4'],
          waterfall: ['M2.6 13.2h10.8', 'M4.2 13.2V5', 'M8 13.2V7.8', 'M11.8 13.2V3.6'],
          dumbbell: ['M8 2.4a5.6 5.6 0 1 0 0 11.2a5.6 5.6 0 1 0 0-11.2', 'M8 5v3.2l2.1 1.4'],
          calc: ['M3.5 2.4h9a1.2 1.2 0 0 1 1.2 1.2v8.8a1.2 1.2 0 0 1-1.2 1.2h-9a1.2 1.2 0 0 1-1.2-1.2V3.6a1.2 1.2 0 0 1 1.2-1.2z', 'M5.2 5.4h5.6', 'M5.5 8.6h.8', 'M8 8.6h.8', 'M10.5 8.6h.8', 'M5.5 11h.8', 'M8 11h2.8'],
          plot: ['M3.5 11.8c1.4 0 2-1.4 2.4-3.8l.6-3.2c.3-1.4 1-2 2.1-2', 'M4.2 6.8h3.8', 'M9.6 7.4l3.2 3.8', 'M12.8 7.4l-3.2 3.8'],
          compare: ['M2.8 3.2h10.4v9.6H2.8z', 'M8 3.2v9.6'],
          map: ['M2.6 4.4l3.6-1.4 3.6 1.4 3.6-1.4v8.6l-3.6 1.4-3.6-1.4-3.6 1.4z', 'M6.2 3v8.6', 'M9.8 4.4V13'],
          group: ['M3 4.2h10v3H3z', 'M3 8.8h10v3H3z'],
          flowchart: ['M6 2.6h4v3H6z', 'M2.4 10.4h4v3h-4z', 'M9.6 10.4h4v3h-4z', 'M8 5.6v2.2', 'M4.4 10.4V8.8a1 1 0 0 1 1-1h5.2a1 1 0 0 1 1 1v1.6'],
          timeline: ['M2.6 10.8l3.5-4.4 3.2 3 4.1-4.6'],
          diff: ['M4.2 4.2a1.3 1.3 0 1 0 0 2.6a1.3 1.3 0 1 0 0-2.6', 'M11.8 9.2a1.3 1.3 0 1 0 0 2.6a1.3 1.3 0 1 0 0-2.6', 'M7.5 5.5h3.2a1.1 1.1 0 0 1 1.1 1.1v2.6', 'M8.5 10.5H5.3a1.1 1.1 0 0 1-1.1-1.1V6.8'],
          checklist: ['M3.2 3.2h9.6v9.6H3.2z', 'M5.6 8.2l1.6 1.6 3.2-3.4'],
          secure: ['M4.4 7.4h7.2v5.4H4.4z', 'M5.8 7.4V5.6a2.2 2.2 0 1 1 4.4 0v1.8'],
        };
        const paths = headIconPaths[iconKey];
        if (paths) {
          const icoWrap = el('span', 'cui-title-icon');
          icoWrap.setAttribute('aria-hidden', 'true');
          icoWrap.appendChild(svgIcon(paths));
          titleRow.appendChild(icoWrap);
        }
        titleRow.appendChild(el('div', 'cui-title', String(spec.title)));
      }
      if (spec.delta) {
        const rawDelta = String(spec.delta);
        const inferred = rawDelta.startsWith('+') ? 'up' : (rawDelta.startsWith('-') || rawDelta.startsWith('−') ? 'down' : 'neutral');
        const trendKey = spec.deltaTrend === 'positive' ? 'up' : spec.deltaTrend === 'negative' ? 'down' : (spec.deltaTrend || inferred);
        titleRow.appendChild(el('span', `cui-head-delta is-${trendKey}`, rawDelta));
      }
      titles.appendChild(titleRow);
    }
    if (spec.headline) {
      const heroRow = el('div', 'cui-hero-row');
      heroRow.appendChild(el('span', 'cui-hero-val', String(spec.headline)));
      if (spec.subtitle) heroRow.appendChild(el('span', 'cui-hero-sub', String(spec.subtitle)));
      titles.appendChild(heroRow);
    } else if (spec.subtitle) {
      titles.appendChild(el('div', 'cui-subtitle', String(spec.subtitle)));
    }
    const tools = el('div', 'cui-head-tools');
    if (streaming) {
      const live = el('span', 'cui-stream-pill');
      live.append(el('span', 'cui-pending-dot'), document.createTextNode('Live'));
      tools.appendChild(live);
    } else if (prepared.skipped > 0) {
      const warn = el('span', 'cui-warn', `${prepared.skipped} skipped`);
      warn.dataset.skipped = String(prepared.skipped);
      warn.title = prepared.warnings.join('\n');
      tools.appendChild(warn);
    }
    if (body.cuiHeadTool) tools.appendChild(body.cuiHeadTool);

    const actionsBar = renderActions(spec.actions, blockStore, { onPrefillPrompt, streaming });
    const noteEl = spec.type === 'chart' && spec.note ? el('div', 'cui-card-note', String(spec.note)) : null;

    if (!streaming) {
      blockSources.set(card, String(rawCode || '').trim());
      card.tabIndex = 0;
      card.setAttribute('aria-haspopup', 'menu');
    }
    if (spec.badge) tools.appendChild(el('span', 'cui-head-badge', String(spec.badge)));
    if (titles.childElementCount || tools.childElementCount) {
      head.append(titles, tools);
      card.appendChild(head);
    }
    card.appendChild(body);
    if (noteEl) card.appendChild(noteEl);
    if (actionsBar) card.appendChild(actionsBar);
    return card;
  }

  return {
    SUPPORTED_TYPES,
    MAX_JSON_BYTES,
    utf8ByteLength,
    compileMath,
    evalMath,
    haversineKm,
    buildMapLinks,
    healPartialJson,
    parseSpec,
    parsePartialSpec,
    prepareSpec,
    interpolateTemplate,
    parseCompareSortKey,
    computeWordDiff,
    createNumericStore,
    sourceFor: (card: HTMLElement) => blockSources.get(card),
    chartSvg,
    render,
  };
});
