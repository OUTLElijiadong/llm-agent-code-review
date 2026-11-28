'use strict';

function createEnterpriseCommunity(dialog) {
  const root = byId('client-community');
  const heading = byId('client-community-title');
  const context = byId('client-community-context');
  const back = byId('client-community-back');
  const body = byId('client-community-body');
  const actions = byId('client-community-actions');
  const status = byId('client-community-status');
  const error = byId('client-community-error');
  const unavailable = '暂时无法连接企业社区，请重试。';
  const expired = '设备配对已失效。';
  const denied = '当前企业社区权限已变化。';
  const malformed = '无法核对企业社区回执。';
  const missing = '当前记录不可用，请返回列表。';
  const changed = '内容已变化，请刷新后重试。';
  const invalid = '请核对标题和正文。';
  const oldSite = '当前主站暂未提供企业社区。';
  const rateLimited = '请求过于频繁，请稍后重试。';
  const retryable = new Set([unavailable, rateLimited]);
  const errors = new Set([unavailable, expired, denied, malformed, missing, changed, invalid, oldSite, rateLimited]);
  const names = {
    announcements: { title: '企业公告', entry: '公告', key: 'announcement', create: '发布公告' },
    posts: { title: '企业论坛', entry: '帖子', key: 'post', create: '发帖' },
  };
  const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
  const drafts = new Map();
  let savedIdentity;
  let shown;

  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function button(text, key, action, className) {
    const control = node('button', text, className);
    control.type = 'button';
    control.dataset.communityFocus = key;
    if (action) control.addEventListener('click', action);
    return control;
  }

  function current(scope, view = scope.view) {
    return shown === scope && scope.view === view && dialog.open && scope.isCurrent();
  }

  function syncIdentity(identity) {
    const key = identity ? identity.deviceId + '/' + identity.accountId : null;
    if (savedIdentity === key) return;
    savedIdentity = key;
    drafts.clear();
    if (shown) reset();
  }

  function clearDrafts(scope, retainPending = false) {
    for (const [key, draft] of drafts) {
      if (key.startsWith(scope.company.id + '/') && !(retainPending && draft.request)) drafts.delete(key);
    }
  }

  function saveDraft(view) {
    drafts.delete(view.draftKey);
    if (view.draft.title || view.draft.content || view.draft.request) drafts.set(view.draftKey, view.draft);
    const unsent = [...drafts].filter(([, draft]) => !draft.request);
    if (unsent.length > 8) drafts.delete(unsent[0][0]);
  }

  function reset() {
    shown = null;
    root.hidden = true;
    root.removeAttribute('aria-busy');
    delete dialog.dataset.community;
    body.replaceChildren();
    actions.replaceChildren();
    status.textContent = '';
    error.textContent = '';
    error.hidden = true;
  }

  function open(options) {
    syncIdentity(options.identity);
    const scope = { ...options, names: names[options.kind], scrollTop: root.parentElement.scrollTop };
    scope.list = { type: 'list', entries: new Map(), cursor: null, loaded: false, error: '' };
    scope.view = scope.list;
    shown = scope;
    dialog.dataset.community = '';
    root.hidden = false;
    root.parentElement.scrollTop = 0;
    void read(scope, null);
    heading.focus();
  }

  function description(item) {
    const date = new Date(item.updated_at || item.created_at || Number.NaN);
    return item.author_name + (Number.isFinite(date.getTime()) ? ' · ' + dateFormat.format(date) : '');
  }

  function focusControl(key) {
    const target = key && [...root.querySelectorAll('[data-community-focus]')]
      .find(control => control.dataset.communityFocus === key && !control.disabled);
    (target || heading).focus();
  }

  function returnToEnterprise(scope, recheck) {
    reset();
    scope.onBack(recheck);
    if (!recheck) root.parentElement.scrollTop = scope.scrollTop;
  }

  function goBack() {
    const scope = shown;
    if (!scope || !current(scope)) return;
    const { view } = scope;
    if (view.writing) return;
    if (view.blocked) {
      returnToEnterprise(scope, view.recheck);
      return;
    }
    if (view.type === 'list') returnToEnterprise(scope, false);
    else if (view.type === 'detail') {
      const focus = view.error === missing || view.error === malformed ? null : 'entry/' + view.id;
      scope.view = scope.list;
      if (!scope.list.loaded) void read(scope, null);
      else paint(scope);
      focusControl(focus);
    } else {
      scope.view = view.parent;
      if (view.reconcile) void read(scope, null);
      else paint(scope);
      focusControl(view.reconcile ? null : view.opener);
    }
  }

  function cancelOperation() {
    const view = shown?.view;
    if (!view || !['edit', 'confirm'].includes(view.type)) return false;
    goBack();
    return true;
  }

  function paint(scope) {
    const view = scope.view;
    const focused = root.contains(document.activeElement) ? document.activeElement.dataset.communityFocus : null;
    const { names: labels } = scope;
    const editor = view.type === 'edit' || view.type === 'confirm';
    const scroll = root.parentElement;
    const scrollTop = scroll.scrollTop;
    heading.textContent = view.label || (view.type === 'detail' ? labels.entry + '详情' : labels.title);
    context.textContent = view.blocked ? '' : scope.company.name;
    context.hidden = !context.textContent;
    back.textContent = view.blocked && view.recheck ? '返回企业列表'
      : view.type === 'list' || view.blocked ? '返回企业项目'
        : view.type === 'detail' ? '返回' + labels.entry + '列表'
          : editor ? '取消' : '返回';
    back.disabled = Boolean(view.writing);
    error.hidden = !view.error;
    error.textContent = view.error || '';
    status.textContent = view.writing ? '正在提交…' : view.pending && !view.loaded ? '正在读取…' : view.notice || '';
    root.setAttribute('aria-busy', String(Boolean(view.pending || view.writing)));
    body.replaceChildren();
    actions.replaceChildren();
    if (!view.blocked) {
      if (view.type === 'list') paintList(scope, view);
      if (view.type === 'detail') paintDetail(scope, view);
      if (view.type === 'edit') paintEditor(scope, view);
      if (view.type === 'confirm') paintConfirm(scope, view);
      if (!editor && !view.fatal) {
        if (view.cursor && !view.error) actions.append(button('加载更多', 'more', () => void read(scope, view.cursor)));
        const retry = view.error && view.retry !== undefined;
        const refresh = button(retry ? '重试' : '刷新', 'refresh', () => void read(scope, retry ? view.retry : null));
        actions.append(refresh);
        for (const action of actions.querySelectorAll('button')) action.setAttribute('aria-disabled', String(Boolean(view.pending)));
      }
    }
    scroll.scrollTop = scrollTop;
    if (focused && document.activeElement === document.body) focusControl(focused);
  }

  function paintList(scope, view) {
    const list = node('ul', '', 'activity-list');
    for (const item of view.entries.values()) {
      const entry = node('li');
      const openEntry = button(item.title, 'entry/' + item.id, () => {
        if (!current(scope, view) || view.pending) return;
        scope.view = { type: 'detail', id: item.id, replies: new Map(), cursor: null, loaded: false, error: '' };
        void read(scope, null);
        heading.focus();
      }, 'client-enterprise-entry');
      entry.append(openEntry, node('small', description(item)));
      list.append(entry);
    }
    if (list.childElementCount) body.append(list);
    else if (view.loaded && !view.error) body.append(node('p', '暂无' + scope.names.entry + '。', 'client-community-meta'));
    if (view.canCreate && !view.error) {
      actions.append(button(scope.names.create, 'create', () => edit(scope, 'create', null, 'create'), 'primary'));
    }
  }

  function paintDetail(scope, view) {
    if (!view.entry) return;
    const entry = view.entry;
    body.append(node('h4', entry.title), node('p', description(entry), 'client-community-meta'),
      node('p', entry.content, 'client-community-text'));
    const label = scope.names.entry;
    if (entry.can_edit && !view.error) actions.append(button('编辑' + label, 'edit', () => edit(scope, 'update', entry, 'edit')));
    if (entry.can_delete && !view.error) actions.append(button('删除' + label, 'delete', () => edit(scope, 'delete', entry, 'delete')));
    if (scope.kind !== 'posts') return;
    body.append(node('h4', '回复'));
    if (!view.replies.size) body.append(node('p', '暂无回复。', 'client-community-meta'));
    for (const reply of view.replies.values()) {
      const article = node('article', '', 'client-community-reply');
      article.append(node('p', description(reply), 'client-community-meta'),
        node('p', reply.content, 'client-community-text'));
      if (reply.can_delete && !view.error) {
        const key = 'delete-reply/' + reply.id;
        article.append(button('删除回复', key, () => edit(scope, 'delete_reply', reply, key)));
      }
      body.append(article);
    }
    if (view.canReply && !view.error) {
      actions.append(button('发表回复', 'reply', () => edit(scope, 'create_reply', entry, 'reply'), 'primary'));
    }
  }

  function isId(value) {
    return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);
  }

  function validEntry(item, content = false) {
    return isId(item?.id) && isId(item.author_id) && typeof item.author_name === 'string'
      && typeof item.title === 'string' && typeof item.can_edit === 'boolean' && typeof item.can_delete === 'boolean'
      && (!content || typeof item.content === 'string');
  }

  function validReply(reply, postId) {
    return isId(reply?.id) && reply.post_id === postId && isId(reply.author_id)
      && typeof reply.author_name === 'string' && typeof reply.content === 'string' && typeof reply.can_delete === 'boolean';
  }

  function validCursor(value, previous) {
    return value === null || (isId(value) && value !== previous);
  }

  async function invokeScoped(scope, request) {
    const response = await invoke('workspace_enterprise_community', {
      expectedDeviceId: scope.identity.deviceId,
      expectedAccountId: scope.identity.accountId,
      request: { ...request, enterprise_id: scope.company.id },
    });
    if (response?.device_id !== scope.identity.deviceId || response.account_id !== scope.identity.accountId
      || response.enterprise_id !== scope.company.id) throw malformed;
    return response;
  }

  function receiveRead(scope, view, data, cursor) {
    if (view.type === 'list') {
      if (!Array.isArray(data.items) || !data.items.every(item => validEntry(item))
        || !validCursor(data.next_before_id, cursor) || typeof data.can_create !== 'boolean') throw malformed;
      if (cursor === null) view.entries.clear();
      for (const item of data.items) view.entries.set(item.id, item);
      view.cursor = data.next_before_id;
      view.canCreate = data.can_create;
      return;
    }
    const entry = data[scope.names.key];
    if (!validEntry(entry, true) || entry.id !== view.id) throw malformed;
    if (scope.kind === 'posts') {
      if (!Array.isArray(data.replies) || !data.replies.every(reply => validReply(reply, view.id))
        || !validCursor(data.next_after_reply_id, cursor) || typeof data.can_reply !== 'boolean') throw malformed;
      if (cursor === null) view.replies.clear();
      for (const reply of data.replies) view.replies.set(reply.id, reply);
      // A reply returned by a successful write may have been appended before older pages were loaded.
      view.replies = new Map([...view.replies].sort(([a], [b]) => a.length - b.length || a.localeCompare(b)));
      view.cursor = data.next_after_reply_id;
      view.canReply = data.can_reply;
    }
    view.entry = entry;
    if (scope.list.entries.has(entry.id)) scope.list.entries.set(entry.id, entry);
  }

  function hardFailure(scope, view, message) {
    if (message === expired) {
      reset();
      syncIdentity(null);
      scope.onPairingLost();
      return true;
    }
    if ([denied, malformed, oldSite].includes(message)) {
      if (message !== oldSite) clearDrafts(scope, message === malformed);
      scope.list.entries.clear();
      scope.view = { type: 'list', blocked: true, recheck: message !== oldSite, error: message, entries: new Map() };
      paint(scope);
      back.focus();
      return true;
    }
    if (message === missing) {
      if (view.type === 'detail' || view.parent?.type === 'detail') {
        const detail = view.type === 'detail' ? view : view.parent;
        scope.list.entries.delete(detail.id);
        scope.list.loaded = false;
        clearDrafts(scope);
        scope.view = { type: 'detail', fatal: true, error: message, id: detail.id };
        paint(scope);
        back.focus();
      } else {
        scope.view = scope.list;
        scope.list.error = message;
        scope.list.canCreate = false;
        paint(scope);
        back.focus();
      }
      return true;
    }
    return false;
  }

  function failureMessage(problem) {
    return errors.has(problem) ? problem : unavailable;
  }

  async function read(scope, cursor, notice = '') {
    const view = scope.view;
    if (!current(scope, view) || view.pending || view.blocked) return;
    if (cursor === null) {
      view.canCreate = false;
      view.canReply = false;
      view.entries?.clear();
      view.replies?.clear();
      view.entry = null;
      view.cursor = null;
      view.loaded = false;
    }
    view.pending = true;
    view.error = '';
    view.notice = notice;
    view.retry = undefined;
    paint(scope);
    const request = view.type === 'list'
      ? { action: scope.kind, before_id: cursor }
      : { action: scope.names.key, id: view.id, ...(scope.kind === 'posts' ? { after_reply_id: cursor } : {}) };
    try {
      const data = await invokeScoped(scope, request);
      if (!current(scope, view)) return;
      receiveRead(scope, view, data, cursor);
      view.loaded = true;
    } catch (problem) {
      if (!current(scope, view)) return;
      const message = failureMessage(problem);
      if (hardFailure(scope, view, message)) return;
      view.error = message;
      if (retryable.has(message)) view.retry = cursor;
    } finally {
      if (current(scope, view)) {
        view.pending = false;
        paint(scope);
      }
    }
  }

  function edit(scope, operation, item, opener) {
    const parent = scope.view;
    if (!current(scope, parent) || parent.pending || parent.error) return;
    const reply = operation.endsWith('_reply');
    const removal = operation.startsWith('delete');
    const label = reply ? '回复' : scope.names.entry;
    const scopeKey = scope.company.id + '/' + scope.kind + '/' + operation + '/' + (item?.id ?? '-');
    const draft = drafts.get(scopeKey) || {
      title: operation === 'update' ? item.title : '',
      content: operation === 'update' ? item.content : '',
      request: null,
    };
    const view = {
      type: removal ? 'confirm' : 'edit', label: removal ? '删除' + label + '？'
        : operation === 'update' ? '编辑' + label : '发布' + label,
      operation, item, opener, parent, draftKey: scopeKey, draft, error: '',
      retryWrite: Boolean(draft.request),
    };
    if (operation === 'create_reply') view.label = '发表回复';
    if (view.retryWrite) view.error = draft.lastError ?? unavailable;
    scope.view = view;
    paint(scope);
    if (removal || view.retryWrite) (view.retryWrite ? actions.querySelector('button') : back).focus();
    else body.querySelector('input, textarea')?.focus();
  }

  function field(form, tag, label, fieldName, length, view, onInput) {
    const wrapper = node('label', label);
    const value = node(tag);
    value.maxLength = length;
    value.value = view.draft[fieldName];
    value.dataset.communityFocus = fieldName;
    value.disabled = Boolean(view.writing || view.retryWrite || view.reconcile);
    value.addEventListener('input', () => {
      view.draft[fieldName] = value.value;
      saveDraft(view);
      onInput();
    });
    wrapper.append(value);
    form.append(wrapper);
  }

  function paintEditor(scope, view) {
    const reply = view.operation === 'create_reply';
    const form = node('form', '', 'client-community-form');
    const enabled = () => Boolean(view.draft.content.trim() && (reply || view.draft.title.trim()));
    const submit = button(view.retryWrite ? '重试' : view.reconcile ? '查看最新内容'
      : view.operation === 'update' ? '保存' : view.label, 'submit', null, 'primary');
    submit.type = 'submit';
    submit.setAttribute('form', 'client-community-editor');
    submit.disabled = Boolean(view.writing) || (!view.reconcile && !enabled());
    const onInput = () => { submit.disabled = !enabled(); };
    form.id = 'client-community-editor';
    if (!reply) field(form, 'input', '标题', 'title', 200, view, onInput);
    field(form, 'textarea', reply ? '回复内容' : '内容', 'content', 20000, view, onInput);
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (view.reconcile) goBack();
      else if (enabled()) void write(scope, view);
    });
    body.append(form);
    actions.append(submit);
  }

  function paintConfirm(scope, view) {
    body.append(node('p', view.operation === 'delete_reply' ? view.item.content : view.item.title, 'client-community-text'));
    const confirm = button(view.reconcile ? '查看最新内容' : '确认删除', 'submit',
      () => view.reconcile ? goBack() : void write(scope, view), 'danger');
    confirm.disabled = Boolean(view.writing);
    actions.append(confirm);
  }

  function makeWriteRequest(scope, view) {
    const { operation, item, draft } = view;
    if (draft.request) return draft.request;
    const content = draft.content;
    if (operation === 'create_reply') {
      return { action: operation, post_id: item.id, content, request_key: crypto.randomUUID() };
    }
    if (operation === 'delete_reply') return { action: operation, post_id: view.parent.id, id: item.id };
    const request = { action: operation + '_' + scope.names.key };
    if (item) request.id = item.id;
    if (operation !== 'delete') {
      request.title = draft.title;
      request.content = content;
    }
    if (operation === 'create') request.request_key = crypto.randomUUID();
    return request;
  }

  function receiveWrite(scope, view, response, request) {
    const parent = view.parent;
    if (view.operation === 'create_reply') {
      if (!validReply(response.reply, request.post_id)) throw malformed;
      parent.replies.set(response.reply.id, response.reply);
      parent.notice = '已发表回复。';
    } else if (view.operation.startsWith('delete')) {
      if (response.deleted_id !== request.id) throw malformed;
      if (view.operation === 'delete_reply') {
        if (response.post_id !== request.post_id) throw malformed;
        parent.replies.delete(request.id);
        parent.notice = '已删除回复。';
      }
    } else {
      const item = response[scope.names.key];
      if (!validEntry(item, true) || (request.id && item.id !== request.id)) throw malformed;
      if (view.operation === 'update') {
        parent.entry = item;
        scope.list.entries.set(item.id, item);
        parent.notice = '已保存。';
      }
    }
  }

  async function write(scope, view) {
    if (!current(scope, view) || view.writing || view.reconcile) return;
    const request = makeWriteRequest(scope, view);
    if (request.request_key) {
      view.draft.request = request;
      saveDraft(view);
    }
    view.writing = true;
    view.error = '';
    paint(scope);
    try {
      const response = await invokeScoped(scope, request);
      if (!current(scope, view)) return;
      receiveWrite(scope, view, response, request);
      drafts.delete(view.draftKey);
      if (view.operation === 'create' || view.operation === 'delete') {
        scope.view = scope.list;
        void read(scope, null, view.operation === 'create' ? '已发布。' : '已删除。');
        heading.focus();
      } else {
        scope.view = view.parent;
        paint(scope);
        focusControl(view.opener);
      }
    } catch (problem) {
      if (!current(scope, view)) return;
      const message = failureMessage(problem);
      if (hardFailure(scope, view, message)) return;
      view.error = message;
      if (request.request_key) {
        view.retryWrite = retryable.has(message);
        if (!view.retryWrite) view.draft.request = null;
        view.draft.lastError = message;
        saveDraft(view);
      } else if (message !== invalid) {
        view.reconcile = true;
        if (message === unavailable) view.error = message + '请先查看服务器上的最新内容。';
      }
    } finally {
      if (current(scope, view)) {
        view.writing = false;
        paint(scope);
        if (view.error) focusControl('submit');
      }
    }
  }

  back.addEventListener('click', goBack);
  return { open, reset, syncIdentity, cancelOperation };
}
