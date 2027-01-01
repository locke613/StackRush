function signalSprite(type, lit = false) {
  const cache = (signalSprite.cache ??= new Map());
  const key = type + (lit ? ':on' : ':off');
  if (cache.has(key)) return cache.get(key);

  // Each part is painted on a 32-pixel grid, from its shadow to the rim lights.
  const grid = Array.from({ length: 32 }, () => Array(32));
  const ink = '#0b1027',
    steel = '#252e57',
    edge = '#46578b';
  const silver = '#889bca',
    white = '#e2f5ff';
  function box(x, y, w, h, color, bevel = 0) {
    for (let i = 0; i < h; i++) {
      const d = Math.max(0, bevel - Math.min(i, h - i - 1));
      grid[y + i].fill(color, x + d, x + w - d);
    }
  }
  function shine(x, y, color) {
    box(x, y - 1, 1, 3, color);
    box(x - 1, y, 3, 1, color);
  }
  function aura(color) {
    if (!lit) return;
    box(0, 0, 32, 32, color + '0b', 10);
    box(2, 2, 28, 28, color + '1b', 8);
    box(4, 4, 24, 24, color + '2c', 7);
  }
  function consoleBase(y, dark, light) {
    box(2, y, 28, 30 - y, ink, 4);
    box(3, y + 1, 26, 28 - y, steel, 3);
    box(4, y + 5, 24, 6, dark, 2);
    box(5, y + 6, 21, 3, light, 1);
    box(3, y + 1, 26, 9, edge, 3);
    box(4, y + 1, 24, 7, silver, 3);
    box(5, y + 2, 22, 6, steel, 2);
    box(4, y + 4, 2, 1, white);
    box(26, y + 4, 2, 1, silver);
    box(8, 27, 5, 1, edge);
    box(19, 27, 5, 1, edge);
  }

  if (type === 'source') {
    const gold = lit ? '#fff59e' : '#ffc63a';
    aura('#ffad2e');
    consoleBase(16, '#72352b', '#dc7f16');
    box(6, 17, 20, 7, ink, 3);
    const y = lit ? 10 : 6;
    box(6, y, 20, 23 - y, ink, 4);
    box(7, y + 1, 18, 21 - y, '#9d421e', 3);
    box(8, y + 3, 16, 18 - y, lit ? '#ffb900' : '#ed8118', 2);
    box(10, y + 7, 3, 13 - y, '#ffad18');
    box(7, y + 1, 18, 10, '#ff9817', 3);
    box(8, y + 1, 16, 9, gold, 3);
    box(10, y + 2, 9, 1, '#fff8d1');
    box(9, y + 3, 4, 2, '#fff8d1');
    box(14, 26, 4, 2, gold);
    if (lit) {
      box(15, 2, 2, 5, gold);
      shine(7, 8, gold);
      shine(24, 7, gold);
    }
  } else if (type === 'lamp') {
    const rim = lit ? '#ffbc25' : '#bc6940';
    const glass = lit ? '#fff18b' : '#714132';
    aura('#ffc84a');
    box(13, 25, 6, 6, ink, 2);
    box(14, 27, 4, 3, edge, 1);
    box(10, 18, 12, 11, ink, 2);
    for (const y of [22, 25]) {
      box(11, y, 10, 2, edge);
      box(12, y, 7, 1, silver);
      box(13, y, 2, 2, white);
    }
    box(6, 2, 20, 19, ink, 6);
    box(9, 14, 14, 8, ink, 2);
    box(7, 3, 18, 17, rim, 5);
    box(11, 15, 10, 6, rim, 1);
    box(8, 4, 16, 15, glass, 5);
    box(12, 15, 8, 5, glass, 1);
    box(11, 6, 4, 1, lit ? '#ffffff' : '#ffb958');
    box(10, 7, 2, 3, lit ? '#ffffff' : '#ffb958');
    box(13, 15, 1, 5, lit ? '#ffbc31' : '#eb913e');
    box(18, 15, 1, 5, lit ? '#ffbc31' : '#eb913e');
    const wire = lit ? '#ffffff' : '#ffc864';
    box(11, 12, 2, 3, wire);
    box(19, 12, 2, 3, wire);
    box(12, 13, 8, 2, wire);
    box(15, 11, 2, 3, wire);
    if (lit) {
      for (const x of [1, 27]) box(x, 11, 4, 2, rim);
      for (const x of [5, 26]) {
        shine(x, 4, glass);
        shine(x, 20, glass);
      }
    }
  } else if (type === 'delay') {
    const sand = lit ? '#74fcff' : '#478ae9';
    const trim = lit ? '#57d8ff' : '#597fda';
    aura('#50cdff');
    for (const x of [5, 24]) {
      box(x, 5, 3, 22, ink);
      box(x + 1, 6, 1, 20, edge);
    }
    for (let i = 0; i < 10; i++) {
      const half = Math.min(7, i + 1);
      for (const y of [15 - i, 16 + i]) {
        box(15 - half, y, 2 * half + 2, 1, ink);
        box(16 - half, y, 2 * half, 1, trim);
        if (half > 1) box(17 - half, y, 2 * half - 2, 1, '#172958');
      }
    }
    for (let i = 0; i < (lit ? 3 : 7); i++) {
      const half = Math.min(5, i + 1);
      box(16 - half, 14 - i, 2 * half, 1, sand);
    }
    for (let i = 0; i < (lit ? 6 : 2); i++) {
      const half = Math.max(1, 6 - i);
      box(16 - half, 25 - i, 2 * half, 1, sand);
    }
    box(15, 15, 2, 3, sand);
    box(15, 19, 1, 1, white);
    for (const y of [2, 25]) {
      box(4, y, 24, 5, ink, 1);
      box(5, y + 1, 22, 3, '#33559a', 1);
      box(6, y + 1, 20, 1, trim);
      box(7, y + 1, 5, 1, white);
    }
    box(10, 8, 1, 3, white);
    box(11, 11, 1, 1, white);
    box(10, 22, 1, 2, white);
    if (lit) shine(25, 8, white);
  } else if (type === 'gate') {
    const red = lit ? '#ff8c6a' : '#ea4d4b';
    aura('#ff714e');
    consoleBase(16, '#78334c', red);
    box(7, 18, 18, 5, ink, 2);
    box(10, 20, 12, 1, edge);
    box(13, 25, 6, 3, ink, 1);
    box(14, 26, 4, 1, lit ? '#86ffe4' : '#ff5b60');
    for (let i = 0; i < 12; i++) {
      const x = 13 + (lit ? 1 : -1) * Math.floor(i * 0.7);
      box(x, 20 - i, 6, 1, ink);
      box(x + 1, 20 - i, 4, 1, edge);
      box(x + 1, 20 - i, 2, 1, silver);
      box(x + 2, 20 - i, 1, 1, white);
    }
    const x = lit ? 16 : 2;
    box(x, 2, 14, 13, ink, 4);
    box(x + 1, 3, 12, 11, '#a42d4a', 3);
    box(x + 1, 3, 11, 9, red, 3);
    box(x + 3, 4, 7, 2, lit ? '#ffd6ae' : '#ff9676', 1);
    box(x + 3, 5, 3, 2, white);
    if (lit) shine(27, 3, '#ffefaf');
  } else if (type === 'memory') {
    const violet = lit ? '#de92ff' : '#9672fd';
    aura('#be62ff');
    for (const p of [8, 13, 18, 23]) {
      box(p - 1, 2, 4, 28, ink);
      box(2, p - 1, 28, 4, ink);
      box(p, 3, 2, 26, silver);
      box(3, p, 26, 2, silver);
      box(p, 3, 1, 25, white);
      box(3, p, 25, 1, white);
    }
    box(5, 5, 22, 22, ink, 3);
    box(6, 6, 20, 20, '#493172', 2);
    box(6, 6, 20, 17, violet, 2);
    box(7, 7, 18, 17, '#29224e', 2);
    box(8, 8, 2, 2, violet);
    box(22, 21, 2, 2, '#7240bf');
    for (let i = 0; i < 14; i++) {
      const half = Math.min(7, i + 1, 14 - i);
      box(16 - half, 9 + i, half, 1, i < 7 ? violet : '#6c3ebe');
      box(16, 9 + i, half, 1, i < 7 ? '#ad4cf4' : '#8427c2');
    }
    box(12, 11, 8, 9, lit ? '#fbc7ff' : '#c08cff', 3);
    box(14, 12, 4, 7, lit ? white : '#8954ef', 1);
    box(12, 13, 3, 2, white);
    if (lit) shine(22, 10, white);
  } else if (type === 'count') {
    const teal = lit ? '#52ffda' : '#2cbda9';
    aura('#42eecf');
    box(12, 4, 8, 7, ink, 1);
    box(14, 4, 4, 7, silver);
    box(9, lit ? 4 : 2, 14, 5, ink, 1);
    box(10, lit ? 5 : 3, 12, 3, teal, 1);
    box(11, lit ? 5 : 3, 6, 1, white);
    box(1, 13, 30, 10, ink, 2);
    box(2, 14, 28, 8, silver, 1);
    box(3, 8, 26, 21, ink, 3);
    box(4, 9, 24, 19, '#145365', 2);
    box(4, 9, 24, 16, teal, 2);
    box(6, 9, 12, 1, '#bcffed');
    box(5, 11, 22, 13, ink, 1);
    for (const x of [6, 17]) {
      box(x, 12, 9, 11, steel, 1);
      const digit = lit ? '#c5fff0' : '#c4deee';
      if (x === 17 && lit) {
        box(x + 3, 13, 3, 9, digit);
        box(x + 1, 14, 3, 2, digit);
        box(x + 1, 20, 7, 2, digit);
      } else {
        box(x + 1, 13, 7, 9, digit, 1);
        box(x + 3, 15, 3, 5, steel);
      }
      box(x, 17, 9, 1, '#14213c');
    }
    box(7, 26, 4, 1, teal);
    box(21, 26, 4, 1, teal);
    if (lit) shine(26, 8, white);
  }

  // Encode full runs of like-colored pixels in a single SVG path per color.
  const paths = new Map();
  grid.forEach((row, y) => {
    for (let x = 0; x < row.length; ) {
      const color = row[x];
      let end = x + 1;
      while (end < row.length && row[end] === color) end++;
      if (color) {
        const run = 'M' + x + ' ' + y + 'h' + (end - x) + 'v1H' + x + 'z';
        paths.set(color, (paths.get(color) || '') + run);
      }
      x = end;
    }
  });
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" ' +
    'viewBox="0 0 32 32" shape-rendering="crispEdges">' +
    Array.from(paths, ([fill, d]) => `<path fill="${fill}" d="${d}"/>`).join('') +
    '</svg>';
  const url = 'data:image/svg+xml,' + encodeURIComponent(svg);
  cache.set(key, url);
  return url;
}
