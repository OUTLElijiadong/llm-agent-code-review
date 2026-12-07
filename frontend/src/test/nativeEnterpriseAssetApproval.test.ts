import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it, vi } from 'vitest'

it('企业审批人可核对旧式 Skill 定义和摘要，批准目录发布后读回状态', async () => {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  try {
    const win = frame.contentWindow! as Window & typeof globalThis
    const doc = win.document
    win.HTMLDialogElement.prototype.showModal = function () { this.open = true }
    const item = {
      id: '3', kind: 'skill', title: '旧式文本摘要', version: 1, version_id: '8',
      requested_by: '102', scope: 'enterprise', status: 'pending',
      prompt: null, definition: { prompt: '概括文字' }, content_sha256: 'a'.repeat(64),
    }
    const decide = vi.fn()
    const invoke = async (command: string, args: {request: {operation: {request: {action: string, list?: string}}}}) => {
      if (command === 'workspace_enterprise_workspace') return [{id: '201', role: 'admin', status: 'active'}]
      const request = args.request.operation.request
      if (request.action === 'list') return request.list === 'pending' ? [item] : []
      if (request.action === 'publication') return {...item}
      if (request.action === 'decide') { decide(request); item.status = 'approved'; return {...item} }
      throw new Error(request.action)
    }
    Object.assign(win, {
      prismAccount: {current: async () => ({id: '103', scope: 'test'})},
      __TAURI__: {core: {invoke}},
    })
    for (const name of ['desktop-account-assets.js', 'desktop-account-community.js']) {
      win.eval(readFileSync(resolve(__dirname, '../../../clients/tauri/workspace', name), 'utf8'))
    }
    await win.eval('window.prismAccountCommunity.open({enterprise:"201",scope:"test",section:"assets"})')
    const button = (text: string) => Array.from(doc.querySelectorAll('button')).find(el => el.textContent?.includes(text))
    button('待我审批')!.click()
    await vi.waitFor(() => expect(button(item.title)).toBeDefined())
    button(item.title)!.click()
    await vi.waitFor(() => expect(button('批准企业内发布')).toBeDefined())
    expect(doc.body.textContent).toContain('"prompt": "概括文字"')
    expect(button('批准企业内发布')!.disabled).toBe(false)
    expect(doc.body.textContent).toContain(item.content_sha256)
    doc.querySelector('textarea')!.value = ' 核对通过 '
    button('批准企业内发布')!.click()
    expect(decide).toHaveBeenCalledWith({
      action: 'decide', id: '3', content_sha256: item.content_sha256, approve: true, reason: '核对通过',
    })
    await vi.waitFor(() => expect(doc.body.textContent).toContain('已批准'))
    expect(button('批准企业内发布')).toBeUndefined()
  } finally {
    frame.remove()
  }
})
