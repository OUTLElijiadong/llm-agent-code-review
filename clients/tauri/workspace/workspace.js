'use strict';

const byId = (id) => document.getElementById(id);
const choose = byId('choose');
const chooseFromEmpty = byId('choose-from-empty');
const resumeWorkspace = byId('resume-workspace');
const up = byId('up');
const directory = byId('directory');
const entries = byId('entries');
const directoryMore = byId('directory-more');
let directoryOffset = null;
const listedNames = new Set();
const listedFiles = new Map();
let listedFolders = 0;
let findingContext = null;
const preview = byId('preview');
const reveal = byId('reveal');
const fileActions = byId('file-actions');
const fileActionsDialog = byId('file-actions-dialog');
const quickLocalReview = byId('quick-local-review');
const quickAskLing = byId('quick-ask-ling');
const popoutCurrentFile = byId('popout-current-file');
const entriesFilter = byId('entries-filter');
const editDirtyBadge = byId('edit-dirty-badge');
const dropOverlay = byId('prism-drop-overlay');
const openFileTabsEl = byId('open-file-tabs');
const codeFindBar = byId('code-find-bar');
const codeFindInput = byId('code-find-input');
const codeFindCount = byId('code-find-count');
const codeGotoBar = byId('code-goto-bar');
const codeGotoInput = byId('code-goto-input');
const workspaceSearchBtn = byId('workspace-search-open');
const quickOpenBtn = byId('workspace-quick-open-btn');
const quickOpenDialog = byId('quick-open-dialog');
const quickOpenInput = byId('quick-open-input');
const quickOpenStatus = byId('quick-open-status');
const quickOpenResults = byId('quick-open-results');
const recentWorkspacesBar = byId('recent-workspaces-bar');
const gitStatusBar = byId('git-status-bar');
const gitStatusBranch = byId('git-status-branch');
const gitFilterToggle = byId('git-filter-toggle');
const gitBatchReviewBtn = byId('git-batch-review-btn');
const batchReviewPanel = byId('batch-review-panel');
const codeWrapToggle = byId('code-wrap-toggle');
const zenModeToggle = byId('zen-mode-toggle');
const workspaceSearchDialog = byId('workspace-search-dialog');
const workspaceSearchInput = byId('workspace-search-input');
const workspaceSearchStatus = byId('workspace-search-status');
const workspaceSearchResults = byId('workspace-search-results');
let openTabs = [];
let closedTabsStack = [];
const draftsByFile = new Map();
const BINARY_READONLY_RE = /\.(docx?|xlsx?|pptx?|pdf|png|jpe?g|gif|webp|bmp|ico|svgz|zip|dmg|tar|gz|xz|7z|rar|wasm|ttf|otf|woff2?|so|dylib|dll|exe|bin|pyc|pyo|class|jar)$/i;
function isEntryEditable(entry, pathHint = '') {
  if (!entry || entry.directory || entry.editable !== true) return false;
  const target = String(pathHint || entry.path || entry.name || '');
  return !BINARY_READONLY_RE.test(target);
}
function isFileDirty(targetPath) {
  if (!targetPath || !draftsByFile.has(targetPath)) return false;
  const rec = draftsByFile.get(targetPath);
  return Boolean(rec && rec.content !== rec.base);
}
function syncCurrentDraftFromEditor() {
  if (!activeFile || preview.hidden) return;
  const currentVal = typeof preview.value === 'string' ? preview.value : '';
  if (currentVal !== activeContents) {
    draft = currentVal;
    draftsByFile.set(activeFile, { base: activeContents, content: currentVal });
  } else if (draft !== null && draft !== activeContents) {
    draftsByFile.set(activeFile, { base: activeContents, content: draft });
  } else {
    draft = null;
    draftsByFile.delete(activeFile);
  }
}
function setFileDraftRecord(targetPath, content, base) {
  if (!targetPath || typeof content !== 'string') return false;
  const resolvedBase = typeof base === 'string'
    ? base
    : (targetPath === activeFile ? activeContents : (draftsByFile.get(targetPath)?.base ?? ''));
  if (content === resolvedBase) {
    draftsByFile.delete(targetPath);
    if (targetPath === activeFile) draft = null;
  } else {
    draftsByFile.set(targetPath, { base: resolvedBase, content });
    if (targetPath === activeFile) draft = content;
  }
  renderOpenTabs();
  return isFileDirty(targetPath);
}
function clearFileDraftRecord(targetPath = activeFile) {
  if (!targetPath) return;
  draftsByFile.delete(targetPath);
  if (targetPath === activeFile) draft = null;
  renderOpenTabs();
}
function confirmDirtyTabAction(targetPath, labelName, canSave = true) {
  return new Promise((resolve) => {
    let dlg = document.getElementById('prism-dirty-tab-dialog');
    if (!dlg) {
      dlg = document.createElement('dialog');
      dlg.id = 'prism-dirty-tab-dialog';
      dlg.className = 'prism-dirty-dialog';
      dlg.setAttribute('aria-labelledby', 'prism-dirty-tab-title');
      document.body.append(dlg);
    }
    dlg.replaceChildren();
    const box = document.createElement('div');
    box.className = 'dialog-content';
    const title = document.createElement('h2');
    title.id = 'prism-dirty-tab-title';
    title.textContent = `保存对「${labelName || targetPath}」的更改？`;
    const desc = document.createElement('p');
    desc.className = 'status';
    desc.textContent = '关闭标签页前，是否保存当前未提交的本地修改？如果不保存，这些修改将丢失。';
    const actions = document.createElement('div');
    actions.className = 'dialog-actions';
    const btnCancel = document.createElement('button');
    btnCancel.type = 'button';
    btnCancel.textContent = '取消';
    const btnDiscard = document.createElement('button');
    btnDiscard.type = 'button';
    btnDiscard.textContent = '放弃修改并关闭';
    const settle = (choice) => {
      if (dlg.open) dlg.close();
      resolve(choice);
    };
    dlg.oncancel = (e) => {
      e.preventDefault();
      settle('cancel');
    };
    btnCancel.addEventListener('click', () => settle('cancel'));
    btnDiscard.addEventListener('click', () => settle('discard'));
    actions.append(btnCancel, btnDiscard);
    if (canSave) {
      const btnSave = document.createElement('button');
      btnSave.type = 'button';
      btnSave.className = 'primary';
      btnSave.textContent = '保存并关闭';
      btnSave.addEventListener('click', () => settle('save'));
      actions.append(btnSave);
    }
    box.append(title, desc, actions);
    dlg.append(box);
    dlg.showModal();
    btnCancel.focus();
  });
}
let wrapEnabled = false;
let codeZoomPx = (() => {
  try {
    const n = Number(localStorage.getItem('prism:codeZoom'));
    return n >= 11 && n <= 22 ? n : 13.5;
  } catch { return 13.5; }
})();
let zenMode = false;
let findingStepIndex = -1;
let gitStatusData = null;
let gitFilterOnly = false;
let gitModifiedSet = new Set();
let findMatches = [];
let findIndex = -1;
let closeArmed = false;
let restoringSession = false;
let activeFileFindings = [];
const findingsByFile = new Map();
const WS_SESSION_PREFIX = 'prism.desktop.wsSession.v1::';

function wsSessionStorageKey() {
  if (!scope) return '';
  const idPart = scope.identity || scope.label || '';
  return idPart ? `${WS_SESSION_PREFIX}${idPart}` : '';
}

