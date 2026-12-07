import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deferred, pageOf, scanMountOptions } from './scanRegressionTestUtils'

const api = vi.hoisted(() => ({
  tasks: vi.fn(), projects: vi.fn(), push: vi.fn(), delete: vi.fn(), cancel: vi.fn(),
  confirm: vi.fn(), canCancel: false,
}))
vi.mock('@/api/review', () => ({ getReviewTasks: api.tasks, deleteReviewTask: api.delete, cancelReviewTask: api.cancel }))
vi.mock('@/api/project', () => ({ getProjects: api.projects }))
vi.mock('@/stores/user', () => ({ useUserStore: () => ({ hasPermission: (code: string) => code === 'review:cancel' && api.canCancel }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: api.push }) }))
vi.mock('@/composables/useDangerConfirm', () => ({ confirmDanger: api.confirm }))
import ReviewTaskList from './ReviewTaskList.vue'

let wrapper: VueWrapper
const running = { id: 1, status: 'running', can_cancel: true }
beforeEach(() => {
  vi.resetAllMocks()
  api.canCancel = false
  api.confirm.mockResolvedValue(false)
  vi.useFakeTimers()
  api.projects.mockResolvedValue(pageOf([]))
  api.tasks.mockResolvedValue(pageOf([running]))
})
afterEach(() => wrapper?.unmount())

async function render() {
  wrapper = mount(ReviewTaskList, scanMountOptions)
  await flushPromises()
  return wrapper.vm as any
}

