(() => {
  'use strict';
  const labels = {
    deepseek: 'DeepSeek',
    openai: 'OpenAI',
    custom: '自定义服务',
  };
  function node(tag, text) {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    return n;
  }
  function button(label, click) {
    const b = node('button', label);
    b.type = 'button';
    b.addEventListener('click', click);
    return b;
  }
  function field(label, control) {
    const n = node('label', label);
    n.append(control);
    return n;
  }
  const dialog = node('dialog');
  dialog.id = 'desktop-account-provider';
  dialog.className = 'app-sheet';
  dialog.setAttribute('aria-labelledby', 'account-provider-title');
  dialog.innerHTML =
    '<section class="library-shell"><header class="library-toolbar"><h2 tabindex="-1" id="account-provider-title">账号模型配置</h2><button type="button" data-close>关闭</button></header><p role="status" aria-live="polite"></p><div data-body></div></section>';
  document.body.append(dialog);
  const heading = dialog.querySelector('h2'),
    close = dialog.querySelector('[data-close]'),
    note = dialog.querySelector('[role=status]'),
    body = dialog.querySelector('[data-body]');
  let scope = null,
    turn = 0,
    origin;
  const valid = (v) =>
    v === turn && dialog.open && scope === window.prismAccount.scope();
  const request = (r) =>
    window.__TAURI__.core.invoke('workspace_account_provider', {
      scope,
      request: r,
    });
  function wipe() {
    const pw = body.querySelector('input[type=password]');
    if (pw) pw.value = '';
    body.replaceChildren();
  }
  function panel(title) {
    turn++;
    wipe();
    heading.textContent = title;
    note.textContent = '';
    heading.focus();
    return turn;
  }
  function retryRead(v, expected) {
    if (!valid(v)) return;
    wipe();
    note.textContent = '还未核实当前配置，请重新读取。';
    body.append(button('重新读取', () => read(expected)));
  }
  async function read(expected) {
    const v = panel('账号模型配置');
    note.textContent = '正在读取…';
    try {
      const row = await request({ action: 'read' });
      if (!valid(v)) return;
      note.textContent = expected
        ? Object.entries(expected).every(([k, val]) => row[k] === val)
          ? '已核对当前配置。'
          : '当前配置与提交结果不同，请核对。'
        : '';
      const dl = node('dl');
      dl.className = 'library-fields';
      for (const [k, val] of [
        ['来源', row.is_custom ? '个人配置' : '系统默认'],
        ['服务商', labels[row.provider] || row.provider],
        ['接口地址', row.base_url],
        ['模型', row.model],
        ['服务状态', row.is_active ? '可用' : '已停用'],
        [
          'API Key',
          row.has_key == null ? '已隐藏' : row.has_key ? '已配置' : '未配置',
        ],
      ]) {
        if (val) dl.append(node('dt', k), node('dd', val));
      }
      body.append(
        dl,
        button('编辑配置', () => edit(row)),
      );
      if (row.is_custom) body.append(button('恢复系统默认', () => reset()));
    } catch {
      retryRead(v, expected);
    }
  }
  function reset() {
    const v = panel('恢复系统默认');
    body.append(
      node('p', '将移除个人模型配置和已保存的 API Key。'),
      button('取消', () => read()),
      button('确认重置', async () => {
        if (!valid(v)) return;
        const t = panel('正在重置');
        const expected = { is_custom: false };
        try {
          await request({ action: 'reset', confirmed: true });
          if (valid(t)) await read(expected);
        } catch {
          retryRead(t, expected);
        }
      }),
    );
  }
  function edit(row) {
    const v = panel('编辑配置');
    const f = node('form');
    f.className = 'library-form';
    const provider = node('select'),
      address = node('input'),
      model = node('input'),
      key = node('input');
    for (const [value, label] of Object.entries(labels))
      provider.add(new Option(label, value));
    provider.value = Object.hasOwn(labels, row.provider)
      ? row.provider
      : 'custom';
    const PRESETS = {
      deepseek: { base_url: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'] },
      openai: { base_url: 'https://api.openai.com/v1', models: ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o'] },
      custom: { base_url: '', models: [] },
    };
    const modelList = node('datalist');
    modelList.id = 'prism-provider-models';
    const applyPreset = (isInitial = false) => {
      const preset = PRESETS[provider.value] || PRESETS.custom;
      modelList.replaceChildren();
      for (const m of preset.models) {
        const opt = node('option');
        opt.value = m;
        modelList.append(opt);
      }
      if (!isInitial) {
        if (preset.base_url) address.value = preset.base_url;
        if (preset.models.length) model.value = preset.models[0];
      }
    };
    provider.addEventListener('change', () => applyPreset(false));
    address.type = 'url';
    address.required = true;
    address.maxLength = 512;
    address.value = row.base_url || PRESETS[provider.value]?.base_url || '';
    model.required = true;
    model.maxLength = 128;
    model.setAttribute('list', modelList.id);
    model.value = row.model || PRESETS[provider.value]?.models?.[0] || '';
    applyPreset(true);
    key.required = true;
    key.type = 'password';
    key.autocomplete = 'new-password';
    key.maxLength = 256;
    key.placeholder = row.has_key ? '出于安全考虑，保存或测试前请重新输入 API Key' : '输入本次使用的密钥';
    const keyWrap = node('div');
    keyWrap.className = 'prism-detail-quick-actions';
    const eyeBtn = button('显示密钥', () => {
      const showing = key.type === 'text';
      key.type = showing ? 'password' : 'text';
      eyeBtn.textContent = showing ? '显示密钥' : '隐藏密钥';
    });
    keyWrap.append(key, eyeBtn);
    const confirmation = node('div'),
      test = button('测试连接', prepareTest),
      save = node('button', '保存');
    save.className = 'primary';
    save.type = 'submit';
    const cancel = button('取消', () => read());
    const locked = (b) => {
      for (const control of [provider, address, model, key, test, save, cancel])
        control.disabled = b;
    };
    const draft = () => ({
      provider: provider.value,
      base_url: address.value.trim(),
      model: model.value.trim(),
      api_key: key.value.trim(),
    });
    const httpsValid = () => {
      try {
        const u = new URL(address.value);
        if (
          u.protocol === 'https:' &&
          !u.username &&
          !u.password &&
          !u.search &&
          !u.hash
        )
          return true;
      } catch {}
      note.textContent = '请输入无凭证或查询参数的 HTTPS 接口地址。';
      address.focus();
      return false;
    };
    function prepareTest() {
      if (!valid(v) || !f.reportValidity() || !httpsValid()) return;
      locked(true);
      note.textContent = '';
      const confirm = button('确认测试', async () => {
        if (!valid(v) || confirm.disabled) return;
        confirmation.replaceChildren();
        note.textContent = '正在测试连接…';
        try {
          const result = await request({
            action: 'test',
            confirmed: true,
            config: draft(),
          });
          if (valid(v))
            note.textContent = result.success
              ? `✓ 连接成功（延迟 ${result.duration_ms} ms），可以点击保存。`
              : '✕ 连接未成功，请检查接口地址、模型名称及密钥权限。';
        } catch {
          if (valid(v)) note.textContent = '连接未成功，请核对配置。';
        } finally {
          if (valid(v)) {
            locked(false);
            test.focus();
          }
        }
      });
      confirmation.replaceChildren(
        node(
          'p',
          '将向 ' +
            new URL(address.value).origin +
            ' 发送一次 ' +
            model.value.trim() +
            ' 测试请求，可能产生模型费用。',
        ),
        button('取消测试', () => {
          confirmation.replaceChildren();
          locked(false);
          test.focus();
        }),
        confirm,
      );
      confirm.focus();
    }
    f.append(
      field('服务商', provider),
      field('接口地址', address),
      field('模型名称', model),
      modelList,
      field('API Key', keyWrap),
      cancel,
      test,
      save,
      confirmation,
    );
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!valid(v) || save.disabled || !f.reportValidity() || !httpsValid())
        return;
      const config = draft(),
        t = panel('正在保存');
      const expected = {
        is_custom: true,
        provider: config.provider,
        model: config.model,
      };
      try {
        const saved = await request({ action: 'save', config });
        if (!valid(t)) return;
        if (saved?.base_url) expected.base_url = saved.base_url;
        await read(expected);
      } catch {
        retryRead(t, expected);
      }
    });
    body.append(f);
    provider.focus();
  }
  close.addEventListener('click', () => dialog.close());
  function clear() {
    turn++;
    scope = null;
    wipe();
    note.textContent = '';
  }
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    clear();
    if (!document.querySelector('dialog[open]') && origin?.isConnected)
      origin.focus();
  });
  window.addEventListener('prism:account-changed', () => {
    clear();
    if (dialog.open) dialog.close();
  });
  window.prismAccountProvider = Object.freeze({
    async open(trigger) {
      if (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]')) return;
      origin = trigger || document.activeElement;
      dialog.showModal();
      const v = panel('账号模型配置');
      try {
        const person = await window.prismAccount.current();
        if (v !== turn || !dialog.open) return;
        scope = person?.scope;
        if (!scope || scope !== window.prismAccount.scope()) {
          note.textContent = '请先登录。';
          return;
        }
        await read();
      } catch {
        if (v === turn && dialog.open) note.textContent = '无法读取登录状态。';
      }
    },
  });
})();