function readWsSession() {
  const key = wsSessionStorageKey();
  if (!key) return null;
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeWsSession() {
  if (restoringSession) return;
  const key = wsSessionStorageKey();
  if (!key) return;
  try {
    const prev = readWsSession() || {};
    const scrollMap = { ...(prev.scrollMap || {}) };
    if (activeFile && !preview.hidden) {
      scrollMap[activeFile] = Math.max(0, Math.round(preview.scrollTop || 0));
    }
    const trimmedMap = {};
    for (const tab of openTabs) {
      if (scrollMap[tab.path] != null) trimmedMap[tab.path] = scrollMap[tab.path];
    }
    if (activeFile && scrollMap[activeFile] != null) trimmedMap[activeFile] = scrollMap[activeFile];
    localStorage.setItem(key, JSON.stringify({
      tabs: openTabs.map((t) => t.path).slice(-10),
      activeFile: activeFile || null,
      locationPath: locationPath || '',
      scrollMap: trimmedMap,
      updatedAt: Date.now(),
    }));
  } catch { /* ignore */ }
}
const edit = byId('edit');
const editDialog = byId('edit-dialog');
const editTitle = byId('edit-title');
const editText = byId('edit-text');
const editError = byId('edit-error');
const editStatus = byId('edit-status');
const editForm = byId('edit-form');
const reviewForm = byId('review-form');
const showDiff = byId('show-diff');
const backEdit = byId('back-edit');
const saveEdit = byId('save-edit');
const applyEdit = byId('apply-current-edit');
const retainReviewDraft = byId('retain-review-draft');
const restoreReviewDraft = byId('restore-review-draft');
const forgetReviewDraft = byId('forget-review-draft');
const reviewDraftNote = byId('review-draft-note');
const undoEdit = byId('undo-current-edit');
const undoConfirmation = byId('file-undo-confirmation');
const cancelUndo = byId('cancel-undo-edit');
const confirmUndo = byId('confirm-undo-edit');
const fileActionsTitle = byId('file-actions-title');
const fileActionsMenu = byId('file-actions-menu');
const fileActionsFooter = byId('file-actions-footer');
const fileActionsStatus = byId('file-actions-status');
const fileActionsError = byId('file-actions-error');
const editRecovery = byId('file-edit-recovery');
const copy = byId('copy');
const openChat = byId('open-chat');
const copyDialog = byId('copy-dialog');
const copyText = byId('copy-text');
const workspace = byId('workspace');
const status = byId('status');
const error = byId('error');
const fileTitle = byId('file');
const sourceFacts = byId('source-facts');
const workspaceOptions = byId('workspace-options');
const workspaceOptionsDialog = byId('workspace-options-dialog');
const closeWorkspaceOptions = byId('close-workspace-options');
const rememberWorkspace = byId('remember-workspace-view');
const forgetWorkspace = byId('forget-workspace-view');
const resumeStatus = byId('workspace-resume-status');
const resumeContext = byId('workspace-resume-context');
const resumeGit = byId('resume-git');
const resumeSourceChanged = byId('resume-source-changed');
const resumeTaskState = byId('resume-task-state');
const resumeActions = byId('resume-actions');
const resumeTaskReport = byId('resume-task-report');
const resumeDraft = byId('resume-draft');
const checkpointDiff = byId('checkpoint-diff');
const checkpointOpenProject = byId('startup-open-project');
const checkpointConversation = byId('startup-view-conversation');
const localReviewStates = Object.freeze({
  running: '执行中', interrupted: '已中断', completed: '已完成', failed: '审查未完成',
});
const factNumber = new Intl.NumberFormat('zh-CN');
const WAIT_FEEDBACK_DELAY_MS = 160;
const DIRECTORY_WAIT_MESSAGE = '正在读取目录…';
let scope = null;
let locationPath = '';
let activeFile = null;
let fileActionView = null;
let activeContents = '';
let activeEditable = false;
let editBaseAvailable = false;
let draft = null;
let reviewDraftState = null;
let pending = false;
let editOpener = null;
let resumeLabel = '';
let resumeRevision = 0;
let resumeReference = null;
let startupView = null;
let checkpointConversationRevision = 0;

function invoke(command, args) {
  return window.__TAURI__.core.invoke(command, args);
}

let workspaceGeneration = 0;
const workspaceChanged = new Error('工作区账户已变化');

async function projectRequest(command, args) {
  const generation = workspaceGeneration;
  try {
    const value = await invoke(command, args);
    if (generation !== workspaceGeneration) throw workspaceChanged;
    return value;
  } catch (problem) {
    if (generation !== workspaceGeneration) throw workspaceChanged;
    throw problem;
  }
}

function refreshResumeControls() {
  resumeWorkspace.hidden = !resumeLabel;
  resumeWorkspace.textContent = resumeLabel ? `继续「${resumeLabel}」` : '继续项目';
  chooseFromEmpty.classList.toggle('primary', !resumeLabel);
  rememberWorkspace.hidden = !scope;
  byId('checkpoint-storage-policy').hidden = !scope;
  forgetWorkspace.hidden = !resumeLabel;
  for (const button of [resumeWorkspace, rememberWorkspace, forgetWorkspace]) {
    button.setAttribute('aria-disabled', String(pending));
  }
}

function refreshControls() {
  up.disabled = !locationPath;
  reveal.disabled = !activeFile;
  fileActions.hidden = !activeFile;
  if (quickLocalReview) quickLocalReview.hidden = !activeFile;
  if (quickAskLing) quickAskLing.hidden = !activeFile;
  if (popoutCurrentFile) popoutCurrentFile.hidden = !activeFile;
  if (codeWrapToggle) codeWrapToggle.hidden = !activeFile;
  if (zenModeToggle) zenModeToggle.hidden = !activeFile;
  if (entriesFilter) entriesFilter.hidden = workspace.hidden;
  if (quickOpenBtn) quickOpenBtn.hidden = workspace.hidden || !scope;
  if (workspaceSearchBtn) workspaceSearchBtn.hidden = workspace.hidden || !scope;
  edit.hidden = !activeEditable;
  edit.disabled = !activeEditable;
  checkpointOpenProject.hidden = !startupView;
  checkpointOpenProject.setAttribute('aria-disabled', String(pending));
  renderCheckpointConversation();
  copy.disabled = !activeFile || preview.selectionStart === preview.selectionEnd;
  byId('workspace-empty').hidden = !workspace.hidden;
  byId('workspace-directory').hidden = workspace.hidden;
  chooseFromEmpty.disabled = choose.disabled;
  resumeWorkspace.disabled = choose.disabled;
  refreshResumeControls();
  for (const button of [choose, chooseFromEmpty, up, reveal, copy, openChat, byId('workspace-chat'), edit, fileActions, ...entries.querySelectorAll('button')]) {
    button.setAttribute('aria-disabled', String(pending || button.disabled));
  }
  refreshReviewDraftActions();
  workspace.setAttribute('aria-busy', String(pending));
  window.dispatchEvent(new Event('prism:workspace-updated'));
}

async function run(action, waitMessage = '') {
  if (pending) return;
  const generation = workspaceGeneration;
  pending = true;
  error.hidden = true;
  refreshControls();
  let clearWaiting = () => {};

  function showWaiting(message) {
    clearWaiting();
    const target = editDialog.open ? editStatus : status;
    let previousText = '';
    const timer = window.setTimeout(() => {
      if (generation !== workspaceGeneration || (target === editStatus && !editDialog.open)) return;
      previousText = target.textContent;
      target.dataset.waiting = '';
      target.textContent = message;
    }, WAIT_FEEDBACK_DELAY_MS);
    clearWaiting = () => {
      window.clearTimeout(timer);
      if (generation !== workspaceGeneration || !target.hasAttribute('data-waiting')) return;
      delete target.dataset.waiting;
      if (target.textContent === message) target.textContent = previousText;
    };
  }

  try {
    if (waitMessage) showWaiting(waitMessage);
    await action(showWaiting);
  } catch (problem) {
    clearWaiting();
    if (generation !== workspaceGeneration) return;
    const target = editDialog.open ? editError : error;
    target.textContent = typeof problem === 'string' ? problem : '操作未完成，请重试。';
    target.hidden = false;
  } finally {
    clearWaiting();
    if (generation === workspaceGeneration) {
      pending = false;
      refreshControls();
    }
  }
}

function clearFile() {
  findingContext = null;
  byId('finding-context').hidden = true;
  clearResumeContext();
  activeFile = null;
  activeContents = '';
  activeEditable = false;
  activeFileFindings = [];
  window.dispatchEvent(new CustomEvent('prism:file-findings-updated', { detail: { file: null, items: [] } }));
  draft = null;
  if (editDialog.open) editDialog.close();
  editText.value = '';
  reviewDraftState = null;
  reviewDraftNote.textContent = '';
  fileTitle.textContent = '文件预览';
  sourceFacts.hidden = true;
  preview.value = '';
  preview.hidden = true;
  copyText.value = '';
  if (copyDialog.open) copyDialog.close();
  if (fileActionsDialog.open) fileActionsDialog.close();
}

function parentPath(path) {
  return path.split('/').slice(0, -1).join('/');
}

function paintDirectoryPage(result, offset) {
  if (offset === 0) {
    listedNames.clear();
    listedFiles.clear();
    listedFolders = 0;
  }
  const additional = result.entries.filter(entry => !listedNames.has(entry.name));
  for (const entry of additional) {
    listedNames.add(entry.name);
    if (entry.directory) listedFolders++;
  }
  for (const [path, file] of renderEntries(additional, null, offset !== 0)) listedFiles.set(path, file);
  directoryOffset = Number.isSafeInteger(result.next_offset) && result.next_offset > offset ? result.next_offset : null;
  directoryMore.hidden = directoryOffset === null;
  byId('directory-facts').textContent =
    factNumber.format(listedFolders) + ' 个文件夹 · ' + factNumber.format(listedNames.size - listedFolders) + ' 个文件';
}

async function loadNextPage() {
  if (directoryOffset === null) return;
  const offset = directoryOffset;
  const result = await projectRequest('workspace_list', { relative: locationPath, offset });
  paintDirectoryPage(result, offset);
}

directoryMore.addEventListener('click', () => run(async () => {
  const previousCount = entries.children.length;
  await loadNextPage();
  const firstNew = entries.children[previousCount]?.querySelector('button');
  (firstNew || (directoryMore.hidden ? directory : directoryMore)).focus();
  status.textContent = directoryMore.hidden ? '已显示全部条目。' : '可继续显示更多文件。';
}, DIRECTORY_WAIT_MESSAGE));

async function loadDirectory(relative, targetPath = null) {
  syncCurrentDraftFromEditor();
  const result = await projectRequest('workspace_list', { relative });
  locationPath = relative;
  if (entriesFilter) entriesFilter.value = '';
  clearFile();
  paintDirectoryPage(result, 0);
  while (targetPath && !listedFiles.has(targetPath) && directoryOffset !== null) await loadNextPage();
  directory.textContent = [scope.label, relative].filter(Boolean).join(' / ');
  status.textContent = directoryOffset !== null ? '可继续显示更多文件。' : (listedNames.size ? '' : '此目录没有可预览文件');
  window.dispatchEvent(new Event('prism:workspace-updated'));
  return listedFiles;
}

function displaySource(contents, draftOverride = null) {
  const painted = typeof draftOverride === 'string' ? draftOverride : contents;
  if (findingContext && contents !== activeContents) {
    findingContext.position = null;
    findingContext.recheckNote = null;
    renderFindingContext();
  }
  if (resumeReference && contents !== resumeReference.expected) clearResumeContext();
  activeContents = contents;
  editBaseAvailable = true;
  const lines = painted ? painted.split(/\r\n|\r|\n/).length : 0;
  const bytes = new TextEncoder().encode(painted).byteLength;
  sourceFacts.textContent = factNumber.format(lines) + ' 行 · ' + factNumber.format(bytes) + ' B';
  sourceFacts.hidden = false;
  preview.hidden = false;
  preview.value = painted;
  preview.dispatchEvent(new CustomEvent('prism:source-painted', {
    detail: { lines, restoredDraft: typeof draftOverride === 'string' && draftOverride !== contents },
  }));
  preview.setSelectionRange(0, 0);
}

async function openFile(entry, relative, button, verifiedSource) {
  if (activeFile && activeFile !== relative) syncCurrentDraftFromEditor();
  const rawContents = typeof verifiedSource === 'string' ? verifiedSource : await projectRequest('workspace_read', { relative });
  const isBinaryDoc = BINARY_READONLY_RE.test(relative);
  const contents = isBinaryDoc
    ? '// 二进制 / Office 文件不支持文本预览，请在 Finder 中打开。\n// 该文件为只读，已禁用编辑与改写。\n'
    : rawContents;
  const savedRec = draftsByFile.get(relative);
  const keptDraft = savedRec && savedRec.content !== contents
    ? savedRec.content
    : (activeFile === relative && draft !== null && draft !== contents ? draft : null);
  const refreshed = keptDraft !== null && activeFile === relative && contents !== activeContents;
  clearFile();
  activeFile = relative;
  activeEditable = isEntryEditable(entry, relative);
  draft = keptDraft;
  if (keptDraft !== null) {
    draftsByFile.set(relative, { base: contents, content: keptDraft });
  } else {
    draftsByFile.delete(relative);
  }
  fileTitle.textContent = relative;
  displaySource(contents, keptDraft);
  rememberOpenTab(entry, relative);
  activeFileFindings = findingsByFile.get(relative) || [];
  window.dispatchEvent(new CustomEvent('prism:file-findings-updated', { detail: { file: relative, items: activeFileFindings } }));
  if (codeFindBar && !codeFindBar.hidden && codeFindInput?.value) refreshFindMatches(true);
  entries.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
  if (button) button.setAttribute('aria-current', 'true');
  status.textContent = refreshed
    ? '原文已更新，已保留草稿。'
    : (keptDraft !== null ? `已恢复 ${entry.name} 未保存修改` : `已打开 ${entry.name}`);
  writeWsSession();
  window.dispatchEvent(new Event('prism:workspace-updated'));
}

function renderOpenTabs() {
  if (!openFileTabsEl) return;
  openFileTabsEl.replaceChildren();
  openFileTabsEl.hidden = !openTabs.length || workspace.hidden;
  if (openFileTabsEl.hidden) return;
  openTabs.forEach((tab, idx) => {
    const dirty = isFileDirty(tab.path);
    const chip = document.createElement('div');
    chip.className = 'prism-open-tab';
    chip.dataset.path = tab.path;
    chip.draggable = true;
    if (tab.path === activeFile) chip.classList.add('is-active');
    if (dirty) chip.classList.add('is-dirty');
    chip.addEventListener('auxclick', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        closeOpenTab(tab.path);
      }
    });
    chip.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData('text/plain', tab.path);
      chip.classList.add('is-dragging');
    });
    chip.addEventListener('dragend', () => chip.classList.remove('is-dragging'));
    chip.addEventListener('dragover', (e) => { e.preventDefault(); });
    chip.addEventListener('drop', (e) => {
      e.preventDefault();
      const srcPath = e.dataTransfer?.getData('text/plain');
      if (!srcPath || srcPath === tab.path) return;
      const from = openTabs.findIndex(t => t.path === srcPath);
      const to = openTabs.findIndex(t => t.path === tab.path);
      if (from < 0 || to < 0) return;
      const copy = [...openTabs];
      const [moved] = copy.splice(from, 1);
      copy.splice(to, 0, moved);
      openTabs = copy;
      renderOpenTabs();
      writeWsSession();
    });
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'prism-open-tab-btn';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(tab.path === activeFile));
    btn.title = `${tab.path}${dirty ? ' · 未保存修改' : ''}${idx < 9 ? ` (⌘${idx + 1})` : ''}`;
    btn.textContent = tab.name;
    if (dirty) {
      const dot = document.createElement('span');
      dot.className = 'prism-tab-dirty';
      dot.setAttribute('aria-label', '未保存修改');
      dot.textContent = '●';
      btn.append(dot);
    }
    btn.addEventListener('click', () => {
      if (tab.path === activeFile || pending) return;
      void openWorkspaceFileByPath(tab.path);
    });
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'prism-open-tab-close';
    close.setAttribute('aria-label', `关闭标签 ${tab.name}`);
    close.textContent = '×';
    close.addEventListener('click', (e) => {
      e.stopPropagation();
      closeOpenTab(tab.path);
    });
    chip.append(btn, close);
    openFileTabsEl.append(chip);
  });
}

function rememberOpenTab(entry, relative) {
  if (!relative) return;
  const name = entry?.name || relative.split('/').pop() || relative;
  const editable = isEntryEditable(entry, relative);
  const idx = openTabs.findIndex(t => t.path === relative);
  if (idx >= 0) {
    openTabs[idx] = { path: relative, name, editable };
  } else {
    openTabs = [...openTabs.slice(-9), { path: relative, name, editable }];
  }
  renderOpenTabs();
  writeWsSession();
}

function performCloseOpenTab(targetPath) {
  const idx = openTabs.findIndex(t => t.path === targetPath);
  if (idx === -1) return;
  const removed = openTabs[idx];
  if (removed) {
    closedTabsStack = [removed, ...closedTabsStack.filter(t => t.path !== targetPath)].slice(0, 15);
  }
  const nextTabs = openTabs.filter(t => t.path !== targetPath);
  openTabs = nextTabs;
  if (targetPath === activeFile) {
    if (nextTabs.length) {
      const next = nextTabs[Math.min(idx, nextTabs.length - 1)];
      renderOpenTabs();
      writeWsSession();
      void openWorkspaceFileByPath(next.path);
      return;
    }
    clearFile();
    entries.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
    refreshControls();
  }
  renderOpenTabs();
  writeWsSession();
}

async function handleDirtyTabClose(targetPath) {
  const tab = openTabs.find(t => t.path === targetPath);
  if (!tab) return;
  const rec = draftsByFile.get(targetPath);
  const canSave = Boolean(tab.editable && rec);
  const choice = await confirmDirtyTabAction(targetPath, tab.name, canSave);
  if (choice === 'cancel') return;
  if (choice === 'save' && rec) {
    try {
      await projectRequest('workspace_apply_edit', {
        relative: targetPath,
        expected: rec.base,
        replacement: rec.content,
      });
      if (targetPath === activeFile) {
        activeContents = rec.content;
        preview.value = rec.content;
      }
      draftsByFile.delete(targetPath);
      if (targetPath === activeFile) draft = null;
      window.prismUX?.hud?.('check', `已保存 ${tab.name}`);
    } catch (err) {
      window.prismUX?.toast?.(typeof err === 'string' ? err : '保存失败，已取消关闭标签页', 'warn');
      return;
    }
  } else {
    draftsByFile.delete(targetPath);
    if (targetPath === activeFile) {
      draft = null;
      preview.value = activeContents;
    }
  }
  performCloseOpenTab(targetPath);
}

function closeOpenTab(targetPath) {
  syncCurrentDraftFromEditor();
  if (isFileDirty(targetPath)) {
    void handleDirtyTabClose(targetPath);
    return;
  }
  performCloseOpenTab(targetPath);
}

function closeOtherTabs(keepPath) {
  syncCurrentDraftFromEditor();
  if (!keepPath) return;
  const keep = openTabs.find(t => t.path === keepPath);
  if (!keep) return;
  const dirtyOthers = openTabs.filter(t => t.path !== keepPath && isFileDirty(t.path));
  openTabs = [keep, ...dirtyOthers];
  renderOpenTabs();
  writeWsSession();
  if (dirtyOthers.length) {
    window.prismUX?.toast?.(`已保留 ${dirtyOthers.length} 个未保存标签页，请逐一确认关闭`);
  }
  if (activeFile !== keepPath) {
    void openWorkspaceFileByPath(keepPath);
  }
}

