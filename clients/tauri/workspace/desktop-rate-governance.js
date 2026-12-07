(() => {
  'use strict';
  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const btn = (label, click) => {
    const n = el('button', label);
    n.type = 'button';
    n.addEventListener('click', click);
    return n;
  };
  const sheet = el('dialog', null, 'app-sheet'),
    shell = el('section', null, 'library-shell'),
    header = el('header', null, 'library-toolbar'),
    title = el('h2'),
    body = el('div'),
    status = el('p');
  sheet.id = 'rate-governance';
  title.id = 'rate-governance-title';
  sheet.setAttribute('aria-labelledby', title.id);
  title.tabIndex = -1;
  status.setAttribute('role', 'status');
  const back = btn('返回', () => leave(list)),
    close = btn('关闭', () => leave(() => sheet.close()));
  header.append(back, title, close);
  shell.append(header, status, body);
  sheet.append(shell);
  document.body.append(sheet);
  const states = {
    draft: '待复核',
    approved: '已批准',
    rejected: '已拒绝',
    canceled: '已取消',
  };
  const modelFields = [
    ['input_rate_numerator', '输入费率分子（毫积分）'],
    ['input_rate_denominator', '输入费率分母（Token）'],
    ['output_rate_numerator', '输出费率分子（毫积分）'],
    ['output_rate_denominator', '输出费率分母（Token）'],
    [
      'provider_input_usd_micros_per_million',
      '输入成本（微美元 / 百万 Token）',
    ],
    [
      'provider_output_usd_micros_per_million',
      '输出成本（微美元 / 百万 Token）',
    ],
    [
      'provider_input_cny_micros_per_million',
      '输入成本（人民币微元 / 百万 Token）',
    ],
    [
      'provider_output_cny_micros_per_million',
      '输出成本（人民币微元 / 百万 Token）',
    ],
  ];
  const sources = [
    ['source_url', 'source_checked_at', '模型美元价目'],
    ['model_cny_source_url', 'model_cny_source_checked_at', '模型人民币价目'],
    ['fx_source_url', 'fx_source_checked_at', '汇率'],
    ['tool_cny_source_url', 'tool_cny_source_checked_at', '工具人民币价目'],
    ['tool_usd_source_url', 'tool_usd_source_checked_at', '工具美元价目'],
  ];
  const tools = [
    ['tool_search_cost_cny_micros_per_success', '搜索成本（人民币微元 / 次）'],
    ['tool_search_price_milli_per_success', '搜索售价（毫积分 / 次）'],
    ['tool_fetch_cost_cny_micros_per_success', '抓取成本（人民币微元 / 次）'],
    ['tool_fetch_price_milli_per_success', '抓取售价（毫积分 / 次）'],
  ];
  const date = (s) => {
    if (!s) return NaN;
    const v = String(s).replace(' ', 'T');
    return Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(v) ? v : v + 'Z');
  };
  const stamp = (s) => {
    const t = date(s);
    return Number.isFinite(t)
      ? new Intl.DateTimeFormat('zh-CN', {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: 'Asia/Shanghai',
        }).format(t) + '（北京时间）'
      : '—';
  };
  let scope,
    opener,
    rev = 0,
    record,
    locked = false,
    dirty = false,
    question = false,
    timer;
  const invoke = (request) =>
    window.__TAURI__.core.invoke('workspace_rate_governance', {
      scope,
      request,
    });
  const live = (r) =>
    rev === r && sheet.open && scope === window.prismAccount.scope();
  function busy(flag) {
    locked = flag;
    back.disabled = close.disabled = flag;
    body.inert = flag;
    sheet.setAttribute('aria-busy', String(flag));
  }
  function page(label, top = false) {
    clearTimeout(timer);
    const r = ++rev;
    busy(false);
    dirty = question = false;
    back.hidden = top;
    body.replaceChildren();
    status.textContent = '';
    title.textContent = label;
    title.focus({ preventScroll: true });
    return r;
  }
  function ask(text, yes, label = '确认', no = () => {}) {
    if (locked || question) return;
    question = true;
    const prev = document.activeElement,
      children = [...body.children];
    children.forEach((n) => (n.hidden = true));
    const prompt = el('section');
    const cancel = btn('返回', () => {
      question = false;
      prompt.remove();
      children.forEach((n) => (n.hidden = false));
      prev?.focus();
      no();
    });
    prompt.append(
      el('p', text),
      cancel,
      btn(label, () => {
        question = false;
        prompt.remove();
        children.forEach((n) => (n.hidden = false));
        yes();
      }),
    );
    body.append(prompt);
    cancel.focus();
  }
  function leave(action) {
    if (locked || question) return;
    if (dirty) ask('放弃尚未提交的更改？', action, '放弃更改');
    else action();
  }
  function err(e) {
    return String(e?.message || e);
  }
  function fail(e, retry) {
    status.textContent = err(e);
    if (/没有.*权限|无权|失效/.test(status.textContent)) {
      body.replaceChildren();
      dirty = false;
      return;
    }
    if (retry) body.append(btn('重新读取', retry));
  }
  function section(label) {
    const n = el('details');
    n.append(el('summary', label));
    return n;
  }
  function facts(host, values) {
    const d = el('dl');
    for (const [k, v] of values) {
      d.append(el('dt', k), el('dd', v ?? '—'));
    }
    host.append(d);
  }
  function formatBps(value) {
    const n = Number(value);
    return Number.isFinite(n) ? (n / 100).toFixed(2) + '%' : String(value ?? '—');
  }
  function localInput(d) {
    const shifted = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return shifted.toISOString().slice(0, 16);
  }
  function nested(host, value, formatBpsValues = false) {
    if (value == null) return;
    if (typeof value !== 'object') {
      host.append(el('span', formatBpsValues ? formatBps(value) : String(value)));
      return;
    }
    const labels = {
      input: '输入',
      output: '输出',
      input_bps: '输入毛利',
      output_bps: '输出毛利',
      model_name: '模型',
      field: '价格字段',
      old: '原值',
      new: '新值',
      prior: '原值',
      current: '当前值',
      changes: '变化',
      increases: '上调',
      decreases: '下调',
      search: '搜索',
      fetch: '抓取',
    };
    const dl = el('dl');
    for (const [k, v] of Object.entries(value)) {
      const dd = el('dd');
      const isBps = formatBpsValues || k.endsWith('_bps');
      nested(dd, v, isBps && typeof v !== 'object' ? true : formatBpsValues);
      dl.append(el('dt', labels[k] ?? k), dd);
    }
    host.append(dl);
  }
  function catalogRowElement(row) {
    const entry = el('article', null, 'library-row');
    entry.append(
      btn('查看版本 ' + row.id, () => detail(row.id)),
      el('span', states[row.status] ?? row.status),
      el('p', row.change_note),
      el('small', stamp(row.effective_at)),
    );
    return entry;
  }
  async function list() {
    const r = page('模型费率', true);
    record = null;
    busy(true);
    try {
      const v = await invoke({ action: 'list' });
      if (!live(r)) return;
      record = v;
      if (v.can_create && v.models?.length)
        body.append(btn('创建费率草案', editor));
      if (!v.items?.length) body.append(el('p', '暂无费率版本'));
      const archived = [];
      for (const row of v.items ?? []) {
        if (row.status === 'rejected' || row.status === 'canceled') {
          archived.push(row);
        } else {
          body.append(catalogRowElement(row));
        }
      }
      if (archived.length) {
        const archiveBox = section(`历史已拒绝 / 已取消版本（${archived.length} 个）`);
        for (const row of archived) archiveBox.append(catalogRowElement(row));
        body.append(archiveBox);
      }
    } catch (e) {
      if (live(r)) fail(e, list);
    } finally {
      if (live(r)) busy(false);
    }
  }
  async function detail(id) {
    const r = page('费率版本 ' + id);
    busy(true);
    try {
      const { catalog: v, can_decide } = await invoke({ action: 'detail', id });
      if (!live(r)) return;
      facts(body, [
        ['状态', states[v.status] ?? v.status],
        ['变更说明', v.change_note],
        ['计划生效', stamp(v.effective_at)],
        ['版本', v.version_key],
        ['价格事实摘要', v.source_sha256],
        ['创建人', v.created_by],
        [
          '积分包（分 / 积分）',
          String(v.credit_pack_price_fen ?? '—') +
            ' / ' +
            String(v.credit_pack_credits ?? '—'),
        ],
        ['人民币 / 美元', v.fx_cny_per_usd],
      ]);
      const source = section('来源与核验时间');
      for (const [url, when, label] of sources) {
        if (v[url])
          facts(source, [
            [label, v[url]],
            ['核验时间', stamp(v[when])],
          ]);
      }
      body.append(source);
      for (const m of v.items ?? []) {
        const part = section(m.model_name);
        facts(
          part,
          modelFields.map(([k, n]) => [n, m[k]]),
        );
        body.append(part);
      }
      const charges = section('工具定价');
      facts(
        charges,
        tools.map(([k, n]) => [n, v[k]]),
      );
      body.append(charges);
      const margins = section('毛利与价格变化');
      facts(margins, [['最低直采毛利', formatBps(v.minimum_direct_margin_bps)]]);
      for (const [k, label, asBps] of [
        ['margin_bps', '模型毛利', true],
        ['tool_margin_bps', '工具毛利', true],
        ['supplier_price_diff', '供应商价格变化', false],
      ]) {
        margins.append(el('h4', label));
        nested(margins, v[k], asBps);
      }
      body.append(margins);
      if (v.events?.length) {
        const log = section('操作记录');
        for (const e of v.events)
          facts(log, [
            [states[e.action] ?? e.action, e.note],
            ['操作人', e.actor_id],
            ['时间', stamp(e.created_at)],
          ]);
        body.append(log);
      }
      if (!can_decide || v.status !== 'draft') return;
      const box = el('section'),
        reason = el('textarea');
      reason.maxLength = 500;
      reason.rows = 2;
      const lab = el('label', '拒绝原因');
      lab.append(reason);
      const reject = btn('拒绝草案', () =>
        ask(
          '确认拒绝这个费率版本？',
          () => decide('reject', reason.value.trim()),
          '确认拒绝',
        ),
      );
      reject.disabled = true;
      reason.addEventListener('input', () => {
        dirty = !!reason.value;
        reject.disabled = !reason.value.trim();
      });
      const approve = btn('批准草案', () => {
        if (Date.now() > deadline) {
          refresh();
          return;
        }
        ask(
          '批准后，费率将按该版本的生效时间执行。',
          () => decide('approve'),
          '确认批准',
        );
      });
      const deadline = date(v.effective_at) - 3600000;
      const refresh = () => {
        if (!live(r)) return;
        const remaining = deadline - Date.now();
        approve.disabled = !Number.isFinite(remaining) || remaining < 0;
        if (!approve.disabled)
          timer = setTimeout(refresh, Math.min(2147483647, remaining + 1));
      };
      box.append(lab, reject, approve);
      body.append(box);
      refresh();
      async function decide(decision, note) {
        if (locked || !live(r)) return;
        busy(true);
        try {
          const result = await invoke({
            action: 'decide',
            id,
            digest: v.source_sha256,
            decision,
            note: note ?? null,
            confirmed: true,
          });
          if (!live(r)) return;
          showReceipt(result);
        } catch (e) {
          if (live(r)) {
            if (/结果待核对|已变化/.test(err(e))) await uncertain(id, e);
            else fail(e);
          }
        } finally {
          if (live(r)) busy(false);
        }
      }
    } catch (e) {
      if (live(r)) fail(e, () => detail(id));
    } finally {
      if (live(r)) busy(false);
    }
  }
  function showReceipt(v) {
    page('费率复核回执');
    facts(body, [
      ['版本编号', v.id],
      ['决定', states[v.decision] ?? '尚无本账号的决定'],
      ['目录状态', states[v.catalog_status] ?? v.catalog_status],
      ['操作人', v.decided_by],
      ['说明', v.decision_note],
    ]);
    body.append(btn('返回费率目录', list));
  }
  async function uncertain(id, error) {
    const r = page('核对提交结果');
    status.textContent = err(error);
    body.append(btn('刷新费率目录', list));
    if (!id) return;
    body.append(
      btn('读取复核回执', async () => {
        if (locked) return;
        busy(true);
        try {
          const v = await invoke({ action: 'receipt', id });
          if (live(r)) showReceipt(v);
        } catch (e) {
          if (live(r)) status.textContent = err(e);
        } finally {
          if (live(r)) busy(false);
        }
      }),
    );
  }
  function input(host, label, value, kind = 'text', required = true) {
    const wrap = el('label', label, 'field'),
      n = el(kind === 'textarea' ? 'textarea' : 'input');
    if (kind !== 'textarea') n.type = kind === 'integer' ? 'text' : kind;
    if (kind === 'integer') {
      n.inputMode = 'numeric';
      n.pattern = '[0-9]+';
      n.maxLength = 19;
    } else if (kind === 'url') n.maxLength = 512;
    else if (kind === 'textarea') n.maxLength = 500;
    n.value = value ?? '';
    n.required = required;
    wrap.append(n);
    host.append(wrap);
    return n;
  }
  function scaled(s) {
    const m = /^(\d{1,6})(?:\.(\d{1,4}))?$/.exec(s.trim());
    if (!m) throw Error('汇率最多四位小数。');
    const value = BigInt(m[1]) * 10000n + BigInt((m[2] ?? '').padEnd(4, '0'));
    if (value < 1n || value > 1000000000n)
      throw Error('请核对人民币 / 美元汇率。');
    return value.toString();
  }
  function editor() {
    if (!record?.can_create || !record.models?.length) return;
    const r = page('创建费率草案');
    const prior = record.items.find((v) => v.status === 'approved') ?? {};
    const form = el('form');
    body.append(form);
    const effect = input(form, '生效时间（本地时区）', null, 'datetime-local');
    const quickBar = el('div', null, 'sheet-actions');
    quickBar.append(
      btn('生效时间 +65 分钟', () => {
        effect.value = localInput(new Date(Date.now() + 65 * 60000));
        dirty = true;
      }),
      btn('核验时间设为当前', () => {
        const nowStr = localInput(new Date());
        for (const [url, when] of sources) {
          if (!url.startsWith('tool_') || tools.some(([k]) => fields[k].value !== '0')) {
            fields[when].value = nowStr;
          }
        }
        dirty = true;
      }),
    );
    form.append(quickBar);
    const fx = input(
        form,
        '人民币 / 美元（最多四位小数）',
        prior.fx_cny_per_usd,
      ),
      note = input(form, '变更说明', null, 'textarea');
    const fields = {},
      links = el('fieldset');
    links.append(el('legend', '价格与汇率来源'));
    form.append(links);
    const defaults = {
      source_url: 'https://api-docs.deepseek.com/quick_start/pricing/',
      model_cny_source_url:
        'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
      fx_source_url: 'https://www.boc.cn/sourcedb/whpj/index.html',
    };
    for (const [url, when, label] of sources) {
      const required = !url.startsWith('tool_');
      fields[url] = input(
        links,
        label + '来源',
        prior[url] ?? defaults[url],
        'url',
        required,
      );
      fields[when] = input(
        links,
        label + '核验时间（本地时区）',
        null,
        'datetime-local',
        required,
      );
    }
    const items = record.models.map((name) => {
      const m = prior.items?.find((v) => v.model_name === name) ?? {},
        fieldset = el('fieldset');
      fieldset.append(el('legend', name));
      form.append(fieldset);
      return [
        name,
        Object.fromEntries(
          modelFields.map(([k, label]) => [
            k,
            input(fieldset, label, m[k], 'integer'),
          ]),
        ),
      ];
    });
    const tool = el('fieldset');
    tool.append(el('legend', '工具定价'));
    form.append(tool);
    for (const [k, label] of tools)
      fields[k] = input(tool, label, prior[k] ?? '0', 'integer');
    form.addEventListener('input', () => (dirty = true));
    const save = el('button', '核对并提交');
    save.type = 'submit';
    form.append(save);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      if (locked || question || !live(r)) return;
      try {
        const iso = (v) => {
          const d = new Date(v);
          if (!Number.isFinite(d.getTime()))
            throw Error('请填写完整的核验时间。');
          return d.toISOString();
        };
        const integer = (field, min = 0n, max = 9223372036854775807n) => {
          const s = field.value;
          if (!/^\d{1,19}$/.test(s) || BigInt(s) < min || BigInt(s) > max)
            throw Error(
              '请核对' + field.parentElement.firstChild.textContent + '。',
            );
          return BigInt(s).toString();
        };
        const draft = {
          effective_at: iso(effect.value),
          fx_cny_per_usd_scaled: scaled(fx.value),
          change_note: note.value.trim(),
        };
        for (const [k] of tools) draft[k] = integer(fields[k]);
        const enabled = tools.some(([k]) => draft[k] !== '0');
        for (const [url, when, label] of sources) {
          const required = !url.startsWith('tool_') || enabled;
          if (required && !fields[url].value.trim())
            throw Error('请填写' + label + '来源。');
          draft[url] = required ? fields[url].value.trim() : null;
          draft[when] = required ? iso(fields[when].value) : null;
        }
        draft.items = items.map(([model_name, controls]) => {
          const row = { model_name };
          for (const [k] of modelFields) {
            const range = k.endsWith('numerator')
              ? [1n, 1000000000n]
              : k.endsWith('denominator')
                ? [1n, 1000000n]
                : k.includes('_cny_')
                  ? [1n]
                  : [];
            row[k] = integer(controls[k], ...range);
          }
          return row;
        });
        if (!draft.change_note) throw Error('请填写变更说明。');
        ask(
          '提交 ' +
            draft.items.length +
            ' 个模型的费率草案，' +
            (record?.is_unique_super_admin
              ? '提交后你可在详情页直接审核通过？'
              : '供另一位复核人审核？'),
          async () => {
            if (!live(r) || locked) return;
            busy(true);
            try {
              const saved = await invoke({
                action: 'create',
                draft,
                confirmed: true,
              });
              if (!live(r)) return;
              await detail(saved.id);
            } catch (e) {
              if (live(r)) {
                if (/结果待核对/.test(err(e))) await uncertain(null, e);
                else fail(e);
              }
            } finally {
              if (live(r)) busy(false);
            }
          },
          '提交草案',
        );
      } catch (e) {
        status.textContent = err(e);
      }
    });
  }
  sheet.addEventListener('cancel', (e) => {
    e.preventDefault();
    leave(() => sheet.close());
  });
  function clear() {
    clearTimeout(timer);
    ++rev;
    scope = null;
    record = null;
    dirty = question = false;
    busy(false);
    body.replaceChildren();
    status.textContent = '';
  }
  sheet.addEventListener('close', () => {
    if (sheet.open) return;
    clear();
    if (opener?.isConnected) opener.focus();
  });
  window.addEventListener('prism:account-changed', () => {
    clear();
    if (sheet.open) sheet.close();
  });
  window.prismRateGovernance = Object.freeze({
    async open(trigger) {
      const hasModal = () => (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]'));
      if (hasModal()) return;
      const r = ++rev;
      opener = trigger;
      const who = await window.prismAccount.current().catch(() => null);
      if (r !== rev || hasModal()) return;
      if (!who?.scope) {
        window.prismAccount.open(trigger);
        return;
      }
      scope = who.scope;
      sheet.showModal();
      void list();
    },
  });
})();
