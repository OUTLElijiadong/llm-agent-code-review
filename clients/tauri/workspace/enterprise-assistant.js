'use strict';

function createEnterpriseAssistant() {
  const controls = createEnterpriseAssistantControls();
  const mention = byId('client-chat-mention');
  const actions = byId('client-chat-assistant-actions');
  const states = {
    queued: '小菱已收到，等待处理', running: '小菱正在回复', approving: '正在核对审批',
    answering: '小菱正在回复', rejecting: '正在记录审批结果', waiting_approval: '等待主站审批',
    waiting_input: '等待补充信息', awaiting_clarification: '等待权限确认',
    awaiting_reconciliation: '正在核对小菱回执', completed: '小菱已回复', cancelled: '小菱已停止',
    failed: '小菱回复失败', incomplete: '小菱回复未完成', max_rounds_exceeded: '小菱已达到回复轮次上限',
    retryable: '小菱未完成回复', suppressed: '小菱未回复', output_ready: '正在保存小菱回复',
    charged_without_output: '已计费，未收到小菱回复', unavailable: '小菱暂不可用',
  };
  const advancing = new Set(['queued', 'running', 'approving', 'answering', 'rejecting', 'awaiting_reconciliation', 'output_ready']);
  const waiting = new Set(['waiting_approval', 'waiting_input', 'awaiting_clarification']);
  const closed = new Set(['completed', 'cancelled', 'failed', 'incomplete', 'max_rounds_exceeded', 'retryable',
    'suppressed', 'charged_without_output', 'unavailable']);
  const expired = '设备配对已失效。';
  const denied = '当前企业小菱不可用，请核对会话权限和计费小组。';
  const billing = '请核对企业订阅、积分与额度。';
  const unsupported = '当前主站或该会话未提供小菱运行。';
  const conflict = '运行状态正在更新，请先刷新核对。';
  const limited = '请求过于频繁，请稍后重试。';
  const unavailable = '暂时无法连接企业小菱，请重试。';
  const malformed = '无法核对小菱运行回执。';
  const transient = new Set([conflict, limited, unavailable, malformed]);
  const known = new Set([expired, denied, billing, unsupported, ...transient]);
  const mentionPattern = /(^|[\s，,:：、；;。!?！？])@小菱(?=$|[\s，,:：、；;。!?！？])/u;
  const incompleteMention = '请补充要问小菱的内容。';
  const sourceButton = byId('client-chat-assistant-source');
  const recoverButton = byId('client-chat-assistant-recover');
  const detailsButton = byId('client-chat-assistant-details');
  const details = byId('client-chat-assistant-waiting');
  const timestamps = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' });
  let current;

  function isMention(content) {
    return mentionPattern.test(content)
      && Boolean(content.replace(mentionPattern, '$1').replace(/[\s，,:：、；;。!?！？]+/gu, ''));
  }

  function needsText(content) {
    return current?.support === 'available' && mentionPattern.test(content) && !isMention(content);
  }

  function id(value) {
    return typeof value === 'string' && /^[1-9][0-9]{0,18}$/.test(value);
  }

  function errorMessage(value) {
    return known.has(value) ? value : unavailable;
  }

  function compareId(left, right) {
    return left.length - right.length || left.localeCompare(right);
  }

  function active(scope) {
    return current === scope && scope.isCurrent();
  }

  function reset() {
    controls.reset();
    current = null;
    mention.hidden = actions.hidden = details.hidden = true;
    mention.setAttribute('aria-pressed', 'false');
    detailsButton.setAttribute('aria-expanded', 'false');
    details.textContent = '';
  }

  function enter(options) {
    reset();
    const scope = { ...options, records: new Map(), pending: new Map(), support: 'unknown', error: '', detailsOpen: false, epoch: 0 };
    current = scope;
    controls.enter({
      ...options,
      sourceForRun: id => {
        const run = [...scope.records.values()].find(item => item.run_id === id);
        return run ? options.sourceForMessage(run.source_message_id) : '';
      },
      onRunRefresh: async (id, source) => {
        const run = [...scope.records.values()].find(item => item.run_id === id);
        const epoch = scope.epoch;
        try {
          const items = await request(scope, 'list', source || run?.source_message_id);
          if (!active(scope) || scope.epoch !== epoch) return;
          const receipt = items.find(item => item.run_id === id);
          if (receipt) {
            merge(scope, [receipt]);
            changed(scope);
            return scope.records.get(receipt.source_message_id)?.status;
          }
        } catch (problem) {
          if (active(scope) && errorMessage(problem) === expired) scopeFailure(scope, expired);
        }
      },
      onRuns: (items, id) => {
        if (!active(scope) || !Array.isArray(items) || items.length !== 1
          || items[0]?.run_id !== id || !valid(scope, items[0])) return false;
        merge(scope, items);
        changed(scope);
        return true;
      },
    });
    void refresh(true);
  }

  function latestSource(scope) {
    return [...new Set([...scope.records.keys(), ...scope.pending.keys()])]
      .reduce((latest, value) => !latest || compareId(value, latest) > 0 ? value : latest, null);
  }

  function latestPending(scope) {
    return [...scope.pending.values()].reverse().find(intent => intent.phase !== 'starting');
  }

  function recoverableSource(scope) {
    const latest = scope.latestMention();
    return scope.support === 'available' && latest && !scope.records.has(latest) && !scope.pending.has(latest) ? latest : null;
  }

  function state() {
    if (!current || !active(current)) return { status: '', error: '' };
    const latest = latestSource(current);
    const run = current.records.get(latest);
    const intent = current.pending.get(latest);
    const control = controls.state();
    if (control.busy) return { status: '正在处理小菱操作…', error: '' };
    return { status: intent?.phase === 'starting' ? '正在询问小菱…' : intent?.phase === 'verify'
      ? '正在核对小菱回执' : states[run?.status] || '', error: control.error || current.error };
  }

  function paint() {
    const scope = current;
    if (!scope || !active(scope)) return;
    const source = latestSource(scope);
    const intent = latestPending(scope);
    const run = scope.records.get(source);
    const recoverHadFocus = document.activeElement === recoverButton;
    const elapsed = run?.updated_at ? new Date(run.updated_at) : null;
    const hasUpdatedDetails = waiting.has(run?.status) && elapsed && Number.isFinite(elapsed.getTime());
    const recoverable = recoverableSource(scope);
    mention.hidden = scope.support !== 'available';
    mention.disabled = !scope.composerAvailable();
    mention.setAttribute('aria-pressed', String(mentionPattern.test(scope.content())));
    sourceButton.hidden = !source || !scope.hasSource(source);
    recoverButton.hidden = !intent && !recoverable;
    recoverButton.setAttribute('aria-disabled', String(intent?.phase === 'verify'));
    if (!recoverButton.hidden) {
      recoverButton.textContent = !intent ? '让小菱回复' : intent.phase === 'retry' ? '重新询问小菱' : '核对小菱状态';
    }
    detailsButton.hidden = !hasUpdatedDetails;
    details.hidden = detailsButton.hidden || !scope.detailsOpen;
    detailsButton.setAttribute('aria-expanded', String(!details.hidden));
    details.textContent = details.hidden ? '' : '最近更新 ' + timestamps.format(elapsed);
    actions.hidden = sourceButton.hidden && recoverButton.hidden && detailsButton.hidden;
    if (recoverHadFocus && recoverButton.hidden) {
      if (!sourceButton.hidden) sourceButton.focus({ preventScroll: true });
      else scope.focusComposer();
    }
  }

  function changed(scope) {
    if (!active(scope)) return;
    paint();
    scope.onChange();
  }

  function valid(scope, item) {
    const message = item?.message;
    return typeof item?.run_id === 'string' && Boolean(item.run_id)
      && id(item.source_message_id) && Object.hasOwn(states, item.status)
      && typeof item.can_retry === 'boolean'
      && (item.version == null || (Number.isSafeInteger(item.version) && item.version >= 0))
      && (item.updated_at === null || typeof item.updated_at === 'string')
      && (message === null || (id(message?.id) && message.conversation_id === scope.conversationId
        && message.sender_type === 'assistant' && typeof message.content === 'string' && typeof message.sender_name === 'string'));
  }

  async function request(scope, action, sourceID = null) {
    const data = await invoke('workspace_enterprise_assistant', {
      expectedDeviceId: scope.identity.deviceId,
      expectedAccountId: scope.identity.accountId,
      request: { action, enterprise_id: scope.enterpriseId, conversation_id: scope.conversationId, source_message_id: sourceID },
    });
    if (data?.account_id !== scope.identity.accountId || data.device_id !== scope.identity.deviceId
      || data.enterprise_id !== scope.enterpriseId || data.conversation_id !== scope.conversationId
      || !Array.isArray(data.items) || !data.items.every(item => valid(scope, item)
        && (sourceID === null || item.source_message_id === sourceID))) throw malformed;
    return data.items;
  }

  function timestampOrder(value) {
    // The server's UTC ISO time may carry microseconds, so Date.parse loses tie-breaking precision.
    return value?.replace(/(?:\.([0-9]{1,6}))?Z$/, (_suffix, fraction = '') => '.' + fraction.padEnd(6, '0') + 'Z') ?? '';
  }

  function acceptsUpdate(previous, incoming) {
    if (!previous) return true;
    const oldVersion = previous.version ?? -1;
    const newVersion = incoming.version ?? -1;
    if (oldVersion !== newVersion) return newVersion > oldVersion;
    if (closed.has(previous.status) && !closed.has(incoming.status)) return false;
    return timestampOrder(incoming.updated_at) >= timestampOrder(previous.updated_at);
  }

  function merge(scope, items) {
    scope.support = 'available';
    for (const run of items) {
      const old = scope.records.get(run.source_message_id);
      if (!acceptsUpdate(old, run)) continue;
      scope.records.set(run.source_message_id, run);
      scope.pending.delete(run.source_message_id);
      if (run.message) scope.onMessage(run.message, closed.has(run.status));
    }
  }

  function scopeFailure(scope, message, report) {
    if (message === expired) {
      reset();
      scope.onPairingLost();
      return true;
    }
    if ([denied, billing, unsupported].includes(message)) {
      scope.epoch++;
      scope.records.clear();
      scope.pending.clear();
      scope.detailsOpen = false;
      scope.support = 'blocked';
      scope.error = report || message !== unsupported ? message : '';
      changed(scope);
      return true;
    }
    return false;
  }

  async function refresh(force = false) {
    controls.refresh(force);
    const scope = current;
    if (!scope || !active(scope) || scope.refreshing || (scope.support === 'blocked' && !force)) return;
    if (!force && ![...scope.records.values()].some(run => advancing.has(run.status))) return;
    scope.refreshing = true;
    const previouslySupported = scope.support === 'available';
    const epoch = scope.epoch;
    try {
      const items = await request(scope, 'list');
      if (!active(scope) || scope.epoch !== epoch) return;
      merge(scope, items);
      if (scope.pending.size === 0) scope.error = '';
    } catch (problem) {
      if (!active(scope)) return;
      const message = errorMessage(problem);
      if (scope.epoch !== epoch) return;
      // Older clients can continue ordinary enterprise chat even if the host command is absent.
      if (!scopeFailure(scope, message, previouslySupported) && previouslySupported) scope.error = message;
    } finally {
      if (active(scope)) {
        scope.refreshing = false;
        changed(scope);
      }
    }
  }

  async function check(scope, intent, allowSend) {
    if (!active(scope) || scope.pending.get(intent.source) !== intent) return;
    const epoch = scope.epoch;
    intent.phase = 'verify';
    changed(scope);
    try {
      const items = await request(scope, 'list', intent.source);
      if (!active(scope) || scope.epoch !== epoch || scope.pending.get(intent.source) !== intent) return;
      merge(scope, items);
      if (items.length) scope.error = '';
      else if (allowSend) {
        await start(scope, intent);
      } else {
        intent.phase = 'retry';
        scope.error = unavailable;
      }
    } catch (problem) {
      if (!active(scope) || scope.epoch !== epoch || scope.pending.get(intent.source) !== intent) return;
      const message = errorMessage(problem);
      if (!scopeFailure(scope, message, true)) {
        intent.phase = 'check';
        scope.error = message;
      }
    } finally {
      if (active(scope)) changed(scope);
    }
  }

  async function start(scope, intent) {
    intent.phase = 'starting';
    scope.error = '';
    changed(scope);
    try {
      const items = await request(scope, 'start', intent.source);
      if (!active(scope) || scope.pending.get(intent.source) !== intent) return;
      if (!items.length) throw malformed;
      merge(scope, items);
    } catch (problem) {
      if (!active(scope) || scope.pending.get(intent.source) !== intent) return;
      const message = errorMessage(problem);
      if (scopeFailure(scope, message, true)) return;
      scope.error = message;
      if (transient.has(message)) await check(scope, intent, false);
    } finally {
      if (active(scope)) changed(scope);
    }
  }

  function confirmed(message) {
    const scope = current;
    if (!scope || !active(scope) || !isMention(message.content) || message.sender_type !== 'human'
      || message.sender_id !== scope.identity.accountId || message.conversation_id !== scope.conversationId
      || !id(message.id) || scope.records.has(message.id) || scope.pending.has(message.id)) return;
    if (scope.support === 'blocked') {
      scope.error ||= unsupported;
      changed(scope);
      return;
    }
    const intent = { source: message.id, phase: 'starting' };
    scope.pending.set(message.id, intent);
    void start(scope, intent);
  }

  mention.addEventListener('click', () => {
    const scope = current;
    if (!scope || !active(scope) || mention.hidden || mention.disabled) return;
    const content = scope.content();
    scope.setContent(mentionPattern.test(content) ? content : '@小菱 ' + content);
  });
  sourceButton.addEventListener('click', () => {
    const scope = current;
    if (!scope || !active(scope)) return;
    const source = latestSource(scope);
    if (source) scope.focusSource(source);
  });
  recoverButton.addEventListener('click', () => {
    const scope = current;
    if (!scope || !active(scope)) return;
    const intent = latestPending(scope);
    if (intent && ['check', 'retry'].includes(intent.phase)) {
      void check(scope, intent, intent.phase === 'retry');
    } else if (!intent) {
      const source = recoverableSource(scope);
      if (!source) return;
      const candidate = { source, phase: 'verify' };
      scope.pending.set(source, candidate);
      void check(scope, candidate, true);
    }
  });
  detailsButton.addEventListener('click', () => {
    const scope = current;
    if (!scope || !active(scope)) return;
    scope.detailsOpen = !scope.detailsOpen;
    paint();
  });

  return { enter, reset, paint, refresh, confirmed, state, isMention, needsText, incompleteMention, dismissControls: controls.dismiss };
}