async function openWorkspaceFileByPath(relative, targetLine = null) {
  if (!relative || !scope) return false;
  syncCurrentDraftFromEditor();
  let opened = false;
  await run(async () => {
    const folder = parentPath(relative);
    const files = (folder === locationPath && listedFiles.size)
      ? listedFiles
      : await loadDirectory(folder, relative);
    const item = files.get(relative);
    if (!item) throw '未能定位该文件。';
    await openFile(item.entry, relative, item.button);
    opened = true;
    if (targetLine && targetLine > 0) jumpToLine(targetLine);
    else preview.focus({ preventScroll: true });
  }, '正在打开文件…');
  return opened;
}

function jumpToLine(lineNumber, colStart = null, colEnd = null) {
  const line = Math.max(1, Number(lineNumber) || 1);
  if (preview.hidden || !activeContents) return;
  const lines = activeContents.split(/\r\n|\r|\n/);
  const clamped = Math.min(line, Math.max(1, lines.length));
  let offset = 0;
  for (let i = 0; i < clamped - 1; i++) offset += lines[i].length + 1;
  const start = colStart !== null ? colStart : offset;
  const end = colEnd !== null ? colEnd : offset + (lines[clamped - 1]?.length || 0);
  preview.focus({ preventScroll: true });
  preview.setSelectionRange(start, end);
  const lineHeight = Number.parseFloat(getComputedStyle(preview).lineHeight) || 23;
  preview.scrollTop = Math.max(0, lineHeight * (clamped - 1) - preview.clientHeight / 3);
  preview.dispatchEvent(new Event('scroll'));
  window.prismEditor?.scrollToLineRow?.(clamped);
  window.dispatchEvent(new CustomEvent('prism:highlight-line', { detail: { line: clamped } }));
}

function renderEntries(list, checkpoint = null, append = false) {
  if (!append) entries.replaceChildren();
  const files = new Map();
  for (const entry of list) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const marker = document.createElement('span');
    marker.className = 'entry-icon';
    marker.setAttribute('aria-hidden', 'true');
    marker.dataset.kind = entry.directory ? 'folder' : 'file';
    marker.textContent = entry.directory ? '▸' : '·';
    button.type = 'button';
    const relative = [checkpoint?.folder ?? locationPath, entry.name].filter(Boolean).join('/');
    button.disabled = Boolean(checkpoint);
    button.dataset.relative = relative;
    button.dataset.isDir = String(Boolean(entry.directory));
    if ((checkpoint?.selected_file ?? activeFile) === relative) button.setAttribute('aria-current', 'true');
    if (entry.directory) button.setAttribute('aria-label', `打开文件夹 ${entry.name}`);
    button.append(marker, document.createTextNode(entry.name));
    button.addEventListener('click', () => run(async () => {
      if (entry.directory) {
        await loadDirectory(relative);
        directory.focus();
        return;
      }
      const opener = document.activeElement;
      await openFile(entry, relative, button);
      workspace.dispatchEvent(new CustomEvent('prism:file-opened', { detail: opener }));
    }, entry.directory ? DIRECTORY_WAIT_MESSAGE : '正在打开文件…'));
    if (!entry.directory) files.set(relative, { entry, button });
    item.append(button);
    entries.append(item);
  }
  return files;
}

function clearResumeContext() {
  if (!resumeReference) return;
  const hadFocus = resumeContext.contains(document.activeElement);
  resumeReference = null;
  renderResumeContext();
  if (hadFocus) (activeEditable ? edit : directory).focus({ preventScroll: true });
}

function currentResumeReference(reference) {
  return resumeReference === reference && scope === reference.scope
    && activeFile === reference.relative && activeContents === reference.expected;
}

function shortCommit(commit) {
  return typeof commit === 'string' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(commit)
    ? commit.slice(0, 7) : '';
}

function resumedGitText(git) {
  const saved = shortCommit(git?.saved_commit);
  const current = shortCommit(git?.current_commit);
  if (!saved && !current) return '';
  if (git.status === 'unchanged') return `Git 提交 ${current || saved}`;
  if (git.status === 'changed') {
    return saved && current ? `Git 提交已变化（${saved} → ${current}）` : 'Git 提交已变化';
  }
  return '无法核对上次的 Git 提交';
}

function renderResumeContext({ gitText = '', sourceChanged = false, task = null, draft = false } = {}) {
  const taskStatus = localReviewStates[task?.status];
  resumeGit.textContent = gitText;
  resumeGit.hidden = !gitText;
  resumeSourceChanged.hidden = !sourceChanged;
  resumeTaskState.textContent = taskStatus ? `上次审查 · ${taskStatus}` : '';
  resumeTaskState.hidden = !taskStatus;
  resumeTaskReport.hidden = task?.status !== 'completed' || !task.report_key;
  resumeDraft.hidden = !draft;
  renderCheckpointConversation();
}

function invalidateCheckpointConversation() {
  checkpointConversationRevision += 1;
  if (startupView) startupView.local_conversation = null;
  renderCheckpointConversation();
}

function renderCheckpointConversation() {
  const saved = startupView?.local_conversation;
  checkpointConversation.hidden = !saved?.turns?.length && !saved?.length;
  updateResumeActionVisibility();
}

function updateResumeActionVisibility() {
  resumeActions.hidden = resumeTaskReport.hidden && resumeDraft.hidden && checkpointConversation.hidden;
  resumeContext.hidden = resumeGit.hidden && resumeSourceChanged.hidden && resumeTaskState.hidden && resumeActions.hidden;
}

function showResumeContext(resume) {
  const git = resume.git;
  const gitChanged = git?.status === 'changed' || (git?.status === 'unavailable' && Boolean(git.saved_commit));
  const sameSource = !resume.source_changed && Boolean(activeFile) && activeFile === resume.selected_file;
  const canResumeFileWork = sameSource && !gitChanged;
  resumeReference = {
    scope, relative: activeFile, expected: activeContents,
    gitText: resumedGitText(git), sourceChanged: Boolean(resume.source_changed),
    task: canResumeFileWork ? resume.task : null,
    draft: canResumeFileWork && activeEditable && resume.draft_available === true,
  };
  renderResumeContext(resumeReference);
}

async function restoreChosenPosition(resume) {
  let files;
  try {
    files = await loadDirectory(resume?.folder || '', resume?.selected_file);
  } catch (problem) {
    if (problem === workspaceChanged || !resume?.folder) throw problem;
    await loadDirectory('');
    status.textContent = '之前的目录不可用，已打开项目根目录。';
    return false;
  }
  const relative = resume?.selected_file;
  if (relative && !resume.source_changed) {
    const savedFile = files.get(relative);
    if (savedFile) {
      try {
        await openFile(savedFile.entry, relative, savedFile.button, resume.selected_source);
        return true;
      } catch (problem) {
        if (problem === workspaceChanged) throw problem;
        // The directory remains usable if the file changed after authorization.
      }
    }
    status.textContent = '之前的文件现在无法预览。';
  }
  return true;
}

async function applyOpenedWorkspace(nextScope, opener = null, showWaiting = null) {
  if (!nextScope?.label) return false;
  openTabs = [];
  closedTabsStack = [];
  draftsByFile.clear();
  gitFilterOnly = false;
  if (gitFilterToggle) gitFilterToggle.setAttribute('aria-pressed', 'false');
  if (batchReviewPanel) {
    batchReviewPanel.hidden = true;
    batchReviewPanel.replaceChildren();
  }
  renderOpenTabs();
  workspace.hidden = false;
  window.prismPageHost?.closeAllPages?.();
  startupView = null;
  scope = { label: nextScope.label, identity: nextScope.identity };
  locationPath = '';
  clearFile();
  entries.replaceChildren();
  refreshControls();
  directory.textContent = scope.label;
  status.textContent = '';
  if (showWaiting) showWaiting(DIRECTORY_WAIT_MESSAGE);
  const restoredFolder = await restoreChosenPosition(nextScope.resume || null);
  if (restoredFolder && nextScope.resume) showResumeContext(nextScope.resume);
  const saved = readWsSession();
  if (saved && Array.isArray(saved.tabs) && saved.tabs.length) {
    restoringSession = true;
    try {
      const existingTabs = [];
      for (const tabPath of saved.tabs.slice(-10)) {
        if (typeof tabPath !== 'string' || !tabPath) continue;
        existingTabs.push({
          path: tabPath,
          name: tabPath.split('/').pop() || tabPath,
          editable: false,
        });
      }
      if (!nextScope.resume?.selected_file && saved.activeFile) {
        try {
          const folder = parentPath(saved.activeFile);
          const files = await loadDirectory(folder, saved.activeFile);
          const item = files.get(saved.activeFile);
          if (item && !item.entry.directory) {
            await openFile(item.entry, saved.activeFile, item.button);
            const savedScroll = Number(saved.scrollMap?.[saved.activeFile] || 0);
            if (savedScroll > 0) {
              requestAnimationFrame(() => {
                preview.scrollTop = savedScroll;
                preview.dispatchEvent(new Event('scroll'));
              });
            }
          }
        } catch {
          if (saved.locationPath) {
            try { await loadDirectory(saved.locationPath); } catch { /* ignore */ }
          }
        }
      }
      for (const tab of existingTabs) {
        if (!openTabs.some(t => t.path === tab.path)) {
          openTabs.unshift(tab);
        }
      }
      openTabs = openTabs.slice(-10);
      renderOpenTabs();
    } finally {
      restoringSession = false;
      writeWsSession();
    }
  }
  const opened = new CustomEvent('prism:project-opened', { cancelable: true, detail: opener });
  if (workspace.dispatchEvent(opened)) directory.focus();
  return true;
}

function b03log(entry) {
  try {
    const key = 'prism:debug:workspace-choose';
    const cur = JSON.parse(localStorage.getItem(key) || '[]');
    cur.push({ t: Date.now(), ...entry });
    localStorage.setItem(key, JSON.stringify(cur.slice(-40)));
  } catch { /* ignore */ }
}
function chooseWorkspace() {
  return run(async (showWaiting) => {
    const revision = resumeRevision;
    const opener = document.activeElement;
    const accountBefore = window.prismAccount?.scope();
    b03log({ stage: 'before', revision, accountBefore });
    try {
      const nextScope = await projectRequest('workspace_choose');
      b03log({ stage: 'after-choose', hasNext: !!nextScope, label: nextScope?.label || null,
        keys: nextScope ? Object.keys(nextScope).slice(0, 20) : null,
        revisionNow: resumeRevision, scopeNow: window.prismAccount?.scope(),
        sameRev: revision === resumeRevision, sameScope: window.prismAccount?.scope() === accountBefore });
      if (!nextScope) {
        b03log({ stage: 'cancelled-no-selection' });
        // 0.27.84 N-01: 用户取消/没选到文件夹时给明确反馈，不再悄悄无反应
        try { window.prismUX?.toast?.('没有选中本地文件夹，请再选一次。'); } catch { /* ignore */ }
        status.textContent = '没有选中本地文件夹，请再选一次。';
        return;
      }
      if (revision !== resumeRevision || window.prismAccount?.scope() !== accountBefore) {
        b03log({ stage: 'early-return' });
        return;
      }
      b03log({ stage: 'calling-apply' });
      const applied = await applyOpenedWorkspace(nextScope, opener, showWaiting);
      b03log({ stage: 'applied', applied, title: document.title });
    } catch (e) {
      b03log({ stage: 'error', err: String(e?.message || e).slice(0, 300) });
      throw e;
    }
  });
}
choose.addEventListener('click', () => void chooseWorkspace());
checkpointOpenProject.addEventListener('click', () => {
  if (startupView) void chooseWorkspace();
});
resumeWorkspace.addEventListener('click', () => void chooseWorkspace());

up.addEventListener('click', () => run(async () => {
  await loadDirectory(parentPath(locationPath));
  directory.focus();
}, DIRECTORY_WAIT_MESSAGE));

function sameFileActionView(view) {
  return fileActionView === view && fileActionsDialog.open
    && scope === view.scope && activeFile === view.relative;
}

function renderFileActions(view) {
  fileActionsTitle.textContent = view.confirming ? '撤销上次修改' : '文件操作';
  fileActionsMenu.hidden = view.confirming;
  fileActionsFooter.hidden = view.confirming;
  undoConfirmation.hidden = !view.confirming;
  undoEdit.hidden = !view.receipt;
  editRecovery.hidden = !view.receipt;
  editRecovery.textContent = view.receipt ? '恢复副本 · ' + view.receipt.recoveryRelative : '';
  fileActionsStatus.textContent = view.applying ? '正在撤销修改…' : view.reading ? '正在核对可撤销的修改…' : '';
  fileActionsStatus.hidden = !fileActionsStatus.textContent;
  fileActionsDialog.setAttribute('aria-busy', String(view.applying));
  for (const button of [cancelUndo, confirmUndo]) button.setAttribute('aria-disabled', String(view.applying));
}

function showFileActionsError(problem, fallback) {
  fileActionsError.textContent = typeof problem === 'string' && problem ? problem : fallback;
  fileActionsError.hidden = false;
}

async function readUndoStatus(view) {
  const currentRead = () => sameFileActionView(view) && activeContents === view.expected;
  try {
    const receipt = await projectRequest('workspace_undo_status', { relative: view.relative, expected: view.expected });
    if (currentRead()) view.receipt = receipt;
  } catch (problem) {
    if (currentRead()) showFileActionsError(problem, '无法核对可撤销的修改，请重新打开文件操作。');
  } finally {
    if (currentRead()) {
      view.reading = false;
      renderFileActions(view);
    }
  }
}

