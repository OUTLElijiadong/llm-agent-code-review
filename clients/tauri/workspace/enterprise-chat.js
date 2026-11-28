'use strict';

function createEnterpriseChat(dialog) {
  const root = byId('client-conversations');
  const heading = byId('client-chat-title');
  const context = byId('client-chat-context');
  const back = byId('client-chat-back');
  const state = byId('client-chat-status');
  const failure = byId('client-chat-error');
  const choices = byId('client-chat-choices');
  const controls = byId('client-chat-actions');
  const detail = byId('client-chat-detail');
  const history = byId('client-chat-scroll');
  const transcript = byId('client-chat-messages');
  const older = byId('client-chat-older');
  const refresh = byId('client-chat-refresh');
  const latest = byId('client-chat-latest');
  const composer = byId('client-chat-composer');
  const text = byId('client-chat-content');
  const send = byId('client-chat-send');
  const assistant = createEnterpriseAssistant();
  const roomKinds = { company: '公司群', group: '小组群', direct: '私聊' };
  const disconnected = '设备配对已失效。';
  const denied = '当前企业会话权限已变化。';
  const missing = '该会话当前不可用。';
  const unavailable = '暂时无法连接企业会话，请重试。';
  const invalid = '请填写有效的消息或会话。';
  const unsupported = '当前主站暂未提供企业会话。';
  const malformed = '无法核对企业会话回执。';
  const retryable = new Set([unavailable, '请求过于频繁，请稍后重试。']);
  const known = new Set([...retryable, disconnected, denied, missing, invalid, malformed,
    unsupported, '此消息编号已用于其他内容。']);
  const time = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
  const drafts = new Map();
  let savedIdentity;
  let scope;
  let timer;

  function setText(node, value) {
    if (node.textContent !== value) node.textContent = value;
  }

  function make(tag, label, className) {
    const node = document.createElement(tag);
    if (label) node.textContent = label;
    if (className) node.className = className;
    return node;
  }

  function button(label, handle, key = label) {
    const node = make('button', label);
    node.type = 'button';
    node.dataset.chatFocus = key;
    node.addEventListener('click', handle);
    return node;
  }

  function current(active, view = active.view) {
    return scope === active && active.view === view && dialog.open && active.isCurrent();
  }

  function syncIdentity(identity) {
    const key = identity ? identity.deviceId + '/' + identity.accountId : null;
    if (savedIdentity === key) return;
    savedIdentity = key;
    drafts.clear();
    reset();
  }

  function reset() {
    window.clearTimeout(timer);
    assistant.reset();
    scope = null;
    root.hidden = true;
    delete dialog.dataset.enterpriseChat;
    choices.replaceChildren();
    controls.replaceChildren();
    transcript.replaceChildren();
    text.value = '';
    setText(failure, '');
    setText(state, '');
  }

  function isId(value) {
    return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);
  }

  function compareId(a, b) {
    return a.length - b.length || a.localeCompare(b);
  }

  function validRoom(room) {
    return isId(room?.id) && typeof room.name === 'string' && Boolean(room.name.trim())
      && Object.hasOwn(roomKinds, room.kind) && (room.kind === 'company' ? room.target_id === null : isId(room.target_id));
  }

  function validMessage(message, id) {
    return isId(message?.id) && message.conversation_id === id && ['human', 'assistant'].includes(message.sender_type)
      && typeof message.sender_name === 'string' && typeof message.content === 'string';
  }

  function validCursor(value, previous) {
    return value === null || (isId(value) && value !== previous);
  }

  async function request(active, input) {
    const data = await invoke('workspace_enterprise_chat', {
      expectedAccountId: active.identity.accountId,
      expectedDeviceId: active.identity.deviceId,
      request: { ...input, enterprise_id: active.company.id },
    });
    if (data?.account_id !== active.identity.accountId || data.device_id !== active.identity.deviceId
      || data.enterprise_id !== active.company.id) throw malformed;
    return data;
  }

  function captureKey() {
    return root.contains(document.activeElement) ? document.activeElement.dataset.chatFocus : null;
  }

  function focusChoice(key) {
    const button = key && [...choices.querySelectorAll('[data-chat-focus]'),
      ...controls.querySelectorAll('[data-chat-focus]')].find(node => node.dataset.chatFocus === key && !node.disabled);
    (button || heading).focus();
  }

  function open(options) {
    syncIdentity(options.identity);
    const rooms = { kind: 'list', entries: new Map(), cursor: null, error: '', loaded: false };
    scope = { ...options, rooms, view: rooms };
    root.hidden = false;
    dialog.dataset.enterpriseChat = '';
    root.parentElement.scrollTop = 0;
    void readChoices(scope);
    heading.focus();
  }

  function paintStatus(view) {
    const assistantState = assistant.state();
    const problem = view.sendError || view.error || assistantState.error;
    setText(failure, problem);
    failure.hidden = !problem;
    setText(state, view.sending ? '正在发送…'
      : view.opening ? '正在打开会话…'
        : view.loading && !view.loaded ? '正在读取…' : assistantState.status);
  }

  function paintHeading(active) {
    const { view } = active;
    setText(heading, view.kind === 'room' ? view.room.name : view.kind === 'picker' ? '新建会话' : '企业会话');
    setText(context, view.blocked ? '' : active.company.name);
    context.hidden = !context.textContent;
    setText(back, view.blocked ? (view.recheck ? '返回企业列表' : '返回企业项目')
      : view.kind === 'room' || view.kind === 'picker' ? '返回会话列表' : '返回企业项目');
    choices.hidden = controls.hidden = view.kind === 'room';
    detail.hidden = view.kind !== 'room';
    paintStatus(view);
  }

  function paintChoices(active) {
    const { view } = active;
    const focus = captureKey();
    paintHeading(active);
    choices.replaceChildren();
    controls.replaceChildren();
    if (view.blocked) return;
    if (view.kind === 'picker') {
      const types = make('div', '', 'client-chat-types');
      types.setAttribute('role', 'group');
      types.setAttribute('aria-label', '会话类型');
      for (const [kind, label] of [['company', '选择公司群'], ['groups', '选择小组'], ['members', '选择成员']]) {
        const option = button(label, () => chooseKind(active, kind));
        option.setAttribute('aria-pressed', String(view.targetKind === kind));
        option.disabled = Boolean(view.opening);
        types.append(option);
      }
      choices.append(types);
    }
    const list = make('ul', '', 'activity-list');
    for (const entry of view.entries.values()) {
      const row = make('li');
      const choice = button(entry.name, () => chooseEntry(active, view, entry), 'item/' + entry.id);
      choice.classList.add('client-enterprise-entry');
      if (view.kind === 'picker') choice.setAttribute('aria-pressed', String(view.selected === entry.id));
      choice.disabled = Boolean(view.opening);
      row.append(choice);
      if (view.kind === 'list') {
        const facts = make('div', '', 'client-chat-room-meta');
        facts.append(make('small', roomKinds[entry.kind]));
        if (entry.last_message_preview) facts.append(make('p', entry.last_message_preview));
        row.append(facts);
      }
      list.append(row);
    }
    if (list.childElementCount) choices.append(list);
    if (view.loaded && !view.entries.size && !view.error && view.targetKind !== 'company') {
      const empty = view.kind === 'list' ? '暂无会话。' : view.targetKind === 'groups' ? '暂无可选小组。' : '暂无可选成员。';
      choices.append(make('p', empty, 'client-community-meta'));
    }
    if (view.kind === 'list' && view.loaded) controls.append(button('新建会话', () => openPicker(active)));
    if (view.kind === 'picker') {
      const confirm = button('打开会话', () => void openRoomOnServer(active));
      confirm.className = 'primary';
      confirm.disabled = Boolean(view.opening || view.loading || (!view.selected && view.targetKind !== 'company'));
      controls.append(confirm);
    }
    if (view.cursor) controls.append(button('加载更多', () => void readChoices(active, view.cursor)));
    if (view.kind === 'list' || (view.targetKind && view.targetKind !== 'company' && view.retry !== undefined)) {
      controls.append(button(view.retry !== undefined ? '重试' : '刷新', () => void readChoices(active, view.retry ?? null)));
    }
    for (const action of controls.querySelectorAll('button')) {
      if (view.loading || view.opening) action.setAttribute('aria-disabled', 'true');
    }
    if (focus && document.activeElement === document.body) focusChoice(focus);
  }

  function chooseEntry(active, view, entry) {
    if (!current(active, view) || view.opening) return;
    if (view.kind === 'list') {
      enterRoom(active, entry);
    } else if (!view.loading) {
      view.selected = entry.id;
      paintChoices(active);
      focusChoice('item/' + entry.id);
    }
  }

  function openPicker(active) {
    if (!current(active) || active.view.loading) return;
    active.view = { kind: 'picker', entries: new Map(), cursor: null, error: '', loaded: false };
    paintChoices(active);
    heading.focus();
  }

  function chooseKind(active, targetKind) {
    const previous = active.view;
    if (!current(active, previous) || previous.opening) return;
    active.view = { kind: 'picker', entries: new Map(), cursor: null, error: '', loaded: false, targetKind };
    if (targetKind === 'company') paintChoices(active);
    else void readChoices(active);
    focusChoice(targetKind === 'company' ? '选择公司群' : targetKind === 'groups' ? '选择小组' : '选择成员');
  }

  function stopWithScopeError(active, message) {
    for (const [key, draft] of drafts) {
      if (key.startsWith(active.company.id + '/') && (message !== malformed || !draft.request)
        && message !== unsupported) drafts.delete(key);
    }
    window.clearTimeout(timer);
    active.rooms.entries.clear();
    active.rooms.cursor = null;
    active.rooms.loaded = false;
    active.view = { kind: 'list', blocked: true, recheck: message !== unsupported, error: message };
    assistant.reset();
    transcript.replaceChildren();
    text.value = '';
    paintChoices(active);
    back.focus();
  }

  function errorMessage(problem) {
    return known.has(problem) ? problem : unavailable;
  }

  function handleFailure(active, view, message, isOpening = false) {
    if (message === disconnected) {
      syncIdentity(null);
      active.onPairingLost();
      return true;
    }
    if ([denied, malformed, unsupported].includes(message)) {
      stopWithScopeError(active, message);
      return true;
    }
    if (message === missing && view.kind === 'room') {
      window.clearTimeout(timer);
      drafts.delete(view.draftKey);
      active.rooms.entries.delete(view.room.id);
      active.rooms.loaded = false;
      active.view = active.rooms;
      assistant.reset();
      transcript.replaceChildren();
      text.value = '';
      void readChoices(active, null, message);
      heading.focus();
      return true;
    }
    if (message === missing && isOpening) {
      view.entries.delete(view.selected);
      view.selected = null;
    }
    if (message === missing && view.kind === 'list') {
      view.cursor = null;
      view.entries.clear();
    }
    return false;
  }

  async function readChoices(active, afterId = null, notice = '') {
    const view = active.view;
    if (!current(active, view) || view.loading || view.opening || view.blocked) return;
    if (!afterId) {
      view.entries.clear();
      view.cursor = null;
      view.loaded = false;
      view.selected = null;
    }
    view.loading = true;
    view.error = '';
    view.retry = undefined;
    paintChoices(active);
    const list = view.kind === 'list';
    const input = list ? { action: 'conversations', after_id: afterId }
      : { action: 'directory', kind: view.targetKind, after_id: afterId };
    try {
      const data = await request(active, input);
      if (!current(active, view)) return;
      if ((!list && data.kind !== view.targetKind) || !Array.isArray(data.items)
        || !data.items.every(list ? validRoom : item => isId(item?.id) && typeof item.name === 'string')
        || !validCursor(data.next_after_id, afterId)) throw malformed;
      for (const entry of data.items) view.entries.set(entry.id, entry);
      view.cursor = data.next_after_id;
      view.loaded = true;
      view.error = notice;
    } catch (problem) {
      if (!current(active, view)) return;
      const message = errorMessage(problem);
      if (handleFailure(active, view, message)) return;
      view.error = message;
      if (retryable.has(message)) view.retry = afterId;
    } finally {
      if (current(active, view)) {
        view.loading = false;
        paintChoices(active);
      }
    }
  }

  async function openRoomOnServer(active) {
    const view = active.view;
    if (!current(active, view) || view.kind !== 'picker' || view.loading || view.opening
      || (!view.selected && view.targetKind !== 'company')) return;
    const kind = view.targetKind === 'groups' ? 'group' : view.targetKind === 'members' ? 'direct' : 'company';
    const targetId = view.selected ?? null;
    view.opening = true;
    view.error = '';
    paintChoices(active);
    try {
      const data = await request(active, { action: 'open', kind, target_id: targetId });
      if (!current(active, view)) return;
      if (!validRoom(data.conversation) || data.conversation.kind !== kind || data.conversation.target_id !== targetId) {
        throw malformed;
      }
      active.rooms.entries.set(data.conversation.id, data.conversation);
      enterRoom(active, data.conversation);
    } catch (problem) {
      if (!current(active, view)) return;
      const message = errorMessage(problem);
      if (handleFailure(active, view, message, true)) return;
      view.error = message;
    } finally {
      if (current(active, view)) {
        view.opening = false;
        paintChoices(active);
        focusChoice('打开会话');
      }
    }
  }

  function goBack() {
    if (assistant.dismissControls()) return;
    const active = scope;
    if (!active || !current(active)) return;
    const { view } = active;
    if (view.blocked || view.kind === 'list') {
      reset();
      active.onBack(Boolean(view.recheck));
      return;
    }
    window.clearTimeout(timer);
    assistant.reset();
    transcript.replaceChildren();
    text.value = '';
    active.view = active.rooms;
    if (!active.rooms.loaded) void readChoices(active);
    else paintChoices(active);
    focusChoice(view.kind === 'room' ? 'item/' + view.room.id : '新建会话');
  }

  function enterRoom(active, room) {
    const draftKey = active.company.id + '/' + room.id;
    const view = {
      kind: 'room', room, draftKey, draft: drafts.get(draftKey) || { content: '', request: null },
      rows: new Map(), assistantTerminal: new Set(), latestMention: null,
      before: null, after: null, loaded: false, loading: false, sending: false, hasNew: false,
    };
    active.view = view;
    transcript.replaceChildren();
    text.value = view.draft.content;
    view.sendError = view.draft.request ? view.draft.error || unavailable : '';
    paintHeading(active);
    heading.focus();
    assistant.enter({
      identity: active.identity, enterpriseId: active.company.id, conversationId: room.id,
      isCurrent: () => current(active, view),
      composerAvailable: () => view.loaded && !view.sending && !view.draft.request,
      content: () => text.value,
      setContent: value => {
        text.value = value;
        text.dispatchEvent(new Event('input'));
        text.focus();
      },
      hasSource: id => view.rows.has(id),
      sourceForMessage: id => view.rows.get(id)?.lastElementChild?.textContent ?? '',
      authorForMessage: id => view.rows.get(id)?.dataset.senderName ?? '',
      focusSource: id => {
        const paragraph = view.rows.get(id)?.lastElementChild;
        if (paragraph) {
          paragraph.tabIndex = -1;
          paragraph.focus();
        }
      },
      latestMention: () => view.latestMention,
      focusComposer: () => text.focus({ preventScroll: true }),
      onChange: () => paintStatus(view),
      onPairingLost: () => handleFailure(active, view, disconnected),
      onMessage: (message, terminal) => showAssistantMessage(active, message, terminal),
    });
    void readMessages(active, 'latest');
  }

  function rememberDraft(view) {
    drafts.delete(view.draftKey);
    if (view.draft.content || view.draft.request) drafts.set(view.draftKey, view.draft);
    const unsent = [...drafts].filter(([, draft]) => !draft.request);
    if (unsent.length > 8) drafts.delete(unsent[0][0]);
  }

  function paintComposer(view) {
    const composing = view.loaded && !view.sending;
    text.disabled = !composing;
    text.readOnly = Boolean(view.draft.request);
    send.disabled = !composing || !view.draft.content.trim();
    setText(send, view.sending ? '发送中…' : view.draft.request ? '重试发送' : '发送');
  }

  function paintRoom(active) {
    const { view } = active;
    paintStatus(view);
    const olderHadFocus = document.activeElement === older;
    older.hidden = !view.before;
    for (const action of [older, refresh]) action.setAttribute('aria-disabled', String(Boolean(view.loading)));
    latest.hidden = !view.hasNew;
    if (older.hidden && olderHadFocus) history.focus({ preventScroll: true });
    paintComposer(view);
    assistant.paint();
  }

  function moveToEnd(view) {
    const hadFocus = document.activeElement === latest;
    history.scrollTop = history.scrollHeight;
    view.hasNew = false;
    latest.hidden = true;
    if (hadFocus) history.focus({ preventScroll: true });
  }

  function nearEnd() {
    return history.scrollHeight - history.scrollTop - history.clientHeight <= 30;
  }

  function messageNode(active, message) {
    const own = message.sender_id === active.identity.accountId && message.sender_type === 'human';
    const entry = make('li', '', own ? 'client-chat-message is-own' : 'client-chat-message');
    const stamp = new Date(message.created_at || Number.NaN);
    const author = own ? '我' : message.sender_name;
    entry.dataset.senderType = message.sender_type;
    entry.dataset.senderName = author;
    entry.append(make('p', author + (Number.isFinite(stamp.getTime()) ? ' · ' + time.format(stamp) : ''), 'client-community-meta'),
      make('p', message.content, 'client-community-text'));
    return entry;
  }

  function appendMessages(active, messages, refreshAssistant = false, authority = false) {
    const { view } = active;
    let added = 0;
    let following = transcript.firstElementChild;
    for (const message of messages) {
      if (message.sender_type === 'human' && message.sender_id === active.identity.accountId
        && assistant.isMention(message.content) && (!view.latestMention || compareId(message.id, view.latestMention) > 0)) {
        view.latestMention = message.id;
      }
      const existing = view.rows.get(message.id);
      if (existing) {
        if ((refreshAssistant || authority) && message.sender_type === 'assistant'
          && existing.dataset.senderType === 'assistant' && (authority || !view.assistantTerminal.has(message.id))) {
          setText(existing.lastElementChild, message.content);
        }
        continue;
      }
      while (following && compareId(following.dataset.messageId, message.id) < 0) {
        following = following.nextElementSibling;
      }
      const entry = messageNode(active, message);
      entry.dataset.messageId = message.id;
      transcript.insertBefore(entry, following);
      view.rows.set(message.id, entry);
      added++;
    }
    return added;
  }

  function showAssistantMessage(active, message, terminal) {
    const anchor = scrollAnchor();
    transcript.querySelector('.client-chat-empty')?.remove();
    const added = appendMessages(active, [message], false, true);
    if (terminal) active.view.assistantTerminal.add(message.id);
    else active.view.assistantTerminal.delete(message.id);
    if (anchor) restoreAnchor(anchor);
    else moveToEnd(active.view);
    if (anchor && added) active.view.hasNew = true;
    latest.hidden = !active.view.hasNew;
  }

  function scrollAnchor() {
    if (nearEnd()) return null;
    const top = history.getBoundingClientRect().top;
    const row = [...transcript.children].find(item => item.getBoundingClientRect().bottom > top);
    return row ? { row, offset: row.getBoundingClientRect().top } : null;
  }

  function restoreAnchor(anchor) {
    if (anchor.row.isConnected) history.scrollTop += anchor.row.getBoundingClientRect().top - anchor.offset;
  }

  function acceptReceipt(active, view, message) {
    const pending = view.draft.request;
    if (!pending || message.client_message_id !== pending.client_message_id || message.content !== pending.content
      || message.sender_id !== active.identity.accountId || message.sender_type !== 'human') return false;
    drafts.delete(view.draftKey);
    view.draft = { request: null, content: '' };
    view.sendError = '';
    text.value = '';
    assistant.confirmed(message);
    return true;
  }

  function schedule(active, view) {
    window.clearTimeout(timer);
    if (current(active, view) && !document.hidden && view.kind === 'room') {
      timer = window.setTimeout(() => void readMessages(active, 'after'), 5000);
    }
  }

  async function readMessages(active, mode, followups = 2) {
    const view = active?.view;
    if (!view || !current(active, view) || view.kind !== 'room' || view.loading || document.hidden) return;
    if (mode === 'older' && !view.before) return;
    window.clearTimeout(timer);
    let moreNewMessages = false;
    const cursor = mode === 'older' ? view.before : view.after;
    const input = { action: 'messages', conversation_id: view.room.id };
    if (mode === 'older') input.before_id = cursor;
    else if (mode === 'after' && cursor) input.after_id = cursor;
    view.loading = true;
    view.error = '';
    paintRoom(active);
    try {
      const data = await request(active, input);
      if (!current(active, view)) return;
      if (data.conversation_id !== view.room.id || !Array.isArray(data.items)
        || !data.items.every((message, index) => validMessage(message, view.room.id)
          && (index === 0 || compareId(data.items[index - 1].id, message.id) < 0))
        || !validCursor(data.next_before_id, input.before_id) || !validCursor(data.next_after_id, input.after_id)) throw malformed;
      const anchored = nearEnd();
      const stableAnchor = mode === 'recent' ? scrollAnchor() : null;
      const height = history.scrollHeight;
      const top = history.scrollTop;
      const hadLoaded = view.loaded;
      transcript.querySelector('.client-chat-empty')?.remove();
      const added = appendMessages(active, data.items, mode === 'recent');
      if (!view.rows.size) transcript.append(make('li', '暂无消息。', 'client-chat-empty client-community-meta'));
      for (const message of data.items) acceptReceipt(active, view, message);
      if (!input.after_id && (mode !== 'recent' || !view.after)) view.before = data.next_before_id;
      moreNewMessages = Boolean(input.after_id && data.next_after_id);
      if (mode !== 'older' && (mode !== 'recent' || !view.after)) {
        const newest = data.next_after_id ?? data.items.at(-1)?.id;
        if (newest && (!view.after || compareId(newest, view.after) > 0)) view.after = newest;
      }
      view.loaded = true;
      if (mode === 'older') history.scrollTop = top + history.scrollHeight - height;
      else {
        if (stableAnchor) restoreAnchor(stableAnchor);
        if (!hadLoaded || (anchored && (added > 0 || mode === 'recent'))) moveToEnd(view);
        else if (added > 0) view.hasNew = true;
      }
    } catch (problem) {
      if (!current(active, view)) return;
      const message = errorMessage(problem);
      if (!handleFailure(active, view, message)) view.error = message;
    } finally {
      if (current(active, view)) {
        view.loading = false;
        paintRoom(active);
        void assistant.refresh(mode === 'recent');
        if (moreNewMessages && followups > 0 && !document.hidden) {
          void readMessages(active, 'after', followups - 1);
        } else schedule(active, view);
      }
    }
  }

  async function submit() {
    const active = scope;
    const view = active?.view;
    if (!active || !current(active, view) || view.kind !== 'room' || !view.loaded || view.sending
      || !view.draft.content.trim()) return;
    if (assistant.needsText(view.draft.content)) {
      view.sendError = assistant.incompleteMention;
      paintRoom(active);
      text.focus();
      return;
    }
    const pending = view.draft.request ?? {
      action: 'send', conversation_id: view.room.id, client_message_id: crypto.randomUUID(), content: view.draft.content,
    };
    const focused = document.activeElement;
    view.draft.request = pending;
    rememberDraft(view);
    view.sending = true;
    view.sendError = '';
    paintRoom(active);
    try {
      const data = await request(active, pending);
      if (!current(active, view) || view.draft.request !== pending) return;
      if (data.conversation_id !== view.room.id || !validMessage(data.message, view.room.id)
        || !acceptReceipt(active, view, data.message)) throw malformed;
      transcript.querySelector('.client-chat-empty')?.remove();
      appendMessages(active, [data.message]);
      moveToEnd(view);
    } catch (problem) {
      if (!current(active, view) || view.draft.request !== pending) return;
      const message = errorMessage(problem);
      if (handleFailure(active, view, message)) return;
      if (!retryable.has(message)) view.draft.request = null;
      view.sendError = view.draft.error = message;
      rememberDraft(view);
    } finally {
      if (current(active, view)) {
        view.sending = false;
        paintRoom(active);
        if ([document.body, focused, send, text].includes(document.activeElement)) {
          (view.sendError && !send.disabled ? send : text).focus();
        }
      }
    }
  }

  back.addEventListener('click', goBack);
  older.addEventListener('click', () => void readMessages(scope, 'older'));
  refresh.addEventListener('click', () => void readMessages(scope, scope?.view.loaded ? 'recent' : 'latest'));
  latest.addEventListener('click', () => {
    if (scope?.view.kind === 'room') moveToEnd(scope.view);
  });
  history.addEventListener('scroll', () => {
    if (scope?.view.kind === 'room' && scope.view.hasNew && nearEnd()) moveToEnd(scope.view);
  });
  text.addEventListener('input', () => {
    const view = scope?.view;
    if (view?.kind !== 'room' || view.draft.request) return;
    view.draft.content = text.value;
    if (view.sendError === assistant.incompleteMention) view.sendError = '';
    rememberDraft(view);
    paintRoom(scope);
  });
  text.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void submit();
    }
  });
  composer.addEventListener('submit', event => {
    event.preventDefault();
    void submit();
  });
  document.addEventListener('visibilitychange', () => {
    window.clearTimeout(timer);
    if (!document.hidden && scope?.view.kind === 'room') schedule(scope, scope.view);
  });

  return { open, reset, syncIdentity, dismissAssistantControls: assistant.dismissControls };
}
