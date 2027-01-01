function drawReplay(container, result, options = {}) {
  const { frames, failure, limited } = result;
  container.classList.add('rpReplay');
  if (!frames.length) {
    container.innerHTML = `<div class="rpPanel">${ui.rpEmpty} ${limited ? ui.rpLimit : ''}</div>`;
    return () => {};
  }
  const terms = {
    request: ui.rpRequest,
    message: ui.rpMessage,
    timer: ui.rpTimer,
    restart: ui.rpRestart,
    crash: ui.rpCrash,
    cut: ui.rpCut,
    heal: ui.rpHeal,
    skew: ui.rpSkew,
    timeout: ui.rpTimeout,
    down: ui.rpDown,
    delivered: ui.rpDelivered,
    dropped: ui.rpDropped,
    lost: ui.rpLost,
    blocked: ui.rpBlocked,
    pending: ui.rpPending,
    ok: ui.rpOk,
  };
  const label = (key) => (Object.hasOwn(terms, key) ? terms[key] : esc(key || '–'));
  const color = (key) =>
    ['down', 'dropped', 'lost', 'blocked', 'crash', 'timeout', 'cut'].includes(key)
      ? 'rpBad'
      : ['restart', 'ok', 'delivered', 'heal'].includes(key)
      ? 'rpGood'
      : 'rpNeutral';
  const ms = (t) => (Number.isFinite(t) ? nfmt(t) + ' ms' : '–');
  const show = (v) => (v === undefined ? '–' : esc(json(v)));
  const route = (e) => {
    const from = e.from || (e.type === 'request' ? ui.rpClient : '');
    return (from ? esc(from) + ' → ' : '') + esc(e.to || '') + (e.id != null ? ' #' + esc(e.id) : '');
  };
  const payload = (e) => (e.type === 'skew' ? ms(e.ms) : e.data !== undefined ? show(e.data) : route(e));
  const last = frames.length - 1;
  const hasFailure = Number.isInteger(failure) && failure >= 0 && failure <= last;
  const clamp = (i) => Math.min(last, Math.max(0, i));
  let index = clamp(Number.isInteger(options.index) ? options.index : 0);
  let node,
    pinned,
    timer,
    closed = false;
  const find = (name) => container.querySelector('.rp' + name);
  const stream = frames
    .map(
      ({ event: e, violation, outcome }, i) => `
    <button type="button" data-frame="${i}" class="rpEvent" title="${esc(violation || label(outcome))}">
      <time>${ms(e.at)}</time><b>${label(e.type)}</b><span>${route(e)}</span>
      <i class="${violation ? 'rpBad' : color(outcome)}">${violation ? '!' : '●'}</i>
    </button>`
    )
    .join('');
  container.innerHTML = `<div class="rpControls">
    <button type="button" class="rpBack" title="${ui.rpBack}" aria-label="${ui.rpBack}">◀</button>
    <button type="button" class="rpPlay"></button>
    <button type="button" class="rpNext" title="${ui.rpNext}" aria-label="${ui.rpNext}">▶</button>
    <div class="rpReadout"></div>
    ${
      hasFailure
        ? `<button type="button" class="rpFailure">⚑ ${ui.rpFailure} · ${failure + 1}</button>`
        : ''
    }
    <div class="rpTrack">
      <input type="range" class="rpRange" aria-label="${
        ui.rpFrame
      }" min="0" max="${last}" value="${index}" step="1" ${last ? '' : 'disabled'}>
      ${hasFailure ? `<i style="left:${(100 * failure) / Math.max(1, last)}%"></i>` : ''}
    </div>
  </div>
  <div class="rpAlert" role="status" hidden></div>
  <div class="rpLayout">
    <section class="rpPanel rpMap">
      <div class="rpRoute"></div>
      <div class="rpTopology"></div>
      <div class="rpInspector"></div>
    </section>
    <section class="rpPanel rpStream">
      <h3>${ui.rpEvents} <small>${frames.length}</small></h3>
      <div class="rpList">${stream}</div>
      <div class="rpDetails"></div>
    </section>
    <section class="rpPanel rpPending"></section>
    <section class="rpPanel rpRequests"></section>
  </div>
  ${limited ? `<small>${ui.rpLimit}</small>` : ''}`;
  const items = find('List').children;
  const range = find('Range');
  let activeItem;

  // Both the arc and the cards use the same evenly spaced columns, including the client.
  function topology({ event: e, world, outcome }) {
    const ids = Object.keys(world.nodes);
    node = ids.includes(pinned) ? pinned : ids.includes(e.to) ? e.to : ids[0];
    const from = e.from ? ids.indexOf(e.from) + 1 : e.type === 'request' ? 0 : ids.indexOf(e.to) + 1;
    const to = ids.indexOf(e.to) + 1;
    const x1 = from * 64 + 32,
      x2 = to * 64 + 32,
      columns = ids.length + 1;
    const arc =
      from === to
        ? `M${x1 - 6} 48 C${x1 - 48} -6 ${x2 + 48} -6 ${x2 + 6} 48`
        : `M${x1} 48 C${x1} -5 ${x2} -5 ${x2} 48`;
    const status = color(outcome || e.type);
    const broken = ['dropped', 'lost', 'blocked', 'down'].includes(outcome);
    const flight = ['message', 'request'].includes(e.type);
    const outcomeTag = outcome && outcome !== e.type ? `<b class="${status}">${label(outcome)}</b>` : '';
    find('Route').innerHTML = `<strong>${label(e.type)}</strong><span>${route(e)}</span>${outcomeTag}`;
    const cuts = world.cuts.map((pair) => esc(pair.replace('>', ' → ')));
    find('Topology').innerHTML = `<div class="rpLanes" style="--lanes:${columns}">
      <svg class="${status}" viewBox="0 0 ${
      64 * columns
    } 54" preserveAspectRatio="none" aria-hidden="true">
        <path d="${arc}" fill="none" stroke="currentColor" stroke-width="2" vector-effect="non-scaling-stroke" ${
      broken ? 'stroke-dasharray="5 4"' : ''
    }/>
        ${
          broken
            ? `<path d="M${
                (x1 + x2) / 2 - 5
              } 3 l10 10 m-10 0 l10 -10" stroke="currentColor" stroke-width="3"/>`
            : `<path d="M${x2 + (from === to ? 6 : 0)} 53 l-5 -9 h10 z" fill="currentColor"/>`
        }
        ${
          flight
            ? `<rect class="rpPacket" x="-5" y="-5" width="10" height="10" rx="2" fill="currentColor" stroke="#101426">
          <animateMotion path="${arc}" dur=".55s" rotate="auto" keyTimes="0;1" calcMode="linear" keyPoints="0;${
                broken ? 0.45 : 1
              }" fill="freeze"/>
        </rect>`
            : ''
        }
      </svg>
      <div class="rpNodes"><span class="rpClient">${ui.rpClient}</span>
        ${ids
          .map((id) => {
            const up = world.nodes[id].up;
            return `<button type="button" data-node="${esc(id)}" title="${ui.netDirection}" aria-pressed="${
              node === id
            }" class="rpNode">
            <strong>${esc(id)}</strong><span class="${up ? 'rpGood' : 'rpBad'}">● ${
              up ? ui.rpUp : ui.rpDown
            }</span>
          </button>`;
          })
          .join('')}
      </div></div>
      ${cuts.length ? `<div class="rpCuts">${ui.rpCuts} · ${cuts.join(' · ')}</div>` : ''}`;
    inspect(world);
  }
  function inspect(world) {
    const info = world.nodes[node];
    if (!info) return;
    find('Inspector').innerHTML = `<div class="rpHeading"><b>${ui.rpNode} ${esc(node)}</b><small>${
      ui.rpClock
    } ${info.skew > 0 ? '+' : ''}${ms(info.skew)}</small></div>
      <div class="rpPair">
        <div><small>${ui.rpState}</small><pre>${show(info.state)}</pre></div>
        <div><small>${ui.rpDisk}</small><pre>${show(info.disk)}</pre></div>
      </div>`;
  }
  function details({ event: e, logs }) {
    find('Details').innerHTML = `<div class="rpPair">
      <div><small>${ui.rpPayload} · #${esc(e.serial)}</small><pre>${payload(e)}</pre></div>
      <div><small>${ui.rpLogs}</small><pre>${esc(logs.join('\n') || '–')}</pre></div>
    </div>`;
  }
  function pending(queue) {
    const editable = (e) => !!options.edit && (e.type === 'message' || e.type === 'timer') && !e.drop;
    const rows = queue
      .map(
        (e) => `<div class="rpQueued">
      <div><b>${ms(e.at)}</b> · ${label(e.type)} · ${route(e)} <small>#${esc(e.serial)}</small>
        ${e.data !== undefined ? `<code>${esc(JSON.stringify(e.data))}</code>` : ''}
        ${e.drop ? `<span class="rpBad">${label(e.drop)}</span>` : ''}
      </div>
      ${
        editable(e)
          ? `<div class="rpEdits">
        <button type="button" data-delay="${esc(e.serial)}" title="${ui.rpDelay}">+10 ms</button>
        <button type="button" data-drop="${esc(e.serial)}" class="rpBad">${ui.rpDrop}</button>
      </div>`
          : ''
      }
    </div>`
      )
      .join('');
    find('Pending').innerHTML = `<h3>${ui.rpQueue} <small>${queue.length}</small></h3>
      ${queue.some(editable) ? `<small>${ui.rpQueueHint}</small>` : ''}
      <div class="rpRows">${rows || `<small>${ui.rpNoQueue}</small>`}</div>`;
  }
  function history(requests) {
    find('Requests').innerHTML = `<h3>${ui.rpHistory} <small>${requests.length}</small></h3>
      <div class="rpRows">${
        requests
          .slice()
          .reverse()
          .map(
            (r) => `<div class="rpRequest">
        <div class="rpHeading"><b>#${esc(r.id)} → ${esc(r.to)}</b>
          <span>${ms(r.start)} → ${ms(r.end)}</span><strong class="${color(r.status)}">${label(
              r.status
            )}</strong>
        </div>
        <code>${ui.rpInput} · ${esc(JSON.stringify(r.data) ?? '–')}</code>
        ${
          r.status === 'ok' ? `<code>${ui.rpResult} · ${esc(JSON.stringify(r.value) ?? '–')}</code>` : ''
        }
      </div>`
          )
          .join('') || `<small>${ui.rpNoHistory}</small>`
      }</div>`;
  }

  function paint() {
    const frame = frames[index],
      { world, violation } = frame;
    range.value = index;
    range.setAttribute('aria-valuetext', ui.rpFrame + ' ' + (index + 1) + ' · ' + ms(world.time));
    find('Back').disabled = index === 0;
    find('Next').disabled = index === last;
    find('Play').disabled = !last;
    find('Readout').innerHTML = `<b>${ms(world.time)}</b> · ${ui.rpFrame} ${index + 1} / ${
      frames.length
    }`;
    find('Alert').hidden = !violation;
    find('Alert').textContent = violation;
    activeItem?.removeAttribute('aria-current');
    activeItem = items[index];
    activeItem.setAttribute('aria-current', 'step');
    const list = find('List');
    const top = activeItem.offsetTop;
    if (top < list.scrollTop || top + activeItem.offsetHeight > list.scrollTop + list.clientHeight)
      list.scrollTop = top - list.clientHeight / 2 + activeItem.offsetHeight / 2;
    topology(frame);
    details(frame);
    pending(world.queue);
    history(world.history);
  }
  function stop() {
    clearInterval(timer);
    timer = undefined;
    find('Play').textContent = '▶ ' + ui.rpPlay;
  }
  function go(i, playing = false) {
    if (closed) return;
    index = clamp(i);
    if (!playing || index === last || index === failure) stop();
    paint();
    options.onChange?.(index);
  }
  function play() {
    if (timer !== undefined) return stop();
    if (index === last) go(0);
    if (closed) return;
    find('Play').textContent = 'Ⅱ ' + ui.rpPause;
    timer = setInterval(() => {
      if (!container.isConnected) return dispose();
      go(index + 1, true);
    }, 800);
  }
  function click(event) {
    const b = event.target.closest('button');
    if (!b || closed) return;
    const { node: id, frame, delay, drop } = b.dataset;
    if (b === find('Play')) play();
    else if (b === find('Back')) go(index - 1);
    else if (b === find('Next')) go(index + 1);
    else if (b === find('Failure')) go(failure);
    else if (frame !== undefined) go(Number(frame));
    else if (id) {
      stop();
      pinned = pinned === id ? null : id;
      node = pinned || frames[index].event.to;
      container
        .querySelectorAll('[data-node]')
        .forEach((el) => el.setAttribute('aria-pressed', String(el.dataset.node === node)));
      inspect(frames[index].world);
    } else if (delay !== undefined || drop !== undefined) {
      stop();
      options.edit?.(Number(delay ?? drop), delay !== undefined ? 10 : null);
    }
  }
  function dispose() {
    closed = true;
    clearInterval(timer);
    container.removeEventListener('click', click);
    range.oninput = null;
  }
  container.addEventListener('click', click);
  range.oninput = () => go(Number(range.value));
  stop();
  paint();
  return dispose;
}
