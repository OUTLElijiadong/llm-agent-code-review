'use strict';

function createEnterpriseAssistantControls() {
  const detail = byId('client-chat-detail');
  const history = byId('client-chat-scroll');
  const toolbar = byId('client-chat-run-buttons');
  const stopButton = byId('client-chat-run-stop');
  const clarificationButton = byId('client-chat-run-clarification');
  const panel = byId('client-chat-run-panel');
  const title = byId('client-chat-run-panel-title');
  const body = byId('client-chat-run-panel-content');
  const actions = byId('client-chat-run-panel-actions');
  const statusNames = {
    waiting: '等待材料确认', complete: '材料确认已完成', denied: '本次回复材料未获允许',
    expired: '确认已过期', stale: '材料或权限已变化', cancelled: '已停止', superseded: '已被后续确认替代',
  };
  const decisions = { pending: '待选择', allow: '已采用', unrelated: '已排除', deny: '已拒绝' };
  const choices = { allow: '采用', unrelated: '排除', deny: '拒绝' };
  const decisionStates = new Set(['waiting', 'complete', 'denied']);
  const expired = '设备配对已失效。';
  const denied = '当前企业小菱不可用，请核对会话权限和计费小组。';
  const unavailable = '暂时无法连接企业小菱，请重试。';
  const oldSite = '当前主站或该会话未提供小菱运行。';
  const malformed = '无法核对小菱运行回执。';
  const unclear = '本次操作结果待核对，正在重新读取。';
  const changed = '运行或材料已更新，请重新确认。';
  const networkErrors = new Set(['运行状态正在更新，请先刷新核对。', '请求过于频繁，请稍后重试。', unavailable, malformed]);
  let current;

  function element(tag, children = '', className) {
    const node = document.createElement(tag);
    if (children) node.textContent = children;
    if (className) node.className = className;
    return node;
  }

  function button(label, key, handler, className) {
    const node = element('button', label, className);
    node.type = 'button';
    node.dataset.runControlFocus = key;
    node.addEventListener('click', handler);
    return node;
  }

  function active(scope) {
    return Boolean(scope && current === scope && scope.isCurrent());
  }

  function reset() {
    current = null;
    toolbar.hidden = stopButton.hidden = clarificationButton.hidden = panel.hidden = true;
    delete detail.dataset.runControl;
    body.replaceChildren();
    actions.replaceChildren();
  }

  function enter(options) {
    reset();
    current = { ...options, stoppable: [], pages: new Map(), cursor: null, available: false, error: '', blocked: false };
    void refresh(true);
  }

  function id(value) {
    return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);
  }

  function runId(value) {
    return typeof value === 'string' && /^ear_[a-f0-9]{32}$/.test(value);
  }

  function version(value) {
    return Number.isSafeInteger(value) && value > 0;
  }

  function revision(value) {
    return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
  }

  function validCard(card) {
    return runId(card?.run_id) && id(card.source_message_id) && id(card.request_id)
      && version(card.version) && version(card.run_version) && revision(card.revision) && Object.hasOwn(statusNames, card.status)
      && typeof card.can_resume === 'boolean' && Array.isArray(card.candidates) && card.candidates.length <= 30
      && card.candidates.every(candidate => id(candidate?.message_id) && id(candidate.author_id)
        && typeof candidate.content === 'string' && typeof candidate.can_decide === 'boolean'
        && Object.hasOwn(decisions, candidate.decision) && revision(candidate.revision));
  }

  async function request(scope, input) {
    const data = await invoke('workspace_enterprise_assistant', {
      expectedAccountId: scope.identity.accountId,
      expectedDeviceId: scope.identity.deviceId,
      request: { ...input, enterprise_id: scope.enterpriseId, conversation_id: scope.conversationId },
    });
    if (data?.device_id !== scope.identity.deviceId || data.account_id !== scope.identity.accountId
      || data.enterprise_id !== scope.enterpriseId || data.conversation_id !== scope.conversationId) throw malformed;
    return data;
  }

  function validControls(data, beforeId) {
    return Array.isArray(data.stoppable) && data.stoppable.every(item => runId(item?.run_id) && version(item.version))
      && Array.isArray(data.clarifications) && data.clarifications.every(validCard)
      && (data.next_before_id === null || (id(data.next_before_id) && data.next_before_id !== beforeId));
  }

  function availableCards(scope) {
    const unique = new Map();
    for (const [cursor, cards] of scope.pages) {
      for (const card of cards) {
        if (!unique.has(card.request_id)) unique.set(card.request_id, { card, cursor });
      }
    }
    return [...unique.values()];
  }

  function selectedCard(scope, requestId = scope.view?.requestId) {
    return availableCards(scope).find(entry => entry.card.request_id === requestId);
  }

  function canDecide(card, candidate) {
    return decisionStates.has(card.status) && candidate.can_decide;
  }

  function canResume(card) {
    return card.status === 'complete' && card.can_resume;
  }

  function canConfirm(scope, input) {
    if (!input || scope.blocked) return false;
    if (input.action === 'cancel') return scope.stoppable.some(run => run.run_id === input.run_id && run.version === input.expected_version);
    const card = selectedCard(scope, input.request_id)?.card;
    if (card?.run_id !== input.run_id) return false;
    if (input.action === 'resume') return canResume(card) && card.revision === input.expected_revision;
    const candidate = card.candidates.find(entry => entry.message_id === input.source_message_id);
    return Boolean(candidate && canDecide(card, candidate) && candidate.revision === input.expected_revision);
  }

  function show(scope, view, key) {
    if (!active(scope) || scope.writing) return;
    if (!scope.view) scope.historyScrollTop = history.scrollTop;
    scope.view = view;
    paint(scope);
    panel.scrollIntoView({ block: 'nearest' });
    const desired = key && [...panel.querySelectorAll('button')].find(node => node.dataset.runControlFocus === key);
    (desired || title).focus({ preventScroll: true });
  }

  function fallback(scope) {
    const entry = scope.opener;
    if (entry && !entry.hidden) entry.focus({ preventScroll: true });
    else scope.focusComposer();
  }

  function dismiss() {
    const scope = current;
    if (!active(scope) || !scope.view) return false;
    if (scope.writing) return true;
    if (scope.view.type === 'confirm' && scope.view.from) {
      const { from, focusKey } = scope.view;
      show(scope, from, focusKey);
    } else {
      scope.view = null;
      paint(scope);
      fallback(scope);
    }
    return true;
  }

  function panelButton(label, key, callback, parent = actions, className) {
    parent.append(button(label, key, callback, className));
  }

  function displayStopPicker(scope) {
    title.textContent = '选择要停止的运行';
    for (const target of scope.stoppable) {
      const label = scope.sourceForRun(target.run_id) || target.run_id;
      panelButton(label, target.run_id, () => confirmStop(scope, target, { type: 'stop-list' }), body);
    }
    panelButton('返回会话', 'back', dismiss);
  }

  function displayClarifications(scope) {
    title.textContent = '回复材料确认';
    for (const { card } of availableCards(scope)) {
      const item = element('p', statusNames[card.status]);
      const source = scope.sourceForMessage(card.source_message_id);
      if (source) item.append(document.createTextNode(' · ' + source));
      body.append(item);
      panelButton('查看材料', 'card/' + card.request_id, () => show(scope, { type: 'card', requestId: card.request_id }), body);
    }
    if (!availableCards(scope).length) body.append(element('p', '暂无需要确认的回复材料。'));
    if (scope.cursor) panelButton('加载更多', 'more', () => void read(scope, scope.cursor));
    panelButton('返回会话', 'back', dismiss);
  }

  function displayCard(scope) {
    title.textContent = '回复材料确认';
    const { card } = selectedCard(scope) || {};
    if (!card) {
      body.append(element('p', '这份确认暂不可用。'));
      panelButton('返回会话', 'back', dismiss);
      return;
    }
    body.append(element('p', statusNames[card.status], 'client-community-meta'));
    for (const [index, candidate] of card.candidates.entries()) {
      const article = element('article', '', 'client-chat-run-candidate');
      const author = scope.authorForMessage(candidate.message_id)
        || (candidate.author_id === scope.identity.accountId ? '我' : '会话成员');
      article.setAttribute('aria-label', '材料 ' + (index + 1));
      article.append(element('p', author + ' · ' + decisions[candidate.decision], 'client-community-meta'),
        element('blockquote', candidate.content, 'client-community-text'));
      if (canDecide(card, candidate)) {
        const group = element('div', '', 'client-chat-tools');
        for (const [decision, label] of Object.entries(choices)) {
          const key = candidate.message_id + '/' + decision;
          panelButton(label, key, () => show(scope, {
            type: 'confirm', from: scope.view, focusKey: key,
            headline: '确认' + label + '？', label: '确认' + label, content: candidate.content,
            input: { action: 'decide', run_id: card.run_id, request_id: card.request_id,
              source_message_id: candidate.message_id, decision, expected_revision: candidate.revision },
          }, 'cancel'), group);
        }
        article.append(group);
      }
      body.append(article);
    }
    if (canResume(card)) {
      panelButton('继续回复', 'resume', () => show(scope, {
        type: 'confirm', from: scope.view, focusKey: 'resume',
        headline: '继续这次回复？', label: '确认继续',
        input: { action: 'resume', run_id: card.run_id, request_id: card.request_id, expected_revision: card.revision },
      }, 'cancel'), actions, 'primary');
    }
    if (availableCards(scope).length > 1 || scope.cursor) {
      panelButton('返回澄清列表', 'list', () => show(scope, { type: 'list' }));
    } else panelButton('返回会话', 'back', dismiss);
  }

  function displayConfirmation(scope) {
    const view = scope.view;
    title.textContent = view.headline;
    if (view.content) body.append(element('p', view.content, 'client-community-text'));
    panelButton('取消', 'cancel', dismiss);
    const kind = view.input.action === 'cancel' || view.input.decision === 'deny' ? 'client-chat-run-danger' : 'primary';
    panelButton(view.label, 'confirm', () => void mutate(scope, view), actions, kind);
  }

  function paint(scope) {
    const focus = panel.contains(document.activeElement) ? document.activeElement.dataset.runControlFocus : null;
    const stopFocused = document.activeElement === stopButton;
    const clarifyFocused = document.activeElement === clarificationButton;
    stopButton.hidden = !scope.stoppable.length;
    clarificationButton.hidden = !availableCards(scope).length && !scope.cursor;
    toolbar.hidden = stopButton.hidden && clarificationButton.hidden;
    const wasOpen = !panel.hidden;
    panel.hidden = !scope.view;
    panel.setAttribute('aria-busy', String(Boolean(scope.reading || scope.writing)));
    if (scope.view) detail.dataset.runControl = '';
    else {
      delete detail.dataset.runControl;
      if (wasOpen) history.scrollTop = scope.historyScrollTop;
    }
    body.replaceChildren();
    actions.replaceChildren();
    if (scope.view?.type === 'stop-list') displayStopPicker(scope);
    if (scope.view?.type === 'list') displayClarifications(scope);
    if (scope.view?.type === 'card') displayCard(scope);
    if (scope.view?.type === 'confirm') displayConfirmation(scope);
    for (const control of panel.querySelectorAll('button')) {
      if (control.dataset.runControlFocus !== 'cancel' && control.dataset.runControlFocus !== 'back') {
        const disabled = scope.writing || control.dataset.runControlFocus === 'confirm'
          && (scope.reading || !canConfirm(scope, scope.view.input));
        control.setAttribute('aria-disabled', String(Boolean(disabled)));
      }
    }
    if (focus && document.activeElement === document.body && scope.view) {
      const control = [...panel.querySelectorAll('button')].find(node => node.dataset.runControlFocus === focus);
      (control || title).focus({ preventScroll: true });
    }
    const disappeared = (stopFocused && stopButton.hidden) || (clarifyFocused && clarificationButton.hidden);
    if (!scope.view && disappeared) scope.focusComposer();
    scope.onChange();
  }

  function changePage(scope, data, beforeId) {
    scope.available = true;
    scope.stoppable = data.stoppable;
    scope.pages.set(beforeId, data.clarifications);
    if ([...scope.pages.keys()].at(-1) === beforeId) {
      scope.cursor = data.next_before_id;
    }
  }

  function privilegeFailure(scope, error) {
    if (error === expired) {
      reset();
      scope.onPairingLost();
      return true;
    }
    if (error !== denied && error !== oldSite) return false;
    const reveal = scope.available && error === denied;
    const hadPanelFocus = panel.contains(document.activeElement);
    scope.stoppable = [];
    scope.pages.clear();
    scope.cursor = null;
    scope.view = null;
    scope.blocked = true;
    scope.error = reveal ? denied : '';
    paint(scope);
    if (hadPanelFocus) fallback(scope);
    return true;
  }

  async function read(scope, beforeId = null, keepError = false) {
    if (!active(scope) || scope.reading || (scope.writing && !keepError)) return;
    const ticket = {};
    scope.reading = ticket;
    if (scope.view) paint(scope);
    const matches = () => active(scope) && scope.reading === ticket;
    try {
      const data = await request(scope, { action: 'controls', before_id: beforeId });
      if (!matches()) return;
      if (!validControls(data, beforeId)) throw malformed;
      scope.blocked = false;
      if (!keepError) scope.error = '';
      changePage(scope, data, beforeId);
      if (scope.view?.type === 'confirm' && !canConfirm(scope, scope.view.input)) {
        scope.error = changed;
        if (scope.view.from) show(scope, scope.view.from);
        else {
          scope.view = null;
          paint(scope);
          fallback(scope);
        }
      }
    } catch (problem) {
      if (!matches() || privilegeFailure(scope, problem)) return;
      if (scope.available) scope.error = networkErrors.has(problem) ? problem : unavailable;
      else scope.blocked = true;
    } finally {
      if (matches()) {
        scope.reading = null;
        paint(scope);
      }
    }
  }

  function refresh(force = false) {
    const scope = current;
    if (!active(scope) || (scope.blocked && !force)) return;
    const beforeId = selectedCard(scope, scope.view?.requestId ?? scope.view?.input?.request_id)?.cursor ?? null;
    void read(scope, beforeId);
  }

  function confirmStop(scope, target, from = null) {
    const currentTarget = scope.stoppable.find(run => run.run_id === target.run_id && run.version === target.version);
    if (!active(scope) || !currentTarget) return;
    show(scope, {
      type: 'confirm', from, focusKey: target.run_id, headline: '停止本次运行？', label: '确认停止',
      content: scope.sourceForRun(target.run_id),
      input: { action: 'cancel', run_id: target.run_id, expected_version: target.version },
    }, 'cancel');
  }

  async function mutate(scope, view) {
    if (!active(scope) || scope.view !== view || scope.reading || scope.writing || !canConfirm(scope, view.input)) return;
    const { input } = view;
    const selection = selectedCard(scope, input.request_id);
    const beforeId = selection?.cursor ?? null;
    scope.writing = true;
    scope.error = '';
    paint(scope);
    try {
      const data = await request(scope, input);
      if (!active(scope) || scope.view !== view) return;
      if (input.action === 'decide') {
        if (!validControls(data, null) || data.clarifications.length !== 1
          || data.clarifications[0].run_id !== input.run_id || data.clarifications[0].request_id !== input.request_id) throw malformed;
        const cards = scope.pages.get(beforeId).map(card => card.request_id === input.request_id ? data.clarifications[0] : card);
        scope.pages.set(beforeId, cards);
        scope.view = view.from;
      } else {
        if (!scope.onRuns(data.items, input.run_id)) throw malformed;
        scope.stoppable = scope.stoppable.filter(run => run.run_id !== input.run_id);
        if (input.action === 'resume' && scope.pages.has(beforeId)) {
          scope.pages.set(beforeId, scope.pages.get(beforeId).filter(card => card.request_id !== input.request_id));
        }
        scope.view = null;
      }
    } catch (problem) {
      if (!active(scope) || scope.view !== view) return;
      if ((problem === expired || problem === denied) && privilegeFailure(scope, problem)) return;
      scope.error = unclear;
      scope.view = view.from;
      await read(scope, beforeId, true);
      if (!active(scope)) return;
      if (input.action !== 'decide' && !scope.blocked) {
        const status = await scope.onRunRefresh(input.run_id, selection?.card.source_message_id);
        if (!active(scope)) return;
        if (input.action === 'resume' && status && status !== 'awaiting_clarification') scope.view = null;
      }
      if (scope.error === unclear) scope.error = '操作回执未确认，已重新读取当前状态。';
    } finally {
      if (active(scope)) {
        scope.writing = false;
        const focus = document.activeElement;
        const restoreFocus = focus === document.body || panel.contains(focus);
        paint(scope);
        if (restoreFocus) {
          if (scope.view) {
            const control = [...panel.querySelectorAll('button')].find(node => node.dataset.runControlFocus === view.focusKey);
            (control || title).focus({ preventScroll: true });
          } else fallback(scope);
        }
      }
    }
  }

  stopButton.addEventListener('click', () => {
    const scope = current;
    if (!active(scope) || !scope.stoppable.length) return;
    scope.opener = stopButton;
    if (scope.stoppable.length === 1) confirmStop(scope, scope.stoppable[0]);
    else show(scope, { type: 'stop-list' });
  });

  clarificationButton.addEventListener('click', () => {
    const scope = current;
    if (!active(scope)) return;
    const cards = availableCards(scope);
    if (!cards.length && !scope.cursor) return;
    scope.opener = clarificationButton;
    if (cards.length === 1 && !scope.cursor) show(scope, { type: 'card', requestId: cards[0].card.request_id });
    else show(scope, { type: 'list' });
  });

  function state() {
    return active(current) ? { error: current.error, busy: current.writing } : { error: '', busy: false };
  }

  return { enter, reset, dismiss, refresh, state };
}
