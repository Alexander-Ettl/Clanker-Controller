'use strict';

// The chat webview's CSP allows 'wasm-unsafe-eval' but not 'unsafe-eval'. The stock occt-import-js loader builds its
// embind invokers with `new Function`, which made every IGES and assembly STEP preview fail with a CSP error.
// media/vendor/occt/occt-import-js.js carries closure-based invokers instead; this runs it with string evaluation off.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const dir = path.join(__dirname, '../media/vendor/occt');

test('occt-import-js loads and reads a file with string evaluation disabled, as under the webview CSP', async () => {
  const context = vm.createContext({ console, TextDecoder, TextEncoder, WebAssembly, performance, setTimeout, clearTimeout, URL }, { codeGeneration: { strings: false, wasm: true } });
  vm.runInContext(`${fs.readFileSync(path.join(dir, 'occt-import-js.js'), 'utf8')}\n;globalThis.occtimportjs = occtimportjs;`, context);
  const occt = await context.occtimportjs({ wasmBinary: fs.readFileSync(path.join(dir, 'occt-import-js.wasm')), print() {}, printErr() {} });
  const result = occt.ReadStepFile(new TextEncoder().encode('not a step file'), null);
  assert.equal(result.success, false);
  assert.equal(typeof occt.ReadIgesFile, 'function');
});