describe('任务列表轮询恢复', () => {
  it('日期筛选在浮层中编辑，取消不请求，应用一次并回到第一页', async () => {
    wrapper = mount(ReviewTaskList, {
      global: {
        ...scanMountOptions.global,
        stubs: {
          ...scanMountOptions.global.stubs,
          PrismOptionsDialog: {
            props: ['modelValue'],
            template: '<section v-if="modelValue" role="dialog"><slot /><slot name="footer" /></section>',
          },
        },
      },
    })
    await flushPromises()
    const vm = wrapper.vm as any
    vm.page = 3
    const open = () => wrapper.get('[aria-label="筛选审查任务"]').trigger('click')
    const action = (name: string) => wrapper.get('[role="dialog"]').findAll('button').find(btn => btn.text() === name)!
    await open()
    await wrapper.get('input[type="date"][aria-label="开始日期"]').setValue('2026-09-20')
    expect(action('应用').attributes('disabled')).toBeDefined()
    expect(api.tasks).toHaveBeenCalledTimes(1)
    await action('取消').trigger('click')
    expect(vm.page).toBe(3)

    await open()
    expect((wrapper.get('input[type="date"][aria-label="开始日期"]').element as HTMLInputElement).value).toBe('')
    await wrapper.get('input[type="date"][aria-label="开始日期"]').setValue('2026-09-20')
    await wrapper.get('input[type="date"][aria-label="结束日期"]').setValue('2026-09-22')
    await action('应用').trigger('click')
    await flushPromises()
    expect(api.tasks).toHaveBeenCalledTimes(2)
    expect(api.tasks).toHaveBeenLastCalledWith({ page: 1, page_size: 20, start: '2026-09-20', end: '2026-09-22' })
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  it('首次读取期间不显示空态，成功后显示首屏记录和接口总量', async () => {
    const pending = deferred<ReturnType<typeof pageOf>>()
    api.tasks.mockReturnValue(pending.promise)
    wrapper = mount(ReviewTaskList, scanMountOptions)

    expect((wrapper.vm as any).loading).toBe(true)
    expect((wrapper.vm as any).hasLoaded).toBe(false)
    expect(wrapper.text()).not.toContain('还没有审查任务')
    expect(wrapper.text()).not.toContain('共 0 条')
    expect(wrapper.find('[data-testid="task-pagination"]').exists()).toBe(false)

    const firstPage = Array.from({ length: 20 }, (_, index) => ({
      ...running,
      id: index + 1,
      task_name: `审查任务${index + 1}`,
    }))
    pending.resolve(pageOf(firstPage, 50, 1, 20))
    await flushPromises()
    expect((wrapper.vm as any).total).toBe(50)
    expect(wrapper.findAll('.task-card')).toHaveLength(20)
    expect(wrapper.find('[data-testid="task-pagination"]').exists()).toBe(true)
  })

  it('确认首次读取成功且列表为空后才展示空态与零条计数', async () => {
    api.tasks.mockResolvedValue(pageOf([]))
    await render()
    expect(wrapper.text()).toContain('还没有审查任务')
    expect(wrapper.find('[data-testid="task-pagination"]').exists()).toBe(true)
  })

  it.each(['2026-09-20T12:50:47', '2026-09-20T12:50:47Z', '2026-09-20T20:50:47+08:00'])('服务端时间 %s 转为本地时间，刷新时刻和日期筛选保持原义', async (createdAt) => {
    vi.stubEnv('TZ', 'Asia/Shanghai')
    try {
      vi.setSystemTime(new Date('2026-09-20T12:51:05Z'))
      expect(new Date().getTimezoneOffset()).toBe(-480)
      api.tasks.mockResolvedValue(pageOf([{ id: 179, status: 'success', create_time: createdAt }]))
      const vm = await render()
      expect(wrapper.get('.tc-line2').text()).toContain('2026-09-20 20:50')
      expect(wrapper.get('[role="status"]').text()).toContain('最近成功读取：2026-09-20 20:51:05')
      vm.dateRange = ['2026-09-20', '2026-09-21']
      await vm.loadData()
      expect(api.tasks).toHaveBeenLastCalledWith(expect.objectContaining({ start: '2026-09-20', end: '2026-09-21' }))
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('R8 轮询错误保留最后结果和错误提示，网络恢复后自动重试', async () => {
    api.tasks.mockResolvedValueOnce(pageOf([running])).mockRejectedValueOnce(new Error('连接中断')).mockResolvedValue(pageOf([{ id: 1, status: 'success' }]))
    const vm = await render()
    await vi.advanceTimersByTimeAsync(4000)
    await flushPromises()
    expect(vm.tasks).toEqual([running])
    expect(wrapper.text()).toContain('连接中断')
    expect(wrapper.text()).toContain('重试')
    await vi.advanceTimersByTimeAsync(30000)
    await flushPromises()
    expect(vm.tasks[0].status).toBe('success')
    expect(wrapper.text()).not.toContain('连接中断')
    const count = api.tasks.mock.calls.length
    await vi.advanceTimersByTimeAsync(60000)
    expect(api.tasks).toHaveBeenCalledTimes(count)
  })

  it('待排队任务同样持续轮询', async () => {
    api.tasks.mockResolvedValue(pageOf([{ id: 1, status: 'pending' }]))
    await render()
    await vi.advanceTimersByTimeAsync(4000)
    expect(api.tasks).toHaveBeenCalledTimes(2)
  })

  it('首次加载失败不伪报空数据并可以立即重试', async () => {
    api.tasks.mockRejectedValueOnce(new Error('服务暂不可用')).mockResolvedValue(pageOf([running]))
    await render()
    expect(wrapper.text()).toContain('服务暂不可用')
    const retry = wrapper.findAll('button').find(button => button.text().includes('立即重试'))
    expect(retry).toBeDefined()
    await retry!.trigger('click')
    await flushPromises()
    expect(api.tasks).toHaveBeenCalledTimes(2)
  })

  it('卸载后在途响应不得重新启动轮询', async () => {
    const pending = deferred<ReturnType<typeof pageOf>>()
    api.tasks.mockReturnValue(pending.promise)
    await render()
    wrapper.unmount()
    pending.resolve(pageOf([running]))
    await flushPromises()
    await vi.advanceTimersByTimeAsync(60000)
    expect(api.tasks).toHaveBeenCalledTimes(1)
  })

  it('慢轮询不能覆盖用户刚切换的筛选结果', async () => {
    const vm = await render()
    const pending = deferred<ReturnType<typeof pageOf>>()
    api.tasks.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(pageOf([{ id: 2, status: 'success' }]))
    await vi.advanceTimersByTimeAsync(4000)
    vm.filterStatus = 'success'
    await vm.loadData()
    pending.resolve(pageOf([running]))
    await flushPromises()
    expect(vm.tasks[0].id).toBe(2)
  })

  it('连续失败以4/8/16/30秒退避并封顶，成功后恢复4秒间隔', async () => {
    api.tasks.mockRejectedValue(new Error('连接失败'))
    const vm = await render()
    expect(api.tasks).toHaveBeenCalledTimes(1)
    for (const interval of [4000, 8000, 16000, 30000, 30000]) {
      const before = api.tasks.mock.calls.length
      await vi.advanceTimersByTimeAsync(interval - 1)
      expect(api.tasks).toHaveBeenCalledTimes(before)
      await vi.advanceTimersByTimeAsync(1)
      expect(api.tasks).toHaveBeenCalledTimes(before + 1)
    }
    api.tasks.mockResolvedValue(pageOf([running]))
    await vm.loadData()
    const before = api.tasks.mock.calls.length
    await vi.advanceTimersByTimeAsync(4000)
    expect(api.tasks).toHaveBeenCalledTimes(before + 1)
  })

  it('相同筛选的慢请求不可叠加定时轮询或手动刷新', async () => {
    const pending = deferred<ReturnType<typeof pageOf>>()
    api.tasks.mockReturnValue(pending.promise)
    const vm = await render()
    await vm.loadData()
    await vi.advanceTimersByTimeAsync(120000)
    expect(api.tasks).toHaveBeenCalledTimes(1)
    pending.resolve(pageOf([running]))
    await flushPromises()
    await vi.advanceTimersByTimeAsync(4000)
    expect(api.tasks).toHaveBeenCalledTimes(2)
  })

  it('缺少错误文字的拒绝仍显示错误并安排恢复，不伪报空列表', async () => {
    api.tasks.mockRejectedValueOnce({ message: '' }).mockResolvedValue(pageOf([running]))
    await render()
    expect(wrapper.text()).toContain('任务状态读取失败')
    await vi.advanceTimersByTimeAsync(4000)
    expect(api.tasks).toHaveBeenCalledTimes(2)
  })

  it('旧筛选的失败响应不能覆盖新筛选成功状态或重启重试', async () => {
    const vm = await render()
    const pending = deferred<ReturnType<typeof pageOf>>()
    api.tasks.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(pageOf([{ id: 2, status: 'success' }]))
    await vi.advanceTimersByTimeAsync(4000)
    vm.filterStatus = 'success'
    await vm.loadData()
    pending.reject(new Error('旧筛选错误'))
    await flushPromises()
    expect(vm.loadError).toBe('')
    const before = api.tasks.mock.calls.length
    await vi.advanceTimersByTimeAsync(60000)
    expect(api.tasks).toHaveBeenCalledTimes(before)
  })

  it('任务卡片只把success评分作为风险评级，失败历史100分和失败0分均显示未形成评分', async () => {
    const rows = [
      { status: 'failed', score: 100 }, { status: 'failed', score: 0 },
      { status: 'cancelled', score: 90 }, { status: 'pending', score: 0 },
      { status: 'running', score: 60 }, { status: 'success', score: 0 },
      { status: 'success', score: 100 },
    ].map((row, index) => ({ ...row, id: index + 1, project_name: '测试项目', review_type: 'standard',
      total_issues: 0, duration_ms: 0, create_time: '2026-09-05T00:00:00Z' }))
    api.tasks.mockResolvedValue(pageOf(rows))
    wrapper = mount(ReviewTaskList, {
      global: {
        ...scanMountOptions.global,
      },
    })
    await flushPromises()
    const renderedRows = wrapper.findAll('.task-card')
    expect(renderedRows).toHaveLength(7)
    for (const row of renderedRows.slice(0, 5)) {
      expect(row.get('.tc-score').text()).toBe('未形成评分')
      expect(row.find('.score-low, .score-medium, .score-high').exists()).toBe(false)
    }
    expect(renderedRows[5].get('.tc-score').text()).toBe('0')
    expect(renderedRows[5].find('.score-low').exists()).toBe(true)
    expect(renderedRows[6].get('.tc-score').text()).toBe('100')
    expect(renderedRows[6].find('.score-high').exists()).toBe(true)
  })

  it.each(['sandbox_test', 'pentest'])('%s 无报告权限时列表不暴露报告数量和评分', async (reviewType) => {
    api.tasks.mockResolvedValue(pageOf([{
      id: 91, task_name: '受限测试报告', project_name: '测试项目', review_type: reviewType,
      status: 'success', can_view_report: false, total_issues: null,
      report_issue_summary: null, score: null, duration_ms: 0,
      create_time: '2026-09-05T00:00:00Z',
    }]))
    await render()
    const row = wrapper.get('.task-card')
    expect(row.get('.tc-line2').text()).toContain('问题 报告受限')
    expect(row.get('.tc-score').text()).toBe('报告受限')
    expect(row.text()).not.toContain('41')
    expect(row.text()).not.toContain('73')
  })
})


describe('审查卡片进度与可操作权限', () => {
  it('停止和删除确认文案使用清理后的用户可读任务名', async () => {
    api.canCancel = true
    api.tasks.mockResolvedValue(pageOf([{
      id: 179,
      task_name: '项目167 完整代码审查（review_type=full）',
      can_cancel: true, status: 'running',
    }]))
    const vm = await render()
    const row = vm.tasks[0]

    await vm.handleDelete(row)
    expect(api.confirm).toHaveBeenLastCalledWith({ target: '删除任务「项目167 完整代码审查」' })
    await vm.handleCancel(row)
    expect(api.confirm).toHaveBeenLastCalledWith({
      target: '停止任务「项目167 完整代码审查」',
      consequence: '已处理的部分将保留',
      confirmText: '确定停止',
    })
    expect(api.delete).not.toHaveBeenCalled()
    expect(api.cancel).not.toHaveBeenCalled()
  })

  it('有取消权限时，单任务停止与删除按钮保留在卡片且点击不进入详情', async () => {
    api.canCancel = true
    api.tasks.mockResolvedValue(pageOf([{ id: 8, task_name: '运行任务', status: 'running', can_cancel: true }]))
    await render()
    const actions = wrapper.get('.tc-actions')
    expect(actions.text()).toContain('停止')
    expect(actions.text()).toContain('删除')
    const stop = actions.findAll('button').find(button => button.text().includes('停止'))
    expect(stop).toBeDefined()
    await stop!.trigger('click')
    expect(api.push).not.toHaveBeenCalled()
  })
  it('展示后端真实处理进度，并给详情保留可聚焦的按钮', async () => {
    api.tasks.mockResolvedValue(pageOf([{ id: 8, task_name: '真实进度', status: 'running', total_files: 5, processed_files: 2 }]))
    await render()
    expect(wrapper.get('.tc-progress').attributes('title')).toBe('2/5 文件')
    expect(wrapper.get('.tc-progress-fill').attributes('style')).toContain('width: 40%')
    expect(wrapper.get('button.tc-name').text()).toBe('真实进度')
  })
  it('缺少取消权限时不显示点击无反应的停止和删除按钮', async () => {
    await render()
    expect(wrapper.text()).not.toContain('停止')
    expect(wrapper.text()).not.toContain('删除')
  })
  it('顶部状态分段标签可一键筛选，当前页关键词搜索不额外发请求', async () => {
    api.tasks.mockResolvedValueOnce(pageOf([
      { id: 1, task_name: '核心认证检查', project_name: 'AuthService', status: 'success', score: 90, total_issues: 0, duration_ms: 1000, create_time: '2026-09-05T00:00:00Z' },
      { id: 2, task_name: '支付网关检查', project_name: 'PayGateway', status: 'failed', score: 20, total_issues: 3, duration_ms: 1000, create_time: '2026-09-05T00:00:00Z' },
    ])).mockResolvedValueOnce(pageOf([
      { id: 2, task_name: '支付网关检查', project_name: 'PayGateway', status: 'failed', score: 20, total_issues: 3, duration_ms: 1000, create_time: '2026-09-05T00:00:00Z' },
    ]))
    const vm = await render()
    expect(wrapper.findAll('.task-card')).toHaveLength(2)
    vm.searchKeyword = '支付'
    await flushPromises()
    expect(wrapper.findAll('.task-card')).toHaveLength(1)
    expect(wrapper.get('.task-card').text()).toContain('支付网关检查')
    expect(api.tasks).toHaveBeenCalledTimes(1)

    vm.searchKeyword = ''
    await wrapper.get('[data-testid="task-status-tab-failed"]').trigger('click')
    await flushPromises()
    expect(api.tasks).toHaveBeenLastCalledWith({ page: 1, page_size: 20, status: 'failed' })
  })
})
