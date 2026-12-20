(() => {
  'use strict';

  function createNavHistoryStack(limit = 30) {
    const backStack = [];
    const forwardStack = [];
    let suppressKey = null;

    return {
      push(fromKey, toKey) {
        if (!fromKey || fromKey === toKey) return false;
        if (suppressKey && (toKey === suppressKey || suppressKey === '*')) {
          suppressKey = null;
          return false;
        }
        forwardStack.length = 0;
        if (backStack[backStack.length - 1] !== fromKey) {
          backStack.push(fromKey);
          if (backStack.length > limit) backStack.shift();
        }
        return true;
      },
      stepBack(currentKey, resolver) {
        while (backStack.length) {
          const prevKey = backStack.pop();
          if (!prevKey || prevKey === currentKey) continue;
          suppressKey = prevKey;
          const ok = typeof resolver === 'function' ? resolver(prevKey) : true;
          if (ok) {
            if (currentKey && forwardStack[forwardStack.length - 1] !== currentKey) {
              forwardStack.push(currentKey);
              if (forwardStack.length > limit) forwardStack.shift();
            }
            return prevKey;
          }
          suppressKey = null;
        }
        return null;
      },
      stepForward(currentKey, resolver) {
        while (forwardStack.length) {
          const nextKey = forwardStack.pop();
          if (!nextKey || nextKey === currentKey) continue;
          suppressKey = nextKey;
          const ok = typeof resolver === 'function' ? resolver(nextKey) : true;
          if (ok) {
            if (currentKey && backStack[backStack.length - 1] !== currentKey) {
              backStack.push(currentKey);
              if (backStack.length > limit) backStack.shift();
            }
            return nextKey;
          }
          suppressKey = null;
        }
        return null;
      },
      suppressNext(key = '*') {
        suppressKey = key;
      },
      clearSuppress() {
        suppressKey = null;
      },
      canStepBack() {
        return backStack.length > 0;
      },
      canStepForward() {
        return forwardStack.length > 0;
      },
      clear() {
        backStack.length = 0;
        forwardStack.length = 0;
        suppressKey = null;
      },
      snapshot() {
        return { back: [...backStack], forward: [...forwardStack] };
      },
    };
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { createNavHistoryStack };
    return;
  }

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
    'quick-open-dialog',
    'workspace-search-dialog',
    'prism-shortcuts-dialog',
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
  const history = createNavHistoryStack(30);
  const modalOriginMap = new WeakMap();
  let pageAbortController = new AbortController();
  let pageGen = 1;
  let pendingNavKey = null;
  let pendingFromKey = null;
  let currentNavKey = null;
  let settledNavKey = null;
  let switching = false;
  let switchTimer = 0;
  let dirtyConfirming = false;
  let lastNavTrigger = null;

  function resetPageAbort() {
    pageGen += 1;
    try {
      pageAbortController.abort();
    } catch {
      /* ignore */
    }
    pageAbortController = new AbortController();
    return pageAbortController.signal;
  }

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

  function makeChevronRightIcon() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('prism-back-icon');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M5.75 3.5L10.25 8l-4.5 4.5');
    svg.append(path);
    return svg;
  }

  function createBackButton(id = '', cls = 'prism-page-back') {
    const b = document.createElement('button');
    b.type = 'button';
    if (id) b.id = id;
    b.className = cls;
    b.dataset.prismBack = 'true';
    b.setAttribute('aria-label', '后退');
    b.title = '后退到上一页 (⌘[ / Alt+←)';
    const label = document.createElement('span');
    label.textContent = '后退';
    b.append(makeChevronLeftIcon(), label);
    b.addEventListener('click', () => {
      void goBack();
    });
    return b;
  }

  function createForwardButton() {
    const b = document.createElement('button');
    b.type = 'button';
    b.id = 'prism-global-forward';
    b.className = 'prism-global-forward';
    b.setAttribute('aria-label', '前进');
    b.title = '前进到下一页 (⌘] / Alt+→)';
    b.append(makeChevronRightIcon());
    b.addEventListener('click', () => {
      void goForward();
    });
    return b;
  }

  const globalBackBtn = createBackButton('prism-global-back', 'prism-global-back');
  globalBackBtn.hidden = true;
  const globalForwardBtn = createForwardButton();
  globalForwardBtn.hidden = true;
  const appIdentity = document.querySelector('.bar .app-identity');
  const roleHomeLink = document.getElementById('role-home-link');
  if (appIdentity) {
    if (roleHomeLink && roleHomeLink.parentElement === appIdentity) {
      appIdentity.insertBefore(globalBackBtn, roleHomeLink);
      appIdentity.insertBefore(globalForwardBtn, roleHomeLink);
    } else {
      appIdentity.append(globalBackBtn, globalForwardBtn);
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
    history.push(fromKey, toKey);
    syncGlobalBack();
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
    if (pageStack.length > 0 || history.canStepBack()) return true;
    if (document.body.classList.contains('on-role-home')) return false;
    const ws = document.getElementById('workspace');
    return Boolean(ws && !ws.hidden && document.body.classList.contains('has-role-account'));
  }

  function canGoForward() {
    if (hasTrueModal()) return false;
    return history.canStepForward();
  }

  function syncGlobalBack() {
    const backOk = canGoBack();
    const fwdOk = canGoForward();
    globalBackBtn.hidden = !backOk && !fwdOk;
    globalBackBtn.disabled = !backOk;
    globalForwardBtn.hidden = !backOk && !fwdOk;
    globalForwardBtn.disabled = !fwdOk;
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
    stage.scrollLeft = 0;
    // 从本地源码视图切到页时，外层 editor-canvas 可能还留着代码行的横向滚动
    // （例如刚点了 /find 的 src/app.js:2）。此时页面占的是恢复侧栏后的主区，
    // 不清零会让整页左移 100+px、被侧栏裁掉（真机 0.27.42 /看报告 复现）。
    stage.parentElement?.scrollTo?.({ top: 0, left: 0 });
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

  function restoreModalFocus(dialog) {
    const origin = modalOriginMap.get(dialog);
    modalOriginMap.delete(dialog);
    if (!origin?.isConnected) return;
    queueMicrotask(() => {
      if (hasTrueModal()) return;
      const active = document.activeElement;
      if (active === document.body || active === null || dialog.contains(active)) {
        try {
          origin.focus({ preventScroll: true });
        } catch {
          /* ignore */
        }
      }
    });
  }

  HTMLDialogElement.prototype.showModal = function prismPatchedShowModal() {
    if (isModal(this)) {
      if (!this.open && document.activeElement instanceof HTMLElement) {
        modalOriginMap.set(this, document.activeElement);
      }
      return origShowModal.call(this);
    }
    return enterPage(this);
  };

  HTMLDialogElement.prototype.close = function prismPatchedClose(returnValue) {
    if (pageStack.includes(this) || (this.classList.contains('prism-page-surface') && this.parentElement === stage)) {
      return exitPage(this, returnValue);
    }
    const res = origClose.call(this, returnValue);
    if (isModal(this)) restoreModalFocus(this);
    return res;
  };

  function clearDirtyFlags(scopeEl) {
    if (!scopeEl) return;
    if (scopeEl.hasAttribute?.('data-prism-dirty')) scopeEl.removeAttribute('data-prism-dirty');
    scopeEl.querySelectorAll?.('[data-prism-dirty]')?.forEach((el) => el.removeAttribute('data-prism-dirty'));
  }

  function findDirtyInPages(pages) {
    for (const p of pages) {
      if (!p?.open) continue;
      if (p.dataset?.prismDirty === 'true' || p.querySelector('[data-prism-dirty="true"]')) return p;
    }
    return null;
  }

  function confirmDirtyLeave(dirtyPage, replayFn) {
    if (dirtyConfirming) return;
    dirtyConfirming = true;
    const ask = window.prismUX?.confirm
      ? window.prismUX.confirm({
          title: '离开当前页面？',
          message: '当前表单有尚未保存的更改，离开后内容将丢失。',
          okLabel: '放弃更改并离开',
          cancelLabel: '继续编辑',
          destructive: true,
        })
      : Promise.resolve(true);
    void ask
      .then((ok) => {
        if (!ok) return;
        clearDirtyFlags(dirtyPage);
        if (typeof replayFn === 'function') replayFn();
      })
      .finally(() => {
        dirtyConfirming = false;
      });
  }

  // Close all open embedded pages (respecting explicit write locks without triggering subview cancel navigation)
  function prepareSwitch(navKey = null, { stayOnStage = true, replayFn = null } = {}) {
    if (hasTrueModal()) return false;
    const fromKey = settledNavKey || activeViewKey();
    if (!pageStack.length) {
      resetPageAbort();
      pendingFromKey = history.snapshot().back.length || fromKey ? fromKey : null;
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

    const dirtyPage = findDirtyInPages(snapshot);
    if (dirtyPage) {
      const triggerEl = lastNavTrigger;
      const replay =
        typeof replayFn === 'function'
          ? replayFn
          : triggerEl?.isConnected
            ? () => triggerEl.click()
            : null;
      confirmDirtyLeave(dirtyPage, replay);
      return false;
    }

    resetPageAbort();
    pendingFromKey = fromKey;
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

  function closeAllPages(replayFn = null) {
    const ok = prepareSwitch(null, { stayOnStage: false, replayFn });
    if (ok) {
      pendingFromKey = null;
      settledNavKey = activeViewKey();
    }
    return ok;
  }

  function goHomeCleanly() {
    history.suppressNext('*');
    if (window.prismRoleHome?.preferHome) {
      window.prismRoleHome.preferHome();
    } else {
      closeAllPages(() => goHomeCleanly());
      const homeLink = document.getElementById('role-home-link');
      if (homeLink && !homeLink.hidden) homeLink.click();
    }
    settledNavKey = activeViewKey();
    history.clearSuppress();
    syncGlobalBack();
  }

  function navigateToKey(targetKey) {
    if (!targetKey) return false;
    if (targetKey === 'home') {
      goHomeCleanly();
      return true;
    }
    if (targetKey === 'local') {
      const ws = document.getElementById('workspace');
      if (ws && !ws.hidden) {
        closeAllPages();
        if (document.body.classList.contains('on-role-home')) {
          ws.dispatchEvent(new CustomEvent('prism:project-opened', { detail: globalBackBtn }));
        }
        document.getElementById('file')?.focus({ preventScroll: true });
        settledNavKey = 'local';
        history.clearSuppress();
        syncGlobalBack();
        return true;
      }
      return false;
    }
    if (targetKey === 'sections') {
      if (prepareSwitch('sections', { stayOnStage: true })) {
        window.prismSections?.open?.(globalBackBtn);
        return true;
      }
      return false;
    }
    const navBtn = document.querySelector(`#prism-nav-rail .prism-nav-item[data-nav-key="${CSS.escape(targetKey)}"]`);
    if (navBtn && !navBtn.disabled) {
      navBtn.click();
      return true;
    }
    return false;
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

    const curKey = activeViewKey();
    const stepped = history.stepBack(curKey, (prevKey) => navigateToKey(prevKey));
    if (stepped) {
      syncGlobalBack();
      return true;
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

  function goForward() {
    if (hasTrueModal()) return false;
    const curKey = activeViewKey();
    const stepped = history.stepForward(curKey, (nextKey) => navigateToKey(nextKey));
    if (stepped) {
      syncGlobalBack();
      return true;
    }
    return false;
  }

  // Track nav button clicks synchronously so dirty-form leave confirmation can replay the action
  document.addEventListener('click', (event) => {
    const btn = event.target?.closest?.(
      '#prism-nav-rail .prism-nav-item, #prism-top-tabs .prism-top-tab, #role-home-link, #sections-open, #desktop-home',
    );
    if (btn) {
      lastNavTrigger = btn;
      queueMicrotask(() => {
        if (lastNavTrigger === btn) lastNavTrigger = null;
      });
    }
  }, true);

  // Handle Escape (close page) & Back/Forward shortcuts (⌘[/⌘], Alt+Left/Right)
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
    if (!isTyping && (((event.metaKey || event.ctrlKey) && event.key === ']') || (event.altKey && event.key === 'ArrowRight'))) {
      if (canGoForward()) {
        event.preventDefault();
        goForward();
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

  // Mouse side buttons (Back = 3, Forward = 4)
  window.addEventListener('mouseup', (event) => {
    if (hasTrueModal()) return;
    if (event.button === 3 && canGoBack()) {
      event.preventDefault();
      goBack();
    } else if (event.button === 4 && canGoForward()) {
      event.preventDefault();
      goForward();
    }
  });

  // Trackpad two-finger horizontal swipe navigation (disabled inside horizontal scrollers)
  let swipeDx = 0;
  let swipeResetTimer = 0;
  let swipeCooldownUntil = 0;
  function hasHorizontalScroller(el) {
    let cur = el instanceof Element ? el : el?.parentElement;
    while (cur && cur !== document.body) {
      if (cur.id === 'preview' || cur.tagName === 'PRE' || cur.tagName === 'CODE' || cur.classList?.contains('prism-open-tabs')) {
        return true;
      }
      if (cur.scrollWidth > cur.clientWidth + 4) {
        const overflowX = getComputedStyle(cur).overflowX;
        if (overflowX === 'auto' || overflowX === 'scroll') return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }
  window.addEventListener('wheel', (event) => {
    if (hasTrueModal()) return;
    const now = Date.now();
    if (now < swipeCooldownUntil) return;
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY) * 2.2 || Math.abs(event.deltaX) < 12) return;
    if (hasHorizontalScroller(event.target)) return;
    swipeDx += event.deltaX;
    window.clearTimeout(swipeResetTimer);
    swipeResetTimer = window.setTimeout(() => {
      swipeDx = 0;
    }, 180);
    if (swipeDx <= -110 && canGoBack()) {
      swipeDx = 0;
      swipeCooldownUntil = now + 450;
      goBack();
    } else if (swipeDx >= 110 && canGoForward()) {
      swipeDx = 0;
      swipeCooldownUntil = now + 450;
      goForward();
    }
  }, { passive: true });

  window.addEventListener('prism:account-changed', () => {
    history.clear();
    resetPageAbort();
    pendingFromKey = null;
    settledNavKey = activeViewKey();
    syncGlobalBack();
  });

  window.addEventListener('prism:space-changed', () => {
    history.clear();
    resetPageAbort();
    pendingFromKey = null;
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
    goForward,
    canGoBack,
    canGoForward,
    goHomeCleanly,
    activeViewKey,
    currentSignal: () => pageAbortController.signal,
    pageGeneration: () => pageGen,
    clearDirtyFlags,
    refreshNav: () => emitPageChanged(activePage()),
    currentNavKey: () => currentNavKey,
    setPendingNavKey(key) {
      pendingNavKey = key;
    },
  });
})();
