import { expect, it, vi } from 'vitest'
import { createHash, webcrypto } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { TextEncoder } from 'node:util'

const workspace = resolve(__dirname, '../../../clients/tauri/workspace')
const read = (path: string) => readFileSync(resolve(workspace, path), 'utf8')

it('从分页文件树定位报告，逐行编辑并复查，旧报告在源码变化后拒绝旧行号', async () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  try {
    const win = frame.contentWindow! as Window & typeof globalThis
    const doc = win.document
    doc.open()
    doc.write(read('index.html'))
    doc.close()
    const id = (name: string) => doc.getElementById(name)!
    const preview = id('preview') as HTMLTextAreaElement
    const edit = id('edit-text') as HTMLTextAreaElement
    const clickReportFinding = () => id('local-reports').querySelector<HTMLButtonElement>('li button')!.click()
    Object.defineProperty(win, 'crypto', {value: webcrypto})
    Object.assign(win, { TextEncoder, prismAccount: { scope: () => 'test' } })
    Object.assign(win.HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement) { this.open = true },
      close(this: HTMLDialogElement) {
        if (!this.open) return
        this.open = false
        this.dispatchEvent(new win.Event('close'))
      },
    })
    let source = 'const a = 1;\nconst b = 2;'
    const finding = {line: 2, rule: 'example', message: '示例发现'}
    const original = {
      workspace: 'demo', workspace_sha256: 'one', relative_path: 'sample.js', mode: 'fixed',
      content_sha256: createHash('sha256').update(source).digest('hex'), created_at_ms: 1000,
      report_key: 'sample-report', findings: [finding],
    }
    const pages: number[] = []
    const api = vi.fn(async (cmd: string, args: {offset?: number, replacement?: string} = {}) => {
      switch (cmd) {
        case 'workspace_resume_hint':
        case 'workspace_undo_status':
        case 'workspace_read_review_draft':
          return null
        case 'workspace_choose': return {label: 'demo', identity: 'one'}
        case 'workspace_list': {
          pages.push(args.offset ?? 0)
          const name = args.offset ? 'sample.js' : 'first.js'
          return {entries: [{name, directory: false, editable: true}], next_offset: args.offset ? null : 200}
        }
        case 'workspace_read': return source
        case 'workspace_apply_edit':
          source = args.replacement!
          return {draftCleanupFailed: false}
        case 'workspace_review_file':
          return source.endsWith('2;') ? original : {...original, findings: []}
        case 'workspace_review_history': return {reports: [original], unreadable: 0}
        default: throw new Error('未预期的调用 ' + cmd)
      }
    })
    Object.assign(win, {__TAURI__: {core: {invoke: api}}})
    const ask = vi.fn()
    win.addEventListener('prism:open-report-question', ask)
    for (const script of ['prism-source-diff.js', 'report-navigation.js', 'workspace.js']) win.eval(read(script))

    id('choose-from-empty').click()
    await vi.waitFor(() => expect(id('directory-more').hidden).toBe(false))
    id('directory-more').click()
    await vi.waitFor(() => expect(id('entries').children).toHaveLength(2))
    expect(pages).toEqual([0, 200])
    id('entries').querySelectorAll('button')[1].click()
    await vi.waitFor(() => expect(preview.value).toBe(source))
    id('file-actions').click()
    id('run-local-review').click()
    await vi.waitFor(() => expect(id('local-reports').querySelector('li button')).toBeTruthy())
    clickReportFinding()
    await vi.waitFor(() => expect(preview.value.slice(preview.selectionStart, preview.selectionEnd)).toBe('const b = 2;'))
    id('finding-ask').click()
    await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce())
    const question = (ask.mock.calls[0][0] as CustomEvent<{text: string}>).detail.text
    expect(question).toContain('sample.js 第 2 行')
    expect(question).not.toContain('const b')
    id('edit').click()
    await vi.waitFor(() => expect(edit.value.slice(edit.selectionStart, edit.selectionEnd)).toBe('const b = 2;'))
    await vi.waitFor(() => expect(id('workspace').getAttribute('aria-busy')).toBe('false'))
    edit.value = source.replace('2;', '3;')
    edit.dispatchEvent(new win.Event('input'))
    id('show-diff').click()
    id('apply-current-edit').click()
    await vi.waitFor(() => expect(preview.value).toContain('3;'))
    await vi.waitFor(() => expect(id('workspace').getAttribute('aria-busy')).toBe('false'))
    expect(id('finding-ask').hidden).toBe(true)
    id('finding-recheck').click()
    await vi.waitFor(() => expect(id('local-review-status').textContent).toContain('未再列出同规则发现'))
    id('close-local-review').click()
    expect(id('finding-location').textContent).toContain('未再列出同规则发现')
    id('local-review-history').click()
    await vi.waitFor(() => expect(id('local-reports').querySelector('li button')).toBeTruthy())
    clickReportFinding()
    await vi.waitFor(() => expect((id('local-review-dialog') as HTMLDialogElement).open).toBe(false))
    expect(id('finding-location').textContent).toContain('无法核对')
    expect(preview.selectionStart).toBe(preview.selectionEnd)
    expect(id('finding-ask').hidden).toBe(true)
  } finally {
    frame.remove()
  }
})
