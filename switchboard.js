'use strict';

// The board is edited in project space. Animation, probes and deployed handlers
// use the same integer clock. No wall-clock time enters a circuit.
window.signalWorkshop = (() => {
  const doc = circuitLab,
    sim = signalModel;
  const titles = {
    once: ui.sigOnce,
    pair: ui.sigPair,
    copy: ui.sigCopy,
    window: ui.sigWindow,
    free: ui.sigFree,
  };
  const goals = {
    once: ui.sigGoalOnce,
    pair: ui.sigGoalPair,
    copy: ui.sigGoalCopy,
    window: ui.sigGoalWindow,
    free: ui.sigGoalFree,
  };
  const hints = {
    once: ui.sigHintOnce,
    pair: ui.sigHintPair,
    copy: ui.sigHintCopy,
    window: ui.sigHintWindow,
    free: ui.sigHintFree,
  };
  const names = {
    source: ui.sigSource,
    memory: ui.sigMemory,
    count: ui.sigCount,
    delay: ui.sigDelay,
    gate: ui.sigGate,
    lamp: ui.sigLamp,
  };
  const help = {
    source: ui.sigSrcHelp,
    memory: ui.sigMemoryHelp,
    count: ui.sigCountHelp,
    delay: ui.sigDelayHelp,
    gate: ui.sigGateHelp,
    lamp: ui.sigLampHelp,
  };
  const lessons = {
    once: ui.sigCauseOnce,
    pair: ui.sigCausePair,
    copy: ui.sigCauseCopy,
    window: ui.sigCauseWindow,
  };
  const labels = {
    send: ui.sigSent,
    open: ui.sigUpper,
    closed: ui.sigLower,
    first: ui.sigNew,
    seen: ui.sigAgain,
    delay: ui.sigDelay,
    wait: ui.sigWait,
    fire: ui.sigFired,
    reset: ui.sigResetEvent,
    lamp: ui.sigLamp,
  };
  const tones = { A: '#ffd16a', B: '#50daff', C: '#f499e8' };
  const portName = (n, out) =>
    n.type === 'memory'
      ? out
        ? ui.sigAgain
        : ui.sigNew
      : n.type === 'gate'
      ? out
        ? ui.sigLower
        : ui.sigUpper
      : ui.sigOut;
  const fork = (n) => n.type === 'memory' || n.type === 'gate';
  const art = (type, lit = false) => `<img src="${signalSprite(type, lit)}" draggable="false" alt="">`;
  const keyTag = (key, seen = true) =>
    `<i class="sgKey ${seen ? '' : 'sgFuture'}" style="--sig:${tones[key]}">${key}</i>`;
  const tool = (name, title, content) =>
    `<button id="sg${name}" title="${title}" aria-label="${title}">${content}</button>`;
  function open() {
    if (!proto || processing || examActive()) return;
    const project = graph;
    const book = doc.read(graph.circuits),
      libraryKey = 'signalTemplatesV1';
    const saved = localProjectData(libraryKey, []);
    const undoStack = {},
      redoStack = {},
      timeline = [];
    // Trying the built-in oscillator should never overwrite a saved free build.
    const loopPreviews = new WeakSet();
    let mode,
      board,
      state,
      plan = [],
      pattern = '',
      clock,
      elapsed = 0,
      speed = 1,
      playing = false,
      probing = false,
      key = 'A',
      selected = null,
      port = null,
      wire = -1,
      placing = '',
      dragging,
      verdict,
      notice = '',
      guided = false,
      preview = null;
    studio(
      art('lamp', true) + ' ' + ui.sigEntry,
      `<div id="signalLab">
      <div class="sgTabs" id="sgTabs"></div>
      <div class="sgMain">
        <div class="sgWorkspace">
          <div class="sgBar">
            ${tool('Undo', ui.sigUndo, icon('undo', 17))}${tool('Redo', ui.sigRedo, icon('undo', 17))}
            ${tool('Reset', ui.sigRestore, icon('reset', 17))}
            <span class="sgDivider"></span>
            <b id="sgTimer"></b><small id="sgInflight"></small>
            <span class="grow"></span>
            ${tool('Clear', ui.sigClear, '↺ ' + ui.sigClearBtn)}
            ${tool('Back', ui.sigReturn, '│◂')}
            ${tool('Play', ui.rpPlay, icon('play', 16))}
            ${tool('Step', ui.sigStep, '▸│')}
            ${tool('Speed', ui.sigSpeed, '1×')}
          </div>
          <div id="sgStage">
            <svg id="sgWires"></svg>
            <div id="sgPieces"></div><div id="sgPluses"></div>
            <div id="sgTape" hidden></div><div id="sgHover" hidden></div><div id="sgNote" role="status" hidden></div>
          </div>
          <div id="sgInspector"></div>
          <div id="sgPalette">${Object.keys(names)
            .filter((t) => t !== 'source')
            .map(
              (t) => `<button data-tool="${t}" title="${help[t]}">${art(t)}<b>${names[t]}</b></button>`
            )
            .join('')}</div>
        </div>
        <div class="sgAside">
          <section id="sgGoal">
            <div id="sgTask"></div>
            <div class="sgPattern"><label>${ui.sigSent}</label><div id="sgInputs"></div></div>
            <div class="sgPattern" id="sgWanted"><label>${
              ui.sigNeed
            }</label><div id="sgTargets"></div></div>
            <div class="sgPattern"><label>${ui.sigGot}</label><div id="sgActual"></div></div>
            <div id="sgVerdict" aria-live="polite"></div><div id="sgLesson" hidden></div>
            <div class="sgActions"><button id="sgTest"></button><button id="sgNext" hidden></button></div>
            <button id="sgCase" hidden></button>
            <details id="sgTips"><summary>${ui.sigHint}</summary><div></div></details>
          </section>
          <section id="sgManual">
            <b>${ui.sigPulse}</b><div class="sgKeys">${Object.keys(tones)
        .map((k) => `<button data-send="${k}" style="--sig:${tones[k]}">${k}<span>↗</span></button>`)
        .join('')}</div>
            <small>${ui.sigSentHint}</small>
            <details id="sgPatternLab"><summary>${ui.sigCustomPulse}</summary>
            <small>${ui.sigPatternHint}</small>
            <div><input id="sgPattern" maxlength="64" spellcheck="false" aria-label="${ui.sigSample}">
              ${tool('PatternRun', ui.sigCustomPulse, icon('play', 15))}</div></details>
            <div id="sgActivity"></div>
          </section>
          <section id="sgUse">
            <button id="sgLibrary">${icon('box', 16)}${ui.sigBlueprints}</button>
            <button id="sgDeploy" title="${ui.sigDeployHelp}">${icon('code', 17)}${ui.sigDeploy}</button>
          </section>
        </div>
      </div>
      <div id="sgDrawer" hidden>
        <section>
          <div class="sgBar"><b>${ui.sigBlueprints}</b><span class="grow"></span>${tool(
        'Hide',
        ui.close,
        icon('close')
      )}</div>
          <small>${ui.sigLibraryHelp} ${ui.sigInsertHelp}</small>
          <div class="sgBar"><input id="sgName" maxlength="30" aria-label="${ui.sigName}" placeholder="${
        ui.sigName
      }"><button id="sgSave">${ui.sigSave}</button></div>
          <div id="sgSaved"></div>
        </section>
      </div>
    </div>`
    );
    const lab = $('signalLab'),
      stage = $('sgStage'),
      wires = $('sgWires');
    const alive = () => lab.isConnected && $('modal').open && project === graph;
    const find = (id) => board.nodes.find((n) => n.id === id);
    const occupied = (x, y) => board.nodes.find((n) => n.x === x && n.y === y);
    const q = (s) => lab.querySelector(s);
    const clamp = (n, max) => Math.max(0, Math.min(max, n));
    const location = (x, y) => `left:${(100 * (x + 0.5)) / 7}%;top:${(100 * (y + 0.5)) / 5}%`;
    function persist() {
      if (project !== graph) return;
      book.mode = mode;
      if (!loopPreviews.has(board)) book.boards[mode] = board;
      project.circuits = structuredClone(book);
      persistProject();
    }
    let clearNotice;
    function tell(text) {
      clearTimeout(clearNotice);
      $('sgNote').hidden = !text;
      $('sgNote').textContent = text;
      if (text)
        clearNotice = setTimeout(() => {
          if (alive()) $('sgNote').hidden = true;
        }, 3200);
    }
    function pause() {
      clearTimeout(clock);
      playing = false;
      if (alive() && state) controls();
    }
    function untouch() {
      selected = null;
      port = null;
      wire = -1;
      placing = '';
      preview = null;
    }
    function controls() {
      $('sgPlay').innerHTML = icon(playing ? 'pause' : 'play', 16);
      $('sgPlay').title = playing ? ui.rpPause : ui.rpPlay;
      $('sgPlay').setAttribute('aria-label', $('sgPlay').title);
      $('sgUndo').disabled = !undoStack[mode]?.length;
      $('sgRedo').disabled = !redoStack[mode]?.length;
      $('sgSpeed').textContent = speed + '×';
      $('sgStep').disabled = state.limited;
      $('sgBack').disabled = !timeline.length;
      $('sgLesson').hidden = !verdict?.passed;
      $('sgLesson').textContent = lessons[mode] || '';
      $('sgPlay').disabled = state.limited;
      $('sgTimer').innerHTML = '<span>' + ui.sigTick + ' </span>' + pad(state.time);
      $('sgInflight').textContent = state.pending.length ? ui.sigTimer + ' ' + state.pending.length : '';
      $('sgNext').hidden = !verdict?.passed;
      $('sgNext').textContent = mode === 'window' ? ui.sigToFree : ui.next + ' ›';
      $('sgCase').hidden = !verdict?.pattern || verdict.pattern === pattern;
      $('sgCase').textContent = ui.sigTryCase + ' · ' + (verdict?.pattern || '');
      $('sgTest').innerHTML = icon('play', 14) + (mode === 'free' ? ui.sigLoopBtn : ui.sigCheck);
      $('sgTips').querySelector('div').textContent = hints[mode];
      $('sgVerdict').textContent = notice;
      $('sgVerdict').className = verdict ? (verdict.passed ? 'sgOk' : 'sgFail') : '';
    }
    function clear() {
      pause();
      state = sim.start();
      timeline.length = 0;
      plan = [];
      elapsed = 0;
      probing = false;
      pattern = '';
      verdict = null;
      notice = '';
      tell('');
      draw();
    }
    function tabs() {
      $('sgTabs').innerHTML = doc.names
        .map(
          (name, i) =>
            `<button data-mode="${name}" aria-pressed="${mode === name}"><i>${
              name === 'free' ? '✦' : book.done[name] ? '✓' : i + 1
            }</i>${titles[name]}</button>`
        )
        .join('');
      $('sgTask').textContent = goals[mode];
      $('sgWanted').hidden = mode === 'free';
      $('sgTips').open = mode === 'free';
    }
    function switchTo(name, auto = true) {
      pause();
      state = sim.start();
      mode = name;
      board = book.boards[name] || doc.fresh(name);
      undoStack[mode] ??= [];
      redoStack[mode] ??= [];
      guided = mode === 'once' || mode === 'pair';
      $('sgPattern').value = doc.example[mode];
      untouch();
      tabs();
      clear();
      persist();
      if (auto && mode !== 'free') test();
    }
    function change(next, focus = null, tryIt = false, keep = false, demo = false) {
      let valid;
      try {
        valid = sim.validate(next);
      } catch {
        tell(ui.sigBadWire);
        return false;
      }
      if (JSON.stringify(valid) === JSON.stringify(board)) return false;
      const stack = undoStack[mode];
      stack.push(board);
      if (stack.length > 60) stack.shift();
      if (demo || (keep && loopPreviews.has(board))) loopPreviews.add(valid);
      redoStack[mode] = [];
      board = valid;
      untouch();
      selected = focus;
      persist();
      if (keep && !probing) {
        timeline.length = 0;
        verdict = null;
        notice = '';
        draw();
      } else {
        clear();
        if (tryIt && mode !== 'free') test();
      }
      return true;
    }
    function rewind(back) {
      const a = back ? undoStack : redoStack,
        b = back ? redoStack : undoStack;
      if (!a[mode].length) return;
      b[mode].push(board);
      board = a[mode].pop();
      untouch();
      clear();
      persist();
    }
    function test(sequence = doc.example[mode]) {
      clear();
      probing = true;
      pattern = sequence;
      plan = [...pattern];
      notice = ui.sigRunning;
      $('sgTips').open = false;
      resume();
    }
    function send(k) {
      if (probing || verdict || state.limited) clear();
      key = k;
      verdict = null;
      pattern += k;
      notice = '';
      plan.push(k);
      if (!playing) resume();
      if (!board.wires.some((w) => find(w.from).type === 'source')) tell(ui.sigOnlySignal);
    }
    function completed() {
      probing = false;
      verdict = doc.verify(mode, board);
      if (verdict?.passed) {
        book.done[mode] = true;
        tabs();
        persist();
        notice = '✓ ' + ui.sigPass;
        beep(890, 0.09);
      } else if (verdict) {
        const mismatch = verdict.pattern !== pattern;
        notice = mismatch
          ? ui.sigMismatch
          : !state.outputs.length
          ? ui.sigMissing
          : mode === 'once' && state.outputs.filter((e) => e.key === 'A').length > 1
          ? ui.sigDuplicate
          : ui.sigRetry;
        $('sgTips').open = mode === 'once' && board.nodes.length === 2;
      }
    }
    function advance() {
      if (!alive()) return pause();
      remember();
      const k = plan.shift();
      sim.tick(board, state, k && k !== '.' ? [k] : []);
      elapsed++;
      if (state.events.some((e) => e.kind === 'lamp')) beep(640 + (state.outputs.length % 5) * 50, 0.07);
      else if (k && k !== '.') beep(320, 0.035);
      const idle = !plan.length && !state.pending.length;
      if (state.limited || (!idle && elapsed >= 64)) {
        notice = state.limited ? ui.sigLimit : ui.sigLoop;
        if (state.limited) probing = false;
        elapsed = 0;
        pause();
      } else if (idle) {
        if (probing) completed();
        elapsed = 0;
        pause();
      }
      paint();
      if (playing) schedule();
    }
    function schedule() {
      clearTimeout(clock);
      clock = setTimeout(advance, period());
    }
    function period() {
      return Math.round(390 / speed);
    }
    function resume() {
      playing = true;
      if (!plan.length && !state.pending.length) {
        plan = [key];
        pattern += key;
      }
      advance();
    }
    function playStep() {
      pause();
      if (!plan.length && !state.pending.length) {
        if (verdict) clear();
        plan = [key];
        pattern += key;
        verdict = null;
        notice = '';
      }
      advance();
    }

    function showPattern() {
      const last = state.outputs.slice(-9);
      const seq = pattern || doc.example[mode];
      $('sgInputs').innerHTML = Array.from(seq.slice(-13), (c, i) =>
        c === '.' ? '<small>·</small>' : keyTag(c, !!pattern && (!probing || i < state.time))
      ).join('');
      $('sgTargets').innerHTML =
        doc
          .expected(mode, seq)
          .slice(-9)
          .map((t) => keyTag(t.key))
          .join('') || '–';
      $('sgActual').innerHTML =
        (state.outputs.length > 9 ? '…' : '') +
        (last
          .map(
            (t) =>
              `<span title="${ui.sigTick} ${t.time}">${keyTag(t.key)}<small>${t.time}</small></span>`
          )
          .join('') || '–');
      showTrace();
    }
    function remember() {
      // Outputs are append-only. Store their length instead of copying the
      // entire lamp history on every tick of a circuit with feedback.
      timeline.push({
        state: structuredClone({ ...state, outputs: state.outputs.length }),
        plan: [...plan],
        pattern,
        key,
        elapsed,
        probing,
      });
      if (timeline.length > 64) timeline.shift();
    }
    function backTo(time = state.time - 1) {
      const i = timeline.findIndex((frame) => frame.state.time === time);
      if (i < 0) {
        if (time === state.time) {
          pause();
          paint();
        }
        return;
      }
      pause();
      const frame = timeline[i];
      timeline.length = i;
      frame.state.outputs = state.outputs.slice(0, frame.state.outputs);
      ({ state, plan, pattern, key, elapsed, probing } = frame);
      verdict = null;
      notice = '';
      paint();
    }
    function showTrace() {
      const frames = [...timeline.slice(-10).map((s) => s.state), state].filter((s) => s.time);
      const events = frames.flatMap((s) => s.events.map((e) => ({ ...e, time: s.time })));
      const log = events.slice(-4);
      $('sgActivity').innerHTML = log
        .map((e) => {
          const node = find(e.id);
          const branches = board.wires.filter((w) => w.from === e.id && w.out === e.out).length;
          const blocked = e.out !== null && !branches;
          const verb =
            e.kind === 'lamp' ? ui.sigTraceLamp : e.kind === 'delay' ? ui.sigTraceDelay : labels[e.kind];
          return `<button data-tick="${e.time}" title="${ui.sigWatch}">
          <time>${pad(e.time)}</time>${keyTag(e.key)}<span>${names[node.type]} · ${verb}
          ${
            blocked
              ? `<em> · ${ui.sigBlocked}</em>`
              : branches > 1
              ? ' · ' + ui.sigSplit + ' ×' + branches
              : ''
          }</span></button>`;
        })
        .join('');
      const tape = $('sgTape');
      tape.hidden =
        board.nodes.some((n) => n.y === 0) || !frames.length || placing || !!port || !!dragging;
      if (!tape.hidden)
        tape.innerHTML = frames
          .slice(-Math.min(10, Math.floor((stage.clientWidth - 16) / 42)))
          .map((s) => {
            const flashed = s.events.some((e) => e.kind === 'lamp');
            const evt = s.events.find((e) => e.kind === 'lamp') || s.events.at(-1);
            const color = evt ? tones[evt.key] : '#646e8f';
            return `<button data-tick="${s.time}" class="${
              flashed ? 'sgFlash' : ''
            }" style="--sig:${color}" aria-current="${s === state}" aria-label="${ui.sigTick} ${
              s.time
            }" title="${ui.sigWatch} · ${s.time}">
          <small>${pad(s.time)}</small>${evt ? art(find(evt.id).type, flashed) : '·'}
        </button>`;
          })
          .join('');
    }
    function customPattern() {
      const seq = $('sgPattern').value.trim().toUpperCase();
      if (!/^[ABC.]{1,64}$/.test(seq)) return tell(ui.sigPatternError);
      clear();
      plan = [...seq];
      pattern = seq;
      resume();
    }
    function piece(n) {
      const outlet = (out) =>
        `<button class="sgPort sgRight sgP${out}" data-out="${out}" data-owner="${n.id}" aria-label="${
          names[n.type]
        } · ${portName(n, out)}" title="${portName(n, out)}"></button>`;
      const hasReset = n.type === 'count' || n.type === 'memory';
      return `<div class="sgPiece ${fork(n) ? 'sgFork' : ''}" style="${location(
        n.x,
        n.y
      )}" data-piece="${n.id}">
        <button class="sgFace" data-block="${n.id}" title="${help[n.type]}" aria-label="${
        names[n.type]
      } ${n.id}">
          ${art(n.type, n.open)}<span>${names[n.type]}</span>
        </button>
        <small class="sgValue"></small><small class="sgBurst"></small>
        ${
          n.type === 'source'
            ? ''
            : `<button class="sgPort sgLeft" data-in="${n.id}" title="${ui.sigIn}" aria-label="${
                names[n.type]
              } · ${ui.sigIn}"></button>`
        }
        ${n.type === 'lamp' ? '' : outlet(0) + (fork(n) ? outlet(1) : '')}
        ${
          hasReset
            ? `<button class="sgPort sgReset" data-reset="${n.id}" title="${ui.reset}" aria-label="${
                names[n.type]
              } · ${ui.reset}">↺</button>`
            : ''
        }
      </div>`;
    }
    function nodeState(n) {
      const box = q('[data-piece="' + n.id + '"]');
      const cell = state.cells[n.id] || {};
      const e = state.events.findLast((e) => e.id === n.id);
      const waiting = state.pending.filter((p) => p.from === n.id);
      const lit =
        n.type === 'gate'
          ? n.open
          : !!e ||
            (n.type === 'memory' && Object.values(cell).some(Boolean)) ||
            (n.type === 'delay' && waiting.length > 0);
      const image = box.querySelector('img'),
        face = box.querySelector('.sgFace');
      const src = signalSprite(n.type, lit);
      if (image.getAttribute('src') !== src) image.src = src;
      box.classList.toggle('sgActive', n.id === selected);
      box.classList.toggle('sgLit', !!e && e.kind !== 'seen');
      box.classList.toggle('sgReady', !!port && n.type !== 'source');
      const keyOf = e?.key || key;
      box.style.setProperty('--shine', tones[keyOf]);
      const values = {
        source: e?.key || key,
        lamp: '× ' + Object.values(cell).reduce((s, v) => s + v, 0),
        gate: n.open ? ui.sigUpper : ui.sigLower,
        delay: '+' + n.n,
        count: (cell[keyOf] || 0) + ' / ' + n.n,
        memory:
          Object.keys(cell)
            .filter((k) => cell[k])
            .join('') || '–',
      };
      box.querySelector('.sgValue').textContent = values[n.type];
      const burst = box.querySelector('.sgBurst');
      burst.textContent = e ? labels[e.kind] + ' ' + e.key : '';
      burst.hidden = !e;
      for (const p of box.querySelectorAll('[data-out]')) {
        const out = +p.dataset.out;
        p.classList.toggle('sgArmed', port?.from === n.id && port.out === out);
        p.classList.toggle('sgLive', e?.out === out || (n.type === 'gate' && out === +!n.open));
      }
      face.setAttribute('aria-pressed', String(n.id === selected));
    }
    // Socket positions come from the actual DOM, so traces and touch targets
    // stay aligned when the player resizes the window or rotates a phone.
    function socket(el) {
      const a = el.getBoundingClientRect(),
        b = stage.getBoundingClientRect();
      return {
        x: a.left + a.width / 2 - b.left - stage.clientLeft,
        y: a.top + a.height / 2 - b.top - stage.clientTop,
      };
    }
    function path(a, b, reset = false) {
      const dx = b.x - a.x,
        dy = b.y - a.y,
        arm = clamp(Math.abs(dx) / 2, 86);
      if (dx > 9 && !reset)
        return `M${a.x},${a.y} C${a.x + arm},${a.y} ${b.x - arm},${b.y} ${b.x},${b.y}`;
      const h = Math.min(32, stage.clientWidth / 34),
        right = Math.min(stage.clientWidth - 8, a.x + h),
        left = reset ? b.x : Math.max(8, b.x - h);
      if (reset && a.y > b.y + 18)
        return `M${a.x},${a.y} C${right + h},${a.y} ${b.x},${b.y + h * 2} ${b.x},${b.y}`;
      const y =
        Math.abs(dy) < 30
          ? clamp(
              a.y + (a.y > stage.clientHeight * 0.66 ? -1 : 1) * stage.clientHeight * 0.102,
              stage.clientHeight - 6
            )
          : (a.y + b.y) / 2;
      return `M${a.x},${a.y} C${right},${a.y} ${right},${y} ${right},${y} L${left},${y} Q${left},${b.y} ${b.x},${b.y}`;
    }
    const outputSocket = (w) => socket(q('[data-owner="' + w.from + '"][data-out="' + w.out + '"]'));
    function connections() {
      const html = [],
        used = new Set();
      const coords = [];
      for (const [i, w] of board.wires.entries()) {
        const a = outputSocket(w),
          b = socket(q('[data-' + (w.reset ? 'reset' : 'in') + '="' + w.to + '"]'));
        const d = path(a, b, w.reset);
        const signals = state.pending.filter(
          (p) => p.from === w.from && p.to === w.to && p.reset === w.reset && p.out === w.out
        );
        const color =
          wire === i
            ? '#c4a2ff'
            : signals.length
            ? tones[signals[0].key]
            : w.reset
            ? '#ff98af'
            : w.out
            ? '#c79aff'
            : '#52e3bf';
        html.push(`<g class="sgLine" data-wire="${i}" style="--track:${color}">
          <path class="sgWide" d="${d}"/><path class="sgRail" d="${d}"/><path class="sgCore" d="${d}"/>
          <path class="sgTrace" d="${d}"/><path class="sgTarget" d="${d}"/></g>`);
        const id = [w.from, w.out, w.to, w.reset].join(':');
        if (!used.has(id)) {
          const p = signals.find((p) => p.due === state.time + 1);
          if (p) {
            const flow = playing && motion && !matchMedia('(prefers-reduced-motion: reduce)').matches;
            const dim = stage.clientWidth < 500 ? 7 : 11;
            const marker = `<g class="sgSpark" fill="${tones[p.key]}">
              <rect x="-${dim}" y="-${dim}" rx="4" width="${dim * 2}" height="${dim * 2}"/>
              <text font-size="${dim + 1}" text-anchor="middle" y="${dim * 0.37}">${p.key}</text>
              ${
                flow
                  ? `<animateMotion begin="indefinite" dur="${period()}ms" path="${d}" calcMode="linear" fill="freeze"/>`
                  : ''
              }</g>`;
            coords.push({ marker, i, flow });
          }
          used.add(id);
        }
      }
      if (port && preview)
        html.push(`<path class="sgPreview" d="${path(outputSocket(port), preview)}"/>`);
      wires.innerHTML = html.join('');
      const plus = $('sgPluses');
      plus.replaceChildren();
      for (const [i, w] of board.wires.entries()) {
        const line = wires.querySelector('[data-wire="' + i + '"] .sgTrace');
        const length = line.getTotalLength(),
          p = line.getPointAtLength(length / 2);
        const btn = document.createElement('button');
        btn.dataset.splice = i;
        btn.title = ui.sigSplice;
        btn.setAttribute(
          'aria-label',
          names[find(w.from).type] + ' → ' + names[find(w.to).type] + ' · ' + ui.sigInsert
        );
        btn.style.left = p.x + 'px';
        btn.style.top = p.y + 'px';
        btn.className = 'sgPlus' + (wire === i || placing ? ' chosen' : '');
        const show =
          length > 60 && !port && !playing && (board.nodes.length === 2 || wire === i || placing);
        btn.innerHTML = show ? '＋' : '›';
        if (!show) {
          const before = line.getPointAtLength(Math.max(0, length / 2 - 3));
          btn.style.setProperty('--angle', Math.atan2(p.y - before.y, p.x - before.x) + 'rad');
          btn.classList.add('sgArrow');
        }
        plus.append(btn);
      }
      for (const { i, marker, flow } of coords) {
        const line = wires.querySelector('[data-wire="' + i + '"] .sgTrace');
        const p = line.getPointAtLength(line.getTotalLength() / 2);
        wires.insertAdjacentHTML(
          'beforeend',
          flow ? marker : `<g transform="translate(${p.x} ${p.y})">${marker}</g>`
        );
      }
      // An inline SVG keeps its own clock across renders. Begin each new
      // packet at this tick, even on a board that has been open for minutes.
      for (const motion of wires.querySelectorAll('animateMotion')) motion.beginElement();
    }
    function inspect() {
      const n = find(selected),
        connection = board.wires[wire];
      let info = ui.sigMove,
        actions = '';
      if (placing || port) {
        info = placing
          ? names[placing] + ' · ' + ui.sigPickSpot
          : portName(find(port.from), port.out) + ' · ' + ui.sigWireHelp;
        actions = action('sgCancel', ui.cancel);
      } else if (connection) {
        info =
          names[find(connection.from).type] +
          ' → ' +
          names[find(connection.to).type] +
          ' · ' +
          ui.sigSplice;
        actions =
          (saved.length ? action('sgInsertSaved', ui.sigBlueprints) : '') +
          action('sgCut', ui.sigUnplug);
      } else if (n) {
        info = help[n.type];
        if (n.n)
          actions = `<button id="sgMinus" aria-label="−" ${n.n === 1 ? 'disabled' : ''}>−</button>
          <b>${n.n}</b><button id="sgMore" aria-label="+" ${n.n === 9 ? 'disabled' : ''}>+</button>`;
        if (n.type !== 'source') actions += action('sgRemove', ui.delete);
      }
      $('sgInspector').innerHTML = `<span>${info}</span>${actions}`;
      stage.classList.toggle('sgPlacing', !!placing);
      for (const b of lab.querySelectorAll('[data-tool]')) {
        b.setAttribute('aria-pressed', String(b.dataset.tool === placing));
        b.classList.toggle(
          'sgNudge',
          verdict?.passed === false &&
            board.nodes.length === 2 &&
            b.dataset.tool === (mode === 'once' ? 'memory' : mode === 'pair' ? 'count' : '')
        );
      }
    }
    function paint() {
      controls();
      showPattern();
      for (const n of board.nodes) nodeState(n);
      connections();
      inspect();
    }
    function draw() {
      $('sgPieces').innerHTML = board.nodes.map(piece).join('');
      $('sgActivity').replaceChildren();
      paint();
    }

    function bind(from, to, reset = false) {
      if (!from) return;
      const edge = { from: from.from, to, out: from.out, reset };
      if (
        find(to)?.type === 'source' ||
        board.wires.some(
          (w) => w.from === edge.from && w.out === edge.out && w.to === to && w.reset === reset
        )
      ) {
        tell(ui.sigBadWire);
        return;
      }
      change({ ...board, wires: [...board.wires, edge] }, to);
    }
    function grab(type) {
      if (type === placing) {
        untouch();
        paint();
        return;
      }
      if (
        type !== 'lamp' &&
        (wire >= 0 || (guided && board.wires.length === 1 && board.nodes.length === 2))
      ) {
        insert(type, wire >= 0 ? wire : 0);
        return;
      }
      untouch();
      placing = type;
      paint();
    }
    function insert(type, index, spot) {
      const edge = board.wires[index];
      if (!spot && edge) {
        const a = find(edge.from),
          b = find(edge.to),
          open = [];
        for (let x = 0; x < 7; x++)
          for (let y = 0; y < 5; y++)
            if (!occupied(x, y))
              open.push({ x, y, d: Math.hypot(x - (a.x + b.x) / 2, y - (a.y + b.y) / 2) });
        spot = open.sort((p, q) => p.d - q.d)[0];
      }
      if (!spot || occupied(spot.x, spot.y) || (board.wires.length >= 96 && edge))
        return tell(ui.sigNoRoom);
      if (type === 'lamp' && edge) return tell(ui.sigBadWire);
      const added = doc.place(board, type, spot.x, spot.y, index);
      change(added.board, added.id, index >= 0);
    }
    function wireAt(el) {
      const id = el?.closest('[data-wire],[data-splice]');
      return id ? +(id.dataset.wire ?? id.dataset.splice) : -1;
    }
    function chooseWire(i) {
      if (placing) insert(placing, i);
      else {
        const toggle = i !== wire;
        untouch();
        if (toggle) wire = i;
        paint();
      }
    }
    function clickBlock(id, reset = false) {
      if (port) {
        bind(port, id, reset);
        return;
      }
      const n = find(id);
      untouch();
      selected = id;
      if (n.type === 'source') {
        send(key);
        return;
      }
      if (n.type === 'gate') {
        change(
          { ...board, nodes: board.nodes.map((t) => (t === n ? { ...n, open: !n.open } : t)) },
          id,
          false,
          true
        );
        beep(n.open ? 280 : 480, 0.04);
      } else paint();
    }
    function modify(delta) {
      const n = find(selected);
      if (!n) return;
      const next = structuredClone(board);
      if (delta) {
        next.nodes.find((t) => t.id === selected).n += delta;
      } else {
        if (n.type === 'source') return;
        next.nodes = next.nodes.filter((t) => t.id !== selected);
        const into = next.wires.filter((w) => w.to === selected),
          out = next.wires.filter((w) => w.from === selected);
        next.wires = next.wires.filter((w) => w.to !== selected && w.from !== selected);
        if (
          into.length === 1 &&
          out.length === 1 &&
          !into[0].reset &&
          out[0].out === 0 &&
          into[0].from !== selected
        ) {
          const bypass = { ...into[0], to: out[0].to, reset: out[0].reset };
          if (
            !next.wires.some(
              (w) =>
                w.from === bypass.from &&
                w.to === bypass.to &&
                w.out === bypass.out &&
                w.reset === bypass.reset
            )
          )
            next.wires.push(bypass);
        }
      }
      change(next, delta ? selected : null);
    }
    function boardCoord(e) {
      const r = stage.getBoundingClientRect();
      const dx = e.clientX - r.left,
        dy = e.clientY - r.top;
      if (dx < 0 || dy < 0 || dx >= r.width || dy >= r.height) return null;
      return { x: Math.floor((dx / r.width) * 7), y: Math.floor((dy / r.height) * 5) };
    }
    function hitPort(b) {
      return { from: +b.dataset.owner, out: +b.dataset.out };
    }
    function handleClick(el, e) {
      const b = el.closest('button'),
        data = b?.dataset || {};
      if (data.mode) return switchTo(data.mode);
      if (data.tick != null) return backTo(+data.tick);
      if (data.tool) return grab(data.tool);
      if (data.send) return send(data.send);
      if (data.out != null) {
        const source = hitPort(b),
          again = port?.from === source.from && port.out === source.out;
        untouch();
        if (!again) port = source;
        paint();
        return;
      }
      if (data.block || data.in || data.reset)
        return clickBlock(+(data.block || data.in || data.reset), !!data.reset);
      const line = wireAt(el);
      if (line !== -1) return chooseWire(line);
      if (stage.contains(el)) {
        const cell = boardCoord(e);
        if (placing && cell) insert(placing, -1, cell);
        else {
          untouch();
          paint();
        }
        return;
      }
      if (data.join != null) {
        const entry = saved[+data.join];
        drawer(false);
        try {
          if (!change(doc.splice(board, wire, entry.board), null, true)) tell(ui.sigNoChange);
        } catch (err) {
          tell(
            err.code === 'PATH'
              ? ui.sigNoLamp
              : ['WIRES', 'CELLS'].includes(err.code)
              ? ui.sigNoRoom
              : ui.sigBadWire
          );
        }
        return;
      }
      if (data.template != null) {
        const entry = saved[+data.template];
        const next = sim.validate(entry.board);
        drawer(false);
        if (mode !== 'free') switchTo('free', false);
        change(next);
        return;
      }
      if (data.erase != null) {
        saved.splice(+data.erase, 1);
        writeLocal(libraryKey, saved);
        library();
        return;
      }
      const actions = {
        sgUndo: () => rewind(true),
        sgRedo: () => rewind(false),
        sgClear: clear,
        sgReset: () => {
          if (!change(doc.fresh(mode))) clear();
        },
        sgCancel: () => {
          untouch();
          paint();
        },
        sgStep: playStep,
        sgBack: () => backTo(),
        sgPatternRun: customPattern,
        sgPlay: () => {
          if (playing) {
            pause();
            paint();
          } else if (!state.pending.length && !plan.length) send(key);
          else resume();
        },
        sgMore: () => modify(1),
        sgMinus: () => modify(-1),
        sgRemove: () => modify(0),
        sgCut: () => change({ ...board, wires: board.wires.filter((_, i) => wire !== i) }),
        sgSpeed: () => {
          speed = speed === 1 ? 2 : speed === 2 ? 0.5 : 1;
          controls();
          if (playing) schedule();
        },
        sgTest: () => (mode === 'free' ? loop() : test()),
        sgCase: () => test(verdict.pattern),
        sgNext: () => (mode === 'window' ? toFree() : switchTo(doc.names[doc.names.indexOf(mode) + 1])),
        sgLibrary: () => drawer(true),
        sgInsertSaved: () => drawer(true),
        sgHide: () => drawer(false),
        sgSave: saveBoard,
        sgDeploy: deploy,
      };
      if (b && Object.hasOwn(actions, b.id)) actions[b.id]();
    }
    function loop() {
      change(
        {
          nodes: [
            { id: 1, type: 'source', x: 0, y: 2 },
            { id: 2, type: 'lamp', x: 6, y: 2 },
            { id: 3, type: 'gate', x: 2, y: 2 },
            { id: 4, type: 'delay', n: 2, x: 4, y: 2 },
          ],
          wires: [
            { from: 1, to: 3 },
            { from: 3, to: 4 },
            { from: 4, to: 2 },
            { from: 4, to: 3 },
          ],
        },
        null,
        false,
        false,
        true
      );
      clear();
      selected = 3;
      send('A');
      tell(ui.sigReplayHint);
    }
    function toFree() {
      const next = structuredClone(board);
      switchTo('free', false);
      change(next);
    }
    // Both click-to-connect and dragging use the same operations. Claim a
    // pointer only after a real drag so ordinary touch and keyboard clicks work.
    lab.onpointerdown = (e) => {
      if (e.button !== 0 || dragging) return;
      const b = e.target.closest('[data-block],[data-out],[data-tool]');
      if (!b) return;
      dragging = { x: e.clientX, y: e.clientY, pointer: e.pointerId, b, moved: false };
    };
    const hover = $('sgHover');
    let skipClick = false;
    lab.onpointermove = (e) => {
      const r = stage.getBoundingClientRect();
      const cursor = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (dragging && dragging.pointer === e.pointerId) {
        const d = dragging;
        if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return;
        if (!d.moved) {
          lab.setPointerCapture(e.pointerId);
          d.moved = true;
          if (d.b.dataset.out != null) {
            untouch();
            port = hitPort(d.b);
          } else {
            const n = find(+d.b.dataset.block);
            hover.innerHTML = art(n?.type || d.b.dataset.tool, true);
          }
        }
        if (d.b.dataset.out == null) {
          hover.hidden = false;
          hover.style.left = cursor.x + 'px';
          hover.style.top = cursor.y + 'px';
          return;
        }
      }
      if (port && boardCoord(e)) {
        preview = cursor;
        const el = wires.querySelector('.sgPreview');
        if (el) el.setAttribute('d', path(outputSocket(port), preview));
        else connections();
      }
    };
    lab.onpointerup = (e) => {
      const d = dragging;
      if (!d || d.pointer !== e.pointerId) return;
      dragging = null;
      if (!d.moved) return;
      skipClick = true;
      setTimeout(() => {
        skipClick = false;
      }, 0);
      hover.hidden = true;
      preview = null;
      const spot = boardCoord(e),
        end = document.elementFromPoint(e.clientX, e.clientY);
      const hit = end?.closest('[data-piece]');
      const node = hit ? find(+hit.dataset.piece) : spot ? occupied(spot.x, spot.y) : null;
      const data = d.b.dataset;
      if (!spot) {
        untouch();
        paint();
        return;
      }
      if (data.out != null) {
        if (node) bind(hitPort(d.b), node.id, !!end.closest('[data-reset]'));
        else {
          untouch();
          paint();
        }
      } else if (data.tool) {
        const i = wireAt(end);
        insert(data.tool, i, i >= 0 ? null : spot);
      } else {
        if (node && node.id !== +data.block) return tell(ui.sigNoRoom);
        const next = structuredClone(board);
        Object.assign(
          next.nodes.find((n) => n.id === +data.block),
          spot
        );
        change(next, +data.block, false, true);
      }
    };
    lab.onpointercancel = () => {
      dragging = null;
      hover.hidden = true;
      preview = null;
      paint();
    };
    lab.onclick = (e) => {
      if (!skipClick) handleClick(e.target, e);
    };
    lab.onkeydown = (e) => {
      if (e.key === 'Escape' && !$('sgDrawer').hidden) {
        e.preventDefault();
        drawer(false);
        return;
      }
      if (e.target.id === 'sgPattern' && e.key === 'Enter') {
        customPattern();
        return;
      }
      if (e.target.closest('input,select,textarea')) return;
      if (e.key === 'Escape' && (port || placing || !$('sgDrawer').hidden)) {
        e.preventDefault();
        if (!$('sgDrawer').hidden) drawer(false);
        else {
          untouch();
          paint();
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (wire >= 0) $('sgCut')?.click();
        else if (selected) modify(0);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        rewind(!e.shiftKey);
      }
    };
    function library() {
      $('sgSaved').innerHTML = saved
        .map(
          ({ name, board: b }, i) => `<div><span><b>${esc(name)}</b><small>${b.nodes.length} · ${
            ui.sigBlocks
          }</small></span>
        ${wire >= 0 ? `<button data-join="${i}">${ui.sigInsertSaved}</button>` : ''}
        <button data-template="${i}">${ui.sigOpen}</button>
        <button data-erase="${i}">${ui.delete}</button></div>`
        )
        .join('');
    }
    function drawer(show) {
      if (show) {
        pause();
        paint();
      }
      $('sgDrawer').hidden = !show;
      q('.sgMain').inert = show;
      $('sgTabs').inert = show;
      if (show) {
        $('sgName').value = titles[mode] + ' ' + (saved.length + 1);
        library();
        $('sgName').select();
      } else $('sgLibrary').focus();
    }
    function saveBoard() {
      const name = $('sgName').value.trim() || titles[mode];
      saved.unshift({ name, board: structuredClone(board) });
      writeLocal(libraryKey, saved);
      drawer(false);
      tell(ui.sigSaved + ' · ' + name);
    }
    function deploy() {
      pause();
      const sequence = $('sgPatternLab').open
        ? $('sgPattern').value.trim().toUpperCase()
        : mode === 'free'
        ? key
        : doc.example[mode];
      if (!/^[ABC.]{1,64}$/.test(sequence)) return tell(ui.sigPatternError);
      const probe = doc.probe(mode, board, sequence);
      if (probe.limited || probe.actual.length > 128) return tell(ui.sigRunningLoop);
      if (!board.nodes.some((n) => n.type === 'lamp')) return tell(ui.sigNoLamp);
      if (!probe.actual.length && !doc.probe(mode, board, 'AAAAAAAAA').actual.length)
        return tell(ui.sigNoOutputs);
      const config = customModel.validate(sim.compile(board));
      config.name = ui.sigEntry + ' · ' + titles[mode];
      config.actions = [{ id: 'test', at: 0, type: 'request', to: 'A', data: { pattern: sequence } }];
      const api = endpoint().api;
      const pos = position(78, 52);
      if (!pos) return tell(ui.removeAnotherComponentToMakeRoom);
      checkpoint();
      const id = Math.max(graph.nextId, ...Object.keys(storeState.stores).map((k) => Number(k) + 1));
      const node = makeNode('custom', id, pos.x, pos.y, datasets[levelId]);
      node.alias = graph.nodes.some((n) => n.alias === 'custom') ? 'custom_' + id : 'custom';
      node.custom = config;
      node.servers = 1;
      graph.nodes.push(node);
      graph.nextId = id + 1;
      graph.edges.push([api, id]);
      const rid = Math.max(...graph.routes.map((r) => r.id)) + 1;
      let path = '/signal',
        i = 1;
      while (graph.routes.some((r) => r.path === path && r.method === 'POST')) path = '/signal-' + ++i;
      const payload = json({ pattern: sequence });
      graph.routes.push({
        id: rid,
        method: 'POST',
        path,
        api,
        language: 'js',
        sample: payload,
        input: payload,
        ...machineHandlers.signal(node.alias),
      });
      activeEndpoint = rid;
      latest = null;
      closeDialog();
      commit('POST ' + path + ' · ' + node.alias);
    }
    const observer = new ResizeObserver(() => {
      if (!alive()) return;
      const unit = Math.min(stage.clientWidth / 7, stage.clientHeight / 5);
      stage.style.setProperty('--unit', unit + 'px');
      connections();
    });
    $('modal').addEventListener(
      'close',
      () => {
        clearTimeout(clock);
        clearTimeout(clearNotice);
        observer.disconnect();
      },
      { once: true }
    );
    switchTo(book.mode);
    observer.observe(stage);
  }
  return { open };
})();