fileActions.addEventListener('click', () => {
  if (!activeFile || pending) return;
  const view = {
    scope, relative: activeFile, expected: activeContents, receipt: null,
    reading: activeEditable, confirming: false, applying: false,
  };
  fileActionView = view;
  byId('file-actions-path').textContent = activeFile;
  fileActionsError.hidden = true;
  fileActionsError.textContent = '';
  renderFileActions(view);
  fileActionsDialog.showModal();
  if (view.reading) void readUndoStatus(view);
});
byId('close-file-actions').addEventListener('click', () => fileActionsDialog.close());
fileActionsDialog.addEventListener('close', () => {
  if (fileActionsDialog.open) return;
  fileActionView = null;
  const assistant = byId('assistant-chat-panel');
  if (!activeFile || (!assistant.hidden && assistant.contains(document.activeElement))) return;
  if (!document.querySelector('dialog[open]')) fileActions.focus();
});

reveal.addEventListener('click', () => run(async () => {
  fileActionsDialog.close();
  await projectRequest('workspace_reveal', { relative: activeFile });
}));

copy.addEventListener('click', () => run(async () => {
  const selected = preview.value.slice(preview.selectionStart, preview.selectionEnd);
  if (!selected || !activeFile) return;
  if (selected.length > 16000) throw '选中的片段过长，请缩小选区。';
  fileActionsDialog.close();
  const generation = workspaceGeneration;
  const text = `${activeFile}\n\n${selected}`;
  const copied = window.prismDiff?.copyClipboard
    ? await window.prismDiff.copyClipboard(text)
    : false;
  if (copied) {
    if (generation !== workspaceGeneration) return;
    const lines = selected.split(/\r\n|\r|\n/).length;
    status.textContent = `已复制所选 ${lines} 行代码。`;
    return;
  }
  if (generation !== workspaceGeneration) return;
  copyText.value = text;
  copyDialog.showModal();
  copyText.select();
}));

for (const event of ['select', 'keyup', 'pointerup']) preview.addEventListener(event, refreshControls);
byId('close-copy').addEventListener('click', () => copyDialog.close());
copyDialog.addEventListener('close', () => { copyText.value = ''; fileActions.focus(); });

function sourceNewline(contents) {
  if (!contents.includes('\r')) return '\n';
  const withoutPairs = contents.replace(/\r\n/g, '');
  if (!withoutPairs.includes('\r') && !withoutPairs.includes('\n')) return '\r\n';
  if (!contents.includes('\n')) return '\r';
  throw '文件包含多种换行符，请在本机编辑器中修改。';
}

function refreshReviewDraftActions() {
  retainReviewDraft.hidden = reviewForm.hidden;
  restoreReviewDraft.hidden = editForm.hidden || reviewDraftState !== 'ready'
    || editText.value !== preview.value;
  forgetReviewDraft.hidden = !reviewDraftState;
  retainReviewDraft.disabled = !editBaseAvailable || applyEdit.disabled;
  for (const button of [showDiff, retainReviewDraft, restoreReviewDraft, forgetReviewDraft]) {
    button.setAttribute('aria-disabled', String(pending || button.disabled));
  }
}

async function readReviewDraft() {
  const saved = await projectRequest('workspace_read_review_draft', {
    relative: activeFile,
    expected: activeContents,
  });
  reviewDraftState = saved?.status ?? null;
  reviewDraftNote.textContent = reviewDraftState === 'source_changed'
    ? '原文已变化，无法恢复草稿。' : '';
  refreshReviewDraftActions();
  return saved;
}

function currentChange() {
  return {
    relative: activeFile,
    expected: activeContents,
    replacement: editText.value.replace(/\n/g, sourceNewline(activeContents)),
  };
}

function syncEditDirtyState() {
  const dirty = Boolean(activeFile && editDialog.open && editText.value !== activeContents);
  if (editDirtyBadge) editDirtyBadge.hidden = !dirty;
  if (!dirty) closeArmed = false;
  return dirty;
}

function showEditor() {
  byId('edit-source-diff').replaceChildren();
  reviewForm.hidden = true;
  editForm.hidden = false;
  editTitle.textContent = '编辑源码';
  showDiff.disabled = !editBaseAvailable || editText.value === preview.value;
  syncEditDirtyState();
  refreshReviewDraftActions();
  editText.focus();
}

function openEditor(opener, initial, review) {
  sourceNewline(activeContents);
  byId('edit-path').textContent = activeFile;
  editText.value = initial;
  closeArmed = false;
  reviewDraftState = null;
  reviewDraftNote.textContent = '';
  editError.hidden = true;
  editOpener = opener;
  editForm.hidden = review;
  reviewForm.hidden = !review;
  editDialog.showModal();
  syncEditDirtyState();
  if (review) showReviewDiff();
  else {
    showEditor();
    if (findingContext?.finding && findingContext.position && initial === activeContents) {
      const { start, end } = findingContext.position;
      editText.focus();
      editText.setSelectionRange(start, end);
      editText.scrollTop = preview.scrollTop;
    }
  }
}

window.openPrismEdit = (opener) => run(async () => {
  if (!activeFile || !activeEditable) return;
  openEditor(opener, draft ?? activeContents, false);
  await readReviewDraft();
});

window.openPrismProposal = (opener, turnId, relative, isCurrent, reportError) => run(async () => {
  if (activeFile !== relative || !activeEditable || !isCurrent()) return;
  const expected = activeContents;
  try {
    const expectedScope = window.prismAccount?.scope?.() ?? null;
    const replacement = await projectRequest('workspace_local_assistant_proposal', { expectedScope, turnId, relative, expected });
    if (currentFileIsUnchanged() && typeof replacement === 'string' && replacement !== expected) {
      openEditor(opener, replacement, true);
      const saved = await readReviewDraft();
      if (saved?.status === 'ready') reviewDraftNote.textContent = '此文件已有草稿。保留将替换原草稿。';
    }
  } catch (problem) {
    if (isCurrent()) reportError(problem);
  }
  function currentFileIsUnchanged() {
    return isCurrent() && activeFile === relative && activeEditable && activeContents === expected;
  }
});
edit.addEventListener('click', () => void window.openPrismEdit(edit));
resumeDraft.addEventListener('click', () => {
  if (startupView && typeof startupView.staged_diff === 'string') {
    const original = startupView.selected_source;
    const hasOriginal = typeof original === 'string';
    const before = byId('checkpoint-before');
    before.value = hasOriginal ? original : '';
    before.closest('label').hidden = !hasOriginal;
    byId('checkpoint-after').value = startupView.staged_diff;
    checkpointDiff.querySelector('details').open = !hasOriginal;
    const comparison = byId('checkpoint-source-diff');
    if (hasOriginal) {
      window.prismSourceDiff.show(comparison, original, startupView.staged_diff);
    } else {
      comparison.textContent = '旧草稿缺少保存时的源码，无法比较。以下是完整草稿。';
    }
    checkpointDiff.showModal();
    return;
  }
  const reference = resumeReference;
  if (reference?.draft && currentResumeReference(reference)) void window.openPrismEdit(resumeDraft);
});

editText.addEventListener('input', () => {
  draft = editText.value;
  if (activeFile) setFileDraftRecord(activeFile, draft, activeContents);
  showDiff.disabled = !editBaseAvailable || draft === preview.value;
  syncEditDirtyState();
  refreshReviewDraftActions();
});

function showReviewDiff() {
  applyEdit.disabled = false;
  saveEdit.disabled = false;
  const {expected, replacement} = currentChange();
  window.prismSourceDiff.show(byId('edit-source-diff'), expected, replacement);
  editError.hidden = true;
  editForm.hidden = true;
  reviewForm.hidden = false;
  editTitle.textContent = '审阅差异';
  refreshReviewDraftActions();
  backEdit.focus();
}

showDiff.addEventListener('click', () => {
  if (!pending && editBaseAvailable && !showDiff.disabled) showReviewDiff();
});

retainReviewDraft.addEventListener('click', () => run(async () => {
  if (!activeFile || reviewForm.hidden || retainReviewDraft.disabled) return;
  editError.hidden = true;
  await projectRequest('workspace_save_review_draft', currentChange());
  reviewDraftState = 'ready';
  reviewDraftNote.textContent = '草稿已保留在本机。';
}));

restoreReviewDraft.addEventListener('click', () => run(async () => {
  if (restoreReviewDraft.hidden) return;
  editError.hidden = true;
  const beforeRead = editText.value;
  const saved = await readReviewDraft();
  if (editText.value !== beforeRead) return;
  if (saved?.status !== 'ready') {
    if (!saved) reviewDraftNote.textContent = '此草稿已不存在。';
    editText.focus();
    return;
  }
  editText.value = saved.replacement;
  draft = editText.value;
  showReviewDiff();
}));

forgetReviewDraft.addEventListener('click', () => run(async () => {
  if (!activeFile || !reviewDraftState) return;
  editError.hidden = true;
  await projectRequest('workspace_forget_review_draft', { relative: activeFile });
  reviewDraftState = null;
  if (resumeReference?.draft && currentResumeReference(resumeReference)) {
    resumeReference.draft = false;
    renderResumeContext(resumeReference);
  }
  reviewDraftNote.textContent = '已删除本机草稿。';
  (editForm.hidden ? backEdit : editText).focus();
}));

function requestCloseEditDialog() {
  if (pending) return;
  if (syncEditDirtyState() && !closeArmed) {
    closeArmed = true;
    reviewDraftNote.textContent = '当前有未保存修改；再点一次“取消”或按 Esc 将放弃修改并关闭。';
    window.prismUX?.toast?.('内容尚未保存，再次取消将放弃本次修改', 'warn');
    return;
  }
  closeArmed = false;
  if (editDirtyBadge) editDirtyBadge.hidden = true;
  editDialog.close();
}

backEdit.addEventListener('click', () => { if (!pending) showEditor(); });
byId('close-edit').addEventListener('click', requestCloseEditDialog);
editDialog.addEventListener('cancel', (event) => {
  if (pending || !reviewForm.hidden) {
    event.preventDefault();
    if (!pending) showEditor();
    return;
  }
  if (syncEditDirtyState() && !closeArmed) {
    event.preventDefault();
    requestCloseEditDialog();
  }
});
editDialog.addEventListener('close', () => {
  closeArmed = false;
  if (editDirtyBadge) editDirtyBadge.hidden = true;
  byId('edit-source-diff').replaceChildren();
  if (activeFile) focusWorkspaceControl(editOpener === resumeDraft && resumeDraft.hidden ? edit : editOpener);
  editOpener = null;
});

saveEdit.addEventListener('click', () => run(async () => {
  if (!editBaseAvailable || saveEdit.disabled || reviewForm.hidden) return;
  editError.hidden = true;
  saveEdit.setAttribute('aria-disabled', 'true');
  try {
    const relative = await projectRequest('workspace_export', currentChange());
    if (!relative) return;
    draft = null;
    editDialog.close();
    status.textContent = `已保存 ${relative}`;
    try {
      const updated = await projectRequest('workspace_list', { relative: locationPath });
      paintDirectoryPage(updated, 0);
      while (!listedFiles.has(activeFile) && directoryOffset !== null) await loadNextPage();
    } catch (problem) {
      if (problem === workspaceChanged) throw problem;
      status.textContent = `已保存 ${relative}，重新打开目录可查看副本。`;
    }
  } finally {
    saveEdit.removeAttribute('aria-disabled');
  }
}, '正在保存修改副本…'));

async function refreshAfterEdit(relative, message) {
  try {
    displaySource(await projectRequest('workspace_read', { relative }));
    status.textContent = message;
  } catch (problem) {
    if (problem === workspaceChanged) throw problem;
    clearFile();
    entries.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
    status.textContent = message + '，请重新打开文件。';
  }
}

applyEdit.addEventListener('click', () => run(async () => {
  if (!activeFile || !activeEditable || !editBaseAvailable || applyEdit.disabled || reviewForm.hidden) return;
  editError.hidden = true;
  const relative = activeFile;
  applyEdit.setAttribute('aria-disabled', 'true');
  try {
    const receipt = await projectRequest('workspace_apply_edit', currentChange());
    clearFileDraftRecord(relative);
    editDialog.close();
    const message = receipt.draftCleanupFailed ? '已应用修改，未能清除本机草稿。' : '已应用修改';
    await refreshAfterEdit(relative, message);
  } catch (problem) {
    if (problem === workspaceChanged) throw problem;
    const expected = activeContents;
    try {
      const current = await projectRequest('workspace_read', { relative });
      if (current !== expected) {
        displaySource(current);
        applyEdit.disabled = true;
        saveEdit.disabled = true;
        backEdit.focus();
      }
    } catch (readProblem) {
      if (readProblem === workspaceChanged) throw readProblem;
      editBaseAvailable = false;
      applyEdit.disabled = true;
      saveEdit.disabled = true;
      backEdit.focus();
    }
    throw problem;
  } finally {
    applyEdit.removeAttribute('aria-disabled');
  }
}, '正在应用修改…'));

undoEdit.addEventListener('click', () => {
  const view = fileActionView;
  if (pending || !view?.receipt || !sameFileActionView(view) || activeContents !== view.expected) return;
  view.confirming = true;
  renderFileActions(view);
  cancelUndo.focus();
});

function leaveUndoConfirmation() {
  const view = fileActionView;
  if (!view?.confirming || view.applying) return;
  view.confirming = false;
  renderFileActions(view);
  undoEdit.focus();
}

