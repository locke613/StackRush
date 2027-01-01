'use strict';

function idEndpointVariants() {
  return { python: 'return {"id": nextId()}', java: 'return Map.of("id", nextId());' };
}

// Only re-link a saved handler when it is exactly the output of a generator.
// In particular, never use the presence of recipe metadata to overwrite edits.
function matchedTemplateSource(config, domain, language, source) {
  const expected = recipeCode(config, domain, language);
  if (expected === source) return expected;
  for (const lang of ['js', 'python', 'java']) {
    if (language !== lang && source === recipeCode(config, domain, lang)) return expected;
  }
  if (source === otherRecipe(config, domain, 'java', true)) return expected;
}

// Earlier releases stored some built-in handlers as JS only. Match the actual
// implementation, never a URL alone. A user may have repurposed any endpoint.
function restoreEndpointLanguages(g) {
  const library = g.library || '';
  const quorum =
    library.startsWith('// Three independent Redis instances.') &&
    library.match(
      /\nconst kv = replicaStore\(\[redis, redis_3, redis_4\], ([123]), ([123]), (true|false)\);$/
    );
  const replicas = quorum && replicaHandlers(+quorum[1], +quorum[2], quorum[3] === 'true');
  const snapshots = library.startsWith('const snapshots = {') && snapshotProject();
  const shared =
    replicas?.libraries || (snapshots && library === snapshots.library && snapshots.libraries);
  if (shared) {
    g.libraries ??= {};
    for (const lang of ['python', 'java']) {
      if (!g.libraries[lang]?.trim()) g.libraries[lang] = shared[lang];
    }
  }
  let ledger;
  function lookup(source) {
    if (g.idLab && source === 'return { id: nextId() };') return idEndpointVariants();
    if (source.includes('spanner.')) {
      ledger ??= ledgerProject();
      const route = ledger.routes.find((r) => r.source === source);
      if (route) return route.variants;
    }
    if (snapshots && shared) {
      const route = snapshots.routes.find((r) => r.source === source);
      if (route) return route.variants;
    }
    if (replicas) {
      if (source === 'return kv.put(req.key, req.value);') return replicas.variants[0];
      if (source === 'return kv.get(req.key, req.first) ?? notFound();') return replicas.variants[1];
    }
    for (const [id, examples] of solutions.entries()) {
      const i = examples.indexOf(source);
      if (i >= 0) return interviewVariants(id, i);
    }
    return machineHandlers.variantsFor(source) || cacheLabModel.variantsFor(source);
  }
  for (const route of g.routes) {
    const active = route.language || 'js';
    if (route.recipe && route.recipe.pattern !== 'custom') {
      const matched = matchedTemplateSource(route.recipe, datasets[g.domain ?? 0], active, route.source);
      if (matched) {
        route.source = matched;
        continue;
      }
    }
    const source = active === 'js' ? route.source : route.variants?.js;
    if (!source || source === 'return req;') continue;
    const match = lookup(source);
    if (!match) continue;
    route.variants ??= {};
    for (const lang of ['python', 'java']) {
      const old = lang === active ? route.source : route.variants[lang];
      const echo =
        route.recipe?.pattern === 'custom' &&
        old === (lang === 'python' ? 'return req' : 'return req;');
      const placeholder =
        old === (lang === 'python' ? 'return reply(501, "TODO")' : 'return reply(501, "TODO");') &&
        solutions.some((examples) => examples.includes(source));
      if (old != null && !echo && !placeholder) continue;
      if (lang === active) {
        route.source = match[lang];
        route.recipe = null;
      } else route.variants[lang] = match[lang];
    }
  }
}

// Track each draft independently. A missing implementation of hand-written
// logic must not silently become the default echo endpoint.
function endpointDraft(route, domain) {
  let language = route.language || 'js';
  const variants = { ...route.variants };
  let followTemplate = !!route.recipe && route.recipe.pattern !== 'custom';
  let template =
    !!route.recipe ||
    (!!route.lastTemplate && route.lastTemplate.pattern !== 'custom') ||
    (route.source === (language === 'python' ? 'return req' : 'return req;') &&
      !Object.keys(variants).length);
  function remember(code, generated) {
    if (generated) {
      template = true;
      return;
    }
    followTemplate = false;
    if (code.trim()) variants[language] = code;
    else delete variants[language];
  }
  function chooseTemplate(code, generated) {
    // Keep the previous code available for undo until the new handler is saved.
    remember(code, generated);
    followTemplate = template = true;
  }
  function previous() {
    return variants[language];
  }
  function select(next, config) {
    language = next;
    const saved = variants[next];
    const generated = followTemplate || (saved == null && template);
    const source = generated ? recipeCode(config, domain, language) : saved ?? '';
    return { generated, source };
  }
  function reference() {
    const lang = ['js', 'python', 'java'].find((l) => l !== language && variants[l]);
    return lang && { language: lang, source: variants[lang] };
  }
  function save() {
    const drafts = { ...variants };
    delete drafts[language];
    return drafts;
  }
  return { remember, chooseTemplate, previous, select, reference, save };
}
