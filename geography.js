'use strict';
function spannerTabs(active) {
  return `<div class="tabs spTabs"><button id="geoTab" class="${active ? 'on' : ''}">${
    ui.spTopology
  }</button><button id="geoNodes" class="${active ? '' : 'on'}">${ui.spFleet}</button></div>`;
}
function spannerPanel(node, state, showShard) {
  let cfg = spannerModel.config(node.spanner);
  const regions = spannerModel.regions.map((label, i) => [i, label]);
  const count = trafficModel.sizeOf(node);
  const demand = Array(8).fill(0);
  if (!proto) Object.assign(demand, report.stats[node.id]?.splits);
  else if (state) {
    for (const sample of state.result.samples) {
      if (sample.step.phase !== state.index) continue;
      for (const op of sample.path)
        if (op.id === node.id)
          for (const i of op.call?.spanner?.splits || []) demand[i] += op.visits || 0;
    }
  } else {
    for (const row of projectJournal().get(node.id) || []) for (const i of row.splits || []) demand[i]++;
  }
  const maxDemand = Math.max(1, ...demand);
  const labProject = proto && activeProject.id === 'ledger';
  arenaPage(
    'Spanner · ' + ui.spTopology,
    `
    <div class="rackBar spTop">${spannerTabs(true)}
      <b>${count * 1000} PU · <span id="spCost"></span></b>
    </div>
    <div class="geoFields">
      ${selectField(
        ui.spConfig,
        'spConfig',
        [
          ['regional', ui.spRegional],
          ['nam3', 'nam3 · 2 + 2 + 1'],
          ['west', 'nam3 + us-west1 RO'],
        ],
        cfg.topology
      )}
      ${selectField(ui.spClient, 'spClient', regions, cfg.client)}
      ${selectField(ui.spPreferred, 'spLeader', regions.slice(0, 2), cfg.preferred)}
      ${selectField(
        ui.spClock,
        'spClock',
        [1, 3, 7, 15].map((v) => [v, '± ' + v + ' ms']),
        cfg.epsilon
      )}
      ${selectField(
        ui.spLayout,
        'spLayout',
        [
          ['range', ui.spRanges],
          ['hash', ui.spHash],
        ],
        cfg.layout
      )}
    </div>
    <section class="panel geoNetwork">
      <div class="rackBar">
        <b id="spQuorum"></b>
        <div class="spActions">${action('spKill', ui.spKill)}${action('spRestore', ui.spRestore)}</div>
      </div>
      <div id="spRegions"></div><small>${ui.spHint}</small>
    </section>
    <div class="geoBottom">
      <section class="panel"><h3>${ui.spEstimate}</h3><div id="spPerf"></div>
        <small id="spGoal"></small>
      </section>
      <section class="panel"><h3>${ui.spPath}</h3>
        <div class="geoProbe"><label>${ui.spProbe}</label>
        <input id="spKeyA" value="1" aria-label="Key A" maxlength="96">
        <input id="spKeyB" value="7001" aria-label="Key B" maxlength="96"></div>
        <div id="spStages"></div><small id="spWait"></small>
        <details><summary>${ui.spLayout}</summary><small>${ui.spSplitHint}<br>${
      ui.spCompute
    }</small></details>
      </section>
    </div>
    <details class="spHeat"><summary>${proto ? ui.spHistory : ui.spIntensity} · ${ui.spSaved}</summary>
      <div>${demand
        .map((v, i) => `<span style="--heat:${v / maxDemand}"><b>S${i}</b> ${metric(v)}</span>`)
        .join('')}</div>
    </details>
    <div class="studiofoot"><span id="spNotice" role="status">${ui.spSim}</span>
    ${!labProject && proto ? action('openLedger', ui.spStart) : ''}
    ${action('spStore', proto ? ui.dataLogs : ui.componentCode)}
    ${action('applyGeo', ui.applyChanges, true)}</div>`
  );
  function preview() {
    const c = spannerModel.cluster(cfg);
    const { leader, votes, majority, replicas } = c;
    $('spLeader').disabled = cfg.topology === 'regional';
    $('spLeader').value = cfg.preferred;
    $('spCost').textContent = window.economy.spannerCost({ ...node, spanner: cfg });
    $('spQuorum').textContent =
      ui.spVotes +
      ' · ' +
      votes +
      ' / ' +
      majority +
      ' · ' +
      (leader ? ui.spLeader + ' R' + (leader.id + 1) : ui.spUnavailable);
    $('spQuorum').className = leader ? 'green' : 'red';
    $('spRestore').disabled = !cfg.down.length;
    $('spRegions').innerHTML = regions
      .map(([i, name]) => {
        const group = replicas.filter((r) => r.region === i);
        if (!group.length) return '';
        return `<div class="spRegion"><strong>${name}</strong><div>${group
          .map((r) => {
            const caption = !r.up
              ? ui.offline
              : r === leader
              ? ui.spLeader
              : r.role === 'W'
              ? ui.spWitness
              : r.role === 'RO'
              ? ui.spReader
              : ui.readWrite;
            return `<button data-replica="${r.id}" aria-pressed="${r.up}" class="${
              !r.up ? 'spDown' : r === leader ? 'spPrimary' : ''
            }">
        <span><i></i> R${r.id + 1} · ${r.role}</span><small>${caption}</small></button>`;
          })
          .join('')}</div></div>`;
      })
      .join('');
    document.querySelectorAll('[data-replica]').forEach(
      (b) =>
        (b.onclick = () => {
          const id = +b.dataset.replica;
          cfg.down = cfg.down.includes(id) ? cfg.down.filter((v) => v !== id) : [...cfg.down, id];
          preview();
        })
    );
    const plan = spannerModel.plan;
    const strong = plan(c, false),
      stale = plan(c, false, 1, 15000),
      single = plan(c, true),
      cross = plan(c, true, 2);
    $('spPerf').innerHTML = [
      [ui.spStrong, strong],
      [ui.spStale, stale],
      [ui.spLocal, single],
      [ui.spCross, cross],
    ]
      .map(
        ([label, p]) =>
          `<div><span>${label}</span><i style="width:${
            p.available ? Math.max(3, (100 * p.ms) / Math.max(cross.ms, stale.ms, strong.ms)) : 0
          }%"></i><b>${p.available ? 'R' + (p.replica + 1) + ' · ' + p.ms + ' ms' : '—'}</b></div>`
      )
      .join('');
    const pass = leader && cfg.client === 3 && stale.ms < 10 && c.failover;
    $('spGoal').textContent = !leader ? ui.spReadRisk : pass ? '✓ ' + ui.spPassed : ui.spChallenge;
    $('spGoal').className = pass ? 'green' : '';
    const a = spannerModel.split($('spKeyA').value, cfg.layout),
      b = spannerModel.split($('spKeyB').value, cfg.layout);
    const op = a === b ? single : cross;
    $('spStages').innerHTML = `<b>S${a} + S${b} · ${op.stage}</b>${
      op.available
        ? `<div><span>RPC<br>${op.network + 1} ms</span>${
            op.prepare ? '<span>2PC<br>' + op.prepare + ' ms</span>' : ''
          }<span>Paxos<br>${c.quorumMs} ms</span><span>TT<br>${op.wait} ms</span><strong>${
            op.ms
          } ms</strong></div>`
        : ''
    }`;
    $('spWait').textContent = leader ? ui.spOverlaps : ui.spQuorumLost;
    $('applyGeo').disabled = JSON.stringify(cfg) === JSON.stringify(spannerModel.config(node.spanner));
  }
  $('spConfig').onchange = () => {
    cfg = spannerModel.config({ ...cfg, topology: $('spConfig').value, down: [] });
    preview();
  };
  for (const [id, key] of [
    ['spLeader', 'preferred'],
    ['spClock', 'epsilon'],
    ['spClient', 'client'],
    ['spLayout', 'layout'],
  ]) {
    $(id).onchange = () => {
      cfg[key] = key === 'layout' ? $(id).value : +$(id).value;
      preview();
    };
  }
  $('spKeyA').oninput = $('spKeyB').oninput = preview;
  $('spKill').onclick = () => {
    cfg.down = spannerModel
      .cluster(cfg)
      .replicas.filter((r) => !r.up || r.region === cfg.preferred)
      .map((r) => r.id);
    preview();
  };
  $('spRestore').onclick = () => {
    cfg.down = [];
    preview();
  };
  $('geoNodes').onclick = () => serverFleet(node, state, showShard);
  $('spStore').onclick = () => {
    if (!proto) return lab('edit', node.id);
    window.belts.exit();
    inspectStore(node.id);
  };
  if ($('openLedger'))
    $('openLedger').onclick = () => {
      closeDialog();
      useProject(projectRegistry.find((p) => p.id === 'ledger'));
    };
  $('applyGeo').onclick = () => {
    if (processing) return;
    checkpoint();
    node.spanner = spannerModel.config(cfg);
    if (proto) appendRecord(node.id, 'CONFIG', json(cfg));
    closeDialog();
    commit(ui.spApplied);
  };
  preview();
}