cancelUndo.addEventListener('click', leaveUndoConfirmation);
fileActionsDialog.addEventListener('cancel', event => {
  if (fileActionView?.confirming) {
    event.preventDefault();
    leaveUndoConfirmation();
  }
});

confirmUndo.addEventListener('click', () => {
  const view = fileActionView;
  if (pending || !view?.confirming || !view.receipt || !sameFileActionView(view) || activeContents !== view.expected) return;
  void run(async () => {
    const relative = view.relative;
    view.applying = true;
    renderFileActions(view);
    try {
      await projectRequest('workspace_undo_edit', { relative, editId: view.receipt.editId });
    } catch (problem) {
      if (problem === workspaceChanged) throw problem;
      view.receipt = null;
      try {
        const contents = await projectRequest('workspace_read', { relative });
        if (contents !== view.expected) displaySource(contents);
      } catch (readProblem) {
        if (readProblem === workspaceChanged) throw readProblem;
        editBaseAvailable = false;
      }
      if (!sameFileActionView(view)) throw problem;
      view.applying = false;
      view.confirming = false;
      renderFileActions(view);
      showFileActionsError(problem, '无法撤销文件修改，请重新核对文件。');
      fileActionsError.focus();
      return;
    }
    fileActionsDialog.close();
    draft = null;
    await refreshAfterEdit(relative, '已撤销修改');
  });
});

if (!window.__TAURI__?.core?.invoke) {
  choose.disabled = true;
  status.textContent = '请在 Prism 客户端打开本地工作区。';
}

chooseFromEmpty.addEventListener('click', () => choose.click());
chooseFromEmpty.disabled = choose.disabled;

const memoryOpener = byId('local-memory');
const memoryDialog = byId('memory-dialog');
const memoryMeter = byId('system-memory-meter');
let memoryTimer;
let memoryGeneration = 0;
const memoryReading = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const numberWithOneDecimal = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function memorySize(bytes) {
  if (!memoryReading(bytes)) return '暂无数据';
  if (bytes >= 1024 ** 3) return numberWithOneDecimal.format(bytes / (1024 ** 3)) + ' GiB';
  if (bytes >= 1024 ** 2) return numberWithOneDecimal.format(bytes / (1024 ** 2)) + ' MiB';
  if (bytes >= 1024) return numberWithOneDecimal.format(bytes / 1024) + ' KiB';
  return String(bytes) + ' B';
}

function showMemory(sample) {
  const total = sample.system_total_bytes;
  const used = sample.system_used_bytes;
  const known = memoryReading(total) && total > 0 && memoryReading(used) && used <= total;
  memoryMeter.hidden = !known;
  memoryMeter.value = known ? 100 * used / total : 0;
  byId('system-memory-values').textContent = known ? memorySize(used) + ' / ' + memorySize(total) : '暂无数据';
  byId('process-memory-values').textContent = memorySize(sample.process_rss_bytes);
  byId('process-memory-share').textContent = memoryReading(sample.process_share_percent)
    ? '物理内存的 ' + numberWithOneDecimal.format(sample.process_share_percent) + '%'
    : '占比暂无数据';
}

async function sampleMemory(generation) {
  if (generation !== memoryGeneration || !memoryDialog.open || document.hidden) return;
  let sample = {};
  try {
    sample = await invoke('workspace_sample_memory');
  } catch {
    // A missing or failed sample uses the same empty reading as a missing OS counter.
  }
  if (generation !== memoryGeneration || !memoryDialog.open || document.hidden) return;
  showMemory(sample);
  memoryTimer = window.setTimeout(() => sampleMemory(generation), 3000);
}

function resetMemorySampling() {
  window.clearTimeout(memoryTimer);
  return ++memoryGeneration;
}

memoryOpener.addEventListener('click', () => {
  if (memoryDialog.open) return;
  showMemory({});
  memoryDialog.showModal();
  void sampleMemory(resetMemorySampling());
});
byId('close-memory').addEventListener('click', () => memoryDialog.close());
memoryDialog.addEventListener('close', () => {
  resetMemorySampling();
  focusWorkspaceControl(memoryOpener);
});
document.addEventListener('visibilitychange', () => {
  if (memoryDialog.open) void sampleMemory(resetMemorySampling());
});

const historyOpener = byId('local-review-history');
const reviewFile = byId('run-local-review');
const reviewDialog = byId('local-review-dialog');
const reportItems = byId('local-reports');
const reviewMessage = byId('local-review-status');
const reviewFailure = byId('local-review-error');
const reviewClose = byId('close-local-review');
const reportDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'short' });
let reviewOpener = null;
let reviewBusy = false;

function renderFindingContext() {
  const { report, finding, position } = findingContext;
  byId('finding-context').hidden = false;
  const related = finding ? `第 ${finding.line} 行 · ${finding.message}` : '已打开报告对应的文件。';
  const locEl = byId('finding-location');
  locEl.textContent = findingContext.recheckNote || (position ? related : '当前文件与报告版本或行号无法核对，可复查当前版本。');
  locEl.style.cursor = finding?.line && position ? 'pointer' : '';
  locEl.title = finding?.line && position ? '点击跳转并高亮目标行' : '';
  byId('finding-ask').hidden = !finding || !position || !window.prismAccount?.scope?.();
  byId('finding-recheck').textContent = report.mode === 'model' ? '模型复查…' : '复查当前文件';
}

function syncFindingsForFile(report, focusFinding = null) {
  if (!report?.relative_path) return;
  const list = Array.isArray(report.findings) ? report.findings : [];
  const items = list
    .filter((f) => Number(f?.line) > 0)
    .map((f) => ({
      line: Number(f.line),
      severity: String(f.severity || 'medium'),
      message: String(f.message || ''),
      rule: String(f.rule || ''),
      report,
      finding: f,
    }));
  findingsByFile.set(report.relative_path, items);
  if (activeFile === report.relative_path) {
    activeFileFindings = items;
    window.dispatchEvent(new CustomEvent('prism:file-findings-updated', {
      detail: { file: activeFile, items, focusLine: focusFinding?.line || null },
    }));
  }
}

function locateFinding(report, finding) {
  if (pending || reviewBusy) return;
  const revision = reviewRevision;
  void run(async () => {
    reviewBusy = true;
    reviewFailure.hidden = true;
    try {
      if (!window.prismReportNavigation.matchesProject(report, scope)) {
        const chosen = await projectRequest('workspace_choose');
        if (!chosen) return;
        await applyOpenedWorkspace(chosen);
        if (!window.prismReportNavigation.matchesProject(report, scope)) {
          throw '所选项目与这份报告不符，请从本地记录重新选择原项目。';
        }
      }
      const relative = report.relative_path;
      const folder = parentPath(relative);
      const item = (folder === locationPath && listedFiles.get(relative))
        || (await loadDirectory(folder, relative)).get(relative);
      if (!item) throw '此文件已移动或无法预览，请重新打开原项目核对。';
      const contents = await projectRequest('workspace_read', { relative });
      const position = await window.prismReportNavigation.sourcePosition(contents, report.content_sha256, finding?.line ?? 1);
      if (revision !== reviewRevision) return;
      await openFile(item.entry, relative, item.button, contents);
      findingContext = { report, finding, position };
      syncFindingsForFile(report, finding);
      renderFindingContext();
      reviewOpener = preview;
      if (reviewDialog.open) reviewDialog.close();
      window.prismPageHost?.closeAllPages?.();
      workspace.dispatchEvent(new CustomEvent('prism:project-opened', { cancelable: true, detail: preview }));
      workspace.dispatchEvent(new CustomEvent('prism:file-opened', { detail: preview }));
      preview.focus();
      if (position && finding) {
        jumpToLine(finding.line, position.start, position.end);
      }
    } catch (problem) {
      if (revision !== reviewRevision) return;
      if (!reviewDialog.open) throw problem;
      reviewFailure.hidden = false;
      reviewFailure.textContent = typeof problem === 'string' ? problem : '无法打开报告对应的文件。';
    } finally {
      if (revision === reviewRevision) reviewBusy = false;
    }
  });
}

function reportLocationButton(report, finding) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'report-source-link';
  button.textContent = finding ? `第 ${finding.line} 行` : '打开文件';
  const action = window.prismReportNavigation.matchesProject(report, scope) ? '打开文件' : '选择原项目并打开文件';
  button.setAttribute('aria-label', `${action} ${report.relative_path}${finding ? ' 第 ' + finding.line + ' 行' : ''}`);
  button.addEventListener('click', () => locateFinding(report, finding));
  return button;
}

byId('finding-ask').addEventListener('click', () => void run(async () => {
  const context = findingContext;
  if (!context?.finding || !context.position || !window.prismAccount?.scope?.()) return;
  const latest = await projectRequest('workspace_read', { relative: activeFile });
  if (latest !== activeContents) {
    displaySource(latest);
    return;
  }
  const { report, finding } = context;
  const question = `请解释本地审查报告中 ${report.relative_path} 第 ${finding.line} 行的发现「${finding.message}」，并给出修复和复查建议。`;
  window.dispatchEvent(new CustomEvent('prism:open-report-question', { detail: { text: question } }));
}));

byId('finding-recheck').addEventListener('click', async event => {
  const context = findingContext;
  if (pending || !context) return;
  const opener = event.currentTarget;
  let ready = false;
  await run(async () => {
    const latest = await projectRequest('workspace_read', { relative: activeFile });
    if (latest !== activeContents) displaySource(latest);
    ready = true;
  });
  if (!ready || findingContext !== context) return;
  if (context.report.mode === 'model') {
    window.dispatchEvent(new CustomEvent('prism:model-review', { detail: opener }));
  } else {
    startLocalReview(opener, context.finding);
  }
});

function paintReports(reports) {
  for (const report of reports) {
    const article = document.createElement('article');
    const heading = document.createElement('h3');
    heading.textContent = report.workspace + ' / ' + report.relative_path;
    const timestamp = document.createElement('p');
    timestamp.className = 'path';
    timestamp.textContent = (report.mode === 'model' ? '模型辅助 · ' : '') + reportDate.format(new Date(report.created_at_ms));
    article.append(heading, timestamp);
    if (!report.workspace_sha256) {
      const note = document.createElement('p');
      note.className = 'path';
      note.textContent = '旧报告未记录项目标识，定位时请核对原项目目录。';
      article.append(note);
    }
    if (report.findings.length) {
      const findings = document.createElement('ul');
      for (const finding of report.findings) {
        const item = document.createElement('li');
        item.append(reportLocationButton(report, finding), document.createTextNode(finding.message));
        findings.append(item);
      }
      article.append(findings);
    } else {
      const clean = document.createElement('p');
      clean.textContent = report.mode === 'model' ? '本次模型辅助未列出问题。' : '本次规则未发现问题。';
      article.append(clean, reportLocationButton(report, null));
    }
    if (report.report_key) {
      const reportActions = document.createElement('div');
      reportActions.className = 'hosting-actions';
      const hostReport = document.createElement('button');
      hostReport.type = 'button';
      hostReport.textContent = '托管报告';
      hostReport.setAttribute('aria-haspopup', 'dialog');
      hostReport.addEventListener('click', () => {
        if (reviewBusy) return;
        reviewDialog.close();
        window.openPrismHosting(report.report_key, reviewOpener, hostReport);
      });
      const exportReport = document.createElement('button');
      exportReport.type = 'button';
      exportReport.textContent = '导出托管报告';
      exportReport.addEventListener('click', async () => {
        if (reviewBusy) return;
        const revision = reviewRevision;
        reviewBusy = true;
        exportReport.setAttribute('aria-disabled', 'true');
        reviewClose.setAttribute('aria-disabled', 'true');
        reviewFailure.hidden = true;
        reviewMessage.textContent = '';
        try {
          const exported = await invoke('workspace_export_hosting_report', { reportKey: report.report_key });
          if (revision === reviewRevision && exported) {
            reviewMessage.textContent = '托管报告已导出。';
          }
        } catch (problem) {
          if (revision !== reviewRevision) return;
          reviewFailure.textContent = typeof problem === 'string' ? problem : '无法导出托管报告。';
          reviewFailure.hidden = false;
        } finally {
          if (revision === reviewRevision) {
            reviewBusy = false;
            exportReport.removeAttribute('aria-disabled');
            reviewClose.removeAttribute('aria-disabled');
            exportReport.focus();
          }
        }
      });
      if (window.prismAccount?.scope?.()) reportActions.append(hostReport);
      reportActions.append(exportReport);
      article.append(reportActions);
    }
    reportItems.append(article);
  }
}

let reviewRevision = 0;

async function showReview(opener, request, working) {
  if (reviewBusy || reviewDialog.open) return;
  const revision = ++reviewRevision;
  reviewOpener = opener;
  reviewBusy = true;
  reviewClose.setAttribute('aria-disabled', 'true');
  reportItems.replaceChildren();
  reviewMessage.textContent = working;
  reviewFailure.hidden = true;
  reviewDialog.showModal();
  try {
    const { reports, unreadable, note } = await request();
    if (revision !== reviewRevision) return;
    paintReports(reports);
    reviewMessage.textContent = unreadable
      ? unreadable + ' 份记录无法读取。'
      : note || (reports.length ? '' : '没有本地审查记录。');
  } catch (problem) {
    if (revision !== reviewRevision) return;
    reviewMessage.textContent = '';
    reviewFailure.textContent = typeof problem === 'string' ? problem : '无法读取本地审查报告。';
    reviewFailure.hidden = false;
  } finally {
    if (revision === reviewRevision) {
      reviewBusy = false;
      reviewClose.removeAttribute('aria-disabled');
    }
  }
}

