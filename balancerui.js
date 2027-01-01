'use strict';

// A sandbox endpoint already names its API. A balancer chooses a machine
// within that API, never another handler or a different data connection.
function canLinkIngress(g, from, to) {
  const kind = (id) => g.nodes.find((n) => n.id === id)?.type;
  const incoming = g.edges.find(([, b]) => b === to);
  if (from === 0) return !incoming && ['lb', 'api'].includes(kind(to));
  return kind(from) === 'lb' && kind(to) === 'api' &&
    !g.edges.some(([a]) => a === from) && (!incoming || incoming[0] === 0);
}
function lbStrategyName(strategy) {
  return { roundRobin: ui.lbRoundRobin, weighted: ui.lbWeighted, hash: ui.lbHash }[strategy];
}
function lbShortName(strategy) {
  return { roundRobin: 'RR', weighted: 'WRR', hash: 'HASH' }[strategy];
}
function lbTraceText(out, api) {
  const lb = out.lb;
  const via = 'LB #' + lb.id + ' · ' + lbStrategyName(lb.strategy);
  const result = out.workerIndex == null ? '503 · ' + out.error
    : 'API #' + api + ' · M' + pad(out.workerIndex + 1);
  const rule = lb.fallback ? ui.lbFallback : lb.key;
  return via + (rule ? ' · ' + rule : '') + ' → ' + result + ' · ' + lb.ms + ' ms';
}
function lbTraceRow(out, api) {
  if (!out.lb) return '';
  const routed = out.workerIndex != null;
  const target = routed ? 'API #' + api + ' · M' + pad(out.workerIndex + 1) : '503';
  const title = esc(lbTraceText(out, api));
  return `<button class="callRow" id="lbTrace" title="${title}" aria-label="${title}">
    <span>LB</span><b>#${out.lb.id} · ${out.lb.fallback ? 'RR*' : lbShortName(out.lb.strategy)} → ${target}</b>
    <small class="${routed ? 'green' : 'red'}">${out.lb.ms} ms</small></button>`;
}

function insertBalancer(api, loc) {
  if (processing) return toast(ui.pleaseWaitForTheCurrentRequest);
  const upstream = graph.edges.find(([, b]) => b === api.id)?.[0];
  if (upstream) return openBalancer(findNode(upstream));
  const client = findNode(0);
  const pos = position(loc?.x ?? (api.x + client.x) / 2, loc?.y ?? (api.y + client.y) / 2);
  if (!pos) return toast(ui.removeAnotherComponentToMakeRoom);
  const id = Math.max(graph.nextId, ...Object.keys(storeState.stores).map((k) => Number(k) + 1));
  const d = datasets[levelId];
  const route = endpoint().api === api.id ? endpoint() : graph.routes.find((r) => r.api === api.id);
  let input = {};
  try { input = reqList(route.input, 1)[0]; } catch {}
  const key = ['client_id', 'userId', 'user_id', 'key', d.key, ...Object.keys(input)]
    .find((k) => balancerModel.hasKey(input, k)) || d.key;
  const node = makeNode('lb', id, pos.x, pos.y, d);
  node.balancer = balancerModel.normalize({ key });
  checkpoint();
  graph.nextId = id + 1;
  graph.nodes.push(node);
  graph.edges = graph.edges.filter(([a, b]) => !(a === 0 && b === api.id));
  graph.edges.push([0, id], [id, api.id]);
  latest = null;
  commit(ui.users2 + ' → LB #' + id + ' → API #' + api.id);
  openBalancer(node);
}

// Preview runs on a private copy of the live cursor. It never runs a handler,
// changes the next request or contributes to usage charges.
function lbPreview(path, count, inputs, shape, cursor) {
  const { config, offline } = path;
  const state = structuredClone(cursor || {});
  const hits = Array(count).fill(0);
  const sequence = [];
  let fallback = 0;
  for (let i = 0; i < 60; i++) {
    const input = shape === 'payload' ? inputs[i % inputs.length]
      : { [config.key]: shape === 'hot' && i % 5 !== 4 ? 'hot' : 'key-' + i };
    const index = offline ? -1 : balancerModel.pick(config, count, input, state);
    if (index >= 0) {
      hits[index]++;
      if (config.strategy === 'hash' && !balancerModel.hasKey(input, config.key)) fallback++;
    }
    if (i < 12) sequence.push(index);
  }
  return { hits, sequence, fallback };
}

