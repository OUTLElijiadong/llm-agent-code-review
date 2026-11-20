import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, provide, toRef, type PropType } from 'vue'
import { useUserStore } from '@/stores/user'
import type { UserOut } from '@/types/auth'
import type { ReportTemplate } from '@/types/report'
import { clearToken, setToken } from '@/utils/token'
import ReportTemplateManage from './ReportTemplateManage.vue'

const { api, confirm, closeConfirmation, validate, messages } = vi.hoisted(() => ({
  api: { listTemplates: vi.fn(), createTemplate: vi.fn(), updateTemplate: vi.fn(), deleteTemplate: vi.fn() },
  confirm: vi.fn(),
  closeConfirmation: vi.fn(),
  validate: vi.fn(),
  messages: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}))

vi.mock('@/api/report', () => api)
vi.mock('@/api/http', () => ({ get: vi.fn(), post: vi.fn(), put: vi.fn(), del: vi.fn() }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: messages }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm, close: closeConfirmation } }))

const alpha = { id: 1, name: 'Alpha 模板', type: 'simple', content: 'alpha source', is_builtin: 1 } as ReportTemplate
const beta = { id: 2, name: 'Beta 模板', type: 'detailed', content: 'beta source', is_builtin: 0 } as ReportTemplate
const gamma = { id: 3, name: 'Gamma 模板', type: 'simple', content: 'gamma source', is_builtin: 0 } as ReportTemplate

let pinia: Pinia
let wrapper: VueWrapper | undefined

function setAccount(id: number, token: string, role = 'admin') {
  const store = useUserStore(pinia)
  setToken(token)
  store.token = token
  store.profile = { id, username: `fixture-${id}`, role } as UserOut
  return store
}

function page() {
  const dialog = {
    props: ['modelValue', 'title'],
    emits: ['update:modelValue'],
    template: '<section v-if="modelValue" role="dialog" :aria-label="title"><slot /><slot name="footer" /></section>',
  }
  const form = defineComponent({
    setup(_, { expose }) {
      expose({ validate, clearValidate: () => undefined })
    },
    template: '<form><slot /></form>',
  })
  const input = {
    props: ['modelValue'],
    emits: ['update:modelValue', 'change'],
    template: `<input :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" @change="$emit('change', $event.target.value)" />`,
  }
  wrapper = mount(ReportTemplateManage, {
    global: {
      plugins: [pinia],
      directives: { loading: () => undefined },
      stubs: {
        'el-card': { template: '<div><slot /></div>' },
        'el-icon': { template: '<span><slot /></span>' },
        EmptyState: {
          props: ['description', 'actionText'], emits: ['action'],
          template: `<div>{{ description }}<button v-if="actionText" @click="$emit('action')">{{ actionText }}</button></div>`,
        },
        'el-button': { template: '<button type="button"><slot /></button>' },
        'el-input': input,
        'el-select': {
          props: ['modelValue'],
          emits: ['update:modelValue', 'change'],
          template: `<select :value="modelValue" @change="$emit('update:modelValue', $event.target.value); $emit('change', $event.target.value)"><option value="">全部类型</option><slot /></select>`,
        },
        'el-option': { props: ['value', 'label'], template: '<option :value="value">{{ label }}</option>' },
        'el-table': defineComponent({
          props: { data: { type: Array as PropType<ReportTemplate[]>, required: true } },
          setup(props) { provide('report-test-rows', toRef(props, 'data')) },
          template: '<div><slot v-if="!data.length" name="empty" /><slot /></div>',
        }),
        'el-table-column': {
          inject: { rows: { from: 'report-test-rows' } },
          template: '<div><div v-for="row in rows" :key="row.id"><slot :row="row" /></div></div>',
        },
        'el-dialog': dialog,
        PrismOptionsDialog: dialog,
        'el-form': form,
        'el-form-item': { template: '<label><slot /></label>' },
        'el-descriptions': { template: '<div><slot /></div>' },
        'el-descriptions-item': { template: '<div><slot /></div>' },
        'el-tag': { template: '<span><slot /></span>' },
      },
    },
  })
  return wrapper
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function button(view: VueWrapper, label: string) {
  return view.findAll('button').find((item) => item.text() === label)!
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  setAccount(1, 'report-session-a')
  vi.resetAllMocks()
  api.listTemplates.mockResolvedValue([alpha, beta])
  validate.mockResolvedValue(true)
  confirm.mockResolvedValue('confirm')
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  clearToken()
})

