'use strict';
// Offline checks for FeatureScript source. Onshape does not return full compiler diagnostics through its REST API,
// so this catches the mistakes that Onshape rejects late or ignores silently. It is not a compiler.
// Every rule here is a heuristic: "error" means Onshape is very likely to reject the file, "warning" means look.

// Annotation keys found in the Onshape standard library (std 2960), plus Icon and Description Image used by public features.
const KNOWN_ANNOTATION_KEYS = [
  'Name', 'UIHint', 'Filter', 'Default', 'MaxNumberOfPicks', 'Column Name', 'Feature Type Name', 'Group Name',
  'Collapsed By Default', 'Abbreviation', 'Editing Logic Function', 'Driving Parameter', 'Manipulator Change Function',
  'Filter Selector', 'Item name', 'Item label template', 'Deprecated', 'Description', 'Driven query', 'Lookup Table',
  'Hidden', 'MaxLength', 'MinLength', 'AdditionalBoxSelectFilter', 'Feature Name Template', 'Message', 'Show labels only',
  'Feature Type Description', 'Tooltip Template', 'Table Type Name', 'Tolerance Type Name', 'Property Function Name',
  'Library Definition', 'Parameter Library Purpose Id', 'ComputedConfigurationInputs', 'Icon', 'Description Image',
];

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const row = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const tmp = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return row[n];
}

/** Replace comments with spaces (keeping line numbers) and strings with empty-looking placeholders. */
function scan(source) {
  const out = [];
  const plain = [];
  const strings = [];
  let i = 0;
  let line = 1;
  const n = source.length;
  while (i < n) {
    const c = source[i];
    const d = source[i + 1];
    if (c === '/' && d === '/') {
      while (i < n && source[i] !== '\n') { out.push(' '); plain.push(' '); i += 1; }
    } else if (c === '/' && d === '*') {
      out.push(' ', ' '); plain.push(' ', ' '); i += 2;
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') { out.push('\n'); plain.push('\n'); line += 1; } else { out.push(' '); plain.push(' '); }
        i += 1;
      }
      if (i < n) { out.push(' ', ' '); plain.push(' ', ' '); i += 2; }
    } else if (c === '"') {
      const start = i;
      const startLine = line;
      i += 1;
      let closed = false;
      while (i < n) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === '\n') break;
        if (source[i] === '"') { closed = true; i += 1; break; }
        i += 1;
      }
      const text = source.slice(start + 1, closed ? i - 1 : i);
      strings.push({ text, line: startLine, closed });
      out.push('"', 's'.repeat(Math.max(0, text.length)), closed ? '"' : '');
      plain.push(source.slice(start, i));
    } else {
      if (c === '\n') line += 1;
      out.push(c);
      plain.push(c);
      i += 1;
    }
  }
  return { code: out.join(''), plain: plain.join(''), strings };
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) if (text[i] === '\n') line += 1;
  return line;
}

