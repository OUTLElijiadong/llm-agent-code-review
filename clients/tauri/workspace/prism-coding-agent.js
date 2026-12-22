/* Prism Coding Agent — 客户端编程智能体循环
 * 用法（在小菱对话里）： `/code <任务>` 或 `编程任务：<任务>`；失败后 `继续编程任务` 可续跑。
 * 模型由后端 /api/coding-agent/step 提供（DeepSeek chat/completions）；工具在本地工作区执行。
 */
(() => {
  'use strict';
  const STORE = 'prism:coding-agent:task:v1';
  const MAX_STEPS = 12;

  const SYSTEM = [
    '你是 Prism 客户端内置的 Coding Agent（编程智能体），在用户当前打开的本地工作区里工作。',
    '你不能凭空声称改过文件：所有读/写/运行都必须通过工具，工具会返回真实结果。',
    '',
    '每次只输出一个 JSON 对象（不要 markdown 代码块、不要多余文字）：',
    '{"thought":"一句中文思考","action":"tool","tool":"read_file","args":{"path":"a.py"}}',
    '或',
    '{"thought":"完成判断","action":"final","answer":"给用户的中文最终答复（做了什么、测试结果、未完成就直说）"}',
    '',
    '可用工具：',
    '- list_files {"path":""} ：列出工作区文件（可按前缀过滤）',
    '- read_file {"path":"相对路径"} ：读取文件（改文件前必须先读）',
    '- search_text {"query":"关键词"} ：在工作区全文搜索',
    '- write_file {"path":"相对路径","content":"完整新内容"} ：整文件写入（会校验你已 read_file）',
    '- apply_edit {"path":"相对路径","old":"原文片段","new":"新片段"} ：精确替换（old 必须唯一出现，需先 read_file）',
    '- run_command {"command":"python3 ...","timeout_ms":60000} ：在工作区运行命令（白名单：python3/pytest/node/npm/cargo/git 等；危险命令会被拦）',
    '- git_status {} / git_diff {"path":"可选"}',
    '',
    '规则：',
    '1. 先探索再动手：先 list_files / read_file / search_text；不确定就读。',
    '2. 修改前必须先 read_file；一次只做一件事。',
    '3. 运行测试/程序验证；失败就看错误、改代码、再跑，直至通过。',
    '4. 不要重复执行同一条失败命令；换一个办法。',
    '5. 最多 12 步；做完用 action=final 如实汇报（含运行了什么、真实输出、改了哪些文件）。',
    '6. 不要删除用户数据，不要执行危险/破坏性命令；不确定就说明并停下。',
  ].join('\n');

  let running = false;

  function readState() {
    try { return JSON.parse(localStorage.getItem(STORE) || 'null'); } catch { return null; }
  }
  function writeState(st) {
    try { localStorage.setItem(STORE, JSON.stringify(st)); } catch { /* ignore */ }
  }
  function clearState() {
    try { localStorage.removeItem(STORE); } catch { /* ignore */ }
  }

  function call(request) {
    const scope = window.prismAccount?.scope?.() || '';
    return window.__TAURI__.core.invoke('workspace_coding_agent', { request: { ...request, scope } });
  }

  function parseDecision(content) {
    let text = String(content || '').trim();
    if (text.startsWith('```')) text = text.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '').trim();
    try { return JSON.parse(text); } catch { /* fallthrough */ }
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { return JSON.parse(text.slice(start, end + 1)); } catch { /* ignore */ }
    }
    return null;
  }

  function clip(s, n) {
    s = String(s ?? '');
    return s.length > n ? s.slice(0, n) + `\n…（已截断，共 ${s.length} 字符）` : s;
  }

  async function exec(command, timeout_ms) {
    return call({ action: 'exec', command, timeout_ms: timeout_ms || 60000 });
  }

  async function runTool(name, args, ctx) {
    const a = args && typeof args === 'object' ? args : {};
    try {
      switch (name) {
        case 'list_files': {
          const snap = ctx.snapshot || (ctx.snapshot = await call({ action: 'snapshot', limit: 400 }));
          let files = Array.isArray(snap.files) ? snap.files : [];
          const prefix = String(a.path || '').replace(/^\.\//, '');
          if (prefix) files = files.filter((f) => f === prefix || f.startsWith(prefix.replace(/\/?$/, '/')));
          return { ok: true, text: clip(JSON.stringify({ total: snap.total, truncated: snap.truncated, files: files.slice(0, 200) }, null, 0), 12000) };
        }
        case 'read_file': {
          const path = String(a.path || '').trim();
          if (!path) return { ok: false, text: '缺 path' };
          try {
            const content = await window.__TAURI__.core.invoke('workspace_read', { relative: path });
            ctx.read.add(path);
            return { ok: true, text: clip(content, 20000) };
          } catch (e) {
            return { ok: false, text: '读取失败：' + String(e?.message || e) + '。若这是新文件，不需要先 read_file，可直接 write_file 创建。' };
          }
        }
        case 'search_text': {
          const r = await window.__TAURI__.core.invoke('workspace_search_text', { query: String(a.query || ''), maxResults: 20 });
          return { ok: true, text: clip(JSON.stringify(r?.matches || r || []), 8000) };
        }
        case 'write_file': {
          const path = String(a.path || '').trim();
          if (!path) return { ok: false, text: '缺 path' };
          let exists = true;
          let old = '';
          try { old = await window.__TAURI__.core.invoke('workspace_read', { relative: path }); } catch { exists = false; }
          if (exists && !ctx.read.has(path)) return { ok: false, text: `文件已存在：请先 read_file ${path} 再写入。` };
          const next = String(a.content ?? '');
          await call({ action: 'write_file', path, content: next });
          if (exists && ctx.backups) ctx.backups[path] = old;
          ctx.changed.add(path);
          return { ok: true, text: `已${exists ? '写入' : '创建'} ${path}（${next.length} 字符）。` };
        }
        case 'apply_edit': {
          const path = String(a.path || '').trim();
          const oldText = String(a.old ?? '');
          const newText = String(a.new ?? '');
          if (!path || !oldText) return { ok: false, text: '缺 path/old' };
          if (!ctx.read.has(path)) return { ok: false, text: `请先 read_file ${path} 再修改。` };
          const cur = await window.__TAURI__.core.invoke('workspace_read', { relative: path });
          const first = cur.indexOf(oldText);
          if (first < 0) return { ok: false, text: 'old 片段在文件中未找到（可能已被改过）。请重新 read_file 查看当前内容。' };
          if (cur.indexOf(oldText, first + 1) >= 0) return { ok: false, text: 'old 片段出现多次，请提供更长的唯一定位片段。' };
          const next = cur.slice(0, first) + newText + cur.slice(first + oldText.length);
          await call({ action: 'write_file', path, content: next });
          if (ctx.backups) ctx.backups[path] = cur;
          ctx.changed.add(path);
          return { ok: true, text: `已修改 ${path}。` };
        }
        case 'run_command': {
          const res = await exec(String(a.command || ''), Number(a.timeout_ms) || 60000);
          if (!res) return { ok: false, text: '命令无返回' };
          return { ok: Boolean(res.ok), text: JSON.stringify({ exit_code: res.exit_code, timed_out: res.timed_out, duration_ms: res.duration_ms, output: clip(res.output, 12000) }) };
        }
        case 'git_status': {
          const res = await exec('git status --short', 15000);
          return { ok: true, text: clip(res.output || '', 4000) };
        }
        case 'git_diff': {
          const cmd = a.path ? `git diff -- ${JSON.stringify(String(a.path))}` : 'git diff';
          const res = await exec(cmd, 15000);
          return { ok: true, text: clip(res.output || '', 6000) };
        }
        default:
          return { ok: false, text: `未知工具「${name}」。可用：list_files, read_file, search_text, write_file, apply_edit, run_command, git_status, git_diff。` };
      }
    } catch (err) {
      return { ok: false, text: '工具执行失败：' + String(err?.message || err) };
    }
  }

  function userPrompt(task, snapshot) {
    const files = Array.isArray(snapshot?.files) ? snapshot.files : [];
    return [
      '任务：' + task,
      '',
      '工作区文件（共 ' + (snapshot?.total ?? files.length) + ' 个，最多列 200 个）：',
      files.slice(0, 200).join('\n') || '(空)',
      '',
      '现在请开始：一次只输出一个 JSON 决策。',
    ].join('\n');
  }

  function matches(text) {
    const t = String(text || '').trim();
    return /^\/code(?:\s|$)/i.test(t) || /^编程任务[:：\s]/.test(t) || /^(?:继续|恢复)编程任务[。!！\s]*$/.test(t);
  }

  async function run(text) {
    const raw = String(text || '').trim();
    const resume = /^(?:继续|恢复)编程任务/.test(raw);
    let state = null;
    if (resume) {
      state = readState();
      if (!state || !Array.isArray(state.messages)) {
        return { answer: '没有可继续的编程任务。说「/code 任务描述」开始一个新任务。', status: 'completed', tool_calls: [] };
      }
      if (state.status === 'completed') {
        state.status = 'running';
      }
    } else {
      const task = raw.replace(/^\/code\s*/i, '').replace(/^编程任务[:：\s]*/, '').trim();
      if (!task) return { answer: '用法：`/code 你的开发任务` 或 `编程任务：...`。', status: 'completed', tool_calls: [] };
      let snapshot;
      try { snapshot = await call({ action: 'snapshot', limit: 400 }); }
      catch (err) {
        return { answer: '无法打开本地工作区：' + String(err?.message || err) + '\n请先在工作台点「本地工作区」打开一个本地项目文件夹，再用 /code 下任务。', status: 'completed', tool_calls: [] };
      }
      state = {
        task,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: userPrompt(task, snapshot) },
        ],
        steps: [],
        changed: [],
        backups: {},
        status: 'running',
        created_at: Date.now(),
        snapshot: { total: snapshot.total, files: (snapshot.files || []).slice(0, 200) },
      };
      writeState(state);
    }

    if (running) return { answer: '已有一个编程任务在运行中，请稍候。', status: 'completed', tool_calls: [] };
    running = true;
    const ctx = { snapshot: state.snapshot ? { files: state.snapshot.files, total: state.snapshot.total, truncated: false } : null, read: new Set(), changed: new Set(state.changed || []), backups: state.backups || (state.backups = {}) };
    // 让 read 集合包含已读过的路径（续跑时从消息里恢复不了，就允许重新 read）
    try {
      for (const step of state.steps || []) if (step.tool === 'read_file' && step.args?.path) ctx.read.add(step.args.path);
    } catch { /* ignore */ }

    let finalAnswer = '';
    let failedNote = '';
    let stepIdx = (state.steps || []).length;
    const stepCeiling = stepIdx + MAX_STEPS; // 0.27.86: 每次续跑再给 MAX_STEPS 步（原先 stepIdx<12 导致停在12步后「继续编程任务」永远不跑）
    try {
      for (; stepIdx < stepCeiling; stepIdx++) {
        const res = await call({ action: 'step', messages: state.messages, step: stepIdx });
        if (!res || res.ok === false) {
          failedNote = '模型调用失败：' + String(res?.error || '无响应');
          break;
        }
        const content = String(res.content || '');
        state.messages.push({ role: 'assistant', content });
        let d = parseDecision(content);
        if (!d || typeof d !== 'object') {
          state.messages.push({ role: 'user', content: '你的上一条不是合法 JSON。请只输出一个 JSON 对象：{"thought":"...","action":"tool","tool":"...","args":{...}} 或 {"action":"final","answer":"..."}' });
          writeState(state);
          continue;
        }
        if (d.action === 'final' || (typeof d.answer === 'string' && !d.tool)) {
          finalAnswer = String(d.answer || d.thought || '任务完成。');
          state.status = 'completed';
          break;
        }
        const tool = String(d.tool || '');
        const args = d.args && typeof d.args === 'object' ? d.args : {};
        const outcome = await runTool(tool, args, ctx);
        const rec = {
          step: stepIdx + 1,
          thought: String(d.thought || '').slice(0, 400),
          tool,
          args,
          ok: outcome.ok,
          result: clip(outcome.text, 4000),
        };
        state.steps.push(rec);
        if (outcome.ok && (tool === 'write_file' || tool === 'apply_edit')) ctx.changed.add(String(args.path || ''));
        state.changed = Array.from(ctx.changed);
        state.backups = ctx.backups;
        state.messages.push({ role: 'user', content: `[工具 ${tool} ${outcome.ok ? '成功' : '失败'}]\n${outcome.text}` });
        writeState(state);
        state.snapshot = null;
      }
    } catch (err) {
      failedNote = '编程任务异常：' + String(err?.message || err);
    } finally {
      running = false;
    }

    if (!finalAnswer && !failedNote) {
      failedNote = `已达到 ${MAX_STEPS} 步上限，任务尚未收尾。已保存进度；说「继续编程任务」可接着做。`;
      state.status = 'paused';
    } else if (failedNote) {
      state.status = state.status === 'completed' ? 'completed' : 'paused';
    }
    writeState(state);

    const changed = Array.from(ctx.changed);
    const lines = [];
    lines.push(finalAnswer || failedNote);
    if (changed.length) lines.push('\n修改过的文件：' + changed.join('、'));
    lines.push('\n本次共执行 ' + (state.steps || []).length + ' 个工具步骤。');
    const tool_calls = (state.steps || []).map((s, i) => ({
      name: 'coding_' + (s.tool || 'tool'),
      label: `步骤 ${s.step || i + 1} · ${s.tool || 'tool'}`,
      status: s.ok ? 'completed' : 'failed',
      summary: clip(String(s.thought || '') + (s.ok ? '' : ' · 失败'), 160),
    }));
    return { answer: lines.join('\n'), status: 'completed', tool_calls };
  }

  window.prismCodingAgent = Object.freeze({
    matches,
    run,
    getState: readState,
    clearState,
  });
})();
