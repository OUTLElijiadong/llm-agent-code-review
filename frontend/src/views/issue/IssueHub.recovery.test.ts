import { flushPromises, mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import IssueHub from './IssueHub.vue'

const mocks = vi.hoisted(() => ({ projects: vi.fn(), issues: vi.fn(), push: vi.fn(), update: vi.fn(), batch: vi.fn(), confirm: vi.fn() }))
vi.mock('@/api/project', () => ({ getProjects: mocks.projects }))
vi.mock('@/api/issue', () => ({ list: mocks.issues, updateStatus: mocks.update, batchUpdateStatus: mocks.batch }))
vi.mock('@/stores/user', () => ({ useUserStore: () => user }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }))

const row = { id: 1, title: '问题一', task_id: 10, severity: '中', status: 'unfixed', issue_type: '安全漏洞', can_handle: true }
const user = reactive({ profile: { id: 11 }, token: 'account-a', permissions: [] as string[], hasPermission: (code: string) => user.permissions.includes(code) })
const Slot = { template: '<div><slot /></div>' }
function render() {
  return mount(IssueHub, { global: {
    directives: { loading: () => {} },
    stubs: {
      ElCard: Slot, ElSelect: Slot,
      ElOption: { props: ['label', 'value'], template: '<div :data-value="value">{{ label }}</div>' },
      ElInput: Slot, ElTag: Slot, ElIcon: Slot, ElPagination: Slot,
      ElDropdown: Slot, ElDropdownMenu: Slot, ElDropdownItem: Slot,
      PrismOptionsDialog: {
        props: ['modelValue'],
        emits: ['update:modelValue'],
        template: '<section v-if="modelValue" role="dialog" @keydown.esc="$emit(\'update:modelValue\', false)"><slot /><slot name="footer" /></section>',
      },
      ElAlert: { props: ['title'], template: '<section role="alert"><b>{{ title }}</b><slot /></section>' },
      ElButton: { inheritAttrs: false, props: ['loading', 'disabled'], template: '<button v-bind="$attrs" :disabled="loading || disabled"><slot /></button>' },
      EmptyState: { props: ['description'], template: '<div>{{ description }}</div>' },
    },
  } })
}

function renderReal() {
  return mount(IssueHub, {
    attachTo: document.body,
    global: {
      plugins: [ElementPlus],
      stubs: {
        transition: false,
        ElIcon: Slot,
        EmptyState: { props: ['description'], template: '<div>{{ description }}</div>' },
      },
    },
  })
}

async function settleRealDialog() {
  await flushPromises()
  await new Promise((resolve) => setTimeout(resolve, 50))
  await flushPromises()
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  mocks.projects.mockReset().mockResolvedValue({ items: [] })
  mocks.issues.mockReset().mockResolvedValue({ items: [row], total: 1 })
  mocks.batch.mockReset().mockResolvedValue({})
  mocks.update.mockReset().mockResolvedValue({})
  mocks.confirm.mockReset().mockResolvedValue(true)
  user.profile = { id: 11 }
  user.token = 'account-a'
  user.permissions = ['issue:view', 'project:view']
})