window.addEventListener('prism:account-changed', () => {
  const generation = ++workspaceGeneration;
  const focused = document.activeElement;
  const moveFocus = [workspace, entries, editDialog, copyDialog, checkpointDiff, fileActionsDialog, reviewDialog]
    .some(region => region.contains(focused));
  pending = false;
  reviewRevision++;
  reviewBusy = false;
  reportItems.replaceChildren();
  reviewMessage.textContent = '';
  reviewFailure.textContent = '';
  reviewFailure.hidden = true;
  reviewClose.removeAttribute('aria-disabled');
  if (reviewDialog.open) reviewDialog.close();
  if (checkpointDiff.open) checkpointDiff.close();
  scope = startupView = resumeReference = fileActionView = editOpener = null;
  directoryOffset = null;
  directoryMore.hidden = true;
  listedNames.clear();
  listedFiles.clear();
  resumeRevision++;
  resumeLabel = locationPath = '';
  editBaseAvailable = false;
  workspace.hidden = true;
  openTabs = [];
  draftsByFile.clear();
  renderOpenTabs();
  clearFile();
  entries.replaceChildren();
  preview.dispatchEvent(new CustomEvent('prism:source-painted', {detail:{lines:0}}));
  byId('edit-source-diff').replaceChildren();
  byId('checkpoint-source-diff').replaceChildren();
  byId('checkpoint-before').value = byId('checkpoint-after').value = '';
  for (const node of [directory, sourceFacts, status, error, resumeStatus, fileActionsStatus,
    fileActionsError, editRecovery, editStatus, editError, byId('edit-path'),
    byId('file-actions-path'), byId('directory-facts')]) node.textContent = '';
  delete status.dataset.waiting;
  delete editStatus.dataset.waiting;
  error.hidden = true;
  renderResumeContext();
  refreshControls();
  if (window.prismAccount?.scope()) void readResumeHint();
  if (moveFocus) requestAnimationFrame(() => {
    if (generation !== workspaceGeneration || document.querySelector('dialog[open]')) return;
    const next = window.prismAccount?.scope() ? byId('role-home-title') : byId('desktop-account-name');
    if (next.getClientRects().length) next.focus({preventScroll:true});
  });
});

resumeTaskReport.addEventListener('click', () => {
  const reference = resumeReference;
  if (pending || reference?.task?.status !== 'completed' || !reference.task.report_key
    || !currentResumeReference(reference)) return;
  const { task_key: taskKey, report_key: reportKey } = reference.task;
  void showReview(resumeTaskReport, async () => {
    const report = await invoke('workspace_resumed_task_report', { taskKey, reportKey });
    if (!currentResumeReference(reference) || report?.report_key !== reportKey
      || report.relative_path !== reference.relative || report.mode !== 'fixed') {
      throw '上次报告已无法与当前文件核对。';
    }
    return { reports: [report], unreadable: 0 };
  }, '正在读取上次报告…');
});

function startLocalReview(opener, previousFinding = null) {
  if (!activeFile || pending || reviewBusy) return;
  const relative = activeFile;
  const expected = activeContents;
  const sourceContext = findingContext;
  fileActionsDialog.close();
  void showReview(opener, async () => {
    const report = await invoke('workspace_review_file', { relative, expected });
    syncFindingsForFile(report);
    let note = '';
    if (previousFinding?.rule) {
      const remaining = report.findings.filter(item => item.rule === previousFinding.rule).length;
      note = remaining ? `复查完成，本次结果列出 ${remaining} 项同规则发现。` : '复查完成，本次结果未再列出同规则发现。';
      if (sourceContext && findingContext === sourceContext && activeFile === relative && activeContents === expected) {
        sourceContext.recheckNote = note;
        renderFindingContext();
      }
    }
    return { reports: [report], unreadable: 0, note };
  }, '正在检查本地规则…');
}
reviewFile.addEventListener('click', () => startLocalReview(fileActions));
if (popoutCurrentFile) {
  popoutCurrentFile.addEventListener('click', () => {
    window.prismPopout?.openCurrent?.();
  });
}
if (quickLocalReview) quickLocalReview.addEventListener('click', () => startLocalReview(quickLocalReview));
if (quickAskLing) {
  quickAskLing.addEventListener('click', () => {
    if (!activeFile) return;
    const panel = byId('assistant-chat-panel');
    if (panel?.hidden) byId('workspace-chat')?.click();
    const text = `请结合当前打开的文件 ${activeFile} 为我分析潜在风险并给出改进建议。`;
    window.dispatchEvent(new CustomEvent('prism:open-report-question', { detail: { text } }));
  });
}
if (entriesFilter) {
  entriesFilter.addEventListener('input', () => applyEntriesFilter());
}

function applyEntriesFilter() {
  const q = (entriesFilter?.value || '').trim().toLowerCase();
  for (const li of entries.querySelectorAll('li')) {
    const name = (li.textContent || '').toLowerCase();
    const rel = li.querySelector('button')?.dataset?.relative || '';
    const isDir = li.querySelector('.entry-icon')?.dataset?.kind === 'folder';
    const textMatch = !q || name.includes(q);
    const gitMatch = !gitFilterOnly || isDir || (rel && gitModifiedSet.has(rel));
    li.hidden = !(textMatch && gitMatch);
  }
}

async function reopenClosedTab() {
  if (!scope || !closedTabsStack.length) {
    window.prismUX?.toast?.('没有可恢复的已关闭标签');
    return false;
  }
  const next = closedTabsStack.shift();
  if (!next?.path) return false;
  const opened = await openWorkspaceFileByPath(next.path);
  if (opened) window.prismUX?.hud?.('file', `已恢复 ${next.name}`);
  return opened;
}

function applyCodeAppearance() {
  const paper = byId('code-paper');
  if (paper) {
    paper.style.setProperty('--code-font-size', `${codeZoomPx}px`);
    paper.classList.toggle('is-wrapped', wrapEnabled);
  }
  if (preview) preview.wrap = wrapEnabled ? 'soft' : 'off';
  if (codeWrapToggle) codeWrapToggle.setAttribute('aria-pressed', String(wrapEnabled));
  window.dispatchEvent(new Event('resize'));
}
applyCodeAppearance();

function toggleWrap() {
  wrapEnabled = !wrapEnabled;
  applyCodeAppearance();
  window.prismUX?.hud?.('code', wrapEnabled ? '自动换行：开启' : '自动换行：关闭');
  return wrapEnabled;
}

function adjustCodeZoom(delta) {
  if (delta === 0) codeZoomPx = 13.5;
  else codeZoomPx = Math.max(11, Math.min(22, Number((codeZoomPx + delta * 1.5).toFixed(1))));
  try { localStorage.setItem('prism:codeZoom', String(codeZoomPx)); } catch { /* ignore */ }
  applyCodeAppearance();
  window.prismUX?.hud?.('code', `字号 ${codeZoomPx}px`);
  return codeZoomPx;
}

function toggleZenMode(force) {
  zenMode = typeof force === 'boolean' ? force : !zenMode;
  document.body.classList.toggle('is-zen-mode', zenMode);
  if (zenModeToggle) zenModeToggle.setAttribute('aria-pressed', String(zenMode));
  window.prismUX?.hud?.('sparkles', zenMode ? '专注模式 · ⇧⌘Z 退出' : '退出专注模式');
  return zenMode;
}

function stepFinding(dir = 1) {
  if (!activeFileFindings.length) {
    window.prismUX?.toast?.('当前文件暂无本地审查发现');
    return null;
  }
  findingStepIndex = (findingStepIndex + dir + activeFileFindings.length) % activeFileFindings.length;
  const item = activeFileFindings[findingStepIndex];
  if (item?.line) {
    jumpToLine(item.line);
    window.dispatchEvent(new CustomEvent('prism:show-finding-popover', { detail: { finding: item, index: findingStepIndex, total: activeFileFindings.length } }));
    window.prismUX?.hud?.('alert', `发现 ${findingStepIndex + 1}/${activeFileFindings.length} · L${item.line}`);
  }
  return item;
}

openFileTabsEl?.addEventListener('dblclick', (e) => {
  if (e.target === openFileTabsEl) toggleZenMode();
});
codeWrapToggle?.addEventListener('click', () => toggleWrap());
zenModeToggle?.addEventListener('click', () => toggleZenMode());

let quickOpenGen = 0;
let quickOpenItems = [];
let quickOpenActive = 0;

function renderQuickOpenList() {
  if (!quickOpenResults) return;
  quickOpenResults.replaceChildren();
  quickOpenItems.forEach((entry, idx) => {
    const li = document.createElement('li');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'prism-search-hit';
    if (idx === quickOpenActive) btn.classList.add('is-active');
    const pathEl = document.createElement('strong');
    pathEl.textContent = entry.path;
    const metaEl = document.createElement('span');
    metaEl.className = 'prism-quick-open-meta';
    metaEl.textContent = `${isEntryEditable(entry, entry.path) ? '可编辑' : '只读'} · ${(Number(entry.size || 0) / 1024).toFixed(1)} KB`;
    btn.append(pathEl, metaEl);
    btn.addEventListener('click', () => {
      quickOpenDialog?.close();
      void openWorkspaceFileByPath(entry.path);
    });
    li.append(btn);
    quickOpenResults.append(li);
  });
}

async function runQuickOpen() {
  if (!quickOpenInput || !quickOpenStatus) return;
  const gen = ++quickOpenGen;
  const query = quickOpenInput.value.trim();
  quickOpenStatus.textContent = '正在扫描项目文件…';
  try {
    const reply = await projectRequest('workspace_list_files', { query: query || null, limit: 80 });
    if (gen !== quickOpenGen) return;
    quickOpenItems = Array.isArray(reply?.files) ? reply.files : [];
    quickOpenActive = 0;
    renderQuickOpenList();
    quickOpenStatus.textContent = quickOpenItems.length
      ? `匹配 ${quickOpenItems.length} 个文件（已扫描 ${reply?.scanned || 0} 个${reply?.truncated ? '，结果已截断' : ''}）`
      : '未找到匹配的文件。';
  } catch (err) {
    if (gen !== quickOpenGen) return;
    quickOpenStatus.textContent = typeof err === 'string' ? err : '文件列表读取失败。';
  }
}

function openQuickOpen() {
  if (!scope || !quickOpenDialog) {
    window.prismUX?.toast?.('请先选择一个本地工作区目录');
    return;
  }
  window.prismPageHost?.closeAllPages?.();
  if (!quickOpenDialog.open) quickOpenDialog.showModal();
  quickOpenInput?.focus();
  quickOpenInput?.select();
  void runQuickOpen();
}

quickOpenBtn?.addEventListener('click', () => openQuickOpen());
byId('quick-open-close')?.addEventListener('click', () => quickOpenDialog?.close());
let quickOpenTimer = 0;
quickOpenInput?.addEventListener('input', () => {
  window.clearTimeout(quickOpenTimer);
  quickOpenTimer = window.setTimeout(() => void runQuickOpen(), 120);
});
quickOpenInput?.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    quickOpenDialog?.close();
    return;
  }
  if (e.key === 'ArrowDown' && quickOpenItems.length) {
    e.preventDefault();
    quickOpenActive = (quickOpenActive + 1) % quickOpenItems.length;
    renderQuickOpenList();
  } else if (e.key === 'ArrowUp' && quickOpenItems.length) {
    e.preventDefault();
    quickOpenActive = (quickOpenActive - 1 + quickOpenItems.length) % quickOpenItems.length;
    renderQuickOpenList();
  } else if (e.key === 'Enter' && quickOpenItems[quickOpenActive]) {
    e.preventDefault();
    const chosen = quickOpenItems[quickOpenActive];
    quickOpenDialog?.close();
    void openWorkspaceFileByPath(chosen.path);
  }
});

async function refreshRecentWorkspaces() {
  if (!recentWorkspacesBar || !window.__TAURI__?.core?.invoke) return;
  try {
    const items = await invoke('workspace_recent_workspaces');
    recentWorkspacesBar.replaceChildren();
    if (!Array.isArray(items) || !items.length) {
      recentWorkspacesBar.hidden = true;
      return;
    }
    const label = document.createElement('span');
    label.className = 'prism-recent-label';
    label.textContent = '最近：';
    recentWorkspacesBar.append(label);
    for (const item of items.slice(0, 5)) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'prism-recent-pill';
      btn.textContent = item.branch ? `${item.label} (${item.branch})` : item.label;
      btn.title = `切换到最近工作区：${item.label}`;
      btn.addEventListener('click', () => void openRecentWorkspace(item.id));
      recentWorkspacesBar.append(btn);
    }
    recentWorkspacesBar.hidden = false;
  } catch {
    recentWorkspacesBar.hidden = true;
  }
}

async function openRecentWorkspace(id) {
  if (!id) return false;
  let switched = false;
  await run(async (showWaiting) => {
    const next = await invoke('workspace_open_recent', { id });
    if (next) {
      switched = await applyOpenedWorkspace(next, document.activeElement, showWaiting);
      void refreshRecentWorkspaces();
      void refreshGitStatus();
    }
  }, '正在切换工作区…');
  return switched;
}

