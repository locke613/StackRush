'use strict';
// Integer pixel drawing primitives, shared by the map sprites and the inventory.
function paint(ctx) {
  const r = (x, y, w, h, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  };
  function l(x, y, X, Y, c, size = 1) {
    const n = Math.max(1, Math.abs(X - x), Math.abs(Y - y));
    for (let i = 0; i <= n; i++) r(x + ((X - x) * i) / n, y + ((Y - y) * i) / n, size, size, c);
  }
  function e(x, y, a, b, c) {
    for (let i = -b; i <= b; i++) {
      const dx = Math.round(a * Math.sqrt(1 - (i * i) / (b + 0.35) ** 2));
      r(x - dx, y + i, 2 * dx + 1, 1, c);
    }
  }
  function poly(p, c) {
    for (let y = Math.min(...p.map((a) => a[1])); y <= Math.max(...p.map((a) => a[1])); y++) {
      const x = [];
      p.forEach(([a, b], i) => {
        const [d, f] = p[(i + 1) % p.length];
        if (y >= Math.min(b, f) && y < Math.max(b, f)) x.push(a + ((y - b) * (d - a)) / (f - b));
      });
      x.sort((a, b) => a - b);
      for (let i = 0; i < x.length - 1; i += 2)
        r(Math.round(x[i]), y, Math.round(x[i + 1]) - Math.round(x[i]), 1, c);
    }
  }
  return { r, l, e, poly };
}
const hues = {
  redis: '#ff685c',
  spanner: '#818bff',
  custom: '#55efb9',
  mysql: '#42c8ff',
  kafka: '#bc9aff',
  etcd: '#77e3bc',
  s3: '#aacf52',
  user: '#55a5ff',
  api: '#48e3ff',
  db: '#b286ff',
  cache: '#ffb743',
  limit: '#fc678b',
  lb: '#58edba',
  queue: '#fc865b',
  cdn: '#66ceff',
};
const pictures = {};
function sprite(type, stand = false) {
  const id = type + stand;
  if (pictures[id]) return pictures[id];
  const el = document.createElement('canvas');
  el.width = stand ? 64 : 44;
  el.height = stand ? 60 : 44;
  const ctx = el.getContext('2d'),
    { r, l, e, poly } = paint(ctx),
    ink = '#0a0d26',
    h = hues[type];
  if (stand) {
    const deck = (y, c) =>
      poly(
        [
          [1, y],
          [15, y - 9],
          [48, y - 9],
          [63, y],
          [63, y + 5],
          [48, y + 14],
          [15, y + 14],
          [1, y + 5],
        ],
        c
      );
    deck(44, ink);
    deck(42, '#282948');
    r(15, 49, 33, 7, '#444b75');
    r(16, 50, 30, 5, '#30345a');
    for (let i of [4, 7, 10, 51, 54, 57]) r(i, 48 - (i < 20 ? 11 - i : i - 51) * 0.55, 2, 4, '#131733');
    deck(39, h);
    deck(37, '#121932');
    deck(36, '#7786ad');
    deck(35, '#41466d');
    poly(
      [
        [3, 37],
        [16, 29],
        [47, 29],
        [61, 37],
        [61, 40],
        [47, 48],
        [16, 48],
        [3, 40],
      ],
      '#232844'
    );
    e(32, 38, 21, 7, h + '68');
    e(32, 38, 19, 6, '#151a36');
    e(32, 38, 16, 5, '#090e23');
    r(19, 53, 9, 1, ink);
    r(36, 53, 3, 1, h);
    r(41, 53, 3, 1, h);
    r(16, 51, 31, 1, '#fff8');
    ctx.translate(10, -1);
  }
  const block = (x, y, w, b, front, top, side) => {
    r(x, y, w, b, front);
    poly(
      [
        [x, y],
        [x + 6, y - 4],
        [x + w + 6, y - 4],
        [x + w, y],
      ],
      top
    );
    poly(
      [
        [x + w, y],
        [x + w + 6, y - 4],
        [x + w + 6, y + b - 4],
        [x + w, y + b],
      ],
      side
    );
    r(x, y, w, 1, '#ffffff80');
    r(x, y, 1, b, '#ffffff42');
  };
  if (type === 'redis') {
    for (const y of [29, 20, 11]) {
      poly(
        [
          [3, y],
          [22, y - 8],
          [41, y],
          [41, y + 6],
          [22, y + 14],
          [3, y + 6],
        ],
        ink
      );
      poly(
        [
          [4, y],
          [22, y - 7],
          [40, y],
          [40, y + 5],
          [22, y + 12],
          [4, y + 5],
        ],
        '#a32936'
      );
      poly(
        [
          [4, y],
          [22, y + 7],
          [22, y + 12],
          [4, y + 5],
        ],
        '#ef3938'
      );
      poly(
        [
          [4, y],
          [22, y - 7],
          [40, y],
          [22, y + 8],
        ],
        '#ff6651'
      );
      l(5, y, 21, y + 7, '#ffb080');
      l(23, y + 7, 39, y, '#ff9e6c');
    }
    e(15, 11, 4, 2, '#fff3cf');
    poly(
      [
        [22, 6],
        [27, 8],
        [21, 10],
        [16, 8],
      ],
      '#fff3cf'
    );
    poly(
      [
        [23, 11],
        [32, 10],
        [27, 14],
      ],
      '#802637'
    );
    r(21, 14, 4, 2, '#fff3cf');
  } else if (type === 'custom') {
    for (const x of [12, 18, 24, 30]) {
      r(x, 3, 3, 38, '#65ab9e');
      r(3, x, 38, 3, '#65ab9e');
    }
    r(7, 7, 30, 30, ink);
    r(9, 9, 26, 26, '#42e0b2');
    r(10, 10, 24, 3, '#beffe5');
    r(12, 13, 20, 19, '#174459');
    for (const i of [-1, 1]) {
      l(22+i*4,18,22+i*8,22,'#83ffcf',2);
      l(22+i*8,22,22+i*4,26,'#83ffcf',2);
    }
    l(23,17,20,28,'#faffdb',2);
  } else if (type === 'spanner') {
    // A triangular network of three miniature databases.
    for (const [x, y, x2, y2] of [
      [10, 29, 22, 10],
      [22, 10, 34, 29],
      [10, 30, 34, 30],
    ]) {
      l(x - 1, y - 1, x2 - 1, y2 - 1, ink, 4);
      l(x, y, x2, y2, '#85f8ff', 2);
    }
    for (const [x, y] of [
      [10, 28],
      [34, 28],
      [22, 10],
    ]) {
      for (const dy of [7, 2, -3]) {
        e(x, y + dy, 9, 5, ink);
        r(x - 9, y + dy - 3, 19, 4, ink);
        e(x, y + dy, 8, 4, '#3944ad');
        r(x - 8, y + dy - 3, 17, 4, '#505aea');
        r(x - 6, y + dy - 2, 3, 4, '#93a2ff');
        e(x, y + dy - 3, 8, 3, '#b3d9ff');
        e(x, y + dy - 3, 6, 2, '#708aff');
        r(x + 4, y + dy + 1, 2, 2, '#81ffcd');
      }
    }
    r(20, 24, 6, 6, ink);
    r(21, 25, 4, 4, '#ffcc65');
    r(22, 25, 2, 2, 'white');
  } else if (type === 'mysql') {
    for (let y of [33, 22, 11]) {
      e(22, y, 16, 7, ink);
      r(6, y - 5, 33, 6, ink);
      e(22, y - 5, 16, 6, ink);
      e(22, y, 15, 6, '#175893');
      r(7, y - 4, 31, 5, '#197bb6');
      e(22, y - 2, 15, 6, '#309fcb');
      r(10, y - 4, 3, 6, '#6adeeb');
      r(14, y - 3, 2, 6, '#abeff8');
      r(32, y - 4, 4, 6, '#1976a9');
      e(22, y - 5, 15, 6, '#97f6ff');
      e(22, y - 5, 13, 4, '#54c7ef');
    }
    block(21, 26, 15, 11, '#de8018', '#ffd878', '#925124');
    r(22, 27, 13, 8, '#ffb943');
    r(24, 28, 9, 2, '#fff1b5');
    r(24, 32, 5, 2, '#fff1b5');
    r(31, 32, 2, 2, '#fff1b5');
  } else if (type === 's3') {
    poly(
      [
        [4, 9],
        [40, 9],
        [35, 37],
        [29, 41],
        [14, 41],
        [9, 37],
      ],
      ink
    );
    poly(
      [
        [5, 9],
        [39, 9],
        [34, 36],
        [28, 40],
        [15, 40],
        [10, 36],
      ],
      '#608e32'
    );
    poly(
      [
        [6, 10],
        [33, 10],
        [30, 36],
        [25, 39],
        [15, 39],
        [10, 35],
      ],
      '#87b538'
    );
    l(10, 13, 13, 34, '#bce655', 3);
    r(18, 15, 6, 23, '#a7d447');
    e(22, 11, 18, 8, '#517628');
    e(22, 9, 18, 7, '#dafb86');
    e(22, 9, 15, 5, '#476e27');
    e(22, 11, 12, 3, '#74aa34');
    l(6, 16, 10, 27, '#e5f6bc', 2);
    l(10, 27, 16, 31, '#e5f6bc', 2);
    l(16, 31, 27, 31, '#e5f6bc', 2);
    l(27, 31, 34, 26, '#e5f6bc', 2);
    l(34, 26, 37, 16, '#e5f6bc', 2);
  } else if (type === 'kafka') {
    for (const [x, y] of [
      [13, 7],
      [13, 36],
      [33, 12],
      [33, 31],
    ]) {
      l(13, 21, x, y, '#7959df', 5);
      l(14, 22, x, y, '#d2afff', 2);
      e(x, y, 7, 7, ink);
      e(x, y, 6, 6, '#9970ee');
      e(x, y - 1, 5, 5, '#dfcaff');
      e(x, y, 3, 3, '#493488');
    }
    e(13, 22, 9, 9, ink);
    e(13, 22, 8, 8, '#7645d4');
    e(13, 21, 7, 7, '#bb90ff');
    e(13, 22, 4, 4, '#3b2676');
    r(10, 15, 6, 2, '#f2e0ff');
  } else if (type === 'etcd') {
    l(10, 29, 22, 9, '#5bd9d4', 3);
    l(22, 9, 33, 29, '#5bd9d4', 3);
    r(11, 31, 23, 3, '#59c6da');
    for (const [x, y] of [
      [12, 9],
      [1, 29],
      [23, 29],
    ]) {
      block(x - 1, y - 1, 15, 13, ink, ink, ink);
      block(x, y, 13, 11, '#34b28c', '#a8ffcb', '#166a74');
      r(x + 2, y + 3, 9, 5, '#17536b');
      r(x + 3, y + 4, 3, 2, '#c1ffb4');
      r(x + 8, y + 4, 2, 2, '#51d9a4');
    }
  } else if (type === 'api') {
    for (let i = 0; i < 3; i++) {
      let y = 31 - i * 11;
      block(5, y - 1, 28, 11, ink, ink, ink);
      block(6, y, 26, 9, '#4585cb', '#98f3ff', '#235196');
      r(7, y + 2, 24, 6, '#143465');
      r(8, y + 2, 22, 1, ink);
      r(9, y + 4, 3, 2, '#64ffca');
      r(14, y + 4, 2, 2, h);
      for (let j = 0; j < 4; j++) r(21 + j * 2, y + 4, 1, 3, '#659ddb');
      l(33, y + 1, 36, y - 1, '#5cb3f4');
      r(7, y, 24, 1, '#bcffff');
    }
    r(13, 6, 18, 1, '#e0ffff');
    r(8, 8, 22, 1, '#90e5ff');
  } else if (type === 'db') {
    for (let y of [34, 23, 12]) {
      e(22, y, 16, 7, ink);
      r(6, y - 5, 33, 6, ink);
      e(22, y - 5, 16, 6, ink);
      e(22, y, 15, 6, '#6635b3');
      r(7, y - 4, 31, 5, '#8752d6');
      e(22, y - 2, 15, 6, '#a466f7');
      for (let [x, c, w] of [
        [8, '#8253bd', 2],
        [11, '#edbbff', 3],
        [15, '#d193ff', 3],
        [30, '#8343de', 5],
        [35, '#6934b4', 2],
      ]) {
        r(x, y - 3, w, 7 - Math.floor(Math.abs(x - 22) / 4), c);
      }
      e(22, y - 5, 15, 6, '#d9adff');
      e(22, y - 6, 14, 5, '#b47aff');
      r(24, y + 1, 3, 2, '#ffefff');
      r(29, y, 2, 2, '#66389c');
    }
    e(22, 6, 10, 3, '#9f5cff');
    r(12, 5, 5, 1, '#ddaaff');
    r(16, 4, 9, 1, '#ddaaff');
  } else if (type === 'cache') {
    for (let i = 0; i < 5; i++) {
      for (let x of [2, 36]) {
        r(x, 10 + 5 * i, 6, 3, '#ba5817');
        r(x, 10 + 5 * i, 6, 2, '#ffca53');
      }
      for (let y of [2, 36]) {
        r(10 + 5 * i, y, 3, 6, '#cb6713');
        r(10 + 5 * i, y, 2, 6, '#ffe076');
      }
    }
    r(6, 6, 31, 32, ink);
    r(7, 7, 29, 30, '#b3561b');
    r(7, 7, 29, 27, '#ffab32');
    r(8, 7, 27, 2, '#fff195');
    r(7, 9, 2, 22, '#ffe067');
    r(10, 10, 23, 22, '#fff17d');
    r(10, 10, 23, 21, '#a44912');
    r(11, 12, 21, 19, '#e97717');
    r(12, 13, 19, 16, '#f88c1b');
    for (let y of [2, 0])
      poly(
        [
          [24, 10 + y],
          [14, 22 + y],
          [20, 22 + y],
          [18, 30 + y],
          [30, 17 + y],
          [24, 17 + y],
          [27, 10 + y],
        ],
        y ? '#c96306' : '#fffab3'
      );
  } else if (type === 'user') {
    function person(x, y, base, light, hair) {
      r(x - 7, y + 5, 15, 8, ink);
      r(x - 9, y + 7, 19, 5, ink);
      r(x - 7, y + 6, 15, 5, base);
      r(x - 5, y + 5, 11, 7, light);
      r(x - 5, y + 9, 11, 3, base);
      r(x - 2, y + 5, 5, 2, '#f09d68');
      r(x - 7, y - 7, 15, 11, ink);
      r(x - 5, y - 10, 11, 16, ink);
      r(x - 5, y - 4, 11, 8, '#ed9d64');
      r(x - 4, y - 3, 9, 7, '#ffcf91');
      r(x - 3, y + 4, 7, 1, '#ffbb78');
      r(x - 6, y - 7, 13, 5, hair);
      r(x - 4, y - 9, 8, 4, hair);
      r(x - 6, y - 3, 2, 4, hair);
      r(x + 4, y - 4, 2, 4, hair);
      r(x - 3, y - 7, 5, 1, '#ffffff4a');
      r(x - 4, y - 3, 4, 2, hair);
      r(x - 3, y, 2, 2, ink);
      r(x + 2, y, 2, 2, ink);
    }
    person(9, 19, '#7a57cf', '#ae8aff', '#573587');
    person(35, 19, '#299697', '#59f2d7', '#b04b33');
    person(22, 27, '#3378dd', '#65beff', '#30365a');
  } else if (type === 'lb') {
    for (let x of [7, 22, 37]) {
      l(x, 29, x, 21, '#259476', 3);
      l(x, 21, 22, 21, '#79ffcf', 3);
      r(x - 6, 28, 13, 11, '#229b83');
      r(x - 5, 28, 11, 8, '#69ebba');
      r(x - 4, 29, 9, 2, '#ceffdc');
      r(x - 2, 32, 5, 3, '#228678');
    }
    r(21, 12, 4, 12, h);
    block(13, 6, 15, 11, '#51dba9', '#c3ffed', '#238e83');
    r(16, 9, 9, 4, '#11666b');
  } else if (type === 'limit') {
    for (let i of [0, 3, 6]) {
      poly(
        [
          [22, 2 + i],
          [39 - i, 8 + i],
          [37 - i, 27],
          [33 - i, 34 - i / 2],
          [22, 42 - i],
          [11 + i, 34 - i / 2],
          [7 + i, 27],
          [5 + i, 8 + i],
        ],
        ['#b43b68', '#ff94ae', '#e04166'][i / 3]
      );
    }
    r(13, 17, 18, 6, '#fff7d2');
    r(13, 23, 18, 1, '#a33855');
  } else if (type === 'queue') {
    for (let i = 0; i < 3; i++) {
      const x = 12 - i * 5,
        y = 5 + i * 7;
      r(x - 1, y - 1, 28, 21, ink);
      r(x, y, 26, 19, ['#fa703e', '#ff9851', '#ffbc6e'][i]);
      l(x, y, x + 12, y + 10, '#c95a30', 2);
      l(x + 24, y, x + 12, y + 10, '#c95a30', 2);
      l(x, y, x + 12, y + 9, '#fff1b5', 2);
      l(x + 24, y, x + 12, y + 9, '#fff1b5', 2);
    }
  } else if (type === 'cdn') {
    e(22, 21, 18, 18, '#3968ca');
    e(21, 20, 16, 16, '#48b5ed');
    for (let i = -16; i < 17; i++) {
      const x = Math.round(9 * Math.sqrt(1 - (i * i) / 270));
      r(22 + x, 21 + i, 2, 1, '#98faff');
      r(22 - x, 21 + i, 2, 1, '#a9ffff');
    }
    for (let i of [-8, 0, 8]) r(5 + Math.abs(i) * 0.25, 20 + i, 35 - Math.abs(i) * 0.5, 2, '#b3faff');
    l(1, 34, 39, 10, '#b8dfff', 2);
    r(36, 7, 6, 6, 'white');
  }
  return (pictures[id] = el.toDataURL());
}
function space(el) {
  const W = (el.width = Math.round(el.clientWidth / 2.35)),
    H = (el.height = Math.round(el.clientHeight / 2.35));
  if (!W || !H) return;
  const c = el.getContext('2d'),
    { r, l, e } = paint(c);
  let seed = 71;
  const rand = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const sky = c.createLinearGradient(0, 0, 0, H);
  ['#0c1026', '#111531', '#14193b', '#242156', '#493376'].forEach((v, i) => sky.addColorStop(i / 4, v));
  r(0, 0, W, H, sky);
  const glow = (x, y, b, col) => {
    const g = c.createRadialGradient(x, y, 0, x, y, b);
    g.addColorStop(0, col);
    g.addColorStop(1, 'transparent');
    r(0, 0, W, H, g);
  };
  glow(0.14 * W, 0.76 * H, H * 0.63, '#18368299');
  glow(0.92 * W, 0.42 * H, 0.54 * H, '#49237475');
  for (let i = 0; i < (W * H) / 227; i++) {
    const x = Math.floor(rand() * W),
      y = Math.floor(rand() * H);
    const color = ['#768dcb', '#847ed6', '#5664a2', '#484c81', '#c4d7ff', '#4d528d'][
      Math.floor(rand() * 6)
    ];
    r(x, y, 1, 1, color);
    if (rand() < 0.046) {
      r(x - 1, y, 3, 1, color);
      r(x, y - 2, 1, 5, color);
      r(x, y, 1, 1, '#fff3ce');
    }
  }
  function planet(x, y, R, ring) {
    x = Math.round(x);
    y = Math.round(y);
    glow(x, y, R * 2.8, ring ? '#b351bd48' : '#2640ac59');
    const colors = ring
      ? ['#ffc497', '#fa918f', '#e8759b', '#bb579d', '#9145a1', '#5a338b', '#39256c']
      : ['#6a9ef6', '#5681e0', '#4263c3', '#4150af', '#32348a', '#272667', '#201c4e'];
    for (let i = -R; i <= R; i++)
      for (let j = -R; j <= R; j++) {
        let d = Math.hypot(i, j);
        if (d > R + 0.1) continue;
        let shade = 0.55 + ((i * 0.54 + j * 0.75) / R) * 0.57;
        const band = Math.floor(((j + i * 0.31 + ((i * i) / R) * 0.12) / R) * 9);
        shade += Math.sin(band * 16) * 0.095;
        if (d > R - 1) shade -= 0.19;
        if (Math.hypot(i + R * 0.45, j + R * 0.31) > R * 1.12) shade += 0.22;
        r(x + i, y + j, 1, 1, colors[Math.max(0, Math.min(6, Math.floor(shade * 6)))]);
      }
    if (ring)
      for (let i = -R * 2; i < R * 2; i++)
        for (let j = -R * 1.4; j < R * 1.4; j++) {
          let t = Math.round(j) + i * 0.36,
            rad = Math.hypot(i, t * 4.6) / R;
          if (t < 0 && Math.hypot(i, Math.round(j)) < R) continue;
          if (rad > 1.23 && rad < 1.9)
            r(
              x + i,
              y + Math.round(j),
              1,
              1,
              rad > 1.78
                ? '#9e62c8'
                : rad > 1.65
                ? '#f1a8cb'
                : rad > 1.4
                ? '#dda0eb'
                : rad > 1.33
                ? '#9858aa'
                : '#673694'
            );
        }
  }
  planet(W * 0.891, H * 0.185, Math.max(11, Math.round(Math.min(W * 0.044, H * 0.089))), true);
  planet(W * 0.081, H * 0.745, Math.round(Math.min(W * 0.021, H * 0.045)), false);
  for (let k = 0; k < 4; k++) {
    let walk = 0;
    const peaks = Array.from({ length: 20 }, () => [rand() * W, rand() * H * 0.145]);
    for (let x = 0; x < W; x++) {
      walk = walk * 0.83 + rand() * 2.8 - 1.4;
      const hill = Math.max(...peaks.map(([a, b]) => b - Math.abs(x - a) * 0.67), 0);
      const y = Math.floor(
        H * (0.91 + k * 0.043 - 0.125 * Math.pow(Math.abs((2 * x) / W - 1), 3)) - hill * 0.64 + walk
      );
      r(x, y, 1, H - y, ['#493d88', '#302d68', '#1c204c', '#101532'][k]);
      r(x, y, 1, 1 + rand() * 3, ['#645198', '#423880', '#28295e', '#161b3b'][k]);
      if (k === 3 && rand() < 0.25) {
        const ht = Math.round(rand() * 9);
        for (let j = 1; j < ht; j++)
          r(x - Math.floor(j * 0.23), y - ht + j, 1 + 2 * Math.floor(j * 0.23), 2, '#101532');
      }
    }
  }
}
