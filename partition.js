'use strict';
const routingModes = {
  mod: [ui.redisMod, ui.redisModInfo],
  ring: [ui.redisRing, ui.redisRingInfo],
  slots: [ui.redisHashSlots, ui.redisSlotsInfo],
  range: [ui.redisRange, ui.redisRangeInfo],
  custom: [ui.redisCustom, ui.redisCustomInfo],
};
const redisPlanName = (mode) => routingModes[mode][0];
function redisTabs(editing) {
  return `<div class="tabs redisTabs"><button id="serversTab" class="${
    editing ? '' : 'on'
  }" aria-pressed="${!editing}">${ui.servers3}</button>
  <button id="routingTab" class="${editing ? 'on' : ''}" aria-pressed="${editing}">${
    ui.redisPartitions
  }</button></div>`;
}
function redisPartitionPanel(node, stat, state, next, back, apply) {
  // Replicas share their primary's ownership. Changing a key's owner should
  // neither allocate more machines nor treat a replica as an extra shard.
  const count = trafficModel.sizeOf(node);
  const current = redisRouting.create(node.cluster ? clusterModel.shards(node) : count, node.routing);
  if (node.cluster) next = current.count;
  const direct = proto && !state;
  const live = direct
    ? (storeState.stores[node.id]?.items || [])
        .filter(([, v]) => v.expires == null || v.expires > storeState.time)
        .map(([k]) => k)
    : [...new Set((stat?.machines || []).flatMap((m) => [...m.keys.keys()]))];
  const d = datasets[levelId];
  const samples = d.rows.map((r) => (d.table === 'links' ? 'url:' : d.table + ':') + r[d.key]);
  const sources = live.length
    ? [['live', (direct ? ui.redisLive : ui.redisObserved) + ' · ' + live.length]]
    : [];
  sources.push(['sample', ui.redisExamples]);
  const unit = (i) => (node.cluster ? 'S' : 'M') + pad(i + 1);
  const host = (member, index) => {
    const down = state ? stat?.machines?.[index]?.down : node.offline || member.down;
    return machineLabel(node, index) + (down ? ' · ' + ui.mcOffline : '');
  };
  const machine = (i) => {
    if (!node.cluster) return unit(i);
    const index = node.cluster.members.findIndex((m) => m.shard === i && m.primary);
    return unit(i) + ' · ' + host(node.cluster.members[index], index);
  };
  arenaPage(
    esc(node.alias === 'redis' ? 'Redis' : node.alias || 'Redis') + ' · ' + ui.redisPartitions,
    `
    ${redisTabs(true)}
    <div class="routeGrid">
      <section class="panel routeTools">
        <div class="routeControls">
        ${selectField(
          ui.redisStrategy,
          'redisStrategy',
          Object.keys(routingModes).map((m) => [m, redisPlanName(m)]),
          current.plan.mode
        )}
        ${selectField(
          node.cluster ? ui.mcShard : ui.servers3,
          'redisCount',
          Array.from({ length: 16 }, (_, i) => i + 1),
          next
        )}
        </div>
        <small id="routeHelp"></small>
        <div id="routeOptions"></div>
        <button class="blue" id="tryFour">${ui.redisOne} ↗</button>
        <div class="routeLookup">
          <label>${ui.redisLookup}<input id="locateKey" maxlength="1024" spellcheck="false"></label>
          <div id="keyOwner" role="status"></div>
        </div>
        <small id="routeCost"></small>
      </section>
      <section class="panel routePreview">
        <div class="rackBar"><h3>${ui.redisDistribution}${node.cluster ? ' · ' + ui.mcShard : ''}</h3><select aria-label="${
      ui.redisDistribution
    }" id="keySource">${selectOpts(sources, sources[0][0])}</select></div>
        <div id="movement"></div>
        <div class="routeLegend"><span>${ui.redisCurrent}</span><span>${ui.redisProposed}</span></div>
        <div id="distribution"></div>
      </section>
    </div>
    <details class="routeKeys"><summary>${ui.redisKeyList}</summary>
      <div class="rackBar"><input id="routeSearch" type="search" placeholder="${
        ui.redisFilter
      }" aria-label="${ui.redisFilter}"><label><input id="movedOnly" type="checkbox"> ${
      ui.redisMovedOnly
    }</label></div>
      <div id="keyTable"></div>
    </details>
    <div class="studiofoot"><span id="routeNotice" role="status"></span>
    ${action('cancelRouting', ui.cancel)}${action('applyRouting', ui.redisApply, true)}</div>`
  );
  const mode = $('redisStrategy'),
    size = $('redisCount'),
    lookup = $('locateKey'),
    notice = $('routeNotice'),
    submit = $('applyRouting');
  const keys = () => ($('keySource').value === 'live' ? live : samples);
  size.disabled = !!node.cluster;
  lookup.value = keys()[0];
  let proposed;
  const drafts = new Map();
  function options() {
    const count = +size.value;
    const kind = mode.value;
    const cacheKey = ['range', 'slots'].includes(kind) ? kind + count : kind;
    let config =
      kind === current.plan.mode && (!current.plan.cuts || count === current.count)
        ? current.plan
        : redisRouting.defaults(kind, count);
    if (kind === 'range' && config !== current.plan && count > 1) {
      const sorted = [...new Set(keys())].sort();
      if (sorted.length >= count)
        config.cuts = Array.from(
          { length: count - 1 },
          (_, i) => sorted[Math.floor(((i + 1) * sorted.length) / count)]
        );
    }
    $('routeOptions').innerHTML =
      kind === 'ring'
        ? numberField(ui.redisTokens, 'routeOption', config.vnodes, 1, 256)
        : kind === 'custom'
        ? `<label>JavaScript<textarea id="routeOption" spellcheck="false" maxlength="3500"></textarea></label><small>${ui.redisFallback}</small>`
        : config.cuts
        ? `<label>${ui.redisBoundaries}<input id="routeOption" spellcheck="false" maxlength="18000"></label>`
        : '';
    $('routeHelp').textContent = routingModes[kind][1];
    $('tryFour').hidden = !!node.cluster || count !== 1;
    const field = $('routeOption');
    if (field) {
      field.value =
        drafts.get(cacheKey) ?? config.source ?? config.vnodes ?? JSON.stringify(config.cuts);
      field.oninput = () => {
        drafts.set(cacheKey, field.value);
        preview();
      };
    }
    preview();
  }
  function read() {
    const config = { mode: mode.value };
    const value = $('routeOption')?.value;
    if (config.mode === 'ring') config.vnodes = Number(value);
    if (config.mode === 'custom') config.source = value;
    if (['range', 'slots'].includes(config.mode)) {
      try {
        config.cuts = JSON.parse(value);
      } catch {
        throw Error(ui.redisInvalidJSON);
      }
    }
    return redisRouting.create(+size.value, config);
  }
  function listKeys() {
    const text = $('routeSearch').value;
    const rows = [];
    if (proposed)
      for (const key of keys()) {
        if (!key.includes(text)) continue;
        const a = current.owner(key),
          b = proposed.owner(key);
        if ($('movedOnly').checked && a === b) continue;
        rows.push([
          '<button class="blue" data-probe="' + esc(key) + '">' + esc(key) + '</button>',
          machine(a),
          machine(b),
        ]);
      }
    $('keyTable').innerHTML = tableHTML(['Key', ui.redisCurrent, ui.redisProposed], rows);
    $('keyTable')
      .querySelectorAll('[data-probe]')
      .forEach(
        (b) =>
          (b.onclick = () => {
            lookup.value = b.dataset.probe;
            preview();
            lookup.focus();
          })
      );
  }
  function preview() {
    submit.disabled = true;
    const key = lookup.value;
    $('routeCost').textContent = window.economy.preview(node, node.cluster ? count : +size.value);
    try {
      proposed = read();
      const b = proposed.route(key);
      for (const k of live) proposed.route(k);
      const { rows, moved } = redisRouting.compare(current, proposed, keys());
      const slot =
        proposed.plan.mode === 'slots' ? ' · ' + ui.redisSlot + ' ' + redisRouting.slot(key) : '';
      $('keyOwner').innerHTML = `<span>${machine(current.owner(key))}</span> → <b>${machine(
        b
      )}</b>${slot}`;
      if (node.cluster) {
        const replicas = node.cluster.members.flatMap((m, i) =>
          m.shard === b && !m.primary ? [host(m, i)] : []
        );
        $('keyOwner').innerHTML += `<small>${unit(b)} · ${ui.mcReplica}　${replicas.join(', ') || '—'}</small>`;
      }
      $('movement').innerHTML = `<strong>${moved} / ${keys().length}</strong> ${ui.redisMove} · ${pct(
        moved / keys().length
      )}`;
      const max = Math.max(...rows.flatMap((r) => [r.before, r.after]), 1);
      $('distribution').innerHTML = rows
        .map(
          (r, i) => `<div class="routeRow ${i === b ? 'target' : ''}">
        <b title="${machine(i)}">${unit(i)}</b>
        <div><i style="width:${(100 * r.before) / max}%"></i><i style="width:${
            (100 * r.after) / max
          }%"></i></div>
        <span>${r.before} → ${r.after}</span></div>`
        )
        .join('');
      notice.textContent = state ? ui.rerunLoadTestAfterApplyingPaused : ui.redisPreviewNote;
      notice.classList.remove('yellow');
      submit.disabled =
        current.count === proposed.count &&
        JSON.stringify(current.plan) === JSON.stringify(proposed.plan);
    } catch (error) {
      proposed = null;
      for (const id of ['keyOwner', 'movement', 'distribution']) $(id).replaceChildren();
      notice.textContent = error.message;
      notice.classList.add('yellow');
    }
    if (document.querySelector('.routeKeys').open) listKeys();
  }
  $('routeSearch').oninput = $('movedOnly').onchange = listKeys;
  document.querySelector('.routeKeys').ontoggle = listKeys;
  $('serversTab').onclick = $('cancelRouting').onclick = back;
  $('tryFour').onclick = () => {
    size.value = '4';
    options();
  };
  mode.onchange = size.onchange = options;
  $('keySource').onchange = lookup.oninput = preview;
  submit.onclick = () => {
    if (proposed) apply(proposed.count, proposed.plan, notice);
  };
  options();
}