async function refreshGitStatus() {
  if (!gitStatusBar || !scope) {
    if (gitStatusBar) gitStatusBar.hidden = true;
    gitStatusData = null;
    gitModifiedSet = new Set();
    return null;
  }
  try {
    const reply = await projectRequest('workspace_git_status');
    gitStatusData = reply;
    gitModifiedSet = new Set((reply?.modified || []).map((m) => m.path));
    if (!reply?.available) {
      gitStatusBar.hidden = true;
      return reply;
    }
    const count = reply.modified?.length || 0;
    if (gitStatusBranch) {
      gitStatusBranch.textContent = `⎇ ${reply.branch || 'HEAD'}${reply.commit_short ? ` · ${reply.commit_short}` : ''}${count ? ` · ${count} 改动` : ' · 干净'}`;
    }
    if (gitFilterToggle) gitFilterToggle.disabled = count === 0;
    if (gitBatchReviewBtn) gitBatchReviewBtn.disabled = count === 0;
    gitStatusBar.hidden = false;
    window.dispatchEvent(new CustomEvent('prism:git-status-updated', { detail: reply }));
    applyEntriesFilter();
    return reply;
  } catch {
    gitStatusBar.hidden = true;
    return null;
  }
}

async function batchReviewPaths(paths) {
  if (!scope || !Array.isArray(paths) || !paths.length) {
    window.prismUX?.toast?.('当前没有待预检的文件');
    return null;
  }
  const reply = await projectRequest('workspace_batch_review', { relativePaths: paths.slice(0, 25) });
  if (batchReviewPanel) {
    batchReviewPanel.replaceChildren();
    const head = document.createElement('div');
    head.className = 'prism-batch-head';
    const summary = document.createElement('strong');
    summary.textContent = `批量预检完成：${reply.total_files} 个文件，${reply.files_with_findings} 个存在发现（共 ${reply.total_findings} 条）`;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '收起';
    closeBtn.addEventListener('click', () => { batchReviewPanel.hidden = true; });
    head.append(summary, closeBtn);
    batchReviewPanel.append(head);
    const list = document.createElement('ul');
    list.className = 'prism-batch-list';
    for (const item of reply.items || []) {
      if (item.path && Array.isArray(item.findings) && item.findings.length) {
        syncFindingsForFile({ relative_path: item.path, findings: item.findings });
      }
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = item.error
        ? `${item.path} · 读取失败：${item.error}`
        : `${item.path} · ${item.findings.length ? `${item.findings.length} 条规则发现` : '未发现规则问题'}`;
      btn.addEventListener('click', () => {
        if (item.path && Array.isArray(item.findings) && item.findings.length) {
          syncFindingsForFile({ relative_path: item.path, findings: item.findings });
        }
        const firstLine = item.findings?.[0]?.line || 1;
        void openWorkspaceFileByPath(item.path, firstLine);
      });
      li.append(btn);
      list.append(li);
    }
    batchReviewPanel.append(list);
    batchReviewPanel.hidden = false;
  }
  return reply;
}

gitFilterToggle?.addEventListener('click', () => {
  gitFilterOnly = !gitFilterOnly;
  gitFilterToggle.setAttribute('aria-pressed', String(gitFilterOnly));
  applyEntriesFilter();
  window.prismUX?.hud?.('filter', gitFilterOnly ? '仅显示 Git 改动文件' : '显示全部文件');
});
gitBatchReviewBtn?.addEventListener('click', () => {
  const paths = (gitStatusData?.modified || []).map((m) => m.path);
  void run(() => batchReviewPaths(paths), '正在批量预检改动文件…');
});

window.addEventListener('prism:account-changed', () => void refreshRecentWorkspaces());
workspace.addEventListener('prism:project-opened', () => {
  void refreshRecentWorkspaces();
  void refreshGitStatus();
});
historyOpener.addEventListener('click', () => showReview(
  historyOpener, () => invoke('workspace_review_history'), '正在读取本地记录…',
));
reviewDialog.addEventListener('cancel', (event) => {
  if (reviewBusy) event.preventDefault();
});
reviewClose.addEventListener('click', () => { if (!reviewBusy) reviewDialog.close(); });
reviewDialog.addEventListener('close', () => {
  const resumedReportIsGone = reviewOpener === resumeTaskReport && resumeTaskReport.hidden;
  focusWorkspaceControl(resumedReportIsGone ? (activeFile ? fileActions : directory) : reviewOpener);
});

function focusWorkspaceControl(control) {
  if (!control?.isConnected) return;
  if (workspaceOptionsDialog.contains(control) && !workspaceOptionsDialog.open) workspaceOptions.focus();
  else if (!control.getClientRects().length && document.body.classList.contains('on-role-home')) (byId('role-all').hidden ? byId('desktop-home') : byId('role-all'))?.focus({preventScroll:true});
  else control.focus();
}

byId('close-checkpoint-diff').addEventListener('click', () => checkpointDiff.close());
checkpointDiff.addEventListener('close', () => {
  byId('checkpoint-source-diff').replaceChildren();
  checkpointDiff.querySelector('details').open = false;
  byId('checkpoint-before').value = '';
  byId('checkpoint-after').value = '';
  focusWorkspaceControl(resumeDraft);
});

function showStartupView(view) {
  directoryMore.hidden = true;
  clearFile();
  workspace.hidden = false;
  directory.textContent = [resumeLabel, view.folder].filter(Boolean).join(' / ');
  renderEntries(view.file_tree.entries, view);
  byId('directory-facts').textContent = '';
  sourceFacts.hidden = true;
  if (typeof view.selected_source === 'string') {
    fileTitle.textContent = view.selected_file;
    preview.value = view.selected_source;
    preview.hidden = false;
    preview.dispatchEvent(new CustomEvent('prism:source-painted'));
  }
  status.textContent = '上次保存 · 打开项目后可继续操作';
  const commit = shortCommit(view.commit_sha);
  renderResumeContext({
    gitText: commit ? `保存时提交 ${commit}` : '',
    task: view.task?.status === 'completed' ? { ...view.task, report_key: null } : view.task,
    draft: typeof view.staged_diff === 'string',
  });
  refreshControls();
}

async function readResumeHint() {
  if (!window.prismAccount?.scope()) return;
  const revision = resumeRevision;
  const conversationRevision = checkpointConversationRevision;
  try {
    const hint = await invoke('workspace_resume_hint');
    if (revision !== resumeRevision) return;
    resumeLabel = hint?.label || '';
    if (!scope && !pending && hint?.startup && Array.isArray(hint.startup.file_tree?.entries)) {
      startupView = hint.startup;
      if (conversationRevision !== checkpointConversationRevision) startupView.local_conversation = null;
      showStartupView(startupView);
    }
    refreshResumeControls();
  } catch {
    // A missing or unavailable hint must leave manual project opening usable.
  }
}

function changeRememberedView(remember) {
  if (remember ? !scope : !resumeLabel) return;
  return run(async () => {
    resumeStatus.textContent = '';
    try {
      if (remember) {
        await projectRequest('workspace_remember_view', {
          folder: locationPath, selectedFile: activeFile, restoreOnLaunch: true,
        });
        resumeLabel = scope.label;
        resumeStatus.textContent = window.prismAccount?.scope()
          ? '已保存到本机，下次登录此账号可恢复。'
          : '已保存到本机，下次手动选择同一文件夹可恢复。';
      } else {
        await projectRequest('workspace_forget_view');
        resumeLabel = '';
        if (startupView) {
          startupView = null;
          clearFile();
          renderResumeContext();
          entries.replaceChildren();
          workspace.hidden = true;
          status.textContent = '';
        }
        resumeStatus.textContent = '已忘记之前的位置。';
        if (workspaceOptionsDialog.open && document.activeElement === forgetWorkspace) {
          (scope ? rememberWorkspace : closeWorkspaceOptions).focus();
        }
      }
      resumeRevision += 1;
    } catch (problem) {
      if (problem === workspaceChanged) throw problem;
      resumeStatus.textContent = typeof problem === 'string' ? problem : '未能更新记住的位置，请重试。';
    }
  });
}

workspaceOptions.addEventListener('click', () => {
  resumeStatus.textContent = '';
  refreshResumeControls();
  const logoutBtn = document.getElementById('workspace-options-logout');
  if (logoutBtn) logoutBtn.hidden = !window.prismAccount?.scope?.();
  workspaceOptionsDialog.showModal();
});
closeWorkspaceOptions.addEventListener('click', () => workspaceOptionsDialog.close());
rememberWorkspace.addEventListener('click', () => void changeRememberedView(true));
forgetWorkspace.addEventListener('click', () => void changeRememberedView(false));
workspaceOptionsDialog.addEventListener('click', event => {
  if (event.target.closest('button[aria-haspopup="dialog"]')) workspaceOptionsDialog.close();
}, { capture: true });

let scrollPersistTimer = 0;
preview.addEventListener('scroll', () => {
  if (!activeFile || preview.hidden) return;
  window.clearTimeout(scrollPersistTimer);
  scrollPersistTimer = window.setTimeout(writeWsSession, 250);
}, { passive: true });

function selectLineRange(startLine, endLine) {
  if (preview.hidden || !activeContents) return null;
  const lines = activeContents.split(/\r\n|\r|\n/);
  const lo = Math.max(1, Math.min(lines.length, Math.min(startLine, endLine)));
  const hi = Math.max(lo, Math.min(lines.length, Math.max(startLine, endLine)));
  let startOff = 0;
  for (let i = 0; i < lo - 1; i++) startOff += lines[i].length + 1;
  let endOff = startOff;
  for (let i = lo - 1; i < hi; i++) endOff += lines[i].length + (i < hi - 1 ? 1 : 0);
  preview.focus({ preventScroll: true });
  preview.setSelectionRange(startOff, endOff);
  window.dispatchEvent(new CustomEvent('prism:highlight-line', { detail: { line: lo, endLine: hi } }));
  return { startLine: lo, endLine: hi, snippet: activeContents.slice(startOff, endOff) };
}

function getSelectionLineRange() {
  if (preview.hidden || !activeContents) return null;
  const start = preview.selectionStart ?? 0;
  const end = Math.max(start, preview.selectionEnd ?? start);
  const startLine = activeContents.slice(0, start).split(/\r\n|\r|\n/).length;
  const endLine = activeContents.slice(0, end).split(/\r\n|\r|\n/).length;
  return { startLine, endLine, snippet: activeContents.slice(start, end) };
}

async function copyLineReference(startLine, endLine = startLine) {
  if (!activeFile) return false;
  const lo = Math.max(1, Number(startLine) || 1);
  const hi = Math.max(lo, Number(endLine) || lo);
  const ref = hi > lo ? `${activeFile}:L${lo}-L${hi}` : `${activeFile}:L${lo}`;
  const ok = window.prismDiff?.copyClipboard
    ? await window.prismDiff.copyClipboard(ref)
    : false;
  if (ok) window.prismUX?.toast?.(`已复制引用：${ref}`, { tone: 'success' });
  return ok;
}

function openGotoLineBar() {
  if (!codeGotoBar || workspace.hidden || !activeFile) {
    window.prismUX?.toast?.('请先打开本地源码文件后再跳转到指定行');
    return;
  }
  window.prismPageHost?.closeAllPages?.();
  codeGotoBar.hidden = false;
  codeGotoInput?.focus();
  codeGotoInput?.select();
}

function submitGotoLine() {
  const raw = codeGotoInput?.value?.trim() || '';
  const match = raw.match(/^:?(\d+)(?::(\d+))?$/);
  if (!match) {
    window.prismUX?.toast?.('请输入有效的行号（如 42 或 42:8）', 'warn');
    return;
  }
  const line = Number(match[1]);
  const col = match[2] ? Math.max(0, Number(match[2]) - 1) : null;
  const lines = activeContents ? activeContents.split(/\r\n|\r|\n/) : [];
  const clamped = Math.max(1, Math.min(Math.max(1, lines.length), line));
  let offset = 0;
  for (let i = 0; i < clamped - 1; i++) offset += (lines[i]?.length || 0) + 1;
  const caret = col !== null ? offset + Math.min(col, lines[clamped - 1]?.length || 0) : null;
  codeGotoBar.hidden = true;
  jumpToLine(clamped, caret, caret !== null ? caret : null);
}

codeGotoInput?.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    submitGotoLine();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    codeGotoBar.hidden = true;
    preview.focus({ preventScroll: true });
  }
});
byId('code-goto-submit')?.addEventListener('click', submitGotoLine);
byId('code-goto-close')?.addEventListener('click', () => {
  codeGotoBar.hidden = true;
  preview.focus({ preventScroll: true });
});