describe('问题追踪失败恢复', () => {
  it.each([false, undefined])('R3 只读或未确认处理能力的问题不显示操作且直接调用无效 %s', async (canHandle) => {
    user.permissions.push('issue:handle', 'issue:batch')
    const readonlyRow = { ...row, can_handle: canHandle }
    mocks.issues.mockResolvedValueOnce({ items: [readonlyRow], total: 1 })
    const wrapper = render()
    await flushPromises()
    const vm = wrapper.vm as any
    expect(wrapper.find('.ic-check').exists()).toBe(false)
    vm.toggleSelect(readonlyRow)
    await vm.onSetStatus(readonlyRow, 'fixed')
    vm.selected = [readonlyRow]
    await vm.onBatchMarkFixed()
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.batch).not.toHaveBeenCalled()
    expect(mocks.confirm).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('多个关联任务显示名净化已知内部后缀且不改写原任务名', async () => {
    const issueRows = [
      { ...row, task_id: 180, task_name: '项目167 完整代码审查（review_type=full）' },
      { ...row, id: 2, task_id: 179, task_name: '项目167 完整代码审查 (review_type=full)' },
      { ...row, id: 3, task_id: 178, task_name: '业务审查（review_type=experimental）' },
    ]
    mocks.issues.mockResolvedValueOnce({ items: issueRows, total: issueRows.length })
    const wrapper = render()
    await flushPromises()
    const metadata = wrapper.findAll('.ic-line2')
    expect(metadata[0].text()).toContain('项目167 完整代码审查')
    expect(metadata[0].text()).not.toContain('review_type=')
    expect(metadata[1].text()).not.toContain('review_type=')
    expect(metadata[2].text()).toContain('业务审查（review_type=experimental）')
    expect(issueRows[0].task_name).toBe('项目167 完整代码审查（review_type=full）')
    wrapper.unmount()
  })

  it('筛选器明确显示后端默认的处理中范围，并保留全部状态入口与 all 明传', async () => {
    const wrapper = render()
    await flushPromises()
    const vm = wrapper.vm as any

    expect(vm.filters.status).toBe('active')
    expect(wrapper.get('[data-testid="issue-filter-summary"]').text()).toContain('处理中（未修复/待复查）')
    expect(mocks.issues).toHaveBeenCalledWith(expect.objectContaining({ status: undefined }))

    await wrapper.get('button[aria-label="筛选问题"]').trigger('click')
    const dialog = wrapper.get('[role="dialog"]')
    expect(dialog.text()).toContain('处理中（未修复/待复查）')
    expect(dialog.text()).toContain('全部状态')

    vm.draft.status = 'all'
    await dialog.findAll('button').find((button) => button.text() === '应用')!.trigger('click')
    await flushPromises()
    expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'all', page: 1 }))
    expect(wrapper.get('[data-testid="issue-filter-summary"]').text()).toContain('全部状态')
    wrapper.unmount()
  })

  it.each(['2026-09-20T12:51:10', '2026-09-20T12:51:10Z', '2026-09-20T20:51:10+08:00'])('服务端时间 %s 在非 UTC 浏览器显示本地时间', async (createdAt) => {
    vi.stubEnv('TZ', 'Asia/Shanghai')
    const wrapper = render()
    try {
      expect(new Date().getTimezoneOffset()).toBe(-480)
      mocks.issues.mockResolvedValue({ items: [{ ...row, create_time: createdAt }], total: 1 })
      await flushPromises()
      await (wrapper.vm as any).loadIssues()
      expect(wrapper.get('.ic-line2').text()).toContain('2026-09-20 20:51')
    } finally {
      wrapper.unmount()
      vi.unstubAllEnvs()
    }
  })

  it('项目筛选失败不阻断问题加载，重试项目只刷新项目选项', async () => {
    mocks.projects.mockRejectedValueOnce(new Error('项目读取失败'))
    const wrapper = render()
    await flushPromises()
    expect(mocks.issues).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('问题一')
    const error = wrapper.get('[data-testid="issue-project-load-error"]')
    expect(error.text()).toContain('项目读取失败')
    await error.get('button').trigger('click')
    await flushPromises()
    expect(mocks.projects).toHaveBeenCalledTimes(2)
    expect(mocks.issues).toHaveBeenCalledOnce()
    expect(wrapper.find('[data-testid="issue-project-load-error"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('问题请求失败明确提示且不显示空列表，点击重试恢复卡片', async () => {
    mocks.issues.mockRejectedValueOnce(new Error('问题服务暂不可用'))
    const wrapper = render()
    await flushPromises()
    expect(wrapper.text()).not.toContain('暂无问题')
    const error = wrapper.get('[data-testid="issue-load-error"]')
    expect(error.text()).toContain('问题服务暂不可用')
    await error.get('button').trigger('click')
    await flushPromises()
    expect(mocks.issues).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-testid="issue-load-error"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('问题一')
    wrapper.unmount()
  })

  it('刷新失败保留已有结果并标明旧结果，成功空响应才显示暂无问题', async () => {
    const wrapper = render()
    await flushPromises()
    mocks.issues.mockRejectedValueOnce({ message: '筛选请求失败' })
    await (wrapper.vm as any).loadIssues()
    expect(wrapper.text()).toContain('问题一')
    expect(wrapper.get('[data-testid="issue-load-error"]').text()).toContain('上次成功加载的结果')
    mocks.issues.mockResolvedValueOnce({ items: [], total: 0 })
    await wrapper.get('[data-testid="issue-load-error"] button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('暂无问题')
    expect(wrapper.find('.issue-card').exists()).toBe(false)
    wrapper.unmount()
  })

  it('迟到的旧项目问题响应不能覆盖当前项目筛选', async () => {
    const wrapper = render()
    await flushPromises()
    const vm = wrapper.vm as any
    const old = deferred<any>()
    const current = deferred<any>()
    mocks.issues.mockImplementation((query: { project_id?: number }) => (
      query.project_id === 1 ? old.promise : current.promise
    ))
    vm.filters.project_id = 1
    const staleRequest = vm.loadIssues()
    vm.filters.project_id = 2
    const currentRequest = vm.loadIssues()
    current.resolve({ items: [{ ...row, id: 2, title: '项目B问题' }], total: 1 })
    await currentRequest
    old.resolve({ items: [{ ...row, title: '项目A旧问题' }], total: 1 })
    await staleRequest

    expect(vm.filters.project_id).toBe(2)
    expect(wrapper.text()).toContain('项目B问题')
    expect(wrapper.text()).not.toContain('项目A旧问题')
    wrapper.unmount()
  })

  it('读取权限撤销后清空旧问题、总数和勾选', async () => {
    const wrapper = render()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.selected = [row]
    mocks.issues.mockRejectedValueOnce({ code: 40301, message: '没有查看权限' })

    await vm.loadIssues()

    expect(wrapper.text()).not.toContain('问题一')
    expect(vm.total).toBe(0)
    expect(vm.selected).toEqual([])
    expect(wrapper.get('[data-testid="issue-load-error"]').text()).toContain('旧问题已清空')
    wrapper.unmount()
  })

  it('批量确认期间勾选变化，只提交确认时冻结的问题ID', async () => {
    user.permissions = ['issue:view', 'project:view', 'issue:batch']
    const wrapper = render()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.selected = [row]
    const confirmation = deferred<boolean>()
    mocks.confirm.mockReturnValueOnce(confirmation.promise)
    const request = vm.onBatchMarkFixed()
    vm.selected = [{ ...row, id: 2, title: '未确认的问题' }]
    confirmation.resolve(true)
    await request
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith({ ids: [1], status: 'fixed' })
    wrapper.unmount()
  })

  it.each(['account', 'permission', 'filter'])('批量确认期间%s变化后取消旧操作', async (change) => {
    user.permissions = ['issue:view', 'project:view', 'issue:batch']
    const wrapper = render()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.selected = [row]
    const confirmation = deferred<boolean>()
    mocks.confirm.mockReturnValueOnce(confirmation.promise)
    const request = vm.onBatchMarkFixed()
    if (change === 'account') user.profile = { id: 12 }
    if (change === 'permission') user.permissions = []
    if (change === 'filter') vm.filters.project_id = 999
    await flushPromises()
    confirmation.resolve(true)
    await request
    expect(mocks.batch).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('账号切换清空已有问题并忽略旧账号迟到的问题和项目选项', async () => {
    const wrapper = render()
    await flushPromises()
    const vm = wrapper.vm as any
    const oldIssues = deferred<any>()
    const oldProjects = deferred<any>()
    mocks.issues.mockReturnValueOnce(oldIssues.promise).mockResolvedValue({ items: [], total: 0 })
    mocks.projects.mockReturnValueOnce(oldProjects.promise).mockResolvedValue({ items: [] })
    const issueRequest = vm.loadIssues()
    const projectRequest = vm.loadProjects()
    user.profile = { id: 12 }
    user.token = 'account-b'
    await flushPromises()
    expect(wrapper.text()).not.toContain('问题一')
    oldIssues.resolve({ items: [{ ...row, title: '旧账号迟到问题' }], total: 1 })
    oldProjects.resolve({ items: [{ id: 7, project_name: '旧账号项目' }] })
    await Promise.all([issueRequest, projectRequest])
    expect(wrapper.text()).not.toContain('旧账号迟到问题')
    expect(vm.projects).toEqual([])
    wrapper.unmount()
  })

  it.each(['permission', 'filter'])('批量确认期间%s离开再恢复也不复用旧确认', async (change) => {
    user.permissions = ['issue:view', 'project:view', 'issue:batch']
    const wrapper = render()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.selected = [row]
    const confirmation = deferred<boolean>()
    mocks.confirm.mockReturnValueOnce(confirmation.promise)
    const request = vm.onBatchMarkFixed()
    if (change === 'permission') {
      user.permissions = ['issue:view', 'project:view']
      user.permissions = ['issue:view', 'project:view', 'issue:batch']
    } else {
      vm.filters.project_id = 999
      vm.filters.project_id = undefined
    }
    confirmation.resolve(true)
    await request
    expect(mocks.batch).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('待确认操作不能被重复点击生成第二次批量写请求', async () => {
    user.permissions = ['issue:view', 'project:view', 'issue:batch']
    const wrapper = render()
    await flushPromises()
    const vm = wrapper.vm as any
    vm.selected = [row]
    const confirmation = deferred<boolean>()
    mocks.confirm.mockReturnValueOnce(confirmation.promise)
    const request = vm.onBatchMarkFixed()
    await vm.onBatchMarkFixed()
    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    confirmation.resolve(true)
    await request
    expect(mocks.batch).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  it('真实 PrismOptionsDialog 取消、关闭与 Esc 不发请求且不改变已应用条件和页码', async () => {
    mocks.projects.mockResolvedValue({ items: [{ id: 7, project_name: '核心项目' }], total: 1 })
    mocks.issues.mockResolvedValue({ items: [row], total: 60 })
    const wrapper = renderReal()
    try {
      await flushPromises()
      const vm = wrapper.vm as any
      vm.page = 3
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(1)

      const trigger = wrapper.get('button[aria-label="筛选问题"]')
      const openDialog = async () => {
        await trigger.trigger('click')
        await flushPromises()
        return document.body.querySelector('.prism-options-dialog') as HTMLElement
      }

      // 1. 取消按钮放弃草稿
      let dialog = await openDialog()
      expect(dialog).not.toBeNull()
      vm.draft.project_id = 7
      vm.draft.severity = '严重'
      vm.draft.issue_type = '安全漏洞'
      vm.draft.status = 'all'
      Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === '取消')!.click()
      await settleRealDialog()
      expect(mocks.issues).toHaveBeenCalledTimes(1)
      expect(vm.page).toBe(3)
      expect(vm.filters).toMatchObject({ project_id: undefined, severity: '', issue_type: '', status: 'active' })

      // 2. 右上角关闭按钮放弃草稿
      dialog = await openDialog()
      expect(vm.draft.severity).toBe('')
      vm.draft.severity = '高'
      dialog.querySelector<HTMLButtonElement>('.el-dialog__headerbtn')!.click()
      await settleRealDialog()
      expect(vm.filtersVisible).toBe(false)
      expect(mocks.issues).toHaveBeenCalledTimes(1)
      expect(vm.page).toBe(3)
      expect(vm.filters.severity).toBe('')

      // 3. 收起态下拉框内按 Esc 与弹窗按 Esc 均放弃草稿
      dialog = await openDialog()
      vm.draft.issue_type = '潜在Bug'
      const combobox = dialog.querySelector<HTMLElement>('[role="combobox"][aria-expanded="false"]')!
      expect(combobox).not.toBeNull()
      combobox.focus()
      combobox.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await settleRealDialog()
      expect(vm.filtersVisible).toBe(false)
      expect(mocks.issues).toHaveBeenCalledTimes(1)
      expect(vm.page).toBe(3)
      expect(vm.filters.issue_type).toBe('')

      dialog = await openDialog()
      vm.draft.status = 'fixed'
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      await settleRealDialog()
      expect(vm.filtersVisible).toBe(false)
      expect(mocks.issues).toHaveBeenCalledTimes(1)
      expect(vm.page).toBe(3)
      expect(vm.filters.status).toBe('active')
    } finally {
      wrapper.unmount()
    }
  })

  it('一次应用取消待发搜索防抖并回第一页，真实分页复位不发重复 GET', async () => {
    vi.useFakeTimers()
    mocks.projects.mockResolvedValue({ items: [{ id: 9, project_name: '审计平台' }], total: 1 })
    mocks.issues.mockResolvedValue({ items: [row], total: 60 })
    const wrapper = renderReal()
    try {
      await flushPromises()
      const vm = wrapper.vm as any
      vm.page = 3
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(1)

      const searchEl = wrapper.get('input[placeholder="搜索标题或描述"]').element as HTMLInputElement
      searchEl.value = '注入'
      searchEl.dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(1)

      await wrapper.get('button[aria-label="筛选问题"]').trigger('click')
      await flushPromises()
      vm.draft.project_id = 9
      vm.draft.severity = '高'
      vm.draft.issue_type = '安全漏洞'
      vm.draft.status = 'all'
      mocks.issues.mockResolvedValueOnce({ items: [row], total: 5 })
      const dialog = document.body.querySelector('.prism-options-dialog') as HTMLElement
      Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === '应用')!.click()
      await flushPromises()

      expect(vm.page).toBe(1)
      expect(mocks.issues).toHaveBeenCalledTimes(2)
      expect(mocks.issues).toHaveBeenLastCalledWith({
        project_id: 9,
        severity: '高',
        issue_type: '安全漏洞',
        status: 'all',
        keyword: '注入',
        page: 1,
        page_size: 20,
      })

      await vi.advanceTimersByTimeAsync(1000)
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(2)
    } finally {
      wrapper.unmount()
    }
  })

  it('保留 400ms input 防抖、回车与清除提交，普通失焦不抢跑也不产生重复请求', async () => {
    vi.useFakeTimers()
    const wrapper = renderReal()
    try {
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(1)
      const searchInput = wrapper.get('input[placeholder="搜索标题或描述"]')
      const searchEl = searchInput.element as HTMLInputElement

      // 场景 1: 400ms 防抖触发后，普通失焦 change/blur 不重复请求
      searchEl.value = '越权'
      searchEl.dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(400)
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(2)
      expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '越权', page: 1 }))

      searchEl.dispatchEvent(new Event('change', { bubbles: true }))
      searchEl.dispatchEvent(new FocusEvent('blur'))
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(2)

      // 场景 2: 400ms 内普通失焦不抢跑，仍在 400ms 到期后发一次防抖请求
      searchEl.value = '注入校验'
      searchEl.dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      await vi.advanceTimersByTimeAsync(100)
      searchEl.dispatchEvent(new Event('change', { bubbles: true }))
      searchEl.dispatchEvent(new FocusEvent('blur'))
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(300)
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(3)
      expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '注入校验', page: 1 }))

      // 场景 3: 400ms 内回车立即提交，并取消后续定时器
      searchEl.value = '命令注入'
      searchEl.dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      await vi.advanceTimersByTimeAsync(150)
      await searchInput.trigger('keyup', { key: 'Enter' })
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(4)
      expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: '命令注入', page: 1 }))

      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(4)

      // 场景 4: 点击清空按钮只发一次请求且不残留防抖定时器
      const clearBtn = wrapper.get('.el-input__clear')
      await clearBtn.trigger('click')
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(5)
      expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({ keyword: undefined, page: 1 }))
      await vi.advanceTimersByTimeAsync(500)
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(5)
    } finally {
      wrapper.unmount()
    }
  })

  it('显式分页切换页码与 20/50/100 页大小只发送对应单次请求', async () => {
    mocks.issues.mockResolvedValue({ items: [row], total: 120 })
    const wrapper = renderReal()
    try {
      await flushPromises()
      const vm = wrapper.vm as any
      expect(wrapper.findComponent({ name: 'ElPagination' }).props('pageSizes')).toEqual([20, 50, 100])
      expect(mocks.issues).toHaveBeenCalledTimes(1)

      const page2 = wrapper.findAll('.el-pager li.number').find((item) => item.text().trim() === '2')
      expect(page2).toBeDefined()
      await page2!.trigger('click')
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(2)
      expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, page_size: 20 }))

      vm.changePageSize(50)
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(3)
      expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, page_size: 50 }))

      // 第 3 页切到 100/页时自动收敛至第 2 页且只发一个请求
      vm.changePage(3)
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(4)
      vm.changePageSize(100)
      await flushPromises()
      expect(vm.page).toBe(2)
      expect(vm.pageSize).toBe(100)
      expect(mocks.issues).toHaveBeenCalledTimes(5)
      expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, page_size: 100 }))
    } finally {
      wrapper.unmount()
    }
  })

  it.each(['revoke', 'switch'] as const)('撤权或换号立即关闭筛选草稿弹窗 (%s)', async (reason) => {
    const wrapper = renderReal()
    try {
      await flushPromises()
      const vm = wrapper.vm as any
      await wrapper.get('button[aria-label="筛选问题"]').trigger('click')
      await flushPromises()
      expect(vm.filtersVisible).toBe(true)
      expect(document.body.querySelector('.prism-options-dialog')).not.toBeNull()

      if (reason === 'revoke') {
        user.permissions = ['project:view']
      } else {
        user.profile = { id: 12 }
        user.token = 'account-b'
      }
      expect(vm.filtersVisible).toBe(false)
      await settleRealDialog()
      const overlay = document.body.querySelector<HTMLElement>('.el-overlay')
      expect(!overlay || overlay.style.display === 'none').toBe(true)
    } finally {
      wrapper.unmount()
    }
  })

  it('项目请求失败仍不拦截严重程度、类型和状态筛选的应用', async () => {
    mocks.projects.mockRejectedValueOnce(new Error('项目服务不可用'))
    const wrapper = render()
    await flushPromises()
    const vm = wrapper.vm as any

    expect(wrapper.get('[data-testid="issue-project-load-error"]').text()).toContain('项目服务不可用')
    await wrapper.get('button[aria-label="筛选问题"]').trigger('click')
    const dialog = wrapper.get('[role="dialog"]')
    vm.draft.severity = '严重'
    vm.draft.issue_type = '安全漏洞'
    vm.draft.status = 'all'
    await dialog.findAll('button').find((button) => button.text() === '应用')!.trigger('click')
    await flushPromises()

    expect(mocks.issues).toHaveBeenCalledTimes(2)
    expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({
      project_id: undefined,
      severity: '严重',
      issue_type: '安全漏洞',
      status: 'all',
      page: 1,
    }))
    wrapper.unmount()
  })

  it('刷新结果换回相同 id 的新可处理行并禁止保留 can_handle=false 的勾选', async () => {
    user.permissions = ['issue:view', 'project:view', 'issue:batch']
    const row1Old = { ...row, id: 1, title: '旧标题1', can_handle: true }
    const row2Old = { ...row, id: 2, title: '旧标题2', can_handle: true }
    mocks.issues.mockResolvedValueOnce({ items: [row1Old, row2Old], total: 2 })
    const wrapper = render()
    await flushPromises()
    const vm = wrapper.vm as any

    vm.toggleSelect(row1Old)
    vm.toggleSelect(row2Old)
    expect(vm.selected).toHaveLength(2)

    const row1New = { ...row, id: 1, title: '新标题1', can_handle: true }
    const row2Readonly = { ...row, id: 2, title: '新标题2', can_handle: false }
    mocks.issues.mockResolvedValueOnce({ items: [row1New, row2Readonly], total: 2 })
    await vm.loadIssues()

    expect(vm.selected).toHaveLength(1)
    expect(vm.selected[0]).toStrictEqual(row1New)
    expect(vm.selected[0]).toBe(vm.rows[0])
    expect(vm.selected.some((item: any) => item.id === 2)).toBe(false)

    // 即使全部变成 can_handle=false 也彻底清空勾选
    const row1Readonly = { ...row, id: 1, title: '只读1', can_handle: false }
    mocks.issues.mockResolvedValueOnce({ items: [row1Readonly], total: 1 })
    await vm.loadIssues()
    expect(vm.selected).toEqual([])
    wrapper.unmount()
  })

  it('关键字防抖尚未发起时切换页码或每页条数，优先新关键字并回第一页只发一次 GET', async () => {
    vi.useFakeTimers()
    mocks.issues.mockResolvedValue({ items: [row], total: 120 })
    const wrapper = renderReal()
    try {
      await flushPromises()
      const vm = wrapper.vm as any
      expect(mocks.issues).toHaveBeenCalledTimes(1)

      // 场景 1: 在第 3 页键入新关键字后防抖尚未发起时（含浏览器先触发 change/blur 再点击分页），仅发一次 page=1 新关键字请求
      vm.page = 3
      await flushPromises()
      const searchEl = wrapper.get('input[placeholder="搜索标题或描述"]').element as HTMLInputElement
      searchEl.value = '越权'
      searchEl.dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(1)
      searchEl.dispatchEvent(new Event('change', { bubbles: true }))
      searchEl.dispatchEvent(new FocusEvent('blur'))
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(1)

      const page2 = wrapper.findAll('.el-pager li.number').find((item) => item.text().trim() === '2')
      expect(page2).toBeDefined()
      await page2!.trigger('click')
      await flushPromises()
      expect(vm.page).toBe(1)
      expect(mocks.issues).toHaveBeenCalledTimes(2)
      expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({
        keyword: '越权',
        page: 1,
        page_size: 20,
      }))

      await vi.advanceTimersByTimeAsync(1000)
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(2)

      // 场景 2: 在第 3 页键入新关键字后防抖尚未发起时（含先失焦展开下拉再选条数），保留新 page_size 且回第一页仅发一次请求
      vm.page = 3
      await flushPromises()
      searchEl.value = '命令注入'
      searchEl.dispatchEvent(new Event('input', { bubbles: true }))
      await flushPromises()
      searchEl.dispatchEvent(new Event('change', { bubbles: true }))
      searchEl.dispatchEvent(new FocusEvent('blur'))
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(2)

      vm.changePageSize(50)
      await flushPromises()
      expect(vm.page).toBe(1)
      expect(vm.pageSize).toBe(50)
      expect(mocks.issues).toHaveBeenCalledTimes(3)
      expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({
        keyword: '命令注入',
        page: 1,
        page_size: 50,
      }))

      await vi.advanceTimersByTimeAsync(1000)
      await flushPromises()
      expect(mocks.issues).toHaveBeenCalledTimes(3)
    } finally {
      wrapper.unmount()
    }
  })

  it('行内快捷状态与严重度胶囊可直接触发查询，且支持批量忽略', async () => {
    user.permissions = ['issue:view', 'project:view', 'issue:handle', 'issue:batch']
    const wrapper = render()
    await flushPromises()
    await wrapper.get('[data-testid="issue-quick-status-pending_review"]').trigger('click')
    await flushPromises()
    expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'pending_review', page: 1 }))

    await wrapper.get('[data-testid="issue-quick-severity-高"]').trigger('click')
    await flushPromises()
    expect(mocks.issues).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'pending_review', severity: '高', page: 1 }))

    const vm = wrapper.vm as any
    vm.selected = [row]
    await flushPromises()
    await wrapper.get('[data-testid="issue-batch-ignore"]').trigger('click')
    await flushPromises()
    expect(mocks.batch).toHaveBeenCalledExactlyOnceWith({ ids: [1], status: 'ignored' })
    wrapper.unmount()
  })
})
