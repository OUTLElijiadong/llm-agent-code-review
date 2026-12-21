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
  const sentHistory = [];
  let historyIdx = -1;
  let draftBeforeHistory = '';
  const DRAFT_KEY_PREFIX = 'prism:assistant:draft::';

  function persistDraft(sessionKey, value) {
    try {
      const key = `${DRAFT_KEY_PREFIX}${sessionKey || 'default'}`;
      if (value) localStorage.setItem(key, value);
      else localStorage.removeItem(key);
    } catch { /* ignore */ }
  }
  function loadPersistedDraft(sessionKey) {
    try {
      return localStorage.getItem(`${DRAFT_KEY_PREFIX}${sessionKey || 'default'}`) || '';
    } catch {
      return '';
    }
  }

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

  function progressChannel(chat, sessionId, attempt) {
    const Channel = window.__TAURI__?.core?.Channel;
    if (!Channel) return null;
    const channel = new Channel();
    channel.onmessage = (payload) => {
      if (payload?.phase === 'created' && payload.run_id && attempt) {
        attempt.runId = payload.run_id;
        if (visible(current) && current.chat === chat && current.sessionId === sessionId) {
          const turn = current.turns.find(item => item.id === attempt.turnId);
          if (turn) turn.run_id = attempt.runId;
        }
        const intent = chat.stopRequests.get(sessionId);
        if (intent?.turn.id === attempt.turnId) {
          intent.turn.run_id = attempt.runId;
          void confirmStop(chat, intent);
        }
        return;
      }
      if (chat.stopRequests.has(sessionId) || attempt?.stopped) return;
      if (!payload || !visible(current) || current.chat !== chat || current.sessionId !== sessionId) return;
      const phase = String(payload.phase || '');
      const rawText = typeof payload.text === 'string' ? payload.text : '';
      const stepLabel = rawText.trim().slice(0, 120);
      if (phase === 'answering') {
        if (rawText && attempt) {
          attempt.streamText = (attempt.streamText || '') + rawText;
          const turn = current.turns.find(item => item.id === attempt.turnId);
          if (turn && turn.status === 'running') {
            turn.stream_answer = attempt.streamText;
            if (!attempt.streamPaintTimer) {
              attempt.streamPaintTimer = window.setTimeout(() => {
                attempt.streamPaintTimer = 0;
                if (visible(current) && current.chat === chat && current.sessionId === sessionId) {
                  paint(current);
                }
              }, 65);
            }
          }
        }
        setRuntimeState({
          phase: 'thinking',
          activeLabel: '正在输出回答',
          stepText: stepLabel ? stepLabel.slice(-48) : '',
        });
      } else if (phase === 'reasoning' || phase === 'thinking') {
        setRuntimeState({ phase: 'thinking', activeLabel: '正在处理回答', stepText: stepLabel });
      } else if (phase === 'tool') {
        setRuntimeState({
          phase: 'tooling',
          activeLabel: '正在处理工具请求',
          stepText: stepLabel ? `调用工具：${stepLabel}` : '',
        });
      } else if (phase === 'progress') {
        setRuntimeState({
          phase: 'thinking',
          activeLabel: stepLabel || '请求处理中',
          stepText: stepLabel,
        });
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

  function mergeToolCalls(a, b) {
    const out = [];
    const byKey = new Map();
    for (const item of [...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])]) {
      if (!item || typeof item !== 'object') continue;
      const name = typeof item.name === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(item.name) ? item.name : 'tool';
      const callId = typeof item.call_id === 'string' ? item.call_id : '';
      const projection = {call_id:callId, name, status:typeof item.status === 'string' ? item.status : ''};
      if (item.denial_recovery && typeof item.denial_recovery === 'object') {
        projection.denial_recovery = item.denial_recovery;
      }
      if (item.summary) projection.summary = item.summary;
      if (item.error) projection.error = item.error;
      const key = callId ? `id:${callId}` : `nm:${name}`;
      if (byKey.has(key)) {
        const idx = byKey.get(key);
        out[idx] = projection;
      } else {
        byKey.set(key, out.length);
        out.push(projection);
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
        stopRequests: new Map(),
        cancelledRuns: new Set(),
        localSessions: new Map(),
        teamTrackers: new Map(),
        runtimeSnapshots: new Map(),
        teamDetails: new Map(),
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
    const intent = panel.chat?.stopRequests.get(panel.sessionId);
    const waiting = panel.turns.find(turn => turn.status === 'waiting_input');
    const approval = panel.turns.find(turn => turn.status === 'waiting_approval');
    stop.disabled = Boolean(intent || panel.answering);
    stop.textContent = intent ? '正在停止…' : coordinating ? '停止团队' : '停止回答';
    if (waiting || approval) {
      stop.hidden = false;
      discard.hidden = true;
      const free = Boolean(waiting && waiting.pending_input?.allow_free_text !== false);
      input.disabled = !free || !connected || Boolean(intent || panel.answering);
      input.placeholder = waiting ? (free ? '回答当前问题…' : '请在问题下选择一项') : '请先处理本轮审批';
      send.disabled = input.disabled || !eligible(input.value);
      send.textContent = waiting ? '提交回答' : '发送';
      setStatus(intent ? '正在核对停止结果…' : waiting ? '等待你补充信息' : '等待你审批');
      return;
    }
    if (coordinating) {
      input.disabled = !connected || panel.resumePending;
      input.placeholder = '团队协同中，可随时插话调整工作方向（Enter 发送）…';
      discard.hidden = true;
      stop.hidden = false;
      input.disabled ||= Boolean(intent || panel.steering);
      send.disabled = input.disabled || panel.resumePending || !eligible(input.value);
      send.textContent = '插话调整';
      const tracker = activeTrackerFor(panel);
      setStatus(tracker?.haltRequested ? '已请求停止，正在核对结果' : '团队协同中，可补充未开始任务的审查要求');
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
    setStatus(intent ? '正在核对停止结果…' : panel.initializing ? '正在读取会话…' : active?.sending && !running ? '正在发送…' : '');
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
        const streamingText = turn.status === 'running' && typeof turn.stream_answer === 'string' && turn.stream_answer ? turn.stream_answer : '';
        reply.className = turn.status === 'completed'
          ? 'assistant-chat-answer'
          : (streamingText ? 'assistant-chat-answer is-streaming' : 'status');
        if (turn.status === 'running') reply.setAttribute('role', 'status');
        reply.textContent = {
          completed: turn.answer || '没有文字结果',
          failed: turn.error || '本轮回答未完成',
          not_submitted: turn.error || '本次审查尚未提交。',
          cancelled: '已停止',
          running: streamingText || '小菱正在回答…',
          unconfirmed: '运行状态待核对。',
          waiting_input: turn.pending_input?.question || '请补充信息后继续',
          waiting_approval: turn.answer || '该操作需要你的确认后才能继续。',
        }[turn.status] || '';
        item.append(reply);
        if (turn.status === 'waiting_input') {
          for (const option of turn.pending_input?.options || []) {
            const value = typeof option === 'string' ? option : option?.value;
            if (!value) continue;
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = option?.label || value;
            button.addEventListener('click', () => void answerPending(panel, turn, value));
            item.append(button);
          }
        }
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
    syncRuntimeStateFromTurns(panel);
  }

  // 重新读取服务端状态后，顶部状态也要跟着最新一轮走；否则团队失败留下的
  // 「团队未完成」会一直挂在已完成/等待补充的最新会话上。
  function syncRuntimeStateFromTurns(panel) {
    if (activeTrackerFor(panel)) return;
    const last = panel.turns?.[panel.turns.length - 1];
    if (!last) {
      setRuntimeState({ phase: 'idle', activeLabel: '空闲', activeAgents: 0, toolCount: 0, stepText: '' });
      return;
    }
    if (last.status === 'waiting_input') {
      setRuntimeState({ phase: 'idle', activeLabel: '等待补充信息', activeAgents: 0, stepText: '' });
    } else if (last.status === 'waiting_approval') {
      setRuntimeState({ phase: 'idle', activeLabel: '等待审批', activeAgents: 0, stepText: '' });
    } else if (last.status === 'running') {
      setRuntimeState({ phase: 'thinking', activeLabel: '运行进行中', activeAgents: 0, stepText: '' });
    } else if (last.status === 'failed') {
      setRuntimeState({ phase: 'failed', activeLabel: '运行未完成', activeAgents: 0, stepText: last.error || '' });
    } else if (last.status === 'cancelled') {
      setRuntimeState({ phase: 'idle', activeLabel: '已停止', activeAgents: 0, stepText: '' });
    } else if (last.status === 'not_submitted') {
      setRuntimeState({ phase: 'failed', activeLabel: '尚未提交', activeAgents: 0, stepText: last.error || '' });
    } else if (last.status === 'unconfirmed') {
      setRuntimeState({ phase: 'idle', activeLabel: '运行状态待核对', activeAgents: 0, stepText: '' });
    } else {
      setRuntimeState({ phase: 'completed', activeLabel: '回答完成', activeAgents: 0, toolCount: last.tool_calls?.length || 0, stepText: '' });
    }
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

  function steeringNote(receipt) {
    const count = receipt?.affected_tasks;
    if (!receipt?.request_id || !receipt?.text || !Number.isInteger(count) || count < 0) return null;
    return {
      id: receipt.request_id, text: receipt.text, status: 'applied',
      ack: count ? `已记录，已附到 ${count} 项未开始的审查任务` : '已记录，当前没有未开始的任务',
    };
  }

  function recordedSteering(events, local = []) {
    const notes = new Map(local.map(note => [note.id, note]));
    for (const event of events || []) {
      if (event.event_type !== 'team.steering') continue;
      const note = steeringNote(event.detail);
      if (note) notes.set(note.id, note);
    }
    return [...notes.values()];
  }

  function runtimeFailure(error) {
    const notice = window.PrismStreamErrors.runtimeFailure(error);
    const raw = typeof error === 'string' ? error : String(error?.code || '') + ' ' + String(error?.message || '');
    if (/provider_unavailable|upstream_timeout|upstream (?:service unavailable|timed out)|模型供应商(?:不可用|超时)/i.test(raw)) {
      return '模型供应商暂时不可用，本次回答未完成。';
    }
    return notice;
  }
  const failedRuntimeStatus = status => ['failed','incomplete','max_rounds_exceeded'].includes(status);
  function displayRunStatus(status) {
    if (['created','queued','running','in_progress','processing','answering','approving'].includes(status)) return 'running';
    if (['completed','cancelled','waiting_approval','waiting_input'].includes(status)) return status;
    return failedRuntimeStatus(status) ? 'failed' : 'unconfirmed';
  }

  function mapRuntimeSessionToTurns(data, teams) {
    const msgs = Array.isArray(data?.messages) ? data.messages : [];
    const strip = (s) => window.prismAssistantRich?.stripGroundedPrefix?.(s) ?? String(s || '');
    const turns = [];
    for (const msg of msgs) {
      if (msg?.channel === 'analysis' || ['reasoning','thinking','draft'].includes(msg?.type)) continue;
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
          id: msg.run_id || `rt-turn-${turns.length + 1}`,
          run_id: msg.run_id || '',
          user_text: strip(rawUser),
          answer: null,
          status: 'completed',
          error: null,
          tool_calls: mergeToolCalls([], msg.tool_calls),
          knowledge_hits: Array.isArray(msg.knowledge_hits) ? msg.knowledge_hits : (Array.isArray(msg.citations) ? msg.citations : undefined),
        });
      } else if (msg?.role === 'assistant') {
        const txt = String(msg.content || msg.output_text || msg.answer || '');
        const ownerId = msg.owner_run_id || msg.run_id;
        const owner = ownerId && turns.find(turn => turn.run_id === ownerId);
        if (!turns.length || (ownerId && !owner)) {
          turns.push({
            id: ownerId || 'rt-turn-0',
            run_id: ownerId || '',
            user_text: '历史回复',
            answer: txt,
            status: 'completed',
            error: null,
              tool_calls: mergeToolCalls([], msg.tool_calls),
            knowledge_hits: Array.isArray(msg.knowledge_hits) ? msg.knowledge_hits : (Array.isArray(msg.citations) ? msg.citations : undefined),
          });
        } else {
          const last = owner || turns[turns.length - 1];
          if (last.answer && TEAM_PROGRESS_RE.test(last.answer) && txt && !TEAM_PROGRESS_RE.test(txt)) {
            last.progress_notice = last.answer;
            last.answer = txt;
            last.team_pending_synthesis = false;
          } else {
            last.answer = last.answer ? `${last.answer}\n\n${txt}` : txt;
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
    let lastTurn = turns.find(turn => turn.run_id && turn.run_id === data?.run?.run_id)
      || (turns.at(-1)?.run_id ? null : turns.at(-1));
    if (!lastTurn && data?.run?.run_id && failedRuntimeStatus(data.run.status)) {
      lastTurn = {id:data.run.run_id, run_id:data.run.run_id, user_text:'本次运行', answer:null};
      turns.push(lastTurn);
    }
    if (lastTurn && data?.run) {
      const r = data.run;
      lastTurn.run_id = r.run_id || '';
      if (displayRunStatus(r.status) === 'running') {
        lastTurn.status = 'running';
      } else if (r.status === 'waiting_approval' && data.pending) {
        lastTurn.status = 'waiting_approval';
        lastTurn.approvals = [data.pending];
        if (!lastTurn.answer) lastTurn.answer = '该操作需要你的确认后方可继续执行。';
      } else if (r.status === 'waiting_input' && data.pending) {
        lastTurn.status = 'waiting_input';
        lastTurn.pending_input = data.pending;
      } else if (failedRuntimeStatus(r.status)) {
        lastTurn.status = 'failed';
        lastTurn.error = runtimeFailure(r.error);
      } else if (r.status === 'cancelled') {
        lastTurn.status = 'cancelled';
      } else if (displayRunStatus(r.status) === 'unconfirmed') {
        lastTurn.status = 'unconfirmed';
      } else if (!lastTurn.answer && r.output_text) {
        lastTurn.answer = r.output_text;
      }
    }
    if (lastTurn && data?.run && lastTurn.status !== 'completed') lastTurn.answer = null;
    if (lastTurn && Array.isArray(data?.events) && data.events.length) {
      lastTurn.tool_calls = mergeToolCalls(lastTurn.tool_calls, data.events.filter(ev => ev?.tool_name || ev?.name && ev.event_type?.startsWith('tool.')).map((ev, i) => ({
        call_id: ev.call_id || ev.tool_call_id || `ev-${i}`,
        name: ev.tool_name || ev.name || 'tool',
        status: ev.status || (ev.event_type === 'tool.started' ? 'running' : ''),
      })));
    }
    const teamArr = Array.isArray(teams?.items) ? teams.items : (Array.isArray(teams) ? teams : []);
    for (const team of teamArr) {
      const owner = team.parent_run_id && turns.find(turn => turn.run_id === team.parent_run_id);
      if (!owner || owner.team) continue;
      Object.assign(owner, applyTeamReceipt(owner, team));
    }
    return turns;
  }

  // 服务端的团队「汇总已完成：…」只是对账说明，不是用户要的答案；
  // 顶层答复优先用成员给出的可读结论，找不到再回退到原汇总文本。
  const TEAM_META_ANSWER = /^(?:汇总已完成[：:]|已汇总\s*\d+\s*项成员结果|部分完成[：:]|团队结果未完整覆盖)/;

  function teamReadableAnswer(team, summaryText) {
    const raw = typeof summaryText === 'string' ? summaryText.trim() : '';
    if (raw && !TEAM_META_ANSWER.test(raw)) return raw;
    const texts = (Array.isArray(team?.tasks) ? team.tasks : [])
      .filter(task => task?.status === 'completed' && typeof task?.result?.summary === 'string')
      .map(task => task.result.summary.trim())
      .filter(text => text && !TEAM_META_ANSWER.test(text));
    for (const text of texts) {
      const suggested = text.match(/建议的最终可汇报版本[：:]\s*([\s\S]+)$/);
      if (suggested && suggested[1].trim()) return suggested[1].trim();
    }
    return texts[0] || raw;
  }

  function applyTeamReceipt(turn, team) {
    const final = team.summary?.final_result;
    const verifiedText = teamReadableAnswer(team, typeof final === 'string' ? final : final?.summary || final?.output_text || final?.answer);
    const settled = TEAM_TERMINAL.has(team.status);
    const result = {...turn, team, team_pending_synthesis:!settled,
      steering_notes:recordedSteering(team.events, turn.steering_notes)};
    if (!settled) {
      if (!['waiting_input','waiting_approval'].includes(turn.status)) result.status = 'running';
      return result;
    }
    if (team.status === 'cancelled') {
      result.status = 'cancelled';
      result.error = null;
    }
    else if (team.status !== 'completed') {
      result.status = 'failed';
      result.error = turn.error || runtimeFailure(team.error?.message || team.error?.detail || team.error?.reason || team.error);
      if (typeof verifiedText === 'string' && verifiedText.trim()) result.answer = verifiedText;
    } else if (typeof verifiedText === 'string' && verifiedText.trim()) {
      result.status = 'completed';
      result.answer = verifiedText;
    } else if (turn.team_pending_synthesis || !turn.answer || TEAM_PROGRESS_RE.test(turn.answer)) {
      result.status = 'completed';
      result.answer = '团队任务已结束。尚未收到汇总正文，可在团队卡查看各项结果。';
    }
    return result;
  }

  function mutateCoordinatingTurn(chat, sessionId, updater) {
    const snap = chat.runtimeSnapshots?.get(sessionId);
    const panelActive = current && current.chat === chat && current.sessionId === sessionId;
    const list = panelActive ? current.turns : (snap ? [snap] : []);
    if (!list.length) return;
    const tracker = chat.teamTrackers.get(sessionId);
    if (!tracker || tracker.stopped) return;
    const idx = list.findIndex(turn => (tracker.runId && turn.run_id === tracker.runId)
      || (tracker.teamId && String(turn.team?.team_id) === tracker.teamId));
    if (idx < 0 || list[idx].status === 'cancelled') return;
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

  function scheduleTeamTracking(panel, chat, sessionId, teamId, surface, ownerRunId = null) {
    const runId = ownerRunId || panel.turns.find(turn => teamId && String(turn.team?.team_id) === String(teamId))?.run_id;
    if (!chat || !sessionId || !runId || chat.cancelledRuns.has(runId) || chat.stopRequests.has(sessionId)) return;
    if (!chat.teamTrackers) chat.teamTrackers = new Map();
    const existing = chat.teamTrackers.get(sessionId);
    if (existing && !existing.stopped && existing.runId !== runId) {
      stopTeamPolling(chat, sessionId);
    }
    if (existing && !existing.stopped) {
      if (teamId && !existing.teamId) existing.teamId = String(teamId);
      return;
    }

    const tracker = {
      runId, teamId: teamId ? String(teamId) : null, surface:surface || runtimeSurface(),
      timer:0, stopped:false, steeringNotes:[],
    };
    chat.teamTrackers.set(sessionId, tracker);
    const currentTracker = () => !tracker.stopped && !tracker.haltRequested &&
      retainedChat === chat && chat.teamTrackers.get(sessionId) === tracker;
    const poll = async () => {
      if (!currentTracker()) return;
      try {
        if (!tracker.teamId) {
          const list = await invokeRuntime(chat, 'list_teams', {surface:tracker.surface, session_id:sessionId});
          const owned = list?.items?.find(team => team.parent_run_id === runId && team.team_id);
          if (owned) tracker.teamId = String(owned.team_id);
        }
        const team = tracker.teamId && await invokeRuntime(chat, 'get_team', {team_id:tracker.teamId});
        if (!currentTracker()) return;
        if (team && String(team.team_id) === tracker.teamId && team.parent_run_id === tracker.runId) {
          tracker.lastDetail = team;
          tracker.steeringNotes = recordedSteering(team.events, tracker.steeringNotes);
          mutateCoordinatingTurn(chat, sessionId, turn => applyTeamReceipt(turn, team));
          const settled = TEAM_TERMINAL.has(team.status);
          if (settled) stopTeamPolling(chat, sessionId);
          if (visible(current) && current.chat === chat && current.sessionId === sessionId) {
            const counts = team.counts || {};
            setRuntimeState({
              phase: settled ? (['completed','cancelled'].includes(team.status) ? 'idle' : 'failed') : 'team',
              activeLabel: ({completed:'团队任务已结束', cancelled:'团队已停止', failed:'团队未完成',
                blocked:'团队受阻', expired:'团队已过期', queued:'团队已排队', verifying:'团队核验中'})[team.status] || '团队协作中',
              activeAgents: Number(counts.running || 0),
              stepText: settled ? '' : `已完成 ${counts.completed || 0}/${counts.total || team.tasks?.length || 0} 项`,
            });
            present(current);
          }
        }
      } catch {
        if (currentTracker() && visible(current) && current.sessionId === sessionId && current.chat === chat) {
          setStatus('暂时无法读取团队进度，正在重新核对。');
        }
      }
      if (currentTracker()) tracker.timer = window.setTimeout(poll, POLL_MS);
    };
    tracker.timer = window.setTimeout(poll, 900);
  }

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
          const listed = Array.isArray(teams?.items) ? teams.items : [];
          const owners = new Set((data?.messages || []).map(message => message.run_id).filter(Boolean));
          const details = await Promise.all(listed.filter(team => owners.has(team.parent_run_id)).map(async team => {
            const key = String(team.team_id);
            const previous = chat.teamDetails.get(key);
            const version = team.updated_at || team.update_time;
            if (version && previous?.version === version) return previous.detail;
            const detail = await invokeRuntime(chat, 'get_team', {team_id:key}).catch(() => null);
            if (detail?.parent_run_id !== team.parent_run_id || String(detail?.team_id) !== key) return team;
            chat.teamDetails.set(key, {version, detail});
            return detail;
          }));
          if (!visible(panel) || chat !== retainedChat || sessionId !== panel.sessionId) return;
          if (fromBg ? Boolean(attemptFor(panel)) : epoch !== panel.epoch) return;
          const turns = mapRuntimeSessionToTurns(data, details);
          const attempt = chat.attempts.get(sessionId);
          if (attempt?.sending) {
            const activeTurn = turns.find(turn => turn.run_id && [attempt.runId, attempt.expectedRunId].includes(turn.run_id));
            if (activeTurn) {
              attempt.runId = activeTurn.run_id;
              activeTurn.id = attempt.turnId;
            } else {
              turns.push({id:attempt.turnId, run_id:attempt.runId, user_text:attempt.text, status:'running'});
            }
          }
          const snap = chat.runtimeSnapshots?.get(sessionId);
          if (snap && turns.length) {
            const last = turns[turns.length - 1];
            if (last.run_id && last.run_id === snap.run_id) {
              const mergedHits = mergeKnowledgeHits(last.knowledge_hits, snap.knowledge_hits);
              turns[turns.length - 1] = {
                ...last,
                answer: last.answer || (last.status === 'completed' ? snap.answer : null),
                knowledge_hits: mergedHits.length ? mergedHits : null,
                browsed_kbs: mergeBrowsedKbs(last.browsed_kbs, snap.browsed_kbs, mergedHits),
                steering_notes: recordedSteering(last.team?.events, snap.steering_notes || last.steering_notes),
                team: last.team || snap.team,
                started_at: snap.started_at || last.started_at,
                completed_at: snap.completed_at || last.completed_at,
              };
            }
          }
          const owner = turns.find(turn => turn.team_pending_synthesis && turn.team?.team_id && !chat.cancelledRuns.has(turn.run_id));
          if (owner) scheduleTeamTracking(panel, chat, sessionId, owner.team.team_id, surf, owner.run_id);
          for (const turn of turns) {
            if (chat.cancelledRuns.has(turn.run_id)) {
              turn.status = 'cancelled';
              turn.team_pending_synthesis = false;
            }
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
        phase: 'team',
        activeLabel: '团队协同中',
        activeAgents: Number(activeTr.lastDetail?.counts?.running || 0),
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
    // 只有本地秒回/界面操作、没在服务端建过 run 的会话（重启后从 localStorage 恢复）
    for (const extra of (window.prismAssistantRich?.listSyntheticSessions?.() || [])) {
      if (!extra?.id || listedIds.has(extra.id)) continue;
      options.push(new Option(extra.title || '本地会话', extra.id));
      listedIds.add(extra.id);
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
        reloadSession: () => visible(panel) && readSession(panel),
        editFailedQuestion: turn => {
          if (!visible(panel) || !panel.turns.includes(turn) || !['failed','not_submitted'].includes(turn.status) || !turn.user_text) return;
          if (!input.value.trim()) input.value = turn.user_text;
          input.dispatchEvent(new Event('input', {bubbles:true}));
          input.focus();
        },
        submitTeamPlan: async ({text, source}) => {
          if (!visible(panel) || panel.engine !== 'agent_runtime' || panel.surface !== 'user' || !eligible(text) || input.disabled || panel.answering
            || isCoordinating(panel) || panel.turns.some(t => t.status === 'waiting_input')) {
            return {accepted:false, message:'当前会话暂时不能发起审查。'};
          }
          const draft = input.value;
          input.value = text;
          const receipt = await sendMessage({preventDefault() {}}, {source});
          if (visible(panel) && !input.value) {
            input.value = draft;
            present(panel);
          }
          return receipt || {accepted:false, message:'尚未取得有效的派发回执，请核对会话。'};
        },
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
            window.prismAssistantRich?.clearSyntheticTurns?.(panel.sessionId || null);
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
      if (visible(panel) && panel.reportQuestion) {
        appendReportQuestion(panel, panel.reportQuestion);
        panel.reportQuestion = null;
      }
      present(panel);
      // 打开小菱时输入框尚未就绪（初始化中 disabled），focusAssistant 会退到
      // 「收起小菱」；会话加载完成后若焦点还留在该按钮上，把它还给输入框。
      if (visible(panel) && document.activeElement === closeAssistant && !input.disabled && !modalOpen()) focusAssistant();
    }
  }

  function applyTurn(panel, result) {
    panel.epoch += 1;
    const position = panel.turns.findIndex(turn => turn.id === result.id || (result.run_id && result.run_id === turn.run_id));
    const previous = panel.turns[position];
    const blocked = window.PrismTurnState?.shouldBlockRunningUpdate?.(previous)
      ?? (previous?.status === 'cancelled' || (TERMINAL.has(previous?.status) && !previous.unconfirmed));
    if ((blocked && result.status === 'running') || previous?.status === 'cancelled'
        || (result.status !== 'cancelled' && panel.chat?.cancelledRuns.has(result.run_id))) return;
    const next = [...panel.turns];
    if (position < 0) next.push(result);
    else next[position] = result;
    reconcile(panel, next.slice(-24));
  }

  async function sendSteeringInterjection(panel, chat, sessionId, text) {
    const tracker = activeTrackerFor(panel);
    if (!tracker?.teamId || tracker.haltRequested || panel.steering || chat.stopRequests.has(sessionId)) return;
    const requestId = tracker.unsent?.text === text ? tracker.unsent.id : crypto.randomUUID();
    tracker.unsent = {id:requestId, text};
    panel.steering = true;
    present(panel);
    try {
      const receipt = await invokeRuntime(chat, 'steer_team', {
        team_id:tracker.teamId, surface:tracker.surface, session_id:sessionId, text, request_id:requestId,
      });
      if (String(receipt?.team_id) !== tracker.teamId || receipt?.request_id !== requestId || receipt?.status !== 'recorded') {
        throw '尚未取得该团队的插话回执。';
      }
      if (tracker.stopped || tracker.haltRequested) return;
      const note = steeringNote(receipt);
      if (!note) throw '插话回执内容不完整，请核对团队记录。';
      tracker.unsent = null;
      tracker.steeringNotes = recordedSteering([], [...(tracker.steeringNotes || []), note]);
      mutateCoordinatingTurn(chat, sessionId, turn => ({...turn, steering_notes:[...tracker.steeringNotes]}));
      sessionDrafts(chat).delete(sessionId);
      if (visible(panel) && panel.sessionId === sessionId && input.value.trim() === text) input.value = '';
    } catch (problem) {
      if (visible(panel) && panel.sessionId === sessionId) error(problem);
    } finally {
      panel.steering = false;
      if (visible(panel) && panel.sessionId === sessionId) present(panel);
    }
  }

  async function answerPending(panel, turn, answer) {
    if (!visible(panel) || !panel.turns.includes(turn) || turn.status !== 'waiting_input' || panel.answering || panel.chat.stopRequests.has(panel.sessionId)
        || !turn.pending_input?.call_id || !turn.run_id || !answer.trim()) return;
    const chat = panel.chat;
    const sessionId = panel.sessionId;
    panel.answering = true;
    present(panel);
    try {
      const receipt = await invokeRuntime(chat, 'answer_run', {
        surface:panel.surface, session_id:sessionId, run_id:turn.run_id, call_id:turn.pending_input.call_id, answer,
      });
      if (receipt?.run_id !== turn.run_id || !receipt.status) throw '补答尚未确认。';
      if (failedRuntimeStatus(receipt.status)) throw runtimeFailure(receipt.error);
      if (visible(panel) && panel.sessionId === sessionId) {
        input.value = '';
        sessionDrafts(chat).delete(sessionId);
        applyTurn(panel, {...turn, status:receipt.status, answer:receipt.answer, approvals:receipt.approvals, pending_input:receipt.pending_input});
        await readSession(panel);
      }
    } catch (problem) {
      if (visible(panel) && panel.sessionId === sessionId) error(problem, true);
    } finally {
      panel.answering = false;
      if (visible(panel) && panel.sessionId === sessionId) {
        present(panel);
        // answer_run 返回后服务端仍可能在收尾（团队汇总另有运行）。补一次延迟读取，
        // 避免界面停在「等待补充信息」，等用户手动点“重新读取服务端状态”。
        window.setTimeout(() => {
          if (visible(panel) && panel.sessionId === sessionId && panel.chat === chat) void readSession(panel, true);
        }, 1200);
      }
    }
  }

  async function sendMessage(event, teamPlan = false) {
    event.preventDefault();
    const panel = current;
    if (visible(panel) && panel.mode === 'local') {
      await sendLocal(panel);
      return;
    }
    const chat = panel?.chat;
    if (!chat || !visible(panel) || panel.initializing || panel.resumePending) return;
    const waiting = panel.turns.find(turn => turn.status === 'waiting_input');
    if (panel.engine === 'agent_runtime' && waiting) {
      if (waiting.pending_input?.allow_free_text !== false && eligible(input.value)) await answerPending(panel, waiting, input.value.trim());
      return;
    }
    if (panel.engine === 'agent_runtime' && isCoordinating(panel)) {
      if (eligible(input.value)) await sendSteeringInterjection(panel, chat, panel.sessionId, input.value.trim());
      return;
    }
    if (pendingTurn(panel)) return;
    let attempt = attemptFor(panel);
    if (attempt?.sending) return;
    if (!attempt) {
      if (!eligible(input.value)) return;
      const draftText = input.value.trim();
      if (!sentHistory.length || sentHistory[sentHistory.length - 1] !== draftText) {
        sentHistory.push(draftText);
        if (sentHistory.length > 30) sentHistory.shift();
      }
      historyIdx = -1;
      draftBeforeHistory = '';
      if (!teamPlan && window.prismAssistantRich?.interceptSend) {
        input.value = '';
        present(panel);
        const originalSession = panel.sessionId;
        const handled = await window.prismAssistantRich.interceptSend(panel, draftText);
        if (!visible(panel) || panel.sessionId !== originalSession) return;
        if (handled) {
          persistDraft(panel.sessionId, '');
          sessionDrafts(chat).delete(panel.sessionId);
          if (typeof handled === 'object' && handled.rewrittenPrompt) {
            input.value = input.maxLength > 0 ? handled.rewrittenPrompt.slice(0, input.maxLength) : handled.rewrittenPrompt;
          } else {
            input.value = '';
            present(current);
            // 切页/斜杠等“真实操作”会重建页面，浏览器常把焦点移到新页面的关闭按钮或标题；
            // 操作结束后把焦点还给小菱输入框（真机复核：否则要 Tab 数十次才能回去）。
            window.setTimeout(() => {
              if (visible(current) && !modalOpen() && !input.disabled) input.focus({ preventScroll: true });
            }, 0);
            // 斜杠/切页等合成回合也要让顶部状态跟最新一轮走；否则上一轮失败的
            // 「运行未完成」会一直挂在成功的 /help、/find 等回合上。
            syncRuntimeStateFromTurns(current);
            return;
          }
        } else {
          input.value = draftText;
        }
      }
      const effectiveText = input.value.trim() || draftText;
      const isRt = panel.engine === 'agent_runtime';
      const sessionId = panel.sessionId || (isRt ? newRuntimeSessionId() : crypto.randomUUID());
      const turnId = crypto.randomUUID();
      attempt = { sessionId, turnId, expectedRunId:`run_${turnId.replace(/-/g, '')}`, text:effectiveText };
      if (!panel.sessionId) chat.localSessions.set(sessionId, Array.from(attempt.text).slice(0, 40).join(''));
      sessionDrafts(chat).delete(panel.sessionId);
      persistDraft(panel.sessionId, '');
      persistDraft(sessionId, '');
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
        activeLabel: activeTiers.length ? '检索知识库并推理思考' : '请求处理中',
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
          activeLabel: '请求处理中',
          activeTiers,
          stepText: '等待智能体与多工具响应…',
        });
        const onEvent = progressChannel(chat, attempt.sessionId, attempt);
        const butlerPrefs = window.prismButler?.getBackendPrefs?.() || null;
        const res = await invokeRuntime(chat, 'stream_run', {
          surface: surf,
          session_id: attempt.sessionId,
          text: attempt.text,
          ...(teamPlan ? {static_review_plan:true} : {}),
          ...(teamPlan?.source ? {static_review_source:teamPlan.source} : {}),
          run_id: attempt.expectedRunId,
          knowledge_scopes: activeTiers,
          enterprise_id: kbFields.enterprise_id || null,
          group_id: kbFields.group_id || null,
          ...(butlerPrefs ? {butler_prefs: butlerPrefs} : {}),
        }, onEvent);
        if (res?.run_id) attempt.runId = res.run_id;
        const intent = chat.stopRequests.get(attempt.sessionId);
        if (intent?.turn.id === attempt.turnId && attempt.runId) {
          intent.turn.run_id = attempt.runId;
          await confirmStop(chat, intent);
        }
        if (attempt.stopped || chat.cancelledRuns.has(attempt.runId)) return;
        window.prismCache?.invalidate(`runtime:session:${surf}:${attempt.sessionId}`);
        chat.attempts.delete(attempt.sessionId);
        const view = current;
        if (!visible(view) || view.chat !== chat || view.sessionId !== attempt.sessionId) return;

        const teamList = Array.isArray(res?.teams?.items)
          ? res.teams.items
          : Array.isArray(res?.teams)
            ? res.teams
            : [];
        const belongs = team => Boolean(res?.run_id && team?.team_id && team.parent_run_id === res.run_id);
        let initialTeamDetail = [res?.primary_team, ...teamList].find(belongs);
        const rawAnswer = res?.answer || res?.output_text || (res?.approvals?.length ? '该操作需要你的批准后才能继续。' : '');
        const looksProgressOnly = TEAM_PROGRESS_RE.test(rawAnswer);
        if (!initialTeamDetail && (looksProgressOnly || res?.team_ids?.length || teamPlan)) {
          const listed = await invokeRuntime(chat, 'list_teams', {surface:surf, session_id:attempt.sessionId}).catch(() => null);
          initialTeamDetail = (listed?.items || []).find(belongs);
        }
        const primaryTeamId = initialTeamDetail?.team_id;
        if (primaryTeamId && !Array.isArray(initialTeamDetail.members)) {
          const detail = await invokeRuntime(chat, 'get_team', {team_id:String(primaryTeamId)}).catch(() => null);
          if (belongs(detail)) initialTeamDetail = detail;
        }
        if (!visible(view) || view.chat !== chat || view.sessionId !== attempt.sessionId || chat.cancelledRuns.has(res?.run_id)) return;
        const isTeamDispatch = Boolean(primaryTeamId && !TEAM_TERMINAL.has(initialTeamDetail.status));
        const mergedHits = mergeKnowledgeHits(res?.knowledge_hits, []);
        const mergedKbs = mergeBrowsedKbs(res?.browsed_kbs, [], mergedHits);

        const nextTurn = {
          id: attempt.turnId,
          user_text: attempt.text,
          status: isTeamDispatch ? 'running' : displayRunStatus(res?.status),
          pending_input: res?.pending_input,
          answer: !isTeamDispatch && res?.status === 'completed' ? rawAnswer : null,
          error: failedRuntimeStatus(res?.status) ? runtimeFailure(res.error) : null,
          run_id: res?.run_id || '',
          tool_calls: mergeToolCalls([], res?.tool_calls),
          knowledge_hits: mergedHits.length ? mergedHits : null,
          browsed_kbs: mergedKbs.length ? mergedKbs : null,
          applied_scopes: res?.applied_scopes || null,
          approvals: res?.approvals || null,
          team_ids: primaryTeamId ? [primaryTeamId] : [],
          team: initialTeamDetail || undefined,
          team_pending_synthesis: isTeamDispatch,
          started_at: startedAt,
          completed_at: isTeamDispatch ? null : Date.now(),
        };
        if (initialTeamDetail && TEAM_TERMINAL.has(initialTeamDetail.status)) {
          Object.assign(nextTurn, applyTeamReceipt(nextTurn, initialTeamDetail));
        }
        rememberRuntimeTurnSnapshot(chat, attempt.sessionId, nextTurn);
        applyTurn(view, nextTurn);

        if (nextTurn.status === 'completed' && typeof nextTurn.answer === 'string' && nextTurn.answer.trim()) {
          const inlineId = chat.pendingInlineRequestId || '';
          chat.pendingInlineRequestId = '';
          window.dispatchEvent(new CustomEvent('prism:assistant-turn-completed', {
            detail: {
              turnId: nextTurn.id,
              runId: nextTurn.run_id || '',
              answer: nextTurn.answer,
              userText: nextTurn.user_text || '',
              inlineRequestId: inlineId,
            },
          }));
        }

        if (Array.isArray(res?.browser_actions) && res.browser_actions.length && window.prismVirtualCursor) {
          if (typeof window.prismVirtualCursor.executePlan === 'function') {
            void window.prismVirtualCursor.executePlan(res.browser_actions.slice(0, 6));
          } else {
            for (const act of res.browser_actions.slice(0, 3)) {
              if (act?.label) void window.prismVirtualCursor.moveToAndClick(act.label, { stepLabel: act.label });
            }
          }
        }

        if (isTeamDispatch) {
          setRuntimeState({
            phase: 'team',
            activeLabel: '团队协同执行中 · 待汇总',
            activeTiers,
            toolCount: nextTurn.tool_calls.length,
            activeAgents: Number(initialTeamDetail?.counts?.running || 0),
            browsedKbs: nextTurn.browsed_kbs || undefined,
            stepText: primaryTeamId ? `团队 #${primaryTeamId} 并行推进中，随时可插话调整方向` : '多智能体团队协同推进中，完成后自动核验汇总',
          });
          scheduleTeamTracking(view, chat, attempt.sessionId, primaryTeamId, surf, res.run_id);
        } else if (nextTurn.status === 'cancelled' || initialTeamDetail?.status === 'cancelled') {
          setRuntimeState({phase:'idle', activeLabel:'已停止', activeAgents:0, stepText:''});
        } else if (primaryTeamId && initialTeamDetail?.status === 'completed') {
          const cnt = initialTeamDetail?.counts || {};
          setRuntimeState({
            phase: 'completed',
            activeLabel: initialTeamDetail.summary?.partial ? '团队部分完成' : '协作已完成',
            activeTiers,
            toolCount: nextTurn.tool_calls.length,
            activeAgents: 0,
            browsedKbs: nextTurn.browsed_kbs || undefined,
            stepText: Number.isInteger(cnt.completed) ? `已完成 ${cnt.completed} 项子任务` : '团队已结束',
          });
        } else if (nextTurn.status === 'running' || nextTurn.status === 'unconfirmed') {
          setRuntimeState({phase:nextTurn.status === 'running' ? 'thinking' : 'idle',
            activeLabel:nextTurn.status === 'running' ? '运行进行中' : '运行状态待核对', stepText:''});
        } else if (nextTurn.status === 'waiting_input' || nextTurn.status === 'waiting_approval') {
          setRuntimeState({phase:'idle', activeLabel:nextTurn.status === 'waiting_input' ? '等待补充信息' : '等待审批', activeAgents:0, stepText:''});
        } else {
          setRuntimeState({
            phase: nextTurn.status === 'failed' ? 'failed' : 'completed',
            activeLabel: nextTurn.status === 'failed' ? '运行未完成' : '回答完成',
            activeTiers,
            toolCount: nextTurn.tool_calls.length,
            activeAgents: 0,
            browsedKbs: nextTurn.browsed_kbs || undefined,
            stepText: nextTurn.error || '',
          });
        }
        if (teamPlan) return {
          accepted:Boolean(primaryTeamId && nextTurn.status !== 'failed'),
          message:nextTurn.error || (primaryTeamId ? '' : '尚未取得有效的派发回执，请核对会话。'),
        };
        return true;
      } catch (problem) {
        if (attempt.stopped || chat.cancelledRuns.has(attempt.runId)) return;
        const intent = chat.stopRequests.get(attempt.sessionId);
        const raw = typeof problem === 'string' ? problem : (problem?.message || '小菱连接主站失败，请重试。');
        const parsed = window.PrismStreamErrors.parseStreamError(raw);
        if (parsed.kind === 'not_submitted') {
          if (chat.attempts.get(attempt.sessionId) === attempt) chat.attempts.delete(attempt.sessionId);
          if (intent?.turn.id === attempt.turnId) chat.stopRequests.delete(attempt.sessionId);
          const message = window.PrismStreamErrors.registrationNotice(parsed.message);
          if (!teamPlan && !sessionDrafts(chat).has(attempt.sessionId)) sessionDrafts(chat).set(attempt.sessionId, attempt.text);
          if (visible(current) && current.chat === chat && current.sessionId === attempt.sessionId) {
            applyTurn(current, {id:attempt.turnId, user_text:attempt.text, status:'not_submitted',
              error:message, team_plan_draft:Boolean(teamPlan)});
            if (!teamPlan && !input.value) input.value = attempt.text;
            setRuntimeState({phase:'idle', activeLabel:'尚未提交', activeAgents:0, stepText:''});
          }
          if (teamPlan) return {accepted:false, message};
          return;
        }
        if (intent?.turn.id === attempt.turnId) {
          if (!intent.turn.run_id) void locateRunForStop(chat, intent, attempt);
          return;
        }
        chat.attempts.delete(attempt.sessionId);
        if (AUTHORITY_LOST.has(problem)) {
          clearBinding(chat, problem);
        } else if (visible(current) && current.chat === chat && current.sessionId === attempt.sessionId) {
          const kind = parsed.kind;
          const errMsg = kind === 'version' ? '客户端版本过低，请从下载页更新后重试。'
            : kind === 'auth' ? '登录已失效，请重新登录后再试。'
            : kind === 'other' ? runtimeFailure(parsed.message.replace(/^智能体服务拒绝 \(\d{3}\): /, '')) : parsed.message;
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
                if (visible(current) && current.chat === chat && current.sessionId === attempt.sessionId) {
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
                if (attempt.stopped || chat.cancelledRuns.has(attempt.runId) || !visible(current) || current.chat !== chat || current.sessionId !== attempt.sessionId) return;
                await readSession(current, true);
                if (!visible(current) || current.chat !== chat || current.sessionId !== attempt.sessionId) return;
                const turns = current.turns || [];
                const recovered = [...turns].reverse().find((turn) => turn.id === attempt.turnId || (attempt.runId ? turn.run_id === attempt.runId : turn.user_text === attempt.text));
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
            if (teamPlan) return {accepted:false, message:errMsg};
          }
        }
      } finally {
        if (attempt.streamPaintTimer) {
          window.clearTimeout(attempt.streamPaintTimer);
          attempt.streamPaintTimer = 0;
        }
        attempt.sending = false;
        const view = current;
        if (visible(view) && view.chat === chat && view.sessionId === attempt.sessionId) {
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

  async function locateRunForStop(chat, intent, attempt) {
    if (chat !== retainedChat || chat.stopRequests.get(intent.sessionId) !== intent || intent.confirming) return;
    try {
      const data = await invokeRuntime(chat, 'get_session', {surface:intent.surface, session_id:intent.sessionId});
      if (chat.stopRequests.get(intent.sessionId) !== intent || intent.confirming) return;
      if (data?.run?.run_id === attempt.expectedRunId) {
        intent.turn.run_id = attempt.runId = attempt.expectedRunId;
        await confirmStop(chat, intent);
        return;
      }
    } catch { /* The initial request may still be establishing its server run. */ }
    if (chat.stopRequests.get(intent.sessionId) !== intent || intent.confirming) return;
    intent.lookups = (intent.lookups || 0) + 1;
    if (intent.lookups >= 5 && !attempt.sending) {
      chat.stopRequests.delete(intent.sessionId);
      chat.attempts.delete(intent.sessionId);
      if (visible(current) && current.chat === chat && current.sessionId === intent.sessionId) {
        error('服务端尚未确认本次运行，停止结果未知。请重新读取会话。', true);
        present(current);
      }
      return;
    }
    window.setTimeout(() => void locateRunForStop(chat, intent, attempt), Math.min(5000, intent.lookups * 750));
  }

  async function confirmStop(chat, intent) {
    if (intent.confirming) return intent.confirming;
    if (!intent.turn.run_id && !intent.teamId) return;
    const {sessionId, turn, surface:surf, teamId} = intent;
    const show = () => visible(current) && current.chat === chat && current.sessionId === sessionId;
    intent.confirming = (async () => {
      try {
        // Both resources may be running independently. An unavailable parent must not prevent a team stop.
        const [parent, child] = await Promise.allSettled([
          turn.run_id ? invokeRuntime(chat, 'cancel_run', { surface:surf, session_id:sessionId, run_id:turn.run_id }) : null,
          teamId ? invokeRuntime(chat, 'cancel_team', { team_id:teamId }) : null,
        ]);
        const run = parent.status === 'fulfilled' ? parent.value : null;
        const team = child.status === 'fulfilled' ? child.value : null;
        if (teamId && (String(team?.team_id) !== teamId || team.status !== 'cancelled')) {
          throw '团队停止尚未确认，请重新读取会话后重试。';
        }
        if (team) turn.team = team;
        if (turn.run_id && (run?.run_id !== turn.run_id || !['cancelled', 'completed'].includes(run.status))) {
          throw team ? '团队已停止，主运行停止尚未确认，请重试。' : '停止尚未确认，请重试。';
        }
        if (run?.status === 'completed' && !team) throw '该运行已完成，请重新读取会话。';
        const attempt = chat.attempts.get(sessionId);
        if (attempt?.turnId === turn.id) attempt.stopped = true;
        if (turn.run_id) chat.cancelledRuns.add(turn.run_id);
        stopTeamPolling(chat, sessionId);
        chat.attempts.delete(sessionId);
        const stopped = {...turn, status:'cancelled', team_pending_synthesis:false, pending_input:null, approvals:[]};
        rememberRuntimeTurnSnapshot(chat, sessionId, stopped);
        window.prismCache?.invalidate(`runtime:session:${surf}:${sessionId}`);
        if (show()) {
          applyTurn(current, stopped);
          setRuntimeState({phase:'idle',activeLabel:'已停止',activeAgents:0,stepText:''});
        }
      } catch (problem) {
        if (show()) error(typeof problem === 'string' ? problem : '停止尚未确认，请重试。', true);
      } finally {
        chat.stopRequests.delete(sessionId);
        if (show()) present(current);
      }
    })();
    return intent.confirming;
  }

  async function cancelMessage() {
    const panel = current;
    const chat = panel?.chat;
    if (!chat) return;
    const sessionId = panel.sessionId;
    if (panel.engine === 'agent_runtime') {
      if (chat.stopRequests.has(sessionId)) return;
      const tracker = activeTrackerFor(panel);
      const turn = pendingTurn(panel) || panel.turns.find(item => ['waiting_input','waiting_approval'].includes(item.status))
        || panel.turns.find(item => tracker?.runId === item.run_id && tracker);
      if (!turn) return;
      const attempt = chat.attempts.get(sessionId);
      if (!turn.run_id && attempt?.runId) turn.run_id = attempt.runId;
      const intent = {turn, sessionId, surface:panel.surface || runtimeSurface(), teamId:tracker?.teamId || null};
      if (tracker) {
        tracker.haltRequested = true;
        window.clearTimeout(tracker.timer);
      }
      chat.stopRequests.set(sessionId, intent);
      clearError();
      present(panel);
      if (turn.run_id || intent.teamId) {
        await confirmStop(chat, intent);
      } else if (attempt?.expectedRunId) {
        void locateRunForStop(chat, intent, attempt);
      }
      return;
    }
    const turn = pendingTurn(panel);
    if (!turn || chat.stopping.has(turn.id)) return;
    chat.stopping.add(turn.id);
    clearError();
    present(panel);
    try {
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

  function appendReportQuestion(panel, payload) {
    if (!visible(panel) || panel.mode !== 'main' || !panel.chat) return;
    const opts = typeof payload === 'string' ? { text: payload } : (payload || {});
    const text = String(opts.text || '').trim();
    if (!text) return;
    const draft = opts.replaceDraft ? text : [input.value.trimEnd(), text].filter(Boolean).join('\n\n');
    if (!eligible(draft)) {
      error('输入草稿过长，无法追加该条发现（超过 4KB 限制）。');
      return;
    }
    if (opts.inlineRequestId) {
      panel.chat.pendingInlineRequestId = String(opts.inlineRequestId);
    }
    input.value = draft;
    sessionDrafts(panel.chat).set(panel.sessionId, draft);
    present(panel);
    if (!input.disabled) input.focus();
    if (opts.autoSubmit && !send.disabled && !pendingTurn(panel) && !attemptFor(panel)?.sending) {
      window.setTimeout(() => {
        if (visible(panel) && panel.mode === 'main' && !send.disabled) {
          composeForm?.requestSubmit(send);
        }
      }, 20);
    }
  }

  window.addEventListener('prism:open-report-question', event => {
    const text = String(event.detail?.text || '').trim();
    if (!window.prismAccount.scope() || !text) return;
    const payload = {
      text,
      autoSubmit: Boolean(event.detail?.autoSubmit),
      replaceDraft: Boolean(event.detail?.replaceDraft),
      inlineRequestId: String(event.detail?.inlineRequestId || ''),
    };
    openAssistant(launcher);
    if (!visible(current)) return;
    if (current.mode !== 'main') activateMode('main', launcher);
    if (current.initializing) current.reportQuestion = payload;
    else appendReportQuestion(current, payload);
  });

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
  modeMain.addEventListener('change', () => { modeNotice(''); configureModelField(); });
  modeLocal.addEventListener('change', () => { modeNotice(''); configureModelField(); });
  modelInput.addEventListener('input', () => { modelInput.setCustomValidity(''); modeNotice(''); });
  byId('assistant-mode-cancel').addEventListener('click', () => modeDialog.close());
  modeDialog.addEventListener('close', () => {
    if (visible(current)) modeButton.focus({ preventScroll: true });
  });
  modeForm.noValidate = true;
  modeForm.addEventListener('submit', event => {
    event.preventDefault();
    if (!memberPanel() || !modeDialog.open) return;
    const model = modelInput.value.trim();
    if (modeLocal.checked && !validLocalModel(model)) {
      const msg = '请输入有效的本机 Ollama 模型名称（例如 qwen2.5-coder:7b）。';
      modeNotice(msg);
      modelInput.setCustomValidity(msg);
      modelInput.reportValidity();
      modelInput.focus({ preventScroll: true });
      return;
    }
    modelInput.setCustomValidity('');
    modeNotice('');
    if (!modeForm.reportValidity()) return;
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
  let lastPlainEnterAt = 0;
  input.addEventListener('beforeinput', event => {
    if (event.inputType === 'insertLineBreak' && Date.now() - lastPlainEnterAt < 150) {
      event.preventDefault();
    }
  });
  input.addEventListener('input', () => {
    if (Date.now() - lastPlainEnterAt < 150 && input.value.endsWith('\n')) {
      input.value = input.value.replace(/\n+$/, '');
    }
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
    persistDraft(current.sessionId, input.value);
    present(current);
  });
  input.addEventListener('keydown', event => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowUp' && !event.shiftKey && !event.metaKey && !event.ctrlKey && sentHistory.length) {
      const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
      if (!input.value || atStart || historyIdx !== -1) {
        event.preventDefault();
        if (historyIdx === -1) {
          draftBeforeHistory = input.value;
          historyIdx = sentHistory.length - 1;
        } else if (historyIdx > 0) {
          historyIdx -= 1;
        }
        input.value = sentHistory[historyIdx] || '';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
    } else if (event.key === 'ArrowDown' && historyIdx !== -1 && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
      const atEnd = input.selectionStart === input.value.length;
      if (atEnd) {
        event.preventDefault();
        if (historyIdx < sentHistory.length - 1) {
          historyIdx += 1;
          input.value = sentHistory[historyIdx] || '';
        } else {
          historyIdx = -1;
          input.value = draftBeforeHistory;
        }
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return;
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      lastPlainEnterAt = Date.now();
      event.preventDefault();
      if (!send.disabled) byId('assistant-chat-compose').requestSubmit(send);
    }
  });
  input.addEventListener('focus', () => {
    if (current && !input.value && !input.disabled) {
      const savedDraft = loadPersistedDraft(current.sessionId);
      if (savedDraft) {
        input.value = savedDraft;
        present(current);
      }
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

  window.prismAssistantActions = Object.freeze({
    getTurns: () => (Array.isArray(current?.turns) ? current.turns.slice() : []),
    refreshSelector: () => { if (current) renderSelector(current); },
    stopStream: () => cancelMessage(),
    regenerateLast: () => {
      if (!current || !Array.isArray(current.turns) || pendingTurn(current) || input.disabled) return false;
      const last = [...current.turns].reverse().find((t) => t?.user_text && t.status !== 'running');
      if (!last?.user_text) return false;
      input.value = String(last.user_text).slice(0, input.maxLength);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      composeForm?.requestSubmit(send);
      return true;
    },
  });
})();