window.prismLocalWorkspace = Object.freeze({
  choose: () => chooseWorkspace(),
  openDownloaded: (nextScope, opener = document.activeElement) =>
    run((showWaiting) => applyOpenedWorkspace(nextScope, opener, showWaiting)),
  openProposedDiff: (proposedCode) => run(async () => {
    if (!activeFile || !activeEditable || typeof proposedCode !== 'string') {
      window.prismUX?.toast?.('请先打开可编辑的本地源码文件再对比差异');
      return;
    }
    openEditor(document.activeElement, proposedCode, true);
  }),
  activeFilePath: () => activeFile,
  activeFileBase: () => activeContents,
  isActiveEditable: () => activeEditable,
  getActiveContents: () => activeContents,
  hasUnsavedDraft: (targetPath = activeFile) => isFileDirty(targetPath),
  setFileDraft: (targetPath, content, base) => setFileDraftRecord(targetPath, content, base),
  clearFileDraft: (targetPath = activeFile) => clearFileDraftRecord(targetPath),
  markFileSaved: (targetPath, savedText) => {
    if (!targetPath) return;
    draftsByFile.delete(targetPath);
    if (targetPath === activeFile && typeof savedText === 'string') {
      draft = null;
      activeContents = savedText;
      preview.value = savedText;
      const lines = savedText ? savedText.split(/\r\n|\r|\n/).length : 0;
      const bytes = new TextEncoder().encode(savedText).byteLength;
      sourceFacts.textContent = factNumber.format(lines) + ' 行 · ' + factNumber.format(bytes) + ' B';
      writeWsSession();
    }
    renderOpenTabs();
  },
  getScopeLabel: () => scope?.label || '',
  getLocationPath: () => locationPath,
  getOpenTabs: () => openTabs.map((t) => ({ ...t })),
  openDirectory: (rel = '') => run(async () => {
    if (!scope) return;
    await loadDirectory(String(rel || ''));
    directory.focus();
  }, DIRECTORY_WAIT_MESSAGE),
  revealRelative: async (relative) => {
    if (!scope || !relative) return;
    try {
      await projectRequest('workspace_reveal', { relative });
    } catch (err) {
      window.prismUX?.toast?.(typeof err === 'string' ? err : '无法在 Finder 中显示', 'warn');
    }
  },
  triggerLocalReviewFor: async (relative) => {
    if (!scope || !relative) return;
    const opened = await openWorkspaceFileByPath(relative);
    if (opened && activeFile === relative) {
      startLocalReview(quickLocalReview || fileActions);
    }
  },
  jumpToLine,
  selectLineRange,
  getSelectionLineRange,
  copyLineReference,
  getActiveFindings: () => activeFileFindings,
  openFileAtLine: openWorkspaceFileByPath,
  closeActiveTab: () => { if (activeFile) closeOpenTab(activeFile); },
  closeTab: closeOpenTab,
  closeOtherTabs,
  openFind: () => openCodeFindBar(),
  openSearch: () => openWorkspaceSearch(),
  openGotoLine: () => openGotoLineBar(),
  openQuickOpen: () => openQuickOpen(),
  reopenClosedTab: () => reopenClosedTab(),
  toggleZenMode: (force) => toggleZenMode(force),
  toggleWrap: () => toggleWrap(),
  adjustCodeZoom: (delta) => adjustCodeZoom(delta),
  stepFinding: (dir) => stepFinding(dir),
  refreshGitStatus: () => refreshGitStatus(),
  openRecent: (id) => openRecentWorkspace(id),
  batchReviewPaths: (paths) => batchReviewPaths(paths),
  getGitStatus: () => gitStatusData,
  refreshRecentWorkspaces: () => refreshRecentWorkspaces(),
  focusOrChoose: () => {
    window.prismPageHost?.closeAllPages?.();
    if (!scope || workspace.hidden) return chooseWorkspace();
    const opened = new CustomEvent('prism:project-opened', { cancelable: true, detail: document.activeElement });
    if (workspace.dispatchEvent(opened)) directory.focus();
    return Promise.resolve(true);
  },
  currentLabel: () => scope?.label || '',
});

// Clicking #finding-location jumps cleanly to finding line
byId('finding-location')?.addEventListener('click', () => {
  if (findingContext?.finding?.line && findingContext.position) {
    jumpToLine(findingContext.finding.line);
  }
});

// In-File Find (⌘F)
function refreshFindMatches(keepIndex = false) {
  findMatches = [];
  const query = codeFindInput?.value || '';
  if (query && activeContents && !preview.hidden) {
    const lowerText = activeContents.toLowerCase();
    const lowerQ = query.toLowerCase();
    let idx = 0;
    while (idx <= lowerText.length && findMatches.length < 500) {
      const pos = lowerText.indexOf(lowerQ, idx);
      if (pos === -1) break;
      const line = activeContents.slice(0, pos).split(/\r\n|\r|\n/).length;
      findMatches.push({ start: pos, end: pos + query.length, line });
      idx = pos + Math.max(1, lowerQ.length);
    }
  }
  findIndex = findMatches.length ? (keepIndex && findIndex >= 0 && findIndex < findMatches.length ? findIndex : 0) : -1;
  syncFindMatchDisplay();
}

function syncFindMatchDisplay() {
  if (!codeFindCount) return;
  const q = codeFindInput?.value || '';
  if (!findMatches.length) {
    codeFindCount.textContent = q ? '0 / 0' : '';
    window.prismEditor?.setFindHighlight?.('', 0);
    return;
  }
  codeFindCount.textContent = `${findIndex + 1} / ${findMatches.length}`;
  const m = findMatches[findIndex];
  window.prismEditor?.setFindHighlight?.(q, m?.line || 0);
  if (m) jumpToLine(m.line, m.start, m.end);
}

function stepFindMatch(delta) {
  if (!findMatches.length) return;
  findIndex = (findIndex + delta + findMatches.length) % findMatches.length;
  syncFindMatchDisplay();
}

function openCodeFindBar() {
  if (!codeFindBar || workspace.hidden || !activeFile) {
    window.prismUX?.toast?.('请先打开本地源码文件后再使用文件内查找');
    return;
  }
  window.prismPageHost?.closeAllPages?.();
  codeFindBar.hidden = false;
  codeFindInput?.focus();
  codeFindInput?.select();
  if (codeFindInput?.value) refreshFindMatches(true);
}

codeFindInput?.addEventListener('input', () => refreshFindMatches(false));
codeFindInput?.addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    stepFindMatch(e.shiftKey ? -1 : 1);
  } else if (e.key === 'Escape') {
    e.preventDefault();
    codeFindBar.hidden = true;
    window.prismEditor?.setFindHighlight?.('', 0);
    preview.focus({ preventScroll: true });
  }
});
byId('code-find-prev')?.addEventListener('click', () => stepFindMatch(-1));
byId('code-find-next')?.addEventListener('click', () => stepFindMatch(1));
byId('code-find-close')?.addEventListener('click', () => {
  codeFindBar.hidden = true;
  window.prismEditor?.setFindHighlight?.('', 0);
  preview.focus({ preventScroll: true });
});

// Workspace Global Search (⇧⌘F)
let wsSearchTimer = 0;
let wsSearchGen = 0;
function openWorkspaceSearch() {
  if (!workspaceSearchDialog) return;
  if (!scope || workspace.hidden) {
    window.prismUX?.toast?.('请先打开本地项目文件夹后再执行全局搜索');
    return;
  }
  if (workspaceSearchDialog.open) {
    workspaceSearchInput?.focus();
    workspaceSearchInput?.select();
    return;
  }
  window.prismPageHost?.closeAllPages?.();
  workspaceSearchDialog.showModal();
  workspaceSearchInput?.focus();
  workspaceSearchInput?.select();
}

async function runWorkspaceSearch() {
  const gen = ++wsSearchGen;
  const query = workspaceSearchInput?.value?.trim() || '';
  if (!query) {
    workspaceSearchResults.replaceChildren();
    workspaceSearchStatus.textContent = '输入关键词后将搜索项目内所有源码文本。';
    return;
  }
  workspaceSearchStatus.textContent = '正在搜索项目文件…';
  try {
    const res = await projectRequest('workspace_search_text', { query, maxResults: 80 });
    if (gen !== wsSearchGen || !workspaceSearchDialog.open) return;
    const matches = Array.isArray(res?.matches) ? res.matches : [];
    workspaceSearchResults.replaceChildren();
    if (!matches.length) {
      workspaceSearchStatus.textContent = `已扫描 ${res?.scanned_files ?? 0} 个文件，未找到「${res?.query || query}」。`;
      return;
    }
    workspaceSearchStatus.textContent = `已扫描 ${res.scanned_files} 个文件，找到 ${matches.length} 处匹配${res.truncated ? '（已达上限，请缩小关键词范围）' : ''}`;
    for (const m of matches) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'prism-search-hit';
      const head = document.createElement('div');
      head.className = 'prism-search-hit-head';
      const pathSpan = document.createElement('span');
      pathSpan.className = 'prism-search-hit-path';
      pathSpan.textContent = m.path;
      const lineSpan = document.createElement('span');
      lineSpan.className = 'prism-search-hit-line';
      lineSpan.textContent = `L${m.line}`;
      head.append(pathSpan, lineSpan);
      const snippet = document.createElement('code');
      snippet.className = 'prism-search-hit-preview';
      snippet.textContent = m.preview;
      btn.append(head, snippet);
      btn.addEventListener('click', () => {
        workspaceSearchDialog.close();
        void openWorkspaceFileByPath(m.path, m.line);
      });
      li.append(btn);
      workspaceSearchResults.append(li);
    }
  } catch (err) {
    if (gen !== wsSearchGen) return;
    workspaceSearchStatus.textContent = typeof err === 'string' ? err : '搜索失败，请重试。';
  }
}

workspaceSearchBtn?.addEventListener('click', () => openWorkspaceSearch());
byId('workspace-search-close')?.addEventListener('click', () => workspaceSearchDialog?.close());
workspaceSearchInput?.addEventListener('input', () => {
  window.clearTimeout(wsSearchTimer);
  wsSearchTimer = window.setTimeout(() => void runWorkspaceSearch(), 200);
});
workspaceSearchInput?.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !e.isComposing) {
    e.preventDefault();
    e.stopPropagation();
    workspaceSearchDialog?.close();
    return;
  }
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    window.clearTimeout(wsSearchTimer);
    void runWorkspaceSearch();
  }
});

// Keyboard shortcuts for Find (⌘F), Workspace Search (⇧⌘F), Close Tab (⌘W), Tab Switch (⌘1..9)
document.addEventListener('keydown', (e) => {
  if (e.isComposing || e.altKey) return;
  const mod = e.metaKey || e.ctrlKey;
  if (!mod) return;
  const blocked = window.prismPageHost?.hasTrueModal?.();
  if (blocked && e.key.toLowerCase() !== 'f') return;
  const key = e.key.toLowerCase();
  if (key === 'f' && e.shiftKey && !blocked) {
    e.preventDefault();
    openWorkspaceSearch();
  } else if (key === 'd' && e.shiftKey && !blocked) {
    e.preventDefault();
    window.prismPopout?.openCurrent?.();
  } else if ((key === 'f' || e.code === 'KeyF') && !e.shiftKey && !workspace.hidden && activeFile && !blocked) {
    e.preventDefault();
    e.stopImmediatePropagation();
    openCodeFindBar();
  } else if ((key === 'g' || e.code === 'KeyG') && !e.shiftKey && !workspace.hidden && activeFile && !blocked) {
    e.preventDefault();
    openGotoLineBar();
  } else if (key === 'w' && !e.shiftKey && !workspace.hidden && activeFile && !blocked) {
    e.preventDefault();
    closeOpenTab(activeFile);
  } else if (!e.shiftKey && /^[1-9]$/.test(e.key) && !workspace.hidden && openTabs.length && !blocked) {
    const idx = Number(e.key) - 1;
    if (openTabs[idx]) {
      e.preventDefault();
      if (openTabs[idx].path !== activeFile) void openWorkspaceFileByPath(openTabs[idx].path);
    }
  }
}, true);

let lastExternalCheckAt = 0;
let externalSyncBusy = false;
async function checkExternalWorkspaceChanges() {
  const now = Date.now();
  if (externalSyncBusy || !scope || workspace.hidden || now - lastExternalCheckAt < 2500) return;
  if (document.body.classList.contains('prism-role-admin')) return;
  lastExternalCheckAt = now;
  externalSyncBusy = true;
  try {
    void refreshGitStatus();
    if (!activeFile) return;
    const diskText = await projectRequest('workspace_read', { relative: activeFile });
    if (typeof diskText === 'string' && diskText !== activeContents) {
      if (window.prismEditor?.isDirty?.()) {
        window.prismUX?.toast?.('检测到外部已修改当前文件，请注意保存冲突。', 'warn');
        return;
      }
      displaySource(diskText);
      if (codeFindBar && !codeFindBar.hidden && codeFindInput?.value) refreshFindMatches(true);
      window.prismUX?.hud?.('refresh', '磁盘文件已更新，已自动同步');
    }
  } catch {
    /* silent background check */
  } finally {
    externalSyncBusy = false;
  }
}
window.addEventListener('focus', () => { void checkExternalWorkspaceChanges(); });
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void checkExternalWorkspaceChanges();
});

// Native OS drag-and-drop support (S1)
window.__TAURI__?.event?.listen?.('prism:drag-state', (event) => {
  if (dropOverlay) dropOverlay.hidden = !event?.payload;
});
window.__TAURI__?.event?.listen?.('prism:drop-paths', (event) => {
  if (dropOverlay) dropOverlay.hidden = true;
  const paths = Array.isArray(event?.payload) ? event.payload.slice(0, 10) : [];
  if (!paths.length) return;
  void run(async (showWaiting) => {
    window.prismPageHost?.closeAllPages?.();
    let openedFiles = 0;
    let firstFile = null;
    for (const rawPath of paths) {
      const res = await projectRequest('workspace_open_path', { path: String(rawPath) });
      if (res?.workspace) {
        await applyOpenedWorkspace(res.workspace, document.activeElement, showWaiting);
      }
      if (res?.relative) {
        const folder = parentPath(res.relative);
        const files = (folder === locationPath && listedFiles.size)
          ? listedFiles
          : await loadDirectory(folder, res.relative);
        const item = files.get(res.relative);
        if (item && !item.entry.directory) {
          rememberOpenTab(item.entry, res.relative);
          if (!firstFile) firstFile = { item, relative: res.relative };
          openedFiles += 1;
        }
      }
    }
    if (firstFile) {
      await openFile(firstFile.item.entry, firstFile.relative, firstFile.item.button);
      preview.focus();
      if (openedFiles > 1) {
        window.prismUX?.toast?.(`已拖入并打开 ${openedFiles} 个源码文件标签`, { tone: 'success' });
      }
    }
  });
});

void readResumeHint();
