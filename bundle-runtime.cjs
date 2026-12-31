// Optional dependency rebuild. The generated runtime.js is checked in for offline use.
const fs = require('node:fs');
const { buildSync } = require('esbuild');
const path = require('node:path');
const result = buildSync({
  entryPoints: ['runtime-entry.mjs'],
  write: false,
  platform: 'browser',
  bundle: true,
  minify: true,
  nodePaths: (process.env.NODE_PATH || '').split(path.delimiter),
  external: ['fs', 'path', 'crypto', 'module', 'node:*'],
});
const license = ['@jitl/quickjs-singlefile-cjs-release-sync', 'sql.js']
  .map((p) => fs.readFileSync(path.join(path.dirname(require.resolve(p)), '../LICENSE'), 'utf8'))
  .join('\n');
fs.writeFileSync(
  'runtime.js',
  '/*\n' +
    license +
    '*/\nconst runtimeSource=' +
    JSON.stringify(result.outputFiles[0].text).replace(/<\//g, '<\\/') +
    ';\nif(typeof module!=="undefined")module.exports=runtimeSource;\n'
);
