import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mock = vi.hoisted(() => ({
  listEnterprisePosts: vi.fn(), listEnterpriseAnnouncements: vi.fn(), getEnterprisePost: vi.fn(),
  createEnterprisePost: vi.fn(), updateEnterprisePost: vi.fn(), deleteEnterprisePost: vi.fn(),
  replyEnterprisePost: vi.fn(), deleteEnterpriseReply: vi.fn(), createEnterpriseAnnouncement: vi.fn(),
  updateEnterpriseAnnouncement: vi.fn(), deleteEnterpriseAnnouncement: vi.fn(),
}))
vi.mock('@/api/enterprise', () => mock)
import EnterpriseCommunity from './EnterpriseCommunity.vue'
import { setToken } from '@/utils/token'

beforeEach(() => { localStorage.clear(); sessionStorage.clear(); Object.values(mock).forEach(fn => fn.mockReset()) })
afterEach(() => vi.unstubAllGlobals())

describe('企业论坛和公告', () => {
  const post = (id: number) => ({ id, enterprise_id: 10, author_id: 1, title: `帖子${id}`, content: `正文${id}` })
  const reply = (id: number) => ({ id, enterprise_id: 10, post_id: 55, author_id: 1, content: `回复${id}` })
  const props = { enterpriseId: 10, kind: 'forum' as const, canManage: false, currentUserId: 1, directory: [] }

  it('网络结果未知后重试相同帖子使用同一请求键，成功后可再次发表相同内容', async () => {
    let sequence = 0
    vi.stubGlobal('crypto', { randomUUID: () => `key-${++sequence}`,
      subtle: { digest: async () => new Uint8Array([1, 2, 3]).buffer } })
    mock.listEnterprisePosts.mockResolvedValue({ items: [] })
    mock.createEnterprisePost.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(post(1))
    const wrapper = mount(EnterpriseCommunity, { props })
    await flushPromises()
    await wrapper.get('#content-title').setValue('标题')
    await wrapper.get('#content-body').setValue('正文')
    await wrapper.get('.editor').trigger('submit'); await flushPromises()
    await wrapper.get('.editor').trigger('submit'); await flushPromises()
    expect(mock.createEnterprisePost.mock.calls[0][3]).toBe('key-1')
    expect(mock.createEnterprisePost.mock.calls[1][3]).toBe('key-1')
    await wrapper.get('#content-title').setValue('标题')
    await wrapper.get('#content-body').setValue('正文')
    await wrapper.get('.editor').trigger('submit'); await flushPromises()
    expect(mock.createEnterprisePost.mock.calls[2][3]).toBe('key-2')
    wrapper.unmount()
  })

  it('重试回复沿用请求键且不会储存正文', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'reply-key',
      subtle: { digest: async () => new Uint8Array([7]).buffer } })
    mock.listEnterprisePosts.mockResolvedValue({ items: [post(55)] })
    mock.getEnterprisePost.mockResolvedValue({ post: post(55), replies: [] })
    mock.replyEnterprisePost.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(reply(1))
    const wrapper = mount(EnterpriseCommunity, { props })
    await flushPromises(); await wrapper.findAll('button').find(item => item.text() === '帖子55')!.trigger('click')
    await flushPromises(); await wrapper.get('#reply-content').setValue('敏感正文')
    await wrapper.get('.detail form').trigger('submit'); await flushPromises()
    expect(JSON.stringify(sessionStorage)).not.toContain('敏感正文')
    await wrapper.get('.detail form').trigger('submit'); await flushPromises()
    expect(mock.replyEnterprisePost.mock.calls[0][3]).toBe('reply-key')
    expect(mock.replyEnterprisePost.mock.calls[1][3]).toBe('reply-key')
    wrapper.unmount()
  })

  it('公告的未知结果可使用原请求键重试', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'notice-key',
      subtle: { digest: async () => new Uint8Array([9]).buffer } })
    mock.listEnterpriseAnnouncements.mockResolvedValue({ items: [] })
    mock.createEnterpriseAnnouncement.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue(post(1))
    const wrapper = mount(EnterpriseCommunity, {
      attachTo: document.body,
      props: { ...props, kind: 'announcement', canManage: true },
      global: { stubs: { transition: false } },
    })
    try {
      await flushPromises()
      await wrapper.get('[data-action="open-announcement-editor"]').trigger('click')
      await flushPromises()
      const dialog = document.body.querySelector('.prism-options-dialog') as HTMLElement
      const titleInput = dialog.querySelector<HTMLInputElement>('#content-title')!
      const bodyInput = dialog.querySelector<HTMLTextAreaElement>('#content-body')!
      titleInput.value = '通知'; titleInput.dispatchEvent(new Event('input', { bubbles: true }))
      bodyInput.value = '内容'; bodyInput.dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      const saveBtn = () => Array.from(dialog.querySelectorAll('button')).find(button => button.textContent?.trim() === '保存')!
      saveBtn().click(); await flushPromises()
      expect(dialog.textContent).toContain('保存失败')
      saveBtn().click(); await flushPromises()
      expect(mock.createEnterpriseAnnouncement.mock.calls.map(call => call[3])).toEqual(['notice-key', 'notice-key'])
    } finally { wrapper.unmount() }
  })

  it('计算请求摘要期间切换登录凭据，不得发送旧账号草稿', async () => {
    let resolveDigest!: (value: ArrayBuffer) => void
    vi.stubGlobal('crypto', { randomUUID: () => 'key', subtle: { digest: () =>
      new Promise<ArrayBuffer>(resolve => { resolveDigest = resolve }) } })
    setToken('account-a')
    mock.listEnterprisePosts.mockResolvedValue({ items: [] })
    const wrapper = mount(EnterpriseCommunity, { props })
    await flushPromises(); await wrapper.get('#content-title').setValue('甲的标题')
    await wrapper.get('#content-body').setValue('甲的草稿')
    await wrapper.get('.editor').trigger('submit')
    setToken('account-b')
    resolveDigest(new Uint8Array([1]).buffer); await flushPromises()
    expect(mock.createEnterprisePost).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('编辑写请求携带操作开始时的登录快照', async () => {
    setToken('account-a')
    mock.listEnterprisePosts.mockResolvedValue({ items: [post(55)] })
    mock.updateEnterprisePost.mockResolvedValue(post(55))
    const wrapper = mount(EnterpriseCommunity, { props })
    await flushPromises(); await wrapper.findAll('button').find(item => item.text() === '编辑')!.trigger('click')
    await wrapper.get('.editor').trigger('submit'); await flushPromises()
    expect(mock.updateEnterprisePost).toHaveBeenCalledWith(10, 55, '帖子55', '正文55', 'account-a')
    wrapper.unmount()
  })

  it('计算回复摘要期间切换凭据，不发送旧账号回复', async () => {
    let resolveDigest!: (value: ArrayBuffer) => void
    vi.stubGlobal('crypto', { randomUUID: () => 'key', subtle: { digest: () =>
      new Promise<ArrayBuffer>(resolve => { resolveDigest = resolve }) } })
    setToken('account-a')
    mock.listEnterprisePosts.mockResolvedValue({ items: [post(55)] })
    mock.getEnterprisePost.mockResolvedValue({ post: post(55), replies: [] })
    const wrapper = mount(EnterpriseCommunity, { props })
    await flushPromises(); await wrapper.findAll('button').find(item => item.text() === '帖子55')!.trigger('click')
    await flushPromises(); await wrapper.get('#reply-content').setValue('甲的回复')
    await wrapper.get('.detail form').trigger('submit')
    setToken('account-b')
    resolveDigest(new Uint8Array([1]).buffer); await flushPromises()
    expect(mock.replyEnterprisePost).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('可继续加载较旧帖子和较晚回复', async () => {
    mock.listEnterprisePosts.mockResolvedValueOnce({ items: Array.from({ length: 50 }, (_, index) => post(55 - index)) })
      .mockResolvedValueOnce({ items: Array.from({ length: 5 }, (_, index) => post(5 - index)) })
    mock.getEnterprisePost.mockResolvedValueOnce({ post: post(55), replies: Array.from({ length: 100 }, (_, i) => reply(i + 1)) })
      .mockResolvedValueOnce({ post: post(55), replies: Array.from({ length: 5 }, (_, i) => reply(i + 101)) })
    const wrapper = mount(EnterpriseCommunity, { props })
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '加载更多帖子')!.trigger('click')
    await flushPromises()
    expect(mock.listEnterprisePosts).toHaveBeenLastCalledWith(10, 6)
    expect(wrapper.text()).toContain('帖子1')
    await wrapper.findAll('button').find(item => item.text() === '帖子55')!.trigger('click')
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '加载更多回复')!.trigger('click')
    await flushPromises()
    expect(mock.getEnterprisePost).toHaveBeenLastCalledWith(10, 55, 100)
    expect(wrapper.text()).toContain('回复105')
    expect(wrapper.findAll('button').some(item => item.text() === '加载更多回复')).toBe(false)
    wrapper.unmount()
  })

  it('切换企业后丢弃上一企业迟到的分页结果', async () => {
    let resolveOlder!: (value: { items: ReturnType<typeof post>[] }) => void
    mock.listEnterprisePosts.mockResolvedValueOnce({ items: Array.from({ length: 50 }, (_, i) => post(55 - i)) })
      .mockImplementationOnce(() => new Promise(resolve => { resolveOlder = resolve }))
      .mockResolvedValueOnce({ items: [] })
    const wrapper = mount(EnterpriseCommunity, { props })
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '加载更多帖子')!.trigger('click')
    await wrapper.setProps({ enterpriseId: 20 })
    await flushPromises()
    resolveOlder({ items: [post(1)] })
    await flushPromises()
    expect(wrapper.text()).not.toContain('正文1')
    wrapper.unmount()
  })

  it('公告可继续向前翻页', async () => {
    mock.listEnterpriseAnnouncements.mockResolvedValueOnce({ items: Array.from({ length: 50 }, (_, i) => post(55 - i)) })
      .mockResolvedValueOnce({ items: [post(5)] })
    const wrapper = mount(EnterpriseCommunity, { props: { ...props, kind: 'announcement' } })
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '加载更多公告')!.trigger('click')
    await flushPromises()
    expect(mock.listEnterpriseAnnouncements).toHaveBeenLastCalledWith(10, 6)
    expect(wrapper.text()).toContain('正文5')
    wrapper.unmount()
  })

  it('切换帖子后不会将迟到的回复附加到新帖子', async () => {
    let resolveReplies!: (value: { post: ReturnType<typeof post>; replies: ReturnType<typeof reply>[] }) => void
    mock.listEnterprisePosts.mockResolvedValueOnce({ items: [post(55), post(54)] })
    mock.getEnterprisePost.mockResolvedValueOnce({ post: post(55), replies: Array.from({ length: 100 }, (_, i) => reply(i + 1)) })
      .mockImplementationOnce(() => new Promise(resolve => { resolveReplies = resolve }))
      .mockResolvedValueOnce({ post: post(54), replies: [] })
    const wrapper = mount(EnterpriseCommunity, { props })
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '帖子55')!.trigger('click')
    await flushPromises()
    await wrapper.findAll('button').find(item => item.text() === '加载更多回复')!.trigger('click')
    await wrapper.findAll('button').find(item => item.text() === '返回帖子列表')!.trigger('click')
    await wrapper.findAll('button').find(item => item.text() === '帖子54')!.trigger('click')
    await flushPromises()
    resolveReplies({ post: post(55), replies: [reply(101)] })
    await flushPromises()
    expect(wrapper.text()).toContain('正文54')
    expect(wrapper.text()).not.toContain('回复101')
    wrapper.unmount()
  })

  it('成员撤权后清除已显示的帖子和草稿', async () => {
    mock.listEnterprisePosts.mockResolvedValueOnce({ items: [
      { id: 1, enterprise_id: 10, author_id: 1, title: '内部标题', content: '内部正文' },
    ] }).mockRejectedValueOnce({ code: 40300 })
    const wrapper = mount(EnterpriseCommunity, { props: {
      enterpriseId: 10, kind: 'forum', canManage: false, currentUserId: 1, directory: [],
    } })
    await flushPromises()
    expect(wrapper.text()).toContain('内部正文')
    await wrapper.get('#content-title').setValue('草稿')
    await wrapper.findAll('button').find(item => item.text() === '刷新')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).not.toContain('内部正文')
    expect(wrapper.text()).toContain('权限')
    expect(wrapper.find('#content-title').exists()).toBe(false)
    wrapper.unmount()
  })

  it('公告普通成员只读：不显示发布、编辑、删除入口且直接调用不发起写入', async () => {
    mock.listEnterpriseAnnouncements.mockResolvedValue({ items: [post(1)] })
    const wrapper = mount(EnterpriseCommunity, {
      attachTo: document.body,
      props: { ...props, kind: 'announcement', canManage: false },
    })
    try {
      await flushPromises()
      expect(wrapper.text()).toContain('帖子1')
      expect(wrapper.text()).toContain('正文1')
      expect(wrapper.find('[data-action="open-announcement-editor"]').exists()).toBe(false)
      expect(wrapper.findAll('button').some(btn => ['发布公告', '编辑', '删除'].includes(btn.text()))).toBe(false)
      expect(document.body.querySelector('.prism-options-dialog')).toBeNull()
      expect(await (wrapper.vm as any).mayLeave()).toBe(true)
    } finally { wrapper.unmount() }
  })

  it('公告浮层支持发布与编辑，关闭/Esc 保留同作用域草稿，切到另一公告前需确认放弃', async () => {
    vi.stubGlobal('crypto', { randomUUID: () => 'ann-key-1',
      subtle: { digest: async () => new Uint8Array([3]).buffer } })
    setToken('account-a')
    mock.listEnterpriseAnnouncements.mockResolvedValue({ items: [post(1), post(2)] })
    mock.updateEnterpriseAnnouncement.mockResolvedValue(post(1))
    mock.createEnterpriseAnnouncement.mockResolvedValue(post(3))
    const wrapper = mount(EnterpriseCommunity, {
      attachTo: document.body,
      props: { ...props, kind: 'announcement', canManage: true },
      global: { stubs: { transition: false } },
    })
    const settle = async () => {
      await flushPromises()
      await new Promise(resolve => setTimeout(resolve, 40))
      await flushPromises()
    }
    try {
      await flushPromises()
      // 1. 打开编辑公告 1，修改后按 Esc 关闭保留草稿，重开公告 1 续写
      const editButtons = () => wrapper.findAll('.item .actions button').filter(btn => btn.text() === '编辑')
      await editButtons()[0].trigger('click')
      await settle()
      const dialog = () => document.body.querySelector('.prism-options-dialog') as HTMLElement
      expect(dialog()).not.toBeNull()
      expect(dialog().textContent).toContain('编辑公告')
      const titleInput = () => dialog().querySelector<HTMLInputElement>('#content-title')!
      const bodyInput = () => dialog().querySelector<HTMLTextAreaElement>('#content-body')!
      titleInput().value = '修改后的公告1'; titleInput().dispatchEvent(new Event('input', { bubbles: true }))
      bodyInput().value = '新正文1'; bodyInput().dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()

      dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await settle()
      expect(mock.updateEnterpriseAnnouncement).not.toHaveBeenCalled()

      // 同作用域重开公告 1：草稿仍在
      await editButtons()[0].trigger('click')
      await settle()
      expect(titleInput().value).toBe('修改后的公告1')
      expect(bodyInput().value).toBe('新正文1')

      // 点击取消关闭，同样保留草稿
      Array.from(dialog().querySelectorAll('button')).find(b => b.textContent?.trim() === '取消')!.click()
      await settle()

      // 2. 切到公告 2：弹出未保存确认，点「继续编辑」保留公告 1 草稿且零写入
      await editButtons()[1].trigger('click')
      await settle()
      const keepBtn = document.body.querySelector<HTMLButtonElement>('[data-action="keep-announcement-draft"]')!
      expect(keepBtn).not.toBeNull()
      keepBtn.click()
      await settle()
      await editButtons()[0].trigger('click')
      await settle()
      expect(titleInput().value).toBe('修改后的公告1')
      Array.from(dialog().querySelectorAll('button')).find(b => b.textContent?.trim() === '取消')!.click()
      await settle()

      // 3. 再切到公告 2 并确认「放弃草稿」，加载公告 2 并可保存编辑
      await editButtons()[1].trigger('click')
      await settle()
      document.body.querySelector<HTMLButtonElement>('[data-action="discard-announcement-draft"]')!.click()
      await settle()
      expect(titleInput().value).toBe('帖子2')
      titleInput().value = '更新公告2'; titleInput().dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      Array.from(dialog().querySelectorAll('button')).find(b => b.textContent?.trim() === '保存')!.click()
      await settle()
      expect(mock.updateEnterpriseAnnouncement).toHaveBeenCalledWith(10, 2, '更新公告2', '正文2', 'account-a')

      // 4. 打开发布公告，输入草稿并保存
      await wrapper.get('[data-action="open-announcement-editor"]').trigger('click')
      await settle()
      expect(dialog().textContent).toContain('发布公告')
      expect(titleInput().value).toBe('')
      titleInput().value = '新公告3'; titleInput().dispatchEvent(new Event('input', { bubbles: true }))
      bodyInput().value = '新内容3'; bodyInput().dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      Array.from(dialog().querySelectorAll('button')).find(b => b.textContent?.trim() === '保存')!.click()
      await settle()
      expect(mock.createEnterpriseAnnouncement).toHaveBeenCalledWith(10, '新公告3', '新内容3', 'ann-key-1', 'account-a')
    } finally { wrapper.unmount() }
  })

  it('公告管理权恢复后，旧保存回执不关闭新草稿或重读列表', async () => {
    setToken('account-a')
    mock.listEnterpriseAnnouncements.mockResolvedValue({ items: [post(1), post(2)] })
    let resolveOldSave!: (value: ReturnType<typeof post>) => void
    mock.updateEnterpriseAnnouncement.mockImplementationOnce(() => new Promise(resolve => { resolveOldSave = resolve }))
    const wrapper = mount(EnterpriseCommunity, {
      attachTo: document.body,
      props: { ...props, kind: 'announcement', canManage: true },
      global: { stubs: { transition: false } },
    })
    const editor = () => document.body.querySelector<HTMLElement>('.prism-options-dialog')
    const edit = async (index: number) => {
      await wrapper.findAll('.item .actions button').filter(button => button.text() === '编辑')[index].trigger('click')
      await flushPromises()
    }
    const title = () => editor()!.querySelector<HTMLInputElement>('#content-title')!
    const writeTitle = async (value: string) => {
      title().value = value
      title().dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
    }
    try {
      await flushPromises()
      await edit(0)
      await writeTitle('旧权限修改')
      Array.from(editor()!.querySelectorAll('button')).find(button => button.textContent?.trim() === '保存')!.click()
      await flushPromises()
      expect(mock.updateEnterpriseAnnouncement).toHaveBeenCalledTimes(1)
      await wrapper.setProps({ canManage: false })
      await wrapper.setProps({ canManage: true })
      const reads = mock.listEnterpriseAnnouncements.mock.calls.length
      await edit(1)
      await writeTitle('新权限草稿')
      resolveOldSave(post(1))
      await flushPromises()
      expect(mock.listEnterpriseAnnouncements).toHaveBeenCalledTimes(reads)
      expect(title().value).toBe('新权限草稿')
    } finally { wrapper.unmount() }
  })

  it.each(['成功', '失败'])('公告权限恢复后，旧删除%s回执不能回刷或清理新草稿', async (receipt) => {
    setToken('account-a')
    mock.listEnterpriseAnnouncements.mockResolvedValue({ items: [post(1)] })
    let finishDelete!: () => void
    mock.deleteEnterpriseAnnouncement.mockImplementationOnce(() => new Promise((resolve, reject) => {
      finishDelete = receipt === '成功' ? () => resolve(null) : () => reject({ code: 40300 })
    }))
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const wrapper = mount(EnterpriseCommunity, {
      attachTo: document.body,
      props: { ...props, kind: 'announcement', canManage: true },
      global: { stubs: { transition: false } },
    })
    try {
      await flushPromises()
      const action = (label: string) => wrapper.findAll('.item .actions button').find(button => button.text() === label)!
      await action('删除').trigger('click'); await flushPromises()
      expect(mock.deleteEnterpriseAnnouncement).toHaveBeenCalledExactlyOnceWith(10, 1, 'account-a')
      expect(wrapper.get('.item').text()).toContain('正文1')
      await wrapper.setProps({ canManage: false })
      await wrapper.setProps({ canManage: true })
      await action('编辑').trigger('click'); await flushPromises()
      const input = () => document.body.querySelector<HTMLInputElement>('.prism-options-dialog #content-title')!
      input().value = '重新获授权后填写的草稿'
      input().dispatchEvent(new Event('input', { bubbles: true }))
      const reads = mock.listEnterpriseAnnouncements.mock.calls.length
      finishDelete(); await flushPromises()
      expect(mock.listEnterpriseAnnouncements).toHaveBeenCalledTimes(reads)
      expect(wrapper.emitted('access-lost')).toBeUndefined()
      expect(input().value).toBe('重新获授权后填写的草稿')
    } finally {
      confirm.mockRestore()
      wrapper.unmount()
    }
  })

  it('公告删除确认期间凭据变化，确认后不得用新凭据提交旧操作', async () => {
    setToken('account-a')
    mock.listEnterpriseAnnouncements.mockResolvedValue({ items: [post(1)] })
    const confirm = vi.spyOn(window, 'confirm').mockImplementation(() => {
      setToken('account-b')
      return true
    })
    const wrapper = mount(EnterpriseCommunity, { props: { ...props, kind: 'announcement', canManage: true } })
    try {
      await flushPromises()
      await wrapper.findAll('.item .actions button').find(button => button.text() === '删除')!.trigger('click')
      await flushPromises()
      expect(confirm).toHaveBeenCalledOnce()
      expect(mock.deleteEnterpriseAnnouncement).not.toHaveBeenCalled()
    } finally {
      confirm.mockRestore()
      wrapper.unmount()
    }
  })

  it('公告管理者取消删除零写入，确认后正常刷新，等待期间仍可读列表', async () => {
    setToken('account-a')
    mock.listEnterpriseAnnouncements.mockResolvedValueOnce({ items: [post(1)] }).mockResolvedValueOnce({ items: [] })
    let resolveDelete!: (value: null) => void
    mock.deleteEnterpriseAnnouncement.mockImplementationOnce(() => new Promise(resolve => { resolveDelete = resolve }))
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
    const wrapper = mount(EnterpriseCommunity, { props: { ...props, kind: 'announcement', canManage: true } })
    try {
      await flushPromises()
      const remove = () => wrapper.findAll('.item .actions button').find(button => button.text() === '删除')!
      await remove().trigger('click'); await flushPromises()
      expect(mock.deleteEnterpriseAnnouncement).not.toHaveBeenCalled()
      await remove().trigger('click'); await flushPromises()
      expect(mock.deleteEnterpriseAnnouncement).toHaveBeenCalledExactlyOnceWith(10, 1, 'account-a')
      expect(wrapper.get('.item').text()).toContain('正文1')
      resolveDelete(null); await flushPromises()
      expect(mock.listEnterpriseAnnouncements).toHaveBeenCalledTimes(2)
      expect(wrapper.text()).toContain('暂无公告')
    } finally {
      confirm.mockRestore()
      wrapper.unmount()
    }
  })

  it('准备请求键期间降权或换公司不发旧请求，且旧写回执不刷新新作用域', async () => {
    let resolveDigest!: (value: ArrayBuffer) => void
    vi.stubGlobal('crypto', { randomUUID: () => 'demote-key',
      subtle: { digest: () => new Promise<ArrayBuffer>(resolve => { resolveDigest = resolve }) } })
    setToken('account-a')
    mock.listEnterpriseAnnouncements.mockResolvedValue({ items: [] })
    const wrapper = mount(EnterpriseCommunity, {
      attachTo: document.body,
      props: { ...props, kind: 'announcement', canManage: true },
      global: { stubs: { transition: false } },
    })
    try {
      await flushPromises()
      await wrapper.get('[data-action="open-announcement-editor"]').trigger('click')
      await flushPromises()
      const dialog = document.body.querySelector('.prism-options-dialog') as HTMLElement
      const titleInput = dialog.querySelector<HTMLInputElement>('#content-title')!
      const bodyInput = dialog.querySelector<HTMLTextAreaElement>('#content-body')!
      titleInput.value = '降权草稿'; titleInput.dispatchEvent(new Event('input', { bubbles: true }))
      bodyInput.value = '降权正文'; bodyInput.dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      Array.from(dialog.querySelectorAll('button')).find(b => b.textContent?.trim() === '保存')!.click()

      // 即使摘要完成前已经重新授权，撤权时清掉的草稿也不得发送。
      await wrapper.setProps({ canManage: false })
      await wrapper.setProps({ canManage: true })
      resolveDigest(new Uint8Array([5]).buffer)
      await flushPromises()
      expect(mock.createEnterpriseAnnouncement).not.toHaveBeenCalled()
      expect(document.body.querySelector('.prism-options-dialog')).toBeNull()

      // 恢复权限发起写请求，在途期间切换企业：旧回执不得再次刷新新企业
      let resolveCreate!: (value: ReturnType<typeof post>) => void
      vi.stubGlobal('crypto', { randomUUID: () => 'stale-key',
        subtle: { digest: async () => new Uint8Array([6]).buffer } })
      mock.createEnterpriseAnnouncement.mockImplementationOnce(() => new Promise(resolve => { resolveCreate = resolve }))
      await wrapper.setProps({ canManage: true })
      await flushPromises()
      await wrapper.get('[data-action="open-announcement-editor"]').trigger('click')
      await flushPromises()
      const dialog2 = document.body.querySelector('.prism-options-dialog') as HTMLElement
      const title2 = dialog2.querySelector<HTMLInputElement>('#content-title')!
      const body2 = dialog2.querySelector<HTMLTextAreaElement>('#content-body')!
      title2.value = '旧公司公告'; title2.dispatchEvent(new Event('input', { bubbles: true }))
      body2.value = '旧公司正文'; body2.dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      Array.from(dialog2.querySelectorAll('button')).find(b => b.textContent?.trim() === '保存')!.click()
      await flushPromises()
      expect(mock.createEnterpriseAnnouncement).toHaveBeenCalledTimes(1)

      await wrapper.setProps({ enterpriseId: 20 })
      await flushPromises()
      const listCallsAfterSwitch = mock.listEnterpriseAnnouncements.mock.calls.length
      resolveCreate(post(99))
      await flushPromises()
      expect(mock.listEnterpriseAnnouncements).toHaveBeenCalledTimes(listCallsAfterSwitch)

      // 切回原企业 A 后草稿已随企业切换重置，不串用
      await wrapper.setProps({ enterpriseId: 10 })
      await flushPromises()
      await wrapper.get('[data-action="open-announcement-editor"]').trigger('click')
      await flushPromises()
      const reopened = document.body.querySelector('.prism-options-dialog') as HTMLElement
      expect(reopened.querySelector<HTMLInputElement>('#content-title')!.value).toBe('')
      expect(reopened.querySelector<HTMLTextAreaElement>('#content-body')!.value).toBe('')
    } finally { wrapper.unmount() }
  })
})
