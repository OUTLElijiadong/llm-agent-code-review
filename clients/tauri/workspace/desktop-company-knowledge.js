(() => {
  'use strict';
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  const button = (name, action) => {
    const control = el('button', name);
    control.type = 'button';
    control.addEventListener('click', action);
    return control;
  };
  const sheet = el('dialog', null, 'app-sheet');
  sheet.id = 'company-knowledge';
  sheet.setAttribute('aria-labelledby', 'company-knowledge-title');
  const shell = el('section', null, 'library-shell'),
    header = el('header', null, 'library-toolbar');
  const heading = el('h2', '企业知识库');
  heading.id = 'company-knowledge-title';
  heading.tabIndex = -1;
  const close = button('关闭', () => leave(() => sheet.close()));
  const back = button('返回', () => leave(goBack));
  const status = el('p'),
    body = el('div');
  status.setAttribute('role', 'status');
  header.append(back, heading, close);
  shell.append(header, status, body);
  sheet.append(shell);
  document.body.append(sheet);

  let scope,
    enterprise,
    companies,
    opener,
    revision = 0,
    view,
    kind,
    query,
    cursor,
    trail;
  let dirty = false,
    locked = false,
    confirmation = false,
    manager = false;
  const invoke = (request) =>
    window.__TAURI__.core.invoke('workspace_company_knowledge', {
      scope,
      request,
    });
  const live = (rev) =>
    sheet.open && rev === revision && scope === window.prismAccount.scope();
  function busy(value) {
    locked = value;
    close.disabled = back.disabled = value;
    body.inert = value;
    if (value) sheet.setAttribute('aria-busy', 'true');
    else sheet.removeAttribute('aria-busy');
  }
  function screen(name, caption) {
    ++revision;
    view = name;
    dirty = false;
    confirmation = false;
    busy(false);
    heading.textContent = caption;
    back.hidden = name === 'companies';
    body.replaceChildren();
    status.textContent = '';
    heading.focus({ preventScroll: true });
    return revision;
  }
  function failure(error, retry) {
    const text = String(error?.message || error);
    status.textContent = text;
    if (/失效|没有.*权限|无权/.test(text)) {
      dirty = false;
      manager = false;
      body.replaceChildren();
      body.append(button('重新读取企业', () => void choose()));
    } else if (retry) body.append(button('重试', retry));
  }
  function leave(act) {
    if (locked || confirmation) return;
    if (!dirty) {
      act();
      return;
    }
    confirmation = true;
    const prev = document.activeElement;
    const existing = [...body.children];
    existing.forEach((node) => {
      node.hidden = true;
    });
    const prompt = el('section');
    prompt.append(el('p', '放弃未保存的修改？'));
    const cancel = button('继续编辑', () => {
      prompt.remove();
      existing.forEach((node) => {
        node.hidden = false;
      });
      confirmation = false;
      prev?.focus();
    });
    prompt.append(
      cancel,
      button('放弃修改', () => {
        dirty = false;
        confirmation = false;
        act();
      }),
    );
    body.append(prompt);
    cancel.focus();
  }
  function goBack() {
    if (view === 'companies') sheet.close();
    else if (view === 'list') void choose();
    else void list();
  }
  function resetList(type = 'entries') {
    kind = type;
    query = '';
    cursor = null;
    trail = [];
  }
  async function choose(preferred) {
    const rev = screen('companies', '企业知识库');
    enterprise = null;
    try {
      const rawCompanies = await invoke({ action: 'companies' });
      companies = Array.isArray(rawCompanies)
        ? rawCompanies
        : (Array.isArray(rawCompanies?.companies)
          ? rawCompanies.companies
          : (Array.isArray(rawCompanies?.items) ? rawCompanies.items : []));
      if (!live(rev)) return;
      const select = (row) => {
        enterprise = row.id;
        manager = ['owner', 'admin'].includes(row.role);
        resetList();
        void list();
      };
      if (preferred != null) {
        const row = Array.isArray(companies) ? companies.find((c) => String(c.id) === String(preferred)) : null;
        if (!row) throw Error('没有此企业的知识库权限。');
        select(row);
        return;
      }
      if (!companies.length) body.append(el('p', '尚未加入有效企业。'));
      for (const row of companies)
        body.append(button(row.name, () => select(row)));
    } catch (error) {
      if (live(rev)) failure(error, () => void choose(preferred));
    }
  }
  function field(name, input) {
    const label = el('label', name);
    label.append(input);
    return label;
  }
  function confirmRemove(row) {
    const rev = screen(
      'delete',
      '删除' + (kind === 'entries' ? '知识条目' : '附件'),
    );
    body.append(el('p', row.title || row.file_name));
    body.append(
      button('取消', () => void list()),
      button('确认删除', async () => {
        if (!live(rev) || locked) return;
        busy(true);
        try {
          await invoke({
            action: kind === 'entries' ? 'delete' : 'remove_attachment',
            enterprise,
            id: row.id,
            version: row.version,
          });
          if (live(rev)) {
            resetList(kind);
            await list('已删除。');
          }
        } catch (error) {
          if (live(rev)) failure(error);
        } finally {
          if (live(rev)) busy(false);
        }
      }),
    );
  }
  function editor(row) {
    const rev = screen('edit', row ? '编辑知识条目' : '新建知识条目');
    const form = el('form', null, 'library-form'),
      title = el('input'),
      content = el('textarea');
    title.value = row?.title || '';
    content.value = row?.content || '';
    title.maxLength = 200;
    content.maxLength = 50000;
    content.rows = 10;
    title.required = content.required = true;
    const save = el('button', '保存', 'primary');
    save.type = 'submit';
    form.append(field('标题', title), field('正文', content), save);
    body.append(form);
    title.focus();
    let signature, key;
    form.oninput = () => {
      dirty =
        title.value !== (row?.title || '') ||
        content.value !== (row?.content || '');
    };
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (locked || !live(rev)) return;
      const value = {
        title: title.value.trim(),
        content: content.value.trim(),
      };
      if (!value.title || !value.content) {
        status.textContent = '请输入标题和正文。';
        return;
      }
      if (signature !== JSON.stringify(value)) {
        signature = JSON.stringify(value);
        key = crypto.randomUUID();
      }
      busy(true);
      try {
        const persisted = await invoke(
          row
            ? {
                action: 'update',
                enterprise,
                id: row.id,
                version: row.version,
                ...value,
              }
            : { action: 'create', enterprise, key, ...value },
        );
        if (live(rev)) showDetail(persisted, '已保存。');
      } catch (error) {
        if (live(rev)) failure(error);
      } finally {
        if (live(rev)) busy(false);
      }
    };
  }
  function showDetail(row, message = '') {
    screen('detail', row.title);
    status.textContent = message;
    body.append(
      el('p', '版本 ' + row.version),
      el('pre', row.content, 'library-text'),
    );
    if (manager)
      body.append(
        button('编辑', () => editor(row)),
        button('删除', () => confirmRemove(row)),
      );
  }
  async function detail(row) {
    const rev = screen('detail', row.title);
    try {
      const doc = await invoke({ action: 'entry', enterprise, id: row.id });
      if (live(rev)) showDetail(doc);
    } catch (error) {
      if (live(rev)) failure(error, () => void detail(row));
    }
  }
  function upload() {
    const rev = screen('upload', '上传知识附件');
    const input = el('input');
    input.type = 'file';
    input.accept = '.txt,.md,.docx,.pdf';
    const send = button('上传', async () => {
      const file = input.files[0];
      if (!file || locked || !live(rev)) return;
      if (!file.size || file.size > 8 * 1024 * 1024) {
        status.textContent = '请选择不超过 8 MB 的非空附件。';
        return;
      }
      busy(true);
      try {
        const url = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = () => reject(Error('文件无法读取。'));
          reader.readAsDataURL(file);
        });
        if (!live(rev)) return;
        await invoke({
          action: 'upload',
          enterprise,
          filename: file.name,
          encoded: url.slice(url.indexOf(',') + 1),
          key: requestKey,
        });
        if (live(rev)) {
          resetList('attachments');
          await list('附件已上传。');
        }
      } catch (error) {
        if (live(rev)) failure(error);
      } finally {
        if (live(rev)) busy(false);
      }
    });
    let requestKey;
    send.disabled = true;
    input.onchange = () => {
      send.disabled = !input.files.length;
      dirty = !send.disabled;
      requestKey = crypto.randomUUID();
    };
    body.append(field('文件', input), send);
  }
  async function download(row) {
    const rev = revision;
    if (locked) return;
    busy(true);
    try {
      const data = await invoke({
        action: 'download',
        enterprise,
        id: row.id || row.attachment_id,
        filename: row.file_name,
      });
      if (live(rev)) status.textContent = data.saved ? '附件已保存。' : '';
    } catch (error) {
      if (live(rev)) failure(error);
    } finally {
      if (live(rev)) busy(false);
    }
  }
  async function list(notice = '') {
    const entTitle = (Array.isArray(companies) ? companies.find((c) => String(c.id) === String(enterprise))?.name : '') || '企业';
    const rev = screen(
      'list',
      entTitle + ' · 企业知识库',
    );
    try {
      const result = await invoke({
        action: kind,
        enterprise,
        query,
        before: cursor,
      });
      if (!live(rev)) return;
      manager = result.can_manage;
      status.textContent = notice;
      const choices = el('div', null, 'enterprise-native-tools');
      for (const [id, title] of [
        ['entries', '知识条目'],
        ['attachments', '附件'],
      ]) {
        const b = button(title, () => {
          resetList(id);
          void list();
        });
        b.setAttribute('aria-pressed', String(kind === id));
        choices.append(b);
      }
      if (manager)
        choices.append(
          kind === 'entries'
            ? button('新建条目', () => editor(null))
            : button('上传附件', upload),
        );
      const search = el('form', null, 'library-form'),
        input = el('input');
      input.type = 'search';
      input.value = query;
      input.maxLength = 100;
      const submit = el('button', '搜索');
      submit.type = 'submit';
      search.append(field('搜索知识库', input), submit);
      search.onsubmit = (event) => {
        event.preventDefault();
        query = input.value.trim();
        cursor = null;
        trail = [];
        void list();
      };
      body.append(choices, search);
      const rows = result.items,
        records = el('ul', null, 'enterprise-native-list');
      for (const row of rows) {
        const li = el('li');
        if (kind === 'entries')
          li.append(button(row.title, () => void detail(row)));
        else {
          li.append(el('strong', row.file_name));
          if (row.excerpt) li.append(el('p', row.excerpt));
          li.append(button('下载', () => void download(row)));
          if (manager && row.id)
            li.append(button('删除', () => confirmRemove(row)));
        }
        records.append(li);
      }
      if (rows.length) body.append(records);
      else body.append(el('p', query ? '没有匹配的结果。' : '暂无内容。'));
      if (trail.length)
        body.append(
          button('上一页', () => {
            cursor = trail.pop();
            void list();
          }),
        );
      if (result.more && rows.length)
        body.append(
          button('下一页', () => {
            trail.push(cursor);
            cursor = rows[rows.length - 1].id;
            void list();
          }),
        );
    } catch (error) {
      if (live(rev)) failure(error, () => void list());
    }
  }
  sheet.addEventListener('cancel', (e) => {
    e.preventDefault();
    leave(() => sheet.close());
  });
  sheet.addEventListener('close', () => {
    if (sheet.open) return;
    ++revision;
    scope = null;
    enterprise = null;
    companies = [];
    dirty = false;
    body.replaceChildren();
    status.textContent = '';
    heading.textContent = '企业知识库';
    if (opener?.isConnected) opener.focus();
  });
  window.addEventListener('prism:account-changed', () => {
    ++revision;
    busy(false);
    body.replaceChildren();
    dirty = false;
    scope = null;
    companies = [];
    if (sheet.open) sheet.close();
  });
  window.prismCompanyKnowledge = Object.freeze({
    async open(trigger, enterpriseId) {
      const hasModal = () => (window.prismPageHost ? window.prismPageHost.hasTrueModal() : document.querySelector('dialog[open]'));
      if (hasModal()) return;
      opener = trigger;
      const observed = ++revision;
      const who = await window.prismAccount.current().catch(() => null);
      if (revision !== observed || hasModal())
        return;
      if (!who?.scope) {
        window.prismAccount.open(trigger);
        return;
      }
      scope = who.scope;
      sheet.showModal();
      void choose(enterpriseId);
    },
  });
})();
