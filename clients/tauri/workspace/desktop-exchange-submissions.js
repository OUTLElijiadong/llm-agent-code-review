(() => {
  'use strict';
  const make = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const btn = (t, f) => {
    const b = make('button', t);
    b.type = 'button';
    b.addEventListener('click', f);
    return b;
  };
  const sheet = make('dialog', null, 'app-sheet'),
    shell = make('section', null, 'library-shell'),
    header = make('header', null, 'library-toolbar'),
    title = make('h2'),
    body = make('div'),
    notice = make('p');
  sheet.id = 'exchange-submissions';
  title.id = 'exchange-submissions-title';
  title.tabIndex = -1;
  sheet.setAttribute('aria-labelledby', title.id);
  notice.setAttribute('role', 'status');
  const close = btn('关闭', () => sheet.close()),
    back = btn('返回', () => goBack?.());
  header.append(back, title, close);
  shell.append(header, notice, body);
  sheet.append(shell);
  document.body.append(sheet);
  const states = {
    screening: '小菱检测中',
    pending_review: '待人工复核',
    published: '已上架',
    rejected: '未通过',
    withdrawn: '已撤回',
    revoked: '已下架',
  };
  const reasons = {
    ambiguous_purpose: '用途需要进一步确认',
    sensitive_content: '涉及可能的敏感内容',
    unsafe_behavior: '行为边界需复核',
    out_of_scope: '超出自动检测范围',
    invalid_candidate: '配置格式需复核',
    input_limit: '配置超出检测长度',
    invalid_result: '未获得可验证的结果',
    transport_unavailable: '检测服务不可用',
    source_changed: '原配置或账号状态已变化',
    screening_interrupted: '检测中断，待人工复核',
  };
  const labels = {
    'CC-BY-4.0': '署名 4.0（CC BY 4.0）',
    'CC0-1.0': '公共领域贡献（CC0 1.0）',
  };
  let who,
    opener,
    goBack,
    version = 0,
    busy = false;
  const live = (r) =>
    sheet.open && version === r && who?.scope === window.prismAccount.scope();
  const ipc = (request) =>
    window.__TAURI__.core.invoke('workspace_exchange_submissions', {
      scope: who.scope,
      request,
    });
  const storageKey = () => 'prism.native.exchange.receipt.v1.' + who.id;
  function locked(value) {
    busy = value;
    back.disabled = close.disabled = value;
    body.inert = value;
    sheet.setAttribute('aria-busy', String(value));
  }
  function enter(name, backto) {
    const r = ++version;
    goBack = backto;
    back.hidden = !backto;
    locked(false);
    title.textContent = name;
    body.replaceChildren();
    notice.textContent = '';
    title.focus({ preventScroll: true });
    return r;
  }
  function message(error) {
    return String(error?.message || error);
  }
  function failure(error, retry, where) {
    notice.textContent = message(error);
    if (/已失效|没有.*权限|无权/.test(notice.textContent)) {
      body.replaceChildren();
      if (where) body.append(btn('返回申请记录', where));
      return;
    }
    if (retry) body.append(btn('重新读取', retry));
  }
  function readReceipt() {
    const raw = localStorage.getItem(storageKey());
    if (!raw) return null;
    const v = JSON.parse(raw);
    if (
      !v ||
      !/^[1-9]\d{0,18}$/.test(v.agent) ||
      !/^[1-9]\d{0,18}$/.test(v.version) ||
      !Object.hasOwn(labels, v.license) ||
      !/^([a-f0-9]{64})$/.test(v.digest) ||
      typeof v.request_key !== 'string' ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v.request_key) ||
      v.consent !== true
    )
      throw Error('本机申请回执无法读取，请在申请记录中核对。');
    return v;
  }
  function clearMatched(v) {
    try {
      if (readReceipt()?.request_key === v.request_key)
        localStorage.removeItem(storageKey());
    } catch {
      /* The existing idempotency key remains safe to replay. */
    }
  }
  async function home(before = null, trail = []) {
    const r = enter(
      '个人 Agent 共享',
      trail.length ? () => home(trail.at(-1), trail.slice(0, -1)) : null,
    );
    locked(true);
    try {
      const result = await ipc({ action: 'mine', before });
      if (!live(r)) return;
      let pending = null,
        storageOK = true;
      try {
        pending = readReceipt();
      } catch (e) {
        notice.textContent = message(e);
        storageOK = false;
      }
      if (pending) body.append(btn('核对上次申请', () => pendingView(pending)));
      else if (
        storageOK &&
        ['reviewer', 'admin', 'super_admin'].includes(who.role)
      )
        body.append(btn('共享我的 Agent', () => choose(1)));
      if (!result.items.length) body.append(make('p', '暂无个人共享申请'));
      for (const v of result.items) {
        body.append(
          btn(v.title + ' · ' + states[v.status], () =>
            read(v.id, () => home(before, trail)),
          ),
        );
      }
      if (result.next)
        body.append(btn('下一页', () => home(result.next, [...trail, before])));
    } catch (e) {
      if (live(r)) failure(e, () => home(before, trail));
    } finally {
      if (live(r)) locked(false);
    }
  }
  async function choose(page) {
    const r = enter(
      '选择个人 Agent',
      page > 1 ? () => choose(page - 1) : () => home(),
    );
    locked(true);
    try {
      const list = await ipc({ action: 'candidates', page });
      if (!live(r)) return;
      for (const a of list.items)
        body.append(
          btn(a.title + ' · v' + a.version, () =>
            preview(a, page, 'CC-BY-4.0'),
          ),
        );
      if (!list.items.length)
        body.append(make('p', '这一页没有可共享的启用版本'));
      if (list.more) body.append(btn('下一页', () => choose(page + 1)));
    } catch (e) {
      if (live(r))
        failure(
          e,
          () => choose(page),
          () => home(),
        );
    } finally {
      if (live(r)) locked(false);
    }
  }
  function facts(lines) {
    const dl = make('dl');
    for (const [k, v] of lines) {
      if (v != null && v !== '') dl.append(make('dt', k), make('dd', v));
    }
    body.append(dl);
  }
  async function preview(a, p, license) {
    const r = enter('共享预览', () => choose(p));
    const select = make('select');
    select.setAttribute('aria-label', '公开许可证');
    for (const [code, name] of Object.entries(labels)) {
      const option = make('option', name);
      option.value = code;
      select.append(option);
    }
    select.value = license;
    select.addEventListener('change', () => preview(a, p, select.value));
    body.append(select);
    notice.textContent = '正在读取当前版本…';
    try {
      const snap = await ipc({
        action: 'preview',
        agent: a.id,
        version: a.version,
        license,
      });
      if (!live(r)) return;
      notice.textContent = '';
      facts([
        ['Agent', snap.title],
        ['共享范围', '所有人'],
        ['版本', snap.version_number],
        ['公开许可', labels[snap.license]],
        ['署名', snap.attribution],
        ['内容摘要（SHA-256）', snap.content_sha256],
      ]);
      body.append(make('h3', '将公开的指令'), make('pre', snap.prompt));
      const label = make('label'),
        consent = make('input');
      consent.type = 'checkbox';
      label.append(
        consent,
        document.createTextNode(
          '我已阅读上述完整指令，并同意按所选许可证向所有人公开此版本。',
        ),
      );
      body.append(label);
      const send = btn('提交安全审核', async () => {
        if (!live(r) || busy || !consent.checked) return;
        try {
          let pending = readReceipt();
          if (pending) {
            pendingView(pending);
            return;
          }
          pending = {
            agent: a.id,
            version: snap.version_number,
            digest: snap.content_sha256,
            license: snap.license,
            consent: true,
            request_key: crypto.randomUUID(),
          };
          localStorage.setItem(storageKey(), JSON.stringify(pending));
          if (readReceipt()?.request_key !== pending.request_key)
            throw Error('无法保留请求标识。');
          await submit(pending);
        } catch (e) {
          if (live(r)) notice.textContent = message(e);
        }
      });
      send.disabled = true;
      consent.addEventListener(
        'change',
        () => (send.disabled = !consent.checked),
      );
      body.append(send);
    } catch (e) {
      if (live(r))
        failure(
          e,
          () => preview(a, p, license),
          () => home(),
        );
    }
  }
  function pendingView(v, error) {
    enter('核对共享申请', () => home());
    facts([
      ['Agent 编号', v.agent],
      ['版本', v.version],
      ['公开许可', labels[v.license]],
      ['内容摘要', v.digest],
    ]);
    notice.textContent = error
      ? message(error)
      : '可用之前确认的版本和请求标识核对。';
    body.append(
      btn('用原请求核对', () => submit(v)),
      btn('查看申请记录', () => home()),
      btn('清除本机待核对标记', () => {
        enter('清除本机待核对标记', () => pendingView(v));
        body.append(make('p', '服务器上的申请会保留，可在申请记录中核对。'));
        const cancel = btn('保留标记', () => pendingView(v));
        body.append(
          cancel,
          btn('确认清除', () => {
            clearMatched(v);
            void home();
          }),
        );
        cancel.focus();
      }),
    );
  }
  async function submit(v) {
    if (busy) return;
    const r = enter('正在提交安全审核', () => home());
    locked(true);
    try {
      const saved = await ipc({ action: 'submit', ...v });
      if (!live(r)) return;
      clearMatched(v);
      detail(saved, () => home());
    } catch (e) {
      if (live(r)) pendingView(v, e);
    } finally {
      if (live(r)) locked(false);
    }
  }
  async function read(id, previous) {
    const r = enter('共享申请', previous);
    locked(true);
    try {
      const v = await ipc({ action: 'read', id });
      if (live(r)) detail(v, previous);
    } catch (e) {
      if (live(r))
        failure(
          e,
          () => read(id, previous),
          () => home(),
        );
    } finally {
      if (live(r)) locked(false);
    }
  }
  function detail(v, previous) {
    const r = enter(v.title, previous);
    // A previous submit may have reached the server even if its response was lost.
    try {
      const p = readReceipt();
      if (
        p &&
        p.agent === v.agent_id &&
        p.version === v.version_number &&
        p.digest === v.content_sha256 &&
        p.license === v.license
      )
        clearMatched(p);
    } catch {}
    facts([
      ['状态', states[v.status]],
      ['版本', v.version_number],
      ['公开许可', labels[v.license]],
      ['署名', v.attribution],
      ['内容摘要', v.content_sha256],
      ['复核说明', v.decision_reason],
    ]);
    if (v.screening_reason_codes?.length)
      body.append(
        make(
          'p',
          [
            ...new Set(
              v.screening_reason_codes.map((c) => reasons[c] ?? '需要人工核对'),
            ),
          ].join('、'),
        ),
      );
    body.append(btn('刷新状态', () => read(v.id, previous)));
    if (!['screening', 'pending_review', 'published'].includes(v.status))
      return;
    const verb = v.status === 'published' ? '下架' : '撤回';
    body.append(
      btn(verb + '共享', () => {
        const check = enter(verb + '共享', () => detail(v, previous));
        body.append(
          make(
            'p',
            '确认' +
              verb +
              '「' +
              v.title +
              '」的 v' +
              v.version_number +
              ' 版本？',
          ),
        );
        const cancel = btn('取消', () => detail(v, previous));
        body.append(
          cancel,
          btn('确认' + verb, async () => {
            if (!live(check) || busy) return;
            locked(true);
            try {
              const updated = await ipc({
                action: 'withdraw',
                id: v.id,
                digest: v.content_sha256,
                confirmed: true,
              });
              if (live(check)) detail(updated, previous);
            } catch (e) {
              if (live(check)) {
                body.replaceChildren();
                failure(e, () => read(v.id, previous), previous);
              }
            } finally {
              if (live(check)) locked(false);
            }
          }),
        );
        cancel.focus();
      }),
    );
  }
  sheet.addEventListener('cancel', (e) => {
    if (busy) e.preventDefault();
  });
  function reset() {
    ++version;
    who = null;
    goBack = null;
    body.replaceChildren();
    notice.textContent = '';
    locked(false);
  }
  sheet.addEventListener('close', () => {
    if (sheet.open) return;
    reset();
    if (opener?.isConnected) opener.focus();
  });
  window.addEventListener('prism:account-changed', () => {
    reset();
    if (sheet.open) sheet.close();
  });
  window.prismExchangeSubmissions = Object.freeze({
    async open(trigger) {
      const hasModal = () => (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]'));
      if (hasModal()) return;
      const r = ++version;
      opener = trigger;
      const person = await window.prismAccount.current().catch(() => null);
      if (r !== version || hasModal()) return;
      if (!person?.scope) {
        window.prismAccount.open(trigger);
        return;
      }
      who = person;
      sheet.showModal();
      void home();
    },
  });
})();
