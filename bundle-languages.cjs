// Optional offline bundle rebuild. No network or package loader is used in the game.
const fs = require('node:fs');
const path = require('node:path');
const { buildSync } = require('esbuild');
function read(pkg, file) {
  let dir = path.dirname(require.resolve(pkg));
  while (!fs.existsSync(path.join(dir, 'package.json'))) dir = path.dirname(dir);
  return fs.readFileSync(path.join(dir, file), 'utf8');
}
const grammar = buildSync({
  stdin: {
    contents:
      'export {parser as java} from "@lezer/java";export {parser as python} from "@lezer/python";',
    resolveDir: process.cwd(),
  },
  format: 'iife',
  globalName: 'grammars',
  nodePaths: (process.env.NODE_PATH || '').split(path.delimiter),
  write: false,
  bundle: true,
  minify: true,
}).outputFiles[0].text;
const skulpt = ['dist/skulpt.min.js', 'dist/skulpt-stdlib.js']
  .map((file) => read('skulpt', file))
  .join('\n');
const license = [
  'skulpt',
  '@lezer/java',
  '@lezer/python',
  '@lezer/common',
  '@lezer/lr',
  '@lezer/highlight',
]
  .map((pkg) => pkg + '\n' + read(pkg, 'LICENSE'))
  .join('\n');
fs.writeFileSync(
  'grammars.js',
  '/*\n' +
    license +
    '*/\n' +
    grammar.replace(/<\/script/gi, '<\\/script') +
    '\nconst pythonSource=' +
    JSON.stringify(skulpt).replace(/<\//g, '<\\/') +
    ';\nif(typeof module!=="undefined")module.exports={grammars,pythonSource};\n'
);