describe('报告模板列表与账号作用域', () => {
  it('名称与类型组合筛选、取消和清除都不重新请求', async () => {
    const view = page()
    await flushPromises()
    const search = view.get('[aria-label="搜索模板名称"]')
    await search.setValue('beta')
    await search.trigger('change')
    await view.get('[aria-label="筛选模板"]').trigger('click')
    await view.get('[aria-label="模板类型"]').setValue('simple')
    await button(view, '取消').trigger('click')
    expect(view.text()).toContain(beta.name)
    await view.get('[aria-label="筛选模板"]').trigger('click')
    await view.get('[aria-label="模板类型"]').setValue('simple')
    await button(view, '应用').trigger('click')
    expect(view.text()).toContain('未找到匹配的报告模板')
    await button(view, '清除筛选').trigger('click')
    expect(view.text()).toContain(alpha.name)
    expect(view.text()).toContain(beta.name)
    expect(api.listTemplates).toHaveBeenCalledTimes(1)
  })

  it('首读失败与服务器成功空列表分开，支持明确重试', async () => {
    api.listTemplates.mockRejectedValueOnce({ response: { status: 503 } }).mockResolvedValueOnce([])
    const view = page()
    await flushPromises()
    expect(view.get('[data-testid="report-templates-load-error"]').text()).toContain('报告模板加载失败')
    expect(view.text()).not.toContain('暂无报告模板')
    await view.get('[data-testid="retry-report-templates"]').trigger('click')
    await flushPromises()
    expect(view.text()).toContain('暂无报告模板')
    expect(view.find('[data-testid="report-templates-load-error"]').exists()).toBe(false)
  })

  it('刷新失败保留原列表及筛选，重试才替换结果', async () => {
    api.listTemplates.mockResolvedValueOnce([alpha, beta]).mockRejectedValueOnce({ code: 50301 }).mockResolvedValueOnce([gamma])
    const view = page()
    await flushPromises()
    await view.get('[aria-label="搜索模板名称"]').setValue('alpha')
    await view.get('[aria-label="刷新报告模板"]').trigger('click')
    await flushPromises()
    expect(view.text()).toContain(alpha.name)
    expect(view.text()).not.toContain(beta.name)
    expect(view.get('[data-testid="report-templates-load-error"]').text()).toContain('报告模板加载失败')
    await view.get('[data-testid="retry-report-templates"]').trigger('click')
    await flushPromises()
    expect(view.text()).not.toContain(alpha.name)
    expect(view.text()).toContain('未找到匹配的报告模板')
  })

  it('403 后关闭旧编辑浮层，清空旧列表，且不能从刷新入口继续读取', async () => {
    const pending = deferred<ReportTemplate[]>()
    api.listTemplates.mockResolvedValueOnce([alpha]).mockReturnValueOnce(pending.promise)
    const view = page()
    await flushPromises()
    await view.get('[aria-label="刷新报告模板"]').trigger('click')
    await button(view, '新建模板').trigger('click')
    expect(view.get('[role="dialog"]').attributes('aria-label')).toBe('新建报告模板')
    pending.reject({ code: 40300 })
    await flushPromises()
    expect(view.find('[role="dialog"]').exists()).toBe(false)
    expect(view.text()).not.toContain(alpha.name)
    expect(view.text()).toContain('没有管理报告模板的权限')
    expect(view.find('[aria-label="刷新报告模板"]').exists()).toBe(false)
    expect(api.listTemplates).toHaveBeenCalledTimes(2)
  })

  it('切换账号关闭旧对话并忽略晚到的列表及表单校验', async () => {
    const oldRead = deferred<ReportTemplate[]>()
    const oldValidation = deferred<boolean>()
    api.listTemplates.mockResolvedValueOnce([alpha]).mockReturnValueOnce(oldRead.promise).mockResolvedValueOnce([gamma])
    validate.mockReturnValueOnce(oldValidation.promise)
    const view = page()
    await flushPromises()
    await view.get('[aria-label="刷新报告模板"]').trigger('click')
    await button(view, '新建模板').trigger('click')
    await button(view, '创建').trigger('click')
    const prior = api.listTemplates.mock.calls[1]?.[1]
    setAccount(2, 'report-session-b')
    await flushPromises()
    expect(view.find('[role="dialog"]').exists()).toBe(false)
    expect(prior.signal.aborted).toBe(true)
    expect(api.listTemplates).toHaveBeenLastCalledWith(undefined, expect.objectContaining({ authTokenSnapshot: 'report-session-b' }))
    oldRead.resolve([beta])
    oldValidation.resolve(true)
    await flushPromises()
    expect(view.text()).toContain(gamma.name)
    expect(view.text()).not.toContain(beta.name)
    expect(api.createTemplate).not.toHaveBeenCalled()
  })

  it('编辑、删除已获服务器确认时，即使后续读取失败也保留准确结果', async () => {
    const renamed = { ...beta, name: 'Beta 已更新' }
    api.listTemplates.mockResolvedValueOnce([alpha, beta])
      .mockRejectedValueOnce({ code: 50301 }).mockRejectedValueOnce({ code: 50301 })
    api.updateTemplate.mockResolvedValueOnce(renamed)
    api.deleteTemplate.mockResolvedValueOnce(undefined)
    const view = page()
    await flushPromises()
    const editButtons = view.findAll('button').filter(item => item.text() === '编辑')
    await editButtons[1]!.trigger('click')
    await view.get('input[placeholder="请输入模板名称(1-128 字符)"]').setValue(renamed.name)
    await button(view, '保存').trigger('click')
    await flushPromises()
    expect(api.updateTemplate).toHaveBeenCalledExactlyOnceWith(
      beta.id, expect.objectContaining({ name: renamed.name }),
      expect.objectContaining({ authTokenSnapshot: 'report-session-a' }),
    )
    expect(view.text()).toContain(renamed.name)
    expect(view.text()).not.toContain(beta.name)
    expect(view.find('[data-testid="report-templates-load-error"]').exists()).toBe(true)
    const deleteButtons = view.findAll('button').filter(item => item.text() === '删除')
    expect(deleteButtons[0]!.attributes('disabled')).toBeDefined()
    await deleteButtons[1]!.trigger('click')
    await flushPromises()
    expect(api.deleteTemplate).toHaveBeenCalledExactlyOnceWith(beta.id, expect.objectContaining({ authTokenSnapshot: 'report-session-a' }))
    expect(view.text()).toContain(alpha.name)
    expect(view.text()).not.toContain(renamed.name)
    expect(view.find('[data-testid="report-templates-load-error"]').exists()).toBe(true)
  })

  it('权限被撤回时，关闭尚在等待确认的删除对话并阻止随后提交', async () => {
    const confirmation = deferred<string>()
    confirm.mockReturnValueOnce(confirmation.promise)
    const view = page()
    await flushPromises()
    const deleteButtons = view.findAll('button').filter(item => item.text() === '删除')
    await deleteButtons[1]!.trigger('click')
    expect(confirm).toHaveBeenCalledOnce()
    setAccount(1, 'report-session-a', 'user')
    await flushPromises()
    confirmation.resolve('confirm')
    await flushPromises()
    expect(closeConfirmation).toHaveBeenCalledOnce()
    expect(api.deleteTemplate).not.toHaveBeenCalled()
    expect(view.text()).toContain('没有管理报告模板的权限')
    expect(view.text()).not.toContain(beta.name)
  })

  it('切账号时忽略已发出的旧账号写入回执和后续读取', async () => {
    const oldCreate = deferred<ReportTemplate>()
    api.listTemplates.mockResolvedValueOnce([alpha]).mockResolvedValueOnce([gamma])
    api.createTemplate.mockReturnValueOnce(oldCreate.promise)
    const view = page()
    await flushPromises()
    await button(view, '新建模板').trigger('click')
    await button(view, '创建').trigger('click')
    await flushPromises()
    expect(api.createTemplate).toHaveBeenCalledExactlyOnceWith(
      expect.anything(), expect.objectContaining({ authTokenSnapshot: 'report-session-a' }),
    )
    setAccount(2, 'report-session-b')
    await flushPromises()
    oldCreate.resolve(beta)
    await flushPromises()
    expect(view.text()).toContain(gamma.name)
    expect(view.text()).not.toContain(beta.name)
    expect(messages.success).not.toHaveBeenCalled()
    expect(api.listTemplates).toHaveBeenCalledTimes(2)
  })

})
