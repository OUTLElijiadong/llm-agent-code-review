'use strict';

(() => {
  const surface = byId('assistant-chat-panel');
  const guestHelp = byId('assistant-guest-help');
  const guestInput = byId('assistant-guest-input');
  const guestTurns = byId('assistant-guest-turns');
  const guestSend = byId('assistant-guest-send');
  const memberChat = byId('assistant-member-chat');
  const selector = byId('assistant-chat-sessions');
  const messages = byId('assistant-chat-turns');
  const status = byId('assistant-chat-status');
  const alert = byId('assistant-chat-error');
  const reload = byId('assistant-chat-refresh');
  const input = byId('assistant-chat-input');
  const sourceOptions = byId('assistant-source-options');
  const sourceDialog = byId('assistant-source-dialog');
  const sourceReceipt = byId('assistant-source-receipt');
  const sourceExplain = byId('assistant-source-explain');
  const sourcePropose = byId('assistant-source-propose');
  const sourceRemove = byId('assistant-source-remove');
  const send = byId('assistant-chat-send');
  const stop = byId('assistant-chat-stop');
  const discard = byId('assistant-chat-discard');
  const workToggle = byId('assistant-work-toggle');
  const workActions = byId('assistant-work-content');
  const workReceipt = byId('assistant-work-receipt');
  const localReview = byId('assistant-review');
  const localModel = byId('assistant-model');
  const editCurrent = byId('assistant-edit-file');
  const openReport = byId('assistant-work-report');
  const launcher = byId('workspace-chat');
  const modeButton = byId('assistant-mode');
  const modeDialog = byId('assistant-mode-dialog');
  const modeForm = byId('assistant-mode-form');
  const modeMain = byId('assistant-mode-main');
  const modeLocal = byId('assistant-mode-local');
  const modelField = byId('assistant-mode-model-field');
  const modelInput = byId('assistant-mode-model');
  const modeSettings = byId('assistant-mode-settings');
  const modeFeedback = byId('assistant-mode-feedback');
  const modeClear = byId('assistant-mode-clear');
  const clearConfirm = byId('assistant-clear-confirmation');
  const clearCancel = byId('assistant-clear-cancel');
  const clearSubmit = byId('assistant-clear-confirm');
  const source = byId('workspace-source');
  const closeAssistant = byId('close-assistant-chat');
  const history = byId('assistant-history');
  const activity = byId('assistant-activity');
  let localTask = null;
  const POLL_MS = 1_500;
  const MAX_TEXT_BYTES = 4_096;
  const MAX_SOURCE_BYTES = 12 * 1024;
  const TERMINAL = new Set(['completed', 'failed', 'cancelled']);
  const TEAM_TERMINAL = new Set(['completed', 'failed', 'blocked', 'cancelled', 'expired']);
  const TEAM_PROGRESS_RE = /任务已派发给团队成员执行|完成后我会核验并汇总|核验完成后我会汇总结论/;
  const composeForm = byId('assistant-chat-compose');
  const RETRYABLE_READ = new Set([
    '暂时无法核对小菱会话，请刷新后查看消息状态。',
    '请求过于频繁，请稍后重试。',
  ]);
  const AUTHORITY_LOST = new Set([
    '设备配对已失效。',
    '账户登录已失效，请重新登录。',
    '设备没有访问权限。',
    '这台电脑的配对已变化，请返回账户重新连接。',
    '当前账号没有小菱对话权限。',
  ]);
  const encoder = new TextEncoder();
  let current = null;
  let retainedChat = null;
  let preferredMode = 'main';
  let localModelName = '';
  let localAuthority = 0;
  let localDrafts = new WeakMap();
  let timer;
  let teamTimer;

  function runtimeSurface() {
    return window.prismAssistantRich?.getSurface?.() || 'user';
  }

  function invokeRuntime(chat, action, fields = {}, onEvent = null) {
    const sc = chat?.accountScope || window.prismAccount?.scope?.();
    if (!sc || !window.__TAURI__?.core?.invoke) return Promise.resolve(null);
    const args = { scope: sc, request: { action, ...fields } };
    if (onEvent) args.onEvent = onEvent;
    return invoke('workspace_agent_runtime', args);
  }

  function progressChannel(chat, sessionId) {
    const Channel = window.__TAURI__?.core?.Channel;
    if (!Channel) return null;
    const channel = new Channel();
    channel.onmessage = (payload) => {
      if (!payload || !visible(current) || current.chat !== chat || current.sessionId !== sessionId) return;
      const phase = String(payload.phase || '');
      const text = String(payload.text || '');
      if (phase === 'reasoning') {
        setRuntimeState({ phase: 'thinking', activeLabel: '推理中', stepText: text.slice(-160) });
      } else if (phase === 'answering') {
        setRuntimeState({ phase: 'thinking', activeLabel: '正在输出', stepText: text.slice(-160) });
      } else if (phase === 'tool') {
        setRuntimeState({ phase: 'tooling', activeLabel: '调用工具', stepText: text.slice(-160) });
      } else if (phase === 'thinking') {
        setRuntimeState({ phase: 'thinking', activeLabel: '推理与拆解中' });
      } else if (phase === 'progress') {
        // 服务端阶段事件只给固定标签；不改 phase/装饰，保持现有思考框。
        setRuntimeState({ activeLabel: text || '处理中' });
      }
    };
    return channel;
  }

  function newRuntimeSessionId() {
    const raw = (crypto.randomUUID && crypto.randomUUID().replace(/-/g, ''))
      || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    return `desktop_${raw.slice(0, 24)}`;
  }

  function setRuntimeState(patch) {
    window.prismAssistantRich?.setRuntimeState?.(patch);
  }

  function stopTeamPolling(chat = retainedChat, sessionId = null) {
    window.clearTimeout(teamTimer);
    teamTimer = 0;
    const trackers = chat?.teamTrackers;
    if (!trackers) return;
    if (sessionId) {
      const tr = trackers.get(sessionId);
      if (tr) {
        tr.stopped = true;
        window.clearTimeout(tr.timer);
        trackers.delete(sessionId);
      }
      return;
    }
    for (const tr of trackers.values()) {
      tr.stopped = true;
      window.clearTimeout(tr.timer);
    }
    trackers.clear();
  }

  function activeTrackerFor(panel) {
    if (!panel || panel.engine !== 'agent_runtime' || !panel.sessionId || !panel.chat?.teamTrackers) return null;
    const tr = panel.chat.teamTrackers.get(panel.sessionId);
    return tr && !tr.stopped ? tr : null;
  }

  function isCoordinating(panel) {
    if (!panel || panel.mode !== 'main' || panel.engine !== 'agent_runtime') return false;
    if (activeTrackerFor(panel)) return true;
    const last = panel.turns?.[panel.turns.length - 1];
    return Boolean(last?.team_pending_synthesis);
  }

  function mergeUniqueStrings(a, b) {
    const out = [];
    const seen = new Set();
    for (const item of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
      const s = String(item || '').trim();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  function mergeToolCalls(a, b) {
    const out = [];
    const byKey = new Map();
    for (const item of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
      if (!item || typeof item !== 'object') continue;
      const key = item.call_id ? `id:${item.call_id}` : `nm:${item.name || ''}:${item.summary || ''}`;
      if (byKey.has(key)) {
        const idx = byKey.get(key);
        out[idx] = { ...out[idx], ...item };
      } else {
        byKey.set(key, out.length);
        out.push({ ...item });
      }
    }
    return out;
  }

  function mergeKnowledgeHits(a, b) {
    const out = [];
    const byKey = new Map();
    for (const h of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
      if (!h || typeof h !== 'object') continue;
      const tier = h.tier || 'system';
      const title = String(h.title || h.doc_title || '参考条目').trim();
      const key = `${tier}::${title}`;
      const norm = {
        tier,
        tier_label: h.tier_label || (tier === 'personal' ? '个人知识库' : tier === 'enterprise' ? '企业知识库' : tier === 'group' ? '小组知识库' : '系统知识库'),
        title,
        excerpt: String(h.excerpt || h.content || h.summary || '').trim(),
        source: String(h.source || h.source_type || tier),
      };
      if (byKey.has(key)) {
        const idx = byKey.get(key);
        if (norm.excerpt.length > out[idx].excerpt.length) {
          out[idx] = { ...out[idx], ...norm };
        }
      } else {
        byKey.set(key, out.length);
        out.push(norm);
      }
    }
    return out.map((item, idx) => ({ ...item, citation_index: idx + 1 }));
  }

  function mergeBrowsedKbs(a, b, mergedHits = []) {
    const byTier = new Map();
    const labelMap = { system: '系统知识库', personal: '个人知识库', group: '小组知识库', enterprise: '企业知识库' };
    for (const entry of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
      if (!entry || !entry.tier) continue;
      const prev = byTier.get(entry.tier);
      byTier.set(entry.tier, {
        tier: entry.tier,
        tier_label: entry.tier_label || prev?.tier_label || labelMap[entry.tier] || '知识库',
        searched: Boolean(entry.searched || prev?.searched),
        hit_count: Math.max(Number(entry.hit_count || 0), Number(prev?.hit_count || 0)),
      });
    }
    for (const h of mergedHits) {
      const prev = byTier.get(h.tier);
      const cnt = mergedHits.filter((x) => x.tier === h.tier).length;
      byTier.set(h.tier, {
        tier: h.tier,
        tier_label: prev?.tier_label || h.tier_label || labelMap[h.tier] || '知识库',
        searched: true,
        hit_count: Math.max(cnt, Number(prev?.hit_count || 0)),
      });
    }
    return [...byTier.values()];
  }

  function rememberRuntimeTurnSnapshot(chat, sessionId, turn) {
    if (!chat?.runtimeSnapshots || !sessionId || !turn) return;
    chat.runtimeSnapshots.set(sessionId, {
      ...(window.PrismTurnState?.withoutUnconfirmed?.(turn) || turn),
      savedAt: Date.now(),
    });
  }

  function visible(panel) {
    return Boolean(panel && current === panel && !surface.hidden);
  }

  function memberPanel() {
    return visible(current) && current.mode !== 'guest'
      && Boolean(current.accountScope) && current.accountScope === window.prismAccount.scope();
  }

  function resetGuest() {
    guestInput.value = '';
    guestSend.disabled = true;
    guestTurns.replaceChildren();
  }

  function showPublicAnswer(question) {
    if (!visible(current) || current.mode !== 'guest' || window.prismAccount.scope() || modalOpen()) return;
    const text = question.trim();
    if (!text || text.length > guestInput.maxLength) return;
    const item = document.createElement('li');
    const prompt = document.createElement('p');
    const reply = document.createElement('p');
    prompt.className = 'assistant-chat-question';
    reply.className = 'assistant-chat-answer';
    prompt.textContent = text;
    const result = window.PrismPublicHelp.lookup(text, guestContext());
    reply.textContent = result.answer;
    item.append(prompt, reply);
    if (result.action === 'login' || result.action === 'register') {
      const link = document.createElement('button');
      link.type = 'button';
      link.textContent = result.action === 'login' ? '前往登录' : '前往注册';
      link.addEventListener('click', () => {
        if (!visible(current) || current.mode !== 'guest' || window.prismAccount.scope() || modalOpen()) return;
        dismissAssistant();
        window.prismAccount.showPublicForm(result.action, launcher);
      });
      item.append(link);
    }
    if (guestTurns.children.length >= 12) guestTurns.firstElementChild.remove();
    guestTurns.append(item);
    guestTurns.scrollTop = guestTurns.scrollHeight;
    guestInput.value = '';
    guestSend.disabled = true;
    guestInput.focus({preventScroll:true});
  }

  const registrationFields = byId('desktop-account-registration');
  function guestContext() {
    return {surface:'mac', page:registrationFields.disabled ? 'login' : 'register'};
  }
  function showPublicTopics() {
    if (!visible(current) || current.mode !== 'guest') return;
    const buttons = window.PrismPublicHelp.suggestions(guestContext()).map(topic => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = topic.title;
      button.addEventListener('click', () => showPublicAnswer(topic.title));
      return button;
    });
    byId('assistant-guest-topics').replaceChildren(...buttons);
  }
  new MutationObserver(showPublicTopics).observe(registrationFields, {attributes:true, attributeFilter:['disabled']});
  guestInput.addEventListener('input', () => { guestSend.disabled = !guestInput.value.trim(); });
  guestInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      if (!guestSend.disabled) byId('assistant-guest-compose').requestSubmit(guestSend);
    }
  });
  byId('assistant-guest-compose').addEventListener('submit', event => {
    event.preventDefault();
    showPublicAnswer(guestInput.value);
  });

  function modalOpen() {
    return [...document.querySelectorAll('dialog[open]')].some(d => !d.contains(surface) && !(window.prismPageHost && !window.prismPageHost.isModal(d)));
  }

  function attemptFor(panel) {
    return panel.chat?.attempts.get(panel.sessionId);
  }

  function useBinding(accountId, accountScope) {
    if (!retainedChat || retainedChat.accountId !== accountId
      || retainedChat.accountScope !== accountScope) {
      retainedChat = {
        accountId,
        accountScope,
        projectDrafts: new WeakMap(),
        lastSessionId: null,
        resumeLoaded: false,
        resumeReference: null,
        unverifiedResume: null,
        drafts: new Map(),
        attempts: new Map(),
        stopping: new Set(),
        localSessions: new Map(),
        teamTrackers: new Map(),
        runtimeSnapshots: new Map(),
      };
    }
    return retainedChat;
  }

  function sessionDrafts(chat, project = scope) {
    if (!project) return chat.drafts;
    if (!chat.projectDrafts.has(project)) chat.projectDrafts.set(project, new Map());
    return chat.projectDrafts.get(project);
  }

  function clearBinding(chat, problem) {
    if (retainedChat !== chat) return;
    stopTeamPolling(chat);
    retainedChat = null;
    if (chat) {
      chat.drafts.clear();
      chat.projectDrafts = new WeakMap();
      chat.attempts.clear();
      chat.stopping.clear();
      chat.localSessions.clear();
      chat.runtimeSnapshots?.clear?.();
    }
    if (visible(current) && current.mode === 'main' && (!current.chat || current.chat === chat)) invalidateView(current, problem);
  }

  function resetConversation(panel) {
    panel.epoch += 1;
    panel.chat = null;
    panel.sessionId = null;
    panel.sessions = [];
    panel.turns = [];
    panel.reading = null;
    panel.readFailed = false;
    panel.resumePending = false;
    panel.deliveredSessionId = null;
    input.value = '';
    renderSelector(panel);
    paint(panel);
    schedule(panel);
  }

  function invalidateView(panel, problem) {
    resetConversation(panel);
    error(problem, true);
  }

  function pendingTurn(panel) {
    return panel.turns.find(turn => turn.status === 'running');
  }

  function setStatus(value) {
    if (status.textContent !== value) status.textContent = value;
  }

  function error(message, canReadAgain = false) {
    alert.textContent = typeof message === 'string' ? message : '操作未完成，请重试。';
    alert.hidden = false;
    reload.hidden = !canReadAgain;
  }

  function clearError() {
    alert.hidden = true;
    alert.textContent = '';
    reload.hidden = true;
  }

  function eligible(text) {
    return Boolean(text.trim()) && encoder.encode(text.trim()).byteLength <= MAX_TEXT_BYTES;
  }

  function present(panel) {
    if (!visible(panel)) return;
    modeButton.textContent = panel.mode === 'local' ? '本机 Ollama' : '主站';
    selector.hidden = panel.mode === 'local';
    if (panel.mode === 'local') {
      composeForm?.classList?.remove('is-steering-mode');
      presentLocal(panel);
      return;
    }
    sourceOptions.hidden = sourceReceipt.hidden = true;
    const active = attemptFor(panel);
    const running = pendingTurn(panel);
    const coordinating = isCoordinating(panel);
    const focused = document.activeElement;
    const connected = Boolean(panel.chat) && !panel.initializing;
    selector.disabled = !connected;
    composeForm?.classList?.toggle('is-steering-mode', coordinating);
    if (coordinating) {
      input.disabled = !connected || panel.resumePending;
      input.placeholder = '团队协同中，可随时插话调整工作方向（Enter 发送）…';
      discard.hidden = true;
      stop.hidden = true;
      send.disabled = !connected || panel.resumePending || !eligible(input.value);
      send.textContent = '插话调整';
      const tracker = activeTrackerFor(panel);
      setStatus(tracker?.synthesizing ? '小菱正在核验并汇总结论…' : '团队协同中 · 汇总完成前保持连接，随时可插话调整方向');
      return;
    }
    input.disabled = !connected || Boolean(active || running || panel.resumePending);
    input.placeholder = '输入问题，Enter 发送（Shift+Enter 换行）';
    discard.hidden = !active || active.sending || Boolean(running);
    stop.hidden = !running;
    stop.setAttribute('aria-disabled', String(panel.chat?.stopping.has(running?.id) ?? false));
    send.disabled = !connected || Boolean(running || active?.sending || panel.resumePending)
      || (!active && !eligible(input.value));
    send.textContent = active && !active.sending && !running ? '重试发送' : '发送';
    setStatus(panel.initializing ? '正在读取会话…' : active?.sending && !running ? '正在发送…' : '');
    if (!modalOpen() && ((focused === stop && stop.hidden) || (focused === discard && discard.hidden))) {
      focusWorkspaceControl(input.disabled ? selector : input);
    }
  }

  function ownsLocal(panel, binding) {
    return visible(panel) && panel.mode === 'local' && panel.binding === binding
      && binding.project === scope && binding.snapshot === startupView && binding.authority === localAuthority;
  }

  function localTurns(value) {
    if (!Array.isArray(value) || value.length > 24) return null;
    const ids = new Set();
    for (const turn of value) {
      if (typeof turn?.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(turn.id) || ids.has(turn.id)
        || !eligible(typeof turn.user_text === 'string' ? turn.user_text : '')
        || !['running', 'completed', 'failed', 'cancelled'].includes(turn.status)
        || !(turn.answer == null || (typeof turn.answer === 'string' && encoder.encode(turn.answer).byteLength <= 8192))
        || !(turn.error == null || (typeof turn.error === 'string' && encoder.encode(turn.error).byteLength <= 2048))) return null;
      ids.add(turn.id);
    }
    return value;
  }

  function validLocalModel(value) {
    return typeof value === 'string' && /^[a-zA-Z0-9._:/-]{1,128}$/.test(value);
  }

  function selectedSource() {
    return activeFile && activeContents && encoder.encode(activeContents).byteLength <= MAX_SOURCE_BYTES
      ? { relative: activeFile, expected: activeContents } : null;
  }

  function sourceStillSelected(attachment) {
    return attachment && attachment.relative === activeFile && attachment.expected === activeContents;
  }

  function presentLocal(panel) {
    const binding = panel.binding;
    const authorized = Boolean(binding?.project) && ownsLocal(panel, binding);
    selector.disabled = true;
    discard.hidden = stop.hidden = true;
    input.disabled = !authorized || pending || !binding.ready || !panel.model
      || Boolean(binding.busy || binding.attempt || pendingTurn(panel));
    const attachment = binding?.attachment;
    const stale = Boolean(attachment) && !sourceStillSelected(attachment);
    sourceOptions.hidden = !authorized;
    sourceOptions.disabled = !authorized || pending || Boolean(binding?.busy)
      || (!attachment && !selectedSource());
    sourceReceipt.hidden = !authorized || !attachment;
    sourceReceipt.textContent = !attachment ? '' : stale
      ? '引用已变化，请重新选择。'
      : `${attachment.operation === 'propose' ? '建议修改' : '解释源码'} · ${attachment.relative}`;
    send.disabled = input.disabled || !eligible(input.value) || stale;
    send.textContent = '发送';
    setStatus(binding?.busy ? ({ send: '本机模型正在回答…', history: '正在读取本机对话…', clear: '正在清空本机对话…' })[binding.busy]
      : !authorized ? panel.turns.length ? '本机快照 · 打开项目后可继续' : '打开项目后可使用本机小菱。'
        : !panel.model ? '先在对话模式选择本机模型。' : '');
  }

  function newLocalBinding(panel, readAllowed = true) {
    const binding = { project: scope, snapshot: startupView, authority: localAuthority, accountScope: window.prismAccount?.scope?.() ?? null, ready: false };
    panel.binding = binding;
    if (binding.project && !binding.accountScope) void window.prismAccount?.current().catch(() => {});
    panel.turns = [];
    input.value = binding.project ? localDrafts.get(binding.project) || '' : '';
    clearError();
    if (!binding.project) {
      const saved = binding.snapshot?.local_conversation;
      panel.turns = localTurns(Array.isArray(saved) ? saved : saved?.turns) || [];
      if (!panel.model && validLocalModel(saved?.model)) panel.model = saved.model;
    } else if (readAllowed && !pending) {
      void readLocal(panel);
    } else {
      reload.hidden = false;
    }
    paint(panel);
  }

  async function readLocal(panel) {
    const binding = panel.binding;
    if (!binding?.project || !ownsLocal(panel, binding) || binding.busy || pending) return;
    binding.busy = 'history';
    clearError();
    present(panel);
    try {
      const data = await invoke('workspace_local_assistant', { expectedScope: binding.accountScope, request: { action: 'history' } });
      if (!ownsLocal(panel, binding)) return;
      const turns = localTurns(data?.turns);
      if (!turns) throw '无法核对本机对话回执。';
      if (binding.attempt) {
        if (turns.some(turn => turn.id === binding.attempt.id)) binding.attachment = null;
        else {
          input.value = binding.attempt.text;
          localDrafts.set(binding.project, input.value);
        }
      }
      binding.attempt = null;
      binding.ready = true;
      panel.turns = turns;
      if (!panel.model && validLocalModel(data.model)) panel.model = data.model;
    } catch (problem) {
      if (ownsLocal(panel, binding)) error(problem, true);
    } finally {
      if (ownsLocal(panel, binding)) {
        binding.busy = '';
        paint(panel);
      }
    }
  }

  async function sendLocal(panel) {
    const binding = panel.binding;
    if (!binding?.project || !ownsLocal(panel, binding) || !binding.ready || pending
      || !panel.model || binding.busy || binding.attempt || !eligible(input.value)) return;
    const attachment = binding.attachment;
    if (attachment && !sourceStillSelected(attachment)) return;
    const attempt = { id: crypto.randomUUID(), text: input.value.trim() };
    binding.attempt = attempt;
    binding.busy = 'send';
    localDrafts.delete(binding.project);
    input.value = '';
    clearError();
    present(panel);
    try {
      const request = { action: 'send', turn_id: attempt.id, model: panel.model, text: attempt.text };
      const data = await invoke('workspace_local_assistant', { expectedScope: binding.accountScope, request, ...(attachment ? { attachment } : {}) });
      if (!ownsLocal(panel, binding)) return;
      const turns = localTurns(data?.turns);
      const delivered = turns?.find(turn => turn.id === attempt.id && turn.user_text === attempt.text);
      if (!delivered || (attachment
        ? delivered.source?.relative !== attachment.relative || delivered.source.operation !== attachment.operation
        : delivered.source != null)) throw '无法核对本机对话回执。';
      binding.attempt = null;
      binding.attachment = null;
      panel.turns = turns;
    } catch (problem) {
      if (ownsLocal(panel, binding)) error(problem, true);
    } finally {
      if (ownsLocal(panel, binding)) {
        binding.busy = '';
        paint(panel);
      }
    }
  }

  function paint(panel) {
    if (!visible(panel)) return;
    window.prismAssistantRich?.mergeSyntheticTurns?.(panel);
    const snapshot = JSON.stringify([panel.turns, panel.mode === 'local' ? activeFile : null, activeEditable]);
    if (snapshot !== panel.snapshot) {
      const keepBottom = messages.scrollHeight - messages.scrollTop - messages.clientHeight < 36;
      const previousPosition = messages.scrollTop;
      const rows = panel.turns.map(turn => {
        const item = document.createElement('li');
        const prompt = document.createElement('p');
        prompt.className = 'assistant-chat-question';
        prompt.textContent = turn.user_text;
        item.append(prompt);
        const reply = document.createElement('p');
        reply.className = turn.status === 'completed' ? 'assistant-chat-answer' : 'status';
        if (turn.status === 'running') reply.setAttribute('role', 'status');
        reply.textContent = {
          completed: turn.answer || '没有文字结果',
          failed: turn.error || '本轮回答未完成',
          cancelled: '已停止',
          running: '小菱正在回答…',
        }[turn.status] || '';
        item.append(reply);
        if (panel.mode === 'local' && typeof turn.source?.relative === 'string') {
          const cited = document.createElement('p');
          cited.className = 'path';
          cited.textContent = turn.source.relative;
          item.append(cited);
          if (turn.status === 'completed' && turn.source.operation === 'propose' && turn.proposal) {
            const view = document.createElement('button');
            view.type = 'button';
            view.textContent = '查看修改';
            view.setAttribute('aria-haspopup', 'dialog');
            const binding = panel.binding;
            view.disabled = !scope || !activeEditable || turn.source.relative !== activeFile;
            view.addEventListener('click', () => {
              if (!ownsLocal(panel, binding) || modalOpen()) return;
              void window.openPrismProposal(view, turn.id, turn.source.relative, () => ownsLocal(panel, binding),
                problem => error(problem));
            });
            item.append(view);
          }
        }
        return item;
      });
      messages.replaceChildren(...rows);
      window.prismAssistantRich?.onTurnsPainted?.(panel, messages, paint);
      messages.scrollTop = keepBottom ? messages.scrollHeight : previousPosition;
      panel.snapshot = snapshot;
    }
    present(panel);
  }

  async function request(chat, action, fields = {}) {
    const expected = action === 'list' ? 'sessions' : action === 'session' ? 'session' : 'turn';
    const richExtra = action === 'send' ? window.prismAssistantRich?.prepareSend?.(current) : null;
    const request = richExtra ? { action, ...fields, ...richExtra } : { action, ...fields };
    const response = await invoke('workspace_account_assistant', { scope: chat.accountScope, request });
    if (response.kind !== expected) throw '会话回执不匹配。';
    return response.data;
  }

  function noteVerifiedSession(panel, chat, sessionId, epoch) {
    if (chat.unverifiedResume === sessionId) chat.unverifiedResume = null;
    panel.resumePending = false;
    if (chat.resumeReference === sessionId) return;
    if (chat === retainedChat && chat.lastSessionId === sessionId && panel.epoch === epoch) {
      chat.resumeReference = sessionId;
    }
  }

  function reconcile(panel, turns) {
    // 未确认结果可以被服务端后续的 running/终态覆盖，不能像真实终态一样钉住本地回合。
    const retained = new Map(panel.turns.filter(turn => (window.PrismTurnState?.shouldRetainTerminal?.(turn) ?? (TERMINAL.has(turn.status) && !turn.unconfirmed))).map(turn => [turn.id, turn]));
    panel.turns = turns.map(turn => turn.status === 'running' ? retained.get(turn.id) || turn : turn);
    const attempt = attemptFor(panel);
    if (attempt && panel.turns.some(turn => turn.id === attempt.turnId && TERMINAL.has(turn.status))) {
      panel.chat.attempts.delete(attempt.sessionId);
    }
    paint(panel);
  }

  function schedule(panel) {
    window.clearTimeout(timer);
    if (!visible(panel) || panel.mode === 'local' || document.hidden) return;
    if (pendingTurn(panel) || attemptFor(panel)?.sending) {
      timer = window.setTimeout(() => void readSession(panel, true), POLL_MS);
    }
  }

  function verifyDeliveredSession(panel, sessionId, result) {
    if (!TERMINAL.has(result.status) || panel.chat.resumeReference === sessionId) return;
    panel.deliveredSessionId = sessionId;
    void readSession(panel);
  }

  function mapRuntimeSessionToTurns(data, teams) {
    const msgs = Array.isArray(data?.messages) ? data.messages : [];
    const strip = (s) => window.prismAssistantRich?.stripGroundedPrefix?.(s) ?? String(s || '');
    const turns = [];
    for (const msg of msgs) {
      if (msg?.role === 'user') {
        const rawUser = String(msg.content || '');
        const steerM = rawUser.match(/^【用户实时插话[^\n]*】\n([\s\S]+)$/);
        if (steerM && turns.length) {
          const prev = turns[turns.length - 1];
          prev.steering_notes = [...(prev.steering_notes || []), {
            id: `steer-srv-${(prev.steering_notes || []).length + 1}`,
            text: strip(steerM[1]).trim(),
            time: '',
            status: 'applied',
            ack: '',
          }];
          continue;
        }
        turns.push({
          id: `rt-turn-${turns.length + 1}`,
          user_text: strip(rawUser),
          answer: null,
          status: 'completed',
          error: null,
          reasoning: Array.isArray(msg.reasoning) ? msg.reasoning : undefined,
          tool_calls: Array.isArray(msg.tool_calls) ? msg.tool_calls : undefined,
          knowledge_hits: Array.isArray(msg.knowledge_hits) ? msg.knowledge_hits : (Array.isArray(msg.citations) ? msg.citations : undefined),
        });
      } else if (msg?.role === 'assistant') {
        const txt = String(msg.content || msg.output_text || msg.answer || '');
        if (!turns.length) {
          turns.push({
            id: `rt-turn-0`,
            user_text: '历史会话',
            answer: txt,
            status: 'completed',
            error: null,
            reasoning: Array.isArray(msg.reasoning) ? msg.reasoning : undefined,
            tool_calls: Array.isArray(msg.tool_calls) ? msg.tool_calls : undefined,
            knowledge_hits: Array.isArray(msg.knowledge_hits) ? msg.knowledge_hits : (Array.isArray(msg.citations) ? msg.citations : undefined),
          });
        } else {
          const last = turns[turns.length - 1];
          if (last.answer && TEAM_PROGRESS_RE.test(last.answer) && txt && !TEAM_PROGRESS_RE.test(txt)) {
            last.progress_notice = last.answer;
            last.answer = txt;
            last.team_pending_synthesis = false;
          } else {
            last.answer = last.answer ? `${last.answer}\n\n${txt}` : txt;
          }
          if (Array.isArray(msg.reasoning) && msg.reasoning.length) {
            last.reasoning = mergeUniqueStrings(last.reasoning, msg.reasoning);
          }
          if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
            last.tool_calls = mergeToolCalls(last.tool_calls, msg.tool_calls);
          }
          const msgHits = Array.isArray(msg.knowledge_hits) ? msg.knowledge_hits : msg.citations;
          if (Array.isArray(msgHits) && msgHits.length) {
            last.knowledge_hits = mergeKnowledgeHits(last.knowledge_hits, msgHits);
          }
          last.status = 'completed';
        }
      }
    }
    const lastTurn = turns[turns.length - 1];
    if (lastTurn && data?.run) {
      const r = data.run;
      lastTurn.run_id = r.run_id || '';
      if (r.status === 'running' || r.status === 'queued') {
        lastTurn.status = 'running';
      } else if (r.status === 'waiting_approval' && data.pending) {
        lastTurn.status = 'completed';
        lastTurn.approvals = [data.pending];
        if (!lastTurn.answer) lastTurn.answer = '该操作需要你的确认后方可继续执行。';
      } else if (r.status === 'failed') {
        if (!lastTurn.answer) {
          lastTurn.status = 'failed';
          lastTurn.error = r.error || '运行未完成';
        }
      } else if (r.status === 'cancelled' && !lastTurn.answer) {
        lastTurn.status = 'cancelled';
      } else if (!lastTurn.answer && r.output_text) {
        lastTurn.answer = r.output_text;
      }
    }
    if (lastTurn && Array.isArray(data?.events) && data.events.length) {
      lastTurn.tool_calls = mergeToolCalls(lastTurn.tool_calls, data.events.map((ev, i) => ({
        call_id: ev.call_id || ev.tool_call_id || `ev-${i}`,
        name: ev.tool_name || ev.name || 'tool',
        status: ev.status || 'completed',
        summary: ev.output_summary || ev.summary || '',
      })));
    }
    const teamArr = Array.isArray(teams?.items) ? teams.items : (Array.isArray(teams) ? teams : []);
    const activeTeam = teamArr.find((t) => t?.team_id && !TEAM_TERMINAL.has(t.status)) || teamArr[0] || null;
    if (lastTurn && activeTeam) {
      lastTurn.team = activeTeam;
      if (!TEAM_TERMINAL.has(activeTeam.status) || (lastTurn.answer && TEAM_PROGRESS_RE.test(lastTurn.answer))) {
        lastTurn.team_pending_synthesis = true;
      }
    } else if (lastTurn && lastTurn.answer && TEAM_PROGRESS_RE.test(lastTurn.answer)) {
      lastTurn.team_pending_synthesis = true;
    }
    return turns;
  }

  async function completeCoordinatingSynthesis({
    chat,
    sessionId,
    surface,
    synth,
    detail,
    events,
  }) {
    const tracker = chat.teamTrackers?.get(sessionId);
    const snap = chat.runtimeSnapshots?.get(sessionId);
    const viewPanel = current && current.chat === chat && current.sessionId === sessionId ? current : null;
    const baseTurn = (viewPanel?.turns || []).find((t) => t.team_pending_synthesis || t.team)
      || viewPanel?.turns?.[viewPanel.turns.length - 1]
      || snap;
    const mergedHits = mergeKnowledgeHits(baseTurn?.knowledge_hits, synth?.knowledge_hits);
    const mergedKbs = mergeBrowsedKbs(baseTurn?.browsed_kbs, synth?.browsed_kbs, mergedHits);
    const finalTurn = {
      ...(baseTurn || { id: synth?.run_id || `mesh-${Date.now()}`, user_text: '多智能体团队协同汇总' }),
      answer: synth?.answer || synth?.output_text || baseTurn?.answer || '多智能体团队已完成核验并汇总结果。',
      status: synth?.status === 'failed' ? 'failed' : 'completed',
      error: synth?.status === 'failed' ? (synth?.answer || '汇总未完成') : null,
      run_id: synth?.run_id || baseTurn?.run_id || '',
      reasoning: mergeUniqueStrings(baseTurn?.reasoning, synth?.reasoning),
      tool_calls: mergeToolCalls(baseTurn?.tool_calls, synth?.tool_calls),
      knowledge_hits: mergedHits.length ? mergedHits : null,
      browsed_kbs: mergedKbs.length ? mergedKbs : null,
      steering_notes: tracker?.steeringNotes?.length ? [...tracker.steeringNotes] : (baseTurn?.steering_notes || []),
      thinking_log: mergeUniqueStrings(baseTurn?.thinking_log, ['小菱已完成全部子 Agent 结果核验并生成最终汇总']),
      progress_notice: baseTurn?.progress_notice || (baseTurn?.answer && TEAM_PROGRESS_RE.test(baseTurn.answer) ? baseTurn.answer : null),
      team: detail ? { ...detail, events: events || detail.events || [] } : baseTurn?.team,
      team_pending_synthesis: false,
      synthesis_failed: false,
      unconfirmed: false,
      completed_at: Date.now(),
    };
    rememberRuntimeTurnSnapshot(chat, sessionId, finalTurn);
    window.prismCache?.invalidate(`runtime:session:${surface}:${sessionId}`);
    stopTeamPolling(chat, sessionId);
    if (visible(current) && current.chat === chat && current.sessionId === sessionId) {
      const next = [...current.turns];
      const idx = next.findIndex((t) => t.id === finalTurn.id);
      if (idx >= 0) next[idx] = finalTurn;
      else next.push(finalTurn);
      reconcile(current, next.slice(-24));
      setRuntimeState({
        phase: finalTurn.status === 'failed' ? 'failed' : 'completed',
        activeLabel: finalTurn.status === 'failed' ? '汇总异常' : '核验汇总完成',
        activeAgents: 0,
        toolCount: (finalTurn.tool_calls || []).length,
        stepText: '已完成多 Agent 核验与汇总',
        browsedKbs: finalTurn.browsed_kbs || undefined,
      });
    }
  }

  async function runFallbackSynthesis(tracker, detail) {
    const { chat, sessionId, surface, steeringNotes, lastEvents } = tracker;
    const kbFields = window.prismAssistantRich?.prepareSend?.(current) || {};
    const membersSummary = (detail?.members || [])
      .map((m) => `- ${m.display_name || m.member_key}: ${m.finding || m.status || '已完成'}`)
      .join('\n');
    const steerSummary = steeringNotes?.length
      ? `\n用户协调期间插话要求：\n${steeringNotes.map((s) => `- ${s.text}`).join('\n')}`
      : '';
    const promptText = `团队 #${tracker.teamId || ''}（${detail?.title || '多智能体协同任务'}）子成员已全部到达终态，但尚未收到自动汇总回执。请立即核验以下成员结果并直接给出最终完整汇总结论（如参考知识库请标注 [1]、[2]）：\n${membersSummary}${steerSummary}`;
    const synth = await invokeRuntime(chat, 'stream_run', {
      surface,
      session_id: sessionId,
      text: promptText,
      knowledge_scopes: kbFields.knowledge_scopes || [],
      enterprise_id: kbFields.enterprise_id || null,
      group_id: kbFields.group_id || null,
    });
    if (synth?.deferred) return { deferred: true, retryAfterMs: Math.max(1500, (synth.retry_after_seconds || 3) * 1000) };
    if (synth?.answer && !TEAM_PROGRESS_RE.test(synth.answer) && synth.status !== 'failed') {
      await completeCoordinatingSynthesis({
        chat,
        sessionId,
        surface,
        synth,
        detail,
        events: lastEvents,
      });
      return { done: true };
    }
    return { failed: true, synth };
  }

  function mutateCoordinatingTurn(chat, sessionId, updater) {
    const snap = chat.runtimeSnapshots?.get(sessionId);
    const panelActive = current && current.chat === chat && current.sessionId === sessionId;
    const list = panelActive ? current.turns : (snap ? [snap] : []);
    if (!list.length) return;
    let idx = -1;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].team_pending_synthesis || list[i].team) {
        idx = i;
        break;
      }
    }
    if (idx < 0) idx = list.length - 1;
    const prevTurn = list[idx];
    const nextTurn = updater(prevTurn);
    if (!nextTurn) return;
    rememberRuntimeTurnSnapshot(chat, sessionId, nextTurn);
    if (panelActive && visible(current)) {
      const updated = [...current.turns];
      const vIdx = updated.findIndex((t) => t.id === nextTurn.id);
      if (vIdx >= 0) updated[vIdx] = nextTurn;
      else updated.push(nextTurn);
      reconcile(current, updated);
    }
  }

  function scheduleTeamTracking(panel, chat, sessionId, teamId, surface) {
    if (!chat || !sessionId) return;
    if (!chat.teamTrackers) chat.teamTrackers = new Map();
    const existing = chat.teamTrackers.get(sessionId);
    if (existing && !existing.stopped) {
      if (teamId && !existing.teamId) existing.teamId = String(teamId);
      return;
    }

    const tracker = {
      chat,
      sessionId,
      surface: surface || runtimeSurface(),
      teamId: teamId ? String(teamId) : null,
      timer: 0,
      attempts: 0,
      afterEventId: 0,
      terminalTicks: 0,
      synthesizing: false,
      stopped: false,
      startedAt: Date.now(),
      steeringInFlight: false,
      pendingInterjections: [],
      steeringNotes: [],
      seenEventKeys: new Set(),
      lastDetail: null,
      lastEvents: [],
    };
    chat.teamTrackers.set(sessionId, tracker);

    const scheduleNext = (delayMs = POLL_MS) => {
      if (tracker.stopped || retainedChat !== chat) return;
      window.clearTimeout(tracker.timer);
      tracker.timer = window.setTimeout(() => void poll(), delayMs);
    };

    const poll = async () => {
      if (tracker.stopped || retainedChat !== chat || tracker.attempts > 360) {
        return;
      }
      tracker.attempts += 1;
      let nextDelay = POLL_MS;
      try {
        if (!tracker.teamId) {
          const teamListRes = await invokeRuntime(chat, 'list_teams', {
            surface: tracker.surface,
            session_id: sessionId,
          }).catch(() => null);
          const list = Array.isArray(teamListRes?.items) ? teamListRes.items : (Array.isArray(teamListRes) ? teamListRes : []);
          const found = list.find((t) => t?.team_id && !TEAM_TERMINAL.has(t.status)) || list[0];
          if (found?.team_id) tracker.teamId = String(found.team_id);
        }

        const [detail, evRes, inbox] = await Promise.all([
          tracker.teamId ? invokeRuntime(chat, 'get_team', { team_id: tracker.teamId }).catch(() => null) : Promise.resolve(null),
          tracker.teamId ? invokeRuntime(chat, 'team_events', { team_id: tracker.teamId, after_id: tracker.afterEventId }).catch(() => null) : Promise.resolve(null),
          invokeRuntime(chat, 'pull_inbox', { surface: tracker.surface, session_id: sessionId }).catch(() => []),
        ]);
        if (tracker.stopped || retainedChat !== chat) return;

        if (Array.isArray(evRes?.items) && evRes.items.length) {
          for (const ev of evRes.items) {
            const ek = String(ev.id || `${ev.event_type || ''}:${ev.created_at || ''}:${ev.summary || ''}`);
            if (!tracker.seenEventKeys.has(ek)) {
              tracker.seenEventKeys.add(ek);
              tracker.lastEvents.push(ev);
            }
          }
          if (evRes.next_after_id != null) {
            tracker.afterEventId = Number(evRes.next_after_id) || tracker.afterEventId;
          } else {
            const lastEv = evRes.items[evRes.items.length - 1];
            if (typeof lastEv?.id === 'number') tracker.afterEventId = lastEv.id;
          }
        }
        if (detail) tracker.lastDetail = detail;

        if (detail || tracker.lastEvents.length) {
          const activeDetail = detail || tracker.lastDetail;
          const eventNotes = tracker.lastEvents
            .slice(-6)
            .map((ev) => `${ev.actor || '协作'}: ${ev.summary || ev.message || (ev.to_status ? `状态 -> ${ev.to_status}` : ev.event_type || '推进中')}`);
          mutateCoordinatingTurn(chat, sessionId, (turn) => ({
            ...turn,
            team: activeDetail ? { ...activeDetail, events: [...tracker.lastEvents] } : turn.team,
            thinking_log: mergeUniqueStrings(turn.thinking_log, eventNotes),
          }));
          if (activeDetail && visible(current) && current.chat === chat && current.sessionId === sessionId) {
            const cnt = activeDetail.counts || {};
            const runningCount = Number(cnt.running || 0) + Number(cnt.queued || 0);
            const isTerm = TEAM_TERMINAL.has(activeDetail.status);
            setRuntimeState({
              phase: isTerm ? 'verifying' : 'team',
              activeLabel: isTerm
                ? '子任务完成 · 等待汇总'
                : `团队协同 (${cnt.completed || 0}/${cnt.total || (activeDetail.members?.length || 0)}) · 待汇总`,
              activeAgents: runningCount || (isTerm ? 0 : (activeDetail.members?.length || 0)),
              stepText: activeDetail.title || '多智能体并行分析中，完成后自动核验汇总',
            });
          }
        }

        const inboxList = Array.isArray(inbox)
          ? inbox
          : (Array.isArray(inbox?.items) ? inbox.items : (Array.isArray(inbox?.messages) ? inbox.messages : []));
        const unread = inboxList.filter((m) => m && (m.message_id || m.id));
        if (unread.length && !tracker.synthesizing) {
          const msg = unread[0];
          const meshId = String(msg.message_id || msg.id);
          tracker.synthesizing = true;
          if (visible(current) && current.chat === chat && current.sessionId === sessionId) {
            setRuntimeState({ phase: 'verifying', activeLabel: '核验汇总团队结论', stepText: '小菱正在整合各子 Agent 发现…' });
            present(current);
          }
          try {
            const synth = await invokeRuntime(chat, 'stream_run', {
              surface: tracker.surface,
              session_id: sessionId,
              mesh_message_id: meshId,
            });
            if (tracker.stopped || retainedChat !== chat) return;
            if (synth?.deferred) {
              tracker.synthesizing = false;
              nextDelay = Math.max(1500, Number(synth.retry_after_seconds || 3) * 1000);
              if (visible(current) && current.chat === chat && current.sessionId === sessionId) present(current);
              scheduleNext(nextDelay);
              return;
            }
            if (synth && (synth.answer || synth.output_text) && !TEAM_PROGRESS_RE.test(synth.answer || synth.output_text || '')) {
              await invokeRuntime(chat, 'ack_message', {
                surface: tracker.surface,
                session_id: sessionId,
                message_id: meshId,
                status: 'completed',
                summary: '桌面客户端已接收团队结果并汇总',
              }).catch(() => {});
              const finalDetail = tracker.teamId
                ? await invokeRuntime(chat, 'get_team', { team_id: tracker.teamId }).catch(() => tracker.lastDetail)
                : tracker.lastDetail;
              const finalEvs = tracker.teamId
                ? await invokeRuntime(chat, 'team_events', { team_id: tracker.teamId, after_id: 0 }).catch(() => null)
                : null;
              await completeCoordinatingSynthesis({
                chat,
                sessionId,
                surface: tracker.surface,
                synth,
                detail: finalDetail,
                events: Array.isArray(finalEvs?.items) ? finalEvs.items : tracker.lastEvents,
              });
              return;
            }
            tracker.synthesizing = false;
          } catch {
            tracker.synthesizing = false;
          }
        }

        const activeDetail = detail || tracker.lastDetail;
        if (activeDetail && TEAM_TERMINAL.has(activeDetail.status) && !tracker.synthesizing) {
          tracker.terminalTicks += 1;
          if (tracker.terminalTicks === 3) {
            const sessData = await invokeRuntime(chat, 'get_session', { surface: tracker.surface, session_id: sessionId }).catch(() => null);
            const srvTurns = sessData ? mapRuntimeSessionToTurns(sessData, null) : [];
            const srvLast = srvTurns[srvTurns.length - 1];
            if (srvLast?.answer && !TEAM_PROGRESS_RE.test(srvLast.answer)) {
              await completeCoordinatingSynthesis({
                chat,
                sessionId,
                surface: tracker.surface,
                synth: srvLast,
                detail: activeDetail,
                events: tracker.lastEvents,
              });
              return;
            }
          }
          if (tracker.terminalTicks >= 5) {
            tracker.synthesizing = true;
            if (visible(current) && current.chat === chat && current.sessionId === sessionId) {
              setRuntimeState({ phase: 'verifying', activeLabel: '自动触发核验汇总…', stepText: '子 Agent 已结束，小菱正在汇总全部发现' });
              present(current);
            }
            try {
              const fb = await runFallbackSynthesis(tracker, activeDetail);
              if (tracker.stopped || retainedChat !== chat) return;
              if (fb.done) return;
              if (fb.deferred) {
                tracker.synthesizing = false;
                scheduleNext(fb.retryAfterMs);
                return;
              }
            } catch {
              /* fall through to synthesis_failed UI */
            }
            tracker.synthesizing = false;
            mutateCoordinatingTurn(chat, sessionId, (turn) => ({
              ...turn,
              team_pending_synthesis: true,
              synthesis_failed: true,
            }));
            if (visible(current) && current.chat === chat && current.sessionId === sessionId) {
              setRuntimeState({ phase: 'failed', activeLabel: '待重试汇总', activeAgents: 0, stepText: '自动汇总受阻，可点击「重新触发汇总」' });
              present(current);
            }
            return;
          }
        }
      } catch {
        /* preserve tracker across transient polling errors */
      }
      scheduleNext(nextDelay);
    };
    tracker.runFallback = () => {
      tracker.synthesizing = false;
      tracker.terminalTicks = Math.max(tracker.terminalTicks, 4);
      if (tracker.stopped) {
        tracker.stopped = false;
        chat.teamTrackers.set(sessionId, tracker);
      }
      scheduleNext(50);
    };
    scheduleNext(900);
  }

  window.prismAssistantRich?.setRetrySynthesisHandler?.(() => {
    const panel = current;
    if (!panel?.chat || !panel.sessionId) return;
    const existing = panel.chat.teamTrackers?.get(panel.sessionId);
    if (existing?.runFallback) {
      existing.runFallback();
    } else {
      const last = panel.turns?.[panel.turns.length - 1];
      scheduleTeamTracking(panel, panel.chat, panel.sessionId, last?.team?.team_id || null, panel.surface || runtimeSurface());
      panel.chat.teamTrackers?.get(panel.sessionId)?.runFallback?.();
    }
  });

  async function readSession(panel, background = false) {
    if (!visible(panel) || !panel.chat || !panel.sessionId || panel.reading?.sessionId === panel.sessionId) return;
    const chat = panel.chat;
    const sessionId = panel.sessionId;
    const epoch = ++panel.epoch;
    const reading = { sessionId };
    panel.reading = reading;
    if (panel.deliveredSessionId === sessionId) panel.deliveredSessionId = null;
    try {
      if (panel.engine === 'agent_runtime') {
        const surf = panel.surface || runtimeSurface();
        const sessionCacheKey = `runtime:session:${surf}:${sessionId}`;
        const paintRuntimeSession = async ({ data, teams }, fromBg = false) => {
          if (!visible(panel) || chat !== retainedChat || sessionId !== panel.sessionId) return;
          if (!fromBg && epoch !== panel.epoch) return;
          if (fromBg && (attemptFor(panel) || !visible(panel))) return;
          if (panel.readFailed) {
            panel.readFailed = false;
            clearError();
          }
          const turns = mapRuntimeSessionToTurns(data, teams);
          const snap = chat.runtimeSnapshots?.get(sessionId);
          if (snap && turns.length) {
            const last = turns[turns.length - 1];
            if (last.id === snap.id || last.user_text === snap.user_text) {
              const mergedHits = mergeKnowledgeHits(last.knowledge_hits, snap.knowledge_hits);
              turns[turns.length - 1] = {
                ...last,
                ...(!last.team_pending_synthesis && snap.answer && !snap.team_pending_synthesis ? {} : snap),
                answer: !last.team_pending_synthesis && last.answer && !TEAM_PROGRESS_RE.test(last.answer)
                  ? last.answer
                  : (snap.answer || last.answer),
                team_pending_synthesis: snap.team_pending_synthesis === false
                  ? false
                  : Boolean(last.team_pending_synthesis || snap.team_pending_synthesis),
                knowledge_hits: mergedHits.length ? mergedHits : null,
                browsed_kbs: mergeBrowsedKbs(last.browsed_kbs, snap.browsed_kbs, mergedHits),
                steering_notes: snap.steering_notes?.length ? snap.steering_notes : last.steering_notes,
                thinking_log: mergeUniqueStrings(last.thinking_log, snap.thinking_log),
                team: snap.team || last.team,
                started_at: snap.started_at || last.started_at,
                completed_at: snap.completed_at || last.completed_at,
              };
            }
          }
          const activeTeam = (Array.isArray(teams?.items) ? teams.items : []).find(
            (t) => t?.team_id && !TEAM_TERMINAL.has(t.status),
          );
          const last = turns[turns.length - 1];
          const existingTr = chat.teamTrackers?.get(sessionId);
          if (activeTeam?.team_id || last?.team_pending_synthesis || (existingTr && !existingTr.stopped)) {
            const tid = activeTeam?.team_id || last?.team?.team_id || existingTr?.teamId || null;
            if (activeTeam?.team_id && last) {
              const detail = await invokeRuntime(chat, 'get_team', { team_id: String(activeTeam.team_id) }).catch(() => activeTeam);
              if (detail) last.team = detail;
            }
            if (last && last.team_pending_synthesis !== false) last.team_pending_synthesis = true;
            scheduleTeamTracking(panel, chat, sessionId, tid, surf);
          }
          noteVerifiedSession(panel, chat, sessionId, fromBg ? panel.epoch : epoch);
          reconcile(panel, turns);
        };
        const fetchBundle = async () => {
          const [data, teams] = await Promise.all([
            invokeRuntime(chat, 'get_session', { surface: surf, session_id: sessionId }),
            invokeRuntime(chat, 'list_teams', { surface: surf, session_id: sessionId }).catch(() => null),
          ]);
          return { data, teams };
        };
        const bundle = window.prismCache?.swr
          ? await window.prismCache.swr(sessionCacheKey, fetchBundle, {
              ttlMs: 25000,
              revalidateAlways: true,
              onUpdate: (fresh) => void paintRuntimeSession(fresh, true),
            })
          : await fetchBundle();
        await paintRuntimeSession(bundle, false);
        return;
      }
      const data = await request(chat, 'session', { session_id: sessionId });
      if (!visible(panel) || chat !== retainedChat || epoch !== panel.epoch || sessionId !== panel.sessionId) return;
      if (panel.readFailed) {
        panel.readFailed = false;
        clearError();
      }
      if (data) {
        if (data.id !== sessionId) throw '会话回执不匹配。';
        noteVerifiedSession(panel, chat, sessionId, epoch);
        reconcile(panel, data.turns);
      } else if (!attemptFor(panel)) {
        if (chat.resumeReference === sessionId) chat.resumeReference = null;
        if (chat.unverifiedResume === sessionId) chat.unverifiedResume = null;
        sessionDrafts(chat).delete(sessionId);
        chat.localSessions.delete(sessionId);
        panel.sessions = panel.sessions.filter(session => session.id !== sessionId);
        selectSession(panel, null);
      }
    } catch (problem) {
      if (AUTHORITY_LOST.has(problem)) {
        clearBinding(chat, problem);
        return;
      }
      if (!visible(panel) || chat !== retainedChat || epoch !== panel.epoch) return;
      panel.readFailed = true;
      if (RETRYABLE_READ.has(problem)) {
        error(problem, true);
        return;
      }
      invalidateView(panel, problem);
    } finally {
      if (panel.reading === reading) panel.reading = null;
      if (visible(panel) && panel.deliveredSessionId && panel.deliveredSessionId === panel.sessionId) {
        void readSession(panel);
      } else if (visible(panel) && (background || pendingTurn(panel))) {
        schedule(panel);
      }
    }
  }

  function selectSession(panel, id, explicit = false) {
    const chat = panel.chat;
    if (!chat) return;
    panel.epoch += 1;
    panel.deliveredSessionId = null;
    panel.sessionId = id || null;
    chat.lastSessionId = panel.sessionId;
    panel.resumePending = Boolean(id && id === chat.unverifiedResume);
    if (explicit && !id) {
      chat.resumeReference = null;
      chat.unverifiedResume = null;
    }
    panel.turns = [];
    panel.localTask = null;
    input.value = sessionDrafts(chat).get(panel.sessionId) || '';
    renderSelector(panel);
    paintLocalReceipt(panel);
    clearError();
    paint(panel);
    const activeTr = activeTrackerFor(panel);
    if (activeTr) {
      setRuntimeState({
        phase: activeTr.synthesizing ? 'verifying' : 'team',
        activeLabel: activeTr.synthesizing ? '核验汇总团队结论' : '团队协同中 · 待汇总',
        activeAgents: activeTr.lastDetail?.members?.length || 2,
        stepText: activeTr.lastDetail?.title || '多智能体协同推进中',
      });
    } else {
      setRuntimeState({ phase: 'idle', activeLabel: '空闲', activeAgents: 0, toolCount: 0, stepText: '' });
    }
    if (panel.engine !== 'agent_runtime' || panel.sessionId) {
      void readSession(panel);
    }
  }

  function renderSelector(panel) {
    const options = [new Option('新会话', '')];
    const listedIds = new Set();
    for (const session of panel.sessions) {
      options.push(new Option(session.title || '会话', session.id));
      listedIds.add(session.id);
    }
    // Locally started sessions remain selectable while the server list catches up.
    for (const [id, title] of panel.chat?.localSessions ?? []) {
      if (listedIds.has(id)) continue;
      options.push(new Option(title, id));
      listedIds.add(id);
    }
    if (panel.sessionId && !listedIds.has(panel.sessionId)) {
      options.push(new Option('当前会话', panel.sessionId));
    }
    selector.replaceChildren(...options);
    selector.value = panel.sessionId || '';
  }

  async function initialize(panel) {
    if (!visible(panel) || panel.initializing) return;
    panel.initializing = true;
    let chat = retainedChat;
    present(panel);
    clearError();
    try {
      const account = await window.prismAccount.current();
      if (!visible(panel)) return;
      if (!account) {
        clearBinding(chat, '登录 Prism 后即可使用主站小菱。');
        return;
      }
      const next = useBinding(account.id, account.scope);
      if (panel.chat && panel.chat !== next) resetConversation(panel);
      chat = next;
      panel.chat = chat;
      panel.draftProject = scope;
      window.prismAssistantRich?.onInitialize?.(panel, {
        reloadForSurface: () => {
          if (visible(panel) && panel.mode === 'main') {
            stopTeamPolling();
            panel.sessionId = null;
            panel.turns = [];
            panel.sessions = [];
            if (panel.chat) panel.chat.lastSessionId = null;
            clearError();
            void initialize(panel);
          }
        },
        startNewSession: () => {
          if (visible(panel) && panel.mode === 'main') {
            stopTeamPolling();
            selectSession(panel, null, true);
            input.focus({ preventScroll: true });
          }
        },
      });

      const surf = runtimeSurface();
      let rtRes = null;
      let rtErr = null;
      try {
        rtRes = await invokeRuntime(chat, 'list_conversations', { surface: surf });
      } catch (e) {
        rtErr = e;
      }

      if (!visible(panel) || chat !== retainedChat) return;

      if (rtRes && Array.isArray(rtRes.items)) {
        panel.engine = 'agent_runtime';
        panel.surface = surf;
        panel.sessions = rtRes.items
          .map((c) => ({
            id: c.session_id || c.conversation_key || c.id || '',
            title: c.title || '新对话',
            updated_at: c.last_seen_at || c.updated_at || '',
          }))
          .filter((s) => Boolean(s.id));
        for (const session of panel.sessions) chat.localSessions.delete(session.id);
        const prior = chat.lastSessionId;
        panel.sessionId = prior && (
          sessionDrafts(chat).has(prior)
          || chat.attempts.has(prior)
          || chat.localSessions.has(prior)
          || panel.sessions.some((s) => s.id === prior)
        ) ? prior : null;
        panel.resumePending = false;
        input.value = sessionDrafts(chat).get(panel.sessionId) || '';
        input.placeholder = '输入问题，Enter 发送（Shift+Enter 换行）';
        renderSelector(panel);
        paint(panel);
        if (panel.sessionId) await readSession(panel);
        setRuntimeState({ phase: 'idle', activeLabel: '空闲', activeAgents: 0, toolCount: 0, stepText: '' });
        if (surf === 'admin' && panel.sessionId) {
          void invokeRuntime(chat, 'pull_inbox', { surface: 'admin', session_id: panel.sessionId })
            .then((msgs) => {
              if (Array.isArray(msgs)) window.prismAssistantRich?.setUnreadAlerts?.(msgs.length);
            })
            .catch(() => {});
        }
        return;
      }

      if (rtErr) {
        if (AUTHORITY_LOST.has(rtErr)) throw rtErr;
        const rtMsg = typeof rtErr === 'string' ? rtErr : (rtErr?.message || '');
        if (!/unknown command|command .* not found/i.test(rtMsg)) {
          panel.engine = 'agent_runtime';
          panel.surface = surf;
          panel.sessions = [];
          panel.sessionId = null;
          panel.resumePending = false;
          input.value = sessionDrafts(chat).get(panel.sessionId) || '';
          input.placeholder = '输入问题，Enter 发送（Shift+Enter 换行）';
          renderSelector(panel);
          paint(panel);
          setRuntimeState({ phase: 'idle', activeLabel: '空闲', activeAgents: 0, toolCount: 0, stepText: '' });
          if (rtMsg) error(rtMsg, true);
          return;
        }
      }

      panel.engine = 'legacy';
      const data = await request(chat, 'list');
      if (!visible(panel) || chat !== retainedChat) return;
      panel.sessions = data.sessions;
      for (const session of panel.sessions) chat.localSessions.delete(session.id);
      if (!chat.resumeLoaded) {
        const saved = chat.resumeReference;
        if (!visible(panel) || chat !== retainedChat) return;
        chat.resumeLoaded = true;
        chat.resumeReference = saved;
        if (!chat.lastSessionId && saved) {
          chat.lastSessionId = saved;
          chat.unverifiedResume = saved;
        }
      }
      const prior = chat.lastSessionId;
      panel.sessionId = prior && (prior === chat.resumeReference || sessionDrafts(chat).has(prior)
        || chat.attempts.has(prior) || chat.localSessions.has(prior)
        || panel.sessions.some(session => session.id === prior)) ? prior : null;
      panel.resumePending = Boolean(panel.sessionId && panel.sessionId === chat.unverifiedResume);
      input.value = sessionDrafts(chat).get(panel.sessionId) || '';
      renderSelector(panel);
      paint(panel);
      await readSession(panel);
      schedule(panel);
    } catch (problem) {
      if (AUTHORITY_LOST.has(problem)) {
        clearBinding(chat, problem);
      } else if (visible(panel) && chat === retainedChat) {
        if (panel.engine === 'agent_runtime') {
          // Keep input active even if session list fetch temporarily failed
          renderSelector(panel);
          paint(panel);
          error(typeof problem === 'string' ? problem : '会话同步延迟，可直接开启新对话。', true);
        } else {
          invalidateView(panel, problem);
        }
      }
    } finally {
      panel.initializing = false;
      present(panel);
    }
  }

  function applyTurn(panel, result) {
    panel.epoch += 1;
    const position = panel.turns.findIndex(turn => turn.id === result.id);
    const previous = panel.turns[position];
    const blocked = window.PrismTurnState?.shouldBlockRunningUpdate?.(previous)
      ?? (previous?.status === 'cancelled' || (TERMINAL.has(previous?.status) && !previous.unconfirmed));
    if (blocked && result.status === 'running') return;
    const next = [...panel.turns];
    if (position < 0) next.push(result);
    else next[position] = result;
    reconcile(panel, next.slice(-24));
  }

  async function sendSteeringInterjection(panel, chat, sessionId, draftText) {
    if (!chat || !sessionId || !draftText) return;
    const surf = panel.surface || runtimeSurface();
    let tracker = chat.teamTrackers?.get(sessionId);
    if (!tracker || tracker.stopped) {
      const last = panel.turns?.[panel.turns.length - 1];
      scheduleTeamTracking(panel, chat, sessionId, last?.team?.team_id || null, surf);
      tracker = chat.teamTrackers?.get(sessionId);
    }
    const noteId = `steer-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const noteTime = new Date().toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const noteObj = {
      id: noteId,
      text: draftText,
      time: noteTime,
      status: (tracker.steeringInFlight || tracker.synthesizing) ? 'queued' : 'sending',
      ack: '',
    };
    tracker.steeringNotes.push(noteObj);
    mutateCoordinatingTurn(chat, sessionId, (turn) => ({
      ...turn,
      steering_notes: [...tracker.steeringNotes],
      thinking_log: mergeUniqueStrings(turn.thinking_log, [`↳ 用户实时插话 (${noteTime}): ${draftText}`]),
    }));

    const flushSteering = async (item) => {
      if (tracker.stopped || retainedChat !== chat) return;
      if (tracker.steeringInFlight || tracker.synthesizing) {
        tracker.pendingInterjections.push(item);
        return;
      }
      tracker.steeringInFlight = true;
      item.status = 'sending';
      mutateCoordinatingTurn(chat, sessionId, (turn) => ({ ...turn, steering_notes: [...tracker.steeringNotes] }));
      const kbFields = window.prismAssistantRich?.prepareSend?.(panel) || {};
      const sendOnce = async () => {
        const res = await invokeRuntime(chat, 'stream_run', {
          surface: tracker.surface,
          session_id: sessionId,
          text: item.text,
          steering_team_id: tracker.teamId ? String(tracker.teamId) : null,
          knowledge_scopes: kbFields.knowledge_scopes || [],
          enterprise_id: kbFields.enterprise_id || null,
          group_id: kbFields.group_id || null,
        });
        if (tracker.stopped || retainedChat !== chat) return;
        if (res?.deferred) {
          window.setTimeout(() => void sendOnce().catch(() => { item.status = 'failed'; }), Math.max(1500, (res.retry_after_seconds || 2) * 1000));
          return;
        }
        item.status = 'applied';
        item.ack = (res?.answer || res?.output_text || '已接收插话并同步调整团队方向').slice(0, 140);
        const newTid = res?.team_ids?.[0] || res?.primary_team?.team_id || null;
        if (newTid && String(newTid) !== String(tracker.teamId || '')) {
          tracker.teamId = String(newTid);
        }
        mutateCoordinatingTurn(chat, sessionId, (turn) => {
          const mergedHits = mergeKnowledgeHits(turn.knowledge_hits, res?.knowledge_hits);
          const mergedKbs = mergeBrowsedKbs(turn.browsed_kbs, res?.browsed_kbs, mergedHits);
          return {
            ...turn,
            steering_notes: [...tracker.steeringNotes],
            knowledge_hits: mergedHits.length ? mergedHits : turn.knowledge_hits,
            browsed_kbs: mergedKbs.length ? mergedKbs : turn.browsed_kbs,
            reasoning: mergeUniqueStrings(turn.reasoning, res?.reasoning),
            tool_calls: mergeToolCalls(turn.tool_calls, res?.tool_calls),
            thinking_log: mergeUniqueStrings(turn.thinking_log, [`✓ 插话方向已同步给团队：${item.ack}`]),
          };
        });
      };
      try {
        await sendOnce();
      } catch (err) {
        item.status = 'failed';
        item.ack = String(err?.message || err || '插话发送失败');
        mutateCoordinatingTurn(chat, sessionId, (turn) => ({ ...turn, steering_notes: [...tracker.steeringNotes] }));
      } finally {
        tracker.steeringInFlight = false;
        const nextItem = tracker.pendingInterjections.shift();
        if (nextItem && !tracker.stopped && retainedChat === chat) {
          void flushSteering(nextItem);
        } else if (visible(current) && current.chat === chat && current.sessionId === sessionId) {
          present(current);
        }
      }
    };
    await flushSteering(noteObj);
  }

  async function sendMessage(event) {
    event.preventDefault();
    const panel = current;
    if (visible(panel) && panel.mode === 'local') {
      await sendLocal(panel);
      return;
    }
    const chat = panel?.chat;
    if (!chat || !visible(panel) || panel.initializing || panel.resumePending) return;
    if (panel.engine === 'agent_runtime' && isCoordinating(panel)) {
      if (!eligible(input.value)) return;
      const steerText = input.value.trim();
      input.value = '';
      sessionDrafts(chat).delete(panel.sessionId);
      present(panel);
      await sendSteeringInterjection(panel, chat, panel.sessionId, steerText);
      return;
    }
    if (pendingTurn(panel)) return;
    let attempt = attemptFor(panel);
    if (attempt?.sending) return;
    if (!attempt) {
      if (!eligible(input.value)) return;
      const draftText = input.value.trim();
      if (window.prismAssistantRich?.interceptSend) {
        input.value = '';
        present(panel);
        const handled = await window.prismAssistantRich.interceptSend(panel, draftText);
        if (handled) {
          present(current);
          return;
        }
        input.value = draftText;
      }
      const isRt = panel.engine === 'agent_runtime';
      const sessionId = panel.sessionId || (isRt ? newRuntimeSessionId() : crypto.randomUUID());
      attempt = { sessionId, turnId: crypto.randomUUID(), text: draftText };
      if (!panel.sessionId) chat.localSessions.set(sessionId, Array.from(attempt.text).slice(0, 40).join(''));
      sessionDrafts(chat).delete(panel.sessionId);
      chat.attempts.set(sessionId, attempt);
      panel.sessionId = sessionId;
      chat.lastSessionId = sessionId;
      renderSelector(panel);
      input.value = '';
    }
    clearError();
    attempt.sending = true;

    if (panel.engine === 'agent_runtime') {
      const surf = panel.surface || runtimeSurface();
      const kbFields = window.prismAssistantRich?.prepareSend?.(panel) || {};
      const activeTiers = kbFields.knowledge_scopes || [];
      const startedAt = Date.now();
      const runningTurn = {
        id: attempt.turnId,
        user_text: attempt.text,
        answer: null,
        status: 'running',
        error: null,
        started_at: startedAt,
      };
      applyTurn(panel, runningTurn);
      setRuntimeState({
        phase: activeTiers.length ? 'knowledge' : 'thinking',
        activeLabel: activeTiers.length ? '检索知识库并推理思考' : '小菱正在推理思考…',
        activeTiers,
        toolCount: 0,
        activeAgents: 0,
        startedAt,
        stepText: '已发送至主站 Agent 运行时',
      });
      void invokeRuntime(chat, 'heartbeat', {
        surface: surf,
        session_id: attempt.sessionId,
        title: attempt.text.slice(0, 48),
      }).catch(() => {});

      present(panel);
      try {
        setRuntimeState({
          phase: 'thinking',
          activeLabel: '推理与自动协同中',
          activeTiers,
          stepText: '等待智能体与多工具响应…',
        });
        const onEvent = progressChannel(chat, attempt.sessionId);
        const res = await invokeRuntime(chat, 'stream_run', {
          surface: surf,
          session_id: attempt.sessionId,
          text: attempt.text,
          knowledge_scopes: activeTiers,
          enterprise_id: kbFields.enterprise_id || null,
          group_id: kbFields.group_id || null,
        }, onEvent);
        window.prismCache?.invalidate(`runtime:session:${surf}:${attempt.sessionId}`);
        chat.attempts.delete(attempt.sessionId);
        const view = current;
        if (!visible(view) || view.chat !== chat || view.sessionId !== attempt.sessionId) return;

        const teamList = Array.isArray(res?.teams?.items)
          ? res.teams.items
          : Array.isArray(res?.teams)
            ? res.teams
            : [];
        let primaryTeamId = res?.team_ids?.[0] || res?.primary_team?.team_id || teamList.find((t) => t?.team_id && !TEAM_TERMINAL.has(t.status))?.team_id || teamList[0]?.team_id || null;
        let rawAnswer = res?.answer || res?.output_text || (res?.approvals?.length ? '该操作需要你的批准后才能继续。' : '小菱已完成处理。');
        const looksProgressOnly = TEAM_PROGRESS_RE.test(rawAnswer);
        if (!primaryTeamId && looksProgressOnly) {
          const lt = await invokeRuntime(chat, 'list_teams', { surface: surf, session_id: attempt.sessionId }).catch(() => null);
          const ltArr = Array.isArray(lt?.items) ? lt.items : (Array.isArray(lt) ? lt : []);
          const found = ltArr.find((t) => t?.team_id && !TEAM_TERMINAL.has(t.status)) || ltArr[0];
          if (found?.team_id) primaryTeamId = found.team_id;
        }
        let initialTeamDetail = res?.primary_team || null;
        if (!initialTeamDetail && primaryTeamId) {
          initialTeamDetail = await invokeRuntime(chat, 'get_team', { team_id: String(primaryTeamId) })
            .catch(() => teamList[0] || null);
        }

        const isTeamDispatch = Boolean(
          (primaryTeamId && (!initialTeamDetail || !TEAM_TERMINAL.has(initialTeamDetail.status)))
          || looksProgressOnly,
        );
        const mergedHits = mergeKnowledgeHits(res?.knowledge_hits, []);
        const mergedKbs = mergeBrowsedKbs(res?.browsed_kbs, [], mergedHits);

        const nextTurn = {
          id: attempt.turnId,
          user_text: attempt.text,
          status: res?.status === 'failed'
            ? 'failed'
            : res?.status === 'cancelled'
              ? 'cancelled'
              : 'completed',
          answer: rawAnswer,
          progress_notice: isTeamDispatch ? rawAnswer : null,
          error: res?.status === 'failed' ? (res?.answer || '请求未完成') : null,
          run_id: res?.run_id || '',
          reasoning: res?.reasoning || [],
          tool_calls: res?.tool_calls || [],
          knowledge_hits: mergedHits.length ? mergedHits : null,
          browsed_kbs: mergedKbs.length ? mergedKbs : null,
          applied_scopes: res?.applied_scopes || null,
          approvals: res?.approvals || null,
          team_ids: res?.team_ids || [],
          team: initialTeamDetail || undefined,
          team_pending_synthesis: isTeamDispatch,
          started_at: startedAt,
          completed_at: isTeamDispatch ? null : Date.now(),
        };
        rememberRuntimeTurnSnapshot(chat, attempt.sessionId, nextTurn);
        applyTurn(view, nextTurn);

        if (Array.isArray(res?.browser_actions) && res.browser_actions.length && window.prismVirtualCursor) {
          for (const act of res.browser_actions.slice(0, 3)) {
            if (act?.label) void window.prismVirtualCursor.moveToAndClick(act.label, { stepLabel: act.label });
          }
        }

        if (isTeamDispatch) {
          setRuntimeState({
            phase: 'team',
            activeLabel: '团队协同执行中 · 待汇总',
            activeTiers,
            toolCount: nextTurn.tool_calls.length,
            activeAgents: initialTeamDetail?.members?.length || 2,
            browsedKbs: nextTurn.browsed_kbs || undefined,
            stepText: primaryTeamId ? `团队 #${primaryTeamId} 并行推进中，随时可插话调整方向` : '多智能体团队协同推进中，完成后自动核验汇总',
          });
          scheduleTeamTracking(view, chat, attempt.sessionId, primaryTeamId, surf);
        } else if (primaryTeamId) {
          const cnt = initialTeamDetail?.counts || {};
          setRuntimeState({
            phase: 'completed',
            activeLabel: '协同完成',
            activeTiers,
            toolCount: nextTurn.tool_calls.length,
            activeAgents: 0,
            browsedKbs: nextTurn.browsed_kbs || undefined,
            stepText: `已完成 ${cnt.completed || initialTeamDetail?.members?.length || 1} 项子任务`,
          });
        } else if (nextTurn.status !== 'failed' && window.prismAssistantRich?.shouldAutoLaunchTeam?.(attempt.text)) {
          setRuntimeState({
            phase: 'team',
            activeLabel: '自动拉起专项子 Agent 团队',
            activeTiers,
            toolCount: nextTurn.tool_calls.length + 1,
            activeAgents: 3,
            stepText: '自动调度常驻专家与临时子 Agent 协同…',
          });
          void window.prismAssistantRich.autoAssistWithTeam?.(view, nextTurn, attempt.text)
            .then((enriched) => {
              if (enriched && visible(current) && current.chat === chat && current.sessionId === attempt.sessionId) {
                applyTurn(current, enriched);
                if (enriched.team?.team_id && !TEAM_TERMINAL.has(enriched.team.status)) {
                  setRuntimeState({
                    phase: 'team',
                    activeLabel: '团队协同执行中 · 待汇总',
                    activeTiers,
                    toolCount: (enriched.tool_calls || []).length,
                    activeAgents: enriched.team?.members?.length || 2,
                    stepText: `团队 #${enriched.team.team_id} 并行推进中`,
                  });
                  scheduleTeamTracking(current, chat, attempt.sessionId, enriched.team.team_id, surf);
                } else {
                  setRuntimeState({
                    phase: 'completed',
                    activeLabel: '协同完成',
                    activeTiers,
                    toolCount: (enriched.tool_calls || []).length,
                    activeAgents: 0,
                    browsedKbs: enriched.browsed_kbs || undefined,
                    stepText: `自动团队已联合分析 (${enriched.team?.members?.length || 0} 位成员)`,
                  });
                }
              }
            })
            .catch(() => {
              setRuntimeState({ phase: 'completed', activeLabel: '空闲', activeAgents: 0 });
            });
        } else {
          setRuntimeState({
            phase: nextTurn.status === 'failed' ? 'failed' : 'completed',
            activeLabel: nextTurn.status === 'failed' ? '执行异常' : '回答完成',
            activeTiers,
            toolCount: nextTurn.tool_calls.length,
            activeAgents: 0,
            browsedKbs: nextTurn.browsed_kbs || undefined,
            stepText: '',
          });
        }
      } catch (problem) {
        chat.attempts.delete(attempt.sessionId);
        if (AUTHORITY_LOST.has(problem)) {
          clearBinding(chat, problem);
        } else if (visible(current) && current.chat === chat) {
          const raw = typeof problem === 'string' ? problem : (problem?.message || '小菱连接主站失败，请重试。');
          const parsed = window.PrismStreamErrors?.parseStreamError?.(raw) || { kind: 'other', message: raw };
          const kind = parsed.kind;
          const errMsg = kind === 'version' ? '客户端版本过低，请从下载页更新后重试。' : parsed.message;
          if (kind === 'network' || kind === 'timeout') {
            // 只有结构化的网络/超时错误才进入恢复；普通业务失败不再被“连接”文案误判。
            applyTurn(current, {
              id: attempt.turnId,
              user_text: attempt.text,
              answer: '连接中断，正在从服务端恢复本次运行…',
              status: 'running',
              error: null,
            });
            setRuntimeState({ phase: 'thinking', activeLabel: '连接中断，正在恢复', activeAgents: 0, stepText: '正在对账服务端已保存的运行结果' });
            const delays = [2500, 5000, 10000];
            let attemptIndex = 0;
            const recoverOnce = () => {
              if (attemptIndex >= delays.length) {
                if (visible(current) && current.chat === chat) {
                  applyTurn(current, {
                    id: attempt.turnId,
                    user_text: attempt.text,
                    answer: '连接中断，未能确认服务端结果。请点击“刷新会话”对账，或稍后重新发送。',
                    status: 'completed',
                    unconfirmed: true,
                    error: null,
                  });
                  setRuntimeState({ phase: 'failed', activeLabel: '未能确认结果', activeAgents: 0, stepText: '恢复重试已用尽，可手动刷新' });
                }
                return;
              }
              const delay = delays[attemptIndex++];
              window.setTimeout(async () => {
                if (!visible(current) || current.chat !== chat || current.sessionId !== attempt.sessionId) return;
                await readSession(current, true);
                const turns = current.turns || [];
                const recovered = [...turns].reverse().find((turn) => turn.id === attempt.turnId || turn.user_text === attempt.text);
                const stillRecovering = !recovered || recovered.status === 'running' || /正在从服务端恢复/.test(recovered.answer || '');
                if (stillRecovering) recoverOnce();
              }, delay);
            };
            recoverOnce();
          } else {
            applyTurn(current, {
              id: attempt.turnId,
              user_text: attempt.text,
              answer: null,
              status: 'failed',
              error: errMsg,
            });
            setRuntimeState({ phase: 'failed', activeLabel: kind === 'auth' ? '登录失效' : '执行失败', activeAgents: 0, stepText: errMsg });
            error(errMsg);
          }
        }
      } finally {
        attempt.sending = false;
        const view = current;
        if (visible(view) && view.chat === chat) {
          present(view);
          if (!input.disabled) input.focus({ preventScroll: true });
        }
      }
      return;
    }

    present(panel);
    schedule(panel);
    try {
      const result = await request(chat, 'send', { session_id: attempt.sessionId, turn_id: attempt.turnId, text: attempt.text });
      if (result.id !== attempt.turnId) throw '会话回执不匹配。';
      if (chat.attempts.get(attempt.sessionId) === attempt && TERMINAL.has(result.status)) chat.attempts.delete(attempt.sessionId);
      const view = current;
      if (visible(view) && view.chat === chat && view.sessionId === attempt.sessionId) {
        applyTurn(view, result);
        verifyDeliveredSession(view, attempt.sessionId, result);
      }
    } catch (problem) {
      if (AUTHORITY_LOST.has(problem)) {
        clearBinding(chat, problem);
      } else if (visible(current) && current.chat === chat && attemptFor(current) === attempt) {
        error(problem);
        void readSession(current);
      }
    } finally {
      attempt.sending = false;
      const view = current;
      if (visible(view) && view.chat === chat) {
        present(view);
        schedule(view);
      }
    }
  }

  async function cancelMessage() {
    const panel = current;
    const chat = panel?.chat;
    const turn = panel && pendingTurn(panel);
    if (!chat || !turn || chat.stopping.has(turn.id)) return;
    const sessionId = panel.sessionId;
    chat.stopping.add(turn.id);
    clearError();
    present(panel);
    try {
      if (panel.engine === 'agent_runtime') {
        stopTeamPolling(chat, sessionId);
        const surf = panel.surface || runtimeSurface();
        if (turn.run_id) {
          await invokeRuntime(chat, 'cancel_run', {
            surface: surf,
            session_id: sessionId,
            run_id: turn.run_id,
          }).catch(() => null);
        }
        chat.attempts.delete(sessionId);
        window.prismCache?.invalidate(`runtime:session:${surf}:${sessionId}`);
        applyTurn(current, { ...turn, status: 'cancelled' });
        setRuntimeState({ phase: 'idle', activeLabel: '已停止', activeAgents: 0, stepText: '' });
        return;
      }
      const result = await request(chat, 'cancel', { session_id: sessionId, turn_id: turn.id });
      if (result.id !== turn.id) throw '会话回执不匹配。';
      if (chat.attempts.get(sessionId)?.turnId === turn.id && TERMINAL.has(result.status)) chat.attempts.delete(sessionId);
      if (visible(current) && current.chat === chat && current.sessionId === sessionId) {
        applyTurn(current, result);
        verifyDeliveredSession(current, sessionId, result);
      }
    } catch (problem) {
      if (AUTHORITY_LOST.has(problem)) {
        clearBinding(chat, problem);
      } else if (visible(current) && current.chat === chat && current.sessionId === sessionId) {
        error('停止未确认，请重试。');
      }
    } finally {
      chat.stopping.delete(turn.id);
      if (visible(current) && current.chat === chat) {
        present(current);
        schedule(current);
      }
    }
  }

  function paintLocalReceipt(panel) {
    if (!visible(panel)) return;
    const task = panel.localTask;
    workReceipt.hidden = !task;
    openReport.hidden = !task?.report;
    byId('assistant-work-status').textContent = task?.status || '';
    localReview.disabled = !activeFile || pending || Boolean(localTask);
    localModel.disabled = !activeFile || pending || reviewBusy;
    editCurrent.disabled = !activeEditable || pending;
  }

  function syncWorkspace() {
    if (!memberPanel()) return;
    if (current.mode === 'main' && current.chat && current.draftProject !== scope) {
      current.draftProject = scope;
      input.value = sessionDrafts(current.chat).get(current.sessionId) || '';
      present(current);
    }
    if (current.mode === 'local') {
      if (current.binding?.project !== scope || current.binding?.snapshot !== startupView) {
        newLocalBinding(current);
        if (pending && current.binding?.project) current.binding.readAfterReady = true;
      } else if (!pending && current.binding?.readAfterReady) {
        current.binding.readAfterReady = false;
        void readLocal(current);
      }
      paint(current);
    }
    const task = current.localTask;
    if (task && (task.target.scope !== scope || task.target.relative !== activeFile || task.target.expected !== activeContents)) {
      current.localTask = null;
    }
    byId('assistant-file').textContent = activeFile || '选择要审查的文件';
    paintLocalReceipt(current);
  }

  function syncViewButtons() {
    const open = !surface.hidden;
    launcher.setAttribute('aria-expanded', String(open));
    launcher.setAttribute('aria-pressed', String(open));
    source?.setAttribute('aria-pressed', String(!open));
  }

  function focusAssistant() {
    if (current?.mode === 'guest') {
      guestInput.focus({preventScroll:true});
      return;
    }
    const fallback = closeAssistant.getClientRects().length ? closeAssistant : launcher;
    (input.disabled ? fallback : input).focus({ preventScroll: true });
  }

  function activateMode(mode, opener, task = null) {
    window.clearTimeout(timer);
    const accountScope = window.prismAccount.scope();
    if (!accountScope) mode = 'guest';
    const panel = { opener, mode, accountScope, model: localModelName, localTask: task, turns: [], sessions: [], epoch: 0 };
    resetGuest();
    guestHelp.hidden = mode !== 'guest';
    memberChat.hidden = mode === 'guest';
    current = panel;
    input.value = '';
    messages.replaceChildren();
    selector.replaceChildren(new Option('新会话', ''));
    clearError();
    if (mode === 'guest') {
      showPublicTopics();
      input.disabled = send.disabled = true;
      selector.replaceChildren();
      workActions.hidden = true;
      workToggle.setAttribute('aria-expanded', 'false');
      workReceipt.hidden = true;
      for (const id of ['assistant-file', 'assistant-work-status', 'assistant-source-file', 'assistant-source-receipt']) byId(id).textContent = '';
      return;
    }
    if (mode === 'local') newLocalBinding(panel);
    else void initialize(panel);
    syncWorkspace();
  }

  function openAssistant(opener, cached = false) {
    if (modalOpen()) return;
    if (!surface.hidden) {
      if (cached && current.mode !== 'local') activateMode('local', opener, current.localTask);
      focusAssistant();
      return;
    }
    workActions.hidden = true;
    workToggle.setAttribute('aria-expanded', 'false');
    surface.hidden = false;
    syncViewButtons();
    activateMode(cached ? 'local' : preferredMode, opener);
    focusAssistant();
  }

  function canClearLocal(panel) {
    return panel?.binding?.project && ownsLocal(panel, panel.binding)
      && panel.binding.ready && !pending && !panel.binding.busy && !pendingTurn(panel) && Boolean(panel.turns.length);
  }

  function configureModelField() {
    modelField.hidden = modelInput.disabled = !modeLocal.checked;
    modelInput.required = modeLocal.checked;
    modeClear.hidden = !modeLocal.checked || !canClearLocal(current);
  }

  function modeNotice(text) {
    modeFeedback.textContent = text;
    modeFeedback.hidden = !text;
  }

  function showModeSettings(focus = modeLocal) {
    modeSettings.hidden = false;
    clearConfirm.hidden = true;
    configureModelField();
    focus.focus({ preventScroll: true });
  }

  async function clearLocal() {
    const panel = current;
    if (!modeDialog.open || clearConfirm.hidden || !canClearLocal(panel)) return;
    const binding = panel.binding;
    binding.busy = 'clear';
    clearSubmit.disabled = clearCancel.disabled = true;
    modeNotice('');
    try {
      const data = await invoke('workspace_local_assistant', { expectedScope: binding.accountScope, request: { action: 'clear' } });
      if (!ownsLocal(panel, binding)) return;
      const turns = localTurns(data?.turns);
      if (!turns || turns.length) throw '无法核对本机对话回执。';
      panel.turns = turns;
      binding.attempt = null;
      localDrafts.delete(binding.project);
      input.value = '';
      clearError();
      modeNotice('本机对话已清空。');
      showModeSettings();
    } catch (problem) {
      if (ownsLocal(panel, binding)) modeNotice(typeof problem === 'string' ? problem : '暂时无法清空本机对话。');
    } finally {
      if (ownsLocal(panel, binding)) {
        binding.busy = '';
        clearSubmit.disabled = clearCancel.disabled = false;
        paint(panel);
      }
    }
  }

  modeClear.addEventListener('click', () => {
    if (!canClearLocal(current)) return;
    modeSettings.hidden = true;
    clearConfirm.hidden = false;
    modeNotice('');
    clearCancel.focus({ preventScroll: true });
  });
  clearCancel.addEventListener('click', () => {
    modeNotice('');
    showModeSettings(modeClear);
  });
  clearSubmit.addEventListener('click', () => void clearLocal());
  modeDialog.addEventListener('cancel', event => {
    if (clearConfirm.hidden) return;
    event.preventDefault();
    if (!clearCancel.disabled) clearCancel.click();
  });
  modeDialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    const stops = [...modeDialog.querySelectorAll('input, button')].filter(control =>
      !control.disabled && control.getClientRects().length && (control.type !== 'radio' || control.checked));
    if (!stops.length) {
      event.preventDefault();
      return;
    }
    const index = stops.indexOf(document.activeElement);
    if (index >= 0 && (event.shiftKey ? index > 0 : index < stops.length - 1)) return;
    event.preventDefault();
    (event.shiftKey ? stops.at(-1) : stops[0]).focus({ preventScroll: true });
  });

  modeButton.addEventListener('click', () => {
    if (!memberPanel() || modalOpen()) return;
    modeMain.checked = current.mode === 'main';
    modeLocal.checked = !modeMain.checked;
    modelInput.setCustomValidity('');
    modelInput.value = current.model || localModelName;
    modeNotice('');
    clearCancel.disabled = clearSubmit.disabled = false;
    modeSettings.hidden = false;
    clearConfirm.hidden = true;
    configureModelField();
    modeDialog.showModal();
  });
  modeMain.addEventListener('change', configureModelField);
  modeLocal.addEventListener('change', configureModelField);
  modelInput.addEventListener('input', () => modelInput.setCustomValidity(''));
  byId('assistant-mode-cancel').addEventListener('click', () => modeDialog.close());
  modeDialog.addEventListener('close', () => {
    if (visible(current)) modeButton.focus({ preventScroll: true });
  });
  modeForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!memberPanel() || !modeDialog.open || !modeForm.reportValidity()) return;
    const model = modelInput.value.trim();
    if (modeLocal.checked && !validLocalModel(model)) {
      modelInput.setCustomValidity('请输入有效的模型名称。');
      modelInput.reportValidity();
      return;
    }
    preferredMode = modeLocal.checked ? 'local' : 'main';
    if (modeLocal.checked) localModelName = model;
    if (current.mode !== preferredMode || (preferredMode === 'local' && current.model !== model)) {
      activateMode(preferredMode, current.opener, current.localTask);
    }
    modeDialog.close();
  });

  sourceOptions.addEventListener('click', () => {
    if (!visible(current) || current.mode !== 'local' || sourceOptions.disabled || modalOpen()) return;
    const selected = selectedSource();
    byId('assistant-source-file').textContent = selected?.relative || current.binding.attachment?.relative || '';
    sourceExplain.disabled = !selected;
    sourcePropose.disabled = !selected || !activeEditable;
    sourceRemove.hidden = !current.binding.attachment;
    sourceDialog.showModal();
  });
  function chooseSourceOperation(operation) {
    const binding = current?.binding;
    if (!sourceDialog.open || !binding?.project || !ownsLocal(current, binding)) return;
    const selected = selectedSource();
    if (operation && (!selected || (operation === 'propose' && !activeEditable))) return;
    binding.attachment = operation ? { ...selected, operation } : null;
    sourceDialog.close();
    present(current);
  }
  sourceExplain.addEventListener('click', () => chooseSourceOperation('explain'));
  sourcePropose.addEventListener('click', () => chooseSourceOperation('propose'));
  sourceRemove.addEventListener('click', () => chooseSourceOperation(null));
  byId('assistant-source-close').addEventListener('click', () => sourceDialog.close());
  sourceDialog.addEventListener('close', () => {
    if (visible(current) && current.mode === 'local') focusWorkspaceControl(sourceOptions);
  });

  workToggle.addEventListener('click', () => {
    workActions.hidden = !workActions.hidden;
    workToggle.setAttribute('aria-expanded', String(!workActions.hidden));
  });

  syncViewButtons();
  launcher.addEventListener('click', () => {
    if (!surface.hidden && !modalOpen()) dismissAssistant(launcher);
    else openAssistant(launcher);
  });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'j') {
      if (modalOpen()) return;
      event.preventDefault();
      if (!surface.hidden) dismissAssistant(launcher);
      else openAssistant(document.activeElement || launcher);
    }
  });
  checkpointConversation.addEventListener('click', () => {
    if (!checkpointConversation.hidden) openAssistant(checkpointConversation, true);
  });
  source?.addEventListener('click', () => {
    if (!visible(current) || modalOpen()) return;
    dismissAssistant(source);
  });
  window.addEventListener('prism:workspace-updated', syncWorkspace);
  window.addEventListener('prism:account-changed', () => {
    localTask = null;
    if (current) current.localTask = null;
    invalidateCheckpointConversation();
    localAuthority += 1;
    localDrafts = new WeakMap();
    if (!window.prismAccount.scope()) {
      preferredMode = 'main';
      localModelName = modelInput.value = '';
    }
    clearBinding(retainedChat, '');
    if (!visible(current)) return;
    const keepFocus = surface.contains(document.activeElement);
    if (modeDialog.open) modeDialog.close();
    if (sourceDialog.open) sourceDialog.close();
    activateMode(current.mode === 'local' ? 'local' : 'main', current.opener);
    if (keepFocus && !modalOpen()) focusAssistant();
  });
  openChat.addEventListener('click', () => {
    fileActionsDialog.close();
    openAssistant(fileActions);
  });
  localReview.addEventListener('click', async () => {
    const panel = current;
    if (!memberPanel() || modalOpen() || !activeFile || pending || localTask) return;
    const target = { scope, relative: activeFile, expected: activeContents };
    const task = { target, status: '正在审查本地文件…' };
    panel.localTask = localTask = task;
    paintLocalReceipt(panel);
    try {
      const report = await invoke('workspace_review_file', { relative: target.relative, expected: target.expected });
      if (panel.localTask === task && scope === target.scope && activeFile === target.relative && activeContents === target.expected) {
        task.report = report;
        task.status = '审查完成 · ' + report.findings.length + ' 项发现';
      }
    } catch (problem) {
      task.status = typeof problem === 'string' ? problem : '本地审查未完成。';
    } finally {
      if (localTask === task) localTask = null;
      paintLocalReceipt(current);
    }
  });
  openReport.addEventListener('click', () => {
    const report = current?.localTask?.report;
    if (!report || modalOpen()) return;
    void showReview(openReport, async () => ({ reports: [report], unreadable: 0 }), '正在读取本地记录…');
  });
  editCurrent.addEventListener('click', () => {
    if (memberPanel() && !modalOpen()) void window.openPrismEdit(editCurrent);
  });
  localModel.addEventListener('click', () => {
    if (memberPanel() && !modalOpen()) window.dispatchEvent(new CustomEvent('prism:model-review', { detail: localModel }));
  });
  history.addEventListener('click', () => {
    if (memberPanel() && !modalOpen()) void showReview(history, () => invoke('workspace_review_history'), '正在读取本地记录…');
  });
  activity.addEventListener('click', () => {
    if (memberPanel() && !modalOpen()) window.dispatchEvent(new CustomEvent('prism:open-activity', { detail: activity }));
  });
  closeAssistant.addEventListener('click', () => dismissAssistant());
  surface.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229 || modalOpen()) return;
    event.preventDefault();
    event.stopPropagation();
    dismissAssistant();
  });

  function dismissAssistant(opener = current?.opener) {
    if (surface.hidden) return;
    surface.hidden = true;
    window.clearTimeout(timer);
    syncViewButtons();
    current = null;
    resetGuest();
    if (!modalOpen()) focusWorkspaceControl(opener);
    input.value = '';
    messages.replaceChildren();
    selector.replaceChildren();
    setStatus('');
    clearError();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) window.clearTimeout(timer);
    else if (current) schedule(current);
  });
  selector.addEventListener('change', () => {
    if (current && !selector.disabled) selectSession(current, selector.value, true);
  });
  reload.addEventListener('click', () => {
    if (!memberPanel()) return;
    if (current.mode === 'local') {
      void readLocal(current);
      return;
    }
    if (current.chat && current.sessionId) void readSession(current);
    else void initialize(current);
  });
  input.addEventListener('input', () => {
    if (visible(current) && current.mode === 'local') {
      const binding = current.binding;
      if (binding?.project && ownsLocal(current, binding) && !input.disabled) {
        if (input.value) localDrafts.set(binding.project, input.value);
        else localDrafts.delete(binding.project);
      }
      present(current);
      return;
    }
    if (!current?.chat || input.disabled) return;
    const drafts = sessionDrafts(current.chat);
    if (input.value) drafts.set(current.sessionId, input.value);
    else drafts.delete(current.sessionId);
    present(current);
  });
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      if (!send.disabled) byId('assistant-chat-compose').requestSubmit(send);
    }
  });
  byId('assistant-chat-compose').addEventListener('submit', sendMessage);
  stop.addEventListener('click', cancelMessage);
  discard.addEventListener('click', () => {
    const attempt = current && attemptFor(current);
    if (!attempt || attempt.sending || pendingTurn(current)) return;
    current.chat.attempts.delete(attempt.sessionId);
    clearError();
    present(current);
    void readSession(current);
  });

  window.addEventListener('prism:reload-session', () => {
    if (current) void readSession(current, true);
  });

  document.addEventListener('visibilitychange', () => {
    const hasPending = (current?.turns || []).some((turn) => turn.unconfirmed || turn.status === 'running');
    // readSession 的 fromBg 守卫还会挡住发送中的 attempt；这里再限制只处理未确认/运行中的回合。
    if (!document.hidden && current && hasPending) void readSession(current, true);
  });
})();