function openBalancer(node, replay = null) {
  if (processing) return toast(ui.pleaseWaitForTheCurrentRequest);
  const target = graph.edges.find(([a]) => a === node.id)?.[1];
  const api = target && findNode(target);
  const connected = graph.edges.some(([a, b]) => a === 0 && b === node.id);
  const title = '<img src="' + sprite('lb') + '">' + ui.loadBalancer + ' #' + node.id;
  const remove = () => deleteInstance(node);
  if (!api || !connected) {
    openDialog(title, '<p>' + ui.lbLink + '</p><div class="row">' +
      action('lbRemove', ui.lbRemove) + action('lbConnect', ui.connectService, true) + '</div>', {
      lbRemove: remove,
      lbConnect: () => { closeDialog(); setMode('link', connected ? node.id : 0); },
    });
    return;
  }
  const config = balancerModel.normalize(node.balancer);
  const route = endpoint().api === api.id ? endpoint() : graph.routes.find((r) => r.api === api.id);
  let inputs;
  try { inputs = reqList(route.input, 1); } catch {}
  const validKey = (key) => !!key && balancerModel.normalize({ key }).key === key;
  const keys = [...new Set([...(inputs || []).flatMap(Object.keys), ...datasets[levelId].fields])]
    .filter(validKey).slice(0, 100);
  const cursor = storeState.balancers?.[node.id];
  const recent = events.filter((e) => e.out.lb?.id === node.id && e.api === api.id);
  const frame = replay?.frames[replay.index];
  const history = frame?.stats[api.id]?.machines;
  const firstApi = graph.nodes.find((n) => n.type === 'api');
  const max = graph.idLab && api !== firstApi ? graph.idLab.workers : 16;
  let count = Math.min(max, trafficModel.sizeOf(api));
  const machine = (i) => 'M' + pad(i + 1);
  const tint = (i) => 'hsl(' + (158 + i * 49) % 360 + ' 78% 73%)';
  const strategies = ['roundRobin', 'weighted', 'hash'].map((k) => [k, lbStrategyName(k)]);
  const shapes = [['payload', ui.lbPayload], ['spread', ui.lbSpread], ['hot', ui.lbHot]];
  studio(title,
    logTabs(ui.routing) + `<div id="detailView"><div id="lbLab">
      <div class="lbPath"><img src="${sprite('user')}">${ui.users2} → <img src="${sprite('lb')}">LB #${node.id}
        → <img src="${sprite('api')}">API #${api.id}<strong id="lbActive"></strong>
        <button class="secondary" id="lbFleet">${ui.lbFleet} ›</button></div>
      <div class="lbLayout"><section class="lbControls">
        ${selectField(ui.lbPolicy, 'lbPolicy', strategies, config.strategy)}
        <label id="lbKeyLabel">${ui.lbKey}<input id="lbKey" list="lbKeys" value="${esc(config.key)}" maxlength="64" required></label>
        <datalist id="lbKeys">${keys.map((k) => '<option value="' + esc(k) + '"></option>').join('')}</datalist>
        <div class="lbHint" id="lbHint"></div>
        <div class="lbScale"><span>${ui.lbCount}</span><button id="lbLess" aria-label="${ui.lbLess}">−</button>
          <b id="lbCount"></b><button id="lbMore" aria-label="${ui.lbMore}">+</button></div>
        <label class="lbSwitch"><input type="checkbox" id="lbOffline" ${node.offline ? 'checked' : ''}> ${ui.lbOffline}</label>
        <small>18,000 RPS · 0.25 ms<br>${esc(route.method + ' ' + route.path)}</small>
      </section><section class="lbResults">
        <div class="lbTop"><b>${ui.lbPreview}</b><select aria-label="${ui.lbTraffic}" id="lbShape">${selectOpts(shapes, inputs ? 'payload' : 'spread')}</select></div>
        <div id="lbSequence"></div>
        <div class="lbRow lbColumns"><span>API</span><span>${ui.lbServing}</span><span>${ui.lbWeight}</span><span>${ui.lbShare}</span><span>${frame ? ui.replay + ' ' + frame.index + 's' : ui.lbRecent}</span></div>
        <div id="lbBackends"></div>
        <div id="lbFeedback" role="status"></div>
        <small>${ui.lbPreviewHelp}</small>
      </section></div>
      <div class="studiofoot"><span>${ui.lbRemoval}</span>${action('lbRemove', ui.lbRemove)}${action('lbSave', ui.save)}${action('lbSend', ui.saveSend, true)}</div>
    </div></div>`);
  bindLogs(node.id);
  if (!inputs) $('lbShape').options[0].disabled = true;
  function rows() {
    $('lbCount').textContent = count;
    $('lbLess').disabled = count === 1;
    $('lbMore').disabled = count >= max;
    $('lbBackends').innerHTML = Array.from({ length: count }, (_, i) => {
      const requests = frame ? (history?.[i]?.reads || 0) + (history?.[i]?.writes || 0)
        : recent.filter((e) => e.out.workerIndex === i).length;
      return `<div class="lbRow" style="--lbTint:${tint(i)}" id="lbRow${i}">
        <b>${machine(i)}</b>
        <button data-lb-host="${i}" aria-label="${machine(i)} · ${ui.lbServing}"></button>
        <select data-lb-weight="${i}" aria-label="${machine(i)} · ${ui.lbWeight}">${selectOpts(Array.from({ length: 10 }, (_, j) => j + 1), config.weights[i])}</select>
        <div class="lbShare"><div><i></i></div><span></span></div>
        <span>${fmt(requests)}</span></div>`;
    }).join('');
    $('lbBackends').querySelectorAll('[data-lb-host]').forEach((el) => {
      el.onclick = () => {
        const i = +el.dataset.lbHost;
        config.down = config.down.includes(i) ? config.down.filter((n) => n !== i) : [...config.down, i];
        render();
      };
    });
    $('lbBackends').querySelectorAll('[data-lb-weight]').forEach((el) => {
      el.onchange = () => { config.weights[+el.dataset.lbWeight] = +el.value; render(); };
    });
    render();
  }
  function render() {
    const mode = config.strategy = $('lbPolicy').value;
    const offline = $('lbOffline').checked;
    const key = $('lbKey').value.trim();
    const valid = mode !== 'hash' || validKey(key);
    if (validKey(key)) config.key = key;
    $('lbKeyLabel').hidden = mode !== 'hash';
    $('lbHint').textContent = { roundRobin: ui.lbRoundHint, weighted: ui.lbWeightHint, hash: ui.lbHashHint }[mode];
    const { hits, sequence, fallback } = lbPreview(
      { config, offline }, count, inputs, $('lbShape').value, cursor?.api === api.id ? cursor : null
    );
    const alive = count - config.down.filter((i) => i < count).length;
    $('lbActive').textContent = (offline ? 0 : alive) + ' / ' + count;
    $('lbSequence').innerHTML = sequence.map((i) =>
      i < 0 ? '<b class="red">503</b>' : '<b style="color:' + tint(i) + '">' + machine(i) + '</b>'
    ).join('');
    hits.forEach((value, i) => {
      const row = $('lbRow' + i);
      const on = !config.down.includes(i);
      const button = row.querySelector('button');
      button.setAttribute('aria-pressed', String(on));
      button.textContent = on ? ui.lbIn : ui.lbOut;
      button.title = on ? ui.lbExcluded : ui.lbServing;
      row.querySelector('select').disabled = !on || mode !== 'weighted';
      row.classList.toggle('excluded', !on || offline);
      const share = Math.round(100 * value / 60);
      row.querySelector('i').style.width = share + '%';
      row.querySelector('.lbShare span').textContent = share + '%';
    });
    $('lbSave').disabled = $('lbSend').disabled = !valid;
    const note = $('lbFeedback');
    note.className = !valid || !alive || offline ? 'red' : fallback ? 'yellow' : '';
    note.textContent = !valid ? ui.lbKeyRequired : offline ? '503 · ' + ui.lbOffline
      : !alive ? '503 · ' + ui.lbUnavailable : fallback ? ui.lbFallback + ' · ' + fallback + '/60'
      : count === 1 ? ui.lbSingle : Math.max(...hits) === 60 ? ui.lbSkew : ui.lbToggle;
  }
  function apply(send) {
    if (processing) return toast(ui.pleaseWaitForTheCurrentRequest);
    const next = balancerModel.validate(config);
    checkpoint();
    node.balancer = next;
    node.offline = $('lbOffline').checked;
    if (count !== Math.min(max, trafficModel.sizeOf(api))) trafficModel.resize(api, count);
    activeEndpoint = route.id;
    latest = null;
    closeDialog();
    const message = 'LB #' + node.id + ' · ' + lbStrategyName(config.strategy) + ' → API #' + api.id;
    appendRecord(node.id, 'CONFIG', message);
    commit(message);
    if (send) sendRequest();
  }
  $('lbPolicy').onchange = $('lbShape').onchange = $('lbOffline').onchange = render;
  $('lbKey').oninput = render;
  $('lbMore').onclick = () => { if (count < max) { count++; rows(); } };
  $('lbLess').onclick = () => { if (count > 1) { count--; rows(); } };
  $('lbRemove').onclick = remove;
  $('lbFleet').onclick = () => window.belts.inspect(api);
  $('lbSave').onclick = () => apply(false);
  $('lbSend').onclick = () => apply(true);
  rows();
}
