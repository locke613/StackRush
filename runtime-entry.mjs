import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core';
import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import initSqlJs from 'sql.js/dist/sql-wasm-inline.js';
self.engines = Promise.all([newQuickJSWASMModuleFromVariant(variant), initSqlJs()]);
