'use strict';

(() => {
  const opener = byId('run-model-review');
  if (!opener) return;
  const modelDialog = document.createElement('dialog');
  modelDialog.id = 'desktop-model-dialog';
  modelDialog.setAttribute('aria-labelledby', 'desktop-model-title');
  modelDialog.innerHTML = `
    <form id="desktop-model-form" class="dialog-content">
      <h2 id="desktop-model-title">模型辅助</h2>
      <p id="desktop-model-target" class="path"></p>
      <label for="desktop-model-mode">模型</label>
      <select id="desktop-model-mode">
        <option value="main">主站模型</option>
        <option value="local">本机模型</option>
        <option value="third_party">第三方模型</option>
      </select>
      <div id="desktop-model-name-fields" class="dialog-content" hidden>
        <label for="desktop-model-name">模型名称</label>
        <input id="desktop-model-name" maxlength="128" autocomplete="off">
      </div>
      <div id="desktop-model-third-fields" class="dialog-content" hidden>
        <label for="desktop-model-endpoint">HTTPS 端点</label>
        <input id="desktop-model-endpoint" type="url" maxlength="512" autocomplete="off" placeholder="https://example.com/v1">
        <label for="desktop-model-key">本次使用的 API Key</label>
        <input id="desktop-model-key" type="password" maxlength="512" autocomplete="off" spellcheck="false">
      </div>
      <div class="dialog-actions">
        <button id="browse-desktop-shared" type="button" aria-expanded="false" aria-controls="desktop-shared-catalog">共享 Agent</button>
        <button id="load-desktop-shared" type="button">载入共享配置</button>
        <button id="clear-desktop-shared" type="button" hidden>移除共享配置</button>
      </div>
      <ul id="desktop-shared-catalog" class="activity-list" hidden></ul>
      <p id="desktop-shared-metadata" class="path" role="status" hidden></p>
      <p id="desktop-model-destination" class="path"></p>
      <p id="desktop-model-progress" class="status" role="status"></p>
      <button id="model-login" type="button" hidden>登录 Prism 账号</button>
      <p id="desktop-model-error" class="error" role="alert" hidden></p>
      <div class="dialog-actions">
        <button id="close-desktop-model" type="button">关闭</button>
        <button id="submit-desktop-model" type="submit">确认发送</button>
      </div>
    </form>`;
  document.body.append(modelDialog);

  const modeField = byId('desktop-model-mode');
  const modelField = byId('desktop-model-name');
  const endpointField = byId('desktop-model-endpoint');
  const keyField = byId('desktop-model-key');
  const submitButton = byId('submit-desktop-model');
  const closeButton = byId('close-desktop-model');
  const progress = byId('desktop-model-progress');
  const errorBox = byId('desktop-model-error');
  const destination = byId('desktop-model-destination');
  const loadSharedButton = byId('load-desktop-shared');
  const catalogButton = byId('browse-desktop-shared');
  const catalog = byId('desktop-shared-catalog');
  const clearSharedButton = byId('clear-desktop-shared');
  const sharedMetadata = byId('desktop-shared-metadata');
  const MAX_BYTES = 16 * 1024;
  let selected = null;
  let shared = null;
  let busy = false;
  let mainAttempt = null;
  let accountScope = null;
  let returnFocus = fileActions;

  function newRequestId() {
    if (window.crypto.randomUUID) return window.crypto.randomUUID();
    const bytes = window.crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  }

  function matches(left, right) {
    return Boolean(left && right && left.scope === right.scope && left.relative === right.relative
      && left.expected === right.expected);
  }

  function targetIsCurrent(target) {
    return Boolean(target && modelDialog.open && selected === target
      && scope === target.scope && activeFile === target.relative && activeContents === target.expected);
  }

  async function signedScope(target) {
    const identity = await window.prismAccount.current();
    if (!targetIsCurrent(target)) throw Error('所选文件已变化');
    if (!identity) {
      byId('model-login').hidden = false;
      throw '请先登录 Prism 账号。';
    }
    if (accountScope && accountScope !== identity.scope) throw '账号已切换，请重新打开模型辅助。';
    accountScope = identity.scope;
    return accountScope;
  }
  byId('model-login').addEventListener('click', () => {
    modelDialog.close();
    window.prismAccount.open(returnFocus, 'login');
  });
  window.addEventListener('prism:account-changed', () => {
    if (!accountScope && !selected) return;
    accountScope = null;
    mainAttempt = null;
    releaseShared();
    if (modelDialog.open) modelDialog.close();
    else updateMode();
  });

  function releaseShared() {
    if (!shared) return;
    const { selection } = shared;
    shared = null;
    // The native handle is also bound to the workspace, source and signed account.
    void invoke('workspace_clear_shared_agent', { selection }).catch(() => {});
  }

  function updateMode() {
    const which = modeField.value;
    const named = which !== 'main';
    const third = which === 'third_party';
    byId('desktop-model-name-fields').hidden = !named;
    byId('desktop-model-third-fields').hidden = !third;
    modelField.required = named;
    endpointField.required = third;
    keyField.required = third;
    if (!third) keyField.value = '';
    const hasPendingMain = matches(mainAttempt, selected);
    const checking = which === 'main' && hasPendingMain;
    const configuration = checking ? mainAttempt.shared : shared;
    catalogButton.hidden = loadSharedButton.hidden = hasPendingMain || Boolean(shared);
    catalogButton.disabled = busy;
    loadSharedButton.disabled = busy;
    clearSharedButton.hidden = !shared;
    clearSharedButton.disabled = busy;
    sharedMetadata.hidden = !configuration;
    if (configuration) {
      const { title, version_number: version, license, attribution } = configuration.metadata;
      sharedMetadata.textContent = [title, 'v' + version, license, attribution].filter(Boolean).join(' · ');
    } else {
      sharedMetadata.textContent = '';
    }
    if (which === 'main') {
      destination.textContent = checking
        ? '用原编号向主站核对；若未受理，会发送同一份正文。'
        : '将文件正文发送至棱镜主站，按账号权限计量。';
    } else if (which === 'local') {
      destination.textContent = '将文件正文交给本机 Ollama（127.0.0.1:11434）。';
    } else {
      let host = '你填写的 HTTPS 端点';
      try { host = new URL(endpointField.value).origin; } catch { /* show the destination once it is entered */ }
      destination.textContent = '将文件正文发送至 ' + host + '。API Key 仅用于本次。';
    }
    if (configuration) {
      destination.textContent += which === 'main' && !checking
        ? '主站同时应用该共享配置。'
        : checking ? '查询沿用原共享配置。' : '同时发送已公开的共享配置正文。';
    }
    submitButton.textContent = checking ? '确认查询或重试'
      : which === 'local' ? '确认本机检查' : '确认发送';
    submitButton.disabled = busy || !selected
      || new TextEncoder().encode(selected.expected).byteLength > MAX_BYTES;
  }

  function setBusy(value) {
    busy = value;
    for (const control of [modeField, modelField, endpointField, keyField, closeButton]) control.disabled = value;
    modelDialog.setAttribute('aria-busy', String(value));
    updateMode();
  }

  function showError(message) {
    progress.textContent = '';
    if (message.includes('重新登录')) byId('model-login').hidden = false;
    errorBox.textContent = message;
    errorBox.hidden = false;
  }

  function openModel(launcher) {
    if (!activeFile || pending || busy || modelDialog.open || reviewBusy) return;
    returnFocus = launcher;
    selected = { scope, relative: activeFile, expected: activeContents };
    if (mainAttempt && !matches(mainAttempt, selected)) mainAttempt = null;
    if (!mainAttempt) accountScope = null;
    modeField.value = 'main';
    modelField.value = '';
    endpointField.value = '';
    keyField.value = '';
    progress.textContent = '';
    errorBox.hidden = true;
    byId('model-login').hidden = true;
    byId('desktop-model-target').textContent = selected.relative;
    updateMode();
    if (fileActionsDialog.open) fileActionsDialog.close();
    modelDialog.showModal();
    modeField.focus();
    if (new TextEncoder().encode(selected.expected).byteLength > MAX_BYTES) {
      showError('模型辅助最多接收 16 KiB 文本。');
      submitButton.disabled = true;
    }
  }
  opener.addEventListener('click', () => openModel(fileActions));
  window.addEventListener('prism:model-review', event => openModel(event.detail));

  function closeCatalog() {
    catalog.replaceChildren();
    catalog.hidden = true;
    catalogButton.setAttribute('aria-expanded', 'false');
  }

  async function loadShared(reference) {
    if (busy || !targetIsCurrent(selected) || matches(mainAttempt, selected) || shared) return;
    const target = selected;
    errorBox.hidden = true;
    closeCatalog();
    progress.textContent = '正在核对公开版本…';
    setBusy(true);
    try {
      const humanScope = await signedScope(target);
      const loaded = await invoke('workspace_load_shared_agent', {
        accountScope: humanScope,
        relative: target.relative, expected: target.expected,
        ...(reference ? { reference } : {}),
      });
      if (!targetIsCurrent(target)) {
        if (loaded) void invoke('workspace_clear_shared_agent', { selection: loaded.selection }).catch(() => {});
        return;
      }
      shared = loaded;
      progress.textContent = '';
    } catch (failure) {
      if (targetIsCurrent(target)) {
        showError(typeof failure === 'string' ? failure : '无法载入共享配置。');
      }
    } finally {
      setBusy(false);
      if (targetIsCurrent(target)) (shared ? clearSharedButton : reference ? catalogButton : loadSharedButton).focus();
    }
  }
  loadSharedButton.addEventListener('click', () => void loadShared());

  async function catalogPage(cursor, trigger) {
    if (busy || !targetIsCurrent(selected) || matches(mainAttempt, selected) || shared) return;
    const target = selected;
    errorBox.hidden = true;
    progress.textContent = '正在读取共享 Agent…';
    setBusy(true);
    try {
      const humanScope = await signedScope(target);
      const page = await invoke('workspace_shared_catalog', {
        scope: humanScope, request: {action: 'list', source: 'exchange', cursor},
      });
      if (!targetIsCurrent(target)) return;
      if (trigger) trigger.remove();
      if (!cursor && !page.items.length) {
        progress.textContent = '暂无可用的共享 Agent。';
        return;
      }
      let first;
      for (const agent of page.items) {
        const item = document.createElement('li');
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.textContent = agent.title;
        const info = document.createElement('small');
        info.textContent = '版本 ' + agent.version + ' · ' + agent.license;
        item.append(choice, info);
        catalog.append(item);
        first ||= choice;
        choice.addEventListener('click', () => void loadShared({
          publication_id: agent.id, version_id: agent.version_id, content_sha256: agent.digest,
        }));
      }
      if (page.next) {
        const item = document.createElement('li');
        const more = document.createElement('button');
        more.type = 'button';
        more.textContent = '更多共享 Agent';
        more.addEventListener('click', () => void catalogPage(page.next, item));
        item.append(more);
        catalog.append(item);
      }
      progress.textContent = '';
      catalog.hidden = false;
      catalogButton.setAttribute('aria-expanded', 'true');
      (first || catalogButton).focus();
    } catch (error) {
      if (targetIsCurrent(target)) showError(typeof error === 'string' ? error : '无法连接主站读取共享 Agent。');
    } finally { setBusy(false); }
  }
  catalogButton.addEventListener('click', () => {
    if (busy) return;
    if (catalog.hidden) void catalogPage(null);
    else closeCatalog();
  });

  clearSharedButton.addEventListener('click', () => {
    if (busy) return;
    releaseShared();
    updateMode();
    loadSharedButton.focus();
  });

  modeField.addEventListener('change', updateMode);
  endpointField.addEventListener('input', updateMode);
  closeButton.addEventListener('click', () => { if (!busy) modelDialog.close(); });
  modelDialog.addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    const controls = [...modelDialog.querySelectorAll('input, select, button')]
      .filter(control => !control.disabled && control.offsetParent !== null);
    if (!controls.length) {
      event.preventDefault();
      return;
    }
    const first = controls[0];
    const last = controls.at(-1);
    if ((event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  });
  modelDialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  modelDialog.addEventListener('close', () => {
    keyField.value = '';
    releaseShared();
    selected = null;
    closeCatalog();
    if (!document.querySelector('dialog[open]')) focusWorkspaceControl(returnFocus);
  });

  byId('desktop-model-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !selected || !modelDialog.open || selected.scope !== scope || selected.relative !== activeFile
        || selected.expected !== activeContents) return;
    if (new TextEncoder().encode(selected.expected).byteLength > MAX_BYTES) {
      showError('模型辅助最多接收 16 KiB 文本。');
      return;
    }
    const target = selected;
    const which = modeField.value;
    const checking = which === 'main' && matches(mainAttempt, target);
    const requestId = checking ? mainAttempt.requestId : newRequestId();
    const configuration = checking ? mainAttempt.shared : shared;
    const mode = which === 'main' ? { mode: 'main' } : which === 'local' ? { mode: 'local', model: modelField.value.trim() }
      : { mode: 'third_party', endpoint: endpointField.value.trim(), model: modelField.value.trim(), api_key: keyField.value };
    keyField.value = '';
    shared = null;
    errorBox.hidden = true;
    progress.textContent = '正在等待模型回执…';
    setBusy(true);
    try {
      const humanScope = which === 'main' || configuration ? await signedScope(target) : null;
      if (checking && mainAttempt?.accountScope !== humanScope) throw '账号已切换，请重新确认审查。';
      if (which === 'main') mainAttempt = { ...target, requestId, shared: configuration, accountScope: humanScope };
      const { result, report } = await invoke('workspace_model_review', {
        relative: target.relative, expected: target.expected, requestId, mode, accountScope: humanScope,
        ...(configuration ? { sharedSelection: configuration.selection } : {}),
      });
      if (!targetIsCurrent(target)) return;
      if (result?.request_id !== requestId) throw new Error('unexpected receipt');
      if (result.status === 'succeeded' && report) {
        if (which === 'main') mainAttempt = null;
        setBusy(false);
        modelDialog.close();
        await showReview(returnFocus, async () => ({ reports: [report], unreadable: 0 }), '正在读取本地报告…');
        if (Number.isSafeInteger(result.actual_milli) && reviewDialog.open) {
          reviewMessage.textContent = '扣除 ' + (result.actual_milli / 1000).toLocaleString() + ' 积分';
        }
        return;
      }
      if (result.status === 'in_progress' || result.status === 'awaiting_reconciliation') {
        progress.textContent = result.status === 'in_progress'
          ? '正在处理，请用原编号查询。'
          : '结果待核对，请用原编号查询。';
      } else if (result.status === 'shared_configuration_unavailable') {
        mainAttempt = null;
        showError('该共享配置已下架或版本变化，请重新载入。');
      } else if (result.status === 'result_unavailable') {
        if (which === 'main') mainAttempt = null;
        const cost = Number.isSafeInteger(result.actual_milli) && result.actual_milli > 0
          ? '已扣除 ' + (result.actual_milli / 1000).toLocaleString() + ' 积分。' : '';
        showError('本次没有可读取的模型结果。' + cost);
      } else {
        throw new Error('unexpected receipt');
      }
    } catch (failure) {
      if (targetIsCurrent(target)) {
        showError(typeof failure === 'string' ? failure : '无法确认模型结果。');
      }
    } finally {
      if ('api_key' in mode) mode.api_key = '';
      setBusy(false);
    }
  });
})();
