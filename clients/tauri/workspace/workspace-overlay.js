(() => {
  const panel = document.getElementById('assistant-chat-panel');
  const trigger = document.getElementById('workspace-chat');
  const home = document.querySelector('.workbench-grid');
  // Forms that take confirmation keep exclusive focus. Browsing surfaces host the same assistant.
  const browseDialogs = new Set(['sections-dialog','desktop-library','client-data-dialog','desktop-enterprises-dialog','desktop-knowledge-dialog','desktop-records-dialog']);
  function resolveHost() {
    const openDialogs = [...document.querySelectorAll('dialog[open]')];
    const accountDlg = openDialogs.find(d => d.id === 'desktop-account-dialog');
    if (accountDlg && !window.prismAccount?.scope?.()) return accountDlg;
    // Inline page surfaces hosted in #prism-page-stage sit inside main.editor-canvas;
    // keep #assistant-chat-panel inside .workbench-grid so the 3-column docked inspector stays intact.
    if (window.prismPageHost?.hasTrueModal?.()) return home;
    const isPageSurface = d => d.classList.contains('prism-page-surface') || d.parentElement?.id === 'prism-page-stage';
    if (!window.prismPageHost && openDialogs.some(d => !browseDialogs.has(d.id))) return home;
    const topBrowse = openDialogs.filter(d => !isPageSurface(d) && browseDialogs.has(d.id)).at(-1);
    return topBrowse || home;
  }
  function mount() {
    const host = resolveHost();
    if (!host) return;
    if (panel.parentElement !== host) host.append(panel);
    if (trigger.parentElement !== host) host.append(trigger);
  }
  window.addEventListener('prism:account-changed', mount);
  window.addEventListener('prism:page-changed', mount);
  const observer = new MutationObserver(mount);
  observer.observe(document.body,{attributes:true,attributeFilter:['open'],subtree:true});
  mount();
  document.addEventListener('keydown', event => {
    if (!panel.hidden && event.key === 'Escape' && panel.contains(event.target) && !event.isComposing) {
      event.preventDefault(); event.stopImmediatePropagation();
      document.getElementById('close-assistant-chat').click();
    }
  },true);
})();
