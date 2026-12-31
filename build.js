// Bundle the self-contained game for sharing without a web server.
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
function read(path) {
  return readFileSync(join(__dirname, path), 'utf8');
}
const license = '/*' + read('acorn.LICENSE') + '*/';
const html = read('index.html')
  .replace(
    /<link rel="stylesheet" href="style.css"\s*\/?>/,
    () => '<style>\n' + read('style.css') + '\n</style>'
  )
  .replace(
    /<script src="([a-z]+\.js)"><\/script>/g,
    (_, filename) =>
      '<script>\n' + (filename === 'acorn.js' ? license : '') + read(filename) + '\n</script>'
  );
writeFileSync(join(__dirname, 'StackRush.html'), html);
