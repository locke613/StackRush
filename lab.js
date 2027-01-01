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
    icon('code', 22) + ` ${ui.designWorkbench}`,
    `
   <div class="labbar"><div class="tabs" id="tabs"></div>
   <select id="profile" aria-label="${ui.previewTraffic}"><option value="-1">${ui.currentTraffic2} ${fmt(
      report.rps
    )} RPS</option>
   ${level.waves
     .map((w, i) => `<option value="${i}">${w[0]} · ${fmt(w[1])} RPS</option>`)
     .join('')}</select></div>
   <div id="pane"></div>
   <div class="labfoot"><span id="feedback" role="status"></span>${action(
     'benchmark',
     ui.compareTests
   )}${action('deploy', ui.deployChanges, true)}</div>`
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
      failed ||
      (dirty() ? ui.draftClosingDiscardsUndeployedChanges : ui.currentDeploymentSimulationPaused);
    $('feedback').className = failed ? 'red' : dirty() ? 'yellow' : '';
    $('deploy').disabled = !!failed || !dirty();
    $('benchmark').disabled = !!failed;
  }
  function tabs() {
    $('tabs').innerHTML = [
      ['summary', ui.overview],
      ...(db ? [['machines', ui.servers6]] : []),
      ['data', ui.samples],
      ['edit', ui.componentCode],
      ['schema', ui.schema],
      ['result', ui.results],
      ['logs', ui.serviceLogs],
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
    if (!s) return `<p>${ui.addADatabaseToTheCanvas}</p>`;
    return `<div class="row shardtitle"><b>${ui.partitionLoad} ${s.shards.length} ${
      ui.shards
    }</b><small>${ui.readFanOut}${s.fanout} ${ui.capacity} ${fmt(s.capacity)}</small></div>
    <div class="shardlist">${s.shards
      .map(
        (h, i) =>
          `<button class="shard" data-part="${i}" title="${ui.viewPartitionSamples}"><code>P${pad(
            i
          )}</code>${rectBar(h.load, loadColor(h.load))}<strong style="color:${loadColor(h.load)}">${pct(
            h.load
          )}</strong><small>${h.rows} ${ui.fragment3} ${fmt(h.reads)} ${ui.read4} ${fmt(h.writes)} ${
            ui.write
          }</small></button>`
      )
      .join('')}</div>`;
  }
  function plans(s) {
    if (!s) return '';
    const a = s.schema;
    const plan = a.covering && !s.projected ? 'Index Scan' : a.plan;
    return `<div class="query"><small>${ui.queryPath} ${esc(d.table)}</small><code>SELECT ${
      s.projected ? d.payload : '*'
    } FROM ${d.table} WHERE ${d.key} = ?</code>
     <b>${plan}${s.projected && s.full ? ` ${ui.someReadsNeedARowLookup}` : ''} ${
      a.index ? ' · ' + esc(a.index.name) : ` ${ui.fullTableScan}`
    }</b>
     <small>${ui.rowWidth} ${a.bytes} ${ui.bIndex} ${a.indexBytes} ${ui.bRowWriteOverhead} ${metric(
      a.write
    )}×</small>
     <div>${
       s.fanout > 1
         ? ui.theQueryLacksThePartitionKey
         : !a.index
         ? ui.noIndexStartsWithTheQuery
         : s.load > 0.9
         ? ui.theBusiestShardIsNearCapacity
         : ui.readsTargetASingleShardCompare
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
      ui.success,
      metric(live.success) + '%',
      ui.normalTraffic
    )}${card(ui.p95Latency, live.p95 + ' ms', ui.successfulRequests)}${card(
      ui.writeSuccess,
      metric(live.writeSuccess) + '%',
      fmt(live.writeRps) + ` ${ui.requestsSec2}`
    )}${card(ui.storageTransfer, metric(live.bytes / 1024) + ' KB/s', ui.readWrite)}</div>
    <div class="labcols"><section class="panel">
    <b>${ui.requestDistribution}</b><div class="mix">${[
      [live.readRps, '#54daff'],
      [live.writeRps, '#ae8afa'],
      [live.botRps, '#ff8292'],
    ]
      .map(([x, c]) => `<div style="background:${c};width:${(100 * x) / tot}%"></div>`)
      .join('')}</div>
    <div class="legend"><span class="blue">${ui.read5} ${fmt(
      live.readRps
    )}</span><span style="color:var(--purple)">${ui.writes} ${fmt(
      live.writeRps
    )}</span><span class="red">${ui.error2} ${fmt(live.botRps)}</span></div>
    <div class="nodegrid"><small>${ui.component}</small><small>${ui.inflowSec}</small><small>${
      ui.load
    }</small><small>${ui.droppedSec}</small>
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
    <div class="notes">${ui.cacheKeyConflict} ${metric(live.collision)} ${ui.sStaleReads} ${metric(
      live.stale
    )} ${ui.reqS}<br>${ui.botBlockRate2} ${live.botRps ? metric(live.block) + '%' : '—'}　${
      ui.clickComponentNameToModifyImplementation
    }</div></section>
    <section class="panel">${dbPicker()}${
      s
        ? shards(s) + plans(s) + serviceStats(db, s)
        : draft.nodes.map((t) => serviceStats(t, live.stats[t.id])).join('') ||
          `<p>${ui.noStorageMetricsAvailable}</p>`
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
      `<select id="dbPicker" aria-label="${ui.database2}">` +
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
    $('pane').innerHTML = `<div class="tabletools"><b>${d.table} · ${d.rows.length} ${
      ui.row
    }</b>${dbPicker()}<input type="search" id="search" placeholder="${
      ui.filterFieldValues
    }" aria-label="${ui.filterFieldValues}">
    <select id="part" aria-label="${ui.partition}"><option value="-1">${ui.allPartitions}</option>${
      s ? s.shards.map((_, i) => `<option value="${i}">P${pad(i)}</option>`).join('') : ''
    }</select>
    <select id="sort" aria-label="${ui.sort}"><option value="rps">${
      ui.traffic2
    }</option><option value="id">${ui.id}</option><option value="tenant_id">${
      ui.tenant
    }</option></select></div>
    <div id="records"></div><div id="trace"></div><div class="row pages"><small>${
      ui.viewRequestPathByRpsIncludes
    }</small><button id="prev">${
      ui.previousPage
    }</button><span id="number"></span><button id="nextPage">${ui.nextPage}</button></div>`;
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
      $('number').textContent = page + 1 + ' / ' + count + ' · ' + ids.length + ` ${ui.items}`;
      $('records').innerHTML = tableHTML(
        [
          'RPS',
          ui.partition,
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
              `<div class="row"><b>${ui.requestPath} ` +
              esc(d.rows[i][d.key]) +
              `</b><button id="hideTrace">${ui.collapse}</button></div>` +
              tableHTML(
                [
                  ui.type,
                  ui.sourceRate,
                  ui.component,
                  ui.requestsSec,
                  ui.cumulativeMs,
                  ui.processingResult,
                ],
                tr.map((t) => [
                  { read: ui.read5, write: ui.writes, bot: ui.error2 }[t.kind],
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
          node.eviction + ' · ' + s.resident + ' / ' + node.entries + ` ${ui.keyResidency}`,
          s.excluded + ` ${ui.keysNotResidentHit} ` + pct(s.hit)
        );
      case 'cdn':
        return info(
          (node.regions || 1) + ` ${ui.edgeRegionsHit} ` + pct(s.hit),
          ui.moreRegionsShortenNetworkPathsBut
        );
      case 'etcd':
        return info(
          `${ui.online} ` +
            s.online +
            ' / ' +
            node.members +
            ` ${ui.majorityRequired} ` +
            s.quorum +
            ` ${ui.members}`,
          (s.online >= s.quorum ? ui.canCommit : ui.cannotCommit) +
            ` ${ui.denied} ` +
            fmt(s.denied) +
            ` ${ui.sLocalReads} ` +
            fmt(s.localReads) +
            ` ${ui.sStaleReads2} ` +
            metric(s.stale) +
            ` ${ui.reqS}`
        );
      case 'mysql':
        return info(
          `${ui.innodbBufferPoolCoverage} ` + pct(s.poolHit),
          `${ui.workingSet} ` + s.pages + ` ${ui.pageSecondaryIndexesCountTowardPrimary}`
        );
      case 'kafka':
        return (
          info(
            `${ui.writes} ` + fmt(s.writes) + ` ${ui.reqSAcks} ` + node.acks,
            `${ui.averageBatch} ` +
              metric(s.batchTotal / Math.max(1, s.writes - s.dropped)) +
              ` ${ui.rowsReadBypass} ` +
              fmt(s.reads) +
              ` ${ui.reqS}` +
              (node.acks === '1' ? `<br>${ui.leaderConfirmedReturnImmediatelyReplicaSync}` : '')
          ) + lanes(s.stream.map((v, i) => ['P' + pad(i), v / s.perPartition]))
        );
      case 's3':
        return (
          info(
            s.objects + ` ${ui.objectKeys} ` + s.buckets.length + ` ${ui.activePrefixes}`,
            `${ui.conflict} ` +
              metric(s.conflicts) +
              ` ${ui.reqS}` +
              (draft.edges.some(([a]) => a === node.id) ? ` ${ui.etcdCatalogLinked}` : '')
          ) + lanes(s.buckets.map((b) => [b.key || ui.rootDirectory, b.load]))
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
      ? [ui.initialTable, ui.queryIndex, ui.coveringIndex]
      : isDB
      ? [ui.tenantPartition, ui.hashBusinessKey, ui.singlePartitionHotspot]
      : [ui.defaultImplementation, ui.exampleImplementation];
    const choices = sql ? dbs : draft.nodes.slice(1);
    $('pane').innerHTML = `<div class="labcols codecols"><section>
     <div class="editorbar"><img src="${sprite(n.type)}"><select id="component" aria-label="${
      ui.selectComponent
    }">${choices
      .map(
        (t) =>
          `<option value="${t.id}" ${n === t ? 'selected' : ''}>${parts[t.type][0]} #${t.id}</option>`
      )
      .join('')}</select>
     <b>${sql ? 'SQL DDL' : hooks[n.type][0]}</b>
     ${
       isDB
         ? `<label>${ui.partitionCount} <select id="shards">` +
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
        : `<select id="hookLanguage" aria-label="${ui.policyLanguage}">` +
          selectOpts(Object.entries(langNames), n.language || 'js') +
          '</select>'
    }${presets.map((p, i) => `<button data-preset="${i}">${p}</button>`).join('')}</div>
     <textarea id="editor" aria-label="${
       sql ? ui.sqlTableSchema : ui.componentCode
     }" spellcheck="false" autocomplete="off"></textarea>
     <div class="notes">${sql ? ui.retainBusinessColumnsAndOneRow : hooks[n.type][2]}</div>
     ${
       sql
         ? ''
         : `<details><summary>${ui.inputFieldsAndSyntax}</summary><p>req.${d.fields.join(', req.')}${
             isDB
               ? ' · shards'
               : ', req.rate, req.write · rps, wave, writes, event, targets' +
                 (n.type === 's3' ? ', prefixes' : '')
           }<br>${ui.allThreeLanguagesUseRestrictedPolicy}</p></details>`
     }
     <div class="editlinks">${
       isDB
         ? `<button id="switch">${sql ? ui.editPartitionFunction : ui.editTableSchema}</button>`
         : `<button id="wire">${ui.connectDownstream}</button>`
     }<button id="removeNode">${ui.removeComponent}</button></div>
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
        $('inspect').innerHTML =
          `<b class="red">${ui.draftValidationFailed}</b><p>` + esc(failed) + '</p>';
        return;
      }
      const s = live.stats[n.id];
      $('inspect').innerHTML = `<b>${ui.instantEstimate}</b><div class="diff"><small>${
        ui.metrics2
      }</small><small>${ui.currentDeployment}</small><small>${ui.draft}</small>
     ${[
       [ui.success, 'success', '%'],
       [ui.p95Latency, 'p95', ' ms'],
       [ui.writeSuccess, 'writeSuccess', '%'],
       ...(live.botRps ? [[ui.blockRate, 'block', '%']] : []),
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
         : `<b>${parts[n.type][0]} ${ui.draftLoad} ${pct(s.load)}</b>${rectBar(
             s.load,
             loadColor(s.load)
           )}<div class="notes">${ui.inflow} ${fmt(s.rps)} ${ui.rpsDropped} ${metric(
             s.dropped
           )} RPS<br>${
             s.hit !== undefined
               ? `${ui.hitRate2} ` +
                 pct(s.hit) +
                 ` ${ui.missed} ` +
                 metric(s.misses || 0) +
                 `${ui.sFills} ` +
                 metric(s.fills || 0) +
                 `${ui.sKeyCollisions} ` +
                 metric(live.collision) +
                 ` ${ui.sec2}<br>`
               : ''
           }${ui.storageTransfer} ${metric(live.bytes / 1024)} KB/s</div>${serviceStats(
             n,
             s
           )}<details><summary>${ui.runSampleReq}</summary><div class="query"><pre>${esc(
             JSON.stringify({ ...d.rows[0], write: false, rate: 1 }, null, 2)
           )}</pre></div></details>`
     }
     ${!s.rps ? `<p class="yellow">${ui.thisComponentHasNotReceivedRequests}</p>` : ''}`;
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
    } else if (['etcd', 'spanner'].includes(n.type)) $('wire').remove();
    else
      $('wire').onclick = () => {
        if (dirty()) {
          $('feedback').textContent = ui.deployDraftBeforeConnecting;
          return;
        }
        closeDialog();
        setMode('link', n.id);
      };
    $('removeNode').onclick = () => {
      if (dirty()) {
        $('feedback').textContent = ui.pleaseDeployTheDraftFirstOr;
        return;
      }
      checkpoint();
      graph.nodes = graph.nodes.filter((t) => t.id !== n.id);
      graph.edges = graph.edges.filter((e) => !e.includes(n.id));
      closeDialog();
      commit(ui.removed + parts[n.type][0]);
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
      $(
        'pane'
      ).innerHTML = `<div class="panel"><b>${ui.reproducibleTrafficReplay}</b><p>${ui.replayAll3TrafficGroupsIncluding}</p></div>`;
      return;
    }
    const pass = (s) =>
      s.success >= level.sla &&
      s.p95 <= level.latency &&
      (level.block ? s.block >= level.block : s.writeSuccess >= 99);
    $('pane').innerHTML =
      `<div class="labmetrics">${card(
        ui.deployedPasses,
        compareResult.filter((x) => pass(x[0])).length + ' / 3',
        ui.currentDeployment
      )}${card(
        ui.draftPasses,
        compareResult.filter((x) => pass(x[1])).length + ' / 3',
        ui.notDeployed
      )}${card(
        ui.draftMaxP95,
        Math.max(...compareResult.map((x) => x[1].maxP)) + ' ms',
        ui.perSecondPeak
      )}${card(
        ui.maxComponentLoad,
        pct(Math.max(...compareResult.map((x) => x[1].peak))),
        ui.draftPeak
      )}</div>` +
      tableHTML(
        [
          ui.workload,
          ui.version,
          ui.success,
          ui.avgP95,
          ui.writeSuccess,
          level.block ? ui.botBlockRate2 : ui.storageTransfer,
          ui.maxComponentLoad,
          ui.result2,
        ],
        compareResult.flatMap((pair, i) =>
          pair.map((s, j) => [
            level.waves[i][0],
            j ? `<span class="blue">${ui.draft}</span>` : ui.deploy,
            metric(s.success) + '%',
            metric(s.p95) + ' ms',
            metric(s.writeSuccess) + '%',
            level.block ? metric(s.block) + '%' : metric(s.bytes / 1024) + ' KB/s',
            pct(s.peak),
            pass(s) ? `<span class="green">${ui.pass}</span>` : `<span class="red">${ui.failed}</span>`,
          ])
        )
      ) +
      `<p>${ui.replayBothVersionsFor60SEach}</p>`;
  }
  function render() {
    version++;
    $('pane').innerHTML = '';
    tabs();
    updatePreview();
    if (tab === 'edit' || tab === 'schema') edit();
    else if (tab === 'logs') {
      $('pane').innerHTML =
        `<div class="editorbar"><select id="logNode" aria-label="${ui.selectLogInstance}">` +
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
      $('pane').innerHTML = '<p class="red">' + esc(failed) + `${ui.pleaseReturnToTheEditPage}</p>`;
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
                (deploy ? ui.validate : ui.replay3) + ' · ' + w[0] + '　' + t + ' / 20 s';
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
        commit(ui.deployedComponentCodeAndDataConfiguration);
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
