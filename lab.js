'use strict';
const esc = (value) => String(value).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const pct = (value) => metric(value * 100) + '%';
const card = (label, value, hint = '') =>
  `<div class="stat"><small>${label}</small><strong>${value}</strong><small>${hint}</small></div>`;
const rectBar = (value, color) =>
  `<div class="track"><div style="background:${color};width:${Math.min(
    100,
    Math.max(0, value * 100)
  )}%"></div></div>`;
const loadColor = (value) => (value > 0.95 ? '#ff7188' : value > 0.75 ? 'var(--gold)' : 'var(--mint)');
const tableHTML = (head, rows) =>
  `<div class="table-wrap"><table><thead><tr>${head
    .map((h) => '<th>' + h + '</th>')
    .join('')}</tr></thead><tbody>${rows
    .map((cells) => '<tr>' + cells.map((x) => '<td>' + x + '</td>').join('') + '</tr>')
    .join('')}</tbody></table></div>`;
function nodeDialog(n) {
  lab(report.stats[n.id]?.hotspot ? 'machines' : n.id ? 'edit' : 'summary', n.id || undefined);
}
$('dashboard').onclick = () => lab('summary');
$('code').onclick = () => lab('edit');
function lab(tab, id, hotKey) {
  const d = datasets[levelId],
    draft = structuredClone(graph);
  const dbs = draft.nodes.filter((n) => isSql(n.type));
  let n = draft.nodes.find((t) => t.id === id) || dbs[0] || draft.nodes[1];
  let db = isSql(n?.type) ? n : dbs[0],
    waveChoice = -1,
    filter = hotKey ?? '',
    order = 'rps',
    part = -1,
    page = 0,
    version = 0;
  let live, before, failed, compareResult;
  const dirty = () => JSON.stringify(draft) !== JSON.stringify(graph);
  openDialog(
    icon('code', 22) + ' 工程工作台',
    `
   <div class="labbar"><div class="tabs" id="tabs"></div>
   <select id="profile" aria-label="预览流量"><option value="-1">当前流量 · ${fmt(
     report.rps
   )} RPS</option>
   ${level.waves
     .map((w, i) => `<option value="${i}">${w[0]} · ${fmt(w[1])} RPS</option>`)
     .join('')}</select></div>
   <div id="pane"></div>
   <div class="labfoot"><span id="feedback" role="status"></span>${action(
     'benchmark',
     '对照压测'
   )}${action('deploy', '部署改动', true)}</div>`
  );
  $('modal').classList.add('lab');
  $('profile').onchange = () => {
    waveChoice = +$('profile').value;
    render();
  };
  const wave = () => (waveChoice === -1 ? currentSample() : level.waves[waveChoice]);
  const selected = () => (waveChoice === -1 ? waveId : waveChoice);
  function updatePreview() {
    failed = '';
    try {
      try {
        before = simulate(graph, wave(), selected());
      } catch {
        before = { success: 0, p95: 999, writeSuccess: 0, block: 0 };
      }
      live = simulate(draft, wave(), selected());
    } catch (e) {
      failed = e.message;
      live = null;
    }
    $('feedback').textContent =
      failed || (dirty() ? '草稿 · 关闭后放弃未部署的改动' : '当前部署 · 模拟已暂停');
    $('feedback').className = failed ? 'red' : dirty() ? 'yellow' : '';
    $('deploy').disabled = !!failed || !dirty();
    $('benchmark').disabled = !!failed;
  }
  function tabs() {
    $('tabs').innerHTML = [
      ['summary', '运行概览'],
      ...(db ? [['machines', '机器']] : []),
      ['data', '数据样本'],
      ['edit', '组件代码'],
      ['schema', '表结构'],
      ['result', '压测结果'],
      ['logs', '后台日志'],
    ]
      .map(
        ([key, title]) =>
          `<button data-tab="${key}" class="${tab === key ? 'on' : ''}" ${
            (key === 'schema' && !db) || (key === 'edit' && !n) ? 'disabled' : ''
          }>${title}</button>`
      )
      .join('');
    document.querySelectorAll('[data-tab]').forEach(
      (b) =>
        (b.onclick = () => {
          tab = b.dataset.tab;
          if (tab === 'schema') n = db;
          render();
        })
    );
  }
  function shards(s) {
    if (!s) return '<p>画布中没有数据库。</p>';
    return `<div class="row shardtitle"><b>分区负载 · ${s.shards.length} 个</b><small>读扇出 ×${
      s.fanout
    } · 容量 ${fmt(s.capacity)}</small></div>
    <div class="shardlist">${s.shards
      .map(
        (h, i) =>
          `<button class="shard" data-part="${i}" title="查看分区样本"><code>P${pad(i)}</code>${rectBar(
            h.load,
            loadColor(h.load)
          )}<strong style="color:${loadColor(h.load)}">${pct(h.load)}</strong><small>${
            h.rows
          } 行 · ${fmt(h.reads)} 读 / ${fmt(h.writes)} 写</small></button>`
      )
      .join('')}</div>`;
  }
  function plans(s) {
    if (!s) return '';
    const a = s.schema;
    const plan = a.covering && !s.projected ? 'Index Scan' : a.plan;
    return `<div class="query"><small>查询路径 · ${esc(d.table)}</small><code>SELECT ${
      s.projected ? d.payload : '*'
    } FROM ${d.table} WHERE ${d.key} = ?</code>
     <b>${plan}${s.projected && s.full ? ' · 部分请求取整行' : ''} ${
      a.index ? ' · ' + esc(a.index.name) : ' · 全表扫描'
    }</b>
     <small>行宽 ${a.bytes} B　索引 ${a.indexBytes} B / 行　写入开销 ${metric(a.write)}×</small>
     <div>${
       s.fanout > 1
         ? '查询缺少分区键，每次读取都会广播。'
         : !a.index
         ? '查询列缺少前导索引，读取成本较高。'
         : s.load > 0.9
         ? '最忙分区接近饱和，检查写入分布和批量大小。'
         : '可定向路由，检查索引维护对写入的影响。'
     }</div></div>`;
  }
  function connectBars() {
    document.querySelectorAll('[data-part]').forEach(
      (b) =>
        (b.onclick = () => {
          part = +b.dataset.part;
          filter = '';
          page = 0;
          tab = 'data';
          render();
        })
    );
  }
  function summary() {
    const s = live.stats[db?.id],
      tot = live.rps;
    $('pane').innerHTML = `<div class="labmetrics">${card(
      '成功率',
      metric(live.success) + '%',
      '正常流量'
    )}${card('P95 延迟', live.p95 + ' ms', '成功请求')}${card(
      '写入成功率',
      metric(live.writeSuccess) + '%',
      fmt(live.writeRps) + ' 次 / 秒'
    )}${card('存储传输', metric(live.bytes / 1024) + ' KB/s', '读取与写入')}</div>
    <div class="labcols"><section class="panel">
    <b>请求分布</b><div class="mix">${[
      [live.readRps, '#54daff'],
      [live.writeRps, '#ae8afa'],
      [live.botRps, '#ff8292'],
    ]
      .map(([x, c]) => `<div style="background:${c};width:${(100 * x) / tot}%"></div>`)
      .join('')}</div>
    <div class="legend"><span class="blue">读取 ${fmt(
      live.readRps
    )}</span><span style="color:var(--purple)">写入 ${fmt(
      live.writeRps
    )}</span><span class="red">异常 ${fmt(live.botRps)}</span></div>
    <div class="nodegrid"><small>组件</small><small>流入 / 秒</small><small>负载</small><small>丢弃 / 秒</small>
    ${draft.nodes
      .slice(1)
      .map((node) => {
        const a = live.stats[node.id];
        return `<button data-node="${node.id}"><img src="${sprite(node.type)}">${parts[node.type][0]} #${
          node.id
        }</button><span>${fmt(a.rps)}</span><span style="color:${loadColor(a.load)}">${pct(
          a.load
        )}</span><span>${fmt(a.dropped)}</span>`;
      })
      .join('')}</div>
    <div class="notes">缓存键冲突 ${metric(live.collision)} 次/s　过期读 ${metric(
      live.stale
    )} 次/s<br>异常拦截 ${
      live.botRps ? metric(live.block) + '%' : '—'
    }　点击组件名称修改实现</div></section>
    <section class="panel">${dbPicker()}${
      s
        ? shards(s) + plans(s) + serviceStats(db, s)
        : draft.nodes.map((t) => serviceStats(t, live.stats[t.id])).join('') || '<p>暂无存储指标</p>'
    }</section></div>`;
    connectBars();
    bindPicker();
    document.querySelectorAll('[data-node]').forEach(
      (b) =>
        (b.onclick = () => {
          n = draft.nodes.find((t) => t.id === +b.dataset.node);
          if (isSql(n.type)) db = n;
          tab = 'edit';
          render();
        })
    );
  }
  function dbPicker() {
    if (dbs.length <= 1) return '';
    return (
      '<select id="dbPicker" aria-label="选择数据库">' +
      dbs
        .map(
          (a) =>
            `<option value="${a.id}" ${a === db ? 'selected' : ''}>${parts[a.type][0]} #${a.id}</option>`
        )
        .join('') +
      '</select>'
    );
  }
  function bindPicker() {
    if ($('dbPicker'))
      $('dbPicker').onchange = () => {
        db = dbs.find((t) => t.id === +$('dbPicker').value);
        part = -1;
        page = 0;
        render();
      };
  }
  function data() {
    const s = live.stats[db?.id];
    if (!s || part >= s.shards.length) part = -1;
    $('pane').innerHTML = `<div class="tabletools"><b>${d.table} · ${
      d.rows.length
    } 行</b>${dbPicker()}<input type="search" id="search" placeholder="筛选字段值" aria-label="筛选字段值">
    <select id="part" aria-label="分区"><option value="-1">全部分区</option>${
      s ? s.shards.map((_, i) => `<option value="${i}">P${pad(i)}</option>`).join('') : ''
    }</select>
    <select id="sort" aria-label="排序"><option value="rps">流量降序</option><option value="id">ID 升序</option><option value="tenant_id">租户排序</option></select></div>
    <div id="records"></div><div id="trace"></div><div class="row pages"><small>点 RPS 查看请求路径 · 含异常流量</small><button id="prev">上一页</button><span id="number"></span><button id="nextPage">下一页</button></div>`;
    bindPicker();
    function refresh() {
      const ids = d.rows
        .map((_, i) => i)
        .filter(
          (i) =>
            (part === -1 || s.locations[i] === part) &&
            Object.values(d.rows[i]).some((x) => String(x).toLowerCase().includes(filter.toLowerCase()))
        )
        .sort((a, b) =>
          order === 'rps' ? live.rowTraffic[b] - live.rowTraffic[a] : d.rows[a][order] - d.rows[b][order]
        );
      const count = Math.max(1, Math.ceil(ids.length / 9));
      page = Math.min(page, count - 1);
      $('prev').disabled = page === 0;
      $('nextPage').disabled = page === count - 1;
      $('number').textContent = page + 1 + ' / ' + count + ' · ' + ids.length + ' 条';
      $('records').innerHTML = tableHTML(
        [
          'RPS',
          '分区',
          ...d.fields.map((k) => {
            const col = s?.schema.columns.find((c) => c.key === k);
            return (
              k +
              '<small>' +
              (col ? col.type.toUpperCase() + (col.primary ? ' · PK' : '') : typeof d.rows[0][k]) +
              '</small>'
            );
          }),
        ],
        ids
          .slice(page * 9, page * 9 + 9)
          .map((i) => [
            '<button class="blue" data-trace="' + i + '">' + metric(live.rowTraffic[i]) + ' ↗</button>',
            s ? 'P' + pad(s.locations[i]) : '—',
            ...d.fields.map((k) => esc(d.rows[i][k])),
          ])
      );
      $('trace').innerHTML = '';
      document.querySelectorAll('[data-trace]').forEach(
        (b) =>
          (b.onclick = () => {
            const i = +b.dataset.trace;
            const tr = simulate(draft, wave(), selected(), i).trace;
            $('trace').innerHTML =
              '<div class="row"><b>请求路径 · ' +
              esc(d.rows[i][d.key]) +
              '</b><button id="hideTrace">收起</button></div>' +
              tableHTML(
                ['类型', '来源速率', '组件', '请求 / 秒', '累计 ms', '处理结果'],
                tr.map((t) => [
                  { read: '读取', write: '写入', bot: '异常' }[t.kind],
                  t.rate,
                  parts[draft.nodes.find((c) => c.id === t.node).type][0] + ' #' + t.node,
                  metric(t.count),
                  metric(t.ms),
                  esc(t.detail),
                ])
              );
            $('hideTrace').onclick = () => ($('trace').innerHTML = '');
            $('trace').scrollIntoView({ block: 'center' });
          })
      );
    }
    $('part').value = part;
    $('sort').value = order;
    $('search').value = filter;
    $('search').oninput =
      $('part').onchange =
      $('sort').onchange =
        () => {
          part = +$('part').value;
          filter = $('search').value;
          order = $('sort').value;
          page = 0;
          refresh();
        };
    $('prev').onclick = () => {
      page--;
      refresh();
    };
    $('nextPage').onclick = () => {
      page++;
      refresh();
    };
    refresh();
  }
  function controls(node) {
    const settings = serviceOptions[node.type];
    if (!settings) return '';
    return (
      '<div class="service-options">' +
      settings
        .map(
          ([key, label, options, def]) =>
            '<label>' +
            label +
            ' <select data-setting="' +
            key +
            '">' +
            options
              .filter((v) => key !== 'failed' || v <= node.members)
              .map(
                (v) => '<option ' + (v === (node[key] ?? def) ? 'selected' : '') + '>' + v + '</option>'
              )
              .join('') +
            '</select></label>'
        )
        .join('') +
      '</div>'
    );
  }
  function serviceStats(node, s) {
    if (!node || !s) return '';
    const info = (title, detail) =>
      '<div class="query service-stats"><b>' + title + '</b><small>' + detail + '</small></div>';
    switch (node.type) {
      case 'redis':
        return info(
          node.eviction + ' · ' + s.resident + ' / ' + node.entries + ' 键驻留',
          s.excluded + ' 个键未驻留 · 命中 ' + pct(s.hit)
        );
      case 'cdn':
        return info(
          (node.regions || 1) + ' 个边缘区域 · 命中 ' + pct(s.hit),
          '更多区域缩短网络路径，但分散热点流量。'
        );
      case 'etcd':
        return info(
          '在线 ' + s.online + ' / ' + node.members + ' · 多数派需要 ' + s.quorum + ' 个成员',
          (s.online >= s.quorum ? '可提交' : '无法提交') +
            ' · 拒绝 ' +
            fmt(s.denied) +
            ' 次/s · 本地读 ' +
            fmt(s.localReads) +
            ' 次/s · 旧读 ' +
            metric(s.stale) +
            ' 次/s'
        );
      case 'mysql':
        return info(
          'InnoDB · 缓冲池覆盖 ' + pct(s.poolHit),
          '工作集 ' + s.pages + ' 页 · 二级索引计入主键存储成本。'
        );
      case 'kafka':
        return (
          info(
            '写入 ' + fmt(s.writes) + ' 条/s · acks = ' + node.acks,
            '平均批次 ' +
              metric(s.batchTotal / Math.max(1, s.writes - s.dropped)) +
              ' 条 · 读取旁路 ' +
              fmt(s.reads) +
              ' 次/s' +
              (node.acks === '1' ? '<br>首领确认后即返回，副本同步风险未计入成功率。' : '')
          ) + lanes(s.stream.map((v, i) => ['P' + pad(i), v / s.perPartition]))
        );
      case 's3':
        return (
          info(
            s.objects + ' 个对象键 · ' + s.buckets.length + ' 个活跃前缀',
            '冲突 ' +
              metric(s.conflicts) +
              ' 次/s' +
              (draft.edges.some(([a]) => a === node.id) ? ' · etcd 目录已连接' : '')
          ) + lanes(s.buckets.map((b) => [b.key || '根目录', b.load]))
        );
      default:
        return '';
    }
  }
  function lanes(list) {
    return (
      '<div class="lanes">' +
      list
        .map(
          ([key, value]) =>
            '<div><code>' +
            esc(key) +
            '</code>' +
            rectBar(value, loadColor(value)) +
            '<span>' +
            pct(value) +
            '</span></div>'
        )
        .join('') +
      '</div>'
    );
  }
  function edit() {
    const sql = tab === 'schema',
      isDB = isSql(n.type),
      prop = sql ? 'sql' : 'code';
    const presets = sql
      ? ['初始表', '查询索引', '覆盖索引']
      : isDB
      ? ['租户分区', '业务键哈希', '单分区热点']
      : ['默认实现', '示例实现'];
    const choices = sql ? dbs : draft.nodes.slice(1);
    $('pane').innerHTML = `<div class="labcols codecols"><section>
     <div class="editorbar"><img src="${sprite(
       n.type
     )}"><select id="component" aria-label="选择组件">${choices
      .map(
        (t) =>
          `<option value="${t.id}" ${n === t ? 'selected' : ''}>${parts[t.type][0]} #${t.id}</option>`
      )
      .join('')}</select>
     <b>${sql ? 'SQL DDL' : hooks[n.type][0]}</b>
     ${
       isDB
         ? '<label>分区数 <select id="shards">' +
           Array.from(
             { length: 16 },
             (_, i) => '<option ' + (n.shards === i + 1 ? 'selected' : '') + '>' + (i + 1) + '</option>'
           ).join('') +
           '</select></label>'
         : ''
     }</div>
     ${controls(n)}<div class="presets">${
      sql
        ? ''
        : '<select id="hookLanguage" aria-label="策略语言">' +
          selectOpts(Object.entries(langNames), n.language || 'js') +
          '</select>'
    }${presets.map((p, i) => `<button data-preset="${i}">${p}</button>`).join('')}</div>
     <textarea id="editor" aria-label="${
       sql ? 'SQL 表结构' : '组件代码'
     }" spellcheck="false" autocomplete="off"></textarea>
     <div class="notes">${
       sql
         ? '保留业务列和一个行内 PRIMARY KEY。支持 SMALLINT、INT、BIGINT、TEXT、CHAR(n)、VARCHAR(n) 和多列 CREATE INDEX。'
         : hooks[n.type][2]
     }</div>
     ${
       sql
         ? ''
         : `<details><summary>输入字段与语法</summary><p>req.${d.fields.join('、req.')}${
             isDB
               ? ' · shards'
               : '、req.rate、req.write · rps、wave、writes、event、targets' +
                 (n.type === 's3' ? '、prefixes' : '')
           }<br>三种语言均使用受限策略表达式，支持局部变量、if / else、return、三元、逻辑与位运算、hash、min、max、abs、floor、ceil、round。无循环和外部调用。切换语言会载入对应草稿或默认实现。</p></details>`
     }
     <div class="editlinks">${
       isDB
         ? `<button id="switch">${sql ? '编辑分区函数' : '编辑表结构'}</button>`
         : '<button id="wire">连接下游</button>'
     }<button id="removeNode">移除组件</button></div>
    </section><section class="panel" id="inspect"></section></div>`;
    $('component').onchange = () => {
      n = draft.nodes.find((t) => t.id === +$('component').value);
      if (isSql(n.type)) db = n;
      render();
    };
    if (!sql)
      $('hookLanguage').onchange = () => {
        n.drafts = { ...n.drafts, [n.language || 'js']: n.code };
        n.language = $('hookLanguage').value;
        n.code = n.drafts[n.language] ?? policyExample(template(n.type, d), n.language);
        compareResult = null;
        render();
      };
    $('editor').value = n[prop];
    function inspect() {
      if (failed) {
        $('inspect').innerHTML = '<b class="red">草稿校验失败</b><p>' + esc(failed) + '</p>';
        return;
      }
      const s = live.stats[n.id];
      $(
        'inspect'
      ).innerHTML = `<b>即时试算</b><div class="diff"><small>指标</small><small>当前部署</small><small>草稿</small>
     ${[
       ['成功率', 'success', '%'],
       ['P95 延迟', 'p95', ' ms'],
       ['写入成功率', 'writeSuccess', '%'],
       ...(live.botRps ? [['拦截率', 'block', '%']] : []),
     ]
       .map(
         ([l, k, u]) =>
           `<span>${l}</span><span>${metric(before[k])}${u}</span><span class="blue">${metric(
             live[k]
           )}${u}</span>`
       )
       .join('')}</div>
     ${
       isDB
         ? shards(s) + serviceStats(n, s) + plans(s)
         : `<b>${parts[n.type][0]} · 草稿负载 ${pct(s.load)}</b>${rectBar(
             s.load,
             loadColor(s.load)
           )}<div class="notes">流入 ${fmt(s.rps)} RPS　丢弃 ${metric(s.dropped)} RPS<br>${
             s.hit !== undefined
               ? '命中率 ' +
                 pct(s.hit) +
                 ' · 未命中 ' +
                 metric(s.misses || 0) +
                 '/s · 成功回填 ' +
                 metric(s.fills || 0) +
                 '/s · 键冲突 ' +
                 metric(live.collision) +
                 ' / 秒<br>'
               : ''
           }存储传输 ${metric(live.bytes / 1024)} KB/s</div>${serviceStats(
             n,
             s
           )}<details><summary>运行样本 · req</summary><div class="query"><pre>${esc(
             JSON.stringify({ ...d.rows[0], write: false, rate: 1 }, null, 2)
           )}</pre></div></details>`
     }
     ${!s.rps ? '<p class="yellow">该组件尚未接收到请求，请检查连线。</p>' : ''}`;
      connectBars();
    }
    function changed() {
      version++;
      n[prop] = $('editor').value;
      if (isDB) n.shards = +$('shards').value;
      compareResult = null;
      updatePreview();
      inspect();
    }
    document.querySelectorAll('[data-setting]').forEach(
      (sel) =>
        (sel.onchange = () => {
          const key = sel.dataset.setting;
          const def = serviceOptions[n.type].find((a) => a[0] === key)[3];
          n[key] = typeof def === 'string' ? sel.value : +sel.value;
          if (key === 'members') {
            n.failed = Math.min(n.members, n.failed);
            compareResult = null;
            render();
            return;
          }
          changed();
        })
    );
    $('editor').oninput = changed;
    $('editor').onkeydown = (e) => {
      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        const t = e.target;
        t.setRangeText('  ', t.selectionStart, t.selectionEnd, 'end');
        changed();
      }
    };
    if (isDB) {
      $('shards').onchange = changed;
      $('switch').onclick = () => {
        tab = sql ? 'edit' : 'schema';
        render();
      };
    } else if (n.type === 'etcd') $('wire').remove();
    else
      $('wire').onclick = () => {
        if (dirty()) {
          $('feedback').textContent = '请先部署草稿再连线';
          return;
        }
        closeDialog();
        setMode('link', n.id);
      };
    $('removeNode').onclick = () => {
      if (dirty()) {
        $('feedback').textContent = '请先部署草稿或关闭工作台放弃改动';
        return;
      }
      checkpoint();
      graph.nodes = graph.nodes.filter((t) => t.id !== n.id);
      graph.edges = graph.edges.filter((e) => !e.includes(n.id));
      closeDialog();
      commit('已移除' + parts[n.type][0]);
    };
    document.querySelectorAll('[data-preset]').forEach(
      (b) =>
        (b.onclick = () => {
          const i = +b.dataset.preset;
          $('editor').value = sql
            ? ddlFor(d, i !== 0).replace(
                '(' + d.key + ');',
                i === 2 ? '(' + d.key + ', ' + d.payload + ');' : '(' + d.key + ');'
              )
            : policyExample(i === 2 ? 'return 0;' : template(n.type, d, i === 1), n.language);
          changed();
        })
    );
    inspect();
  }
  function results() {
    if (!compareResult) {
      $('pane').innerHTML =
        '<div class="panel"><b>可复现的流量回放</b><p>用当前部署和草稿分别重放全部 3 组流量，包括每组第 7–12 秒的事件。点击下方「对照压测」开始。结果只用于比较，不计入挑战进度。</p></div>';
      return;
    }
    const pass = (s) =>
      s.success >= level.sla &&
      s.p95 <= level.latency &&
      (level.block ? s.block >= level.block : s.writeSuccess >= 99);
    $('pane').innerHTML =
      `<div class="labmetrics">${card(
        '当前通过',
        compareResult.filter((x) => pass(x[0])).length + ' / 3',
        '当前部署'
      )}${card('草稿通过', compareResult.filter((x) => pass(x[1])).length + ' / 3', '未部署')}${card(
        '草稿最高 P95',
        Math.max(...compareResult.map((x) => x[1].maxP)) + ' ms',
        '单秒峰值'
      )}${card(
        '最高组件负载',
        pct(Math.max(...compareResult.map((x) => x[1].peak))),
        '草稿峰值'
      )}</div>` +
      tableHTML(
        [
          '工作负载',
          '版本',
          '成功率',
          '平均 P95',
          '写入成功率',
          level.block ? '异常拦截' : '存储传输',
          '最高组件负载',
          '结果',
        ],
        compareResult.flatMap((pair, i) =>
          pair.map((s, j) => [
            level.waves[i][0],
            j ? '<span class="blue">草稿</span>' : '部署',
            metric(s.success) + '%',
            metric(s.p95) + ' ms',
            metric(s.writeSuccess) + '%',
            level.block ? metric(s.block) + '%' : metric(s.bytes / 1024) + ' KB/s',
            pct(s.peak),
            pass(s) ? '<span class="green">通过</span>' : '<span class="red">未通过</span>',
          ])
        )
      ) +
      '<p>两版各回放 60 秒。每组按 20 个采样点的平均值判定，峰值用于排查短时瓶颈。对照压测不会改变当前关卡进度。</p>';
  }
  function render() {
    version++;
    $('pane').innerHTML = '';
    tabs();
    updatePreview();
    if (tab === 'edit' || tab === 'schema') edit();
    else if (tab === 'logs') {
      $('pane').innerHTML =
        '<div class="editorbar"><select id="logNode" aria-label="选择日志实例">' +
        draft.nodes
          .filter((t) => t.id)
          .map(
            (t) =>
              '<option value="' +
              t.id +
              '" ' +
              (n === t ? 'selected' : '') +
              '>' +
              parts[t.type][0] +
              ' #' +
              t.id +
              '</option>'
          )
          .join('') +
        '</select></div><div id="logView"></div>';
      const draw = () => {
        n = draft.nodes.find((t) => t.id === +$('logNode').value);
        if (n) logPanel($('logView'), waveRecords.get(n.type + '-' + n.id) || []);
      };
      $('logNode').onchange = draw;
      draw();
    } else if (failed)
      $('pane').innerHTML = '<p class="red">' + esc(failed) + '。请返回编辑页修正。</p>';
    else if (tab === 'machines') {
      $('pane').innerHTML = dbPicker() + '<div id="machineView"></div>';
      bindPicker();
      window.belts.machines($('machineView'), db, live.stats[db.id], (key) => {
        filter = String(key);
        part = -1;
        page = 0;
        tab = 'data';
        render();
        $('records').querySelector('[data-trace]')?.click();
      });
    } else if (tab === 'summary') summary();
    else if (tab === 'data') {
      data();
      if (hotKey != null) {
        hotKey = null;
        $('records').querySelector('[data-trace]')?.click();
      }
    } else results();
  }
  async function evaluate(deploy) {
    const current = ++version,
      owner = $('feedback');
    $('deploy').disabled = $('benchmark').disabled = true;
    const res = [];
    try {
      for (const [i, w] of level.waves.entries()) {
        const pair = [];
        for (const variant of deploy ? [draft] : [graph, draft]) {
          const m = { success: 0, writeSuccess: 0, p95: 0, block: 0, bytes: 0, peak: 0, maxP: 0 };
          if (deploy) simulate(variant, w, i);
          const crowd = trafficCore.audience();
          for (let t = 1; t <= duration; t++) {
            if (t % 10 === 1) {
              $('feedback').textContent =
                (deploy ? '验证' : '回放') + ' · ' + w[0] + '　' + t + ' / 20 s';
              await new Promise((resolve) => setTimeout(resolve, 0));
              if (current !== version || !$('modal').open || $('feedback') !== owner) return;
            }
            const a = simulate(variant, trafficCore.retained(sample(w, i, t), crowd), i);
            trafficCore.advance(crowd, a.clients);
            for (const key of ['success', 'writeSuccess', 'p95', 'block', 'bytes'])
              m[key] += a[key] / duration;
            m.maxP = Math.max(m.maxP, a.p95);
            for (const s of Object.values(a.stats)) m.peak = Math.max(m.peak, s.load);
          }
          pair.push(m);
        }
        res.push(pair);
      }
      if (deploy) {
        simulate(draft, currentSample(), waveId);
        checkpoint();
        graph = draft;
        closeDialog();
        commit('已部署组件代码与数据配置');
      } else {
        compareResult = res;
        tab = 'result';
        render();
      }
    } catch (e) {
      $('feedback').textContent = e.message;
      $('feedback').className = 'red';
      $('benchmark').disabled = false;
    }
  }
  $('deploy').onclick = () => evaluate(true);
  $('benchmark').onclick = () => evaluate(false);
  render();
}
