(() => {
  'use strict';

  const icon = (code) => window.prismUX?.icon ? window.prismUX.icon(code) : document.createElement('span');
  const toast = (msg) => window.prismUX?.toast?.(msg);

  // 1. Password Visibility Eye Toggles & Registration Password Strength Meter
  function enhancePasswordFields() {
    const form = document.getElementById('desktop-account-form');
    const regFieldset = document.getElementById('desktop-account-registration');
    if (!form) return;

    const mountEye = (inputId, labelTitle) => {
      const input = document.getElementById(inputId);
      const label = input?.closest('label');
      if (!input || !label || label.parentElement?.classList.contains('prism-pwd-row')) return null;

      const row = document.createElement('div');
      row.className = 'prism-pwd-row';
      label.parentElement.insertBefore(row, label);
      row.append(label);

      const eye = document.createElement('button');
      eye.type = 'button';
      eye.className = 'prism-pwd-eye prism-icon-only';
      eye.setAttribute('aria-label', '显示' + labelTitle);
      eye.title = '显示或隐藏' + labelTitle;
      eye.append(icon('eye'));
      const syncEye = () => {
        const visible = input.type === 'text';
        eye.setAttribute('aria-label', (visible ? '隐藏' : '显示') + labelTitle);
        eye.replaceChildren(icon(visible ? 'eye-off' : 'eye'));
      };
      eye.addEventListener('click', () => {
        input.type = input.type === 'password' ? 'text' : 'password';
        syncEye();
        input.focus({ preventScroll: true });
      });
      form.addEventListener('reset', () => {
        input.type = 'password';
        syncEye();
      });
      const inputWrap = document.createElement('span');
      inputWrap.className = 'prism-pwd-input-wrap';
      input.parentElement.insertBefore(inputWrap, input);
      inputWrap.append(input);
      inputWrap.append(eye);
      return row;
    };

    const mainPwdRow = mountEye('desktop-account-password', '密码');
    mountEye('desktop-account-confirm', '确认密码');

    const pwdInput = document.getElementById('desktop-account-password');
    if (mainPwdRow && pwdInput && regFieldset) {
      const strength = document.createElement('div');
      strength.className = 'prism-pwd-strength';
      strength.id = 'prism-registration-strength';
      strength.hidden = true;
      const meter = document.createElement('span');
      meter.className = 'prism-pwd-meter';
      const bar = document.createElement('span');
      bar.className = 'prism-pwd-meter-bar';
      meter.append(bar);
      const text = document.createElement('span');
      strength.append(meter, text);
      mainPwdRow.insertAdjacentElement('afterend', strength);

      const updateStrength = () => {
        const isRegister = !regFieldset.hidden;
        if (!isRegister || !pwdInput.value) {
          strength.hidden = true;
          pwdInput.removeAttribute('aria-describedby');
          return;
        }
        strength.hidden = false;
        pwdInput.setAttribute('aria-describedby', strength.id);
        const v = pwdInput.value;
        const variety = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(rx => rx.test(v)).length;
        if (v.length < pwdInput.minLength) {
          bar.dataset.level = 'weak';
          text.textContent = `还差 ${pwdInput.minLength - v.length} 位（注册需至少 ${pwdInput.minLength} 位）`;
        } else if (variety < 3) {
          bar.dataset.level = 'medium';
          text.textContent = '长度达标 · 建议混合大小写、数字与符号';
        } else {
          bar.dataset.level = 'strong';
          text.textContent = '长度达标，包含多类字符';
        }
      };

      pwdInput.addEventListener('input', updateStrength);
      form.addEventListener('reset', () => { strength.hidden = true; });
      new MutationObserver(updateStrength).observe(regFieldset, { attributes: true, attributeFilter: ['hidden'] });
    }
  }

  // 3. One-Click Copy Button in #copy-dialog & Full Source Copy in #file-actions-menu
  async function copyClipboard(text, source) {
    if (!text) {
      toast('当前没有可复制的内容');
      return false;
    }
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const previous = document.activeElement;
      const openDialog = previous?.closest('dialog[open]');
      const field = source || document.createElement('textarea');
      if (!source) {
        field.value = text;
        field.className = 'prism-copy-fallback';
        (openDialog || document.body).append(field);
      }
      field.focus({preventScroll: true});
      field.select();
      let copied = false;
      try { copied = document.execCommand('copy'); } catch { /* Clipboard access may be denied. */ }
      if (!source) field.remove();
      if (copied || !source) previous?.focus({preventScroll: true});
      if (!copied) {
        toast(source ? '未复制，请按 ⌘C 复制所选内容。' : '未复制，请选择原文后手动复制。');
        return false;
      }
    }
    toast('已复制到系统剪贴板');
    return true;
  }

  function enhanceCopyActions() {
    const copyDialog = document.getElementById('copy-dialog');
    const copyText = document.getElementById('copy-text');
    const closeCopy = document.getElementById('close-copy');
    if (copyDialog && copyText && closeCopy && !document.getElementById('prism-copy-now')) {
      const footer = closeCopy.parentElement;
      footer.classList.add('dialog-actions');
      const btn = document.createElement('button');
      btn.id = 'prism-copy-now';
      btn.type = 'button';
      btn.className = 'primary';
      btn.append(icon('copy'), document.createTextNode('复制到剪贴板'));
      btn.addEventListener('click', () => void copyClipboard(copyText.value, copyText));
      footer.insertBefore(btn, closeCopy);
    }

    const fileMenu = document.getElementById('file-actions-menu');
    const copySnippet = document.getElementById('copy');
    const preview = document.getElementById('preview');
    if (fileMenu && copySnippet && preview && !document.getElementById('prism-copy-whole-file')) {
      const btn = document.createElement('button');
      btn.id = 'prism-copy-whole-file';
      btn.type = 'button';
      btn.append(icon('copy'), document.createTextNode('复制完整源码'));
      btn.addEventListener('click', async () => {
        if (await copyClipboard(preview.value)) document.getElementById('file-actions-dialog')?.close();
      });
      copySnippet.insertAdjacentElement('afterend', btn);
    }
  }

  // 4. Xiaoling Copilot Quick Starter Prompt Chips
  function enhanceXiaolingCompose() {
    const tools = document.getElementById('assistant-tools-content');
    const input = document.getElementById('assistant-chat-input');
    if (!tools || !input || tools.querySelector('.prism-quick-chips')) return;

    const bar = document.createElement('div');
    bar.className = 'prism-quick-chips';
    bar.setAttribute('aria-label', '小菱快捷提问');
    const prompts = [
      ['安全审计', '请重点审查当前代码的注入、鉴权越权与敏感信息泄露风险，并给出修复代码建议。'],
      ['架构与复杂度', '请分析当前模块的核心调用链路、边界条件与圈复杂度优化点。'],
      ['补充单测', '请针对当前源码的核心分支与异常路径设计高覆盖率单元测试用例。'],
    ];
    const buttons = [];
    for (const [shortLabel, promptText] of prompts) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'prism-quick-chip';
      b.textContent = shortLabel;
      b.disabled = input.disabled;
      b.addEventListener('click', () => {
        if (input.disabled) return;
        const existing = input.value.trimEnd();
        input.value = (existing ? existing + '\n' + promptText : promptText).slice(0, input.maxLength);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
      });
      buttons.push(b);
      bar.append(b);
    }
    const syncDisabled = () => {
      for (const b of buttons) b.disabled = input.disabled;
    };
    new MutationObserver(syncDisabled).observe(input, { attributes: true, attributeFilter: ['disabled'] });
    tools.append(bar);
  }

  const assistantTools = document.getElementById('assistant-tools');
  if (assistantTools) {
    const closeTools = (focusSummary = false) => {
      assistantTools.open = false;
      if (focusSummary) assistantTools.querySelector('summary').focus();
    };
    document.addEventListener('pointerdown', event => {
      if (assistantTools.open && !assistantTools.contains(event.target)) closeTools();
    });
    document.addEventListener('keydown', event => {
      if (assistantTools.open && event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        event.stopImmediatePropagation();
        closeTools(true);
      }
    }, true);
    document.getElementById('close-assistant-chat')?.addEventListener('click', () => closeTools());
    assistantTools.addEventListener('click', event => {
      if (event.target.closest('.prism-quick-chip, #assistant-new-session-btn')) closeTools();
    });
    window.addEventListener('prism:account-changed', () => closeTools());
  }

  enhancePasswordFields();
  enhanceCopyActions();
  enhanceXiaolingCompose();
  window.prismDiff = Object.freeze({ copyClipboard });
})();
