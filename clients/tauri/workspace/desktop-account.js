(() => {
  'use strict';
  const byId = (id) => document.getElementById(id);
  const dialog = byId('desktop-account-dialog');
  const form = byId('desktop-account-form');
  const name = byId('desktop-account-name');
  const password = byId('desktop-account-password');
  const captcha = byId('desktop-account-captcha');
  const bitmap = byId('desktop-account-image');
  const submit = byId('desktop-account-submit');
  const swap = byId('desktop-account-switch');
  const close = byId('desktop-account-close');
  const message = byId('desktop-account-message');
  const deviceMemory = byId('desktop-account-device-memory');
  const deviceMemoryWrap = byId('desktop-account-device-wrap');
  const invoke = (request) => window.__TAURI__.core.invoke('workspace_account', {request});
  let identity = null;
  let cooldownUntil = 0;
  let cooldownTimer = 0;
  let version = 0;
  let turn = 0;
  let check = 0;
  let mode = 'login';
  let challenge = null;
  let pending = false;
  let captchaBusy = false;
  let opener = null;
  let expiryTimer;

  function sync(next) {
    const previous = identity?.scope;
    identity = next;
    window.clearTimeout(expiryTimer);
    if (next) expiryTimer = window.setTimeout(() => {
      void current().catch(() => {});
    }, Math.min((next.expires_in + 1) * 1000, 2147483647));
    if (previous !== next?.scope) {
      version++;
      if (previous && !next && dialog.open && mode === 'signed') {
        show('login'); note('账户登录已失效，请重新登录。');
      }
      window.dispatchEvent(new Event('prism:account-changed'));
    }
    void refreshDeviceMemory();
    return identity;
  }
  async function current() {
    const observed = version;
    const next = await invoke({action:'current'});
    return observed === version ? sync(next) : identity;
  }
  async function refreshDeviceMemory() {
    const isAdmin = identity?.role === 'admin' || identity?.role === 'super_admin';
    if (deviceMemoryWrap) deviceMemoryWrap.hidden = !identity || !isAdmin;
    if (!identity || !isAdmin) {
      deviceMemory.checked = false;
      deviceMemory.disabled = true;
      return;
    }
    try {
      const state = await invoke({action:'device_memory'});
      deviceMemory.checked = Boolean(state?.enabled);
      deviceMemory.disabled = false;
    } catch {
      deviceMemory.checked = false;
      deviceMemory.disabled = true;
    }
  }
  deviceMemory.addEventListener('change', async () => {
    const next = deviceMemory.checked;
    deviceMemory.disabled = true;
    try {
      await invoke({action:'set_device_memory', enabled: next});
      note(next ? '已开启设备记忆，换网后仍可继续管理小菱。' : '已关闭设备记忆，管理小菱重新按 IP 白名单校验。');
    } catch (error) {
      deviceMemory.checked = !next;
      note(typeof error === 'string' ? error : '设备记忆开关失败，请重试。');
    } finally {
      deviceMemory.disabled = false;
    }
  });
  const inline = byId('login-inline');
  const fields = dialog.querySelector('.dialog-content');
  function inlineActive() { return inline && !inline.hidden && fields.parentElement === inline; }
  function placeInline() {
    if (!inline || identity || dialog.open || pending) return;
    inline.append(fields);
    inline.hidden = false;
    byId('welcome-account').hidden = true;
    show('login');
  }
  function placeDialog() {
    if (fields.parentElement !== dialog) dialog.append(fields);
    if (inline) inline.hidden = true;
    const emptyTitle = byId('workspace-empty-title');
    if (emptyTitle && !identity) emptyTitle.textContent = '登录工作台';
    if (byId('welcome-account')) byId('welcome-account').hidden = false;
  }
  function note(text) { message.textContent = text; }
  function remainingCooldown() {
    return Math.max(0, Math.ceil((cooldownUntil - Date.now()) / 1000));
  }
  function startCooldown(seconds) {
    window.clearInterval(cooldownTimer);
    cooldownUntil = Date.now() + Math.max(1, seconds) * 1000;
    const tick = () => {
      const left = remainingCooldown();
      updateControls();
      if (left > 0) {
        note(`登录请求过于频繁，请等待 ${left} 秒后重试。`);
      } else {
        cooldownUntil = 0;
        window.clearInterval(cooldownTimer);
        cooldownTimer = 0;
        note('等待时间已结束，可以重新登录。');
        updateControls();
      }
    };
    tick();
    cooldownTimer = window.setInterval(tick, 1000);
  }
  function updateControls() {
    submit.disabled = pending || remainingCooldown() > 0 || (mode === 'register' && (!challenge || captchaBusy));
    close.disabled = pending;
    swap.disabled = pending;
    byId('desktop-account-refresh').disabled = pending || captchaBusy;
    byId('desktop-account-logout').disabled = pending;
    dialog.setAttribute('aria-busy', String(pending));
  }
  function clearChallenge() {
    challenge = null;
    bitmap.hidden = true;
    bitmap.removeAttribute('src');
    captcha.value = '';
    byId('desktop-account-invite').required = false;
    byId('desktop-account-invite-label').hidden = true;
  }
  async function refreshChallenge(clearNote = true) {
    const request = ++check;
    const which = turn;
    clearChallenge();
    captchaBusy = true;
    if (clearNote) note('正在获取验证码…');
    updateControls();
    try {
      const result = await invoke({action:'captcha'});
      if (request !== check || which !== turn || (!dialog.open && !inlineActive()) || mode !== 'register') return;
      challenge = result;
      byId('desktop-account-invite-label').hidden = !result.beta_registration_enabled;
      byId('desktop-account-invite').required = result.beta_registration_enabled;
      bitmap.src = result.image_data;
      bitmap.hidden = false;
      if (clearNote) note('');
    } catch (error) {
      if (request === check && which === turn && (dialog.open || inlineActive())) note(typeof error === 'string' ? error : '无法读取验证码，请重试。');
    } finally {
      if (request === check) { captchaBusy = false; updateControls(); }
    }
  }
  bitmap.addEventListener('error', () => {
    if (!challenge || mode !== 'register' || (!dialog.open && !inlineActive())) return;
    clearChallenge();
    note('验证码图片无法显示，请更换验证码。');
    updateControls();
  });
  function show(view) {
    mode = view;
    check++;
    captchaBusy = false;
    form.reset();
    clearChallenge();
    const registering = view === 'register';
    const signed = view === 'signed';
    byId('desktop-account-title').textContent = signed ? '当前账户' : registering ? '注册 Prism 账户' : '登录 Prism';
    if (inlineActive()) {
      const emptyTitle = byId('workspace-empty-title');
      if (emptyTitle) emptyTitle.textContent = registering ? '创建 Prism 账户' : '登录工作台';
      const stage = byId('workspace-empty');
      if (stage) stage.scrollTop = 0;
    }
    form.hidden = signed;
    byId('desktop-account-identity').hidden = !signed;
    byId('desktop-account-person').textContent = signed ? (identity?.nickname || identity?.username || '') : '';
    byId('desktop-account-handle').textContent = signed ? (identity?.username || '') : '';
    byId('desktop-account-registration').hidden = !registering;
    byId('desktop-account-registration').disabled = !registering;
    name.minLength = registering ? 3 : 1;
    name.maxLength = registering ? 32 : 50;
    password.minLength = registering ? 15 : 1;
    password.autocomplete = registering ? 'new-password' : 'current-password';
    submit.textContent = registering ? '创建账户' : '登录';
    swap.hidden = signed;
    swap.textContent = registering ? '已有账户，去登录' : '注册账户';
    note('');
    updateControls();
    if (registering) void refreshChallenge();
  }
  async function open(trigger, initialView = 'login') {
    if (dialog.open) return;
    placeDialog();
    opener = trigger || document.activeElement;
    const which = ++turn;
    show('login');
    form.hidden = true;
    swap.hidden = true;
    dialog.showModal();
    note('正在读取账户…');
    try {
      let signed = await current();
      if (which !== turn || !dialog.open) return;
      if (signed) {
        try {
          const verified = await invoke({action:'verify', scope:signed.scope});
          if (which !== turn || !dialog.open || signed.scope !== identity?.scope) return;
          signed = sync(verified);
        } catch (problem) {
          signed = await current();
          if (which !== turn || !dialog.open) return;
          show(signed ? 'signed' : 'login');
          note(typeof problem === 'string' ? problem : '主站暂未确认登录状态。');
          (signed ? close : name).focus(); return;
        }
      }
      show(signed ? 'signed' : initialView === 'register' ? 'register' : 'login');
      (signed ? close : name).focus();
    } catch {
      if (which !== turn || !dialog.open) return;
      show('login');
      note('无法核对本机登录状态，请重试。');
    }
  }
  form.addEventListener('input', () => {
    if (!pending && mode === 'login') note('');
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (pending || !form.reportValidity()) return;
    const register = mode === 'register';
    if (register && !challenge) return;
    if (register && password.value !== byId('desktop-account-confirm').value) {
      note('两次输入的密码不一致。'); byId('desktop-account-confirm').focus(); return;
    }
    pending = true; updateControls();
    note(register ? '正在创建账户…' : '正在登录…');
    try {
      if (register) {
        const result = await invoke({action:'register', registration:{
          username:name.value.trim(), password:password.value,
          email:byId('desktop-account-email').value.trim() || null,
          nickname:byId('desktop-account-nickname').value.trim() || null,
          captcha_id:challenge.captcha_id, captcha_answer:captcha.value.trim(),
          beta_code:challenge.beta_registration_enabled ? byId('desktop-account-invite').value.trim().toUpperCase() : null
        }});
        show('login'); name.value = result.username;
        note('账户已创建，请登录。'); password.focus();
      } else {
        const result = await invoke({action:'login', username:name.value.trim(), password:password.value});
        password.value = '';
        const inlineLogin = inlineActive();
        sync(result);
        placeDialog();
        if (dialog.open) dialog.close();
        if (inlineLogin) window.dispatchEvent(new Event('prism:inline-login'));
      }
    } catch (error) {
      const text = typeof error === 'string' ? error : '未能完成操作，请重试。';
      const secMatch = text.match(/(?:等待|冷却|稍后|重试)[^\d]*(\d+)\s*秒/) || text.match(/(\d+)\s*s/i);
      if (!register && secMatch && Number(secMatch[1]) > 0) {
        startCooldown(Number(secMatch[1]));
      } else {
        note(text);
      }
      if (register) void refreshChallenge(false);
    } finally { pending = false; updateControls(); }
  });
  async function logout() {
    if (pending || !identity) return;
    pending = true; updateControls(); note('正在退出…');
    try {
      await invoke({action:'logout', scope:identity.scope});
      sync(null); show('login'); note('已退出账户。');
      const chatPanel = document.getElementById('assistant-chat-panel');
      if (chatPanel && !chatPanel.hidden) {
        document.getElementById('close-assistant-chat')?.click();
        if (!chatPanel.hidden) chatPanel.hidden = true;
      }
      // 0.27.77: 退出后直接把用户名/密码表单放回登录页（之前只显示「登录 Prism」按钮，要先点再填）
      window.setTimeout(() => {
        if (identity) return;
        try { placeInline(); } catch { /* ignore */ }
        try { name.focus({ preventScroll: true }); } catch { /* ignore */ }
      }, 0);
    } catch (error) {
      await current().catch(() => {});
      if (!identity) show('login');
      note(typeof error === 'string' ? error : '退出状态无法核对，请重试。');
    } finally { pending = false; updateControls(); }
  }
  byId('desktop-account-logout').addEventListener('click', logout);
  // 0.27.76: 从右上角「设置 → 工作区选项」也能退出登录（不用先找到工作台的账号设置）
  byId('workspace-options-logout')?.addEventListener('click', () => {
    document.getElementById('workspace-options-dialog')?.close();
    void logout();
  });
  byId('desktop-account-refresh').addEventListener('click', () => { if (!pending && !captchaBusy) void refreshChallenge(); });
  swap.addEventListener('click', () => { if (!pending) { show(mode === 'register' ? 'login' : 'register'); name.focus(); } });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => { if (pending) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    turn++; check++; clearChallenge(); form.reset(); note('');
    if (!identity) placeInline();
    const target = opener?.isConnected && opener.getClientRects().length ? opener : !identity && inlineActive() ? name : byId('role-home-title').getClientRects().length ? byId('role-home-title') : byId('workspace-account');
    target?.focus({preventScroll:true});
  });
  byId('desktop-account-entry')?.addEventListener('click', (event) => {
    event.currentTarget.closest('dialog')?.close(); void open(byId('workspace-account'));
  });
  function showPublicForm(view, trigger) {
    if (identity || pending || !['login', 'register'].includes(view)) return;
    if (!dialog.open && !inlineActive()) {
      void open(trigger, view);
      return;
    }
    if (mode !== view) show(view);
    name.focus({preventScroll:true});
  }
  window.prismAccount = Object.freeze({
    current,
    open,
    showPublicForm,
    scope: () => identity?.scope ?? null,
    identity: () => (identity ? { ...identity } : null),
  });
  window.addEventListener('prism:account-changed', () => {
    if (!identity && !dialog.open) placeInline();
    else if (identity && inlineActive()) placeDialog();
  });
  void current().then(person => { if (!person) placeInline(); }).catch(placeInline);
})();
