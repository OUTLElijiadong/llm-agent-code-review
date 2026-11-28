(() => {
  'use strict';

  const canvas = document.querySelector('main.editor-canvas');
  if (!canvas) return;

  const MODAL_IDS = new Set([
    'desktop-account-dialog',
    'workspace-options-dialog',
    'assistant-mode-dialog',
    'assistant-source-dialog',
    'file-actions-dialog',
    'copy-dialog',
    'edit-dialog',
    'checkpoint-diff',
    'memory-dialog',
    'local-review-dialog',
    'hosting-dialog',
    'desktop-model-dialog',
    'desktop-account-provider',
    'personal-action-sheet',
  ]);
  const MODAL_CLASSES = ['prism-space-dialog', 'prism-action-modal', 'prism-modal-only'];

  const stage = document.createElement('div');
  stage.id = 'prism-page-stage';
  stage.hidden = true;
  canvas.append(stage);

  const origShowModal = HTMLDialogElement.prototype.showModal;
  const origShow = HTMLDialogElement.prototype.show;
  const origClose = HTMLDialogElement.prototype.close;

  const pageStack = [];
  const navHistory = [];
  let pendingNavKey = null;
  let pendingFromKey = null;
  let suppressHistoryKey = null;
  let currentNavKey = null;
  let settledNavKey = null;
  let switching = false;
  let switchTimer = 0;

  function makeChevronLeftIcon() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('prism-back-icon');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M10.25 3.5L5.75 8l4.5 4.5');
    svg.append(path);
    return svg;
  }

  function createBackButton(id = '', cls = 'prism-page-back') {
    const b = document.createElement('button');
    b.type = 'button';
    if (id) b.id = id;
    b.className = cls;
    b.dataset.prismBack = 'true';
    b.setAttribute('aria-label', '回退');
    b.title = '回退到上一页 (⌘[ / Alt+←)';
    const label = document.createElement('span');
    label.textContent = '回退';
    b.append(makeChevronLeftIcon(), label);
    b.addEventListener('click', () => {
      void goBack();
    });
    return b;
  }

  const globalBackBtn = createBackButton('prism-global-back', 'prism-global-back');
  globalBackBtn.hidden = true;
  const appIdentity = document.querySelector('.bar .app-identity');
  const roleHomeLink = document.getElementById('role-home-link');
  if (appIdentity) {
    if (roleHomeLink && roleHomeLink.parentElement === appIdentity) {
      appIdentity.insertBefore(globalBackBtn, roleHomeLink);
    } else {
      appIdentity.append(globalBackBtn);
    }
  }

  function isModal(el) {
    if (!(el instanceof HTMLDialogElement)) return false;
    if (el.hasAttribute('data-prism-modal')) return true;
    if (MODAL_IDS.has(el.id)) return true;
    return MODAL_CLASSES.some((c) => el.classList.contains(c));
  }

  function hasTrueModal() {
    for (const d of document.querySelectorAll('dialog[open]')) {
      if (isModal(d)) return true;
    }
    return false;
  }

  function activePage() {
    return pageStack.length ? pageStack[pageStack.length - 1] : null;
  }

  function inferNavKey(el) {
    if (!el) return null;
    if (pendingNavKey) return pendingNavKey;
    const id = el.id;
    if (id === 'prism-admin-dashboard-page') return 'admin-panorama';
    if (id === 'prism-usage-page') return 'token-usage';
    if (id === 'prism-tasks-progress-page') return 'tasks-progress';
    if (id === 'prism-local-hub-page') return 'local';
    if (id === 'prism-rbac-dialog') {
      const selText = el.querySelector('.prism-modal-tabs button[aria-selected="true"]')?.textContent || '';
      if (selText.includes('用户')) return 'rbac-users';
      if (selText.includes('权限树') || selText.includes('角色')) return 'rbac-roles';
      if (selText.includes('字典')) return 'rbac-permissions';
      return 'rbac-users';
    }
    if (id === 'prism-ops-dialog') {
      const sel = el.querySelector('.prism-modal-tabs button[aria-selected="true"]')?.textContent || '';
      if (sel.includes('安全')) return 'ops-security';
      if (sel.includes('渗透')) return 'ops-pentest';
      if (sel.includes('提案') || sel.includes('治理')) return 'ops-approvals';
      if (sel.includes('Agent')) return 'ops-agent-releases';
      if (sel.includes('小菱')) return 'ops-copilot-policy';
      if (sel.includes('共享资产')) return 'ops-enterprise-publications';
      if (sel.includes('云端代码')) return 'ops-cloud-file';
      if (sel.includes('领域报告')) return 'ops-domain-report';
      return 'ops-start-review';
    }
    if (id === 'sections-dialog') return 'sections';
    if (id === 'desktop-library') {
      const h = el.querySelector('#library-heading')?.textContent?.trim() || '';
      if (h.includes('项目')) return 'projects';
      if (h.includes('进度')) return 'task-status';
      if (h.includes('审查任务')) return 'tasks';
      if (h.includes('报告')) return 'reports';
      if (h.includes('论坛')) return 'forum';
      if (h.includes('工单')) return 'tickets';
      return 'library-menu';
    }
    if (id === 'desktop-issue-actions') return 'issues';
    if (id === 'knowledge-sheet') return 'knowledge';
    if (id === 'desktop-records') {
      const h = el.querySelector('#records-heading')?.textContent?.trim() || '';
      if (h.includes('审计')) return 'audit';
      if (h.includes('Agent')) return 'my-agents';
      return 'records';
    }
    if (id === 'desktop-feedback-admin') return 'feedback-admin';
    if (id === 'desktop-role-assignments') return 'role-assignments';
    if (id === 'client-data-dialog') {
      const h = el.querySelector('#client-data-title, h2')?.textContent?.trim() || '';
      if (h.includes('公告')) return 'ent-announcement';
      if (h.includes('论坛')) return 'ent-forum';
      if (h.includes('会话')) return 'ent-chat';
      if (h.includes('动态')) return 'activity';
      return 'client-data';
    }
    const labelId = el.getAttribute('aria-labelledby');
    if (labelId === 'company-knowledge-title') return 'ent-knowledge';
    if (labelId === 'desktop-enterprises-title') return 'ent-overview';
    if (labelId === 'org-action-title') return 'ent-org';
    if (labelId === 'account-community-title') return 'ent-community';
    if (labelId === 'catalog-title') return 'catalog';
    if (labelId === 'beta-heading') return 'beta-codes';
    if (labelId === 'desktop-admin-actions-title') return 'admin-actions';
    if (labelId === 'wallet-admin-title') return 'wallet-admin';
    if (labelId === 'finance-records-title') return 'finance-records';
    if (el.id === 'desktop-account-wallet') return 'wallet';
    const headingText = el.querySelector('h2')?.textContent?.trim() || '';
    if (headingText.includes('模板')) return 'templates';
    if (headingText.includes('兑换')) return 'exchange';
    if (headingText.includes('费率')) return 'rates';
    return id || labelId || 'page';
  }

  function activeViewKey() {
    if (pageStack.length) return inferNavKey(activePage());
    if (document.body.classList.contains('on-role-home')) return 'home';
    const ws = document.getElementById('workspace');
    if (ws && !ws.hidden && document.body.classList.contains('has-role-account')) return 'local';
    if (document.body.classList.contains('has-role-account')) return 'home';
    return null;
  }

  function pushHistory(fromKey, toKey) {
    if (!fromKey || fromKey === toKey) return;
    if (suppressHistoryKey && (toKey === suppressHistoryKey || suppressHistoryKey === '*')) {
      suppressHistoryKey = null;
      return;
    }
    if (navHistory[navHistory.length - 1] !== fromKey) {
      navHistory.push(fromKey);
      if (navHistory.length > 30) navHistory.shift();
    }
  }

  function findNativeSubBack(page) {
    if (!page) return null;
    if (
      page.id === 'desktop-library' &&
      page.dataset.libraryRoot === 'section' &&
      page.dataset.libraryView === 'list'
    ) {
      return null;
    }
    const priorityIds = [
      '#library-back',
      '#sections-back',
      '#client-community-back',
      '#client-chat-back',
      '#client-wallet-back',
      '#client-enterprise-back',
    ];
    for (const sel of priorityIds) {
      const btn = page.querySelector(sel);
      if (btn && !btn.hidden && !btn.disabled && btn.getClientRects().length) return btn;
    }
    for (const btn of page.querySelectorAll('button')) {
      if (btn.hasAttribute('data-prism-back') || btn.hidden || btn.disabled || !btn.getClientRects().length) continue;
      const text = (btn.textContent || '').trim();
      if (/^(返回|返回列表|返回文件列表|返回上一页)$/.test(text)) return btn;
    }
    return null;
  }

  function syncPageHeaderBack(d) {
    const header = d.querySelector('.prism-modal-head, .library-toolbar, .app-sheet-header, :scope > header');
    if (!header) return;
    let btn = header.querySelector(':scope > button[data-prism-back="true"]');
    if (!btn) {
      btn = createBackButton('', 'prism-page-back');
      header.prepend(btn);
      const nativeToolbarBack = header.querySelector('#library-back, #sections-back');
      if (nativeToolbarBack) {
        new MutationObserver(() => {
          btn.hidden = !nativeToolbarBack.hidden;
        }).observe(nativeToolbarBack, { attributes: true, attributeFilter: ['hidden'] });
      }
    }
    const nativeVisible = header.querySelector('#library-back:not([hidden]), #sections-back:not([hidden])');
    btn.hidden = Boolean(nativeVisible);
  }

  function canGoBack() {
    if (hasTrueModal()) return false;
    if (pageStack.length > 0) return true;
    if (document.body.classList.contains('on-role-home')) return false;
    const ws = document.getElementById('workspace');
    return Boolean(ws && !ws.hidden && document.body.classList.contains('has-role-account'));
  }

  function syncGlobalBack() {
    globalBackBtn.hidden = !canGoBack();
  }

  function emitPageChanged(page = activePage()) {
    if (page && pageStack.length) {
      currentNavKey = inferNavKey(page);
    } else if (!switching) {
      currentNavKey = null;
    }
    syncGlobalBack();
    window.dispatchEvent(
      new CustomEvent('prism:page-changed', {
        detail: {
          page,
          navKey: currentNavKey,
          depth: pageStack.length,
        },
      }),
    );
  }

  function clearSwitching() {
    window.clearTimeout(switchTimer);
    switchTimer = 0;
    switching = false;
    document.body.classList.remove('prism-page-switching');
    if (!pageStack.length) {
      stage.hidden = true;
      document.body.classList.remove('prism-page-active');
    }
    syncGlobalBack();
  }

  function enterPage(d) {
    const fromBeforeEnter = pendingFromKey || settledNavKey || activeViewKey();
    pendingFromKey = null;
    window.clearTimeout(switchTimer);
    switchTimer = 0;
    switching = false;
    document.body.classList.remove('prism-page-switching');

    d.classList.add('prism-page-surface');
    d.classList.remove('prism-page-underneath');
    if (d.parentElement !== stage) stage.append(d);

    const idx = pageStack.indexOf(d);
    if (idx >= 0) pageStack.splice(idx, 1);
    for (const prev of pageStack) prev.classList.add('prism-page-underneath');
    pageStack.push(d);

    stage.hidden = false;
    document.body.classList.add('prism-page-active');
    syncPageHeaderBack(d);
    if (!d.open) {
      origShow.call(d);
    }
    const nextKey = inferNavKey(d);
    pushHistory(fromBeforeEnter, nextKey);
    settledNavKey = nextKey;
    stage.scrollTop = 0;
    emitPageChanged(d);
    pendingNavKey = null;
  }

  function exitPage(d, returnValue) {
    const idx = pageStack.indexOf(d);
    if (idx >= 0) pageStack.splice(idx, 1);
    d.classList.remove('prism-page-underneath');

    if (pageStack.length > 0) {
      const nextTop = pageStack[pageStack.length - 1];
      nextTop.classList.remove('prism-page-underneath');
      syncPageHeaderBack(nextTop);
      settledNavKey = inferNavKey(nextTop);
    } else if (!switching) {
      stage.hidden = true;
      document.body.classList.remove('prism-page-active');
      settledNavKey = activeViewKey();
    }

    if (d.open) {
      origClose.call(d, returnValue);
    }
    emitPageChanged(activePage());
  }

  HTMLDialogElement.prototype.showModal = function prismPatchedShowModal() {
    if (isModal(this)) {
      return origShowModal.call(this);
    }
    return enterPage(this);
  };

  HTMLDialogElement.prototype.close = function prismPatchedClose(returnValue) {
    if (pageStack.includes(this) || (this.classList.contains('prism-page-surface') && this.parentElement === stage)) {
      return exitPage(this, returnValue);
    }
    return origClose.call(this, returnValue);
  };

  // Close all open embedded pages (respecting explicit write locks without triggering subview cancel navigation)
  function prepareSwitch(navKey = null, { stayOnStage = true } = {}) {
    if (hasTrueModal()) return false;
    const fromKey = settledNavKey || activeViewKey();
    if (!pageStack.length) {
      pendingFromKey = suppressHistoryKey ? null : fromKey;
      pendingNavKey = navKey;
      currentNavKey = navKey;
      emitPageChanged(null);
      return true;
    }

    const snapshot = [...pageStack].reverse();
    for (const page of snapshot) {
      if (!page.open) continue;
      if (
        page.matches('[data-writing="true"]') ||
        page.querySelector('header button[data-close]:disabled, .app-sheet-header button:disabled, #library-back:disabled')
      ) {
        return false;
      }
    }

    pendingFromKey = suppressHistoryKey ? null : fromKey;
    pendingNavKey = navKey;
    currentNavKey = navKey;
    switching = Boolean(stayOnStage);
    if (switching) {
      document.body.classList.add('prism-page-switching');
      window.clearTimeout(switchTimer);
      switchTimer = window.setTimeout(() => {
        if (switching && !pageStack.length) {
          clearSwitching();
          emitPageChanged(null);
        }
      }, 280);
    }

    for (const page of snapshot) {
      if (page.open) page.close();
    }

    if (!stayOnStage) {
      clearSwitching();
    }
    emitPageChanged(activePage());
    return pageStack.length === 0;
  }

  function closeAllPages() {
    const ok = prepareSwitch(null, { stayOnStage: false });
    if (ok) {
      pendingFromKey = null;
      settledNavKey = activeViewKey();
    }
    return ok;
  }

  function goHomeCleanly() {
    suppressHistoryKey = '*';
    if (window.prismRoleHome?.preferHome) {
      window.prismRoleHome.preferHome();
    } else {
      closeAllPages();
      const homeLink = document.getElementById('role-home-link');
      if (homeLink && !homeLink.hidden) homeLink.click();
    }
    settledNavKey = activeViewKey();
    suppressHistoryKey = null;
    syncGlobalBack();
  }

  function goBack() {
    if (hasTrueModal()) return false;
    const top = activePage();
    if (top && top.open) {
      const nativeBack = findNativeSubBack(top);
      if (nativeBack) {
        nativeBack.click();
        return true;
      }
      if (pageStack.length > 1) {
        top.close();
        return true;
      }
    }

    while (navHistory.length) {
      const prevKey = navHistory.pop();
      if (!prevKey || prevKey === activeViewKey()) continue;
      if (prevKey === 'home') {
        goHomeCleanly();
        return true;
      }
      if (prevKey === 'local') {
        const ws = document.getElementById('workspace');
        if (ws && !ws.hidden) {
          suppressHistoryKey = 'local';
          closeAllPages();
          if (document.body.classList.contains('on-role-home')) {
            ws.dispatchEvent(new CustomEvent('prism:project-opened', { detail: globalBackBtn }));
          }
          document.getElementById('file')?.focus({ preventScroll: true });
          settledNavKey = 'local';
          suppressHistoryKey = null;
          syncGlobalBack();
          return true;
        }
        continue;
      }
      if (prevKey === 'sections') {
        suppressHistoryKey = 'sections';
        if (prepareSwitch('sections', { stayOnStage: true })) {
          window.prismSections?.open?.(globalBackBtn);
          return true;
        }
        suppressHistoryKey = null;
        continue;
      }
      const navBtn = document.querySelector(`#prism-nav-rail .prism-nav-item[data-nav-key="${CSS.escape(prevKey)}"]`);
      if (navBtn && !navBtn.disabled) {
        suppressHistoryKey = prevKey;
        navBtn.click();
        return true;
      }
    }

    if (pageStack.length) {
      goHomeCleanly();
      return true;
    }
    const ws = document.getElementById('workspace');
    if (
      ws &&
      !ws.hidden &&
      !document.body.classList.contains('on-role-home') &&
      document.body.classList.contains('has-role-account')
    ) {
      goHomeCleanly();
      return true;
    }
    return false;
  }

  // Handle Escape (close page) & Back navigation shortcuts (Cmd+[ / Alt+ArrowLeft)
  document.addEventListener('keydown', (event) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (hasTrueModal()) return;

    const target = event.target;
    const isTyping = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement || target?.isContentEditable;
    if (!isTyping && (((event.metaKey || event.ctrlKey) && event.key === '[') || (event.altKey && event.key === 'ArrowLeft'))) {
      if (canGoBack()) {
        event.preventDefault();
        goBack();
      }
      return;
    }

    if (event.key !== 'Escape') return;
    const top = activePage();
    if (!top || !top.open) return;
    event.preventDefault();
    const cancelEv = new Event('cancel', { cancelable: true });
    top.dispatchEvent(cancelEv);
    if (!cancelEv.defaultPrevented && top.open) {
      top.close();
    }
  });

  window.addEventListener('prism:account-changed', () => {
    navHistory.length = 0;
    pendingFromKey = null;
    suppressHistoryKey = null;
    settledNavKey = activeViewKey();
    syncGlobalBack();
  });

  window.addEventListener('prism:space-changed', () => {
    navHistory.length = 0;
    pendingFromKey = null;
    suppressHistoryKey = null;
    settledNavKey = activeViewKey();
    syncGlobalBack();
  });

  const wsEl = document.getElementById('workspace');
  if (wsEl) {
    wsEl.addEventListener('prism:project-opened', () => {
      pendingFromKey = null;
      settledNavKey = 'local';
      syncGlobalBack();
    });
    new MutationObserver(syncGlobalBack).observe(wsEl, { attributes: true, attributeFilter: ['hidden'] });
  }

  new MutationObserver(syncGlobalBack).observe(document.body, { attributes: true, attributeFilter: ['class'] });

  // Intercept top header controls in capture phase so switching never gets blocked by an open page
  document.getElementById('role-home-link')?.addEventListener('click', (event) => {
    if (hasTrueModal()) return;
    if (pageStack.length) {
      if (!closeAllPages()) {
        event.stopImmediatePropagation();
      }
    }
  }, true);

  document.getElementById('sections-open')?.addEventListener('click', (event) => {
    if (hasTrueModal()) return;
    if (pageStack.length) {
      if (!prepareSwitch('sections', { stayOnStage: true })) {
        event.stopImmediatePropagation();
      }
    }
  }, true);

  document.getElementById('desktop-home')?.addEventListener('click', (event) => {
    if (hasTrueModal()) return;
    if (pageStack.length) {
      if (!prepareSwitch('library-menu', { stayOnStage: true })) {
        event.stopImmediatePropagation();
      }
    }
  }, true);

  // Sync active nav highlight whenever library heading changes
  const libHeading = document.getElementById('library-heading');
  if (libHeading) {
    new MutationObserver(() => {
      const top = activePage();
      if (top?.id === 'desktop-library' && !pendingNavKey) {
        emitPageChanged(top);
      }
    }).observe(libHeading, { childList: true, characterData: true, subtree: true });
  }

  window.prismPageHost = Object.freeze({
    stage,
    isModal,
    hasTrueModal,
    activePage,
    prepareSwitch,
    closeAllPages,
    goBack,
    canGoBack,
    refreshNav: () => emitPageChanged(activePage()),
    currentNavKey: () => currentNavKey,
    setPendingNavKey(key) {
      pendingNavKey = key;
    },
  });
})();
