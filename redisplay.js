'use strict';

// A wire grants access to Redis. A separate editable route makes the first call.
window.redisPlay = (() => {
  const panel = document.createElement('div');
  panel.id = 'redisPlay';
  panel.hidden = true;
  $('route').parentElement.after(panel);
  const dismissed = new Set();
  const session = (route, node) => [activeProject.id, route.id, node.id].join('/');
  const items = (node) => storeState.stores[node.id]?.items || [];

  function matches(route, alias) {
    const { source, variants } = machineHandlers.play(alias, route.redisPlay);
    return route.source === (route.language && route.language !== 'js' ? variants[route.language] : source);
  }

  function unused(route, node) {
    if (latest?.api === route.api && latest.traces.some((call) => call.id === node.id)) return false;
    const lib =
      route.language && route.language !== 'js' ? graph.libraries?.[route.language] : graph.library;
    const source = (lib || '') + '\n' + route.source;
    const names = [node.alias, 'redis_' + node.id];
    if (!route.language || route.language === 'js') {
      // Ignore comments and JSON strings in handwritten handlers.
      try {
        for (const token of acorn.tokenizer(source, { ecmaVersion: 'latest' }))
          if (token.type.label === 'name' && names.includes(token.value)) return false;
        return true;
      } catch {}
    }
    return !names.some((name) => new RegExp('\\b' + name + '\\b').test(source));
  }

  function select(route) {
    activeEndpoint = route.id;
    latest = null;
    updatePrototype();
  }

  // The console repeat selector belongs to the player. Only this click sends one sample.
  function once() {
    const repeat = $('repeat');
    const before = repeat.value;
    repeat.value = '1';
    try {
      // sendRequest reads the repeat count before its first await.
      return sendRequest().finally(refresh);
    } finally {
      repeat.value = before;
    }
  }

  function start(origin, node, kind) {
    const previous = graph.routes.find(
      (r) =>
        r.redisPlay?.origin === origin.id &&
        r.redisPlay.service === node.id &&
        r.redisPlay.kind === kind &&
        r.api === origin.api &&
        matches(r, node.alias)
    );
    if (previous) return select(previous);
    let path,
      prefix,
      suffix = 1;
    do {
      const name = kind + (suffix === 1 ? '' : '-' + suffix);
      path = '/' + node.alias + '/' + name;
      prefix = 'play:' + name + ':';
      suffix++;
    } while (
      graph.routes.some((r) => r.path === path) ||
      items(node).some(([key]) => key.startsWith(prefix))
    );
    const demo = { origin: origin.id, service: node.id, kind, prefix };
    const sample = json(kind === 'count' ? { key: 'a' } : { key: 'a', value: 1 });
    const route = {
      id: Math.max(...graph.routes.map((r) => r.id)) + 1,
      api: origin.api,
      method: 'POST',
      path,
      language: 'js',
      ...machineHandlers.play(node.alias, demo),
      input: sample,
      sample,
      redisPlay: demo,
    };
    checkpoint();
    graph.routes.push(route);
    activeEndpoint = route.id;
    latest = null;
    commit(ui.endpointSaved);
    return once();
  }

  function readPayload() {
    const sample = JSON.parse($('payload').value);
    if (!sample || typeof sample !== 'object' || Array.isArray(sample)) throw Error();
    return sample;
  }

  function refresh() {
    panel.hidden = true;
    if (!proto || graph.idLab || activeProject?.exercise != null || !graph.routes?.length) return;
    const route = endpoint(),
      demo = route.redisPlay;
    if (route.recipe && route.recipe.pattern !== 'custom') return;
    if (!graph.edges.some(([from, to]) => from === 0 && to === route.api)) return;
    const node = [...graph.edges]
      .reverse()
      .filter(([from]) => from === route.api)
      .map(([, to]) => findNode(to))
      .find(
        (n) =>
          n &&
          adapters[n.type] === 'redis' &&
          !n.offline &&
          /^redis(?:_\d+)?$/.test(n.alias) &&
          (demo ? demo.service === n.id : unused(route, n))
      );
    if (!node || dismissed.has(session(route, node))) return;
    if (demo && !matches(route, node.alias)) return;
    const count = demo?.kind === 'count';
    const result =
      latest?.api === route.api && latest.path === route.method + ' ' + route.path
        ? latest.out.body
        : null;
    const title = !demo
      ? ui.rdPlayReady
      : count
      ? ui.rdPlayCount
      : result?.saved === false
      ? ui.rdPlayKept
      : ui.rdPlayFirst;
    const button = (action, label) => `<button type="button" data-rd="${action}">${label}</button>`;
    const origin = demo && graph.routes.find((r) => r.id === demo.origin);
    let content;
    if (demo) {
      const data = items(node)
        .filter(([key]) => key.startsWith(demo.prefix))
        .sort(([a, x], [b, y]) => Number(b === result?.key) - Number(a === result?.key) || y.rev - x.rev)
        .slice(0, 2)
        .sort(([a], [b]) => a.localeCompare(b));
      content = `<div class="rdValues" aria-live="polite">${data
        .map(
          ([key, entry]) =>
            `<code${result?.key === key ? ' class="rdRecent"' : ''}><span>${esc(key)}</span><b>${esc(
              JSON.stringify(entry.value)
            )}</b></code>`
        )
        .join('')}</div>
        <div class="rdChoices">${button('again', count ? ui.rdPlayAgain : ui.rdPlayValue)}${button(
        'key',
        ui.rdPlayKey
      )}</div>
        <div class="rdLinks">${origin ? button('back', '‹ ' + ui.rdPlayBack) : ''}
          ${button('data', ui.rdPlayData)}${button('edit', ui.rdPlayCode)}</div>`;
    } else {
      content = `<p>${ui.rdPlayTry}</p><div class="rdChoices">
        ${button('count', ui.rdPlayCount)}${button('first', ui.rdPlayFirst)}</div>`;
    }
    panel.innerHTML = `<div class="rdHead"><img src="${sprite(node.type)}" alt="">
      <b>${esc(node.alias)}</b><span>${title}</span>
      <button data-rd="dismiss" aria-label="${esc(ui.close)}">${icon(
      'close',
      14
    )}</button></div>${content}`;
    panel.hidden = false;
    panel.onclick = (event) => {
      const action = event.target.closest('[data-rd]')?.dataset.rd;
      if (!action || processing || route !== endpoint()) return;
      if (action === 'dismiss') {
        dismissed.add(session(route, node));
        panel.hidden = true;
      } else if (action === 'back') select(origin);
      else if (action === 'data') inspectStore(node.id);
      else if (action === 'edit') $('handler').click();
      else if (!demo) start(route, node, action);
      else {
        try {
          const input = readPayload();
          if (action === 'key') input.key = input.key === 'a' ? 'b' : 'a';
          else if (!count) input.value = input.value === 1 ? 2 : 1;
          if (action === 'key' || !count) $('payload').value = json(input);
          once();
        } catch {
          $('payload').focus();
          toast(ui.enterAJsonObjectOrArray);
        }
      }
    };
  }
  return { refresh };
})();
window.redisPlay.refresh();
