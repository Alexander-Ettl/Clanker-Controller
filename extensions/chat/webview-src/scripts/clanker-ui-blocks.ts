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
    'slider',
    'sequence',
    'heatmap',
    'board',
    'cards',
    'svg',
    'widget',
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
      const column = Number.isInteger(raw.column) && raw.column >= 0
        ? Number(raw.column)
        : (typeof raw.column === 'string' && raw.column.trim() ? raw.column.trim().slice(0, 48) : undefined);
      actions.push({
        label,
        prompt,
        variant: raw.variant === 'primary' ? 'primary' : 'secondary',
        ...(column !== undefined ? { column } : {}),
      });
    }
    return actions;
  }

  function interpolateTemplate(template, state) {
    return String(template || '').replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (full, name) => {
      if (!state || !Object.prototype.hasOwnProperty.call(state, name)) return full;
      const raw = state[name];
      if (typeof raw === 'string') return raw;
      const val = Number(raw);
      if (!Number.isFinite(val)) return full;
      return formatNumber(val);
    });
  }

  function createNumericStore(initial = null) {
    const values = Object.create(null);
    const textValues = Object.create(null);
    if (initial && typeof initial === 'object') {
      for (const [k, v] of Object.entries(initial)) {
        if (sanitizeIdent(k) && isFiniteValue(v)) values[k] = Number(v);
      }
    }
    const listeners = new Set<(name: string, val: number, source: any) => void>();
    return {
      get: () => values,
      getTemplateVars: () => ({ ...values, ...textValues }),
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
      setText: (name, val) => {
        if (!sanitizeIdent(name)) return;
        const clean = typeof val === 'string' ? val.slice(0, 600) : '';
        if (clean) textValues[name] = clean;
        else delete textValues[name];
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
      const seamless = Boolean(spec.seamless);
      return { ok: true, skipped, warnings, normalized: { ...spec, type, layout, seamless, state, items, actions } };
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
      const max = isFiniteValue(spec.max) && Number(spec.max) > 0 ? Number(spec.max) : null;
      const tone = typeof spec.tone === 'string' ? spec.tone.trim().toLowerCase() : '';
      const rawData = Array.isArray(spec.data) ? spec.data : [];
      const rowLabels = rawData.length ? rawData.map((d: any) => (typeof d?.text === 'string' ? d.text.trim().slice(0, 24) : '')) : [];
      const status = spec.status && typeof spec.status === 'object' && typeof spec.status.text === 'string' && spec.status.text.trim()
        ? { text: spec.status.text.trim().slice(0, 140), tone: ['ok', 'warn', 'risk', 'info'].includes(String(spec.status.tone || '').toLowerCase()) ? String(spec.status.tone).toLowerCase() : 'ok' }
        : null;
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
          max,
          tone,
          rowLabels,
          status,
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
      const VALID_TONES = new Set(['accent', 'blue', 'ok', 'green', 'warn', 'amber', 'risk', 'red', 'violet', 'neutral']);
      const direction = String(spec.direction || 'TB').toUpperCase() === 'LR' ? 'LR' : 'TB';
      const ids = new Set<string>();
      const nodes = [];
      const edges = [];
      for (const n of spec.nodes) {
        if (typeof n?.id !== 'string' || !n.id.trim() || n.id.length > 64 || ids.has(n.id) ||
            typeof n.label !== 'string' || !n.label.trim() || n.label.length > 100) {
          return { ok: false, error: 'Each flowchart step needs a unique id and a short label.' };
        }
        const rawDetail = n.subtitle ?? n.detail;
        if (rawDetail != null && (typeof rawDetail !== 'string' || rawDetail.length > 220)) {
          return { ok: false, error: 'Flowchart step subtitle/detail must be a short string.' };
        }
        const rawTone = typeof n.tone === 'string' ? n.tone.trim().toLowerCase() : '';
        const tone = VALID_TONES.has(rawTone) ? rawTone : '';
        const svg = typeof n.svg === 'string' ? sanitizeBoardSvg(n.svg) : '';
        const chips = Array.isArray(n.chips)
          ? n.chips.slice(0, 8).map((c: any) => (typeof c === 'string' ? c.trim().slice(0, 24) : '')).filter(Boolean)
          : [];
        ids.add(n.id);
        nodes.push({
          id: n.id,
          label: n.label.trim(),
          detail: typeof rawDetail === 'string' ? rawDetail.trim() : '',
          decision: n.kind === 'decision',
          tone,
          svg,
          chips,
        });
      }
      for (const e of spec.edges) {
        const [from, to, label = ''] = Array.isArray(e) ? e : [e?.from, e?.to, e?.label];
        if ((Array.isArray(e) && e.length > 3) || !ids.has(from) || !ids.has(to) || from === to || typeof label !== 'string' || label.length > 40 ||
            edges.some(edge => edge.from === from && edge.to === to)) {
          return { ok: false, error: 'Flowchart edges must connect distinct known steps once.' };
        }
        edges.push({ from, to, label: label.trim() });
      }
      return { ok: true, skipped, warnings, normalized: { ...spec, type, direction, nodes, edges, actions } };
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

    if (type === 'slider') {
      if (containsForbiddenProtoKey(spec)) {
        return { ok: false, error: 'Slider block contains a forbidden prototype key.' };
      }
      const sanitizeImageSrc = (raw) => {
        const s = String(raw || '').trim().slice(0, 120000);
        if (!s) return '';
        if (/^data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i.test(s)) return s;
        if (/^https?:\/\//i.test(s) || /^javascript:/i.test(s) || /^data:/i.test(s)) return '';
        return s.replace(/^file:\/\//i, '');
      };
      const parseSide = (rawSide, fallbackLabel) => {
        if (rawSide && typeof rawSide === 'object' && !Array.isArray(rawSide)) {
          return {
            src: sanitizeImageSrc(rawSide.src ?? rawSide.path ?? rawSide.image ?? rawSide.url ?? ''),
            label: String(rawSide.label ?? fallbackLabel).trim().slice(0, 40) || fallbackLabel,
          };
        }
        return {
          src: sanitizeImageSrc(rawSide),
          label: fallbackLabel,
        };
      };
      const beforeObj = parseSide(spec.before, String(spec.beforeLabel || 'Before').trim().slice(0, 40) || 'Before');
      const afterObj = parseSide(spec.after, String(spec.afterLabel || 'After').trim().slice(0, 40) || 'After');
      if (typeof spec.beforeLabel === 'string' && spec.beforeLabel.trim()) beforeObj.label = spec.beforeLabel.trim().slice(0, 40);
      if (typeof spec.afterLabel === 'string' && spec.afterLabel.trim()) afterObj.label = spec.afterLabel.trim().slice(0, 40);
      if (!beforeObj.src || !afterObj.src) {
        return { ok: false, error: 'Slider block requires valid local paths or data:image URIs for both "before" and "after".' };
      }
      const rawInit = Number(spec.initial);
      const initial = Number.isFinite(rawInit) ? Math.max(0, Math.min(100, Math.round(rawInit))) : 50;
      const orientation = spec.orientation === 'vertical' ? 'vertical' : 'horizontal';
      const mode = ['split', 'side-by-side', 'onion'].includes(spec.mode) ? spec.mode : 'split';
      const note = typeof spec.note === 'string' ? spec.note.trim().slice(0, 240) : '';
      return {
        ok: true,
        skipped,
        warnings,
        normalized: {
          ...spec,
          type,
          before: beforeObj,
          after: afterObj,
          initial,
          orientation,
          mode,
          note,
          actions,
        },
      };
    }

    if (type === 'sequence') {
      if (containsForbiddenProtoKey(spec)) {
        return { ok: false, error: 'Sequence block contains a forbidden prototype key.' };
      }
      const VALID_KIND = new Set(['sync', 'async', 'reply']);
      const VALID_STATUS = new Set(['ok', 'done', 'warn', 'error', 'risk', 'info']);
      const rawActors = Array.isArray(spec.actors) ? spec.actors : (Array.isArray(spec.participants) ? spec.participants : []);
      const actors = [];
      const actorIds = new Set<string>();
      for (const [idx, raw] of rawActors.slice(0, 10).entries()) {
        const obj = typeof raw === 'string' ? { id: raw, label: raw } : raw;
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
          skip(`Actor ${idx + 1} invalid`);
          continue;
        }
        const label = String(obj.label ?? obj.name ?? obj.id ?? '').trim().slice(0, 44);
        const id = String(obj.id ?? obj.label ?? obj.name ?? '').trim().slice(0, 48);
        if (!id || !label || isForbiddenProtoKey(id)) {
          skip(`Actor ${idx + 1} missing id/label`);
          continue;
        }
        if (actorIds.has(id)) {
          skip(`Duplicate actor "${id}"`);
          continue;
        }
        actorIds.add(id);
        actors.push({
          id,
          label,
          detail: String(obj.detail ?? obj.role ?? '').trim().slice(0, 56),
        });
      }
      const ensureActor = (rawId) => {
        const id = String(rawId ?? '').trim().slice(0, 48);
        if (!id || isForbiddenProtoKey(id)) return '';
        if (!actorIds.has(id) && actors.length < 10) {
          actorIds.add(id);
          actors.push({ id, label: id.slice(0, 44), detail: '' });
        }
        return actorIds.has(id) ? id : '';
      };
      const rawMessages = Array.isArray(spec.messages) ? spec.messages : (Array.isArray(spec.steps) ? spec.steps : []);
      const messages = [];
      for (const [idx, raw] of rawMessages.slice(0, 40).entries()) {
        if (Array.isArray(raw)) {
          const from = ensureActor(raw[0]);
          const to = ensureActor(raw[1]);
          const label = String(raw[2] ?? '').trim().slice(0, 88);
          const rawKind = String(raw[3] ?? 'sync').trim().toLowerCase();
          if (!from || !to || !label) {
            skip(`Message ${idx + 1} invalid`);
            continue;
          }
          messages.push({
            id: `m-${messages.length + 1}`,
            from,
            to,
            label,
            detail: '',
            kind: VALID_KIND.has(rawKind) ? rawKind : 'sync',
            status: '',
            divider: '',
          });
          continue;
        }
        if (!raw || typeof raw !== 'object') {
          skip(`Message ${idx + 1} invalid`);
          continue;
        }
        if (typeof raw.divider === 'string' && raw.divider.trim() && !raw.from && !raw.to) {
          messages.push({
            id: `d-${messages.length + 1}`,
            from: '',
            to: '',
            label: '',
            detail: '',
            kind: 'divider',
            status: '',
            divider: raw.divider.trim().slice(0, 64),
          });
          continue;
        }
        const from = ensureActor(raw.from ?? raw.src);
        const to = ensureActor(raw.to ?? raw.dst);
        const label = String(raw.label ?? raw.text ?? '').trim().slice(0, 88);
        if (!from || !to || !label) {
          skip(`Message ${idx + 1} missing from/to/label`);
          continue;
        }
        const rawKind = String(raw.kind ?? raw.style ?? (raw.dashed ? 'reply' : 'sync')).trim().toLowerCase();
        const rawStatus = String(raw.status ?? '').trim().toLowerCase();
        messages.push({
          id: raw.id && !isForbiddenProtoKey(raw.id) ? String(raw.id).trim().slice(0, 48) : `m-${messages.length + 1}`,
          from,
          to,
          label,
          detail: String(raw.detail ?? raw.note ?? '').trim().slice(0, 200),
          kind: VALID_KIND.has(rawKind) ? rawKind : 'sync',
          status: VALID_STATUS.has(rawStatus) ? (rawStatus === 'done' ? 'ok' : rawStatus === 'risk' ? 'error' : rawStatus) : '',
          divider: '',
        });
      }
      if (actors.length < 2 || !messages.some((m) => m.kind !== 'divider')) {
        return { ok: false, error: 'Sequence block requires at least 2 actors and 1 message.' };
      }
      return {
        ok: true,
        skipped,
        warnings,
        normalized: { ...spec, type, actors, messages, actions },
      };
    }

    if (type === 'heatmap') {
      if (containsForbiddenProtoKey(spec)) {
        return { ok: false, error: 'Heatmap block contains a forbidden prototype key.' };
      }
      const VALID_SCALE = new Set(['blue', 'positive', 'green', 'risk', 'heat', 'diverging']);
      const rawScale = String(spec.scale || 'blue').trim().toLowerCase();
      const scale = VALID_SCALE.has(rawScale)
        ? (rawScale === 'green' ? 'positive' : rawScale === 'heat' ? 'risk' : rawScale)
        : 'blue';
      const unit = String(spec.unit || '').slice(0, 16);
      const prefix = String(spec.prefix || '').slice(0, 8);
      const decimals = Number.isInteger(spec.decimals) ? Math.max(0, Math.min(3, spec.decimals)) : undefined;
      const note = typeof spec.note === 'string' ? spec.note.trim().slice(0, 240) : '';

      let xLabels: string[] = [];
      let yLabels: string[] = [];
      let grid: Array<Array<{ value: number | null; note: string; label: string }>> = [];
      let calendarMode = false;

      if (Array.isArray(spec.cells) && spec.cells.length && !Array.isArray(spec.values)) {
        // Calendar / activity cells shorthand: [{ date: "YYYY-MM-DD", value, note }]
        const parsedCells: Array<{ ms: number; date: string; value: number; note: string }> = [];
        for (const [idx, cell] of spec.cells.slice(0, 371).entries()) {
          if (!cell || typeof cell !== 'object') { skip(`Cell ${idx + 1} invalid`); continue; }
          const ds = String(cell.date || '').trim();
          const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ds);
          if (!m || !isFiniteValue(cell.value)) { skip(`Cell ${idx + 1} invalid date/value`); continue; }
          const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
          if (Number.isNaN(dt.getTime())) { skip(`Cell ${idx + 1} invalid date`); continue; }
          parsedCells.push({ ms: dt.getTime(), date: ds, value: Number(cell.value), note: String(cell.note || '').trim().slice(0, 160) });
        }
        if (parsedCells.length) {
          calendarMode = true;
          parsedCells.sort((a, b) => a.ms - b.ms);
          const byDate = new Map(parsedCells.map((c) => [c.date, c]));
          const firstDt = new Date(parsedCells[0].ms);
          const lastDt = new Date(parsedCells[parsedCells.length - 1].ms);
          // Align to Monday of first week through Sunday of last week (capped to 26 weeks).
          const firstDow = (firstDt.getUTCDay() + 6) % 7;
          const startMs = firstDt.getTime() - firstDow * 864e5;
          const totalDays = Math.min(26 * 7, Math.ceil((lastDt.getTime() - startMs) / 864e5) + 1);
          const weeks = Math.max(1, Math.ceil(totalDays / 7));
          yLabels = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
          xLabels = [];
          grid = Array.from({ length: 7 }, () => []);
          const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
          let lastMonth = -1;
          let lastLabeledCol = -3;
          for (let w = 0; w < weeks; w += 1) {
            const weekDt = new Date(startMs + w * 7 * 864e5);
            const mon = weekDt.getUTCMonth();
            if (mon !== lastMonth && w - lastLabeledCol >= 2) {
              xLabels.push(MONTHS[mon]);
              lastLabeledCol = w;
            } else {
              xLabels.push('');
            }
            lastMonth = mon;
            for (let d = 0; d < 7; d += 1) {
              const cur = new Date(startMs + (w * 7 + d) * 864e5);
              const iso = cur.toISOString().slice(0, 10);
              const hit = byDate.get(iso);
              grid[d].push({
                value: hit ? hit.value : null,
                note: hit ? hit.note : '',
                label: iso,
              });
            }
          }
        }
      } else {
        const rawRows = Array.isArray(spec.values) ? spec.values.slice(0, 18) : (Array.isArray(spec.rows) ? spec.rows.slice(0, 18) : []);
        const rawX = Array.isArray(spec.xLabels) ? spec.xLabels : (Array.isArray(spec.columns) ? spec.columns : []);
        const rawY = Array.isArray(spec.yLabels) ? spec.yLabels : [];
        let maxCols = 0;
        for (const [rIdx, rawRow] of rawRows.entries()) {
          const rowArr = Array.isArray(rawRow) ? rawRow : (rawRow && typeof rawRow === 'object' && Array.isArray(rawRow.values) ? rawRow.values : null);
          if (!rowArr) { skip(`Row ${rIdx + 1} invalid`); continue; }
          const rowLabel = !Array.isArray(rawRow) && rawRow?.label
            ? String(rawRow.label).trim().slice(0, 32)
            : String(rawY[grid.length] ?? `Row ${grid.length + 1}`).trim().slice(0, 32);
          const parsedRow: Array<{ value: number | null; note: string; label: string }> = [];
          for (const rawCell of rowArr.slice(0, 24)) {
            if (rawCell === null || rawCell === undefined || rawCell === '') {
              parsedRow.push({ value: null, note: '', label: '' });
            } else if (typeof rawCell === 'object' && !Array.isArray(rawCell)) {
              const v = isFiniteValue(rawCell.value) ? Number(rawCell.value) : null;
              parsedRow.push({ value: v, note: String(rawCell.note || '').trim().slice(0, 160), label: String(rawCell.label || '').trim().slice(0, 40) });
            } else if (isFiniteValue(rawCell)) {
              parsedRow.push({ value: Number(rawCell), note: '', label: '' });
            } else {
              parsedRow.push({ value: null, note: '', label: '' });
            }
          }
          if (parsedRow.length) {
            maxCols = Math.max(maxCols, parsedRow.length);
            yLabels.push(rowLabel);
            grid.push(parsedRow);
          }
        }
        for (let c = 0; c < maxCols; c += 1) {
          xLabels.push(String(rawX[c] ?? `C${c + 1}`).trim().slice(0, 24));
        }
        for (const row of grid) {
          while (row.length < maxCols) row.push({ value: null, note: '', label: '' });
        }
      }

      const flatVals = grid.flat().map((c) => c.value).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      if (!grid.length || !xLabels.length || !flatVals.length) {
        return { ok: false, error: 'Heatmap block requires at least one numeric cell.' };
      }
      const dataMin = Math.min(...flatVals);
      const dataMax = Math.max(...flatVals);
      const min = isFiniteValue(spec.min) ? Number(spec.min) : dataMin;
      const max = isFiniteValue(spec.max) ? Number(spec.max) : dataMax;
      const midpoint = isFiniteValue(spec.midpoint) ? Number(spec.midpoint) : (scale === 'diverging' ? 0 : (min + max) / 2);
      const showValues = typeof spec.showValues === 'boolean' ? spec.showValues : (!calendarMode && xLabels.length <= 10 && yLabels.length <= 10);

      return {
        ok: true,
        skipped,
        warnings,
        normalized: {
          ...spec,
          type,
          xLabels,
          yLabels,
          grid,
          min,
          max: max === min ? min + 1 : max,
          midpoint,
          scale,
          unit,
          prefix,
          decimals,
          showValues,
          calendarMode,
          note,
          actions,
        },
      };
    }

    if (type === 'board') {
      if (containsForbiddenProtoKey(spec)) {
        return { ok: false, error: 'Board block contains a forbidden prototype key.' };
      }
      const rawItems = Array.isArray(spec.items) ? spec.items : (Array.isArray(spec.tiles) ? spec.tiles : []);
      if (!rawItems.length) return { ok: false, error: 'Board block requires a non-empty "items" array.' };

      const VALID_ASPECT = new Set(['wide', 'card', 'square', 'tall', 'auto']);
      const aspect = VALID_ASPECT.has(String(spec.aspect || 'wide').toLowerCase())
        ? String(spec.aspect || 'wide').toLowerCase()
        : 'wide';
      const VALID_GAP = new Set(['tight', 'normal', 'loose']);
      const gap = VALID_GAP.has(String(spec.gap || 'tight').toLowerCase())
        ? String(spec.gap || 'tight').toLowerCase()
        : 'tight';
      const VALID_META = new Set(['hover', 'always', 'none']);
      const showMeta = VALID_META.has(String(spec.showMeta || 'hover').toLowerCase())
        ? String(spec.showMeta || 'hover').toLowerCase()
        : 'hover';
      const selectable = spec.selectable !== false;
      const note = typeof spec.note === 'string' ? spec.note.trim().slice(0, 240) : '';

      const items: any[] = [];
      for (const [idx, raw] of rawItems.slice(0, 36).entries()) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
          if (typeof raw === 'string' && raw.trim()) {
            items.push({
              id: `tile-${idx + 1}`,
              text: raw.trim().slice(0, 120),
              bg: '',
              fg: '',
              font: 'grotesk',
              fontLabel: 'Grotesk',
              weight: null,
              italic: null,
              uppercase: false,
              lowercase: false,
              tracking: null,
              stretch: null,
              size: null,
              align: 'center',
              eyebrow: '',
              sub: '',
              badge: '',
              note: '',
              svg: '',
              selected: false,
            });
          } else {
            skip(`Tile ${idx + 1} invalid`);
          }
          continue;
        }
        const text = typeof raw.text === 'string' ? raw.text.trim().slice(0, 120)
          : (typeof raw.label === 'string' ? raw.label.trim().slice(0, 120) : '');
        const svg = typeof raw.svg === 'string' ? sanitizeBoardSvg(raw.svg) : '';
        if (!text && !svg) { skip(`Tile ${idx + 1} missing text`); continue; }
        const bg = sanitizeBoardBg(raw.bg ?? raw.background ?? raw.fill ?? '');
        const fg = sanitizeBoardColor(raw.fg ?? raw.color ?? raw.ink ?? '');
        const rawFont = typeof raw.font === 'string' ? raw.font.trim().slice(0, 64) : '';
        const weight = isFiniteValue(raw.weight) ? Math.max(100, Math.min(900, Math.round(Number(raw.weight) / 100) * 100)) : null;
        const italic = typeof raw.italic === 'boolean' ? raw.italic : null;
        const caseStr = String(raw.case || '').toLowerCase();
        const uppercase = raw.uppercase === true || caseStr === 'upper' || caseStr === 'uppercase';
        const lowercase = raw.lowercase === true || caseStr === 'lower' || caseStr === 'lowercase';
        const tracking = parseBoardTracking(raw.tracking);
        const stretch = isFiniteValue(raw.stretch) ? Math.max(0.7, Math.min(1.35, Number(raw.stretch))) : null;
        const size = parseBoardSize(raw.size);
        const align = String(raw.align || 'center').toLowerCase() === 'left' ? 'left' : 'center';
        items.push({
          id: sanitizeIdent(raw.id) || `tile-${idx + 1}`,
          text,
          bg,
          fg,
          font: rawFont,
          weight,
          italic,
          uppercase,
          lowercase,
          tracking,
          stretch,
          size,
          align,
          eyebrow: typeof raw.eyebrow === 'string' ? raw.eyebrow.trim().slice(0, 32) : '',
          sub: typeof raw.sub === 'string' ? raw.sub.trim().slice(0, 80) : (typeof raw.subtitle === 'string' ? raw.subtitle.trim().slice(0, 80) : ''),
          badge: typeof raw.badge === 'string' ? raw.badge.trim().slice(0, 20) : '',
          note: typeof raw.note === 'string' ? raw.note.trim().slice(0, 180) : '',
          svg,
          selected: Boolean(raw.selected),
        });
      }
      if (!items.length) return { ok: false, error: 'Board block requires at least one valid tile.' };
      const defaultCols = items.length <= 2 ? items.length : (items.length === 3 || items.length === 6 ? 3 : 4);
      const columns = Number.isInteger(spec.columns) ? Math.max(1, Math.min(6, spec.columns)) : defaultCols;

      return {
        ok: true,
        skipped,
        warnings,
        normalized: {
          ...spec,
          type,
          items,
          columns,
          aspect,
          gap,
          showMeta,
          selectable,
          note,
          actions,
        },
      };
    }

    if (type === 'cards') {
      if (containsForbiddenProtoKey(spec)) {
        return { ok: false, error: 'Cards block contains a forbidden prototype key.' };
      }
      const layout = String(spec.layout || 'list').toLowerCase() === 'grid' ? 'grid' : 'list';
      const note = typeof spec.note === 'string' ? spec.note.trim().slice(0, 240) : '';
      const rawItems = Array.isArray(spec.items) && spec.items.length
        ? spec.items
        : Array.isArray(spec.cards) && spec.cards.length
          ? spec.cards
          : (spec.title || spec.rating || spec.bars || spec.description || spec.body || spec.thumb || spec.image || spec.svg)
            ? [spec]
            : [];
      const singleMode = !Array.isArray(spec.items) && !Array.isArray(spec.cards) && rawItems.length === 1;
      const items: any[] = [];
      const VALID_THUMB_STYLE = new Set(['photo', 'contain', 'badge']);
      const VALID_TONES = new Set(['gold', 'amber', 'accent', 'ok', 'risk', 'info', 'neutral']);
      const safeExternalUrl = (u: any) => {
        const s = String(u || '').trim();
        return /^https?:\/\/[^\s"'<>]+$/i.test(s) ? s.slice(0, 600) : '';
      };

      for (const [idx, raw] of rawItems.slice(0, 16).entries()) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { skip(`Card ${idx + 1} invalid`); continue; }
        const cardTitle = String(raw.title ?? raw.name ?? raw.label ?? '').trim().slice(0, 120);
        const subtitle = String(raw.subtitle ?? raw.sub ?? raw.address ?? '').trim().slice(0, 160);
        const description = String(raw.description ?? raw.body ?? raw.text ?? '').trim().slice(0, 420);
        const meta = Array.isArray(raw.meta)
          ? raw.meta.slice(0, 4).map((m: any) => String(m ?? '').trim().slice(0, 120)).filter(Boolean)
          : (typeof raw.meta === 'string' && raw.meta.trim() ? [raw.meta.trim().slice(0, 120)] : []);
        const badge = typeof raw.badge === 'string' ? raw.badge.trim().slice(0, 32) : '';

        const thumbSrc = typeof (raw.thumb ?? raw.image) === 'string' ? String(raw.thumb ?? raw.image).trim().slice(0, 4096) : '';
        const thumbSvg = typeof (raw.svg ?? raw.iconSvg) === 'string' ? sanitizeBoardSvg(raw.svg ?? raw.iconSvg) : '';
        const thumbBg = sanitizeBoardBg(raw.thumbBg ?? raw.iconBg ?? '');
        const rawTs = String(raw.thumbStyle || (thumbSvg ? 'contain' : 'photo')).toLowerCase();
        const thumbStyle = VALID_THUMB_STYLE.has(rawTs) ? rawTs : 'photo';

        let rating: any = null;
        if (raw.rating && typeof raw.rating === 'object' && isFiniteValue(raw.rating.value)) {
          const val = Number(raw.rating.value);
          const maxR = isFiniteValue(raw.rating.max) && Number(raw.rating.max) > 0 ? Number(raw.rating.max) : 5;
          rating = {
            value: val,
            max: maxR,
            display: typeof raw.rating.display === 'string' && raw.rating.display.trim()
              ? raw.rating.display.trim().slice(0, 24)
              : `${val.toFixed(val % 1 === 0 ? 0 : 2)} / ${maxR}`,
            stars: isFiniteValue(raw.rating.stars) ? Math.max(0, Math.min(5, Number(raw.rating.stars))) : Math.max(0, Math.min(5, (val / maxR) * 5)),
            count: String(raw.rating.count ?? raw.rating.caption ?? raw.rating.sub ?? '').trim().slice(0, 120),
          };
        } else if (isFiniteValue(raw.rating)) {
          const val = Number(raw.rating);
          rating = {
            value: val,
            max: 5,
            display: `${val.toFixed(val % 1 === 0 ? 0 : 2)} / 5`,
            stars: Math.max(0, Math.min(5, val)),
            count: String(raw.ratingCount ?? raw.reviews ?? '').trim().slice(0, 120),
          };
        }

        const bars: any[] = [];
        if (Array.isArray(raw.bars)) {
          for (const b of raw.bars.slice(0, 10)) {
            if (!b || typeof b !== 'object' || !isFiniteValue(b.value)) continue;
            const bLabel = String(b.label ?? '').trim().slice(0, 48);
            if (!bLabel) continue;
            const bTone = VALID_TONES.has(String(b.tone || '').toLowerCase()) ? String(b.tone).toLowerCase() : 'gold';
            bars.push({
              label: bLabel,
              value: Math.max(0, Number(b.value)),
              max: isFiniteValue(b.max) && Number(b.max) > 0 ? Number(b.max) : null,
              text: typeof b.text === 'string' && b.text.trim() ? b.text.trim().slice(0, 24) : `${Number(b.value)}%`,
              tone: bTone,
              color: sanitizeBoardColor(b.color ?? ''),
            });
          }
        }

        const rawStatus = raw.verified ?? raw.status;
        const status = rawStatus && typeof rawStatus === 'object' && typeof rawStatus.text === 'string' && rawStatus.text.trim()
          ? { text: rawStatus.text.trim().slice(0, 140), tone: VALID_TONES.has(String(rawStatus.tone || '').toLowerCase()) ? String(rawStatus.tone).toLowerCase() : 'ok' }
          : (typeof rawStatus === 'string' && rawStatus.trim() ? { text: rawStatus.trim().slice(0, 140), tone: 'ok' } : null);

        const rawSource = raw.source;
        const source = rawSource && typeof rawSource === 'object' && typeof rawSource.label === 'string' && rawSource.label.trim()
          ? { label: rawSource.label.trim().slice(0, 48), url: safeExternalUrl(rawSource.url) }
          : (typeof rawSource === 'string' && rawSource.trim() ? { label: rawSource.trim().slice(0, 48), url: '' } : null);

        const links: Array<{ kind: 'url' | 'file' | 'download' | 'prompt'; label: string; target: string }> = [];
        const addLink = (kind: 'url' | 'file' | 'download' | 'prompt', obj: any, fallbackLabel: string) => {
          if (!obj) return;
          if (typeof obj === 'string' && obj.trim()) {
            const target = kind === 'url' ? safeExternalUrl(obj) : obj.trim().slice(0, 600);
            if (target) links.push({ kind, label: fallbackLabel, target });
            return;
          }
          if (typeof obj === 'object') {
            const rawTarget = obj.url ?? obj.path ?? obj.prompt ?? '';
            const target = kind === 'url' ? safeExternalUrl(rawTarget) : String(rawTarget).trim().slice(0, 600);
            const label = String(obj.label ?? fallbackLabel).trim().slice(0, 64) || fallbackLabel;
            if (target) links.push({ kind, label, target });
          }
        };
        addLink('url', raw.link ?? raw.url, 'Open link');
        addLink('download', raw.download, 'Download');
        addLink('file', raw.file, 'Open file');
        addLink('prompt', raw.promptAction ?? raw.action, 'Explore');
        if (Array.isArray(raw.links)) {
          for (const l of raw.links.slice(0, 4)) {
            if (!l || typeof l !== 'object') continue;
            if (l.url) addLink('url', l, 'Open');
            else if (l.download || l.kind === 'download') addLink('download', { label: l.label, path: l.path ?? l.download }, 'Download');
            else if (l.path) addLink('file', l, 'Open file');
            else if (l.prompt) addLink('prompt', l, 'Run');
          }
        }

        if (!cardTitle && !description && !rating && !bars.length && !thumbSrc && !thumbSvg) {
          skip(`Card ${idx + 1} empty`);
          continue;
        }
        items.push({
          title: cardTitle,
          titleUrl: safeExternalUrl(raw.titleUrl ?? (typeof raw.url === 'string' ? raw.url : '')),
          subtitle,
          meta,
          description,
          badge,
          thumbSrc,
          thumbSvg,
          thumbBg,
          thumbStyle,
          rating,
          bars,
          status,
          source,
          links,
        });
      }
      if (!items.length) return { ok: false, error: 'Cards block requires at least one valid card item.' };
      return {
        ok: true,
        skipped,
        warnings,
        normalized: {
          ...spec,
          type,
          title: singleMode ? '' : (typeof spec.title === 'string' ? spec.title.trim().slice(0, 96) : ''),
          layout,
          items,
          note,
          actions,
        },
      };
    }

    if (type === 'svg') {
      if (containsForbiddenProtoKey(spec)) {
        return { ok: false, error: 'SVG block contains a forbidden prototype key.' };
      }
      const rawSvg = typeof spec.svg === 'string' ? spec.svg.trim() : (typeof spec.markup === 'string' ? spec.markup.trim() : '');
      if (!rawSvg || rawSvg.length > 48 * 1024) {
        return { ok: false, error: 'SVG block requires a non-empty "svg" markup string (<= 48 KiB).' };
      }
      if (/<script|on[a-z]+\s*=|javascript:|foreignObject|iframe|embed|object|xlink:href|href\s*=\s*["']\s*(?!#)/i.test(rawSvg)) {
        return { ok: false, error: 'SVG block contains disallowed scripting or external link markup.' };
      }
      if (!/^<svg\b[^>]*>[\s\S]*<\/svg>$/i.test(rawSvg)) {
        return { ok: false, error: 'SVG block markup must be a single <svg>…</svg> element.' };
      }
      const params: any[] = [];
      if (Array.isArray(spec.params)) {
        for (const [idx, p] of spec.params.slice(0, 6).entries()) {
          if (!p || typeof p !== 'object') { skip(`Param ${idx + 1} invalid`); continue; }
          const name = String(p.name || `p${params.length + 1}`).replace(/[^a-zA-Z0-9_]/g, '') || `p${params.length + 1}`;
          if (FORBIDDEN_IDENT.has(name)) { skip(`Param "${name}" forbidden`); continue; }
          const min = clampNum(p.min, -1e6, 1e6, 0);
          const max = clampNum(p.max, -1e6, 1e6, 100);
          const lo = Math.min(min, max);
          const hi = Math.max(min, max);
          const step = clampNum(p.step, 1e-6, Math.max(1e-6, hi - lo), (hi - lo) / 100 || 1);
          const value = clampNum(p.value, lo, hi, (lo + hi) / 2);
          params.push({ name, label: String(p.label || name), min: lo, max: hi, step, value, prefix: String(p.prefix || ''), unit: String(p.unit || '') });
        }
      }
      const caption = typeof spec.caption === 'string' ? spec.caption.trim().slice(0, 240) : '';
      const note = typeof spec.note === 'string' ? spec.note.trim().slice(0, 240) : '';
      const maxHeight = isFiniteValue(spec.maxHeight) ? Math.max(120, Math.min(640, Math.round(Number(spec.maxHeight)))) : 440;
      return {
        ok: true,
        skipped,
        warnings,
        normalized: {
          ...spec,
          type,
          svg: rawSvg,
          params,
          caption,
          note,
          maxHeight,
          actions,
        },
      };
    }

    if (type === 'widget') {
      if (containsForbiddenProtoKey(spec)) {
        return { ok: false, error: 'Widget block contains a forbidden prototype key.' };
      }
      let html = typeof spec.html === 'string' ? spec.html : '';
      let css = typeof spec.css === 'string' ? spec.css : '';
      let js = typeof spec.js === 'string' ? spec.js : (typeof spec.script === 'string' ? spec.script : '');
      if (!html && typeof spec.code === 'string' && spec.code.trim()) {
        // Support combined "<style>...</style><div>...</div><script>...</script>" shorthand.
        let src = spec.code;
        src = src.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/gi, (_m, body) => { css += `\n${body}`; return ''; });
        src = src.replace(/<script\b[^>]*>([\s\S]*?)<\/script>/gi, (_m, body) => { js += `\n${body}`; return ''; });
        html = src.trim();
      }
      if (!html.trim() && !js.trim()) {
        return { ok: false, error: 'Widget block requires non-empty "html" or "code".' };
      }
      if (html.length + css.length + js.length > 56 * 1024) {
        return { ok: false, error: 'Widget source exceeds 56 KiB limit.' };
      }
      const height = isFiniteValue(spec.height) ? Math.max(80, Math.min(680, Math.round(Number(spec.height)))) : 260;
      const note = typeof spec.note === 'string' ? spec.note.trim().slice(0, 240) : '';
      return {
        ok: true,
        skipped,
        warnings,
        normalized: {
          ...spec,
          type,
          html: html.trim(),
          css: css.trim(),
          js: js.trim(),
          height,
          note,
          actions,
        },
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
    const quarter = mag !== 1 && norm > 2 && norm <= 2.5;
    const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : quarter ? 2.5 : norm <= 5 ? 5 : 10) * mag;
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

  const textWidth = (text) => String(text).length * 6.8;
  const fitText = (text, px) => {
    const max = Math.max(3, Math.floor(px / 6.8));
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  };
  const fitTick = (value, { prefix = '', unit = '' } = {}) => {
    const tight = unit.length === 1 ? unit : '';
    if (Math.abs(value) < 1e5) return formatNumber(value, { prefix, unit: tight });
    return `${prefix}${value.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 })}${tight}`;
  };

  // Lay the drawing out again at its real width instead of scaling it, so labels keep their size in narrow chats.
  function fluidSvg(label, draw, { className = '', maxWidth = 0 } = {}) {
    const svg = svgEl('svg', { class: `cui-svg${className ? ` ${className}` : ''}`, role: 'img', 'aria-label': label });
    if (maxWidth) svg.style.maxWidth = `${maxWidth}px`;
    let width = 0;
    const paint = (next) => {
      const w = Math.round(next);
      if (w < 120 || w === width) return;
      width = w;
      svg.replaceChildren();
      svg.setAttribute('viewBox', `0 0 ${w} ${draw(svg, w)}`);
    };
    paint(maxWidth ? Math.min(maxWidth, 420) : 420);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(([entry]) => paint(entry.contentRect.width)).observe(svg);
    return svg;
  }

  // Shared scale: values on the left, dashed grid lines, a solid base line and centred category labels.
  function chartFrame(svg, w, { ticks, tickLabel, labels, emphasis = -1, points = false, top = 24, plotH = 136 }) {
    const tickText = ticks.map(tickLabel);
    const left = Math.ceil(Math.max(...tickText.map(textWidth))) + 11;
    const plotW = w - left - 4;
    const yMin = ticks[0];
    const yMax = ticks[ticks.length - 1] === yMin ? yMin + 1 : ticks[ticks.length - 1];
    const base = top + plotH;
    const mapY = (v) => base - ((v - yMin) / (yMax - yMin)) * plotH;
    ticks.forEach((t, i) => {
      const y = mapY(t);
      svg.appendChild(svgEl('line', { x1: left, x2: w - 4, y1: y.toFixed(1), y2: y.toFixed(1), class: t === 0 || (i === 0 && yMin > 0) ? 'cui-axis-zero' : 'cui-grid-line' }));
      const text = svgEl('text', { x: left - 9, y: (y + 4).toFixed(1), 'text-anchor': 'end', class: 'cui-axis-label' });
      text.textContent = tickText[i];
      svg.appendChild(text);
    });

    const n = Math.max(1, labels.length);
    const inset = Math.min(plotW * 0.12, plotW / (2 * n));
    const step = points ? (n === 1 ? plotW : (plotW - 2 * inset) / (n - 1)) : plotW / n;
    const x = (i) => (points ? (n === 1 ? left + plotW / 2 : left + inset + i * step) : left + (i + 0.5) * step);
    const widest = Math.min(90, Math.max(...labels.map(textWidth), 1)) + 8;
    const stride = step >= Math.min(widest, 44) ? 1 : Math.ceil(widest / step);
    for (let i = 0; i < labels.length; i += stride) {
      // Each label owns the stretch around its mark, cut at the drawing's edges, so neighbours never meet.
      const from = Math.max(0, x(i) - (stride * step) / 2);
      const to = Math.min(w, x(i) + (stride * step) / 2);
      const label = fitText(labels[i], Math.max(to - from - 8, 20));
      const half = textWidth(label) / 2;
      const text = svgEl('text', { x: Math.max(half, Math.min(w - half, x(i))).toFixed(1), y: base + 21, 'text-anchor': 'middle', class: `cui-axis-label${i === emphasis ? ' is-emphasis' : ''}` });
      text.textContent = label;
      svg.appendChild(text);
    }
    return { left, right: w - 4, top, plotH, base, step, x, mapY, height: base + 28 };
  }

  function chartText(parent, text, x, y, className) {
    const node = svgEl('text', { x: x.toFixed(1), y: y.toFixed(1), 'text-anchor': 'middle', class: className });
    node.textContent = text;
    parent.appendChild(node);
  }

  function wireMark(node, group, marks, readout, text) {
    const show = () => {
      group.classList.add('has-active');
      marks.forEach((mark) => mark.classList.toggle('is-active', mark === node));
      readout.textContent = text;
    };
    const clear = () => {
      group.classList.remove('has-active');
      node.classList.remove('is-active');
      readout.textContent = '';
    };
    node.addEventListener('pointerenter', show);
    node.addEventListener('focus', show);
    node.addEventListener('pointerleave', clear);
    node.addEventListener('blur', clear);
    group.appendChild(node);
    marks.push(node);
  }

  function legendRow(entries) {
    const legend = el('div', 'cui-legend-inline');
    for (const entry of entries) {
      const chip = el('span', 'cui-legend-chip');
      const swatch = el('span', 'cui-swatch');
      swatch.style.background = entry.color;
      chip.append(swatch, el('span', 'cui-legend-series-name', entry.name));
      if (entry.value) chip.appendChild(el('span', 'cui-legend-series-val', entry.value));
      legend.appendChild(chip);
    }
    return legend;
  }

  // The readout shares the legend's cell, so hovering never moves the text below the chart.
  function chartFoot(readout, legend = null) {
    const foot = el('div', 'cui-chart-meta');
    if (legend) foot.appendChild(legend);
    foot.appendChild(readout);
    return foot;
  }

  function renderDonut(spec, fmt, readout) {
    const { labels, series } = spec;
    const vals = series[0].values.map((v) => Math.max(0, v));
    const sum = vals.reduce((a, b) => a + b, 0);
    const total = sum || 1;
    const box = el('div', 'cui-donut-layout');
    const svg = svgEl('svg', { viewBox: '0 0 120 120', class: 'cui-svg cui-donut-svg', role: 'img', 'aria-label': spec.title || 'Donut chart' });
    const c = 60; const r = 50; const strokeW = 12;
    const circ = 2 * Math.PI * r;
    const gap = vals.filter((v) => v > 0).length > 1 ? 4.6 : 0;
    svg.appendChild(svgEl('circle', { cx: c, cy: c, r, fill: 'none', class: 'cui-donut-track', 'stroke-width': strokeW }));
    const legend = el('div', 'cui-donut-legend');
    const segEls = [];
    const rowEls = [];
    const centerVal = svgEl('text', { x: c, y: c + 3, 'text-anchor': 'middle', class: 'cui-donut-total' });
    const centerSub = svgEl('text', { x: c, y: c + 17, 'text-anchor': 'middle', class: 'cui-donut-sub' });
    const setCenter = (value, sub) => {
      centerVal.textContent = value;
      centerVal.style.fontSize = `${Math.min(24, 80 / (Math.max(1, value.length) * 0.6)).toFixed(1)}px`;
      centerSub.textContent = sub;
    };

    const setActive = (activeIdx) => {
      const has = activeIdx >= 0;
      svg.classList.toggle('has-active', has);
      legend.classList.toggle('has-active', has);
      segEls.forEach((s, idx) => s.classList.toggle('is-active', idx === activeIdx));
      rowEls.forEach((rw, idx) => rw.classList.toggle('is-active', idx === activeIdx));
      if (has) setCenter(fmt(vals[activeIdx]), `${((vals[activeIdx] / total) * 100).toFixed(1)}%`);
      else setCenter(fmt(sum), 'TOTAL');
      readout.textContent = has ? `${labels[activeIdx]}: ${fmt(vals[activeIdx])}` : '';
    };

    let offset = 0;
    vals.forEach((v, i) => {
      const frac = v / total;
      const rawDash = frac * circ;
      const color = series[0].itemColors?.[i] || sanitizeColor(null, i);
      // Office importers can ignore dash offsets on circles and overlap all the
      // slices. Use two arcs per slice so even a full 360° ring is unambiguous.
      const inset = Math.min(gap / 2, rawDash / 4);
      const point = (length: number) => {
        const angle = length / r - Math.PI / 2;
        return `${c + Math.cos(angle) * r} ${c + Math.sin(angle) * r}`;
      };
      const arc = `A ${r} ${r} 0 0 1`;
      const seg = svgEl('path', {
        d: `M ${point(offset + inset)} ${arc} ${point(offset + rawDash / 2)} ${arc} ${point(offset + rawDash - inset)}`,
        fill: 'none', stroke: color, 'stroke-width': strokeW, pathLength: '100',
        class: 'cui-donut-seg', tabindex: '0',
      });
      seg.style.setProperty('--cui-i', String(Math.min(i, 12)));
      seg.addEventListener('pointerenter', () => setActive(i));
      seg.addEventListener('focus', () => setActive(i));
      seg.addEventListener('pointerleave', () => setActive(-1));
      seg.addEventListener('blur', () => setActive(-1));
      svg.appendChild(seg);
      segEls.push(seg);
      offset += rawDash;

      const row = el('div', 'cui-legend-row');
      row.style.setProperty('--cui-i', String(Math.min(i, 12)));
      const dot = el('span', 'cui-swatch');
      dot.style.background = color;
      row.append(
        dot,
        el('span', 'cui-legend-name', labels[i]),
        el('span', 'cui-legend-val', fmt(v)),
        el('span', 'cui-legend-pct', `${(frac * 100).toFixed(0)}%`),
      );
      row.addEventListener('pointerenter', () => setActive(i));
      row.addEventListener('pointerleave', () => setActive(-1));
      legend.appendChild(row);
      rowEls.push(row);
    });
    svg.append(centerVal, centerSub);
    setActive(-1);
    box.append(svg, legend);
    return box;
  }

  function renderHbar(spec, fmt) {
    const { labels, series, highlightIndex } = spec;
    const multi = series.length > 1;
    const rawMax = Math.max(1e-9, ...series.flatMap((s) => s.values).map((v) => Math.abs(v)));
    const maxVal = spec.max && spec.max > rawMax ? spec.max : rawMax;
    const toneColorMap: Record<string, string> = {
      gold: '#e5b324',
      amber: 'var(--cui-amber, #d6984f)',
      accent: 'var(--cui-blue, #2f81f7)',
      ok: 'var(--cui-pos, #34c759)',
      risk: 'var(--cui-neg, #ff453a)',
      neutral: 'var(--cui-slate, #7d8592)',
    };
    const chartToneColor = spec.tone ? toneColorMap[spec.tone] || '' : '';
    const weight = (i) => series.reduce((a, s) => a + Math.abs(s.values[i] ?? 0), 0);
    const spotlight = highlightIndex !== null && highlightIndex >= 0 && highlightIndex < labels.length
      ? highlightIndex
      : labels.reduce((best, _, i) => (weight(i) > weight(best) ? i : best), 0);
    const list = el('div', `cui-hbar-list${multi ? ' is-multi' : ''}`);
    labels.forEach((label, i) => {
      const isSpot = i === spotlight;
      const row = el('div', `cui-hbar-row${isSpot ? ' is-spotlight' : ''}`);
      row.style.setProperty('--cui-i', String(Math.min(i, 14)));
      const bars = el('div', 'cui-hbar-bars');
      for (const s of series) {
        const v = s.values[i] ?? 0;
        const bar = el('div', 'cui-hbar-bar-row');
        const track = el('div', 'cui-hbar-track');
        const fill = el('div', 'cui-hbar-fill');
        const pct = Math.abs(v) <= 0 ? 0 : Math.max(1.8, Math.min(100, (Math.abs(v) / maxVal) * 100));
        fill.style.width = `${pct.toFixed(1)}%`;
        fill.style.background = s.itemColors?.[i] || chartToneColor || (multi || isSpot ? s.color : 'var(--cui-bar-muted, #6a7280)');
        track.appendChild(fill);
        const displayVal = (!multi && spec.rowLabels?.[i]) ? spec.rowLabels[i] : fmt(v);
        bar.append(track, el('span', 'cui-hbar-val', displayVal));
        bars.appendChild(bar);
      }
      row.append(el('span', 'cui-hbar-label', label), bars);
      list.appendChild(row);
    });
    if (spec.status?.text) {
      const st = el('div', `cui-hbar-status is-${spec.status.tone || 'ok'}`);
      st.append(svgIcon(['M12 3a12 12 0 0 0 8.5 3a12 12 0 0 1 -8.5 15a12 12 0 0 1 -8.5 -15a12 12 0 0 0 8.5 -3', 'M9 12l2 2l4 -4']), el('span', '', spec.status.text));
      list.appendChild(st);
    }
    return list;
  }

  function renderDumbbell(spec, decimals) {
    const rows = spec.dumbbellRows || [];
    const peak = (r) => Math.max(1e-9, Math.abs(r.before), Math.abs(r.after));
    const peaks = rows.map(peak);
    // Rows in one unit share a scale so their spans compare; rows of very different size keep their own.
    const shared = spec.sharedScale || (rows.every((r) => r.unit === rows[0].unit && r.prefix === rows[0].prefix) && Math.max(...peaks) / Math.min(...peaks) <= 12);
    const globalMax = Math.max(...peaks);
    const globalMin = Math.min(0, ...rows.flatMap((r) => [r.before, r.after]));
    const list = el('div', 'cui-dumbbell-list');
    rows.forEach((r, rowIdx) => {
      const rowFmt = (v) => formatNumber(v, { decimals: r.decimals ?? decimals, prefix: r.prefix, unit: r.unit });
      let deltaText = r.delta;
      if (!deltaText && r.before !== 0) {
        const ratio = r.after / r.before;
        const pct = Math.round(((r.after - r.before) / Math.abs(r.before)) * 100);
        deltaText = ratio >= 2.5 ? `${Math.round(ratio)}×` : `${pct > 0 ? '+' : pct < 0 ? '−' : ''}${Math.abs(pct)}%`;
      }
      const lo = shared ? globalMin : Math.min(0, r.before, r.after);
      const hi = shared ? globalMax : Math.max(1e-9, r.before, r.after);
      const at = (v) => Math.max(0, Math.min(100, ((v - lo) / Math.max(1e-9, hi - lo)) * 100));
      const accent = r.color || (r.positive ? 'var(--cui-blue, #2f81f7)' : 'var(--cui-coral, #dd6b6b)');

      const row = el('div', 'cui-dumbbell-row');
      row.style.setProperty('--cui-i', String(Math.min(rowIdx, 14)));
      const axis = el('div', 'cui-dumbbell-axis');
      const from = at(r.before);
      const to = at(r.after);
      if (Math.abs(to - from) < 16) axis.classList.add('is-crowded');
      const [start, end] = from < to ? [from, to] : [to, from];
      // The track stops at the dots, so it does not fill the gaps of the dashes.
      for (const [side, edge] of [['left', 100 - start], ['right', end]] as const) {
        const rail = el('span', 'cui-dumbbell-rail');
        rail.style[side === 'left' ? 'right' : 'left'] = `${edge.toFixed(2)}%`;
        axis.appendChild(rail);
      }
      if (from !== to) {
        const arrow = el('span', `cui-dumbbell-arrow ${to > from ? 'is-right' : 'is-left'}`);
        arrow.style.left = `${start.toFixed(2)}%`;
        arrow.style.width = `${(end - start).toFixed(2)}%`;
        arrow.style.color = accent;
        const flow = el('span', 'cui-dumbbell-flow');
        const dashes = svgEl('svg');
        dashes.append(svgEl('line', { x1: 0, y1: 6, x2: '100%', y2: 6 }));
        flow.append(dashes);
        const head = svgEl('svg', { class: 'cui-dumbbell-head', viewBox: '0 0 9 12' });
        head.append(svgEl('path', { d: to > from ? 'M2 1.5L7.5 6L2 10.5' : 'M7 1.5L1.5 6L7 10.5' }));
        arrow.append(flow, head);
        axis.appendChild(arrow);
      }
      for (const [side, text] of [['before', r.beforeLabel || rowFmt(r.before)], ['after', r.afterLabel || rowFmt(r.after)]] as const) {
        const pos = side === 'before' ? from : to;
        const other = side === 'before' ? to : from;
        const sidePos = pos <= other ? 'is-left-side' : 'is-right-side';
        const dot = el('span', `cui-dumbbell-dot is-${side} ${sidePos}`);
        dot.style.left = `${pos.toFixed(2)}%`;
        if (side === 'after') {
          dot.style.background = accent;
          dot.style.color = accent;
        }
        dot.appendChild(el('span', 'cui-dumbbell-val', text));
        axis.appendChild(dot);
      }
      row.append(el('span', 'cui-dumbbell-label', r.label), axis, el('span', `cui-dumbbell-delta ${r.positive ? 'is-pos' : 'is-neg'}`, deltaText || '—'));
      list.appendChild(row);
    });
    const legend = el('div', 'cui-legend-inline');
    for (const [side, text] of [['before', spec.beforeLegend || 'Before'], ['after', spec.afterLegend || 'After']]) {
      const chip = el('span', 'cui-legend-chip');
      chip.append(el('span', `cui-dumbbell-key is-${side}`), el('span', 'cui-legend-series-name', text));
      legend.appendChild(chip);
    }
    return [list, legend];
  }

  function renderChart(spec) {
    const { unit, prefix, decimals, labels, series } = spec;
    // A stack cannot show a value below zero without hiding it, so those columns stand side by side.
    const variant = spec.variant === 'stacked' && series.some((s) => s.values.some((v) => v < 0)) ? 'bar' : spec.variant;
    const fmt = (v) => formatNumber(v, { decimals, prefix, unit });
    const tickLabel = (v) => fitTick(v, { prefix, unit });
    const wrap = el('div', 'cui-chart-wrap');
    const readout = el('div', 'cui-readout');
    readout.setAttribute('aria-live', 'polite');
    const n = labels.length;
    const highlight = spec.highlightIndex !== null && spec.highlightIndex >= 0 && spec.highlightIndex < n ? spec.highlightIndex : -1;
    const barWidth = Math.max(400, n * 56 + 48);

    if (variant === 'donut') {
      wrap.append(renderDonut(spec, fmt, readout));
      return wrap;
    }

    if (variant === 'hbar') {
      wrap.appendChild(renderHbar(spec, fmt));
      if (series.length > 1) wrap.appendChild(legendRow(series));
      return wrap;
    }

    if (variant === 'dumbbell') {
      wrap.append(...renderDumbbell(spec, decimals));
      return wrap;
    }

    if (variant === 'waterfall') {
      let running = 0;
      const steps = (spec.waterfallSteps || []).map((st) => {
        const start = st.kind === 'delta' ? running : 0;
        running = st.kind === 'delta' ? running + (st.value ?? 0) : (st.value ?? running);
        return { ...st, start, end: running, shown: st.kind === 'delta' ? st.value ?? 0 : running };
      });
      const ends = steps.flatMap((s) => [s.start, s.end]);
      const ticks = niceTicks(Math.min(0, ...ends), Math.max(0, ...ends), 5);
      const emphasis = highlight >= 0 ? highlight : steps.findLastIndex((s) => s.kind === 'total');
      wrap.append(fluidSvg(spec.title || 'Waterfall chart', (svg, w) => {
        const f = chartFrame(svg, w, { ticks, tickLabel, labels, emphasis });
        const barW = Math.max(1.5, Math.min(24, f.step * 0.6));
        const group = svgEl('g', { class: 'cui-bar-group' });
        const marks = [];
        steps.forEach((s, i) => {
          const y = f.mapY(Math.max(s.start, s.end));
          const h = Math.max(3, f.mapY(Math.min(s.start, s.end)) - y);
          if (i > 0) {
            const joinY = f.mapY(s.kind === 'delta' ? s.start : s.end).toFixed(1);
            svg.appendChild(svgEl('line', { x1: f.x(i - 1).toFixed(1), x2: f.x(i).toFixed(1), y1: joinY, y2: joinY, class: 'cui-wf-conn' }));
          }
          const fill = s.color || (s.kind !== 'delta' ? 'var(--cui-blue, #2f81f7)' : s.shown >= 0 ? 'var(--cui-sage-pos, #569e7d)' : 'var(--cui-coral, #dd6b6b)');
          const bar = svgEl('rect', { x: (f.x(i) - barW / 2).toFixed(1), y: y.toFixed(1), width: barW.toFixed(1), height: h.toFixed(1), rx: Math.min(barW, h) / 2, fill, class: `cui-bar${s.kind === 'delta' && s.shown < 0 ? ' is-neg-bar' : ''}`, tabindex: '0' });
          bar.style.setProperty('--cui-i', String(Math.min(i, 14)));
          const value = s.kind === 'delta'
            ? `${s.shown >= 0 ? '+' : '−'}${formatNumber(Math.abs(s.shown), { decimals, prefix })}`
            : fmt(s.shown);
          wireMark(bar, group, marks, readout, `${s.label}: ${value}${s.kind === 'delta' ? ` → ${fmt(s.end)}` : ''}`);
          if (textWidth(value) <= f.step + 4) {
            chartText(svg, value, f.x(i), y - 6, `cui-bar-val ${s.kind === 'delta' ? (s.shown >= 0 ? 'is-pos' : 'is-neg') : 'is-emphasis'}`);
            (svg.lastElementChild as SVGElement | null)?.style.setProperty('--cui-i', String(Math.min(i, 14)));
          }
        });
        svg.appendChild(group);
        return f.height;
      }, { maxWidth: barWidth }), chartFoot(readout));
      return wrap;
    }

    if (variant === 'stacked') {
      const totals = labels.map((_, i) => series.reduce((sum, s) => sum + Math.max(0, s.values[i] ?? 0), 0));
      const ticks = niceTicks(0, Math.max(1e-9, ...totals), 5);
      const lastIdx = highlight >= 0 ? highlight : n - 1;
      const hasForecast = spec.forecastFrom !== null && spec.forecastFrom < n;
      wrap.append(fluidSvg(spec.title || 'Stacked chart', (svg, w) => {
        const f = chartFrame(svg, w, { ticks, tickLabel, labels, emphasis: lastIdx, top: hasForecast ? 38 : 24 });
        const defs = svgEl('defs');
        svg.appendChild(defs);
        if (hasForecast) {
          const hatchId = nextUid('hatch');
          const pat = svgEl('pattern', { id: hatchId, width: 7, height: 7, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
          pat.appendChild(svgEl('line', { x1: 0, y1: 0, x2: 0, y2: 7, class: 'cui-hatch-line' }));
          defs.appendChild(pat);
          const fx = f.x(spec.forecastFrom) - f.step / 2;
          svg.appendChild(svgEl('rect', { x: fx.toFixed(1), y: 2, width: (f.right - fx).toFixed(1), height: f.base - 2, rx: 8, fill: `url(#${hatchId})`, class: 'cui-forecast-zone' }));
          const est = svgEl('text', { x: f.right - 8, y: 16, 'text-anchor': 'end', class: 'cui-forecast-label' });
          est.textContent = 'EST.';
          svg.appendChild(est);
        }
        const barW = Math.max(1.5, Math.min(28, f.step * 0.62));
        const group = svgEl('g', { class: 'cui-bar-group' });
        const marks = [];
        totals.forEach((total, i) => {
          // A single silhouette preserves the relative heights even for very small segments.
          const x = f.x(i) - barW / 2;
          const topY = f.mapY(total);
          const height = f.base - topY;
          const id = nextUid('stack');
          const clip = svgEl('clipPath', { id });
          clip.appendChild(svgEl('rect', { x, y: topY, width: barW, height, rx: Math.min(barW, height) / 2 }));
          defs.appendChild(clip);
          const column = svgEl('g', { class: 'cui-bar', tabindex: '0', 'clip-path': `url(#${id})` });
          column.style.setProperty('--cui-i', String(Math.min(i, 14)));
          const parts = [];
          let acc = 0;
          for (const s of series) {
            const v = Math.max(0, s.values[i] ?? 0);
            if (v <= 0) continue;
            const y = f.mapY(acc + v);
            const h = f.mapY(acc) - y;
            const text = formatNumber(v, { decimals });
            column.appendChild(svgEl('rect', { x, y, width: barW, height: h, fill: s.color }));
            if (h >= 16 && textWidth(text) <= barW - 4) chartText(column, text, f.x(i), y + h / 2 + 4, 'cui-seg-val');
            parts.push(`${s.name} ${fmt(v)}`);
            acc += v;
          }
          wireMark(column, group, marks, readout, `${labels[i]} (${fmt(total)}) · ${parts.join(' · ')}`);
          const totalText = fmt(total);
          if (i === lastIdx || textWidth(totalText) <= f.step + 4) {
            chartText(svg, totalText, f.x(i), topY - 6, `cui-bar-val${i === lastIdx ? ' is-emphasis' : ''}`);
            (svg.lastElementChild as SVGElement | null)?.style.setProperty('--cui-i', String(Math.min(i, 14)));
          }
        });
        svg.appendChild(group);
        return f.height;
      }, { maxWidth: barWidth }));
      if (spec.breakdown?.length) {
        const strip = renderBreakdownStrip(spec.breakdown, fmt);
        if (strip) wrap.appendChild(strip);
      }
      wrap.appendChild(chartFoot(readout, legendRow(series.map((s) => ({ ...s, value: fmt(s.values[lastIdx] ?? 0) })))));
      return wrap;
    }

    if (variant === 'bar') {
      const single = series.length === 1;
      const all = series.flatMap((s) => s.values);
      const hasNegative = all.some((v) => v < 0);
      const ticks = niceTicks(Math.min(0, ...all), Math.max(0, ...all), 5);
      const spotlight = highlight >= 0 ? highlight : single ? all.reduce((best, v, i) => (v > all[best] ? i : best), 0) : -1;
      wrap.append(fluidSvg(spec.title || 'Chart', (svg, w) => {
        const f = chartFrame(svg, w, { ticks, tickLabel, labels, emphasis: spotlight });
        const gap = single ? 0 : Math.min(4, f.step / (series.length * 5));
        const barW = Math.max(1.5, Math.min(single ? 26 : 22, (f.step * (single ? 0.62 : 0.76) - gap * (series.length - 1)) / series.length));
        const groupW = barW * series.length + gap * (series.length - 1);
        const zeroY = f.mapY(0);
        const defs = svgEl('defs');
        svg.appendChild(defs);
        const rails = svgEl('g');
        const group = svgEl('g', { class: 'cui-bar-group' });
        const values = svgEl('g');
        svg.append(rails, group, values);
        const marks = [];
        series.forEach((s, si) => s.values.forEach((v, i) => {
          const cx = f.x(i) - groupW / 2 + barW / 2 + si * (barW + gap);
          const x = (cx - barW / 2).toFixed(1);
          const h = Math.max(2, Math.abs(f.mapY(v) - zeroY));
          const y = v >= 0 ? zeroY - h : zeroY;
          const isSpot = single && i === spotlight;
          const bar = svgEl('rect', {
            x, y: y.toFixed(1), width: barW.toFixed(1), height: h.toFixed(1), rx: Math.min(barW, h) / 2,
            fill: s.itemColors?.[i] || (single && !isSpot ? 'var(--cui-bar-muted, #575b66)' : s.color),
            class: `cui-bar${isSpot ? ' is-spotlight' : ''}${v < 0 ? ' is-neg-bar' : ''}`, tabindex: '0',
          });
          bar.style.setProperty('--cui-i', String(Math.min(i, 14)));
          if (single && !hasNegative) {
            const rail = { x, y: f.top, width: barW.toFixed(1), height: f.plotH, rx: barW / 2 };
            const id = nextUid('rail');
            const clip = svgEl('clipPath', { id });
            clip.appendChild(svgEl('rect', rail));
            defs.appendChild(clip);
            bar.setAttribute('clip-path', `url(#${id})`);
            rails.appendChild(svgEl('rect', { ...rail, class: 'cui-bar-track' }));
          }
          const text = fmt(v);
          wireMark(bar, group, marks, readout, `${labels[i]}${single ? '' : ` · ${s.name}`} — ${text}`);
          if (isSpot || textWidth(text) <= (single ? f.step + 4 : barW + gap + 2)) {
            chartText(values, text, cx, v >= 0 ? y - 6 : y + h + 14, `cui-bar-val${isSpot ? ' is-emphasis' : ''}`);
            (values.lastElementChild as SVGElement | null)?.style.setProperty('--cui-i', String(Math.min(i, 14)));
          }
        }));
        return f.height;
      }, { maxWidth: barWidth * (single ? 1 : Math.min(1.5, 0.8 + series.length * 0.1)) }));
      if (spec.breakdown?.length) {
        const strip = renderBreakdownStrip(spec.breakdown, null);
        if (strip) wrap.appendChild(strip);
      }
      wrap.appendChild(chartFoot(readout, single ? null : legendRow(series)));
      return wrap;
    }

    const all = series.flatMap((s) => s.values);
    if (spec.target) all.push(spec.target.value);
    const lo = Math.min(...all);
    const hi = Math.max(...all);
    // Start at zero unless that would flatten a series that only moves near its top.
    const ticks = niceTicks(lo >= 0 && (variant === 'area' || lo <= hi * 0.6) ? 0 : lo, Math.max(hi, lo < 0 ? 0 : hi), 5);
    const annotations = Array.isArray(spec.annotations) ? spec.annotations : [];
    const showValues = series.length <= 2 && n <= 8;
    wrap.append(fluidSvg(spec.title || 'Chart', (svg, w) => {
      const f = chartFrame(svg, w, { ticks, tickLabel, labels, points: true, top: annotations.length ? 38 : 24, plotH: Math.max(132, Math.min(180, Math.round(w * 0.26))) });
      const zeroY = f.mapY(Math.max(ticks[0], Math.min(0, ticks[ticks.length - 1])));
      const lines = series.map((s) => s.values.map((v, i) => ({ x: f.x(i), y: f.mapY(v), v, i })));
      const defs = svgEl('defs');
      svg.appendChild(defs);
      lines.forEach((pts, si) => {
        const { color } = series[si];
        const d = smoothSplinePath(pts);
        if (variant === 'area' && pts.length > 1) {
          const id = nextUid('area');
          const grad = svgEl('linearGradient', { id, x1: '0', y1: '0', x2: '0', y2: '1' });
          grad.append(svgEl('stop', { offset: '0%', 'stop-color': color, 'stop-opacity': '0.28' }), svgEl('stop', { offset: '100%', 'stop-color': color, 'stop-opacity': '0' }));
          defs.appendChild(grad);
          svg.appendChild(svgEl('path', { d: `${d} L ${pts[pts.length - 1].x.toFixed(1)} ${zeroY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${zeroY.toFixed(1)} Z`, fill: `url(#${id})`, class: 'cui-area-grad' }));
        }
        const linePath = svgEl('path', { d, fill: 'none', stroke: color, 'stroke-width': si === 0 ? 2.4 : 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', pathLength: '100', class: 'cui-line-path' });
        linePath.style.setProperty('--cui-i', String(si));
        svg.appendChild(linePath);
      });

      if (spec.target) {
        const y = f.mapY(spec.target.value);
        svg.appendChild(svgEl('line', { x1: f.left, x2: f.right, y1: y.toFixed(1), y2: y.toFixed(1), stroke: spec.target.color, 'stroke-width': 1.25, 'stroke-dasharray': '4 3.5' }));
        if (spec.target.label) {
          const text = svgEl('text', { x: f.left + 6, y: (y - 7).toFixed(1), fill: spec.target.color, class: 'cui-target-label' });
          text.textContent = spec.target.label;
          svg.appendChild(text);
        }
      }

      for (const ann of annotations) {
        const pt = lines[0]?.[ann.index];
        if (!pt) continue;
        const nearRight = pt.x > f.left + (f.right - f.left) * 0.62;
        svg.appendChild(svgEl('line', { x1: pt.x.toFixed(1), x2: pt.x.toFixed(1), y1: 8, y2: (pt.y - 6).toFixed(1), class: 'cui-ann-line' }));
        const text = svgEl('text', { x: (pt.x + (nearRight ? -7 : 7)).toFixed(1), y: 14, 'text-anchor': nearRight ? 'end' : 'start', class: 'cui-ann-label' });
        text.textContent = ann.label;
        svg.appendChild(text);
      }

      const endIdx = highlight >= 0 ? highlight : n - 1;
      lines.forEach((pts, si) => {
        const s = series[si];
        for (const p of pts) {
          const isEnd = p.i === endIdx;
          const at = { cx: p.x.toFixed(1), cy: p.y.toFixed(1) };
          if (isEnd) svg.appendChild(svgEl('circle', { ...at, r: 9, fill: s.color, opacity: '0.18', class: 'cui-pt-halo' }));
          if (isEnd || n <= 16) {
            const dot = svgEl('circle', { ...at, r: isEnd ? 5 : 4, fill: s.color, class: 'cui-pt-dot' });
            dot.style.setProperty('--cui-i', String(Math.min(p.i, 14)));
            svg.appendChild(dot);
          }
          const hover = svgEl('circle', { ...at, r: 5, fill: s.color, class: 'cui-pt-hover', visibility: 'hidden' });
          const hit = svgEl('circle', { ...at, r: 10, fill: 'transparent', class: 'cui-pt-hit', tabindex: '0' });
          const show = () => {
            hover.setAttribute('visibility', 'visible');
            readout.textContent = `${labels[p.i]}${series.length > 1 ? ` · ${s.name}` : ''} — ${fmt(p.v)}`;
          };
          const clear = () => {
            hover.setAttribute('visibility', 'hidden');
            readout.textContent = '';
          };
          hit.addEventListener('pointerenter', show);
          hit.addEventListener('focus', show);
          hit.addEventListener('pointerleave', clear);
          hit.addEventListener('blur', clear);
          svg.append(hover, hit);

          const text = fmt(p.v);
          if (!(showValues ? textWidth(text) <= f.step : isEnd && series.length === 1)) continue;
          const other = si === 0 ? lines[1]?.[p.i] : lines[0]?.[p.i];
          const crowded = Boolean(other && other.y <= p.y && p.y - other.y < 24 && (other.y < p.y || si > 0))
            || annotations.some((a) => si === 0 && a.index === p.i);
          const half = textWidth(text) / 2;
          chartText(svg, text, Math.min(w - half, p.x), crowded ? p.y + 19 : p.y - 10, `cui-pt-val${si === 0 ? '' : ' is-series'}`);
          if (si > 0) (svg.lastElementChild as SVGElement).style.fill = s.color;
        }
      });
      return f.height;
    }));
    if (spec.breakdown?.length) {
      const strip = renderBreakdownStrip(spec.breakdown, null);
      if (strip) wrap.appendChild(strip);
    }
    wrap.appendChild(chartFoot(readout, series.length > 1 ? legendRow(series.map((s) => ({ ...s, value: fmt(s.values[s.values.length - 1]) }))) : null));
    return wrap;
  }

  function renderPlot(spec, { streaming = false, store = null, emitState = null } = {}) {
    const { compiled, xMin, xMax, hasCustomRange, params } = spec;

    const numericStore = store || createNumericStore();
    for (const p of params) numericStore.seed(p.name, p.value);
    const paramInputs = new Map();

    const wrap = el('div', 'cui-plot-wrap');
    let W = 420;
    let H = 176;
    let plotW = 0;
    let plotH = 0;
    const pad = { top: 14, right: 12, bottom: 28, left: 0 };
    const readout = el('div', 'cui-readout');
    const SAMPLES = 200;

    let currentYMin = -1;
    let currentYMax = 1;
    let crosshair = null;
    let trackerDots = [];

    function draw(svg, w) {
      W = w;
      plotH = Math.max(132, Math.min(180, Math.round(w * 0.26)));
      H = pad.top + plotH + pad.bottom;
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

      const yText = yTicks.map((t) => fitTick(t));
      pad.left = Math.ceil(Math.max(...yText.map(textWidth))) + 11;
      plotW = W - pad.left - pad.right;
      const mapX = (x) => pad.left + ((x - xMin) / (xMax - xMin)) * plotW;
      const mapY = (y) => pad.top + plotH - ((y - currentYMin) / (currentYMax - currentYMin)) * plotH;

      yTicks.forEach((yt, i) => {
        const y = mapY(yt);
        if (y < pad.top - 2 || y > pad.top + plotH + 2) return;
        svg.appendChild(svgEl('line', { x1: pad.left, y1: y.toFixed(1), x2: W - pad.right, y2: y.toFixed(1), class: yt === 0 || i === 0 ? 'cui-axis-zero' : 'cui-grid-line' }));
        const lbl = svgEl('text', { x: pad.left - 9, y: (y + 4).toFixed(1), 'text-anchor': 'end', class: 'cui-axis-label' });
        lbl.textContent = yText[i];
        svg.appendChild(lbl);
      });
      const axisX = xMin < 0 && xMax > 0 ? mapX(0) : pad.left;
      svg.appendChild(svgEl('line', { x1: axisX.toFixed(1), y1: pad.top, x2: axisX.toFixed(1), y2: pad.top + plotH, class: 'cui-axis-zero' }));
      for (const xt of xTicks) {
        if (xt < xMin - 1e-9 || xt > xMax + 1e-9) continue;
        const label = fitTick(xt);
        chartText(svg, label, Math.min(W - textWidth(label) / 2, mapX(xt)), H - 7, 'cui-axis-label');
      }

      const clipId = nextUid('clip');
      const areaGradId = nextUid('pgrad');
      const defs = svgEl('defs');
      const clip = svgEl('clipPath', { id: clipId });
      clip.appendChild(svgEl('rect', { x: pad.left, y: pad.top, width: plotW, height: plotH }));
      defs.appendChild(clip);
      if (sampled[0]) {
        const grad = svgEl('linearGradient', { id: areaGradId, x1: '0', y1: '0', x2: '0', y2: '1' });
        grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': sampled[0].color, 'stop-opacity': '0.26' }));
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
          curvesGroup.appendChild(svgEl('path', { d: d.trim(), fill: 'none', stroke: s.color, 'stroke-width': si === 0 ? 2.4 : 2, 'stroke-dasharray': si > 0 && /envelope/i.test(s.label) ? '4 3' : undefined, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', class: 'cui-plot-curve' }));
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
      return H;
    }

    const svg = fluidSvg(spec.title || 'Math plot', draw, { className: 'cui-plot-svg' });
    const paint = () => {
      svg.replaceChildren();
      draw(svg, W);
    };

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

    let legend;
    if (compiled.length > 1) legend = legendRow(compiled.map((c) => ({ name: c.label, color: c.color })));
    else {
      const { label, expr } = compiled[0];
      legend = el('div', 'cui-plot-formula');
      const code = prettyExpr(expr);
      if (label !== expr && !label.startsWith('f(x) =')) legend.appendChild(el('span', '', label));
      const codeEl = el('code', '', code);
      codeEl.style.color = compiled[0].color;
      legend.appendChild(codeEl);
    }
    wrap.append(svg, chartFoot(readout, legend));

    if (params.length) {
      const controls = el('div', 'cui-controls');
      for (const p of params) {
        const currentVal = numericStore.read(p.name) ?? p.value;
        const row = el('label', 'cui-slider-row');
        const valEl = el('span', 'cui-slider-val', formatNumber(currentVal, { unit: p.unit }));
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
        row.append(el('span', 'cui-slider-name', p.label), input, valEl);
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

    return wrap;
  }

  function prettyExpr(expr) {
    return String(expr).replace(/\s*\*\s*/g, ' × ').replace(/-/g, '−');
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
      const valEl = el('strong', 'cui-calc-out-val');
      const workEl = el('span', 'cui-calc-out-work');
      box.append(el('span', 'cui-calc-out-label', o.label), workEl, valEl);
      outGrid.appendChild(box);
      return { ...o, valEl, workEl };
    });

    const recompute = () => {
      const vars = numericStore.get();
      for (const o of outNodes) {
        const v = o.evalFn(vars);
        o.valEl.textContent = formatNumber(v, { decimals: o.decimals, prefix: o.prefix, unit: o.unit });
        const work = prettyExpr(o.expr.replace(/[A-Za-z_]\w*/g, (name) => (Object.hasOwn(vars, name) ? formatNumber(vars[name]) : name)));
        o.workEl.textContent = work.length <= 32 ? work : '';
      }
    };

    if (inputs.length) {
      const controls = el('div', 'cui-controls');
      for (const inp of inputs) {
        const currentVal = numericStore.read(inp.name) ?? inp.value;
        const row = el('label', 'cui-slider-row');
        const valEl = el('span', 'cui-slider-val', formatNumber(currentVal, { prefix: inp.prefix, unit: inp.unit }));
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
        row.append(el('span', 'cui-slider-name', inp.label), input, valEl);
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
    const grid = el('div', `cui-metric-grid${items.length === 1 ? ' is-single' : items.length === 2 ? ' is-pair' : ''}`);
    const dynamicVals = [];
    for (const item of items) {
      const card = el('div', 'cui-metric-item');
      card.appendChild(el('div', 'cui-metric-label', item.label));
      const valRow = el('div', 'cui-metric-val-row');
      const valEl = el('span', 'cui-metric-val', item.value);
      valEl.classList.toggle('is-long', String(item.value).length > 8);
      // "18 / 20" reads as a value and its quieter total.
      const ratio = item.evalFn ? null : /^(\S.*?)\s*(\/\s*\S.*)$/.exec(String(item.value));
      if (ratio && /\d$/.test(ratio[1])) valEl.replaceChildren(`${ratio[1]} `, el('span', 'cui-metric-of', ratio[2]));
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
        const svg = svgEl('svg', { viewBox: '0 0 108 28', class: `cui-sparkline is-${item.trend}`, 'aria-hidden': 'true' });
        const gradId = nextUid('spk');
        const defs = svgEl('defs');
        const grad = svgEl('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' });
        grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': 'currentColor', 'stop-opacity': '0.3' }));
        grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': 'currentColor', 'stop-opacity': '0' }));
        defs.appendChild(grad);
        svg.appendChild(defs);
        const pts = nums.map((n, idx) => ({
          x: (idx / (nums.length - 1)) * 100 + 2,
          y: 23 - ((n - lo) / span) * 18,
        }));
        const d = smoothSplinePath(pts);
        const lastPt = pts[pts.length - 1];
        const areaD = `${d} L ${lastPt.x.toFixed(1)} 27 L ${pts[0].x.toFixed(1)} 27 Z`;
        svg.appendChild(svgEl('path', { d: areaD, fill: `url(#${gradId})`, class: 'cui-area-grad' }));
        svg.appendChild(svgEl('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', pathLength: '100', class: 'cui-spark-path' }));
        svg.appendChild(svgEl('circle', { cx: lastPt.x.toFixed(1), cy: lastPt.y.toFixed(1), r: 3, fill: 'currentColor', class: 'cui-pt-dot' }));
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
    const wrap = el('div', `cui-flow${spec.direction === 'LR' ? ' is-lr' : ''}`);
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
    const isLR = spec.direction === 'LR';
    const returns = edges.filter(e => e.back);
    const gutter = returns.length ? 18 + returns.length * 18 : 0;
    const svg = svgEl('svg', { class: 'cui-flow-links', 'aria-hidden': 'true' });
    board.append(svg);
    const rows = Array.from({ length: Math.max(...nodes.map(n => n.rank)) + 1 }, (_, i) =>
      nodes.filter(n => n.rank === i));
    // Barycenter sweep: order each rank by the average index of its incoming parents to minimize edge crossings.
    for (let pass = 0; pass < 2; pass++) {
      for (let r = 1; r < rows.length; r++) {
        const prevPos = new Map<any, number>(rows[r - 1].map((n: any, idx: number) => [n, idx]));
        const origIdx = new Map<any, number>(rows[r].map((n: any, idx: number) => [n, idx]));
        rows[r].sort((a: any, b: any) => {
          const score = (node: any): number => {
            const parents = edges.filter(e => e.target === node && !e.back && prevPos.has(e.source));
            if (!parents.length) return origIdx.get(node) ?? 0;
            return parents.reduce((sum: number, e: any) => sum + (prevPos.get(e.source) ?? 0), 0) / parents.length;
          };
          const diff = score(a) - score(b);
          return Math.abs(diff) > 0.001 ? diff : (origIdx.get(a) ?? 0) - (origIdx.get(b) ?? 0);
        });
      }
    }
    // Reserve a slot through each intermediate rank so long arrows never run through a node.
    for (const edge of edges) {
      if (edge.back) continue;
      let prev = edge.source;
      for (let r = prev.rank + 1; r < edge.target.rank; r++) {
        const slot = { element: el('span', 'cui-flow-slot') };
        const prevRow = rows[r - 1];
        const prevIdx = Math.max(0, prevRow.indexOf(prev));
        const insertAt = prevIdx <= (prevRow.length - 1) / 2 ? 0 : rows[r].length;
        rows[r].splice(insertAt, 0, slot);
        edge.points.push(slot);
        prev = slot;
      }
    }
    // Final barycenter alignment on the last rank(s) taking reserved skip-slots into account.
    for (let r = 1; r < rows.length; r++) {
      const prevPos = new Map<any, number>(rows[r - 1].map((n: any, idx: number) => [n, idx]));
      const origIdx = new Map<any, number>(rows[r].map((n: any, idx: number) => [n, idx]));
      rows[r].sort((a: any, b: any) => {
        const score = (item: any): number => {
          if (item.element) return origIdx.get(item) ?? 0;
          const inc = edges.filter(e => e.target === item && !e.back);
          if (!inc.length) return origIdx.get(item) ?? 0;
          const vals: number[] = inc.map((e: any) => {
            const via = e.points.length ? e.points[e.points.length - 1] : e.source;
            return prevPos.has(via) ? (prevPos.get(via) ?? 0) : (origIdx.get(item) ?? 0);
          });
          return vals.reduce((s, v) => s + v, 0) / vals.length;
        };
        const diff = score(a) - score(b);
        return Math.abs(diff) > 0.001 ? diff : (origIdx.get(a) ?? 0) - (origIdx.get(b) ?? 0);
      });
    }
    const columns = Math.max(...rows.map(row => row.length));
    const tbMinWidth = columns * 110 + gutter + 8;
    const lrNaturalWidth = rows.length * 168 + Math.max(0, rows.length - 1) * 44 + 24;
    const applyLayoutMode = (useLR: boolean) => {
      wrap.classList.toggle('is-lr', useLR);
      board.style.paddingBlock = '';
      board.style.paddingRight = '';
      board.style.paddingBottom = '';
      if (useLR) {
        board.style.minWidth = '';
        if (returns.length) board.style.paddingBottom = (gutter + 12) + 'px';
      } else {
        board.style.minWidth = tbMinWidth + 'px';
        if (returns.length) {
          board.style.paddingBlock = '18px';
          board.style.paddingRight = gutter + 'px';
        }
      }
    };
    applyLayoutMode(isLR);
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
        if (item.labelEl) {
          item.labelEl.classList.toggle('is-muted', !!selected && !active.has(item));
          item.labelEl.classList.toggle('is-traced', !!selected && active.has(item));
        }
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
        const btn = el('button', `cui-flow-node${n.tone ? ` is-tone-${n.tone}` : ''}${n.svg || n.chips?.length ? ' has-visual' : ''}`);
        btn.type = 'button';
        btn.disabled = streaming;
        const TONE_MAP: Record<string, string> = {
          accent: 'var(--cui-blue, #2f81f7)',
          blue: 'var(--cui-blue, #2f81f7)',
          ok: 'var(--cui-pos, #34c759)',
          green: 'var(--cui-pos, #34c759)',
          warn: 'var(--cui-amber, #d6984f)',
          amber: 'var(--cui-amber, #d6984f)',
          risk: 'var(--cui-neg, #ff453a)',
          red: 'var(--cui-neg, #ff453a)',
          violet: 'var(--cui-violet, #8c7be8)',
          neutral: 'var(--cui-slate, #7d8592)',
        };
        const autoTone = end ? 'var(--cui-sage-pos)' : n.decision ? 'var(--cui-amber)' : PALETTE[row.length === 1 ? 0 : [4, 1, 2, 5][j % 4]];
        btn.style.setProperty('--flow-tone', (n.tone && TONE_MAP[n.tone]) || autoTone);
        if (n.svg) {
          const vis = buildSafeBoardSvg(n.svg);
          if (vis) {
            const art = el('span', 'cui-flow-art');
            art.appendChild(vis);
            btn.appendChild(art);
          }
        }
        if (n.chips?.length) {
          const strip = el('span', 'cui-flow-chips');
          for (const ch of n.chips) strip.appendChild(el('span', 'cui-flow-chip', ch));
          btn.appendChild(strip);
        }
        const title = el('span', 'cui-flow-title', n.label);
        if (!n.svg && !n.chips?.length) {
          const icon = n.decision
            ? ['M12 3l9 9l-9 9l-9 -9l9 -9']
            : end
              ? ['M9 5h-2a2 2 0 0 0 -2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-12a2 2 0 0 0 -2 -2h-2', 'M9 5a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2', 'M9 14l2 2l4 -4']
              : !incoming.length
                ? ['M7 4v16l13 -8l-13 -8']
                : incoming.length > 1
                  ? ['M6 4v3a5 5 0 0 0 5 5h2a5 5 0 0 0 5 -5v-3', 'M12 12v8']
                  : ['M5 12l14 0', 'M13 18l6 -6', 'M13 6l6 6'];
          title.prepend(svgIcon(icon));
        }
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
    // Paint all edge paths first, then all edge labels in a separate top layer so arrows never draw over text.
    const edgeLayer = svgEl('g', { class: 'cui-flow-edge-layer' });
    const labelLayer = svgEl('g', { class: 'cui-flow-label-layer' });
    svg.append(edgeLayer, labelLayer);
    for (const e of edges) {
      e.element = svgEl('g');
      e.path = svgEl('path', { fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round' });
      e.tip = svgEl('path', { fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', d: 'M-4.5 -4.5L0 0L4.5 -4.5' });
      e.element.append(e.path, e.tip);
      edgeLayer.append(e.element);
      if (e.label) {
        e.labelEl = svgEl('g', { class: 'cui-flow-label' });
        e.labelBg = svgEl('rect', { class: 'cui-flow-label-bg', rx: 5, ry: 5 });
        e.text = svgEl('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central' });
        e.text.textContent = e.label;
        e.labelEl.append(e.labelBg, e.text);
        labelLayer.append(e.labelEl);
      }
    }
    function draw() {
      if (!board.offsetWidth) return;
      // Self-healing responsive orientation: if an LR diagram would overflow a narrow pane/sidebar
      // heavily, automatically reflow to clean vertical TB so every node fits without awkward scrolling.
      const availW = wrap.clientWidth || board.parentElement?.clientWidth || 0;
      const effectiveLR = isLR && (availW === 0 || (availW >= 540 && lrNaturalWidth <= availW + 24));
      if (wrap.classList.contains('is-lr') !== effectiveLR) {
        applyLayoutMode(effectiveLR);
      }
      const center = n => n.element.offsetLeft + n.element.offsetWidth / 2;
      const top = n => n.element.offsetTop;
      const bottom = n => top(n) + n.element.offsetHeight;
      const left = n => n.element.offsetLeft;
      const rightEdge = n => left(n) + n.element.offsetWidth;
      const midY = n => top(n) + n.element.offsetHeight / 2;
      const nodeBoxes = nodes.map(n => ({ l: left(n) - 4, t: top(n) - 4, r: rightEdge(n) + 4, b: bottom(n) + 4 }));
      const placedLabels: Array<{ e: any; x: number; y: number; w: number; h: number; minX: number; maxX: number; minY: number; maxY: number; back: boolean }> = [];
      const boardW = board.clientWidth;
      const boardH = board.clientHeight;
      for (const e of edges) {
        e.text?.removeAttribute('transform');
        e.labelBg?.removeAttribute('transform');
        if (effectiveLR) {
          let tx = 0;
          let ty = 0;
          let minX = 12;
          let maxX = boardW - 12;
          let minY = 10;
          let maxY = boardH - 10;
          if (e.back) {
            const botY = boardH - 12 - returns.indexOf(e) * 18;
            const d = `M${center(e.source)} ${bottom(e.source) + 4} V${botY} H${center(e.target)} V${bottom(e.target) + 5}`;
            tx = (center(e.source) + center(e.target)) / 2;
            ty = botY;
            e.path.setAttribute('d', d);
            e.tip.setAttribute('transform', `translate(${center(e.target)} ${bottom(e.target) + 5}) rotate(180)`);
          } else {
            let x = rightEdge(e.source);
            let y = midY(e.source);
            let d = `M${x + 4} ${y}`;
            const steps = [...e.points, e.target];
            for (const step of steps) {
              const targetX = step === e.target ? left(step) - 5 : left(step);
              const targetY = midY(step);
              const dy = targetY - y;
              const midX = Math.round((x + targetX) / 2);
              const bend = Math.sign(dy) * Math.min(7, Math.abs(dy) / 2);
              if (Math.abs(dy) >= 2) {
                d += ` H${midX - 7} q7 0 7 ${bend} v${dy - 2 * bend} q0 ${bend} 7 ${bend}`;
              }
              if (e.points.length === 0) {
                tx = midX;
                ty = Math.round((y + targetY) / 2);
                minX = x + 10;
                maxX = targetX - 10;
                minY = Math.max(10, Math.min(y, targetY) - 18);
                maxY = Math.min(boardH - 10, Math.max(y, targetY) + 18);
              }
              x = step === e.target ? targetX : rightEdge(step);
              y = targetY;
              d += ` H${x}`;
            }
            if (e.points.length > 0) {
              const slot = e.points[0];
              tx = center(slot);
              ty = midY(slot);
              minX = left(slot) + 8;
              maxX = rightEdge(slot) - 8;
              minY = Math.max(10, top(slot) - 10);
              maxY = Math.min(boardH - 10, bottom(slot) + 10);
            }
            e.path.setAttribute('d', d);
            e.tip.setAttribute('transform', `translate(${x} ${y}) rotate(-90)`);
          }
          if (e.text) {
            e.text.setAttribute('x', tx);
            e.text.setAttribute('y', ty);
            let bw = String(e.label || '').length * 7.2;
            let bh = 16;
            try {
              const box = e.text.getBBox();
              if (box && box.width > 0) { bw = box.width; bh = Math.max(14, box.height); }
            } catch { /* hidden */ }
            placedLabels.push({ e, x: tx, y: ty, w: bw + 10, h: bh + 4, minX, maxX, minY, maxY, back: Boolean(e.back) });
          }
          continue;
        }
        let x = center(e.source), y = bottom(e.source);
        let d = 'M' + x + ' ' + (y + 4);
        let tx = x, ty = y;
        let labelMinX = 12;
        let labelMaxX = boardW - 12;
        let labelMinY = y + 8;
        let labelMaxY = top(e.target) - 10;
        if (e.back) {
          const right = boardW - 12 - returns.indexOf(e) * 18;
          x = center(e.target);
          const endY = top(e.target) - 12;
          d += ' v12 H' + right + ' V' + endY + ' H' + x;
          tx = right;
          ty = (y + endY) / 2;
          labelMinY = Math.min(y, endY);
          labelMaxY = Math.max(y, endY);
          e.text?.setAttribute('transform', 'rotate(-90 ' + tx + ' ' + ty + ')');
          e.labelBg?.setAttribute('transform', 'rotate(-90 ' + tx + ' ' + ty + ')');
        } else {
          const steps = [...e.points, e.target];
          for (const step of steps) {
            const dx = center(step) - x;
            const mid = Math.round((top(step) + y) / 2);
            const bend = Math.sign(dx) * Math.min(7, Math.abs(dx) / 2);
            if (dx) d += ' V' + (mid - 7) + ' q0 7 ' + bend + ' 7 h' + (dx - 2 * bend) + ' q' + bend + ' 0 ' + bend + ' 7';
            if (e.points.length === 0) {
              tx = (x + center(step)) / 2;
              ty = mid;
              labelMinY = y + 10;
              labelMaxY = top(step) - 12;
            }
            x = center(step);
            y = bottom(step);
            if (step !== e.target) d += ' V' + y;
          }
          // Multi-rank edges pass through an empty reserved slot: anchor the label cleanly inside that unobstructed vertical drop.
          if (e.points.length > 0) {
            const slot = e.points[0];
            tx = center(slot);
            ty = Math.round((top(slot) + bottom(slot)) / 2);
            labelMinX = Math.max(12, left(slot) - 12);
            labelMaxX = Math.min(boardW - 12, rightEdge(slot) + 12);
            labelMinY = top(slot) + 8;
            labelMaxY = bottom(slot) - 8;
          }
        }
        const tipY = top(e.target) - 5;
        e.path.setAttribute('d', d + ' V' + tipY);
        e.tip.setAttribute('transform', 'translate(' + x + ' ' + tipY + ')');
        if (e.text) {
          e.text.setAttribute('x', tx);
          e.text.setAttribute('y', ty);
          let bw = String(e.label || '').length * 7.2;
          let bh = 16;
          try {
            const box = e.text.getBBox();
            if (box && box.width > 0) { bw = box.width; bh = Math.max(14, box.height); }
          } catch { /* hidden */ }
          placedLabels.push({ e, x: tx, y: ty, w: bw + 10, h: bh + 4, minX: labelMinX, maxX: labelMaxX, minY: labelMinY, maxY: labelMaxY, back: Boolean(e.back) });
        }
      }

      // Clamp labels inside board bounds and separate any colliding labels or node overlaps automatically.
      const overlapsNode = (x: number, y: number, w: number, h: number) =>
        nodeBoxes.some((nb) => x - w / 2 < nb.r && x + w / 2 > nb.l && y - h / 2 < nb.b && y + h / 2 > nb.t);

      for (const cur of placedLabels) {
        if (cur.back) continue;
        cur.x = Math.max(cur.w / 2 + 4, Math.min(boardW - cur.w / 2 - 4, cur.x));
        cur.y = Math.max(cur.h / 2 + 4, Math.min(boardH - cur.h / 2 - 4, cur.y));
        if (overlapsNode(cur.x, cur.y, cur.w, cur.h)) {
          const tries: Array<[number, number]> = [
            [cur.x, (cur.minY + cur.maxY) / 2],
            [cur.x, cur.minY],
            [cur.x, cur.maxY],
            [(cur.minX + cur.maxX) / 2, cur.y],
            [cur.minX + cur.w / 2, cur.y],
            [cur.maxX - cur.w / 2, cur.y],
          ];
          for (const [cx, cy] of tries) {
            const nx = Math.max(cur.w / 2 + 4, Math.min(boardW - cur.w / 2 - 4, Math.round(cx)));
            const ny = Math.max(cur.h / 2 + 4, Math.min(boardH - cur.h / 2 - 4, Math.round(cy)));
            if (!overlapsNode(nx, ny, cur.w, cur.h)) { cur.x = nx; cur.y = ny; break; }
          }
        }
      }
      for (let i = 0; i < placedLabels.length; i++) {
        const cur = placedLabels[i];
        if (cur.back) continue;
        const firstHit = (x: number, y: number) => {
          if (overlapsNode(x, y, cur.w, cur.h)) return { x, y, w: cur.w, h: cur.h, minY: cur.minY, maxY: cur.maxY, node: true } as any;
          for (let j = 0; j < i; j++) {
            const prev = placedLabels[j];
            if (prev.back) continue;
            if (Math.abs(x - prev.x) < (cur.w + prev.w) / 2 + 8 && Math.abs(y - prev.y) < (cur.h + prev.h) / 2 + 2) {
              return prev;
            }
          }
          return null;
        };
        const hit = firstHit(cur.x, cur.y);
        if (hit) {
          const minX = cur.w / 2 + 4;
          const maxX = boardW - cur.w / 2 - 4;
          const dir = cur.x <= hit.x ? -1 : 1;
          const horizCandidates = [
            Math.max(minX, Math.min(maxX, Math.round(hit.x + dir * ((cur.w + hit.w) / 2 + 12)))),
            Math.max(minX, Math.min(maxX, Math.round(hit.x - dir * ((cur.w + hit.w) / 2 + 12)))),
          ];
          let resolved = false;
          for (const cx of horizCandidates) {
            if (!firstHit(cx, cur.y)) { cur.x = cx; resolved = true; break; }
          }
          if (!resolved) {
            const vertCandidates = [cur.y + cur.h * 0.72, cur.y - cur.h * 0.72, cur.maxY, cur.minY];
            for (const cy of vertCandidates) {
              const clamped = Math.max(cur.minY, Math.min(cur.maxY, Math.round(cy)));
              if (!firstHit(cur.x, clamped)) { cur.y = clamped; resolved = true; break; }
            }
          }
          if (!resolved && !hit.node) {
            const step = Math.ceil((cur.h + 2) / 2);
            const up = Math.max(hit.minY, Math.round(hit.y - step));
            const down = Math.min(cur.maxY, Math.round(cur.y + step));
            if (down - up >= Math.min(cur.h, hit.h) - 2) {
              hit.y = up;
              cur.y = down;
            }
          }
        }
      }

      for (const cur of placedLabels) {
        cur.e.text.setAttribute('x', cur.x);
        cur.e.text.setAttribute('y', cur.y);
        if (cur.back) {
          cur.e.text.setAttribute('transform', 'rotate(-90 ' + cur.x + ' ' + cur.y + ')');
          cur.e.labelBg.setAttribute('transform', 'rotate(-90 ' + cur.x + ' ' + cur.y + ')');
        }
        cur.e.labelBg.setAttribute('x', cur.x - cur.w / 2);
        cur.e.labelBg.setAttribute('y', cur.y - cur.h / 2);
        cur.e.labelBg.setAttribute('width', cur.w);
        cur.e.labelBg.setAttribute('height', cur.h);
      }
    }
    const observer = new ResizeObserver(draw);
    observer.observe(wrap);
    observer.observe(board);
    nodes.forEach(n => observer.observe(n.element));
    requestAnimationFrame(draw);
    return wrap;
  }

  function mapCompareColumnActions(cols: any[], actions: any[]): ({ action: any; idx: number } | null)[] | null {
    if (!Array.isArray(cols) || !cols.length || !Array.isArray(actions) || !actions.length) return null;
    if (actions.length > cols.length) return null;
    const slots: ({ action: any; idx: number } | null)[] = cols.map(() => null);
    const norm = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const colNorms = cols.map((c) => norm(c.label));
    const unmatched: { action: any; idx: number }[] = [];

    for (let i = 0; i < actions.length; i += 1) {
      const action = actions[i];
      let matchedCol = -1;
      if (Number.isInteger(action.column) && action.column >= 0 && action.column < cols.length && !slots[action.column]) {
        matchedCol = action.column;
      } else if (typeof action.column === 'string' && action.column.trim()) {
        const target = norm(action.column);
        const found = colNorms.findIndex((cn, ci) => !slots[ci] && cn && cn === target);
        if (found >= 0) matchedCol = found;
      } else {
        const aNorm = norm(action.label);
        const hits = colNorms
          .map((cn, ci) => ({ cn, ci }))
          .filter(({ cn, ci }) => !slots[ci] && cn.length >= 1 && (
            aNorm === cn
            || ` ${aNorm} `.includes(` ${cn} `)
            || (cn.length >= 3 && aNorm.includes(cn))
          ));
        if (hits.length === 1) matchedCol = hits[0].ci;
      }
      if (matchedCol >= 0) slots[matchedCol] = { action, idx: i };
      else unmatched.push({ action, idx: i });
    }

    if (unmatched.length && actions.length === cols.length) {
      for (const item of unmatched) {
        const open = slots.findIndex((s) => s === null);
        if (open < 0) return null;
        slots[open] = item;
      }
      return slots;
    }

    if (unmatched.length) return null;
    return slots;
  }

  function renderCompare(spec, { streaming = false, onActionPrompt, onPrefillPrompt, store = null }: { streaming?: boolean; onActionPrompt?: any; onPrefillPrompt?: any; store?: any } = {}) {
    const { cols, rows, sortable } = spec;
    const colActionSlots = mapCompareColumnActions(cols, spec.actions);
    const hasColActions = Boolean(colActionSlots);

    const scroller = el('div', 'cui-table-scroll');
    const table = el(
      'table',
      `cui-compare-table${hasColActions ? ' has-col-actions' : ''}${cols.length >= 3 ? ' is-multi-col' : ''}`,
    );
    table.style.minWidth = `${(cols.length >= 3 ? 86 : 90) + cols.length * (hasColActions ? 116 : 72)}px`;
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
            checkYes.appendChild(svgIcon(['M5 12l5 5l10 -10']));
            td.appendChild(checkYes);
          } else if (v === false) {
            const checkNo = el('span', 'cui-bool is-no');
            checkNo.setAttribute('aria-label', 'No');
            checkNo.appendChild(svgIcon(['M18 6l-12 12', 'M6 6l12 12']));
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
    if (hasColActions && colActionSlots) {
      const tfoot = document.createElement('tfoot');
      tfoot.className = 'cui-compare-actions';
      const trFoot = document.createElement('tr');
      trFoot.appendChild(el('td', 'cui-td-feature cui-compare-actions-spacer'));
      cols.forEach((c, idx) => {
        const td = el('td', `cui-compare-action-cell${c.highlight ? ' is-highlight' : ''}`);
        const slot = colActionSlots[idx];
        if (slot) {
          const btn = buildActionButton(slot.action, slot.idx, store, {
            onActionPrompt,
            onPrefillPrompt,
            streaming,
            recommended: Boolean(c.highlight),
            blockTitle: String(spec.title || ''),
            colLabel: String(c.label || ''),
          });
          td.appendChild(btn);
        }
        trFoot.appendChild(td);
      });
      tfoot.appendChild(trFoot);
      table.appendChild(tfoot);
      (scroller as any).cuiInlineActions = true;
    }
    renderRows();
    scroller.appendChild(table);
    return scroller;
  }

  const MAP_TILE_SIZE = 256;
  const MAP_MIN_ZOOM = 1;
  const MAP_MAX_ZOOM = 17;
  const MAP_MAX_LAT = 85.05112878;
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

  function mapPinColor(raw: any): string {
    if (typeof raw === 'string') {
      const c = raw.trim();
      if (/^#[0-9a-fA-F]{3,8}$/.test(c) || /^rgb\([0-9,\s.%/]+\)$/.test(c) || /^hsl\([0-9,\s.%deg/]+\)$/.test(c)) return c;
    }
    return 'var(--cui-blue, #2f81f7)';
  }

  function renderMap(spec: any, { openExternal, fetchMapTile = null, streaming = false }: { openExternal?: (url: string) => void; fetchMapTile?: ((req: { theme: string; z: number; x: number; y: number }) => Promise<string | null>) | null; streaming?: boolean } = {}) {
    const { pins, isRoute } = spec;
    const links = buildMapLinks(pins, { route: isRoute });
    const styledPins = pins.map((p, idx) => ({ ...p, idx, color: mapPinColor(p.color), mark: idx < 26 ? String.fromCharCode(65 + idx) : String(idx + 1) }));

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

    const scaleBox = el('div', 'cui-map-scale');
    const scaleBar = el('span', 'cui-map-scale-line');
    const scaleText = el('span', 'cui-map-scale-text');
    scaleBox.append(scaleText, scaleBar);

    const attrib = el('span', 'cui-map-attrib', 'Coordinate grid');

    const hud = el('div', 'cui-map-hud');
    const fitBtn = el('button', 'cui-map-hud-btn cui-map-fit-btn');
    fitBtn.type = 'button';
    fitBtn.title = 'Fit all pins (0)';
    fitBtn.setAttribute('aria-label', 'Fit all pins');
    fitBtn.appendChild(svgIcon(['M4 8v-2a2 2 0 0 1 2 -2h2', 'M4 16v2a2 2 0 0 0 2 2h2', 'M16 4h2a2 2 0 0 1 2 2v2', 'M16 20h2a2 2 0 0 0 2 -2v-2']));

    const zoomInBtn = el('button', 'cui-map-hud-btn');
    zoomInBtn.type = 'button';
    zoomInBtn.title = 'Zoom in (+)';
    zoomInBtn.setAttribute('aria-label', 'Zoom in');
    zoomInBtn.appendChild(svgIcon(['M12 5l0 14', 'M5 12l14 0']));

    const zoomOutBtn = el('button', 'cui-map-hud-btn');
    zoomOutBtn.type = 'button';
    zoomOutBtn.title = 'Zoom out (-)';
    zoomOutBtn.setAttribute('aria-label', 'Zoom out');
    zoomOutBtn.appendChild(svgIcon(['M5 12l14 0']));
    hud.append(fitBtn, zoomInBtn, zoomOutBtn);

    stage.append(canvas, overlay, pinLayer, scaleBox, hud);

    const detail = el('div', 'cui-map-coords');
    detail.setAttribute('aria-live', 'polite');
    const pinButtons: HTMLButtonElement[] = [];
    const pinList = el('div', 'cui-map-pin-list');
    const pinRows: HTMLButtonElement[] = [];

    const selectPin = (idx: number) => {
      const p = styledPins[idx];
      if (!p) return;
      detail.textContent = `${p.label} · ${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}${p.note ? ` · ${p.note}` : ''}`;
      [...pinButtons, ...pinRows].forEach((btn) => {
        const i = Number(btn.dataset.pin);
        btn.classList.toggle('is-active', i === idx);
        btn.setAttribute('aria-pressed', String(i === idx));
      });
    };

    for (const p of styledPins) {
      const btn = el('button', 'cui-map-pin-btn') as HTMLButtonElement;
      btn.type = 'button';
      btn.title = p.label;
      btn.dataset.pin = String(p.idx);
      btn.setAttribute('aria-label', `${p.mark}: ${p.label}${p.note ? ` — ${p.note}` : ''}`);
      const marker = svgEl('svg', { viewBox: '0 0 34 40', class: 'cui-map-pin-svg', 'aria-hidden': 'true' });
      const body = svgEl('path', { d: 'M17 39Q1 25 1 17a16 16 0 1 1 32 0Q33 25 17 39Z', class: 'cui-map-pin-body' });
      body.style.fill = p.color;
      const mark = svgEl('text', { x: 17, y: 23, 'text-anchor': 'middle', class: 'cui-map-pin-mark' });
      mark.textContent = p.mark;
      marker.append(body, mark);
      btn.append(marker);

      const row = el('button', 'cui-map-pin-row') as HTMLButtonElement;
      row.type = 'button';
      row.dataset.pin = String(p.idx);
      const rowMark = el('b', '', p.mark);
      rowMark.style.color = p.color;
      row.append(rowMark, el('span', '', p.label));
      row.addEventListener('click', () => {
        selectPin(p.idx);
        centerLat = p.lat;
        centerLng = p.lng;
        scheduleRender();
      });
      pinRows.push(row);
      pinList.appendChild(row);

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
      ctx.strokeStyle = light ? 'rgba(255, 255, 255, 0.9)' : 'rgba(255, 255, 255, 0.07)';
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
        ctx.fillStyle = light ? '#e4e5e7' : '#25262a';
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
          attrib.textContent = '© Esri · © OpenStreetMap';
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
      scaleText.textContent = nice.label;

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

    const meta = el('div', 'cui-map-meta');
    meta.append(el('b', '', isRoute ? `${formatNumber(totalKm, { decimals: totalKm < 10 ? 1 : 0 })} km direct` : `${styledPins.length} ${styledPins.length === 1 ? 'place' : 'places'}`), attrib);
    const actions = el('div', 'cui-map-actions');
    for (const link of links) {
      const btn = el('button', 'cui-map-link');
      btn.type = 'button';
      if (streaming) btn.disabled = true;
      btn.dataset.mapProvider = link.id;
      btn.dataset.href = link.url;
      btn.append(svgIcon(['M12 6h-6a2 2 0 0 0 -2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-6', 'M11 13l9 -9', 'M15 4h5v5']), link.label);
      btn.addEventListener('click', () => {
        if (typeof openExternal === 'function') openExternal(link.url);
      });
      actions.appendChild(btn);
    }
    wrap.append(stage, meta, pinList, detail, actions);
    return wrap;
  }

  function buildActionButton(
    action: any,
    idx: number,
    store: any,
    {
      onActionPrompt,
      onPrefillPrompt,
      streaming = false,
      recommended = false,
      blockTitle = '',
      colLabel = '',
    }: {
      onActionPrompt?: (text: string, meta?: { label?: string; title?: string; column?: string; recommended?: boolean }) => any;
      onPrefillPrompt?: (text: string) => void;
      streaming?: boolean;
      recommended?: boolean;
      blockTitle?: string;
      colLabel?: string;
    } = {},
  ) {
    const isPrimary = action.variant === 'primary' || Boolean(recommended);
    const btn = el(
      'button',
      `cui-action-btn${isPrimary ? ' is-primary' : ''}${recommended ? ' is-recommended' : ''}`,
      action.label,
    );
    btn.type = 'button';
    btn.dataset.cuiAction = String(idx);
    if (recommended) btn.dataset.cuiRecommended = '1';
    const previewPrompt = String(action.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 140);
    btn.title = typeof onActionPrompt === 'function'
      ? `Send or queue: ${previewPrompt}`
      : 'Prefill prompt in composer (does not auto-send)';
    if (streaming) btn.disabled = true;
    btn.addEventListener('click', () => {
      const vars = store ? (typeof store.getTemplateVars === 'function' ? store.getTemplateVars() : store.get()) : null;
      const text = interpolateTemplate(action.prompt, vars);
      if (!text) return;
      let outcome: any = null;
      if (typeof onActionPrompt === 'function') {
        outcome = onActionPrompt(text, {
          label: action.label,
          title: blockTitle,
          column: colLabel,
          recommended: Boolean(recommended),
        });
      } else if (typeof onPrefillPrompt === 'function') {
        onPrefillPrompt(text);
        outcome = 'prefilled';
      }
      if (outcome === false) return;
      btn.classList.add('is-confirmed');
      const original = action.label;
      btn.textContent = outcome === 'queued' ? 'Queued ✓' : outcome === 'sent' ? 'Sent ✓' : 'Prefilled ✓';
      setTimeout(() => {
        btn.textContent = original;
        btn.classList.remove('is-confirmed');
      }, 1400);
    });
    return btn;
  }

  function renderActions(
    actions: any,
    store: any,
    {
      onActionPrompt,
      onPrefillPrompt,
      streaming = false,
      blockTitle = '',
    }: {
      onActionPrompt?: (text: string, meta?: { label?: string; title?: string; column?: string; recommended?: boolean }) => any;
      onPrefillPrompt?: (text: string) => void;
      streaming?: boolean;
      blockTitle?: string;
    } = {},
  ) {
    if (!Array.isArray(actions) || !actions.length) return null;
    const bar = el('div', 'cui-actions');
    for (const [idx, action] of actions.entries()) {
      bar.appendChild(buildActionButton(action, idx, store, { onActionPrompt, onPrefillPrompt, streaming, blockTitle }));
    }
    return bar;
  }

  const SECURE_HOW = [
    'Your text is encrypted on this computer with the recipient\u2019s public key (age). It is not sent anywhere.',
    'Only the encrypted file is saved, in your home folder under \u201cClanker Secure Transfer\u201d. The text never enters the chat or its history, and the agent cannot read it.',
    'Only the holder of the matching private key can open it, for example with age -d -i key.txt file.age.',
  ];

  // Tabler Icons Outline, MIT, Copyright (c) 2020-2026 Paweł Kuna.
  function svgIcon(paths) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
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

  const HEAD_ICONS: Record<string, string[]> = {
    metric: ['M10 20.777a8.942 8.942 0 0 1 -2.48 -.969', 'M14 3.223a9.003 9.003 0 0 1 0 17.554', 'M4.579 17.093a8.961 8.961 0 0 1 -1.227 -2.592', 'M3.124 10.5c.16 -.95 .468 -1.85 .9 -2.675l.169 -.305', 'M6.907 4.579a8.954 8.954 0 0 1 3.093 -1.356', 'M9 12l2 2l4 -4'],
    bar: ['M3 13a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -6', 'M15 9a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v10a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -10', 'M9 5a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -14', 'M4 20h14'],
    hbar: ['M3 13a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -6', 'M15 9a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v10a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -10', 'M9 5a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v14a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1l0 -14', 'M4 20h14'],
    line: ['M4 19l16 0', 'M4 15l4 -6l4 2l4 -5l4 4'],
    area: ['M4 19l4 -6l4 2l4 -5l4 4l0 5l-16 0', 'M4 12l3 -4l4 2l5 -6l4 4'],
    donut: ['M10 3.2a9 9 0 1 0 10.8 10.8a1 1 0 0 0 -1 -1h-3.8a4.1 4.1 0 1 1 -5 -5v-4a.9 .9 0 0 0 -1 -.8', 'M15 3.5a9 9 0 0 1 5.5 5.5h-4.5a9 9 0 0 0 -1 -1v-4.5'],
    stacked: ['M8 6a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v8a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2l0 -8', 'M16 16v2a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2v-8a2 2 0 0 1 2 -2h2'],
    waterfall: ['M18 21v-14', 'M9 15l3 -3l3 3', 'M15 10l3 -3l3 3', 'M3 21l18 0', 'M12 21l0 -9', 'M3 6l3 -3l3 3', 'M6 21v-18'],
    dumbbell: ['M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0', 'M12 7v5l3 3'],
    calc: ['M4 5a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2l0 -14', 'M8 8a1 1 0 0 1 1 -1h6a1 1 0 0 1 1 1v1a1 1 0 0 1 -1 1h-6a1 1 0 0 1 -1 -1l0 -1', 'M8 14l0 .01', 'M12 14l0 .01', 'M16 14l0 .01', 'M8 17l0 .01', 'M12 17l0 .01', 'M16 17l0 .01'],
    plot: ['M3 19a2 2 0 0 0 2 2c2 0 2 -4 3 -9s1 -9 3 -9a2 2 0 0 1 2 2', 'M5 12h6', 'M15 12l6 6', 'M15 18l6 -6'],
    compare: ['M3 4a1 1 0 0 1 1 -1h16a1 1 0 0 1 1 1v16a1 1 0 0 1 -1 1h-16a1 1 0 0 1 -1 -1v-16', 'M12 3v18'],
    map: ['M12 18.5l-3 -1.5l-6 3v-13l6 -3l6 3l6 -3v7.5', 'M9 4v13', 'M15 7v5.5', 'M21.121 20.121a3 3 0 1 0 -4.242 0c.418 .419 1.125 1.045 2.121 1.879c1.051 -.89 1.759 -1.516 2.121 -1.879', 'M19 18v.01'],
    group: ['M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2l0 -2', 'M4 16a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2l0 -2'],
    flowchart: ['M3 17a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2l0 -2', 'M15 17a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2l0 -2', 'M9 5a2 2 0 0 1 2 -2h2a2 2 0 0 1 2 2v2a2 2 0 0 1 -2 2h-2a2 2 0 0 1 -2 -2l0 -2', 'M6 15v-1a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v1', 'M12 9l0 3'],
    timeline: ['M4 16l6 -7l5 5l5 -6', 'M14 14a1 1 0 1 0 2 0a1 1 0 1 0 -2 0', 'M9 9a1 1 0 1 0 2 0a1 1 0 1 0 -2 0', 'M3 16a1 1 0 1 0 2 0a1 1 0 1 0 -2 0', 'M19 8a1 1 0 1 0 2 0a1 1 0 1 0 -2 0'],
    diff: ['M4 6a2 2 0 1 0 4 0a2 2 0 1 0 -4 0', 'M16 18a2 2 0 1 0 4 0a2 2 0 1 0 -4 0', 'M11 6h5a2 2 0 0 1 2 2v8', 'M14 9l-3 -3l3 -3', 'M13 18h-5a2 2 0 0 1 -2 -2v-8', 'M10 15l3 3l-3 3'],
    checklist: ['M9.615 20h-2.615a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v8', 'M14 19l2 2l4 -4', 'M9 8h4', 'M9 12h2'],
    slider: ['M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-12', 'M12 2v20', 'M8.5 10l-2 2l2 2', 'M15.5 10l2 2l-2 2'],
    sequence: ['M5 4v16', 'M12 4v16', 'M19 4v16', 'M5 9h7', 'M12 15h7'],
    heatmap: ['M4 5a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1v-4', 'M14 5a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1v-4', 'M4 15a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1v-4', 'M14 15a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v4a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1v-4'],
    board: ['M3 5a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1v-3', 'M11 5a1 1 0 0 1 1 -1h8a1 1 0 0 1 1 1v3a1 1 0 0 1 -1 1h-8a1 1 0 0 1 -1 -1v-3', 'M3 13a1 1 0 0 1 1 -1h8a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-8a1 1 0 0 1 -1 -1v-6', 'M15 13a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v6a1 1 0 0 1 -1 1h-4a1 1 0 0 1 -1 -1v-6'],
    cards: ['M4 5a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z', 'M8 8h2v2h-2z', 'M13 8h3', 'M8 14h8', 'M8 17h5'],
    svg: ['M12 3l8 4.5v9l-8 4.5l-8 -4.5v-9z', 'M12 12l8 -4.5', 'M12 12v9', 'M12 12l-8 -4.5'],
    widget: ['M4 4m0 2a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2z', 'M8 9l3 3l-3 3', 'M13 15h3'],
    secure: ['M11.5 21h-4.5a2 2 0 0 1 -2 -2v-6a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v.5', 'M11 16a1 1 0 1 0 2 0a1 1 0 0 0 -2 0', 'M8 11v-4a4 4 0 1 1 8 0v4', 'M15 19l2 2l4 -4'],
  };
  const headIcon = (spec) => HEAD_ICONS[spec.type === 'chart' ? spec.variant || 'bar' : spec.type];

  function truncateAgeKey(recipient) {
    const s = String(recipient || '').trim();
    return s.length > 22 ? `${s.slice(0, 14)}\u2026${s.slice(-8)}` : s;
  }

  /**
   * The inline Secure Text Transfer box. It only collects a public key (or saved recipient name) and some text and hands
   * both to `onSecureSave` (the host encrypts and writes the file); the text is never put in the block, the chat or any
   * state, and the field is emptied once saved. “How it works” folds out above the fields.
   */
  function renderSecure(spec: any, { onSecureSave, getSecureRecipients = null, streaming = false }: { onSecureSave?: (payload: any) => Promise<any>; getSecureRecipients?: (() => Promise<any>) | null; streaming?: boolean } = {}) {
    const wrap = el('div', 'cui-secure');
    const eye = el('button', 'cui-secure-eye');
    eye.type = 'button';
    eye.setAttribute('aria-label', 'How Secure Text Transfer works');
    eye.setAttribute('aria-expanded', 'false');
    eye.append(svgIcon(['M9 6l6 6l-6 6']), 'How it works');
    const how = el('ul', 'cui-secure-how');
    how.hidden = true;
    for (const line of SECURE_HOW) how.appendChild(el('li', '', line));
    eye.addEventListener('click', () => {
      how.hidden = !how.hidden;
      eye.setAttribute('aria-expanded', String(!how.hidden));
      eye.classList.toggle('is-open', !how.hidden);
    });

    const keyLabel = el('label', 'cui-secure-label');
    const keyLabelText = el('span', 'cui-secure-label-text', 'Recipient\u2019s public key');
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
        keyLabelText.textContent = 'Recipient\u2019s public key';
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
    const reveal = el('button', 'cui-action-btn');
    reveal.type = 'button';
    const revealText = el('span', '', 'Show');
    reveal.append(svgIcon(['M10 12a2 2 0 1 0 4 0a2 2 0 0 0 -4 0', 'M21 12c-2.4 4 -5.4 6 -9 6c-3.6 0 -6.6 -2 -9 -6c2.4 -4 5.4 -6 9 -6c3.6 0 6.6 2 9 6']), revealText);
    reveal.addEventListener('click', () => {
      const masked = text.classList.toggle('is-masked');
      revealText.textContent = masked ? 'Show' : 'Hide';
    });
    const save = el('button', 'cui-action-btn is-primary');
    save.type = 'button';
    save.append(svgIcon(['M5 13a2 2 0 0 1 2 -2h10a2 2 0 0 1 2 2v6a2 2 0 0 1 -2 2h-10a2 2 0 0 1 -2 -2v-6', 'M11 16a1 1 0 1 0 2 0a1 1 0 0 0 -2 0', 'M8 11v-4a4 4 0 1 1 8 0v4']), 'Encrypt and save');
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

    if (note) wrap.appendChild(note);
    wrap.append(eye, how, keyLabel, textLabel, bar, status);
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

    const oneTrack = spec.mode === 'tracks' && spec.tracks.length === 1;
    if (statusSet.size > 1 && !oneTrack) {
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
      const step = span / 4;
      const nice = axisKind === 'time' || axisKind === 'date' ? [] : niceTicks(minVal, maxVal, 4).filter((v) => v >= minVal && v <= maxVal);
      const ticks = nice.length >= 3 ? nice : [0, 1, 2, 3, 4].map((i) => minVal + i * step);
      const at = (v) => ((v - minVal) / span) * 100;
      const axisTrack = el('div', 'cui-tl-axis-track');
      ticks.forEach((val, i) => {
        const pct = at(val);
        const tick = el('span', `cui-tl-tick${pct < 1 ? ' is-start' : pct > 99 ? ' is-end' : ''}`, formatTimelineTick(val, axisKind, unit));
        tick.style.left = `${pct.toFixed(2)}%`;
        if (i % 2) tick.classList.add('is-minor');
        axisTrack.appendChild(tick);
      });
      if (!oneTrack) wrap.appendChild(axisTrack);

      const tracksEl = el('div', 'cui-tl-tracks');
      tracks.forEach((tr, tIdx) => {
        const row = el('div', 'cui-tl-track-row');
        const trackLbl = el('div', 'cui-tl-track-label', tr.label);
        trackLbl.title = tr.label;
        const lane = el('div', 'cui-tl-lane');

        if (!oneTrack) {
          for (const val of ticks) {
            const guide = el('span', 'cui-tl-guide');
            guide.style.left = `${at(val).toFixed(2)}%`;
            lane.appendChild(guide);
          }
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
            btn.style.width = leftPct + widthPct < 99.9 ? `calc(${widthPct.toFixed(2)}% - 5px)` : `${widthPct.toFixed(2)}%`;
            const iconPath = it.status === 'done'
              ? ['M5 12l5 5l10 -10']
              : it.status === 'active'
                ? ['M3 12a9 9 0 1 0 18 0a9 9 0 0 0 -18 0', 'M12 7v5l3 3']
                : it.status === 'risk'
                  ? ['M12 9v4', 'M10.363 3.591l-8.106 13.534a1.914 1.914 0 0 0 1.636 2.871h16.214a1.914 1.914 0 0 0 1.636 -2.87l-8.106 -13.536a1.914 1.914 0 0 0 -3.274 0', 'M12 16h.01']
                  : null;
            const title = el('span', 'cui-tl-bar-title');
            if (iconPath) {
              const ico = svgIcon(iconPath);
              ico.classList.add('cui-tl-bar-ico');
              title.appendChild(ico);
            }
            title.appendChild(el('span', 'cui-tl-bar-label', it.label));
            btn.append(title, el('span', 'cui-tl-bar-status', TIMELINE_STATUS_LABELS[it.status]));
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

        row.append(trackLbl, ...(oneTrack ? [axisTrack] : []), lane);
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

    const single = items.length === 1;
    if (!single) wrap.appendChild(summaryRow);

    const list = el('div', `cui-diff-list${single ? ' is-single' : ''}`);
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
      const acceptBtn = el('button', 'cui-diff-pill is-accept') as HTMLButtonElement;
      acceptBtn.append(svgIcon(['M5 12l5 5l10 -10']), 'Accept');
      acceptBtn.type = 'button';
      acceptBtn.dataset.diffAction = 'accept';
      acceptBtn.setAttribute('aria-pressed', 'false');
      const flagBtn = el('button', 'cui-diff-pill is-flag') as HTMLButtonElement;
      flagBtn.append(svgIcon(['M5 5a5 5 0 0 1 7 0a5 5 0 0 0 7 0v9a5 5 0 0 1 -7 0a5 5 0 0 0 -7 0v-9', 'M5 21v-7']), 'Flag');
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
      hunkHead.append(titleGroup);
      if (single) hunkHead.append(summaryRow);
      hunk.appendChild(hunkHead);

      const diffSegs = computeWordDiff(item.before, item.after);
      const isCompactInline = item.before.length <= 48 && item.after.length <= 48 && !item.before.includes('\n') && !item.after.includes('\n');
      if (isCompactInline) {
        hunk.classList.add('is-inline');
        const inlineRow = el('div', 'cui-diff-inline');
        const delSpan = el('del', 'cui-diff-del', item.before || '—');
        const arrow = el('span', 'cui-diff-arrow');
        arrow.appendChild(svgIcon(['M5 12l14 0', 'M15 16l4 -4', 'M15 8l4 4']));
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
      hunk.appendChild(controls);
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

      progressText.textContent = `${done} of ${total} done`;
      blockerText.textContent = openBlockers > 0
        ? `${openBlockers} ${openBlockers === 1 ? 'blocker' : 'blockers'} open`
        : (remaining === 0 ? 'All clear' : '');
      blockerText.className = `cui-check-blocker-text${openBlockers > 0 ? ' is-blocker' : remaining === 0 ? ' is-clear' : ''}`;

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

    wrap.append(list, progressHead);
    updateProgress(false);
    return wrap;
  }

  function renderSlider(spec, { loadImage = null, streaming = false } = {}) {
    const wrap = el('div', `cui-slider cui-slider-${spec.orientation}`);
    let pct = spec.initial;
    let viewMode = spec.mode || 'split'; // 'split' | 'side-by-side' | 'onion'

    // Header tool: compact view-mode segmented toggle (Split | Side by side | Onion)
    const modeBar = el('div', 'cui-slider-modes');
    modeBar.setAttribute('role', 'tablist');
    modeBar.setAttribute('aria-label', 'Comparison view mode');
    const modeButtons: Record<string, HTMLButtonElement> = {};
    for (const [key, lbl] of [['split', 'Split'], ['side-by-side', 'Side by side'], ['onion', 'Onion']]) {
      const btn = el('button', `cui-slider-mode${key === viewMode ? ' is-active' : ''}`, lbl) as HTMLButtonElement;
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', String(key === viewMode));
      btn.dataset.mode = key;
      btn.disabled = streaming;
      btn.addEventListener('click', () => {
        if (streaming) return;
        setMode(key);
      });
      modeButtons[key] = btn;
      modeBar.appendChild(btn);
    }
    (wrap as any).cuiHeadTool = modeBar;

    // Interactive stage (used for Split and Onion modes)
    const stage = el('div', 'cui-slider-stage');
    stage.dataset.orientation = spec.orientation;

    const afterImg = document.createElement('img');
    afterImg.className = 'cui-slider-img is-after';
    afterImg.alt = spec.after.label;
    afterImg.draggable = false;

    const beforeLayer = el('div', 'cui-slider-before-layer');
    const beforeImg = document.createElement('img');
    beforeImg.className = 'cui-slider-img is-before';
    beforeImg.alt = spec.before.label;
    beforeImg.draggable = false;
    beforeLayer.appendChild(beforeImg);

    const beforeTag = el('span', 'cui-slider-tag is-before', spec.before.label);
    const afterTag = el('span', 'cui-slider-tag is-after', spec.after.label);

    const divider = el('div', 'cui-slider-divider');
    const handle = el('button', 'cui-slider-handle') as HTMLButtonElement;
    handle.type = 'button';
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', `Compare ${spec.before.label} and ${spec.after.label}`);
    handle.setAttribute('aria-valuemin', '0');
    handle.setAttribute('aria-valuemax', '100');
    handle.setAttribute('aria-valuenow', String(pct));
    handle.setAttribute('aria-orientation', spec.orientation);
    handle.disabled = streaming;
    const chevrons = spec.orientation === 'vertical'
      ? svgIcon(['M8 9l4 -4l4 4', 'M8 15l4 4l4 -4'])
      : svgIcon(['M9 8l-4 4l4 4', 'M15 8l4 4l-4 4']);
    handle.appendChild(chevrons);
    divider.appendChild(handle);

    const loadingNote = el('div', 'cui-slider-loading', 'Loading images…');
    stage.append(afterImg, beforeLayer, beforeTag, afterTag, divider, loadingNote);

    // Side-by-side 2-up comparison view
    const sideBySide = el('div', 'cui-slider-pair');
    sideBySide.hidden = true;
    const mkPane = (labelText, sideCls) => {
      const pane = el('figure', `cui-slider-pane ${sideCls}`);
      const img = document.createElement('img');
      img.className = 'cui-slider-pair-img';
      img.alt = labelText;
      img.draggable = false;
      const cap = el('figcaption', 'cui-slider-pair-cap', labelText);
      pane.append(img, cap);
      return { pane, img };
    };
    const pairBefore = mkPane(spec.before.label, 'is-before');
    const pairAfter = mkPane(spec.after.label, 'is-after');
    sideBySide.append(pairBefore.pane, pairAfter.pane);

    function syncVisual() {
      const clamped = Math.max(0, Math.min(100, pct));
      pct = clamped;
      handle.setAttribute('aria-valuenow', String(Math.round(clamped)));

      if (viewMode === 'split') {
        beforeLayer.style.opacity = '1';
        if (spec.orientation === 'vertical') {
          beforeLayer.style.clipPath = `inset(0 0 ${(100 - clamped).toFixed(2)}% 0)`;
          divider.style.top = `${clamped.toFixed(2)}%`;
          divider.style.left = '';
        } else {
          beforeLayer.style.clipPath = `inset(0 ${(100 - clamped).toFixed(2)}% 0 0)`;
          divider.style.left = `${clamped.toFixed(2)}%`;
          divider.style.top = '';
        }
        beforeTag.style.opacity = clamped < 14 ? '0.18' : '1';
        afterTag.style.opacity = clamped > 86 ? '0.18' : '1';
      } else if (viewMode === 'onion') {
        beforeLayer.style.clipPath = 'none';
        beforeLayer.style.opacity = (clamped / 100).toFixed(3);
        beforeTag.style.opacity = clamped < 10 ? '0.35' : '1';
        afterTag.style.opacity = clamped > 90 ? '0.35' : '1';
      }
    }

    function setPct(next) {
      pct = Math.max(0, Math.min(100, next));
      syncVisual();
    }

    function setMode(nextMode) {
      viewMode = nextMode;
      wrap.dataset.mode = viewMode;
      for (const [k, btn] of Object.entries(modeButtons)) {
        const active = k === viewMode;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
      }
      const isPair = viewMode === 'side-by-side';
      stage.hidden = isPair;
      sideBySide.hidden = !isPair;
      divider.hidden = viewMode !== 'split';
      syncVisual();
    }

    // Pointer scrubbing anywhere on the stage in Split and Onion modes
    let dragging = false;
    const updateFromClient = (clientX, clientY) => {
      const rect = stage.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const ratio = spec.orientation === 'vertical'
        ? (clientY - rect.top) / rect.height
        : (clientX - rect.left) / rect.width;
      setPct(ratio * 100);
    };
    stage.addEventListener('pointerdown', (ev) => {
      if (streaming || (viewMode !== 'split' && viewMode !== 'onion') || ev.button !== 0) return;
      dragging = true;
      stage.classList.add('is-dragging');
      try { stage.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      updateFromClient(ev.clientX, ev.clientY);
    });
    stage.addEventListener('pointermove', (ev) => {
      if (!dragging) return;
      updateFromClient(ev.clientX, ev.clientY);
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      stage.classList.remove('is-dragging');
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    handle.addEventListener('keydown', (ev) => {
      if (streaming) return;
      const step = ev.shiftKey ? 10 : 2;
      if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') { ev.preventDefault(); setPct(pct - step); }
      else if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') { ev.preventDefault(); setPct(pct + step); }
      else if (ev.key === 'Home') { ev.preventDefault(); setPct(0); }
      else if (ev.key === 'End') { ev.preventDefault(); setPct(100); }
      else if (ev.key === ' ') { ev.preventDefault(); setPct(pct < 25 ? 50 : pct < 75 ? 100 : 0); }
    });

    // Resolve images (data URI directly, or host loadPreview bridge for local paths)
    let loadedCount = 0;
    let failedCount = 0;
    let fitWidthPx = 0;
    const applyFitWidth = () => {
      if (fitWidthPx <= 0) return;
      const val = `${fitWidthPx}px`;
      wrap.style.setProperty('--cui-slider-fit-w', val);
      const ownerCard = wrap.closest('.cui-card.cui-type-slider') as HTMLElement | null;
      if (ownerCard) ownerCard.style.setProperty('--cui-slider-fit-w', val);
    };
    const markDone = (ok, naturalW = 0, naturalH = 0) => {
      if (ok) {
        loadedCount += 1;
        if (naturalW > 0 && naturalH > 0 && !stage.style.aspectRatio) {
          const aspect = Math.max(0.45, Math.min(3.2, naturalW / naturalH));
          const ratioStr = String(aspect.toFixed(4));
          stage.style.aspectRatio = ratioStr;
          pairBefore.img.style.aspectRatio = ratioStr;
          pairAfter.img.style.aspectRatio = ratioStr;
          fitWidthPx = Math.max(320, Math.min(naturalW, Math.round(460 * aspect)));
          applyFitWidth();
          queueMicrotask(applyFitWidth);
        }
      } else {
        failedCount += 1;
      }
      if (loadedCount + failedCount >= 2) {
        if (failedCount > 0) {
          loadingNote.textContent = 'Could not load one or more comparison images.';
          loadingNote.classList.add('is-error');
        } else {
          loadingNote.hidden = true;
          stage.classList.add('is-loaded');
        }
      }
    };

    const bindSide = (src, primaryImg, secondaryImg) => {
      primaryImg.addEventListener('load', () => markDone(true, primaryImg.naturalWidth, primaryImg.naturalHeight), { once: true });
      primaryImg.addEventListener('error', () => markDone(false), { once: true });
      if (/^data:image\//i.test(src)) {
        primaryImg.src = src;
        secondaryImg.src = src;
        return;
      }
      if (typeof loadImage === 'function') {
        void Promise.resolve(loadImage(src)).then((reply) => {
          if (!stage.isConnected) return;
          if (!reply || reply.error || !reply.uri) {
            markDone(false);
            return;
          }
          primaryImg.src = reply.uri;
          secondaryImg.src = reply.uri;
        }).catch(() => markDone(false));
      } else {
        markDone(false);
      }
    };

    bindSide(spec.before.src, beforeImg, pairBefore.img);
    bindSide(spec.after.src, afterImg, pairAfter.img);

    wrap.append(stage, sideBySide);
    if (spec.note) wrap.appendChild(el('div', 'cui-card-note', spec.note));
    setMode(viewMode);
    return wrap;
  }

  function renderSequence(spec, { streaming = false, emitState = null } = {}) {
    const wrap = el('div', 'cui-seq');
    const scroller = el('div', 'cui-seq-scroll');

    const actors = spec.actors;
    const messages = spec.messages;
    const actorIndex = new Map<string, number>();
    actors.forEach((a, i) => actorIndex.set(a.id, i));
    const actorById = new Map<string, any>();
    actors.forEach((a) => actorById.set(a.id, a));

    // Layout geometry
    const colW = actors.length <= 3 ? 178 : actors.length === 4 ? 148 : 126;
    const marginX = 32;
    const padRight = 28;
    const headerH = actors.some((a) => a.detail) ? 48 : 34;
    const topY = 12;
    const rowH = 44;
    const selfRowH = 52;
    const dividerH = 30;
    const showFooters = messages.filter((m) => m.kind !== 'divider').length >= 6;
    const footerH = showFooters ? 30 : 0;

    const colX = (idx: number) => marginX + idx * colW + colW / 2;
    const totalW = marginX + actors.length * colW + padRight;

    const rowPositions: Array<{ y: number; h: number; msg: any; stepNum: number }> = [];
    let curY = topY + headerH + 22;
    let stepNum = 0;
    for (const m of messages) {
      const isDiv = m.kind === 'divider';
      const isSelf = !isDiv && m.from === m.to;
      const h = isDiv ? dividerH : isSelf ? selfRowH : rowH;
      if (!isDiv) stepNum += 1;
      rowPositions.push({ y: curY, h, msg: m, stepNum: isDiv ? 0 : stepNum });
      curY += h;
    }
    const bottomLineY = curY + 8;
    const totalH = bottomLineY + footerH + 14;

    const uid = nextUid('seq');
    const svg = svgEl('svg', {
      class: 'cui-seq-svg',
      viewBox: `0 0 ${totalW} ${totalH}`,
      width: totalW,
      height: totalH,
      role: 'img',
      'aria-label': spec.title ? `Sequence diagram: ${spec.title}` : 'Sequence diagram',
    });

    const defs = svgEl('defs');
    const mkMarker = (id, open, color) => {
      const m = svgEl('marker', {
        id,
        viewBox: '0 0 10 8',
        refX: open ? '8.5' : '8.2',
        refY: '4',
        markerWidth: '7',
        markerHeight: '7',
        orient: 'auto-start-reverse',
      });
      if (open) {
        m.appendChild(svgEl('path', { d: 'M1.5 1.2L8.2 4L1.5 6.8', fill: 'none', stroke: color, 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
      } else {
        m.appendChild(svgEl('path', { d: 'M1 1.2L8.6 4L1 6.8Z', fill: color }));
      }
      return m;
    };
    const STATUS_COLORS: Record<string, string> = {
      '': 'var(--cui-seq-arrow, var(--cui-blue))',
      ok: 'var(--cui-pos)',
      warn: 'var(--cui-amber)',
      error: 'var(--cui-neg)',
      info: 'var(--cui-blue)',
    };
    for (const [st, color] of Object.entries(STATUS_COLORS)) {
      const tag = st || 'def';
      defs.appendChild(mkMarker(`${uid}-solid-${tag}`, false, color));
      defs.appendChild(mkMarker(`${uid}-open-${tag}`, true, color));
    }
    svg.appendChild(defs);

    const lifelinesG = svgEl('g', { class: 'cui-seq-lifelines' });
    const actorsG = svgEl('g', { class: 'cui-seq-actors' });
    const messagesG = svgEl('g', { class: 'cui-seq-messages' });
    svg.append(lifelinesG, messagesG, actorsG);

    const actorNodes: Array<{ id: string; g: Element; line: Element; footer?: Element }> = [];
    const msgNodes: Array<{ msg: any; g: Element; stepNum: number }> = [];

    // Draw lifelines & actor header/footer boxes
    actors.forEach((actor, idx) => {
      const cx = colX(idx);
      const boxW = Math.min(colW - 14, 134);
      const bx = cx - boxW / 2;

      const line = svgEl('line', {
        class: 'cui-seq-lifeline',
        x1: cx,
        y1: topY + headerH,
        x2: cx,
        y2: bottomLineY,
      });
      lifelinesG.appendChild(line);

      const g = svgEl('g', {
        class: 'cui-seq-actor',
        'data-actor': actor.id,
        role: streaming ? undefined : 'button',
        tabindex: streaming ? undefined : '0',
        'aria-label': `Filter messages for ${actor.label}`,
      });
      g.appendChild(svgEl('rect', {
        class: 'cui-seq-actor-box',
        x: bx,
        y: topY,
        width: boxW,
        height: headerH,
        rx: 8,
      }));
      const lbl = svgEl('text', {
        class: 'cui-seq-actor-label',
        x: cx,
        y: topY + (actor.detail ? 20 : 21),
        'text-anchor': 'middle',
      });
      lbl.textContent = actor.label.length > 18 ? `${actor.label.slice(0, 17)}…` : actor.label;
      g.appendChild(lbl);
      if (actor.detail) {
        const sub = svgEl('text', {
          class: 'cui-seq-actor-detail',
          x: cx,
          y: topY + 36,
          'text-anchor': 'middle',
        });
        sub.textContent = actor.detail.length > 21 ? `${actor.detail.slice(0, 20)}…` : actor.detail;
        g.appendChild(sub);
      }
      actorsG.appendChild(g);

      let footer;
      if (showFooters) {
        footer = svgEl('g', { class: 'cui-seq-actor is-footer', 'data-actor': actor.id });
        footer.appendChild(svgEl('rect', {
          class: 'cui-seq-actor-box',
          x: bx,
          y: bottomLineY,
          width: boxW,
          height: footerH,
          rx: 7,
        }));
        const fl = svgEl('text', {
          class: 'cui-seq-actor-label',
          x: cx,
          y: bottomLineY + 19,
          'text-anchor': 'middle',
        });
        fl.textContent = actor.label.length > 18 ? `${actor.label.slice(0, 17)}…` : actor.label;
        footer.appendChild(fl);
        actorsG.appendChild(footer);
      }
      actorNodes.push({ id: actor.id, g, line, footer });
    });

    // Draw messages and phase dividers
    for (const row of rowPositions) {
      const m = row.msg;
      if (m.kind === 'divider') {
        const dg = svgEl('g', { class: 'cui-seq-divider' });
        const dy = row.y + 8;
        dg.appendChild(svgEl('line', { x1: 12, y1: dy, x2: totalW - 12, y2: dy, class: 'cui-seq-divider-line' }));
        const pillW = Math.min(totalW - 40, Math.max(72, m.divider.length * 6.4 + 20));
        dg.appendChild(svgEl('rect', {
          class: 'cui-seq-divider-pill',
          x: (totalW - pillW) / 2,
          y: dy - 10,
          width: pillW,
          height: 20,
          rx: 10,
        }));
        const dt = svgEl('text', { class: 'cui-seq-divider-text', x: totalW / 2, y: dy + 3.5, 'text-anchor': 'middle' });
        dt.textContent = m.divider;
        dg.appendChild(dt);
        messagesG.appendChild(dg);
        continue;
      }

      const fromIdx = actorIndex.get(m.from) ?? 0;
      const toIdx = actorIndex.get(m.to) ?? 0;
      const x1 = colX(fromIdx);
      const x2 = colX(toIdx);
      const isSelf = fromIdx === toIdx;
      const y = row.y + 16;
      const stTag = m.status || 'def';
      const strokeColor = STATUS_COLORS[m.status || ''] || STATUS_COLORS[''];
      const isDashed = m.kind === 'reply';
      const isOpen = m.kind === 'async' || m.kind === 'reply';
      const markerUrl = `url(#${uid}-${isOpen ? 'open' : 'solid'}-${stTag})`;

      const mg = svgEl('g', {
        class: `cui-seq-msg is-${m.kind}${m.status ? ` is-st-${m.status}` : ''}`,
        'data-msg-id': m.id,
        'data-from': m.from,
        'data-to': m.to,
        role: streaming ? undefined : 'button',
        tabindex: streaming ? undefined : '0',
        'aria-label': `Step ${row.stepNum}: ${actorById.get(m.from)?.label || m.from} to ${actorById.get(m.to)?.label || m.to}, ${m.label}`,
      });

      // Invisible hit band for easy clicking
      mg.appendChild(svgEl('rect', {
        class: 'cui-seq-hit',
        x: 6,
        y: row.y - 6,
        width: totalW - 12,
        height: row.h - 2,
        rx: 6,
      }));

      // Left step number pill
      const stepT = svgEl('text', { class: 'cui-seq-step', x: 14, y: y + 3.5, 'text-anchor': 'middle' });
      stepT.textContent = String(row.stepNum);
      mg.appendChild(stepT);

      const shownLabel = m.label.length > 34 ? `${m.label.slice(0, 33)}…` : m.label;

      if (isSelf) {
        const loopW = Math.min(44, colW * 0.34);
        const loopH = 22;
        const pathD = `M ${x1 + 3} ${y - 4} H ${x1 + loopW} V ${y + loopH - 4} H ${x1 + 5}`;
        mg.appendChild(svgEl('path', {
          class: `cui-seq-path${isDashed ? ' is-dashed' : ''}`,
          d: pathD,
          stroke: strokeColor,
          'marker-end': markerUrl,
        }));
        const pillW = Math.min(totalW - (x1 + loopW) - 10, Math.max(46, shownLabel.length * 6.2 + 12));
        const tx = Math.min(x1 + loopW + 6, totalW - pillW - 8);
        mg.appendChild(svgEl('rect', { class: 'cui-seq-label-bg', x: tx - 4, y: y - 4, width: pillW + 4, height: 18, rx: 4 }));
        const lt = svgEl('text', { class: 'cui-seq-label', x: tx, y: y + 9, 'text-anchor': 'start' });
        lt.textContent = shownLabel;
        mg.appendChild(lt);
      } else {
        const dir = x2 > x1 ? 1 : -1;
        const sx = x1 + dir * 4;
        const ex = x2 - dir * 5;
        mg.appendChild(svgEl('line', {
          class: `cui-seq-path${isDashed ? ' is-dashed' : ''}`,
          x1: sx,
          y1: y,
          x2: ex,
          y2: y,
          stroke: strokeColor,
          'marker-end': markerUrl,
        }));
        const midX = (x1 + x2) / 2;
        const maxLabelW = Math.max(88, Math.abs(x2 - x1) - 14);
        const estW = Math.min(maxLabelW, shownLabel.length * 6.1 + 14);
        mg.appendChild(svgEl('rect', {
          class: 'cui-seq-label-bg',
          x: midX - estW / 2,
          y: y - 20,
          width: estW,
          height: 16,
          rx: 4,
        }));
        const lt = svgEl('text', { class: 'cui-seq-label', x: midX, y: y - 9, 'text-anchor': 'middle' });
        lt.textContent = shownLabel;
        mg.appendChild(lt);
      }

      messagesG.appendChild(mg);
      msgNodes.push({ msg: m, g: mg, stepNum: row.stepNum });
    }

    scroller.appendChild(svg);

    const readout = el('div', 'cui-seq-readout');
    readout.textContent = 'Click an actor to trace its messages, or click a step for details.';

    let selectedActor: string | null = null;
    let selectedMsgId: string | null = null;

    function syncSelection(notify = false) {
      for (const a of actorNodes) {
        const active = selectedActor === a.id;
        const involved = !selectedActor || active || msgNodes.some((mn) => (mn.msg.from === selectedActor || mn.msg.to === selectedActor) && (mn.msg.from === a.id || mn.msg.to === a.id));
        a.g.classList.toggle('is-selected', active);
        a.g.classList.toggle('is-muted', Boolean(selectedActor) && !involved);
        a.line.classList.toggle('is-selected', active);
        a.line.classList.toggle('is-muted', Boolean(selectedActor) && !involved);
        a.footer?.classList.toggle('is-selected', active);
        a.footer?.classList.toggle('is-muted', Boolean(selectedActor) && !involved);
      }
      for (const mn of msgNodes) {
        const isSelMsg = selectedMsgId === mn.msg.id;
        const matchesActor = !selectedActor || mn.msg.from === selectedActor || mn.msg.to === selectedActor;
        const muted = selectedMsgId ? !isSelMsg : Boolean(selectedActor) && !matchesActor;
        mn.g.classList.toggle('is-selected', isSelMsg);
        mn.g.classList.toggle('is-muted', muted);
      }

      if (selectedMsgId) {
        const hit = msgNodes.find((mn) => mn.msg.id === selectedMsgId);
        if (hit) {
          const fromLbl = actorById.get(hit.msg.from)?.label || hit.msg.from;
          const toLbl = actorById.get(hit.msg.to)?.label || hit.msg.to;
          const text = `#${hit.stepNum} · ${fromLbl} → ${toLbl}: ${hit.msg.label}${hit.msg.detail ? ` — ${hit.msg.detail}` : ''}`;
          readout.textContent = text;
          readout.classList.add('is-active');
          if (notify && emitState) emitState(`selected step #${hit.stepNum} (${fromLbl} → ${toLbl}: ${hit.msg.label})`, { step: hit.stepNum, messageId: hit.msg.id });
          return;
        }
      }
      if (selectedActor) {
        const act = actorById.get(selectedActor);
        const count = msgNodes.filter((mn) => mn.msg.from === selectedActor || mn.msg.to === selectedActor).length;
        const text = `${act?.label || selectedActor}${act?.detail ? ` (${act.detail})` : ''} · ${count} message${count === 1 ? '' : 's'} · Press Esc to clear`;
        readout.textContent = text;
        readout.classList.add('is-active');
        if (notify && emitState) emitState(`filtered actor ${act?.label || selectedActor} (${count} messages)`, { actor: selectedActor });
        return;
      }
      readout.textContent = 'Click an actor to trace its messages, or click a step for details.';
      readout.classList.remove('is-active');
    }

    if (!streaming) {
      for (const a of actorNodes) {
        const toggle = () => {
          selectedMsgId = null;
          selectedActor = selectedActor === a.id ? null : a.id;
          syncSelection(true);
        };
        a.g.addEventListener('click', toggle);
        a.g.addEventListener('keydown', (ev: any) => {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); }
          else if (ev.key === 'Escape') { selectedActor = null; selectedMsgId = null; syncSelection(false); }
        });
      }
      for (const mn of msgNodes) {
        const toggle = () => {
          selectedActor = null;
          selectedMsgId = selectedMsgId === mn.msg.id ? null : mn.msg.id;
          syncSelection(true);
        };
        mn.g.addEventListener('click', toggle);
        mn.g.addEventListener('keydown', (ev: any) => {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); }
          else if (ev.key === 'Escape') { selectedActor = null; selectedMsgId = null; syncSelection(false); }
        });
      }
      const onDocEscape = (ev: KeyboardEvent) => {
        if (!wrap.isConnected) { document.removeEventListener('keydown', onDocEscape); return; }
        if (ev.key === 'Escape' && (selectedActor || selectedMsgId)) {
          selectedActor = null;
          selectedMsgId = null;
          syncSelection(false);
        }
      };
      document.addEventListener('keydown', onDocEscape);
    }

    wrap.append(scroller, readout);
    return wrap;
  }

  function renderHeatmap(spec, { streaming = false, emitState = null } = {}) {
    const wrap = el('div', `cui-heat cui-heat-scale-${spec.scale}${spec.calendarMode ? ' is-calendar' : ''}`);
    const fmtVal = (v: number) => {
      const formatted = spec.decimals !== undefined
        ? v.toFixed(spec.decimals)
        : (Math.abs(v - Math.round(v)) < 1e-6 ? String(Math.round(v)) : v.toFixed(1));
      return `${spec.prefix}${formatted}${spec.unit}`;
    };

    const normFor = (v: number) => {
      if (spec.scale === 'diverging') {
        const span = Math.max(Math.abs(spec.max - spec.midpoint), Math.abs(spec.midpoint - spec.min), 1e-6);
        return Math.max(-1, Math.min(1, (v - spec.midpoint) / span));
      }
      return Math.max(0, Math.min(1, (v - spec.min) / (spec.max - spec.min)));
    };

    const cellStyle = (v: number | null) => {
      if (v === null) return { bg: '', strong: false };
      const t = normFor(v);
      if (spec.scale === 'diverging') {
        const mag = Math.abs(t);
        const pct = Math.round(10 + mag * 72);
        const hue = t >= 0 ? 'var(--cui-pos)' : 'var(--cui-neg)';
        return { bg: `color-mix(in srgb, ${hue} ${pct}%, var(--cui-recessed))`, strong: mag >= 0.56 };
      }
      const pct = Math.round(8 + t * 78);
      if (spec.scale === 'risk') {
        const color = t < 0.5
          ? `color-mix(in srgb, var(--cui-amber) ${Math.round(12 + t * 2 * 64)}%, var(--cui-recessed))`
          : `color-mix(in srgb, var(--cui-neg) ${Math.round(42 + (t - 0.5) * 2 * 48)}%, var(--cui-amber))`;
        return { bg: color, strong: t >= 0.58 };
      }
      const base = spec.scale === 'positive' ? 'var(--cui-pos)' : 'var(--cui-blue)';
      return { bg: `color-mix(in srgb, ${base} ${pct}%, var(--cui-recessed))`, strong: t >= 0.56 };
    };

    const scroller = el('div', 'cui-heat-scroll');
    const table = el('div', 'cui-heat-grid');
    table.style.setProperty('--heat-cols', String(spec.xLabels.length));
    table.setAttribute('role', 'grid');
    table.setAttribute('aria-label', spec.title || 'Heatmap');

    // Column headers row
    const headRow = el('div', 'cui-heat-row is-head');
    headRow.appendChild(el('span', 'cui-heat-corner'));
    for (const xLbl of spec.xLabels) {
      const h = el('span', 'cui-heat-col-lbl', xLbl);
      h.title = xLbl;
      headRow.appendChild(h);
    }
    table.appendChild(headRow);

    const readout = el('div', 'cui-heat-readout', 'Hover or select a cell to inspect exact values.');
    let pinnedBtn: HTMLButtonElement | null = null;
    const allCells: HTMLButtonElement[] = [];

    const describeCell = (rIdx: number, cIdx: number, cell: { value: number | null; note: string; label: string }) => {
      const rowName = spec.yLabels[rIdx];
      const colName = cell.label || spec.xLabels[cIdx];
      const valText = cell.value === null ? 'No data' : fmtVal(cell.value);
      return `${rowName} · ${colName}: ${valText}${cell.note ? ` — ${cell.note}` : ''}`;
    };

    spec.grid.forEach((row, rIdx) => {
      const rowEl = el('div', 'cui-heat-row');
      const yLbl = el('span', 'cui-heat-row-lbl', spec.yLabels[rIdx]);
      yLbl.title = spec.yLabels[rIdx];
      rowEl.appendChild(yLbl);

      row.forEach((cell, cIdx) => {
        const btn = el('button', `cui-heat-cell${cell.value === null ? ' is-empty' : ''}`) as HTMLButtonElement;
        btn.type = 'button';
        btn.disabled = streaming;
        btn.dataset.row = String(rIdx);
        btn.dataset.col = String(cIdx);
        const st = cellStyle(cell.value);
        if (st.bg) btn.style.background = st.bg;
        if (st.strong) btn.classList.add('is-strong');
        if (spec.showValues && cell.value !== null) {
          btn.textContent = fmtVal(cell.value);
        }
        const desc = describeCell(rIdx, cIdx, cell);
        btn.title = desc;
        btn.setAttribute('aria-label', desc);

        if (!streaming) {
          btn.addEventListener('pointerenter', () => {
            if (!pinnedBtn) {
              readout.textContent = desc;
              readout.classList.add('is-active');
            }
          });
          btn.addEventListener('focus', () => {
            if (!pinnedBtn) {
              readout.textContent = desc;
              readout.classList.add('is-active');
            }
          });
          btn.addEventListener('click', () => {
            const unpin = pinnedBtn === btn;
            for (const c of allCells) c.classList.remove('is-pinned');
            pinnedBtn = unpin ? null : btn;
            if (pinnedBtn) {
              pinnedBtn.classList.add('is-pinned');
              readout.textContent = `${desc} · pinned`;
              readout.classList.add('is-active');
              emitState?.(desc, { row: spec.yLabels[rIdx], col: cell.label || spec.xLabels[cIdx], value: cell.value });
            } else {
              readout.textContent = 'Hover or select a cell to inspect exact values.';
              readout.classList.remove('is-active');
            }
          });
        }
        allCells.push(btn);
        rowEl.appendChild(btn);
      });
      table.appendChild(rowEl);
    });

    table.addEventListener('pointerleave', () => {
      if (!pinnedBtn) {
        readout.textContent = 'Hover or select a cell to inspect exact values.';
        readout.classList.remove('is-active');
      }
    });

    scroller.appendChild(table);

    // Legend bar
    const foot = el('div', 'cui-heat-foot');
    const legend = el('div', 'cui-heat-legend');
    legend.appendChild(el('span', 'cui-heat-leg-val', fmtVal(spec.min)));
    legend.appendChild(el('span', `cui-heat-leg-bar is-${spec.scale}`));
    legend.appendChild(el('span', 'cui-heat-leg-val', fmtVal(spec.max)));
    foot.append(readout, legend);

    wrap.append(scroller, foot);
    if (spec.note) wrap.appendChild(el('div', 'cui-card-note', spec.note));
    return wrap;
  }

  const SAFE_HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
  const SAFE_FUNC_COLOR = /^(?:rgba?|hsla?)\(\s*[\d.\s,%/-]+\)$/i;
  const SAFE_GRADIENT = /^linear-gradient\(\s*(?:(?:-?\d+(?:\.\d+)?(?:deg|turn|rad)|to\s+(?:top|bottom|left|right)(?:\s+(?:top|bottom|left|right))?)\s*,\s*)?(?:(?:#(?:[0-9a-f]{3,8})|(?:rgba?|hsla?)\([\d.\s,%/-]+\))(?:\s+\d+(?:\.\d+)?%)?(?:\s*,\s*)?){2,6}\)$/i;

  function sanitizeBoardColor(raw: any): string {
    const s = String(raw || '').trim();
    if (!s || s.length > 64) return '';
    if (SAFE_HEX_COLOR.test(s) || SAFE_FUNC_COLOR.test(s)) return s;
    return '';
  }

  function sanitizeBoardBg(raw: any): string {
    const s = String(raw || '').trim();
    if (!s || s.length > 220) return '';
    if (SAFE_HEX_COLOR.test(s) || SAFE_FUNC_COLOR.test(s)) return s;
    if (SAFE_GRADIENT.test(s) && !/url\s*\(|expression|;/i.test(s)) return s;
    return '';
  }

  function parseBoardTracking(raw: any): string | null {
    if (raw === null || raw === undefined || raw === '') return null;
    if (isFiniteValue(raw)) {
      const v = Math.max(-0.08, Math.min(0.35, Number(raw)));
      return `${v.toFixed(3)}em`;
    }
    const k = String(raw).trim().toLowerCase();
    if (k === 'tight') return '-0.035em';
    if (k === 'normal') return '0em';
    if (k === 'wide') return '0.07em';
    if (k === 'wider') return '0.14em';
    return null;
  }

  function parseBoardSize(raw: any): number | null {
    if (raw === null || raw === undefined || raw === '') return null;
    if (isFiniteValue(raw)) return Math.max(0.6, Math.min(1.6, Number(raw)));
    const k = String(raw).trim().toLowerCase();
    if (k === 'sm') return 0.82;
    if (k === 'md') return 1;
    if (k === 'lg') return 1.18;
    if (k === 'xl') return 1.35;
    return null;
  }

  function sanitizeBoardSvg(raw: string): string {
    const s = String(raw || '').trim();
    if (!s || s.length > 2400) return '';
    if (/<script|on[a-z]+\s*=|javascript:|data:|xlink:|href|foreignObject|iframe|embed|object|style\s*=/i.test(s)) return '';
    if (!/^<svg\b[^>]*>[\s\S]*<\/svg>$/i.test(s)) return '';
    return s;
  }

  function buildSafeBoardSvg(rawSvg: string): SVGElement | null {
    const clean = sanitizeBoardSvg(rawSvg);
    if (!clean || typeof DOMParser === 'undefined') return null;
    try {
      const doc = new DOMParser().parseFromString(clean, 'image/svg+xml');
      const srcRoot = doc.documentElement;
      if (!srcRoot || srcRoot.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) return null;
      const ALLOWED_TAGS = new Set(['svg', 'g', 'path', 'circle', 'rect', 'ellipse', 'line', 'polygon', 'polyline']);
      const ALLOWED_ATTRS = new Set(['viewBox', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'width', 'height', 'x1', 'y1', 'x2', 'y2', 'points', 'fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'fill-rule', 'clip-rule', 'opacity', 'transform']);
      let nodeCount = 0;
      const cloneNode = (src: Element): SVGElement | null => {
        const tag = src.nodeName.toLowerCase();
        if (!ALLOWED_TAGS.has(tag) || nodeCount > 48) return null;
        nodeCount += 1;
        const dst = document.createElementNS(SVG_NS, tag);
        for (const attr of Array.from(src.attributes)) {
          if (!ALLOWED_ATTRS.has(attr.name)) continue;
          const val = attr.value.trim();
          if (/url\s*\(|javascript:|expression/i.test(val)) continue;
          dst.setAttribute(attr.name, val);
        }
        for (const child of Array.from(src.children)) {
          const c = cloneNode(child);
          if (c) dst.appendChild(c);
        }
        return dst;
      };
      const out = cloneNode(srcRoot);
      if (!out) return null;
      if (!out.getAttribute('viewBox')) out.setAttribute('viewBox', '0 0 24 24');
      const vb = String(out.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
      if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
        out.setAttribute('width', String(vb[2]));
        out.setAttribute('height', String(vb[3]));
      } else {
        out.removeAttribute('width');
        out.removeAttribute('height');
      }
      out.setAttribute('aria-hidden', 'true');
      return out;
    } catch {
      return null;
    }
  }

  function parseRgbColor(color: string): [number, number, number] | null {
    const s = String(color || '').trim();
    if (SAFE_HEX_COLOR.test(s)) {
      const hex = s.slice(1);
      if (hex.length === 3 || hex.length === 4) {
        return [parseInt(hex[0] + hex[0], 16), parseInt(hex[1] + hex[1], 16), parseInt(hex[2] + hex[2], 16)];
      }
      if (hex.length === 6 || hex.length === 8) {
        return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
      }
    }
    const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(s);
    if (rgb) return [Math.min(255, Math.max(0, Number(rgb[1]))), Math.min(255, Math.max(0, Number(rgb[2]))), Math.min(255, Math.max(0, Number(rgb[3])))];
    const hsl = /^hsla?\(\s*([\d.]+)[,\s]+([\d.]+)%[,\s]+([\d.]+)%/i.exec(s);
    if (hsl) {
      const h = ((Number(hsl[1]) % 360) + 360) % 360 / 360;
      const sat = Math.min(1, Math.max(0, Number(hsl[2]) / 100));
      const lig = Math.min(1, Math.max(0, Number(hsl[3]) / 100));
      const q = lig < 0.5 ? lig * (1 + sat) : lig + sat - lig * sat;
      const p = 2 * lig - q;
      const hue2rgb = (t: number) => {
        const tt = t < 0 ? t + 1 : (t > 1 ? t - 1 : t);
        if (tt < 1 / 6) return p + (q - p) * 6 * tt;
        if (tt < 1 / 2) return q;
        if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
        return p;
      };
      return [Math.round(hue2rgb(h + 1 / 3) * 255), Math.round(hue2rgb(h) * 255), Math.round(hue2rgb(h - 1 / 3) * 255)];
    }
    return null;
  }

  function relLuminance([r, g, b]: [number, number, number]): number {
    const lin = (c: number) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function contrastRatio(bg: string, fg: string): number | null {
    const a = parseRgbColor(bg);
    const b = parseRgbColor(fg);
    if (!a || !b) return null;
    const l1 = relLuminance(a);
    const l2 = relLuminance(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function pickAutoInk(bg: string): string {
    const rgb = parseRgbColor(bg);
    if (!rgb) return '';
    return relLuminance(rgb) > 0.38 ? '#15161a' : '#f7f7fa';
  }

  interface BoardFontProfile {
    label: string;
    family: string;
    weight?: number;
    italic?: boolean;
    tracking?: string;
    stretch?: number;
  }

  const BOARD_FONT_PRESETS: Record<string, BoardFontProfile> = {
    geometric: { label: 'Geometric', family: "'Century Gothic', 'Futura', 'Avenir Next', 'Tw Cen MT', 'Trebuchet MS', sans-serif", weight: 600, tracking: '0.03em' },
    grotesk: { label: 'Grotesk', family: "'Helvetica Neue', 'Segoe UI', 'Inter', 'Liberation Sans', sans-serif", weight: 700, tracking: '-0.02em' },
    heavy: { label: 'Heavy Display', family: "'Arial Black', 'Segoe UI Black', 'Avenir Next Heavy', 'DejaVu Sans', sans-serif", weight: 900, tracking: '-0.03em' },
    display: { label: 'Display', family: "'Arial Black', 'Segoe UI Black', 'Avenir Next Heavy', 'DejaVu Sans', sans-serif", weight: 900, tracking: '-0.03em' },
    condensed: { label: 'Condensed', family: "'Impact', 'Bahnschrift Condensed', 'DIN Condensed', 'Arial Narrow', 'Nimbus Sans Narrow', sans-serif", weight: 700, tracking: '0.01em' },
    wide: { label: 'Wide Tech', family: "'Bahnschrift SemiBold', 'Verdana', 'Eurostile', 'DejaVu Sans', sans-serif", weight: 700, tracking: '0.06em', stretch: 1.18 },
    tech: { label: 'Wide Tech', family: "'Bahnschrift SemiBold', 'Verdana', 'Eurostile', 'DejaVu Sans', sans-serif", weight: 700, tracking: '0.06em', stretch: 1.18 },
    serif: { label: 'Editorial Serif', family: "'Bodoni MT', 'Didot', 'Palatino Linotype', 'Book Antiqua', 'Georgia', serif", weight: 600, tracking: '-0.01em' },
    editorial: { label: 'Editorial Serif', family: "'Bodoni MT', 'Didot', 'Palatino Linotype', 'Book Antiqua', 'Georgia', serif", weight: 600, tracking: '-0.01em' },
    'editorial-italic': { label: 'Editorial Italic', family: "'Palatino Linotype', 'Baskerville', 'Book Antiqua', 'Georgia', serif", weight: 500, italic: true, tracking: '0.005em' },
    calligraphic: { label: 'Calligraphic', family: "'Palatino Linotype', 'Baskerville', 'Book Antiqua', 'Georgia', serif", weight: 500, italic: true, tracking: '0.01em' },
    slab: { label: 'Slab Serif', family: "'Rockwell', 'Clarendon', 'Cambria', 'Georgia', serif", weight: 800, tracking: '-0.01em' },
    script: { label: 'Brush Script', family: "'Segoe Script', 'Brush Script MT', 'Snell Roundhand', 'Bradley Hand', 'URW Chancery L', cursive", weight: 600, tracking: '0em' },
    brush: { label: 'Brush Script', family: "'Segoe Script', 'Brush Script MT', 'Snell Roundhand', 'Bradley Hand', 'URW Chancery L', cursive", weight: 600, tracking: '0em' },
    rounded: { label: 'Rounded', family: "'Arial Rounded MT Bold', 'Hiragino Maru Gothic ProN', 'Trebuchet MS', 'Segoe UI', sans-serif", weight: 700, tracking: '-0.01em' },
    blackletter: { label: 'Blackletter', family: "'Old English Text MT', 'UnifrakturMaguntia', 'Copperplate', 'Palatino Linotype', serif", weight: 700, tracking: '0.01em' },
    gothic: { label: 'Blackletter', family: "'Old English Text MT', 'UnifrakturMaguntia', 'Copperplate', 'Palatino Linotype', serif", weight: 700, tracking: '0.01em' },
    mono: { label: 'Monospace', family: "var(--font-mono, ui-monospace, 'Cascadia Code', 'SF Mono', Consolas, monospace)", weight: 600, tracking: '-0.02em' },
  };

  function resolveBoardFont(rawFont: string): BoardFontProfile {
    const clean = String(rawFont || '').trim();
    if (!clean) return BOARD_FONT_PRESETS.grotesk;
    const key = clean.toLowerCase().replace(/[_\s]+/g, '-');
    if (BOARD_FONT_PRESETS[key]) return BOARD_FONT_PRESETS[key];
    // Map common web/Google font names to close offline system equivalents while keeping the requested family first.
    const safeName = clean.replace(/[^a-zA-Z0-9 ,'-]/g, '').trim();
    let fallback: BoardFontProfile = BOARD_FONT_PRESETS.grotesk;
    if (/playfair|bodoni|didot|cormorant|garamond|baskerville|fraunces|merriweather|lora|crimson|libre baskerville|times|georgia|palatino/i.test(clean)) {
      fallback = /italic/i.test(clean) ? BOARD_FONT_PRESETS['editorial-italic'] : BOARD_FONT_PRESETS.serif;
    } else if (/slab|rockwell|arvo|zilla|bitter|clarendon|courier/i.test(clean)) {
      fallback = BOARD_FONT_PRESETS.slab;
    } else if (/script|caveat|pacifico|dancing|lobster|hand|brush|cursive|satisfy|sacramento/i.test(clean)) {
      fallback = BOARD_FONT_PRESETS.script;
    } else if (/oswald|bebas|anton|impact|condensed|narrow|barlow condensed|league gothic/i.test(clean)) {
      fallback = BOARD_FONT_PRESETS.condensed;
    } else if (/syne|unbounded|eurostile|michroma|orbitron|wide|extended|syncopate/i.test(clean)) {
      fallback = BOARD_FONT_PRESETS.wide;
    } else if (/futura|montserrat|poppins|century|avenir|quicksand|outfit|plus jakarta|dm sans|space grotesk/i.test(clean)) {
      fallback = BOARD_FONT_PRESETS.geometric;
    } else if (/blackletter|fraktur|gothic|old english|unifraktur|cinzel/i.test(clean)) {
      fallback = BOARD_FONT_PRESETS.blackletter;
    } else if (/mono|code|consolas|menlo|jetbrains|fira code|ibm plex mono/i.test(clean)) {
      fallback = BOARD_FONT_PRESETS.mono;
    } else if (/round|nunito|fredoka|rubik|comfortaa|varela/i.test(clean)) {
      fallback = BOARD_FONT_PRESETS.rounded;
    } else if (/black|heavy|cooper|archivo black|bungee/i.test(clean)) {
      fallback = BOARD_FONT_PRESETS.heavy;
    }
    if (!safeName) return fallback;
    const quoted = safeName.includes(' ') && !/^['"]/.test(safeName) ? `'${safeName}'` : safeName;
    return { ...fallback, label: safeName, family: `${quoted}, ${fallback.family}` };
  }

  function renderBoard(spec, { streaming = false, store = null, emitState = null } = {}) {
    const wrap = el('div', `cui-board is-aspect-${spec.aspect} is-gap-${spec.gap} is-meta-${spec.showMeta}`);
    const grid = el('div', 'cui-board-grid');
    grid.style.setProperty('--cui-board-cols', String(spec.columns));

    const selectedIds = new Set<string>();
    const tileEntries: Array<{ item: any; btn: HTMLButtonElement; font: BoardFontProfile; fg: string; ratio: number | null }> = [];

    const foot = spec.showMeta !== 'none' ? el('div', 'cui-board-foot') : null;
    const readout = foot ? el('div', 'cui-board-readout') : null;
    const footActions = foot ? el('div', 'cui-board-foot-actions') : null;
    let copyBtn: HTMLButtonElement | null = null;
    let clearBtn: HTMLButtonElement | null = null;
    let activeEntry: { item: any; font: BoardFontProfile; fg: string; ratio: number | null } | null = null;

    if (foot && readout && footActions) {
      copyBtn = el('button', 'cui-board-tool', 'Copy') as HTMLButtonElement;
      copyBtn.type = 'button';
      copyBtn.hidden = true;
      copyBtn.addEventListener('click', () => {
        if (!activeEntry) return;
        const { item, font, fg } = activeEntry;
        const parts = [
          item.text,
          item.bg ? `background: ${item.bg}` : '',
          fg ? `color: ${fg}` : '',
          `font: ${font.label}`,
        ].filter(Boolean);
        try { void navigator.clipboard?.writeText(parts.join(' · ')); } catch { }
        const prev = copyBtn!.textContent;
        copyBtn!.textContent = 'Copied ✓';
        setTimeout(() => { if (copyBtn) copyBtn.textContent = prev; }, 1200);
      });

      clearBtn = el('button', 'cui-board-tool', 'Clear') as HTMLButtonElement;
      clearBtn.type = 'button';
      clearBtn.hidden = true;
      clearBtn.addEventListener('click', () => {
        selectedIds.clear();
        for (const t of tileEntries) {
          t.btn.classList.remove('is-selected');
          t.btn.setAttribute('aria-pressed', 'false');
        }
        syncSelection(true);
      });

      footActions.append(copyBtn, clearBtn);
      foot.append(readout, footActions);
    }

    const renderReadout = (entry: { item: any; font: BoardFontProfile; fg: string; ratio: number | null } | null) => {
      if (!readout) return;
      activeEntry = entry;
      readout.replaceChildren();
      if (entry) {
        readout.classList.add('is-active');
        const { item, font, fg, ratio } = entry;
        readout.appendChild(el('strong', 'cui-board-ro-title', item.text || item.eyebrow || 'Tile'));
        if (item.font || item.weight || item.italic) {
          readout.appendChild(el('span', 'cui-board-ro-sep', '·'));
          readout.appendChild(el('span', 'cui-board-ro-meta', font.label));
        }
        if (item.bg && SAFE_HEX_COLOR.test(item.bg)) {
          readout.appendChild(el('span', 'cui-board-ro-sep', '·'));
          const chip = el('span', 'cui-board-swatch-pill');
          const dot = el('i', 'cui-board-swatch-dot');
          dot.style.background = item.bg;
          chip.append(dot, el('span', '', item.bg.toUpperCase()));
          readout.appendChild(chip);
        }
        if (fg && SAFE_HEX_COLOR.test(fg)) {
          const chip = el('span', 'cui-board-swatch-pill');
          const dot = el('i', 'cui-board-swatch-dot');
          dot.style.background = fg;
          chip.append(dot, el('span', '', fg.toUpperCase()));
          readout.appendChild(chip);
        }
        if (ratio !== null) {
          const grade = ratio >= 7 ? 'AAA' : (ratio >= 4.5 ? 'AA' : (ratio >= 3 ? 'AA+' : 'Low'));
          readout.appendChild(el('span', `cui-board-contrast is-${grade.toLowerCase().replace('+', '')}`, `${ratio.toFixed(1)}:1 ${grade}`));
        }
        if (item.note) {
          readout.appendChild(el('span', 'cui-board-ro-sep', '·'));
          readout.appendChild(el('span', 'cui-board-ro-note', item.note));
        }
        if (copyBtn) copyBtn.hidden = false;
        return;
      }
      readout.classList.remove('is-active');
      if (copyBtn) copyBtn.hidden = true;
      const picked = tileEntries.filter((t) => selectedIds.has(t.item.id));
      if (picked.length) {
        readout.classList.add('is-active');
        const names = picked.map((t) => t.item.text || t.item.eyebrow || t.item.id);
        readout.appendChild(el('span', 'cui-board-ro-meta', `Selected (${picked.length}): ${names.join(', ')}`));
      } else {
        readout.appendChild(el('span', 'cui-board-ro-hint', spec.selectable ? 'Hover to inspect · Click tiles to shortlist' : 'Hover a tile to inspect style & contrast'));
      }
    };

    const syncSelection = (notify: boolean) => {
      const picked = tileEntries.filter((t) => selectedIds.has(t.item.id));
      const labels = picked.map((t) => t.item.text || t.item.eyebrow || t.item.id);
      if (store && typeof store.setText === 'function') {
        store.setText('selected', labels.join(', '));
        store.setText('count', String(picked.length));
      }
      if (clearBtn) clearBtn.hidden = picked.length === 0;
      if (!activeEntry) renderReadout(null);
      if (notify && emitState) {
        const summary = picked.length
          ? `Selected ${picked.length}: ${labels.join(', ')}`
          : 'Cleared selection';
        emitState(summary, { selected: labels });
      }
    };

    for (const item of spec.items) {
      const font = resolveBoardFont(item.font);
      const fg = item.fg || pickAutoInk(item.bg) || '';
      const ratio = item.bg && fg ? contrastRatio(item.bg, fg) : null;
      const btn = el('button', `cui-board-tile is-align-${item.align}${item.selected ? ' is-selected' : ''}${item.bg ? ' has-bg' : ''}${item.eyebrow ? ' has-eyebrow' : ''}`) as HTMLButtonElement;
      btn.type = 'button';
      btn.dataset.tileId = item.id;
      if (spec.selectable) {
        btn.setAttribute('aria-pressed', String(Boolean(item.selected)));
      } else {
        btn.classList.add('is-static');
      }
      if (streaming) btn.disabled = true;
      if (item.bg) btn.style.background = item.bg;
      if (fg) btn.style.color = fg;

      if (item.eyebrow) btn.appendChild(el('span', 'cui-board-eyebrow', item.eyebrow));
      if (item.badge) btn.appendChild(el('span', 'cui-board-badge', item.badge));

      const body = el('div', 'cui-board-body');
      if (item.svg) {
        const svgNode = buildSafeBoardSvg(item.svg);
        if (svgNode) {
          const iconWrap = el('span', 'cui-board-svg');
          iconWrap.appendChild(svgNode);
          body.appendChild(iconWrap);
        }
      }
      if (item.text) {
        const textEl = el('span', 'cui-board-text', item.text);
        textEl.style.fontFamily = font.family;
        const weight = item.weight ?? font.weight;
        if (weight) textEl.style.fontWeight = String(weight);
        const isItalic = item.italic !== null ? item.italic : Boolean(font.italic);
        if (isItalic) textEl.style.fontStyle = 'italic';
        if (item.uppercase) textEl.style.textTransform = 'uppercase';
        else if (item.lowercase) textEl.style.textTransform = 'lowercase';
        const tracking = item.tracking ?? font.tracking;
        if (tracking) {
          textEl.style.letterSpacing = tracking;
          textEl.style.setProperty('--tile-track', tracking);
        }
        const stretch = item.stretch ?? font.stretch;
        if (stretch && Math.abs(stretch - 1) > 0.01) {
          textEl.style.transform = `scaleX(${stretch})`;
          textEl.classList.add('is-stretched');
        }
        // Smart optical font sizing based on character length and optional explicit size multiplier.
        const visualLen = item.text.length * (item.uppercase ? 1.12 : 1) * (stretch && stretch > 1 ? stretch * 0.96 : 1);
        const basePx = visualLen <= 5 ? 25
          : visualLen <= 7 ? 22
          : visualLen <= 10 ? 18.5
          : visualLen <= 15 ? 15.5
          : visualLen <= 24 ? 13.5
          : 12;
        const finalPx = Math.max(10.5, Math.min(34, basePx * (item.size || 1)));
        textEl.style.setProperty('--tile-fs', `${finalPx.toFixed(1)}px`);
        if (item.text.length > 14) textEl.classList.add('is-multiline');
        body.appendChild(textEl);
      }
      btn.appendChild(body);

      const subText = item.sub || (spec.showMeta === 'always'
        ? [item.bg && SAFE_HEX_COLOR.test(item.bg) ? item.bg.toUpperCase() : '', item.font ? font.label : ''].filter(Boolean).join(' · ')
        : '');
      if (subText) btn.appendChild(el('span', 'cui-board-sub', subText));

      if (spec.selectable) {
        const check = el('span', 'cui-board-check');
        check.setAttribute('aria-hidden', 'true');
        check.appendChild(svgIcon(['M5 12l5 5l10 -10']));
        btn.appendChild(check);
      }

      const entry = { item, btn, font, fg, ratio };
      tileEntries.push(entry);
      if (item.selected) selectedIds.add(item.id);

      btn.addEventListener('pointerenter', () => renderReadout(entry));
      btn.addEventListener('focus', () => renderReadout(entry));
      if (spec.selectable && !streaming) {
        btn.addEventListener('click', () => {
          if (selectedIds.has(item.id)) selectedIds.delete(item.id);
          else selectedIds.add(item.id);
          const on = selectedIds.has(item.id);
          btn.classList.toggle('is-selected', on);
          btn.setAttribute('aria-pressed', String(on));
          renderReadout(entry);
          syncSelection(true);
        });
      }
      grid.appendChild(btn);
    }

    grid.addEventListener('pointerleave', () => renderReadout(null));
    syncSelection(false);
    renderReadout(null);

    wrap.appendChild(grid);
    if (foot) wrap.appendChild(foot);
    if (spec.note) wrap.appendChild(el('div', 'cui-card-note', spec.note));
    return wrap;
  }

  const CARDS_TONE_COLORS: Record<string, string> = {
    gold: '#e5b324',
    amber: 'var(--cui-amber, #d6984f)',
    accent: 'var(--cui-blue, #2f81f7)',
    ok: 'var(--cui-pos, #34c759)',
    risk: 'var(--cui-neg, #ff453a)',
    info: 'var(--cui-blue, #2f81f7)',
    neutral: 'var(--cui-slate, #7d8592)',
  };

  function renderStarStrip(starsVal: number) {
    const row = el('span', 'cui-stars');
    row.setAttribute('aria-label', `${starsVal.toFixed(1)} out of 5 stars`);
    const gradPrefix = nextUid('star');
    for (let i = 0; i < 5; i += 1) {
      const fillAmt = Math.max(0, Math.min(1, starsVal - i));
      const svg = svgEl('svg', { viewBox: '0 0 20 20', class: 'cui-star-ico', 'aria-hidden': 'true' });
      const starD = 'M10 1.6l2.47 5.01 5.53.8-4 3.9.94 5.5L10 14.22 5.06 16.8l.94-5.5-4-3.9 5.53-.8L10 1.6z';
      if (fillAmt >= 0.85) {
        svg.appendChild(svgEl('path', { d: starD, fill: '#e5b324' }));
      } else if (fillAmt <= 0.15) {
        svg.appendChild(svgEl('path', { d: starD, fill: 'rgb(var(--ink) / 0.16)' }));
      } else {
        const gid = `${gradPrefix}-${i}`;
        const defs = svgEl('defs');
        const lg = svgEl('linearGradient', { id: gid, x1: '0', y1: '0', x2: '1', y2: '0' });
        lg.appendChild(svgEl('stop', { offset: `${Math.round(fillAmt * 100)}%`, 'stop-color': '#e5b324' }));
        lg.appendChild(svgEl('stop', { offset: `${Math.round(fillAmt * 100)}%`, 'stop-color': 'rgb(var(--ink) / 0.16)' }));
        defs.appendChild(lg);
        svg.appendChild(defs);
        svg.appendChild(svgEl('path', { d: starD, fill: `url(#${gid})` }));
      }
      row.appendChild(svg);
    }
    return row;
  }

  function renderCards(
    spec,
    { openExternal = null, openFile = null, downloadFile = null, onActionPrompt = null, onPrefillPrompt = null, loadImage = null, streaming = false } = {},
  ) {
    const wrap = el('div', `cui-cards is-${spec.layout}${spec.items.length === 1 ? ' is-single' : ''}`);

    for (const item of spec.items) {
      const row = el('article', `cui-ecard${item.rating || item.bars.length ? ' has-breakdown' : ''}`);
      const headRow = el('div', 'cui-ecard-top');

      // Optional thumbnail / emblem / inline SVG
      if (item.thumbSvg || item.thumbSrc) {
        const thumb = el('div', `cui-ecard-thumb is-${item.thumbStyle}`);
        if (item.thumbBg) thumb.style.background = item.thumbBg;
        if (item.thumbSvg) {
          const svgNode = buildSafeBoardSvg(item.thumbSvg);
          if (svgNode) {
            thumb.appendChild(svgNode);
            headRow.appendChild(thumb);
          }
        } else if (item.thumbSrc) {
          const img = document.createElement('img');
          img.alt = item.title || '';
          img.decoding = 'async';
          img.loading = 'lazy';
          img.addEventListener('error', () => { thumb.remove(); });
          if (/^data:image\//i.test(item.thumbSrc)) {
            img.src = item.thumbSrc;
            thumb.appendChild(img);
            headRow.appendChild(thumb);
          } else if (typeof loadImage === 'function' && !/^https?:\/\//i.test(item.thumbSrc)) {
            void Promise.resolve(loadImage(item.thumbSrc)).then((res: any) => {
              const uri = typeof res === 'string' ? res : (res?.uri || '');
              if (uri && !res?.error && headRow.isConnected) {
                img.src = uri;
                thumb.appendChild(img);
                headRow.prepend(thumb);
              }
            }).catch(() => { });
          }
        }
      }

      const content = el('div', 'cui-ecard-content');
      if (item.title || item.badge) {
        const titleLine = el('div', 'cui-ecard-title-row');
        if (item.title) {
          if (item.titleUrl && typeof openExternal === 'function' && !streaming) {
            const a = el('button', 'cui-ecard-title is-link', item.title) as HTMLButtonElement;
            a.type = 'button';
            a.addEventListener('click', () => openExternal(item.titleUrl));
            titleLine.appendChild(a);
          } else {
            titleLine.appendChild(el('div', 'cui-ecard-title', item.title));
          }
        }
        if (item.badge) titleLine.appendChild(el('span', 'cui-ecard-badge', item.badge));
        content.appendChild(titleLine);
      }

      if (item.rating) {
        const rWrap = el('div', 'cui-ecard-rating');
        rWrap.appendChild(el('div', 'cui-ecard-score', item.rating.display));
        rWrap.appendChild(renderStarStrip(item.rating.stars));
        if (item.rating.count) rWrap.appendChild(el('div', 'cui-ecard-rating-count', item.rating.count));
        content.appendChild(rWrap);
      }

      if (item.subtitle) content.appendChild(el('div', 'cui-ecard-sub', item.subtitle));
      for (const line of item.meta) content.appendChild(el('div', 'cui-ecard-meta', line));

      if (item.description) {
        const desc = el('p', 'cui-ecard-desc', item.description);
        if (item.source) {
          const srcPill = item.source.url && typeof openExternal === 'function' && !streaming
            ? el('button', 'cui-ecard-source is-clickable', item.source.label)
            : el('span', 'cui-ecard-source', item.source.label);
          if (srcPill.tagName === 'BUTTON') {
            (srcPill as HTMLButtonElement).type = 'button';
            srcPill.addEventListener('click', () => openExternal(item.source.url));
          }
          desc.append(' ', srcPill);
        }
        content.appendChild(desc);
      } else if (item.source) {
        const srcRow = el('div', 'cui-ecard-source-row');
        const srcPill = item.source.url && typeof openExternal === 'function' && !streaming
          ? el('button', 'cui-ecard-source is-clickable', item.source.label)
          : el('span', 'cui-ecard-source', item.source.label);
        if (srcPill.tagName === 'BUTTON') {
          (srcPill as HTMLButtonElement).type = 'button';
          srcPill.addEventListener('click', () => openExternal(item.source.url));
        }
        srcRow.appendChild(srcPill);
        content.appendChild(srcRow);
      }

      const renderLinksRow = () => {
        if (!item.links.length) return null;
        const lRow = el('div', 'cui-ecard-links');
        for (const l of item.links) {
          const btn = el('button', 'cui-ecard-link', l.label) as HTMLButtonElement;
          btn.type = 'button';
          if (streaming) btn.disabled = true;
          btn.addEventListener('click', () => {
            if (l.kind === 'url' && typeof openExternal === 'function') openExternal(l.target);
            else if (l.kind === 'download' && typeof downloadFile === 'function') downloadFile(l.target);
            else if ((l.kind === 'file' || l.kind === 'download') && typeof openFile === 'function') openFile(l.target);
            else if (l.kind === 'prompt') {
              if (typeof onActionPrompt === 'function') onActionPrompt(l.target, { label: l.label, title: item.title || spec.title || '' });
              else if (typeof onPrefillPrompt === 'function') onPrefillPrompt(l.target);
            }
          });
          lRow.appendChild(btn);
        }
        return lRow;
      };

      const hasLower = item.bars.length > 0 || Boolean(item.status);
      if (!hasLower) {
        const lRow = renderLinksRow();
        if (lRow) content.appendChild(lRow);
      }

      headRow.appendChild(content);
      row.appendChild(headRow);

      if (item.bars.length) {
        const barsWrap = el('div', 'cui-ecard-bars');
        const maxBarVal = Math.max(
          1e-9,
          ...item.bars.map((b: any) => (b.max ? b.max : b.value)),
          item.bars.every((b: any) => b.value <= 100 && /%/.test(b.text)) ? 100 : 0,
        );
        for (const b of item.bars) {
          const bRow = el('div', 'cui-ecard-bar-row');
          const track = el('div', 'cui-ecard-bar-track');
          const fill = el('div', 'cui-ecard-bar-fill');
          const pct = b.value <= 0 ? 0 : Math.max(1.2, Math.min(100, (b.value / (b.max || maxBarVal)) * 100));
          fill.style.width = `${pct.toFixed(1)}%`;
          fill.style.background = b.color || CARDS_TONE_COLORS[b.tone] || '#e5b324';
          track.appendChild(fill);
          bRow.append(el('span', 'cui-ecard-bar-lbl', b.label), track, el('span', 'cui-ecard-bar-val', b.text));
          barsWrap.appendChild(bRow);
        }
        row.appendChild(barsWrap);
      }

      if (item.status) {
        const st = el('div', `cui-ecard-status is-${item.status.tone || 'ok'}`);
        st.append(
          svgIcon(['M12 3a12 12 0 0 0 8.5 3a12 12 0 0 1 -8.5 15a12 12 0 0 1 -8.5 -15a12 12 0 0 0 8.5 -3', 'M9 12l2 2l4 -4']),
          el('span', '', item.status.text),
        );
        row.appendChild(st);
      }

      if (hasLower) {
        const lRow = renderLinksRow();
        if (lRow) {
          lRow.classList.add('is-footer');
          row.appendChild(lRow);
        }
      }

      wrap.appendChild(row);
    }

    if (spec.note) wrap.appendChild(el('div', 'cui-card-note', spec.note));
    return wrap;
  }

  function renderSvg(spec, { streaming = false, store = null, emitState = null } = {}) {
    const wrap = el('div', 'cui-svg-block');
    if (typeof DOMParser === 'undefined') return null;

    const uid = nextUid('svg');
    const numericStore = store || createNumericStore(null);
    for (const p of spec.params || []) numericStore.seed(p.name, p.value);

    const ALLOWED_TAGS = new Set([
      'svg', 'g', 'defs', 'lineargradient', 'radialgradient', 'stop', 'clippath', 'marker',
      'path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon', 'text', 'tspan',
    ]);
    const ALLOWED_ATTRS = new Set([
      'viewBox', 'preserveAspectRatio', 'id', 'class', 'd', 'cx', 'cy', 'r', 'rx', 'ry',
      'x', 'y', 'x1', 'y1', 'x2', 'y2', 'dx', 'dy', 'width', 'height', 'points', 'transform',
      'fill', 'fill-opacity', 'fill-rule', 'clip-rule', 'stroke', 'stroke-width', 'stroke-opacity',
      'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset', 'opacity',
      'font-size', 'font-weight', 'font-family', 'font-style', 'text-anchor', 'dominant-baseline', 'letter-spacing',
      'offset', 'stop-color', 'stop-opacity', 'gradientUnits', 'gradientTransform', 'clip-path',
      'marker-start', 'marker-mid', 'marker-end', 'markerWidth', 'markerHeight', 'refX', 'refY', 'orient', 'markerUnits',
    ]);

    const doc = new DOMParser().parseFromString(spec.svg, 'image/svg+xml');
    const srcRoot = doc.documentElement;
    if (!srcRoot || srcRoot.nodeName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) return null;

    const bindings: Array<{ apply: (scope: Record<string, number>) => void }> = [];
    const EXPR_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
    const compileTemplate = (tpl: string): ((scope: Record<string, number>) => string) | null => {
      if (!tpl.includes('{{')) return null;
      const parts: Array<string | ((scope: Record<string, number>) => number)> = [];
      let last = 0;
      let hit = false;
      for (const m of tpl.matchAll(EXPR_RE)) {
        const idx = m.index ?? 0;
        if (idx > last) parts.push(tpl.slice(last, idx));
        try {
          parts.push(compileMath(m[1]));
          hit = true;
        } catch {
          parts.push(m[0]);
        }
        last = idx + m[0].length;
      }
      if (!hit) return null;
      if (last < tpl.length) parts.push(tpl.slice(last));
      return (scope) => parts.map((p) => {
        if (typeof p === 'string') return p;
        const v = p(scope);
        return Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : '0';
      }).join('');
    };

    const idMap = new Map<string, string>();
    const collectIds = (node: Element) => {
      const id = node.getAttribute('id');
      if (id && /^[a-zA-Z_][\w-]{0,40}$/.test(id)) idMap.set(id, `${uid}-${id}`);
      for (const ch of Array.from(node.children)) collectIds(ch);
    };
    collectIds(srcRoot);

    const rewriteLocalRefs = (val: string) => val.replace(/url\(\s*#([a-zA-Z_][\w-]{0,40})\s*\)/g, (_full, id) => {
      const mapped = idMap.get(id);
      return mapped ? `url(#${mapped})` : 'none';
    });

    let nodeCount = 0;
    const cloneSafe = (src: Element): SVGElement | null => {
      const tagLower = src.nodeName.toLowerCase();
      if (!ALLOWED_TAGS.has(tagLower) || nodeCount > 400) return null;
      nodeCount += 1;
      const tagActual = tagLower === 'lineargradient' ? 'linearGradient'
        : tagLower === 'radialgradient' ? 'radialGradient'
          : tagLower === 'clippath' ? 'clipPath'
            : tagLower;
      const dst = document.createElementNS(SVG_NS, tagActual);
      for (const attr of Array.from(src.attributes)) {
        if (!ALLOWED_ATTRS.has(attr.name)) continue;
        let val = attr.value.trim();
        if (/javascript:|expression\s*\(|url\(\s*['"]?(?!#)/i.test(val)) continue;
        if (attr.name === 'id') {
          const mapped = idMap.get(val);
          if (mapped) dst.setAttribute('id', mapped);
          continue;
        }
        val = rewriteLocalRefs(val);
        const reactiveFn = compileTemplate(val);
        if (reactiveFn) {
          const attrName = attr.name;
          bindings.push({ apply: (scope) => { dst.setAttribute(attrName, reactiveFn(scope)); } });
        } else {
          dst.setAttribute(attr.name, val);
        }
      }
      for (const child of Array.from(src.childNodes)) {
        if (child.nodeType === 3) {
          const txt = child.textContent || '';
          if (!txt) continue;
          const tn = document.createTextNode(txt);
          const reactiveFn = compileTemplate(txt);
          if (reactiveFn) {
            bindings.push({ apply: (scope) => { tn.textContent = reactiveFn(scope); } });
          }
          dst.appendChild(tn);
        } else if (child.nodeType === 1) {
          const cloned = cloneSafe(child as Element);
          if (cloned) dst.appendChild(cloned);
        }
      }
      return dst;
    };

    const svgElOut = cloneSafe(srcRoot);
    if (!svgElOut) return null;
    if (!svgElOut.getAttribute('viewBox')) {
      const wAttr = parseFloat(srcRoot.getAttribute('width') || '');
      const hAttr = parseFloat(srcRoot.getAttribute('height') || '');
      const vw = Number.isFinite(wAttr) && wAttr > 0 ? wAttr : 600;
      const vh = Number.isFinite(hAttr) && hAttr > 0 ? hAttr : 320;
      svgElOut.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
    }
    svgElOut.removeAttribute('width');
    svgElOut.removeAttribute('height');
    svgElOut.classList.add('cui-svg-canvas');
    svgElOut.style.maxHeight = `${spec.maxHeight}px`;

    const applyBindings = () => {
      if (!bindings.length) return;
      const scope = numericStore.get();
      for (const b of bindings) b.apply(scope);
    };
    applyBindings();

    const stage = el('div', 'cui-svg-stage');
    stage.appendChild(svgElOut);
    wrap.appendChild(stage);

    if (Array.isArray(spec.params) && spec.params.length) {
      const controls = el('div', 'cui-controls');
      const paramRefs = new Map<string, { input: HTMLInputElement; valEl: HTMLElement; prefix: string; unit: string; min: number; max: number }>();
      for (const p of spec.params) {
        const curVal = numericStore.read(p.name) ?? p.value;
        const row = el('label', 'cui-slider-row');
        const valEl = el('span', 'cui-slider-val', formatNumber(curVal, { prefix: p.prefix, unit: p.unit }));
        const input = document.createElement('input');
        input.type = 'range';
        input.className = 'cui-range';
        input.min = String(p.min);
        input.max = String(p.max);
        input.step = String(p.step);
        input.value = String(curVal);
        setRangeFill(input, curVal, p.min, p.max);
        if (streaming) input.disabled = true;
        input.addEventListener('input', () => {
          const v = Number(input.value);
          if (!Number.isFinite(v)) return;
          setRangeFill(input, v, p.min, p.max);
          valEl.textContent = formatNumber(v, { prefix: p.prefix, unit: p.unit });
          numericStore.set(p.name, v, input);
          if (!store) applyBindings();
          if (emitState) {
            const values: Record<string, unknown> = {};
            const parts: string[] = [];
            for (const item of spec.params) {
              const cv = numericStore.read(item.name) ?? item.value;
              values[item.name] = cv;
              parts.push(`${item.name}=${formatNumber(cv, { prefix: item.prefix, unit: item.unit })}`);
            }
            emitState(parts.join(', '), values);
          }
        });
        paramRefs.set(p.name, { input, valEl, prefix: p.prefix, unit: p.unit, min: p.min, max: p.max });
        row.append(el('span', 'cui-slider-name', p.label), input, valEl);
        controls.appendChild(row);
      }
      wrap.appendChild(controls);
      if (store) {
        numericStore.subscribe((name, v, source) => {
          const ref = paramRefs.get(name);
          if (ref && source !== ref.input) {
            ref.input.value = String(v);
            setRangeFill(ref.input, v, ref.min, ref.max);
            ref.valEl.textContent = formatNumber(v, { prefix: ref.prefix, unit: ref.unit });
          }
          applyBindings();
        });
      }
    } else if (store && bindings.length) {
      numericStore.subscribe(() => applyBindings());
    }

    if (spec.caption) wrap.appendChild(el('div', 'cui-svg-caption', spec.caption));
    if (spec.note) wrap.appendChild(el('div', 'cui-card-note', spec.note));
    return wrap;
  }

  function readHostThemeTokens(): Record<string, string> {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') {
      return {
        scheme: 'dark', bg: 'transparent', surface: '#1c1e24', recessed: '#16181d',
        ink: '#f5f5f7', muted: '#98989d', accent: '#2f81f7', pos: '#34c759',
        amber: '#d6984f', neg: '#ff453a', border: 'rgba(255,255,255,0.1)',
        cornerG3: 'superellipse(1.6)',
      };
    }
    const cs = getComputedStyle(document.body);
    const get = (prop: string, fb: string) => cs.getPropertyValue(prop).trim() || fb;
    const isLight = document.body.classList.contains('vscode-light');
    return {
      scheme: isLight ? 'light' : 'dark',
      bg: 'transparent',
      // Calm Clanker tonal surfaces (match native clanker-ui-blocks.css — never heavy outlined cards).
      surface: isLight ? '#ffffff' : 'rgba(255, 255, 255, 0.045)',
      surfaceHi: isLight ? '#ffffff' : 'rgba(255, 255, 255, 0.095)',
      recessed: isLight ? 'rgba(17, 18, 22, 0.045)' : 'rgba(255, 255, 255, 0.032)',
      hover: isLight ? 'rgba(17, 18, 22, 0.075)' : 'rgba(255, 255, 255, 0.085)',
      ink: get('--text-primary', isLight ? '#18181b' : '#f5f5f7'),
      sub: isLight ? 'rgba(24, 24, 27, 0.72)' : 'rgba(245, 245, 247, 0.72)',
      muted: get('--text-secondary', isLight ? '#63666f' : '#98989d'),
      strong: isLight ? '#18181b' : '#f2f2f7',
      strongInk: isLight ? '#ffffff' : '#14151a',
      // Always use Clanker's calm system blue rather than provider/theme orange accents.
      accent: isLight ? '#2563eb' : '#3b82f6',
      pos: isLight ? '#177a5e' : '#69a98e',
      amber: isLight ? '#c67c22' : '#e2a052',
      neg: isLight ? '#c03d3d' : '#e86868',
      violet: isLight ? '#6c5ce7' : '#9282ed',
      border: isLight ? 'rgba(17, 18, 22, 0.09)' : 'rgba(255, 255, 255, 0.085)',
      borderStrong: isLight ? 'rgba(17, 18, 22, 0.16)' : 'rgba(255, 255, 255, 0.15)',
      cornerG3: get('--corner-g3', 'superellipse(1.6)'),
    };
  }

  function readHostScriptNonce(): string {
    if (typeof document === 'undefined') return '';
    const s = document.querySelector('script[nonce]') as HTMLScriptElement | null;
    const n = s?.nonce || s?.getAttribute('nonce') || '';
    return /^[A-Za-z0-9+/=_-]{8,128}$/.test(n) ? n : '';
  }

  function buildWidgetDocument(widgetId: string, spec: any, tokens: Record<string, string>, initialState: Record<string, unknown> | null = null): string {
    const nonce = readHostScriptNonce();
    const nonceAttr = nonce ? ` nonce="${nonce}"` : '';
    const scriptCsp = nonce ? `'nonce-${nonce}' 'unsafe-inline'` : `'unsafe-inline'`;
    const safeHtml = String(spec.html || '').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    const safeJs = String(spec.js || '').replace(/<\/script/gi, '<\\/script');
    const safeCss = String(spec.css || '').replace(/<\/style/gi, '<\\/style');
    const safeInitialState = JSON.stringify(initialState && typeof initialState === 'object' ? initialState : null)
      .replace(/</g, '\\u003c')
      .replace(/>/g, '\\u003e')
      .replace(/&/g, '\\u0026');
    const tokenLines = [
      `color-scheme:${tokens.scheme};`,
      `--bg:${tokens.bg};`,
      `--surface:${tokens.surface};`,
      `--surface-hi:${tokens.surfaceHi};`,
      `--recessed:${tokens.recessed};`,
      `--hover:${tokens.hover};`,
      `--ink:${tokens.ink};`,
      `--sub:${tokens.sub};`,
      `--muted:${tokens.muted};`,
      `--strong:${tokens.strong};`,
      `--strong-ink:${tokens.strongInk};`,
      `--accent:${tokens.accent};`,
      `--blue:${tokens.accent};`,
      `--pos:${tokens.pos};`,
      `--amber:${tokens.amber};`,
      `--neg:${tokens.neg};`,
      `--violet:${tokens.violet};`,
      `--border:${tokens.border};`,
      `--border-strong:${tokens.borderStrong};`,
      `--corner-g3:${tokens.cornerG3};`,
      `--r-sm:8px;--r-md:12px;--r-lg:16px;--r-pill:999px;--radius:12px;`,
      `--ease:cubic-bezier(0.16,1,0.3,1);`,
      `--font-sans:-apple-system,BlinkMacSystemFont,'SF Pro Text','Inter','Segoe UI',system-ui,sans-serif;`,
      `--font-mono:ui-monospace,'SF Mono','Cascadia Code',Consolas,monospace;`,
    ].join('');

    // Built-in Clanker Widget Design Kit: native unboxed layout, tonal controls, hairline KPIs/lists,
    // custom range sliders, clean code surfaces, and thin scrollbars. Agents can compose with zero CSS
    // or freely override/extend anything for bespoke visualizations.
    const baseCss = `
      :root{${tokenLines}}
      *,*::before,*::after{box-sizing:border-box}
      html,body{margin:0;padding:0;background:transparent;color:var(--ink);font:400 13px/1.5 var(--font-sans);font-variant-numeric:tabular-nums;-webkit-font-smoothing:antialiased;overflow-x:hidden}
      body{padding:2px 0 4px}
      ::-webkit-scrollbar{width:6px;height:6px}
      ::-webkit-scrollbar-track{background:transparent}
      ::-webkit-scrollbar-thumb{background:var(--border-strong);border-radius:999px}
      ::-webkit-scrollbar-thumb:hover{background:var(--muted)}
      h1,h2,h3,h4{margin:0 0 6px;font-weight:630;letter-spacing:-0.02em;line-height:1.25;color:var(--ink)}
      h2{font-size:15.5px}h3{font-size:14px}h4{font-size:13px}
      p{margin:0 0 8px;color:var(--sub);font-size:12.8px}
      p:last-child{margin-bottom:0}
      hr{border:0;border-top:1px solid var(--border);margin:12px 0}
      a{color:var(--accent);text-decoration:none}a:hover{text-decoration:underline}
      code{font:400 12px/1.45 var(--font-mono);padding:1.5px 5px;border-radius:6px;background:var(--recessed);color:var(--ink)}
      pre,.ck-code{margin:0;padding:12px 14px;border-radius:var(--r-md);corner-shape:var(--corner-g3);background:var(--recessed);color:var(--ink);font:400 12px/1.58 var(--font-mono);overflow:auto;max-height:320px;white-space:pre;tab-size:2}
      pre code{padding:0;background:transparent;border-radius:0}
      button,select,input,textarea{font:inherit;color:inherit}
      button{appearance:none;border:0;border-radius:9px;corner-shape:var(--corner-g3);background:var(--recessed);color:var(--ink);padding:6px 12px;font:540 12.2px/1.2 var(--font-sans);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;gap:6px;transition:background .14s var(--ease),color .14s var(--ease),opacity .14s ease,transform .1s ease}
      button:hover:not(:disabled){background:var(--hover)}
      button:active:not(:disabled){transform:scale(0.98)}
      button:focus-visible{outline:2px solid color-mix(in srgb,var(--accent) 55%,transparent);outline-offset:1px}
      button:disabled{opacity:.45;cursor:default}
      button.primary,button[data-primary]{background:var(--strong);color:var(--strong-ink);font-weight:600}
      button.primary:hover:not(:disabled),button[data-primary]:hover:not(:disabled){opacity:.9;background:var(--strong)}
      button.accent,button[data-accent]{background:var(--accent);color:#fff;font-weight:580}
      button.accent:hover:not(:disabled),button[data-accent]:hover:not(:disabled){opacity:.92;background:var(--accent)}
      button.ghost{background:transparent;color:var(--sub);padding:5px 9px}
      button.ghost:hover:not(:disabled){background:var(--recessed);color:var(--ink)}
      button.ck-link{background:transparent;color:var(--sub);padding:2px 0;border-radius:4px;font:500 12.2px/1.3 var(--font-sans);text-decoration:underline;text-decoration-style:dotted;text-underline-offset:3px;text-decoration-color:var(--border-strong)}
      button.ck-link:hover:not(:disabled){background:transparent;color:var(--ink);text-decoration-style:solid;text-decoration-color:currentColor}
      button.is-active,button[aria-pressed="true"]{background:var(--surface-hi);color:var(--ink);box-shadow:inset 0 0 0 1px var(--border-strong)}
      input[type=range]{-webkit-appearance:none;appearance:none;width:100%;height:20px;margin:0;background:transparent;cursor:pointer;vertical-align:middle}
      input[type=range]:focus{outline:none}
      input[type=range]::-webkit-slider-runnable-track{height:6px;border-radius:999px;background:var(--surface-hi)}
      input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:14px;height:14px;margin-top:-4px;border:0;border-radius:50%;background:var(--strong);box-shadow:0 1px 3px rgba(0,0,0,.28);transition:transform .14s var(--ease),box-shadow .14s ease}
      input[type=range]:is(:hover,:focus-visible)::-webkit-slider-thumb{transform:scale(1.08);box-shadow:0 0 0 4px color-mix(in srgb,var(--accent) 26%,transparent)}
      input[type=number],input[type=text],input[type=search],select,textarea{border:1px solid var(--border);border-radius:9px;corner-shape:var(--corner-g3);background:var(--recessed);color:var(--ink);padding:6px 10px;font:400 12.5px/1.4 var(--font-sans);outline:none;transition:border-color .14s ease,background .14s ease}
      input[type=number]:focus,input[type=text]:focus,input[type=search]:focus,select:focus,textarea:focus{border-color:color-mix(in srgb,var(--accent) 65%,transparent);background:var(--surface)}
      input[type=color]{-webkit-appearance:none;appearance:none;width:32px;height:26px;padding:2px;border:1px solid var(--border);border-radius:8px;corner-shape:var(--corner-g3);background:var(--recessed);cursor:pointer;vertical-align:middle}
      input[type=color]::-webkit-color-swatch-wrapper{padding:0}
      input[type=color]::-webkit-color-swatch{border:0;border-radius:5px}
      input[type=color]::-moz-color-swatch{border:0;border-radius:5px}
      canvas,svg{max-width:100%;display:block}
      table{width:100%;border-collapse:collapse;font-size:12.6px;font-variant-numeric:tabular-nums}
      th,td{padding:8px 8px;border-bottom:1px solid var(--border);text-align:left;vertical-align:middle}
      th:first-child,td:first-child{padding-left:0}th:last-child,td:last-child{padding-right:0}
      th{color:var(--muted);font-weight:540;font-size:11.5px}
      tr:last-child td{border-bottom:0}
      .ck-num,td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
      .ck-mono{font-family:var(--font-mono);font-size:12px}
      .ck-muted{color:var(--muted)}.ck-sub{color:var(--sub)}
      .is-ok:not(.ck-badge){color:var(--pos)}.is-warn:not(.ck-badge){color:var(--amber)}.is-neg:not(.ck-badge){color:var(--neg)}.is-accent:not(.ck-badge){color:var(--accent)}
      .ck-stack{display:flex;flex-direction:column;gap:14px;min-width:0}
      .ck-stack-sm{display:flex;flex-direction:column;gap:8px;min-width:0}
      .ck-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}
      .ck-between{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;min-width:0}
      .ck-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:18px;align-items:start;min-width:0}
      .ck-split{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(0,1fr);gap:20px;align-items:start;min-width:0}
      @media(max-width:540px){.ck-split{grid-template-columns:1fr;gap:14px}}
      .ck-well{background:var(--surface);border-radius:var(--r-md);corner-shape:var(--corner-g3);padding:14px 16px;min-width:0}
      .ck-field{display:flex;flex-direction:column;gap:5px;min-width:0}
      .ck-field-head{display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0}
      .ck-label{color:var(--sub);font:500 12px/1.3 var(--font-sans)}
      .ck-val{color:var(--ink);font:580 12px/1.3 var(--font-mono);font-variant-numeric:tabular-nums;white-space:nowrap}
      .ck-hint{color:var(--muted);font:440 11.4px/1.35 var(--font-sans)}
      .ck-chips{display:flex;flex-wrap:wrap;align-items:center;gap:5px;min-width:0}
      .ck-chip{border:0;border-radius:999px;background:var(--recessed);color:var(--sub);padding:4px 10px;font:520 11.6px/1.25 var(--font-sans)}
      .ck-chip:hover:not(:disabled){background:var(--hover);color:var(--ink)}
      .ck-chip:is(.is-active,[aria-pressed="true"],[aria-selected="true"]){background:var(--strong);color:var(--strong-ink);font-weight:600;box-shadow:none}
      .ck-toggle{display:inline-flex;align-items:center;gap:7px;cursor:pointer;font:480 12.2px/1.3 var(--font-sans);color:var(--sub);user-select:none}
      .ck-toggle input[type=checkbox]{accent-color:var(--accent);width:14px;height:14px;margin:0;cursor:pointer}
      .ck-canvas-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 12px;margin-bottom:8px;font-size:11.6px;color:var(--muted);min-width:0}
      .ck-seg{display:inline-flex;flex-wrap:wrap;align-items:center;gap:2px;padding:3px;border-radius:10px;corner-shape:var(--corner-g3);background:var(--recessed);max-width:100%}
      .ck-seg>button{border:0;background:transparent;color:var(--muted);padding:5px 11px;border-radius:7px;corner-shape:var(--corner-g3);font:520 12px/1.25 var(--font-sans);box-shadow:none}
      .ck-seg>button:hover:not(:disabled){background:transparent;color:var(--ink)}
      .ck-seg>button:is(.is-active,[aria-selected="true"],[aria-pressed="true"]){background:var(--surface-hi);color:var(--ink);font-weight:580;box-shadow:0 1px 2px rgba(0,0,0,.14)}
      .ck-tabs{display:flex;flex-wrap:wrap;align-items:center;gap:2px 18px;border-bottom:1px solid var(--border)}
      .ck-tabs>button{border:0;border-radius:0;background:transparent;color:var(--muted);padding:7px 1px 9px;margin-bottom:-1px;border-bottom:2px solid transparent;font:520 12.5px/1.2 var(--font-sans);box-shadow:none}
      .ck-tabs>button:hover:not(:disabled){background:transparent;color:var(--ink)}
      .ck-tabs>button:is(.is-active,[aria-selected="true"]){background:transparent;color:var(--ink);font-weight:600;border-bottom-color:var(--ink);box-shadow:none}
      .ck-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(108px,1fr));gap:14px 0;overflow-x:clip}
      .ck-kpi{min-width:0;margin-left:-17px;padding:2px 14px 2px 16px;border-left:1px solid var(--border)}
      .ck-kpi-label{color:var(--muted);font:480 11.8px/1.35 var(--font-sans)}
      .ck-kpi-val{margin-top:3px;font:680 22px/1.15 var(--font-sans);letter-spacing:-0.03em;color:var(--ink);font-variant-numeric:tabular-nums}
      .ck-kpi-sub{margin-top:3px;color:var(--muted);font:460 11.5px/1.35 var(--font-sans)}
      .ck-list{display:flex;flex-direction:column;min-width:0}
      .ck-item{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid var(--border);font-size:12.6px;min-width:0}
      .ck-item:first-child{border-top:0;padding-top:2px}
      .ck-item:last-child{padding-bottom:2px}
      .ck-badge{display:inline-flex;align-items:center;gap:5px;padding:2.5px 8px;border-radius:999px;font:560 11px/1.3 var(--font-sans);background:var(--recessed);color:var(--sub);white-space:nowrap}
      .ck-badge.is-ok{background:color-mix(in srgb,var(--pos) 15%,transparent);color:var(--pos)}
      .ck-badge.is-warn{background:color-mix(in srgb,var(--amber) 15%,transparent);color:var(--amber)}
      .ck-badge.is-neg{background:color-mix(in srgb,var(--neg) 15%,transparent);color:var(--neg)}
      .ck-badge.is-accent{background:color-mix(in srgb,var(--accent) 14%,transparent);color:var(--accent)}
      .ck-bar{height:7px;width:100%;border-radius:999px;background:var(--recessed);overflow:hidden}
      .ck-bar-fill{height:100%;border-radius:999px;background:var(--accent);transition:width .22s var(--ease)}
      .ck-note{font:450 11.8px/1.45 var(--font-sans);color:var(--muted)}
      @keyframes ck-rise{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:none}}
      @keyframes ck-pop{from{opacity:0;transform:scale(.94)}to{opacity:1;transform:none}}
      @keyframes ck-slide-l{from{opacity:0;transform:translateX(12px)}to{opacity:1;transform:none}}
      @keyframes ck-slide-r{from{opacity:0;transform:translateX(-12px)}to{opacity:1;transform:none}}
      @keyframes ck-grow-x{from{transform:scaleX(0)}to{transform:scaleX(1)}}
      @keyframes ck-grow-y{from{transform:scaleY(0)}to{transform:scaleY(1)}}
      @keyframes ck-draw{from{stroke-dashoffset:100}to{stroke-dashoffset:0}}
      @keyframes ck-pulse{0%,100%{opacity:.4;transform:scale(.9)}50%{opacity:1;transform:scale(1.08)}}
      @keyframes ck-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
      .ck-in,[data-anim="rise"]{animation:ck-rise .42s var(--ease) var(--ck-d,calc(var(--i,0) * 42ms)) both}
      .ck-pop,[data-anim="pop"]{animation:ck-pop .36s var(--ease) var(--ck-d,calc(var(--i,0) * 42ms)) both}
      .ck-slide-l,[data-anim="slide-l"]{animation:ck-slide-l .28s var(--ease) var(--ck-d,0ms) both}
      .ck-slide-r,[data-anim="slide-r"]{animation:ck-slide-r .28s var(--ease) var(--ck-d,0ms) both}
      .ck-grow-x,[data-anim="grow-x"]{transform-box:fill-box;transform-origin:left center;animation:ck-grow-x .52s var(--ease) var(--ck-d,calc(var(--i,0) * 42ms)) both}
      .ck-grow-y,[data-anim="grow-y"]{transform-box:fill-box;transform-origin:center bottom;animation:ck-grow-y .52s var(--ease) var(--ck-d,calc(var(--i,0) * 42ms)) both}
      .ck-draw,[data-anim="draw"]{stroke-dasharray:100;stroke-dashoffset:100;animation:ck-draw .68s var(--ease) var(--ck-d,calc(var(--i,0) * 70ms)) both}
      .ck-pulse{animation:ck-pulse 1.8s ease-in-out infinite}
      .ck-shimmer{background:linear-gradient(90deg,var(--recessed) 25%,var(--hover) 50%,var(--recessed) 75%);background-size:200% 100%;animation:ck-shimmer 1.4s ease-in-out infinite}
      .ck-stagger>*:not(.ck-pop):not(.ck-grow-x):not(.ck-grow-y):not(.ck-draw):not(.ck-slide-l):not(.ck-slide-r){animation:ck-rise .42s var(--ease) var(--ck-d,0ms) both}
      .ck-stagger>*:nth-child(1){--ck-d:0ms}.ck-stagger>*:nth-child(2){--ck-d:42ms}.ck-stagger>*:nth-child(3){--ck-d:84ms}.ck-stagger>*:nth-child(4){--ck-d:126ms}
      .ck-stagger>*:nth-child(5){--ck-d:168ms}.ck-stagger>*:nth-child(6){--ck-d:210ms}.ck-stagger>*:nth-child(7){--ck-d:252ms}.ck-stagger>*:nth-child(8){--ck-d:294ms}
      .ck-stagger>*:nth-child(9){--ck-d:336ms}.ck-stagger>*:nth-child(10){--ck-d:378ms}.ck-stagger>*:nth-child(11){--ck-d:420ms}.ck-stagger>*:nth-child(12){--ck-d:462ms}
      .ck-stagger>*:nth-child(n+13){--ck-d:504ms}
      .ck-stagger .ck-bar-fill{transform-origin:left center;animation:ck-grow-x .52s var(--ease) var(--ck-d,0ms) both}
      .clanker-err{padding:8px 10px;border-radius:9px;background:color-mix(in srgb,var(--neg) 12%,transparent);color:var(--ink);font:12px/1.4 var(--font-mono)}
      @media(prefers-reduced-motion:reduce){*,*::before,*::after{transition:none!important;animation:none!important}}
    `;

    const bridgeScript = `
      (function(){
        var ID=${JSON.stringify(widgetId)};
        var savedState=${safeInitialState};
        var post=function(msg){try{parent.postMessage(Object.assign({__clankerWidget:ID},msg),'*');}catch(e){}};
        var lastH=0,raf=0,lastAudit='',lastCaps='',lastCtxTarget=null,runtimeErrors=[],themeListeners=[],deltaTimer=0,stateTimer=0;
        var checkCanvasIssues=function(root){
          var issues=[];
          var canvases=root.querySelectorAll('canvas');
          for(var i=0;i<canvases.length&&issues.length<2;i++){
            var c=canvases[i];
            var st=getComputedStyle(c);
            if(st.display==='none'||st.visibility==='hidden')continue;
            var r=c.getBoundingClientRect();
            if(r.width>0&&r.height>0&&(r.width<8||r.height<8)){
              issues.push('Canvas collapsed to '+Math.round(r.width)+'x'+Math.round(r.height)+'px');
              continue;
            }
            if(r.width>80&&r.height>40&&c.width===300&&c.height===150){
              var ratioDiff=Math.abs((r.width/r.height)-2);
              if(ratioDiff>0.55||r.width>420)issues.push('Canvas appears blurry or stretched (default 300x150 buffer; use clanker.watchCanvas/fitCanvas)');
            }
          }
          return issues;
        };
        var checkChildOverflow=function(root){
          var cw=root.clientWidth||document.documentElement.clientWidth||0;
          if(cw<=40)return [];
          var rootRight=root.getBoundingClientRect().right;
          var kids=root.querySelectorAll('div,section,table,svg,canvas,pre,.ck-row,.ck-between,.ck-well');
          for(var i=0;i<kids.length&&i<80;i++){
            var el=kids[i];
            var st=getComputedStyle(el);
            if(st.display==='none'||st.overflowX==='auto'||st.overflowX==='scroll')continue;
            if(el.closest('pre,.ck-code'))continue;
            var r=el.getBoundingClientRect();
            if(r.width>0&&r.right>rootRight+12){
              return ['Horizontal clip: child extends '+Math.round(r.right-rootRight)+'px past container'];
            }
          }
          return [];
        };
        var checkSvgOverlaps=function(root){
          var issues=[];
          var svgs=root.querySelectorAll('svg');
          for(var s=0;s<svgs.length&&issues.length<3;s++){
            var svg=svgs[s];
            var sr=svg.getBoundingClientRect();
            if(sr.width>0&&sr.height>0&&(sr.width<8||sr.height<8)){
              issues.push('SVG collapsed to '+Math.round(sr.width)+'x'+Math.round(sr.height)+'px');
              continue;
            }
            var texts=Array.prototype.slice.call(svg.querySelectorAll('text')).map(function(t){
              var r=t.getBoundingClientRect();
              return {text:(t.textContent||'').trim().slice(0,28),l:r.left,t:r.top,r:r.right,b:r.bottom,w:r.width,h:r.height};
            }).filter(function(b){return b.text&&b.w>2&&b.h>2;});
            for(var i=0;i<texts.length&&issues.length<3;i++){
              for(var j=i+1;j<texts.length&&issues.length<3;j++){
                var a=texts[i],b=texts[j];
                var ox=Math.min(a.r,b.r)-Math.max(a.l,b.l);
                var oy=Math.min(a.b,b.b)-Math.max(a.t,b.t);
                if(ox>4&&oy>4){
                  issues.push('SVG labels overlap: "'+a.text+'" & "'+b.text+'"');
                }
              }
            }
          }
          return issues;
        };
        var runAudit=function(allowEmpty){
          var root=document.getElementById('clanker-widget-root')||document.body;
          var issues=runtimeErrors.slice(0,2);
          var cw=root.clientWidth||document.documentElement.clientWidth||0;
          var sw=Math.max(root.scrollWidth,document.documentElement.scrollWidth);
          var ovX=getComputedStyle(root).overflowX;
          if(cw>40&&sw>cw+10&&ovX!=='auto'&&ovX!=='scroll'){
            issues.push('Horizontal overflow: content is '+Math.round(sw-cw)+'px wider than container');
          } else {
            issues=issues.concat(checkChildOverflow(root));
          }
          if(!allowEmpty){
            var h=Math.ceil(Math.max(root.scrollHeight,document.body.scrollHeight));
            var hasVisual=Boolean(root.querySelector('svg,canvas,img,table,input,button,select'))||Boolean((root.textContent||'').trim());
            if(h<16||!hasVisual){
              issues.push('Widget rendered empty or collapsed ('+h+'px)');
            }
          }
          issues=issues.concat(checkSvgOverlaps(root),checkCanvasIssues(root));
          var key=issues.join('|');
          if(key!==lastAudit){lastAudit=key;post({type:'audit',issues:issues.slice(0,4)});}
        };
        var report=function(){
          raf=0;
          var root=document.getElementById('clanker-widget-root')||document.body;
          var h=Math.ceil(Math.max(root.scrollHeight,document.body.scrollHeight));
          if(h>0&&Math.abs(h-lastH)>=2){lastH=h;post({type:'resize',height:h});}
          var hasSvg=Boolean(root.querySelector('svg'));
          var hasCanvas=Boolean(root.querySelector('canvas'));
          var capKey=(hasSvg?'1':'0')+(hasCanvas?'1':'0');
          if(capKey!==lastCaps){lastCaps=capKey;post({type:'mediaCaps',hasSvg:hasSvg,hasCanvas:hasCanvas});}
          runAudit(document.readyState!=='complete');
        };
        var schedule=function(){if(!raf)raf=requestAnimationFrame(report);};
        var readTokens=function(){
          var cs=getComputedStyle(document.documentElement);
          var g=function(k){return cs.getPropertyValue(k).trim();};
          return {scheme:cs.colorScheme||'dark',surface:g('--surface'),surfaceHi:g('--surface-hi'),recessed:g('--recessed'),hover:g('--hover'),ink:g('--ink'),sub:g('--sub'),muted:g('--muted'),strong:g('--strong'),strongInk:g('--strong-ink'),accent:g('--accent'),pos:g('--pos'),amber:g('--amber'),neg:g('--neg'),violet:g('--violet'),border:g('--border'),borderStrong:g('--border-strong'),fontSans:g('--font-sans'),fontMono:g('--font-mono')};
        };
        var alphaCache={};
        var alpha=function(cssColor,opacity){
          var op=Math.max(0,Math.min(1,Number(opacity)));
          if(!Number.isFinite(op))op=1;
          var raw=String(cssColor||'').trim();
          if(!raw)return 'rgba(128,128,128,'+op+')';
          var resolved=raw;
          if(raw.indexOf('var(')===0){
            var m=/var\\(\\s*(--[\\w-]+)/.exec(raw);
            if(m)resolved=getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim()||raw;
          }
          var rgb=alphaCache[resolved];
          if(!rgb){
            try{
              var c=document.createElement('canvas');c.width=c.height=1;
              var x=c.getContext('2d',{willReadFrequently:true});
              x.clearRect(0,0,1,1);x.fillStyle=resolved;x.fillRect(0,0,1,1);
              var d=x.getImageData(0,0,1,1).data;
              rgb=[d[0],d[1],d[2]];
              if(Object.keys(alphaCache).length<96)alphaCache[resolved]=rgb;
            }catch(e){return resolved;}
          }
          return 'rgba('+rgb[0]+','+rgb[1]+','+rgb[2]+','+Number(op.toFixed(4))+')';
        };
        var reducedMotion=function(){try{return window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;}catch(e){return false;}};
        var ease={
          spring:function(t){return t<=0?0:t>=1?1:1-Math.pow(2,-10*t);},
          out:function(t){return 1-Math.pow(1-t,3);},
          inOut:function(t){return t<.5?4*t*t*t:1-Math.pow(-2*t+2,3)/2;},
          linear:function(t){return t;}
        };
        var tween=function(from,to,ms,onUpdate,easeName){
          var fn=typeof easeName==='function'?easeName:(ease[easeName]||ease.spring);
          if(reducedMotion()||!ms||ms<=0){if(typeof onUpdate==='function')onUpdate(to,1);return function(){};}
          var id=0,start=0,dead=false;
          var tick=function(now){
            if(dead)return;
            if(!start)start=now;
            var p=Math.min(1,(now-start)/ms);
            if(typeof onUpdate==='function')onUpdate(from+(to-from)*fn(p),p);
            if(p<1)id=requestAnimationFrame(tick);
          };
          id=requestAnimationFrame(tick);
          return function(){dead=true;if(id)cancelAnimationFrame(id);};
        };
        var countUp=function(el,to,opts){
          if(!el)return function(){};
          opts=opts||{};
          var from=typeof opts.from==='number'?opts.from:0;
          var dur=typeof opts.duration==='number'?opts.duration:520;
          var prefix=typeof opts.prefix==='string'?opts.prefix:'';
          var suffix=typeof opts.suffix==='string'?opts.suffix:'';
          var dec=typeof opts.decimals==='number'&&opts.decimals>=0?Math.min(6,Math.floor(opts.decimals)):0;
          var fmt=typeof opts.format==='function'?opts.format:function(v){
            var s=dec>0?v.toLocaleString(undefined,{minimumFractionDigits:dec,maximumFractionDigits:dec}):Math.round(v).toLocaleString();
            return prefix+s+suffix;
          };
          return tween(from,Number(to)||0,dur,function(v){el.textContent=fmt(v);},opts.ease||'spring');
        };
        var loop=function(fn){
          if(typeof fn!=='function')return function(){};
          var id=0,dead=false,last=0,elapsed=0;
          var tick=function(now){
            if(dead)return;
            if(document.hidden){last=now;id=requestAnimationFrame(tick);return;}
            var dt=last?Math.min(0.05,Math.max(0,(now-last)/1000)):0.016;
            last=now;elapsed+=dt;
            if(fn(dt,elapsed)===false){dead=true;return;}
            id=requestAnimationFrame(tick);
          };
          id=requestAnimationFrame(tick);
          return function(){dead=true;if(id)cancelAnimationFrame(id);};
        };
        var replay=function(root){
          var scope=root||document.getElementById('clanker-widget-root')||document.body;
          if(!scope)return;
          var nodes=scope.querySelectorAll('.ck-in,.ck-pop,.ck-slide-l,.ck-slide-r,.ck-grow-x,.ck-grow-y,.ck-draw,.ck-stagger>*,.ck-stagger .ck-bar-fill,[data-anim]');
          nodes.forEach(function(n){n.style.animation='none';});
          void scope.offsetWidth;
          nodes.forEach(function(n){n.style.animation='';});
        };
        var fitCanvas=function(canvas,cssHeight){
          if(!canvas||!canvas.getContext)return null;
          var dpr=Math.min(window.devicePixelRatio||1,2.5);
          var rect=canvas.getBoundingClientRect();
          var parentW=canvas.parentElement?canvas.parentElement.clientWidth:0;
          var docW=document.documentElement.clientWidth||0;
          var measured=rect.width||parentW||docW||360;
          var w=Math.max(120,Math.round(measured));
          var h=Math.max(40,Math.round(cssHeight||rect.height||180));
          canvas.style.width='100%';
          canvas.style.height=h+'px';
          if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
            canvas.width=Math.round(w*dpr);
            canvas.height=Math.round(h*dpr);
          }
          var ctx=canvas.getContext('2d');
          if(ctx)ctx.setTransform(dpr,0,0,dpr,0,0);
          return {ctx:ctx,width:w,height:h,dpr:dpr,zeroWidth:rect.width<=0};
        };
        var watchCanvas=function(canvas,cssHeight,renderFn){
          if(!canvas||typeof renderFn!=='function')return {redraw:function(){},dispose:function(){}};
          var dead=false,rafId=0;
          var drawNow=function(){
            if(dead||!canvas.isConnected)return;
            var fit=fitCanvas(canvas,cssHeight);
            if(!fit||!fit.ctx)return;
            try{renderFn(fit.ctx,fit.width,fit.height,readTokens(),fit.dpr);}catch(e){showErr(e&&e.message||e);}
            if(fit.zeroWidth&&!rafId)rafId=requestAnimationFrame(function(){rafId=0;drawNow();});
          };
          var schedDraw=function(){if(!dead&&!rafId)rafId=requestAnimationFrame(function(){rafId=0;drawNow();});};
          var ro=null;
          if(typeof ResizeObserver==='function'){
            ro=new ResizeObserver(schedDraw);
            ro.observe(canvas.parentElement||canvas);
          }
          var themeCb=function(){schedDraw();};
          themeListeners.push(themeCb);
          drawNow();
          return {
            redraw:drawNow,
            dispose:function(){
              dead=true;
              if(rafId){cancelAnimationFrame(rafId);rafId=0;}
              if(ro){try{ro.disconnect();}catch(e){}}
              var idx=themeListeners.indexOf(themeCb);
              if(idx>=0)themeListeners.splice(idx,1);
            }
          };
        };
        var cloneState=function(v){
          if(!v||typeof v!=='object')return null;
          try{return JSON.parse(JSON.stringify(v));}catch(e){return null;}
        };
        var download=function(filename,data,mimeType){
          var name=String(filename||'export.txt').trim()||'export.txt';
          var mime=String(mimeType||'').trim();
          if(typeof Blob!=='undefined'&&data instanceof Blob){
            var reader=new FileReader();
            reader.onload=function(){post({type:'download',name:name,dataUrl:String(reader.result||''),mimeType:data.type||mime});};
            reader.readAsDataURL(data);
            return;
          }
          var str=String(data===undefined||data===null?'':data);
          if(/^data:/i.test(str)){
            post({type:'download',name:name,dataUrl:str,mimeType:mime});
            return;
          }
          post({type:'download',name:name,text:str,mimeType:mime});
        };
        window.clanker={
          resize:schedule,
          tokens:readTokens,
          alpha:alpha,
          onTheme:function(fn){if(typeof fn==='function')themeListeners.push(fn);},
          ease:ease,
          tween:tween,
          countUp:countUp,
          loop:loop,
          replay:replay,
          fitCanvas:fitCanvas,
          watchCanvas:watchCanvas,
          getState:function(){return cloneState(savedState);},
          setState:function(obj){
            savedState=cloneState(obj);
            clearTimeout(stateTimer);
            stateTimer=setTimeout(function(){post({type:'state',state:savedState});},150);
          },
          setDelta:function(summary,values,opts){
            var payload={type:'delta',summary:String(summary||''),values:values&&typeof values==='object'?values:{}};
            clearTimeout(deltaTimer);
            if(opts&&opts.immediate){post(payload);return;}
            deltaTimer=setTimeout(function(){post(payload);},120);
          },
          sendPrompt:function(prompt,label){post({type:'prompt',prompt:String(prompt||''),label:String(label||'')});},
          copy:function(text,triggerBtn){
            post({type:'copy',text:String(text||'')});
            if(triggerBtn&&typeof triggerBtn==='object'&&'textContent' in triggerBtn){
              if(!triggerBtn.dataset.ckOrigLabel)triggerBtn.dataset.ckOrigLabel=String(triggerBtn.textContent||'');
              triggerBtn.textContent='Copied \\u2713';
              clearTimeout(Number(triggerBtn.dataset.ckCopyTimer||0));
              triggerBtn.dataset.ckCopyTimer=String(setTimeout(function(){
                triggerBtn.textContent=triggerBtn.dataset.ckOrigLabel||'Copy';
                delete triggerBtn.dataset.ckCopyTimer;
              },1300));
            }
          },
          download:download,
          openFile:function(p){post({type:'openFile',path:String(p||'')});}
        };
        var normColor=function(v){
          if(!v||v==='none'||v==='transparent'||v.indexOf('url(')===0)return v;
          try{
            var c=document.createElement('canvas');c.width=c.height=1;
            var x=c.getContext('2d',{willReadFrequently:true});
            x.clearRect(0,0,1,1);x.fillStyle=v;x.fillRect(0,0,1,1);
            var d=x.getImageData(0,0,1,1).data;
            if(d[3]===0)return 'none';
            return d[3]===255?'rgb('+d[0]+','+d[1]+','+d[2]+')':'rgba('+d[0]+','+d[1]+','+d[2]+','+(d[3]/255).toFixed(3)+')';
          }catch(e){return v;}
        };
        var serializeWidgetSvg=function(){
          var root=document.getElementById('clanker-widget-root')||document.body;
          var svg=(lastCtxTarget&&lastCtxTarget.closest&&lastCtxTarget.closest('svg'))||root.querySelector('svg');
          if(!svg)return '';
          var bounds=svg.getBoundingClientRect();
          var w=Math.max(120,Math.ceil(bounds.width||Number(svg.getAttribute('width'))||640));
          var h=Math.max(60,Math.ceil(bounds.height||Number(svg.getAttribute('height'))||360));
          var clone=svg.cloneNode(true);
          clone.setAttribute('xmlns','http://www.w3.org/2000/svg');
          if(!clone.getAttribute('viewBox'))clone.setAttribute('viewBox','0 0 '+w+' '+h);
          clone.setAttribute('width',String(w));
          clone.setAttribute('height',String(h));
          var srcNodes=[svg].concat(Array.prototype.slice.call(svg.querySelectorAll('*')));
          var dstNodes=[clone].concat(Array.prototype.slice.call(clone.querySelectorAll('*')));
          for(var i=0;i<srcNodes.length&&i<dstNodes.length;i++){
            var st=getComputedStyle(srcNodes[i]);
            var dn=dstNodes[i];
            if(st.display==='none'||st.visibility==='hidden'){dn.setAttribute('display','none');continue;}
            if(dn.tagName&&/^(path|rect|circle|ellipse|line|polyline|polygon|text|tspan)$/i.test(dn.tagName)){
              var f=normColor(st.fill);if(f)dn.setAttribute('fill',f);
              var s=normColor(st.stroke);if(s&&s!=='none'){dn.setAttribute('stroke',s);if(st.strokeWidth)dn.setAttribute('stroke-width',st.strokeWidth.replace('px',''));}
              if(dn.tagName.toLowerCase()==='text'){
                dn.setAttribute('font-family','Arial, sans-serif');
                dn.setAttribute('font-size',String(parseFloat(st.fontSize)||12));
                if(Number(st.fontWeight)>=550)dn.setAttribute('font-weight','bold');
              }
            }
          }
          var isLight=(getComputedStyle(document.documentElement).colorScheme||'dark').indexOf('light')>=0;
          var bg=isLight?'#eef0f3':'#111216';
          var rect=document.createElementNS('http://www.w3.org/2000/svg','rect');
          var vb=(clone.getAttribute('viewBox')||'0 0 '+w+' '+h).trim().split(/[\\s,]+/);
          rect.setAttribute('x',vb[0]||'0');rect.setAttribute('y',vb[1]||'0');
          rect.setAttribute('width',vb[2]||String(w));rect.setAttribute('height',vb[3]||String(h));
          rect.setAttribute('fill',bg);
          clone.insertBefore(rect,clone.firstChild);
          return new XMLSerializer().serializeToString(clone);
        };
        var serializeWidgetPng=function(){
          var root=document.getElementById('clanker-widget-root')||document.body;
          var canvas=(lastCtxTarget&&lastCtxTarget.closest&&lastCtxTarget.closest('canvas'))||root.querySelector('canvas');
          if(!canvas)return '';
          var isLight=(getComputedStyle(document.documentElement).colorScheme||'dark').indexOf('light')>=0;
          var out=document.createElement('canvas');
          out.width=canvas.width||640;out.height=canvas.height||360;
          var ctx=out.getContext('2d');
          ctx.fillStyle=isLight?'#eef0f3':'#111216';
          ctx.fillRect(0,0,out.width,out.height);
          ctx.drawImage(canvas,0,0);
          return out.toDataURL('image/png');
        };
        document.addEventListener('contextmenu',function(e){
          if(e.defaultPrevented||e.shiftKey)return;
          var t=e.target;
          if(t&&t.closest&&t.closest('input[type="text"],input[type="number"],input[type="search"],textarea,select,[contenteditable=""],[contenteditable="true"]'))return;
          e.preventDefault();
          lastCtxTarget=t;
          var root=document.getElementById('clanker-widget-root')||document.body;
          var hasSvg=Boolean((t&&t.closest&&t.closest('svg'))||root.querySelector('svg'));
          var hasCanvas=Boolean((t&&t.closest&&t.closest('canvas'))||root.querySelector('canvas'));
          post({type:'contextmenu',x:e.clientX,y:e.clientY,hasSvg:hasSvg,hasCanvas:hasCanvas});
        });
        var tokenMap={bg:'bg',surface:'surface',surfaceHi:'surface-hi',recessed:'recessed',hover:'hover',ink:'ink',sub:'sub',muted:'muted',strong:'strong',strongInk:'strong-ink',accent:'accent',pos:'pos',amber:'amber',neg:'neg',violet:'violet',border:'border',borderStrong:'border-strong',cornerG3:'corner-g3'};
        window.addEventListener('message',function(ev){
          var d=ev&&ev.data;
          if(!d||d.__clankerHost!==ID)return;
          if(d.type==='capture'&&d.reqId){
            try{
              var out=d.kind==='png'?serializeWidgetPng():serializeWidgetSvg();
              post({type:'captureResult',reqId:d.reqId,ok:Boolean(out),kind:d.kind,data:out||''});
            }catch(err){
              post({type:'captureResult',reqId:d.reqId,ok:false,kind:d.kind,error:err&&err.message||String(err)});
            }
            return;
          }
          if(d.type!=='theme'||!d.tokens)return;
          var r=document.documentElement.style;
          if(d.tokens.scheme)r.colorScheme=d.tokens.scheme;
          Object.keys(tokenMap).forEach(function(k){
            if(d.tokens[k])r.setProperty('--'+tokenMap[k],d.tokens[k]);
          });
          if(d.tokens.accent)r.setProperty('--blue',d.tokens.accent);
          var snap=readTokens();
          themeListeners.forEach(function(fn){try{fn(snap);}catch(e){}});
        });
        var showErr=function(msg){
          var text=String(msg||'Runtime error').slice(0,180);
          if(runtimeErrors.indexOf('Runtime error: '+text)<0)runtimeErrors.push('Runtime error: '+text);
          var el=document.createElement('div');
          el.className='clanker-err';
          el.textContent='Widget error: '+text;
          (document.getElementById('clanker-widget-root')||document.body).appendChild(el);
          schedule();
          runAudit(false);
        };
        window.addEventListener('error',function(e){showErr(e&&e.message);});
        window.addEventListener('unhandledrejection',function(e){showErr(e&&e.reason&&e.reason.message||e&&e.reason);});
        if(typeof ResizeObserver==='function'){new ResizeObserver(schedule).observe(document.documentElement);}
        window.addEventListener('load',function(){report();setTimeout(function(){report();runAudit(false);},120);});
        document.addEventListener('DOMContentLoaded',report);
      })();
    `;

    return [
      '<!doctype html><html><head><meta charset="utf-8">',
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${scriptCsp}; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;">`,
      `<style>${baseCss}\n${safeCss}</style>`,
      `<script${nonceAttr}>${bridgeScript}</script>`,
      `</head><body><div id="clanker-widget-root">${safeHtml}</div>`,
      safeJs ? `<script${nonceAttr}>(function(){try{document.querySelectorAll('script[nonce]').forEach(function(s){s.removeAttribute('nonce');s.nonce='';});\n${safeJs}\n}catch(e){window.dispatchEvent(new ErrorEvent('error',{message:e&&e.message||String(e)}));}})();</script>` : '',
      '</body></html>',
    ].join('');
  }

  const WIDGET_STATE_PREFIX = 'clanker:widgetState:';
  const widgetStateMemory = new Map<string, Record<string, unknown>>();
  function hashWidgetStateKey(spec: any): string {
    const src = `${spec?.title || ''}\0${spec?.html || ''}\0${spec?.css || ''}\0${spec?.js || ''}`;
    let h = 2166136261;
    for (let i = 0; i < src.length; i += 1) {
      h ^= src.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `ckw_${(h >>> 0).toString(36)}`;
  }
  function loadPersistedWidgetState(key: string): Record<string, unknown> | null {
    if (widgetStateMemory.has(key)) return widgetStateMemory.get(key) || null;
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(WIDGET_STATE_PREFIX + key) : null;
      if (raw && raw.length <= 16 * 1024) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          widgetStateMemory.set(key, parsed);
          return parsed;
        }
      }
    } catch { }
    return null;
  }
  function savePersistedWidgetState(key: string, state: Record<string, unknown> | null) {
    if (!state || typeof state !== 'object' || Array.isArray(state)) {
      widgetStateMemory.delete(key);
      try { localStorage?.removeItem(WIDGET_STATE_PREFIX + key); } catch { }
      return;
    }
    try {
      const raw = JSON.stringify(state);
      if (raw.length > 16 * 1024) return;
      widgetStateMemory.set(key, state);
      if (widgetStateMemory.size > 64) {
        const oldest = widgetStateMemory.keys().next().value;
        if (oldest !== undefined) widgetStateMemory.delete(oldest);
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(WIDGET_STATE_PREFIX + key, raw);
      }
    } catch { }
  }

  function renderWidget(
    spec,
    { openFile = null, onActionPrompt = null, onPrefillPrompt = null, onCopyText = null, onDownloadData = null, streaming = false, emitState = null } = {},
  ) {
    const wrap = el('div', 'cui-widget');
    if (streaming) {
      const pending = el('div', 'cui-pending');
      pending.append(el('span', 'cui-pending-dot'), el('span', 'cui-pending-text', spec.title ? `Building ${spec.title}…` : 'Building interactive widget…'));
      wrap.appendChild(pending);
      return wrap;
    }

    const widgetId = nextUid('wgt');
    const stateKey = hashWidgetStateKey(spec);
    const iframe = document.createElement('iframe');
    iframe.className = 'cui-widget-frame';
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('title', spec.title || 'Interactive widget');
    iframe.style.height = `${spec.height}px`;

    let activeBlobUrl = '';
    const loadWidgetFrame = (initialState: Record<string, unknown> | null) => {
      if (activeBlobUrl) {
        try { URL.revokeObjectURL(activeBlobUrl); } catch { }
        activeBlobUrl = '';
      }
      const tokens = readHostThemeTokens();
      const docHtml = buildWidgetDocument(widgetId, spec, tokens, initialState);
      if (typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        activeBlobUrl = URL.createObjectURL(new Blob([docHtml], { type: 'text/html;charset=utf-8' }));
        iframe.src = activeBlobUrl;
        const urlToRevoke = activeBlobUrl;
        iframe.addEventListener('load', () => {
          setTimeout(() => {
            try { URL.revokeObjectURL(urlToRevoke); } catch { }
            if (activeBlobUrl === urlToRevoke) activeBlobUrl = '';
          }, 500);
        }, { once: true });
      } else {
        iframe.srcdoc = docHtml;
      }
    };
    loadWidgetFrame(loadPersistedWidgetState(stateKey));

    let captureSeq = 0;
    const pendingCaptures = new Map<string, { resolve: (data: string) => void; reject: (err: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    const requestCapture = (kind: 'svg' | 'png'): Promise<string> => new Promise((resolve, reject) => {
      if (!iframe.isConnected || !iframe.contentWindow) {
        reject(new Error('Widget frame is not ready.'));
        return;
      }
      const reqId = `cap_${++captureSeq}`;
      const timer = setTimeout(() => {
        pendingCaptures.delete(reqId);
        reject(new Error('Timed out exporting widget visual.'));
      }, 3000);
      pendingCaptures.set(reqId, { resolve, reject, timer });
      try {
        iframe.contentWindow.postMessage({ __clankerHost: widgetId, type: 'capture', kind, reqId }, '*');
      } catch (err: any) {
        clearTimeout(timer);
        pendingCaptures.delete(reqId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
    widgetCapturers.set(wrap, requestCapture);
    widgetMediaCapsMap.set(wrap, { hasSvg: false, hasCanvas: false });

    let scrimEl: HTMLElement | null = null;
    let escHandler: ((e: KeyboardEvent) => void) | null = null;
    const cleanupExpanded = () => {
      if (scrimEl) { scrimEl.remove(); scrimEl = null; }
      if (escHandler) { window.removeEventListener('keydown', escHandler); escHandler = null; }
      if (!document.querySelector('.cui-card.cui-type-widget.is-expanded')) {
        document.body.classList.remove('cui-widget-expanded-open');
      }
    };
    const onMessage = (event: MessageEvent) => {
      if (!iframe.isConnected) {
        window.removeEventListener('message', onMessage);
        themeObs?.disconnect();
        cleanupExpanded();
        return;
      }
      if (event.source !== iframe.contentWindow) return;
      const d = event.data;
      if (!d || typeof d !== 'object' || d.__clankerWidget !== widgetId) return;
      if (d.type === 'resize' && isFiniteValue(d.height)) {
        const cardEl = wrap.closest('.cui-card');
        const maxH = cardEl?.classList.contains('is-expanded')
          ? Math.max(420, Math.round(window.innerHeight * 0.82))
          : 680;
        const clamped = Math.max(80, Math.min(maxH, Math.ceil(Number(d.height)) + 4));
        iframe.style.height = `${clamped}px`;
      } else if (d.type === 'state') {
        savePersistedWidgetState(stateKey, d.state && typeof d.state === 'object' ? d.state : null);
      } else if (d.type === 'download' && typeof d.name === 'string' && d.name.trim()) {
        if (typeof onDownloadData === 'function') {
          onDownloadData({
            name: d.name.trim().slice(0, 120),
            dataUrl: typeof d.dataUrl === 'string' ? d.dataUrl : '',
            text: typeof d.text === 'string' ? d.text : '',
            mimeType: typeof d.mimeType === 'string' ? d.mimeType : '',
          });
        }
      } else if (d.type === 'mediaCaps') {
        widgetMediaCapsMap.set(wrap, { hasSvg: Boolean(d.hasSvg), hasCanvas: Boolean(d.hasCanvas) });
      } else if (d.type === 'contextmenu') {
        const rect = iframe.getBoundingClientRect();
        const clientX = Math.round(rect.left + (Number(d.x) || 0));
        const clientY = Math.round(rect.top + (Number(d.y) || 0));
        widgetMediaCapsMap.set(wrap, { hasSvg: Boolean(d.hasSvg), hasCanvas: Boolean(d.hasCanvas) });
        wrap.dispatchEvent(new CustomEvent('cui-widget-contextmenu', {
          bubbles: true,
          detail: { clientX, clientY, hasSvg: Boolean(d.hasSvg), hasCanvas: Boolean(d.hasCanvas) },
        }));
      } else if (d.type === 'captureResult' && typeof d.reqId === 'string') {
        const pending = pendingCaptures.get(d.reqId);
        if (pending) {
          clearTimeout(pending.timer);
          pendingCaptures.delete(d.reqId);
          if (d.ok && typeof d.data === 'string' && d.data) pending.resolve(d.data);
          else pending.reject(new Error(String(d.error || 'No exportable visual found in widget.')));
        }
      } else if (d.type === 'delta' && emitState && typeof d.summary === 'string' && d.summary.trim()) {
        emitState(d.summary.trim().slice(0, 240), d.values && typeof d.values === 'object' ? d.values : {});
      } else if (d.type === 'prompt' && typeof d.prompt === 'string' && d.prompt.trim()) {
        const promptText = d.prompt.trim().slice(0, MAX_ACTION_PROMPT);
        if (typeof onActionPrompt === 'function') onActionPrompt(promptText, { label: String(d.label || 'Widget action').slice(0, 48), title: spec.title || '' });
        else if (typeof onPrefillPrompt === 'function') onPrefillPrompt(promptText);
      } else if (d.type === 'copy' && typeof d.text === 'string' && d.text.length) {
        const toCopy = d.text.slice(0, 64 * 1024);
        if (typeof onCopyText === 'function') onCopyText(toCopy);
        else { try { void navigator.clipboard?.writeText(toCopy); } catch { } }
      } else if (d.type === 'openFile' && typeof openFile === 'function' && typeof d.path === 'string' && d.path.trim()) {
        openFile(d.path.trim().slice(0, 600));
      } else if (d.type === 'audit' && Array.isArray(d.issues)) {
        const cleanIssues = d.issues
          .map((item: unknown) => String(item || '').trim().slice(0, 200))
          .filter(Boolean)
          .slice(0, 4);
        widgetAuditIssues.set(wrap, cleanIssues);
        wrap.dispatchEvent(new CustomEvent('cui-audit-update', { bubbles: true }));
      }
    };
    window.addEventListener('message', onMessage);

    let themeObs: MutationObserver | null = null;
    if (typeof MutationObserver === 'function' && typeof document !== 'undefined' && document.body) {
      themeObs = new MutationObserver(() => {
        if (!iframe.isConnected) { themeObs?.disconnect(); return; }
        try {
          iframe.contentWindow?.postMessage({ __clankerHost: widgetId, type: 'theme', tokens: readHostThemeTokens() }, '*');
        } catch { }
      });
      themeObs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    }

    wrap.appendChild(iframe);
    if (spec.note) wrap.appendChild(el('div', 'cui-card-note', spec.note));

    // Attach compact host chrome tools: Reset, Expand, subtle Lab pill, and 1-click Promote.
    const headTools = el('span', 'cui-widget-head-tools');
    const resetBtn = el('button', 'cui-widget-btn', 'Reset') as HTMLButtonElement;
    resetBtn.type = 'button';
    resetBtn.dataset.widgetAction = 'reset';
    resetBtn.title = 'Reset widget to default values';
    resetBtn.addEventListener('click', () => {
      savePersistedWidgetState(stateKey, null);
      loadWidgetFrame(null);
    });
    headTools.appendChild(resetBtn);

    const expandBtn = el('button', 'cui-widget-btn', 'Expand') as HTMLButtonElement;
    expandBtn.type = 'button';
    expandBtn.dataset.widgetAction = 'expand';
    expandBtn.title = 'Toggle full-width view';
    const setExpanded = (expanded: boolean) => {
      const cardEl = wrap.closest('.cui-card') as HTMLElement | null;
      if (!cardEl || !cardEl.isConnected) {
        cleanupExpanded();
        return;
      }
      const msgEl = cardEl.closest('.msg') as HTMLElement | null;
      cardEl.classList.toggle('is-expanded', expanded);
      msgEl?.classList.toggle('has-expanded-widget', expanded);
      expandBtn.textContent = expanded ? 'Collapse' : 'Expand';
      expandBtn.setAttribute('aria-pressed', expanded ? 'true' : 'false');
      if (expanded) {
        document.body.classList.add('cui-widget-expanded-open');
        if (!scrimEl) {
          scrimEl = el('div', 'cui-widget-scrim');
          scrimEl.addEventListener('click', () => setExpanded(false));
          cardEl.parentElement?.insertBefore(scrimEl, cardEl);
        }
        escHandler = (e: KeyboardEvent) => {
          if (!cardEl.isConnected) { cleanupExpanded(); return; }
          if (e.key === 'Escape') {
            e.preventDefault();
            setExpanded(false);
          }
        };
        window.addEventListener('keydown', escHandler);
      } else {
        cleanupExpanded();
      }
    };
    expandBtn.addEventListener('click', () => {
      const cardEl = wrap.closest('.cui-card') as HTMLElement | null;
      setExpanded(!cardEl?.classList.contains('is-expanded'));
    });
    headTools.appendChild(expandBtn);
    headTools.appendChild(el('span', 'cui-widget-lab-pill', 'Lab'));
    if (typeof onPrefillPrompt === 'function' || typeof onActionPrompt === 'function') {
      const promoteBtn = el('button', 'cui-widget-promote', 'Promote') as HTMLButtonElement;
      promoteBtn.type = 'button';
      promoteBtn.title = 'Promote this invented generative UI into a reusable Clanker Controller block';
      promoteBtn.addEventListener('click', () => {
        const name = spec.title || 'Custom Generative UI';
        const snippet = [
          spec.css ? `<style>\n${spec.css}\n</style>` : '',
          spec.html || '',
          spec.js ? `<script>\n${spec.js}\n</script>` : '',
        ].filter(Boolean).join('\n').slice(0, 6000);
        const prompt = `I really like this invented generative UI ("${name}"). Let's promote this visual pattern into a permanent, reusable Clanker UI block across Clanker Controller, based on this prototype:\n\n\`\`\`html\n${snippet}\n\`\`\``;
        if (typeof onPrefillPrompt === 'function') onPrefillPrompt(prompt);
        else if (typeof onActionPrompt === 'function') onActionPrompt(prompt, { label: 'Promote UI', title: name });
        const prev = promoteBtn.textContent;
        promoteBtn.textContent = 'Ready in composer ✓';
        setTimeout(() => { promoteBtn.textContent = prev; }, 1600);
      });
      headTools.appendChild(promoteBtn);
    }
    (wrap as any).cuiHeadTool = headTools;
    return wrap;
  }

  function renderLeafBody(spec: any, { openExternal, openFile, downloadFile, onActionPrompt, onPrefillPrompt, onCopyText, onDownloadData, onSecureSave, getSecureRecipients, fetchMapTile, loadImage, streaming = false, store = null, emitState = null }: { openExternal?: any; openFile?: any; downloadFile?: any; onActionPrompt?: any; onPrefillPrompt?: any; onCopyText?: any; onDownloadData?: any; onSecureSave?: any; getSecureRecipients?: any; fetchMapTile?: any; loadImage?: any; streaming?: boolean; store?: any; emitState?: any } = {}) {
    if (spec.type === 'secure') return renderSecure(spec, { onSecureSave, getSecureRecipients, streaming });
    if (spec.type === 'chart') return renderChart(spec);
    if (spec.type === 'plot') return renderPlot(spec, { streaming, store, emitState });
    if (spec.type === 'calc') return renderCalc(spec, { streaming, store, emitState });
    if (spec.type === 'metric') return renderMetric(spec, { store });
    if (spec.type === 'compare') return renderCompare(spec, { streaming, onActionPrompt, onPrefillPrompt, store });
    if (spec.type === 'flowchart') return renderFlowchart(spec, { streaming });
    if (spec.type === 'map') return renderMap(spec, { openExternal, fetchMapTile, streaming });
    if (spec.type === 'timeline') return renderTimeline(spec, { streaming, emitState });
    if (spec.type === 'diff') return renderDiff(spec, { streaming, emitState });
    if (spec.type === 'checklist') return renderChecklist(spec, { streaming, emitState });
    if (spec.type === 'slider') return renderSlider(spec, { loadImage, streaming });
    if (spec.type === 'sequence') return renderSequence(spec, { streaming, emitState });
    if (spec.type === 'heatmap') return renderHeatmap(spec, { streaming, emitState });
    if (spec.type === 'board') return renderBoard(spec, { streaming, store, emitState });
    if (spec.type === 'cards') return renderCards(spec, { openExternal, openFile, downloadFile, onActionPrompt, onPrefillPrompt, loadImage, streaming });
    if (spec.type === 'svg') return renderSvg(spec, { streaming, store, emitState });
    if (spec.type === 'widget') return renderWidget(spec, { openFile, onActionPrompt, onPrefillPrompt, onCopyText, onDownloadData, streaming, emitState });
    return null;
  }

  function renderGroup(spec: any, { openExternal, openFile, downloadFile, onActionPrompt, onPrefillPrompt, fetchMapTile, loadImage, streaming = false, store = null, onStateChange = null, blockId = '' }: { openExternal?: any; openFile?: any; downloadFile?: any; onActionPrompt?: any; onPrefillPrompt?: any; fetchMapTile?: any; loadImage?: any; streaming?: boolean; store?: any; onStateChange?: any; blockId?: string } = {}) {
    const groupStore = store || createNumericStore(spec.state);
    for (const child of spec.items) {
      if (child.type === 'plot' && Array.isArray(child.params)) {
        for (const p of child.params) groupStore.seed(p.name, p.value);
      } else if (child.type === 'calc' && Array.isArray(child.inputs)) {
        for (const inp of child.inputs) groupStore.seed(inp.name, inp.value);
      }
    }

    const wrap = el('div', `cui-group cui-group-${spec.layout}${spec.seamless ? ' is-seamless' : ''}`);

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
      const childBody = renderLeafBody(child, { openExternal, openFile, downloadFile, onActionPrompt, onPrefillPrompt, fetchMapTile, loadImage, streaming, store: groupStore, emitState: childEmitState });
      if (childBody) sub.appendChild(childBody);
      if (child.type === 'chart' && child.note) sub.appendChild(el('div', 'cui-card-note', String(child.note)));
      const childActions = (childBody as any)?.cuiInlineActions
        ? null
        : renderActions(child.actions, groupStore, { onActionPrompt, onPrefillPrompt, streaming, blockTitle: String(child.title || spec.title || '') });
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
        const btn = el('button', `cui-tab${idx === 0 ? ' is-active' : ''}`);
        const tabIcon = headIcon(child);
        if (tabIcon) btn.appendChild(svgIcon(tabIcon));
        btn.append(child.tabLabel);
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
  const widgetAuditIssues = new WeakMap<HTMLElement, string[]>();
  const widgetCapturers = new WeakMap<HTMLElement, (kind: 'svg' | 'png') => Promise<string>>();
  const widgetMediaCapsMap = new WeakMap<HTMLElement, { hasSvg: boolean; hasCanvas: boolean }>();

  function rectsOverlap(a: { l: number; t: number; r: number; b: number }, b: { l: number; t: number; r: number; b: number }, minPx = 2): boolean {
    const ox = Math.min(a.r, b.r) - Math.max(a.l, b.l);
    const oy = Math.min(a.b, b.b) - Math.max(a.t, b.t);
    return ox > minPx && oy > minPx;
  }

  /** Zero-token DOM layout self-check for any rendered clanker-ui card (flowchart, svg, widget, chart, compare, etc.). */
  function auditCard(card: HTMLElement): string[] {
    if (!card || !card.isConnected) return [];
    const issues: string[] = [];
    const type = card.dataset.cuiType || '';

    // 1. Widget iframe audit messages (runtime errors, overflow, collapsed frame, overlapping SVG labels).
    for (const w of Array.from(card.querySelectorAll<HTMLElement>('.cui-widget'))) {
      const wIssues = widgetAuditIssues.get(w);
      if (wIssues?.length) issues.push(...wIssues);
    }

    // 2. Flowchart invariants: zero label-vs-node / label-vs-label overlaps, zero NaN paths.
    for (const flow of Array.from(card.querySelectorAll<HTMLElement>('.cui-flow'))) {
      const board = flow.querySelector<HTMLElement>('.cui-flow-board');
      if (!board) continue;
      const br = board.getBoundingClientRect();
      if (br.width < 10 || br.height < 10) continue;
      const nodeRects = Array.from(board.querySelectorAll<HTMLElement>('.cui-flow-node')).map((n) => {
        const r = n.getBoundingClientRect();
        return { text: (n.textContent || '').trim().slice(0, 32), l: r.left, t: r.top, r: r.right, b: r.bottom };
      });
      const labelRects = Array.from(board.querySelectorAll<SVGGElement>('.cui-flow-label')).map((g) => {
        const r = g.getBoundingClientRect();
        return { text: (g.textContent || '').trim().slice(0, 24), l: r.left, t: r.top, r: r.right, b: r.bottom };
      });
      for (const lbl of labelRects) {
        for (const nd of nodeRects) {
          if (rectsOverlap(lbl, nd, 2)) {
            issues.push(`Flowchart label "${lbl.text}" overlaps node "${nd.text}"`);
            break;
          }
        }
        if (issues.length >= 4) break;
      }
      for (let i = 0; i < labelRects.length && issues.length < 4; i += 1) {
        for (let j = i + 1; j < labelRects.length && issues.length < 4; j += 1) {
          if (rectsOverlap(labelRects[i], labelRects[j], 2)) {
            issues.push(`Flowchart labels "${labelRects[i].text}" and "${labelRects[j].text}" overlap`);
          }
        }
      }
      if (board.querySelector('path[d*="NaN"]')) {
        issues.push('Flowchart edge path contains NaN coordinates');
      }
    }

    // 3. Inline SVG invariants: non-collapsed size + zero overlapping <text> labels.
    for (const svgWrap of Array.from(card.querySelectorAll<HTMLElement>('.cui-svg-canvas'))) {
      const svg = svgWrap.querySelector<SVGSVGElement>('svg');
      if (!svg) continue;
      const sr = svg.getBoundingClientRect();
      if (sr.width > 0 && sr.height > 0 && (sr.width < 12 || sr.height < 12)) {
        issues.push(`Inline SVG collapsed to ${Math.round(sr.width)}x${Math.round(sr.height)}px`);
        continue;
      }
      const texts = Array.from(svg.querySelectorAll<SVGTextElement>('text'))
        .map((t) => {
          const r = t.getBoundingClientRect();
          return { text: (t.textContent || '').trim().slice(0, 28), l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height };
        })
        .filter((b) => b.text && b.w > 2 && b.h > 2);
      for (let i = 0; i < texts.length && issues.length < 4; i += 1) {
        for (let j = i + 1; j < texts.length && issues.length < 4; j += 1) {
          if (rectsOverlap(texts[i], texts[j], 4)) {
            issues.push(`SVG labels overlap: "${texts[i].text}" & "${texts[j].text}"`);
          }
        }
      }
    }

    // 4. General collapse / unintended horizontal clipping guard on completed non-widget cards.
    if (type !== 'widget') {
      const cr = card.getBoundingClientRect();
      if (cr.width > 40 && cr.height > 0 && cr.height < 16) {
        issues.push(`Block collapsed vertically (${Math.round(cr.height)}px)`);
      }
      const ovX = getComputedStyle(card).overflowX;
      if (cr.width > 40 && card.scrollWidth > card.clientWidth + 14 && ovX === 'hidden') {
        issues.push(`Horizontal clip: content is ${Math.round(card.scrollWidth - card.clientWidth)}px wider than block`);
      }
    }

    return Array.from(new Set(issues)).slice(0, 4);
  }

  function attachLayoutGuardrail(
    card: HTMLElement,
    spec: any,
    rawCode: string,
    { head, tools, onActionPrompt, onPrefillPrompt }: { head: HTMLElement; tools: HTMLElement; onActionPrompt?: any; onPrefillPrompt?: any },
  ) {
    let fixBtn: HTMLButtonElement | null = null;
    let currentIssues: string[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;

    const triggerFix = () => {
      if (!currentIssues.length) return;
      const title = spec.title ? ` ("${String(spec.title).trim()}")` : '';
      const snippet = String(rawCode || '').trim().slice(0, 4500);
      const lang = snippet.startsWith('{') ? 'clanker-ui' : 'clanker-widget';
      const prompt = [
        `Fix the layout issues detected in the ${spec.type}${title} visual block:`,
        ...currentIssues.map((iss) => `- ${iss}`),
        '',
        'Original block:',
        `\`\`\`${lang}`,
        snippet,
        '```',
      ].join('\n');
      if (typeof onActionPrompt === 'function') onActionPrompt(prompt, { label: 'Fix layout', title: String(spec.title || spec.type || 'Visual') });
      else if (typeof onPrefillPrompt === 'function') onPrefillPrompt(prompt);
    };

    const syncUi = (issues: string[]) => {
      currentIssues = issues;
      if (!issues.length) {
        if (fixBtn) {
          fixBtn.remove();
          fixBtn = null;
        }
        card.classList.remove('has-layout-issue');
        delete card.dataset.cuiAuditIssues;
        return;
      }
      card.classList.add('has-layout-issue');
      card.dataset.cuiAuditIssues = issues.join(' | ');
      if (!fixBtn) {
        fixBtn = el('button', 'cui-audit-fix', 'Fix layout') as HTMLButtonElement;
        fixBtn.type = 'button';
        fixBtn.addEventListener('click', triggerFix);
        if (head.isConnected) {
          tools.appendChild(fixBtn);
        } else {
          fixBtn.classList.add('is-floating');
          card.appendChild(fixBtn);
        }
      }
      fixBtn.title = `Layout issue detected:\n${issues.map((i) => `• ${i}`).join('\n')}`;
      fixBtn.disabled = typeof onActionPrompt !== 'function' && typeof onPrefillPrompt !== 'function';
    };

    const runCheck = () => {
      if (!card.isConnected) return;
      syncUi(auditCard(card));
    };

    const scheduleCheck = (delay = 160) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        requestAnimationFrame(runCheck);
      }, delay);
    };

    card.addEventListener('cui-audit-update', () => scheduleCheck(30));
    if (typeof ResizeObserver === 'function') {
      const obs = new ResizeObserver(() => {
        if (!card.isConnected) { obs.disconnect(); return; }
        scheduleCheck(180);
      });
      obs.observe(card);
    }
    scheduleCheck(220);
  }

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
      if (src.matches('.cui-actions,.cui-compare-actions,.cui-head-tools,.cui-readout,.cui-controls,.cui-tl-detail,[hidden]')) return;
      // The travelling dashes are wider than the window they show through.
      const box = (src.parentElement?.matches('.cui-dumbbell-flow') ? src.parentElement : src).getBoundingClientRect();
      if (!box.width || !box.height || getComputedStyle(src).visibility === 'hidden') return;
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
        if (src.matches('.cui-flow-node,.cui-tl-item,.cui-dumbbell-dot.is-before,.cui-dumbbell-key.is-before')) paint(rect, 'stroke', style.borderTopColor);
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


  const seenAnimatedBlocks = new Set<string>();
  function armEntranceAnimation(card: HTMLElement, rawCode: string, spec: any, streaming: boolean) {
    if (streaming || spec?.animate === false || spec?.animate === 'none') return;
    const raw = String(rawCode || '');
    const key = `${spec?.type || ''}:${raw.length}:${raw.slice(0, 180)}:${raw.slice(-64)}`;
    if (seenAnimatedBlocks.has(key)) return;
    seenAnimatedBlocks.add(key);
    if (seenAnimatedBlocks.size > 240) {
      const oldest = seenAnimatedBlocks.values().next().value;
      if (oldest !== undefined) seenAnimatedBlocks.delete(oldest);
    }
    const stamp = (sel: string, cap = 14) => {
      card.querySelectorAll<HTMLElement | SVGElement>(sel).forEach((node, idx) => {
        if (!node.style.getPropertyValue('--cui-i')) {
          node.style.setProperty('--cui-i', String(Math.min(idx, cap)));
        }
      });
    };
    stamp('.cui-metric-item', 10);
    stamp('.cui-flow-node', 14);
    stamp('.cui-compare-table tbody tr', 12);
    stamp('.cui-tl-item', 12);
    stamp('.cui-check-row', 14);
    stamp('.cui-ecard', 12);
    stamp('.cui-board-tile', 16);
    stamp('.cui-seq-row', 14);
    stamp('.cui-hm-cell', 24);
    card.classList.add('cui-enter');
    setTimeout(() => { card.classList.remove('cui-enter'); }, 1250);
  }

  function render(rawCode, { complete = true, openExternal = null, openFile = null, downloadFile = null, onActionPrompt = null, onPrefillPrompt = null, onCopyText = null, onDownloadData = null, onSecureSave = null, getSecureRecipients = null, fetchMapTile = null, loadImage = null, buildFallback = null, onStateChange = null, blockId = null } = {}) {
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
      if (spec.type === 'group') body = renderGroup(spec, { openExternal, openFile, downloadFile, onActionPrompt, onPrefillPrompt, fetchMapTile, loadImage, streaming, store: blockStore, onStateChange, blockId: resolvedBlockId });
      else body = renderLeafBody(spec, { openExternal, openFile, downloadFile, onActionPrompt, onPrefillPrompt, onCopyText, onDownloadData, onSecureSave, getSecureRecipients, fetchMapTile, loadImage, streaming, store: blockStore, emitState });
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

    const actionsBar = (body as any)?.cuiInlineActions
      ? null
      : renderActions(spec.actions, blockStore, { onActionPrompt, onPrefillPrompt, streaming, blockTitle: String(spec.title || '') });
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
    if (!streaming) {
      attachLayoutGuardrail(card, spec, rawCode, { head, tools, onActionPrompt, onPrefillPrompt });
      armEntranceAnimation(card, rawCode, spec, streaming);
    }
    return card;
  }

  /** Convenience wrapper for raw fenced ```clanker-widget [title="..."] HTML/CSS/JS blocks (zero JSON escaping needed). */
  function renderWidgetCode(rawHtml: string, opts: any = {}) {
    const title = typeof opts?.title === 'string' && opts.title.trim() ? opts.title.trim().slice(0, 96) : '';
    const payload = JSON.stringify({ type: 'widget', ...(title ? { title } : {}), code: String(rawHtml || '') });
    return render(payload, opts);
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
    widgetMediaCaps: (card: HTMLElement) => {
      const wrap = card?.matches?.('.cui-widget') ? card : card?.querySelector?.<HTMLElement>('.cui-widget');
      return (wrap && widgetMediaCapsMap.get(wrap)) || { hasSvg: false, hasCanvas: false };
    },
    captureWidget: (card: HTMLElement, kind: 'svg' | 'png' = 'svg') => {
      const wrap = card?.matches?.('.cui-widget') ? card : card?.querySelector?.<HTMLElement>('.cui-widget');
      const fn = wrap ? widgetCapturers.get(wrap) : null;
      if (!fn) return Promise.reject(new Error('Widget export is unavailable.'));
      return fn(kind);
    },
    auditCard,
    chartSvg,
    render,
    renderWidgetCode,
  };
});