/** Index of the brace that closes the one at `open`, or -1. */
function matchBrace(code, open) {
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '{') depth += 1;
    else if (code[i] === '}') { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

function lintSource(source, file = '') {
  const findings = [];
  const add = (severity, rule, line, message) => findings.push({ file, line, severity, rule, message });
  const { code, plain, strings } = scan(source);

  // Header and imports
  const header = /^\s*FeatureScript\s+(\d+)\s*;/m.exec(code);
  if (!header) add('error', 'header', 1, 'Missing `FeatureScript <version>;` header (for example `FeatureScript 2960;`).');
  const stdVersion = header ? header[1] : '';
  const importPaths = [];
  const rawImports = [...source.matchAll(/import\s*\(\s*path\s*:\s*"([^"]*)"\s*,\s*version\s*:\s*"([^"]*)"/g)];
  for (const m of rawImports) {
    importPaths.push(m[1]);
    if (m[1].startsWith('onshape/std/') && stdVersion && !m[2].startsWith(`${stdVersion}.`)) {
      add('warning', 'std-version', lineOf(source, m.index), `std import uses version "${m[2]}" but the header says ${stdVersion}; Onshape expects "${stdVersion}.0".`);
    }
  }
  const defines = /\bdefineFeature\s*\(/.test(code);
  if (defines && !importPaths.some((p) => p.startsWith('onshape/std/'))) {
    add('error', 'import', 1, 'defineFeature is used but no `import(path : "onshape/std/common.fs", version : "<std>.0");` was found.');
  }

  // Balanced brackets
  const stack = [];
  const pairs = { ')': '(', ']': '[', '}': '{' };
  let line = 1;
  for (let i = 0; i < code.length; i += 1) {
    const c = code[i];
    if (c === '\n') line += 1;
    else if ('([{'.includes(c)) stack.push({ c, line });
    else if (')]}'.includes(c)) {
      const top = stack.pop();
      if (!top || top.c !== pairs[c]) { add('error', 'brackets', line, `Unmatched \`${c}\`${top ? ` (opened \`${top.c}\` on line ${top.line})` : ''}.`); break; }
    }
  }
  if (stack.length) add('error', 'brackets', stack[stack.length - 1].line, `Unclosed \`${stack[stack.length - 1].c}\`.`);

  // Strings: unterminated and non-ASCII (Onshape rejects some, for example degree signs in annotation strings)
  for (const s of strings) {
    if (!s.closed) add('error', 'string', s.line, 'Unterminated string literal.');
    const bad = [...s.text].find((ch) => ch.charCodeAt(0) > 126);
    if (bad) add('error', 'non-ascii', s.line, `Non-ASCII character "${bad}" in a string; Onshape can reject it. Use ASCII (write "deg" or \\u escapes are not safe).`);
  }

  // Annotation keys
  for (const m of code.matchAll(/annotation\s*\{/g)) {
    const open = m.index + m[0].length - 1;
    const close = matchBrace(code, open);
    if (close < 0) continue;
    const body = plain.slice(open + 1, close);
    for (const k of body.matchAll(/"([^"\n]+)"\s*:/g)) {
      const key = k[1];
      if (KNOWN_ANNOTATION_KEYS.includes(key)) continue;
      const near = KNOWN_ANNOTATION_KEYS.find((known) => known.toLowerCase() === key.toLowerCase() || (key.length >= 6 && editDistance(known, key) <= 2));
      if (near) add('warning', 'annotation-key', lineOf(source, open + 1 + k.index), `Annotation key "${key}" is not a known key; did you mean "${near}"? Onshape silently ignores unknown keys.`);
    }
  }

  // defineFeature blocks: preconditions, parameter use, op ids
  for (const m of code.matchAll(/defineFeature\s*\(\s*function\s*\(([^)]*)\)/g)) {
    const params = m[1].split(',').map((p) => p.trim());
    const defParam = (params.map((p) => /^(\w+)\s+is\s+map$/.exec(p)).find(Boolean) || [])[1] || 'definition';
    const afterSig = m.index + m[0].length;
    const preIdx = code.slice(afterSig).search(/\S/);
    const rest = code.slice(afterSig + preIdx);
    if (!/^precondition\b/.test(rest)) {
      add('warning', 'precondition', lineOf(source, m.index), 'Feature has no `precondition { ... }` block; its parameters will not appear in the dialog.');
      continue;
    }
    const preOpen = code.indexOf('{', afterSig + preIdx);
    const preClose = matchBrace(code, preOpen);
    if (preClose < 0) continue;
    const bodyOpen = code.indexOf('{', preClose);
    const bodyClose = bodyOpen < 0 ? -1 : matchBrace(code, bodyOpen);
    const precondition = code.slice(preOpen, preClose);
    const body = bodyClose < 0 ? '' : code.slice(bodyOpen, bodyClose);
    const ref = new RegExp(`\\b${defParam}\\.(\\w+)`, 'g');
    const declared = new Set([...precondition.matchAll(ref)].map((x) => x[1]));
    if (declared.size === 0) add('warning', 'precondition', lineOf(source, preOpen), 'The precondition declares no parameters.');
    const reported = new Set();
    const passesWhole = new RegExp(`\\w+\\(\\s*${defParam}\\s*[,)]`).test(precondition);
    const tail = bodyClose < 0 ? '' : /^\s*\)?\s*,\s*\{([^}]*)\}/.exec(code.slice(bodyClose + 1));
    const defaults = new Set(tail ? [...tail[1].matchAll(/(\w+)\s*:/g)].map((x) => x[1]) : []);
    const assigned = new Set([...body.matchAll(new RegExp(`\\b${defParam}\\.(\\w+)\\s*=(?!=)`, 'g'))].map((x) => x[1]));
    for (const u of body.matchAll(ref)) {
      if (passesWhole || declared.has(u[1]) || defaults.has(u[1]) || assigned.has(u[1]) || reported.has(u[1])) continue;
      reported.add(u[1]);
      add('warning', 'parameter-id', lineOf(source, bodyOpen + u.index), `\`${defParam}.${u[1]}\` is used but not declared in the precondition (Onshape reports "Could not identify parameter id" for unknown ones).`);
    }
    // Annotation present?
    const before = plain.slice(Math.max(0, m.index - 1200), m.index);
    if (/\bexport\s+const\s+\w+\s*=\s*$/.test(before) && !/annotation\s*\{[^}]*"Feature Type Name"[^}]*\}\s*export\s+const\s+\w+\s*=\s*$/.test(before)) {
      add('warning', 'feature-name', lineOf(source, m.index), 'No `annotation { "Feature Type Name" : "..." }` directly above the feature; Onshape needs it to list the feature in the toolbar (ignore this for features only called from other FeatureScript).');
    }
    // Duplicate op ids
    const seen = new Map();
    for (const op of source.slice(bodyOpen, bodyClose).matchAll(/\bop\w+\s*\(\s*context\s*,\s*id\s*\+\s*"([^"]+)"/g)) {
      const l = lineOf(source, bodyOpen + op.index);
      if (seen.has(op[1])) add('warning', 'duplicate-id', l, `Operation id "${op[1]}" is reused (first on line ${seen.get(op[1])}); two operations need distinct ids unless the branches are mutually exclusive.`);
      else seen.set(op[1], l);
    }
  }
  return findings;
}

function formatFindings(findings) {
  return findings.map((f) => `${f.file ? `${f.file}:` : ''}${f.line}: ${f.severity} [${f.rule}] ${f.message}`).join('\n');
}

module.exports = { lintSource, formatFindings, KNOWN_ANNOTATION_KEYS, editDistance };
