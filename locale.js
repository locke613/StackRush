'use strict';
// Only translate the static page shell here. Dynamic views use the same catalog
// when rendering, so request payloads, handler source and custom names are untouched.
const locale = (() => {
  try {
    const saved = localStorage.getItem('rush4:locale');
    if (['en', 'zh', 'ja'].includes(saved)) return saved;
  } catch {}
  return 'en';
})();
var ui = messagesFor(locale);
document.documentElement.lang = locale === 'zh' ? 'zh-CN' : locale;
const localeSelector = document.getElementById('locale');
localeSelector.value = locale;
const localeLabels = {
  en: [
    'Interface language',
    'Switching languages reloads the game and ends this run. Your saved design will be kept. Continue?',
    'Allow local storage to remember the interface language.',
  ],
  zh: [
    '界面语言',
    '切换语言会重新加载游戏并结束当前运行，已保存的设计会保留。是否继续？',
    '请允许本地存储以保存语言选择。',
  ],
  ja: [
    '表示言語',
    '言語を切り替えるとゲームが再読み込みされ、今回の実行が終了します。保存済みの設計は保持されます。続行しますか？',
    '言語設定を保存するにはローカルストレージを許可してください。',
  ],
}[locale];
localeSelector.title = localeLabels[0];
localeSelector.setAttribute('aria-label', localeLabels[0]);
if (locale !== 'en') {
  const labels = new Map(Object.entries(pageMessages).map(([key, [source]]) => [source, ui[key]]));
  const translate = (v) => (labels.has(v.trim()) ? v.replace(v.trim(), () => labels.get(v.trim())) : v);
  document.title = translate(document.title);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.parentElement.matches('script,style,option')) node.data = translate(node.data);
  }
  for (const el of document.querySelectorAll('[title],[aria-label],[placeholder]')) {
    for (const attr of ['title', 'aria-label', 'placeholder']) {
      if (el.hasAttribute(attr)) el.setAttribute(attr, translate(el.getAttribute(attr)));
    }
  }
}
localeSelector.onchange = () => {
  const next = localeSelector.value;
  localeSelector.value = locale;
  if (processing || next === locale) return;
  if (
    ((!proto && tick > 0) || document.getElementById('map').classList.contains('replaying')) &&
    !confirm(localeLabels[1])
  )
    return;
  try {
    localStorage.setItem('rush4:locale', next);
    sessionStorage.setItem(
      'rush4:resume',
      JSON.stringify(proto ? { project: activeProject.id, route: activeEndpoint } : { level: levelId })
    );
  } catch {
    alert(localeLabels[2]);
    return;
  }
  location.reload();
};
function resumeLanguageSwitch() {
  let resume;
  try {
    resume = JSON.parse(sessionStorage.getItem('rush4:resume'));
    sessionStorage.removeItem('rush4:resume');
  } catch {
    return;
  }
  if (!resume) return;
  if (proto && activeProject.id === resume.project && graph.routes.some((r) => r.id === resume.route)) {
    activeEndpoint = resume.route;
    updatePrototype();
  } else if (!proto && levels[resume.level]) initialize(resume.level);
}
function projectTitle(project) {
  if (project.id === 'ids') return ui.idTitle;
  if (project.id === 'ledger') return ui.spLedger;
  if (project.id === 'demo') return ui.urlShortener;
  if (project.id === 'snapshots') return ui.snapshotCommits;
  if (/^origin\d+$/.test(project.id)) return ui.readThroughCache;
  if (/^quorum\d+$/.test(project.id) && project.w)
    return ui.threeReplicaKvW + project.w + ' R' + project.r;
  if (project.exercise != null) {
    const name = exercises[project.exercise].title;
    if (project.sequence)
      return (
        name +
        ' · ' +
        (project.minutes ? project.minutes + ' ' + ui.minutes : ui.practice) +
        ' #' +
        project.sequence
      );
    if (typeof project.improve === 'boolean')
      return name + ' ' + (project.improve ? ui.revision : ui.referenceCopy);
  }
  return project.title;
}
// Older attempts saved a translated role label. New ones store a stable role ID.
function roleId(value) {
  if (['junior', 'senior', 'staff'].includes(value)) return value;
  if (gameMessages.beginner.includes(value)) return 'junior';
  return gameMessages.intermediate.includes(value) ? 'senior' : 'staff';
}
function roleLabel(value) {
  return { junior: ui.beginner, senior: ui.intermediate, staff: ui.architecture }[roleId(value)];
}
