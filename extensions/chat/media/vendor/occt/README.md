occt-import-js 0.0.23 from npm. The WASM binary is unmodified.
Source and build instructions: https://github.com/kovacsv/occt-import-js/tree/0.0.23
The JavaScript loader and WASM binary stay separate so the library can be replaced independently.

Local patch to `occt-import-js.js`: the chat webview's CSP has no `'unsafe-eval'`, so the two embind spots that build code
with `new Function` (`craftInvokerFunction` and `__emval_get_method_caller`) are replaced by equivalent closures.
Reapply it after replacing the loader; `test/occt-loader-csp.test.js` fails without it.
