((root) => {
  'use strict';

  const PREFS_KEY = 'prism:butler:prefs';
  const GIT_DISMISS_KEY = 'prism:butler:gitPromptDismissed';
  const ALLOWED_BACKEND_KEYS = ['reply_style', 'review_focus', 'cursor_mode', 'custom_note'];
  const DEFAULT_PREFS = Object.freeze({
    reply_style: 'concise',
    review_focus: 'balanced',
    cursor_mode: 'silent',
    autonomy_level: 'L1',
    custom_note: '',
  });

  function readStorage(key, fallback = '') {
    try {
      return root.localStorage?.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }

  function writeStorage(key, value) {
    try {
      root.localStorage?.setItem(key, value);
    } catch {
      /* ignore */
    }
  }

  function sanitizePrefs(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const reply_style = ['concise', 'detailed', 'coach'].includes(src.reply_style) ? src.reply_style : 'concise';
    const review_focus = ['security', 'performance', 'maintainability', 'balanced'].includes(src.review_focus)
      ? src.review_focus
      : 'balanced';
    const cursor_mode = src.cursor_mode === 'guided' ? 'guided' : 'silent';
    const autonomy_level = ['L0', 'L1', 'L2'].includes(src.autonomy_level) ? src.autonomy_level : 'L1';
    const custom_note = String(src.custom_note || '').replace(/[\r\n\u0000-\u001f]+/g, ' ').trim().slice(0, 200);
    return { reply_style, review_focus, cursor_mode, autonomy_level, custom_note };
  }

  function getPrefs() {
    try {
      const raw = readStorage(PREFS_KEY, '');
      const parsed = raw ? JSON.parse(raw) : null;
      const clean = sanitizePrefs(parsed);
      if (root.prismVirtualCursor?.getMode) {
        clean.cursor_mode = root.prismVirtualCursor.getMode() === 'guided' ? 'guided' : 'silent';
      }
      return clean;
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  function savePrefs(patch) {
    const merged = sanitizePrefs({ ...getPrefs(), ...(patch || {}) });
    writeStorage(PREFS_KEY, JSON.stringify(merged));
    if (patch && 'cursor_mode' in patch && root.prismVirtualCursor?.setMode) {
      root.prismVirtualCursor.setMode(merged.cursor_mode);
    }
    if (root.dispatchEvent && typeof root.CustomEvent === 'function') {
      root.dispatchEvent(new root.CustomEvent('prism:butler-prefs-changed', { detail: merged }));
    }
    return merged;
  }

  function getBackendPrefs(rawPrefs) {
    const clean = sanitizePrefs(rawPrefs || getPrefs());
    const out = {};
    for (const k of ALLOWED_BACKEND_KEYS) out[k] = clean[k];
    return out;
  }

  function formatTranscriptMarkdown(turns = [], meta = {}) {
    const list = Array.isArray(turns) ? turns : [];
    const header = [
      `# ${meta.title || '小菱代码审查对话记录'}`,
      '',
      `- 导出时间：${meta.exportedAt || new Date().toISOString()}`,
      meta.workspace ? `- 工作区：${meta.workspace}` : '',
      '',
      '---',
      '',
    ].filter(Boolean);
    const body = [];
    for (const t of list) {
      if (!t || typeof t !== 'object') continue;
      if (t.user_text) {
        body.push('## 我', '', String(t.user_text).trim(), '');
      }
      const reply = String(t.answer || t.output_text || t.error || '').trim();
      if (reply) {
        body.push('## 小菱', '', reply, '');
      }
      if (Array.isArray(t.tool_calls) && t.tool_calls.length) {
        body.push('**执行步骤：**');
        for (const tc of t.tool_calls) {
          body.push(`- \`${tc.name || 'tool'}\` · ${tc.status || 'completed'}${tc.summary ? `：${tc.summary}` : ''}`);
        }
        body.push('');
      }
      body.push('---', '');
    }
    return [...header, ...body].join('\n');
  }

  function exportTranscriptMarkdown(turns, meta = {}) {
    if (typeof document === 'undefined') return '';
    const md = formatTranscriptMarkdown(turns, meta);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    a.href = url;
    a.download = `prism-xiaoling-${stamp}.md`;
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    root.prismUX?.hud?.('file', '已导出 Markdown 对话记录');
    return md;
  }

  function el(tag, cls = '', text = '') {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
  }

  function renderButlerTimeline(steps) {
    const list = Array.isArray(steps) ? steps : [];
    if (!list.length || typeof document === 'undefined') return null;
    const box = el('div', 'prism-butler-timeline');
    box.setAttribute('aria-label', '小菱执行轨迹');
    for (const step of list) {
      const row = el('div', `prism-butler-step is-${step.status || 'completed'}`);
      const badge = el('span', 'prism-butler-step-badge', step.badge || (step.status === 'failed' ? '失败' : '完成'));
      const title = el('strong', 'prism-butler-step-title', step.title || step.name || '本地工具');
      const detail = el('span', 'prism-butler-step-detail', step.detail || '');
      row.append(badge, title, detail);
      box.append(row);
    }
    return box;
  }

  function renderDenialRecoveryCard(recovery, onFollowUp) {
    if (!recovery || typeof recovery !== 'object' || typeof document === 'undefined') return null;
    const card = el('div', 'prism-denial-card');
    card.setAttribute('role', 'note');
    const head = el('div', 'prism-denial-head');
    head.append(
      el('span', 'prism-denial-badge', '小菱管家贴士'),
      el('strong', '', recovery.title || '换个方式帮你推进'),
    );
    const body = el('p', 'prism-denial-msg', recovery.butler_message || recovery.reason_plain || recovery.message || '当前账号暂未开通该操作的直接执行权限，可以通过下面的安全替代路径继续。');
    card.append(head, body);
    const alts = Array.isArray(recovery.alternatives) ? recovery.alternatives : [];
    if (alts.length) {
      const actions = el('div', 'prism-denial-actions');
      for (const alt of alts) {
        if (!alt?.label) continue;
        const btn = el('button', 'prism-mini-chip', alt.label);
        btn.type = 'button';
        btn.title = alt.description || alt.label;
        btn.addEventListener('click', async () => {
          const kind = String(alt.action_kind || (alt.route ? 'navigate' : 'ask_butler'));
          const target = String(alt.target || alt.route || '');
          if (kind === 'navigate' && target) {
            if (target === 'local-workspace') void root.prismLocalWorkspace?.focusOrChoose?.();
            else root.prismSections?.open?.(btn, target);
            return;
          }
          if (kind === 'copy_command' && target) {
            void root.prismDiff?.copyClipboard?.(target);
            root.prismUX?.hud?.('copy', `已复制指令：${target}`);
            return;
          }
          if (kind === 'escalate_council') {
            btn.disabled = true;
            btn.textContent = '转交中…';
            try {
              const res = await invokeIpc('workspace_butler_council', {
                scope: root.prismAccount?.scope?.() || '',
                action: 'escalate',
                payload: {
                  permission: String(recovery.permission || target || 'restricted_action'),
                  reason: String(recovery.reason_plain || recovery.butler_message || recovery.message || ''),
                  handoff_template: String(recovery.handoff_template || ''),
                },
              });
              btn.textContent = '已转交协同群';
              root.dispatchEvent?.(new root.CustomEvent('prism:butler-escalation-created'));
              root.prismUX?.hud?.('sparkles', res?.deduped ? '30 秒内已投递过同类协同请求' : '已一键转交管理员小菱协同群');
            } catch (err) {
              btn.disabled = false;
              btn.textContent = alt.label;
              root.prismUX?.toast?.(typeof err === 'string' ? err : '转交协同群失败，请稍后重试', 'warn');
            }
            return;
          }
          if (typeof onFollowUp === 'function') {
            onFollowUp(target || alt.description || `请按这个思路协助我：${alt.label}`);
          } else {
            root.dispatchEvent(new root.CustomEvent('prism:open-report-question', {
              detail: { text: target || alt.description || `请用我有权限的方式协助完成：${alt.label}` },
            }));
          }
        });
        actions.append(btn);
      }
      card.append(actions);
    }
    return card;
  }

  async function invokeIpc(cmd, args) {
    const invoke = root.__TAURI__?.core?.invoke;
    if (!invoke) throw new Error('当前环境不支持本地工作区命令');
    return invoke(cmd, args);
  }

  async function runAuditChanges() {
    const timeline = [];
    const git = await invokeIpc('workspace_git_status', {});
    if (!git?.available) {
      timeline.push({ title: '检查 Git 状态', status: 'failed', detail: '当前工作区未初始化 Git 仓库' });
      return {
        handled: true,
        timeline,
        answer: '当前打开的目录不是 Git 仓库。你可以改用 `/scan-project` 让小菱扫描整个项目源码，或按 `⌘P` 打开单个文件做本地预检。',
      };
    }
    const modified = Array.isArray(git.modified) ? git.modified : [];
    timeline.push({
      title: `读取 Git 状态 (${git.branch || 'HEAD'})`,
      status: 'completed',
      detail: `发现 ${modified.length} 个未提交改动文件`,
    });
    if (!modified.length) {
      return {
        handled: true,
        timeline,
        answer: `当前分支 \`${git.branch || 'HEAD'}\` 工作树干净，暂未检测到未提交改动。`,
      };
    }
    const paths = modified.slice(0, 25).map((m) => m.path);
    const batch = await invokeIpc('workspace_batch_review', { relativePaths: paths });
    timeline.push({
      title: '本地规则批量预检',
      status: 'completed',
      detail: `扫描 ${batch.total_files} 个改动文件 · ${batch.total_findings} 条规则发现`,
    });
    const lines = [
      `已完成分支 \`${git.branch || 'HEAD'}\` 的未提交变更预检（共 ${batch.total_files} 个文件，发现 ${batch.total_findings} 条问题）：`,
      '',
    ];
    for (const item of (batch.items || []).slice(0, 12)) {
      if (item.error) {
        lines.push(`- \`${item.path}\`：读取跳过（${item.error}）`);
      } else if (item.findings?.length) {
        const preview = item.findings.slice(0, 3).map((f) => `L${f.line} ${f.message}`).join('；');
        lines.push(`- **${item.path}**（${item.findings.length} 条）：${preview}`);
      } else {
        lines.push(`- \`${item.path}\`：通过本地预检`);
      }
    }
    return { handled: true, timeline, answer: lines.join('\n') };
  }

  async function runScanProject(query) {
    const timeline = [];
    const listed = await invokeIpc('workspace_list_files', { query: query || null, limit: 20 });
    const files = Array.isArray(listed?.files) ? listed.files : [];
    timeline.push({
      title: '递归索引工作区文件',
      status: 'completed',
      detail: `扫描 ${listed?.scanned || 0} 个文件，命中 ${files.length} 项`,
    });
    const targets = files.filter((f) => f.editable).slice(0, 12).map((f) => f.path);
    if (!targets.length) {
      return {
        handled: true,
        timeline,
        answer: query
          ? `在工作区中未找到与「${query}」匹配的可审查源码文件。`
          : '当前工作区暂无可批量预检的文本源码文件。',
      };
    }
    const batch = await invokeIpc('workspace_batch_review', { relativePaths: targets });
    timeline.push({
      title: '多文件规则体检',
      status: 'completed',
      detail: `检查 ${batch.total_files} 个核心文件 · 发现 ${batch.total_findings} 条线索`,
    });
    const hits = (batch.items || []).filter((i) => i.findings?.length);
    const lines = [
      `已抽样体检 ${batch.total_files} 个项目文件${query ? `（筛选词：\`${query}\`）` : ''}：`,
      '',
      ...(hits.length
        ? hits.map((h) => `- **${h.path}**（${h.findings.length} 条）：${h.findings.slice(0, 2).map((f) => `L${f.line} ${f.message}`).join('；')}`)
        : ['- 未命中高风险本地静态规则，核心源码状态良好。']),
    ];
    return { handled: true, timeline, answer: lines.join('\n') };
  }

  async function runFindCommand(keyword) {
    if (!keyword) {
      return {
        handled: true,
        timeline: [],
        answer: '请在 `/find` 后输入要检索的关键词，例如 `/find auth_token`。',
      };
    }
    const res = await invokeIpc('workspace_search_text', { query: keyword, maxResults: 30 });
    const hits = Array.isArray(res?.matches) ? res.matches : (Array.isArray(res?.results) ? res.results : []);
    const timeline = [{
      title: `全文检索 "${keyword}"`,
      status: 'completed',
      detail: `命中 ${hits.length} 处匹配`,
    }];
    if (!hits.length) {
      return { handled: true, timeline, answer: `当前工作区中未检索到 \`${keyword}\`。` };
    }
    const lines = [
      `在当前工作区找到 ${hits.length} 处包含 \`${keyword}\` 的位置：`,
      '',
      ...hits.slice(0, 12).map((h) => {
        const snippet = String(h.preview ?? h.line_text ?? h.snippet ?? h.text ?? '').trim().slice(0, 100);
        const loc = `\`${h.path || h.relative}:${h.line}\``;
        return snippet ? `- ${loc}：${snippet}` : `- ${loc}`;
      }),
    ];
    return { handled: true, timeline, answer: lines.join('\n') };
  }

  function clipPromptUtf8(text, maxBytes = 3400) {
    const raw = String(text ?? '');
    if (typeof TextEncoder === 'undefined') return raw.slice(0, maxBytes);
    const enc = new TextEncoder();
    if (enc.encode(raw).byteLength <= maxBytes) return raw;
    let lo = 0;
    let hi = raw.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (enc.encode(raw.slice(0, mid)).byteLength <= maxBytes) lo = mid;
      else hi = mid - 1;
    }
    return raw.slice(0, lo);
  }

  function extractSearchKeywords(goal) {
    const raw = String(goal || '').trim();
    if (!raw) return [];
    const seen = new Set();
    const out = [];
    const push = (token) => {
      const clean = String(token || '').trim().replace(/^['"`(]+|['"`),.:;!?。！？]+$/g, '');
      if (!clean || clean.length < 2) return;
      const lower = clean.toLowerCase();
      if (seen.has(lower)) return;
      seen.add(lower);
      out.push(clean);
    };
    for (const m of raw.matchAll(/[A-Za-z0-9_./-]{3,80}/g)) {
      push(m[0]);
    }
    const stopWords = new Set(['怎么', '如何', '帮我', '检查', '分析', '一下', '这个', '为什么', '定位', '修复', '问题', '代码', '逻辑']);
    for (const m of raw.matchAll(/[\u4e00-\u9fa5]{2,8}/g)) {
      if (!stopWords.has(m[0])) push(m[0]);
    }
    return out.slice(0, 4);
  }

  function extractAtMentions(text) {
    const raw = String(text || '');
    const seen = new Set();
    const out = [];
    const re = /(^|[^A-Za-z0-9_.])@(current-file|git-diff|[A-Za-z0-9_.\-/]{2,200})/g;
    let match;
    while ((match = re.exec(raw)) !== null) {
      const token = String(match[2] || '').replace(/[),.:;!?。！？]+$/g, '');
      if (!token || token.startsWith('/') || token.startsWith('~') || token.includes('\\') || token.includes('..')) continue;
      const key = token.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      if (token === 'current-file') out.push({ raw: `@${token}`, kind: 'current', value: token });
      else if (token === 'git-diff') out.push({ raw: `@${token}`, kind: 'git', value: token });
      else out.push({ raw: `@${token}`, kind: 'file', value: token });
    }
    return out;
  }

  function computeMatchReadWindow(matchLines, totalLines, radius = 35) {
    const total = Math.max(1, Number(totalLines) || 1);
    const valid = Array.from(
      new Set(
        (Array.isArray(matchLines) ? matchLines : [])
          .map((n) => Number(n))
          .filter((n) => Number.isInteger(n) && n >= 1 && n <= total),
      ),
    ).sort((a, b) => a - b);
    if (!valid.length) {
      return { startLine: 1, endLine: Math.min(total, 110) };
    }
    const anchor = valid[Math.floor(valid.length / 2)];
    const startLine = Math.max(1, anchor - radius);
    const endLine = Math.min(total, Math.max(startLine + 20, anchor + radius));
    return { startLine, endLine };
  }

  function classifyNaturalLocalIntent(text) {
    const raw = String(text || '').trim();
    if (!raw || raw.startsWith('/')) return 'none';
    if (/(?:跑一下|运行|执行).{0,16}(?:单测|单元测试|测试|pytest|vitest|cargo\s+test|npm\s+test|go\s+test)/i.test(raw)) {
      return 'verify';
    }
    if (/(?:审查|预检|检查|看看).{0,14}(?:git|未提交|本次改动|最近改动|变更|diff)/i.test(raw)) {
      return 'audit_changes';
    }
    if (raw.length >= 6 && /(?:排查|定位|为什么|报错|bug|修复|重构|追踪|调用链|哪一行|哪个文件|在哪定义)/i.test(raw)) {
      return 'codex';
    }
    return 'none';
  }

  async function runCodexLoop(goal, extraPaths = []) {
    const cleanGoal = String(goal || '').trim();
    if (!cleanGoal) {
      return {
        handled: true,
        timeline: [],
        answer: '请在 `/codex` 后描述要分析或修复的问题，例如 `/codex 排查登录态过期与 token 刷新逻辑`。',
      };
    }
    const timeline = [];
    const git = await invokeIpc('workspace_git_status', {}).catch(() => null);
    const modified = Array.isArray(git?.modified) ? git.modified.map((m) => m.path).filter(Boolean) : [];
    timeline.push({
      title: git?.available ? `采集 Git 工作树 (${git.branch || 'HEAD'})` : '检查本地工作区',
      status: 'completed',
      detail: git?.available ? `${modified.length} 个未提交改动` : '按源码索引继续检索',
    });

    const keywords = extractSearchKeywords(cleanGoal);
    const candidateScore = new Map();
    const matchedLinesByPath = new Map();
    const bump = (path, score, lineNum = 0) => {
      if (!path) return;
      candidateScore.set(path, (candidateScore.get(path) || 0) + score);
      if (Number.isInteger(lineNum) && lineNum > 0) {
        const list = matchedLinesByPath.get(path) || [];
        list.push(lineNum);
        matchedLinesByPath.set(path, list);
      }
    };
    for (const ep of Array.isArray(extraPaths) ? extraPaths : []) {
      bump(ep, 10);
    }
    const activePath = root.prismLocalWorkspace?.activeFilePath?.() || '';
    if (activePath) bump(activePath, 6);
    modified.slice(0, 8).forEach((p) => bump(p, 4));

    let totalHits = 0;
    for (const kw of keywords.slice(0, 3)) {
      const res = await invokeIpc('workspace_search_text', { query: kw, maxResults: 25 }).catch(() => null);
      const hits = Array.isArray(res?.matches) ? res.matches : (Array.isArray(res?.results) ? res.results : []);
      totalHits += hits.length;
      for (const h of hits) {
        bump(h.path || h.relative, 3, Number(h.line) || 0);
      }
    }
    if (candidateScore.size < 3) {
      const listed = await invokeIpc('workspace_list_files', { query: keywords[0] || null, limit: 15 }).catch(() => null);
      const files = Array.isArray(listed?.files) ? listed.files : [];
      for (const f of files.filter((x) => x.editable).slice(0, 5)) {
        bump(f.path, 1);
      }
    }
    timeline.push({
      title: `跨文件检索 (${keywords.slice(0, 3).join(', ') || '核心文件'})`,
      status: 'completed',
      detail: `命中 ${totalHits} 处引用 · 锁定 ${candidateScore.size} 个候选文件`,
    });

    const rankedPaths = [...candidateScore.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([p]) => p);

    if (!rankedPaths.length) {
      return {
        handled: true,
        timeline,
        answer: `未在当前工作区找到与「${cleanGoal}」相关的源码文件，可先按 \`⌘P\` 打开目标文件或缩小关键词重试。`,
      };
    }

    const batch = await invokeIpc('workspace_batch_review', { relativePaths: rankedPaths }).catch(() => null);
    timeline.push({
      title: '本地静态规则与智能窗口切片读取',
      status: 'completed',
      detail: `读取 ${rankedPaths.length} 个关键文件 · ${batch?.total_findings || 0} 条规则提示`,
    });

    const sections = [
      `[Codex 本地多步侦察上下文] 目标：${cleanGoal}`,
      git?.available ? `Git(${git.branch || 'HEAD'}): 未提交文件 ${modified.slice(0, 8).join(', ') || '无'}` : '',
    ].filter(Boolean);

    const findingMap = new Map();
    for (const item of batch?.items || []) {
      if (item?.path && Array.isArray(item.findings) && item.findings.length) {
        findingMap.set(item.path, item.findings.slice(0, 4));
      }
    }

    let remainingBytes = 5000;
    for (const rel of rankedPaths) {
      if (remainingBytes < 350) break;
      const hitLines = matchedLinesByPath.get(rel) || [];
      const win = hitLines.length
        ? computeMatchReadWindow(hitLines, hitLines[0] + 500, 40)
        : { startLine: 1, endLine: 110 };
      const slice = await invokeIpc('workspace_read_range', {
        relativePath: rel,
        startLine: win.startLine,
        endLine: win.endLine,
      }).catch(() => null);
      if (!slice?.text) continue;
      const fList = findingMap.get(rel);
      const fNote = fList ? ` | 本地规则: ${fList.map((f) => `L${f.line} ${f.message}`).join('; ')}` : '';
      const clipped = clipPromptUtf8(slice.text, Math.min(1250, remainingBytes));
      const block = `\n### ${rel} (L${slice.start_line}-${slice.end_line}/${slice.total_lines}${fNote})\n\`\`\`\n${clipped}\n\`\`\``;
      sections.push(block);
      remainingBytes -= typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(block).byteLength : block.length;
    }
    sections.push('\n请基于以上本地实证给出根因定位、影响范围与可直接落地的最小修改代码（用 ``` 代码块包裹，若涉及多文件请在每个代码块前写清相对路径以支持批量 Hunk Diff 应用）。');
    return {
      handled: false,
      timeline,
      rewrittenPrompt: clipPromptUtf8(sections.join('\n'), 5800),
    };
  }

  async function enrichNaturalPrompt(text) {
    if (typeof document === 'undefined') return null;
    if (document.body?.classList?.contains('prism-role-admin')) return null;
    if (document.getElementById('workspace')?.hidden) return null;
    if (getPrefs().autonomy_level === 'L0') return null;

    const mentions = extractAtMentions(text);
    if (mentions.length) {
      const explicitPaths = [];
      for (const m of mentions) {
        if (m.kind === 'current') {
          const ap = root.prismLocalWorkspace?.activeFilePath?.() || '';
          if (ap) explicitPaths.push(ap);
        } else if (m.kind === 'git') {
          const git = await invokeIpc('workspace_git_status', {}).catch(() => null);
          for (const item of (git?.modified || []).slice(0, 4)) {
            if (item?.path) explicitPaths.push(item.path);
          }
        } else {
          explicitPaths.push(m.value);
        }
      }
      return await runCodexLoop(text, explicitPaths);
    }

    const intent = classifyNaturalLocalIntent(text);
    if (intent === 'verify') return await runVerifyCommand('');
    if (intent === 'audit_changes') return await runAuditChanges();
    if (intent === 'codex') return await runCodexLoop(text);
    return null;
  }

  async function buildFixPrompt(argRaw) {
    let targetPath = String(argRaw || '').trim();
    let targetLine = 0;
    const lineMatch = targetPath.match(/^(.+?):(\d+)$/);
    if (lineMatch) {
      targetPath = lineMatch[1].trim();
      targetLine = Number(lineMatch[2]) || 0;
    }
    if (!targetPath) targetPath = root.prismLocalWorkspace?.activeFilePath?.() || '';
    if (!targetPath) {
      return {
        handled: true,
        timeline: [],
        answer: '请先打开需要修复的源码文件，或在指令后指定路径（如 `/fix src/auth.ts` 或 `/fix src/auth.ts:85`）。',
      };
    }
    const focusLine = targetLine > 0 ? targetLine : 1;
    const startLine = Math.max(1, focusLine > 1 ? focusLine - 60 : 1);
    const endLine = startLine + 190;
    const slice = await invokeIpc('workspace_read_range', { relativePath: targetPath, startLine, endLine });
    const batch = await invokeIpc('workspace_batch_review', { relativePaths: [targetPath] }).catch(() => null);
    const findings = batch?.items?.[0]?.findings?.slice(0, 4) || [];
    const findingHint = findings.length
      ? `\n本地规则线索：${findings.map((f) => `L${f.line} ${f.message}`).join('；')}`
      : '';

    const prefs = getPrefs();
    const activeNow = root.prismLocalWorkspace?.activeFilePath?.() || '';
    if (prefs.autonomy_level === 'L2' && activeNow === targetPath && root.prismEditor?.openInlineButler) {
      root.prismEditor.openInlineButler(`/fix ${targetPath}${targetLine ? `:${targetLine}` : ''}`, '', {
        waitingExternal: true,
        scoped: slice.total_lines > 90 && targetLine > 0,
        scopeStart: slice.start_line,
        scopeEnd: slice.end_line,
      });
    }

    const head = `请扮演资深代码管家“小菱”，修复本地文件 \`${targetPath}\`（第 ${slice.start_line}-${slice.end_line} 行 / 共 ${slice.total_lines} 行）：${findingHint}\n请返回可直接应用 Hunk Diff 的修改代码块（用 \`\`\` 包裹）：\n\n\`\`\`\n`;
    const tail = '\n```';
    const budget = Math.max(400, 3400 - (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(head + tail).byteLength : head.length + tail.length));
    const rewrittenPrompt = head + clipPromptUtf8(slice.text, budget) + tail;
    return {
      handled: false,
      timeline: [{ title: `读取 ${targetPath} 局部上下文与规则线索`, status: 'completed', detail: `L${slice.start_line}-L${slice.end_line}` }],
      rewrittenPrompt,
    };
  }

  function parseVerifyCommand(argRaw) {
    const tokens = String(argRaw || '').trim().split(/\s+/).filter(Boolean);
    const knownRunners = new Set(['pytest', 'npm_test', 'cargo_test', 'node_test', 'go_test', 'detect']);
    let runner = '';
    const rest = [];
    for (const tok of tokens) {
      if (!runner && knownRunners.has(tok.toLowerCase())) {
        runner = tok.toLowerCase();
      } else {
        rest.push(tok);
      }
    }
    let subdir = '';
    let filter = '';
    const knownSubdirs = new Set([
      'backend',
      'frontend',
      'deploy',
      'clients/tauri',
      'clients/tauri/src-tauri',
      'clients/tauri/scripts',
    ]);
    if (rest.length === 1) {
      if (knownSubdirs.has(rest[0])) subdir = rest[0];
      else filter = rest[0];
    } else if (rest.length >= 2) {
      subdir = rest[0];
      filter = rest[1];
    }
    return { runner, subdir, filter };
  }

  async function runVerifyCommand(argRaw) {
    const parsed = parseVerifyCommand(argRaw);
    let runner = parsed.runner;
    let subdir = parsed.subdir;
    if (runner === 'detect' || !runner || !subdir) {
      const probe = await invokeIpc('workspace_run_verify', { runner: 'detect', subdir: subdir || null, filter: null });
      const targets = Array.isArray(probe?.detected_targets) && probe.detected_targets.length
        ? probe.detected_targets
        : (Array.isArray(probe?.detected_runners) ? probe.detected_runners.map((r) => ({ runner: r, subdir: '' })) : []);
      if (runner === 'detect') {
        if (!targets.length) {
          return {
            handled: true,
            timeline: [{ title: '探测本地测试器', status: 'failed', detail: '未识别到白名单测试入口' }],
            answer: '当前工作区未检测到 pytest / npm / cargo / node / go 测试入口。',
          };
        }
        const lines = [
          `已探测到 ${targets.length} 个本地受控验证入口：`,
          '',
          ...targets.map((t) => {
            const loc = t.subdir || '.';
            const cmdHint = t.subdir ? `/verify ${t.runner} ${t.subdir}` : `/verify ${t.runner}`;
            return `- \`${t.runner}\`（目录 \`${loc}\`）→ \`${cmdHint}\``;
          }),
        ];
        return {
          handled: true,
          timeline: [{ title: '探测本地测试器', status: 'completed', detail: `识别 ${targets.length} 个入口` }],
          answer: lines.join('\n'),
        };
      }
      if (!runner) {
        if (!targets.length) {
          return {
            handled: true,
            timeline: [{ title: '探测本地测试器', status: 'failed', detail: '未识别到 pytest / npm / cargo / node / go 测试入口' }],
            answer: '当前工作区根目录未检测到可自动执行的白名单测试套件，请指定具体参数（如 `/verify pytest backend tests/test_butler_denial_recovery.py`）。',
          };
        }
        runner = targets[0].runner;
        if (!subdir) subdir = targets[0].subdir || '';
      } else if (!subdir) {
        const matched = targets.find((t) => t.runner === runner);
        if (matched) subdir = matched.subdir || '';
      }
    }

    const ok = await invokeIpc('workspace_confirm_dialog', {
      title: '确认执行本地受控验证',
      message: `即将在工作区 ${subdir || '根目录'} 运行白名单验证命令 \`${runner}\`${parsed.filter ? `（过滤：${parsed.filter}）` : ''}。超时上限 45 秒。确认继续？`,
    });
    if (!ok) {
      return {
        handled: true,
        timeline: [{ title: `等待确认 ${runner}`, status: 'failed', detail: '用户取消执行' }],
        answer: '已取消本次本地验证命令执行。',
      };
    }

    let res;
    try {
      res = await invokeIpc('workspace_run_verify', {
        runner,
        subdir: subdir || null,
        filter: parsed.filter || null,
      });
    } catch (err) {
      root.dispatchEvent?.(new CustomEvent('prism:verify-finished', {
        detail: { runner, passed: false, duration_ms: 0, error: String(err?.message || err || '运行失败') },
      }));
      throw err;
    }
    root.dispatchEvent?.(new CustomEvent('prism:verify-finished', {
      detail: { runner: res.runner || runner, passed: Boolean(res.passed), duration_ms: res.duration_ms || 0 },
    }));
    const stepDetail = `${res.runner} (${res.cwd_rel || '.'}) · ${res.duration_ms || 0}ms${res.timed_out ? ' · 超时' : ''}`;
    const timeline = [{
      title: `运行本地验证 ${res.runner}`,
      status: res.passed ? 'completed' : 'failed',
      detail: stepDetail,
    }];
    const logOut = [res.stdout, res.stderr].filter(Boolean).join('\n').trim();
    if (res.passed) {
      return {
        handled: true,
        timeline,
        answer: `本地验证 \`${res.runner}\` 通过（目录 \`${res.cwd_rel || '.'}\`，耗时 ${res.duration_ms || 0}ms）。\n\n\`\`\`\n${clipPromptUtf8(logOut || 'ALL PASSED', 1600)}\n\`\`\``,
      };
    }
    const header = `本地验证 \`${res.runner}\` 未通过（exit=${res.exit_code ?? 'timeout'}，目录 \`${res.cwd_rel || '.'}\`）。请分析以下真实失败输出并给出定位与可直接应用的最小修复代码：\n\n\`\`\`\n`;
    const footer = '\n```';
    const budget = Math.max(400, 3400 - (typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(header + footer).byteLength : header.length + footer.length));
    return {
      handled: false,
      timeline,
      rewrittenPrompt: header + clipPromptUtf8(logOut || '验证失败但未输出日志', budget) + footer,
    };
  }

  async function runMyEscalationsCommand() {
    const scope = root.prismAccount?.scope?.() || '';
    if (!scope) {
      return {
        handled: true,
        timeline: [{ title: '查询权限转交回执', status: 'failed', detail: '当前未登录账号' }],
        answer: '请先在左侧账号卡片登录，再使用 `/escalations` 查看你提交给管理员协同群的协助回执。',
      };
    }
    const res = await invokeIpc('workspace_butler_council', {
      scope,
      action: 'my_escalations',
      payload: {},
    });
    const list = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : []);
    const timeline = [{
      title: '查询权限转交回执',
      status: 'completed',
      detail: `共获取 ${list.length} 条记录`,
    }];
    if (!list.length) {
      return {
        handled: true,
        timeline,
        answer: '近期暂无转交至管理员协同群的权限协助记录。',
      };
    }
    const labelOf = (st) => (st === 'resolved' ? '已协助处理' : st === 'rejected' ? '暂不放行' : '待处理');
    const lines = [
      `最近 ${Math.min(list.length, 10)} 条权限转交回执：`,
      '',
      ...list.slice(0, 10).map((item) => {
        const resolver = item.resolved_by_name ? ` · 处理人：${item.resolved_by_name}` : '';
        const note = item.resolution_note ? ` · 说明：${item.resolution_note}` : '';
        const when = item.create_time ? ` · ${String(item.create_time).slice(0, 16).replace('T', ' ')}` : '';
        return `- \`${item.permission || 'restricted_action'}\` · **${labelOf(item.status)}**${resolver}${note}${when}`;
      }),
    ];
    return { handled: true, timeline, answer: lines.join('\n') };
  }

  async function runApplyBatchCommand() {
    const parser = root.prismEditor?.parseMultiFilePatchBlocks;
    if (typeof parser !== 'function' || typeof root.prismEditor?.openBatchDiffReview !== 'function') {
      return {
        handled: true,
        timeline: [{ title: '检查批量补丁引擎', status: 'failed', detail: '当前未打开本地源码工作区' }],
        answer: '请先在左侧选择并打开本地项目工作区，再使用 `/apply-batch`。',
      };
    }
    const turns = root.prismAssistantActions?.getTurns?.() || [];
    let blocks = [];
    for (let idx = turns.length - 1; idx >= 0; idx -= 1) {
      const reply = String(turns[idx]?.answer || turns[idx]?.output_text || '');
      const parsed = parser(reply);
      if (parsed.length) {
        blocks = parsed;
        break;
      }
    }
    if (!blocks.length) {
      return {
        handled: true,
        timeline: [{ title: '扫描历史回复中的多文件补丁', status: 'failed', detail: '未检测到带路径的代码块' }],
        answer: '最近几轮小菱回复中未检测到带文件路径的补丁代码块（例如 ````ts frontend/src/App.vue` 或标题标注相对路径）。可以先用 `/codex` 让小菱按文件给出完整补丁，再输入 `/apply-batch`。',
      };
    }
    void root.prismEditor.openBatchDiffReview(blocks);
    return {
      handled: true,
      timeline: [{ title: '加载多文件 Hunk Diff 审阅面板', status: 'completed', detail: `识别到 ${blocks.length} 个文件` }],
      answer: `已在代码视图顶部打开批量差异审阅，共识别 ${blocks.length} 个文件（${blocks.map((b) => `\`${b.path}\``).join('、')}），可逐块勾选后原子应用或一键回滚。`,
    };
  }

  async function interceptSlash(text) {
    const trimmed = String(text || '').trim();
    if (!trimmed.startsWith('/')) return null;
    const [cmdRaw, ...rest] = trimmed.split(/\s+/);
    const cmd = cmdRaw.toLowerCase();
    const arg = rest.join(' ').trim();
    try {
      if (cmd === '/codex' || cmd === '/inspect') return await runCodexLoop(arg);
      if (cmd === '/verify') return await runVerifyCommand(arg);
      if (cmd === '/apply-batch') return await runApplyBatchCommand();
      if (cmd === '/escalations') return await runMyEscalationsCommand();
      if (cmd === '/clear') {
        return { handled: true, clearChat: true, timeline: [], answer: '已清空当前对话视图。' };
      }
      if (cmd === '/review' || cmd === '/audit-changes') return await runAuditChanges();
      if (cmd === '/看报告') {
        await new Promise((r) => setTimeout(r, 30));
        if (root.prismVirtualCursor?.moveToAndClick) {
          const res = await root.prismVirtualCursor.moveToAndClick('审查报告中心', { stepLabel: '打开审查报告中心' });
          if (res?.ok) {
            return {
              handled: true,
              timeline: [{ title: '打开审查报告中心', status: 'completed', detail: '已切换至审查报告中心' }],
              answer: '已为你打开审查报告中心。',
            };
          }
        }
        root.prismPageHost?.prepareSwitch?.('reports', { stayOnStage: true });
        void root.prismLibrary?.openContent?.('reports', document.body);
        return {
          handled: true,
          timeline: [{ title: '打开审查报告中心', status: 'completed', detail: '已切换至审查报告中心' }],
          answer: '已为你打开审查报告中心。',
        };
      }
      if (cmd === '/scan-project') return await runScanProject(arg);
      if (cmd === '/find') return await runFindCommand(arg);
      if (cmd === '/fix') return await buildFixPrompt(arg);
      if (cmd === '/help') {
        return {
          handled: true,
          timeline: [],
          answer: [
            '**小菱原生端快捷命令与 Codex 本地工作流：**',
            '- `/codex <问题或目标>`：多步检索 Git 改动、跨文件引用与源码上下文并交给小菱深度排查',
            '- `/verify [detect|pytest|npm_test|cargo_test|node_test|go_test] [子目录] [过滤词]`：探测并经确认后运行本地白名单测试，自动分析失败日志',
            '- `/escalations`：查看你已转交管理员小菱协同群处理的权限协助回执',
            '- `/audit-changes` / `/review`：批量检查当前 Git 未提交改动中的静态安全隐患',
            '- `/scan-project [关键词]`：递归抽检工作区核心文件',
            '- `/find <关键词>`：工作区全文精确检索',
            '- `/fix [路径[:行号]]`：定位问题上下文并准备 Hunk Diff 修复建议（L2 档位自动直连 `⌘I`）',
            '- `/apply-batch`：从最近小菱回复提取多文件补丁，打开原子批量 Diff 审阅与一键回滚面板',
            '- `/clear`：清空当前对话视图；`/看报告`：打开审查报告中心',
            '- 快捷键：`⌘I` 行内改写闭环 · `⌘E` 就地编辑 · `⌘P` 跳文件 · `⌘K` 全局命令面板',
          ].join('\n'),
        };
      }
    } catch (err) {
      return {
        handled: true,
        timeline: [{ title: `执行 ${cmd}`, status: 'failed', detail: String(err?.message || err || '本地工具调用失败') }],
        answer: `抱歉，${cmd} 暂时无法完成：${String(err?.message || err || '请确认已打开本地项目工作区后重试。')}`,
      };
    }
    return null;
  }

  function mountButlerControls() {
    if (typeof document === 'undefined') return;
    const controls = document.querySelector('#assistant-member-chat .assistant-chat-controls');
    const host = document.getElementById('assistant-member-chat');
    if (!controls || !host || document.getElementById('prism-butler-bar')) return;

    const bar = el('div', 'prism-butler-bar');
    bar.id = 'prism-butler-bar';

    const modeBtn = el('button', 'prism-butler-pill');
    modeBtn.id = 'prism-butler-cursor-pill';
    modeBtn.type = 'button';
    modeBtn.title = '切换小菱虚拟鼠标接管模式：静默快执 vs 视觉演示';
    const syncModeBtn = () => {
      const m = getPrefs().cursor_mode;
      modeBtn.textContent = m === 'guided' ? '鼠标·视觉演示' : '鼠标·静默快执';
      modeBtn.dataset.mode = m;
    };
    modeBtn.addEventListener('click', () => {
      const cur = getPrefs().cursor_mode;
      savePrefs({ cursor_mode: cur === 'guided' ? 'silent' : 'guided' });
      syncModeBtn();
    });
    syncModeBtn();

    const prefsBtn = el('button', 'prism-butler-pill', '管家偏好');
    prefsBtn.id = 'prism-butler-prefs-btn';
    prefsBtn.type = 'button';
    prefsBtn.setAttribute('aria-expanded', 'false');

    const escBtn = el('button', 'prism-butler-pill', '转交回执');
    escBtn.id = 'prism-butler-escalations-btn';
    escBtn.type = 'button';
    escBtn.title = '查看已转交至管理员协同群的协助回执';
    escBtn.setAttribute('aria-expanded', 'false');

    const exportBtn = el('button', 'prism-butler-pill', '导出 .md');
    exportBtn.id = 'prism-butler-export-btn';
    exportBtn.type = 'button';
    exportBtn.title = '将当前小菱会话导出为 Markdown 文件';
    exportBtn.addEventListener('click', () => {
      const turns = root.prismAssistantActions?.getTurns?.() || [];
      exportTranscriptMarkdown(turns, {
        workspace: root.prismLocalWorkspace?.currentLabel?.() || '',
      });
    });

    const pop = el('div', 'prism-butler-prefs-popover');
    pop.id = 'prism-butler-prefs-popover';
    pop.hidden = true;

    const makeSelect = (labelText, key, options) => {
      const wrap = el('label', 'prism-butler-field');
      wrap.append(document.createTextNode(labelText));
      const sel = document.createElement('select');
      for (const [val, txt] of options) sel.add(new Option(txt, val));
      sel.value = getPrefs()[key];
      sel.addEventListener('change', () => savePrefs({ [key]: sel.value }));
      wrap.append(sel);
      return wrap;
    };

    const noteWrap = el('label', 'prism-butler-field');
    noteWrap.append(document.createTextNode('自定义管家嘱咐'));
    const noteInput = document.createElement('input');
    noteInput.type = 'text';
    noteInput.maxLength = 200;
    noteInput.placeholder = '例如：涉及 SQL 或权限改动时请先给出风险清单';
    noteInput.value = getPrefs().custom_note;
    noteInput.addEventListener('change', () => savePrefs({ custom_note: noteInput.value }));
    noteWrap.append(noteInput);

    pop.append(
      makeSelect('回答风格', 'reply_style', [['concise', '精炼直给'], ['detailed', '详尽展开'], ['coach', '教学引导']]),
      makeSelect('默认侧重', 'review_focus', [['balanced', '全面均衡'], ['security', '安全优先'], ['performance', '性能优先'], ['maintainability', '可维护性']]),
      makeSelect('自主执行档位', 'autonomy_level', [['L0', 'L0 仅分析建议'], ['L1', 'L1 安全只读工具（推荐）'], ['L2', 'L2 授权辅助执行']]),
      noteWrap,
    );

    const escPop = el('div', 'prism-butler-escalations-popover');
    escPop.id = 'prism-butler-escalations-popover';
    escPop.hidden = true;

    async function loadEscalations() {
      escPop.replaceChildren();
      const head = el('div', 'prism-butler-esc-head');
      const title = el('strong', '', '我的权限转交回执');
      const refreshBtn = el('button', 'prism-butler-pill', '刷新');
      refreshBtn.type = 'button';
      refreshBtn.addEventListener('click', () => {
        void loadEscalations();
      });
      head.append(title, refreshBtn);
      escPop.append(head);

      const scope = root.prismAccount?.scope?.() || '';
      if (!scope) {
        escPop.append(el('p', 'prism-butler-esc-empty', '请先登录账号后再查看转交回执。'));
        return;
      }
      const loadingEl = el('p', 'prism-butler-esc-empty', '正在读取转交记录…');
      escPop.append(loadingEl);
      try {
        const res = await invokeIpc('workspace_butler_council', {
          scope,
          action: 'my_escalations',
          payload: {},
        });
        loadingEl.remove();
        const list = Array.isArray(res) ? res : (Array.isArray(res?.items) ? res.items : []);
        if (!list.length) {
          escPop.append(el('p', 'prism-butler-esc-empty', '近期暂无转交至协同群的协助请求。'));
          return;
        }
        const statusText = (st) => (st === 'resolved' ? '已协助处理' : st === 'rejected' ? '暂不放行' : '待处理');
        const statusClass = (st) => (st === 'resolved' ? 'is-resolved' : st === 'rejected' ? 'is-rejected' : 'is-pending');
        for (const item of list.slice(0, 10)) {
          const row = el('div', 'prism-butler-esc-item');
          const top = el('div', 'prism-butler-esc-row');
          const perm = el('code', 'prism-butler-esc-perm', String(item?.permission || 'restricted_action'));
          const badge = el('span', `prism-butler-esc-badge ${statusClass(item?.status)}`, statusText(item?.status));
          top.append(perm, badge);
          const metaParts = [];
          if (item?.create_time) metaParts.push(String(item.create_time).slice(0, 16).replace('T', ' '));
          if (item?.resolved_by_name) metaParts.push(`处理人：${item.resolved_by_name}`);
          const meta = el('div', 'prism-butler-esc-meta', metaParts.join(' · '));
          row.append(top, meta);
          if (item?.resolution_note) {
            row.append(el('p', 'prism-butler-esc-note', `说明：${item.resolution_note}`));
          }
          escPop.append(row);
        }
      } catch (err) {
        loadingEl.remove();
        escPop.append(el('p', 'prism-butler-esc-empty', typeof err === 'string' ? err : '暂时无法获取转交回执，请稍后重试。'));
      }
    }

    prefsBtn.addEventListener('click', () => {
      const next = pop.hidden;
      pop.hidden = !next;
      prefsBtn.setAttribute('aria-expanded', String(next));
      if (next) {
        escPop.hidden = true;
        escBtn.setAttribute('aria-expanded', 'false');
      }
    });

    escBtn.addEventListener('click', () => {
      const next = escPop.hidden;
      escPop.hidden = !next;
      escBtn.setAttribute('aria-expanded', String(next));
      if (next) {
        pop.hidden = true;
        prefsBtn.setAttribute('aria-expanded', 'false');
        void loadEscalations();
      }
    });

    const gitBanner = el('div', 'prism-butler-git-banner');
    gitBanner.id = 'prism-butler-git-banner';
    gitBanner.hidden = true;

    const syncGitPrompt = (git) => {
      const count = git?.modified?.length || 0;
      const key = `${git?.branch || 'HEAD'}:${count}`;
      if (!git?.available || !count || readStorage(GIT_DISMISS_KEY, '') === key) {
        gitBanner.hidden = true;
        return;
      }
      gitBanner.replaceChildren();
      const txt = el('span', '', `检测到 ${count} 个未提交改动，提交前需要小菱先做一次本地预审吗？`);
      const go = el('button', 'primary', '立即预审');
      go.type = 'button';
      go.addEventListener('click', () => {
        gitBanner.hidden = true;
        const inp = document.getElementById('assistant-chat-input');
        const form = document.getElementById('assistant-chat-compose');
        if (inp && form && !inp.disabled) {
          inp.value = '/audit-changes';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          form.requestSubmit(document.getElementById('assistant-chat-send'));
        }
      });
      const dismiss = el('button', '', '暂不');
      dismiss.type = 'button';
      dismiss.addEventListener('click', () => {
        writeStorage(GIT_DISMISS_KEY, key);
        gitBanner.hidden = true;
      });
      gitBanner.append(txt, go, dismiss);
      gitBanner.hidden = false;
    };

    const batchBanner = el('div', 'prism-butler-git-banner');
    batchBanner.id = 'prism-butler-batch-banner';
    batchBanner.hidden = true;

    const verifyDrawer = el('div', 'prism-verify-live-drawer');
    verifyDrawer.id = 'prism-verify-live-drawer';
    verifyDrawer.hidden = true;
    const verifyHead = el('div', 'prism-verify-live-head');
    const verifyTitle = el('strong', '', '正在运行本地验证…');
    const verifyHeadActions = el('div', 'prism-ed-finding-actions');
    const verifyStopBtn = el('button', '', '停止测试');
    verifyStopBtn.type = 'button';
    const verifyCloseBtn = el('button', '', '收起');
    verifyCloseBtn.type = 'button';
    verifyCloseBtn.hidden = true;
    verifyCloseBtn.addEventListener('click', () => { verifyDrawer.hidden = true; });
    verifyStopBtn.addEventListener('click', () => {
      verifyStopBtn.disabled = true;
      verifyStopBtn.textContent = '停止中…';
      void invokeIpc('workspace_run_verify', { runner: 'cancel' }).catch(() => {});
    });
    verifyHeadActions.append(verifyStopBtn, verifyCloseBtn);
    verifyHead.append(verifyTitle, verifyHeadActions);
    const verifyLogPre = document.createElement('pre');
    verifyLogPre.className = 'prism-verify-live-log';
    verifyDrawer.append(verifyHead, verifyLogPre);

    let verifyAutoHideTimer = 0;
    function finishVerifyDrawer(runnerName, passed, durationMs) {
      if (verifyDrawer.hidden) return;
      window.clearTimeout(verifyAutoHideTimer);
      verifyTitle.textContent = `本地验证 ${runnerName || ''} ${passed ? '已通过' : '未通过'} (${durationMs || 0}ms)`;
      verifyStopBtn.hidden = true;
      verifyCloseBtn.hidden = false;
      if (passed) {
        verifyAutoHideTimer = window.setTimeout(() => { verifyDrawer.hidden = true; }, 1600);
      }
    }

    root.__TAURI__?.event?.listen?.('prism:verify-output', (event) => {
      const p = event?.payload || {};
      if (!p.runner || p.runner === 'detect') return;
      if (p.stream === 'done') {
        finishVerifyDrawer(p.runner, p.passed, p.duration_ms);
        return;
      }
      window.clearTimeout(verifyAutoHideTimer);
      if (verifyDrawer.hidden) {
        verifyLogPre.textContent = '';
        verifyTitle.textContent = `正在运行本地验证：${p.runner}…`;
        verifyStopBtn.hidden = false;
        verifyStopBtn.disabled = false;
        verifyStopBtn.textContent = '停止测试';
        verifyCloseBtn.hidden = true;
        verifyDrawer.hidden = false;
      }
      if (p.chunk) {
        verifyLogPre.textContent = (verifyLogPre.textContent + String(p.chunk)).slice(-12000);
        verifyLogPre.scrollTop = verifyLogPre.scrollHeight;
      }
    });

    root.addEventListener?.('prism:verify-finished', (event) => {
      const d = event?.detail || {};
      finishVerifyDrawer(d.runner, Boolean(d.passed), d.duration_ms);
    });

    root.addEventListener?.('prism:multi-file-patches-ready', (e) => {
      const count = Number(e?.detail?.count || 0);
      if (!count) return;
      batchBanner.replaceChildren();
      const txt = el('span', '', `检测到小菱回复中包含 ${count} 个文件的代码补丁，是否打开批量 Hunk Diff 审阅？`);
      const go = el('button', 'primary', `批量审阅 (${count})`);
      go.type = 'button';
      go.addEventListener('click', () => {
        batchBanner.hidden = true;
        root.prismEditor?.openLastBatchDiffReview?.();
      });
      const dismiss = el('button', '', '暂不');
      dismiss.type = 'button';
      dismiss.addEventListener('click', () => {
        batchBanner.hidden = true;
      });
      batchBanner.append(txt, go, dismiss);
      batchBanner.hidden = false;
    });

    root.addEventListener?.('prism:git-status-updated', (e) => syncGitPrompt(e?.detail));
    root.addEventListener?.('prism:butler-cursor-mode', syncModeBtn);
    root.addEventListener?.('prism:butler-escalation-created', () => {
      if (!escPop.hidden) void loadEscalations();
    });
    if (typeof document !== 'undefined') {
      document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return;
        if (!pop.hidden) {
          pop.hidden = true;
          prefsBtn.setAttribute('aria-expanded', 'false');
        }
        if (!escPop.hidden) {
          escPop.hidden = true;
          escBtn.setAttribute('aria-expanded', 'false');
        }
      });
    }

    bar.append(modeBtn, prefsBtn, escBtn, exportBtn);
    controls.insertAdjacentElement('afterend', bar);
    bar.insertAdjacentElement('afterend', pop);
    pop.insertAdjacentElement('afterend', escPop);
    escPop.insertAdjacentElement('afterend', batchBanner);
    batchBanner.insertAdjacentElement('afterend', gitBanner);
    gitBanner.insertAdjacentElement('afterend', verifyDrawer);

    const existingGit = root.prismLocalWorkspace?.getGitStatus?.();
    if (existingGit) syncGitPrompt(existingGit);
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', mountButlerControls);
    } else {
      mountButlerControls();
    }
  }

  const api = Object.freeze({
    sanitizePrefs,
    getPrefs,
    savePrefs,
    getBackendPrefs,
    formatTranscriptMarkdown,
    exportTranscriptMarkdown,
    renderButlerTimeline,
    renderDenialRecoveryCard,
    extractSearchKeywords,
    extractAtMentions,
    computeMatchReadWindow,
    classifyNaturalLocalIntent,
    parseVerifyCommand,
    interceptSlash,
    enrichNaturalPrompt,
    mountButlerControls,
  });

  if (typeof window !== 'undefined') {
    window.prismButler = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
