import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import type { ComponentPublicInstance } from 'vue'
import { useUserStore } from '@/stores/user'
import type { UserOut } from '@/types/auth'
import { clearToken, setToken } from '@/utils/token'

const userApi = vi.hoisted(() => ({
  getUsers: vi.fn(),
  toggleUserStatus: vi.fn(),
  resetPassword: vi.fn(),
  deleteUser: vi.fn(),
}))
const rbacApi = vi.hoisted(() => ({
  listRoles: vi.fn(),
  assignUserRoles: vi.fn(),
}))
const messages = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() }))
const confirm = vi.hoisted(() => vi.fn())
const authHttp = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), del: vi.fn(), put: vi.fn() }))

vi.mock('@/api/http', () => authHttp)
vi.mock('@/api/user', () => userApi)
vi.mock('@/api/rbac', () => rbacApi)
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: messages }))
vi.mock('element-plus/es/components/message-box/index', () => ({
  ElMessageBox: { confirm },
}))

import UserManage from './UserManage.vue'

const USERS = [
  {
    id: 42, username: 'someone', nickname: '某人', email: 's@x.dev',
    role: 'user', status: 1, last_login: null, last_login_ip: null,
    create_time: '2026-09-01T00:00:00',
  },
]

const ROLES = [
  { id: 1, code: 'user', name: '普通用户', is_builtin: true },
  { id: 2, code: 'reviewer', name: '评审员', is_builtin: true },
  { id: 4, code: 'admin', name: '管理员', is_builtin: true },
  { id: 5, code: 'super_admin', name: '超级管理员', is_builtin: true },
]

let pinia: Pinia

function switchAdmin(id: number, token: string) {
  const user = useUserStore(pinia)
  setToken(token)
  user.token = token
  user.profile = { id, username: 'fixture-admin-' + id, role: 'admin' } as UserOut
}

function mountUserManage(): VueWrapper {
  return mount(UserManage, {
    global: {
      plugins: [pinia],
      directives: { loading: () => undefined },
      stubs: {
        'el-card': { template: '<div><slot /></div>' },
        'el-tag': { template: '<span class="el-tag-stub"><slot /></span>' },
        'el-input': {
          props: ['modelValue'], emits: ['update:modelValue'],
          template: '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
        },
        'el-select': { name: 'TestSelect', template: '<div><slot /></div>' },
        'el-option': true,
        'el-button': { template: '<button><slot /></button>' },
        'el-pagination': { name: 'TestPagination', template: '<div />' },
        PrismOptionsDialog: {
          name: 'TestFiltersDialog',
          props: ['modelValue', 'title'],
          template: '<section v-if="modelValue" :data-testid="title === \'管理用户\' ? \'user-actions\' : \'user-filters\'"><slot /><slot name="footer" /></section>',
        },
        'el-dialog': { template: '<div v-if="modelValue" class="el-dialog-stub"><slot /><slot name="footer" /></div>', props: ['modelValue'] },
        'el-form': { template: '<form><slot /></form>' },
        'el-form-item': { template: '<div class="el-form-item-stub"><slot /></div>' },
        'el-radio-group': { template: '<div class="el-radio-group-stub"><slot /></div>' },
        'el-radio': { template: '<label class="el-radio-stub"><slot /></label>' },
        'el-checkbox-group': { template: '<div class="el-checkbox-group-stub"><slot /></div>' },
        'el-checkbox': { template: '<label class="el-checkbox-stub"><slot /></label>' },
        'el-alert': { template: '<div class="el-alert-stub" :data-title="title"></div>', props: ['title'] },
        'el-tooltip': { template: '<span><slot /></span>' },
        EmptyState: { props: ['description'], template: '<div data-testid="empty-state">{{ description }}</div>' },
      },
    },
  })
}

async function chooseAction(wrapper: VueWrapper, label: string) {
  await wrapper.get('[aria-label="管理用户 someone"]').trigger('click')
  const action = wrapper.get('[data-testid="user-actions"]').findAll('button').find(button => button.text() === label)
  expect(action).toBeDefined()
  await action!.trigger('click')
}

function deferred<Value>() {
  let resolve!: (value: Value) => void
  const promise = new Promise<Value>((done) => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  pinia = createPinia()
  setActivePinia(pinia)
  switchAdmin(1, 'fixture-account-a')
  confirm.mockReset().mockResolvedValue('confirm')
  userApi.getUsers.mockReset().mockResolvedValue({ items: USERS, total: 1 })
  userApi.toggleUserStatus.mockReset()
  userApi.resetPassword.mockReset()
  userApi.deleteUser.mockReset()
  rbacApi.listRoles.mockReset().mockResolvedValue(ROLES)
  rbacApi.assignUserRoles.mockReset().mockResolvedValue([])
})

afterEach(clearToken)

describe('UserManage 统一角色编辑(合并原用户角色分配页)', () => {
  it('进入页面自动加载用户列表', async () => {
    const wrapper = mountUserManage()
    await flushPromises()
    await flushPromises()

    expect(userApi.getUsers).toHaveBeenCalledWith({ page: 1, page_size: 20 }, 'fixture-account-a')
    expect(wrapper.text()).toContain('someone')
    wrapper.unmount()
  })

  it('应用角色与状态草稿时只读取第一页一次，保留禁用状态 0', async () => {
    userApi.getUsers.mockResolvedValue({ items: USERS, total: 100 })
    const wrapper = mountUserManage()
    await flushPromises()
    const pagination = wrapper.getComponent({ name: 'TestPagination' })
    pagination.vm.$emit('update:current-page', 3)
    pagination.vm.$emit('change', 3, 20)
    await flushPromises()
    expect(userApi.getUsers).toHaveBeenLastCalledWith({ page: 3, page_size: 20 }, 'fixture-account-a')
    userApi.getUsers.mockClear()

    expect(wrapper.find('[aria-label="用户角色"]').exists()).toBe(false)
    await wrapper.get('button[aria-label="筛选用户"]').trigger('click')
    wrapper.getComponent<ComponentPublicInstance>('[aria-label="用户角色"]').vm.$emit('update:modelValue', 'reviewer')
    wrapper.getComponent<ComponentPublicInstance>('[aria-label="用户状态"]').vm.$emit('update:modelValue', 0)
    await flushPromises()
    expect(userApi.getUsers).not.toHaveBeenCalled()
    const apply = wrapper.get('[data-testid="user-filters"]').findAll('button').find((button) => button.text() === '应用')!
    await apply.trigger('click')
    await flushPromises()

    expect(userApi.getUsers).toHaveBeenCalledExactlyOnceWith({
      page: 1, page_size: 20, role: 'reviewer', status: 0,
    }, 'fixture-account-a')
    expect(wrapper.find('[data-testid="user-filters"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('取消或关闭不读取，重新打开复用已应用筛选并能切换到启用和全部状态', async () => {
    const wrapper = mountUserManage()
    await flushPromises()
    userApi.getUsers.mockClear()
    const openFilters = () => wrapper.get('button[aria-label="筛选用户"]').trigger('click')
    const action = (text: string) =>
      wrapper.get('[data-testid="user-filters"]').findAll('button').find((button) => button.text() === text)!
    const status = () => wrapper.getComponent<ComponentPublicInstance>('[aria-label="用户状态"]')

    await openFilters()
    status().vm.$emit('update:modelValue', 0)
    await action('取消').trigger('click')
    await openFilters()
    status().vm.$emit('update:modelValue', 1)
    wrapper.getComponent({ name: 'TestFiltersDialog' }).vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(userApi.getUsers).not.toHaveBeenCalled()
    await openFilters()
    expect(status().attributes('modelvalue')).toBe('all')

    status().vm.$emit('update:modelValue', 1)
    await action('应用').trigger('click')
    await flushPromises()
    expect(userApi.getUsers).toHaveBeenCalledExactlyOnceWith({ page: 1, page_size: 20, status: 1 }, 'fixture-account-a')
    userApi.getUsers.mockClear()
    await openFilters()
    expect(status().attributes('modelvalue')).toBe('1')

    status().vm.$emit('update:modelValue', 'all')
    await action('应用').trigger('click')
    await flushPromises()
    expect(userApi.getUsers).toHaveBeenCalledExactlyOnceWith({ page: 1, page_size: 20 }, 'fixture-account-a')
    wrapper.unmount()
  })

  it('切换管理账号关闭筛选并清除草稿，旧名单回执不可落入新账号', async () => {
    const wrapper = mountUserManage()
    await flushPromises()
    const oldUsers = deferred<{ items: typeof USERS; total: number }>()
    const newUsers = deferred<{ items: typeof USERS; total: number }>()
    userApi.getUsers.mockReturnValueOnce(oldUsers.promise).mockReturnValueOnce(newUsers.promise)
    await wrapper.findAll('button').find((button) => button.text() === '查询')!.trigger('click')
    await wrapper.get('button[aria-label="筛选用户"]').trigger('click')
    wrapper.getComponent<ComponentPublicInstance>('[aria-label="用户角色"]').vm.$emit('update:modelValue', 'reviewer')
    wrapper.getComponent<ComponentPublicInstance>('[aria-label="用户状态"]').vm.$emit('update:modelValue', 0)
    await flushPromises()

    switchAdmin(2, 'fixture-account-b')
    await flushPromises()
    expect(wrapper.find('[data-testid="user-filters"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('someone')
    expect(userApi.getUsers).toHaveBeenCalledTimes(3)
    expect(userApi.getUsers).toHaveBeenLastCalledWith({ page: 1, page_size: 20 }, 'fixture-account-b')
    oldUsers.resolve({ items: [{ ...USERS[0], username: '只属于旧会话' }], total: 1 })
    await flushPromises()
    expect(wrapper.text()).not.toContain('只属于旧会话')

    newUsers.resolve({ items: [{ ...USERS[0], username: '新会话名单' }], total: 1 })
    await flushPromises()
    expect(wrapper.text()).toContain('新会话名单')
    await wrapper.get('button[aria-label="筛选用户"]').trigger('click')
    expect(wrapper.getComponent<ComponentPublicInstance>('[aria-label="用户角色"]').attributes('modelvalue')).toBe('all')
    expect(wrapper.getComponent<ComponentPublicInstance>('[aria-label="用户状态"]').attributes('modelvalue')).toBe('all')
    wrapper.unmount()
  })

  it('旧账号已经发出的重置回执不会在新账号打开，同账号正常显示且切换关闭', async () => {
    const oldReset = deferred<{ temporary_password: string }>()
    userApi.resetPassword.mockReturnValueOnce(oldReset.promise)
    const wrapper = mountUserManage()
    await flushPromises()
    const reset = () => chooseAction(wrapper, '重置密码')
    await reset()
    await flushPromises()
    expect(userApi.resetPassword).toHaveBeenCalledWith(42, 'fixture-account-a')

    switchAdmin(2, 'fixture-account-b')
    await flushPromises()
    oldReset.resolve({ temporary_password: 'old-fixture-password' })
    await flushPromises()
    expect(wrapper.find('.temporary-password').exists()).toBe(false)

    userApi.resetPassword.mockResolvedValueOnce({ temporary_password: 'current-fixture-password' })
    await reset()
    await flushPromises()
    expect(wrapper.get<HTMLInputElement>('.temporary-password').element.value).toBe('current-fixture-password')
    switchAdmin(2, 'fixture-rotated-token')
    await flushPromises()
    expect(wrapper.find('.temporary-password').exists()).toBe(false)
    wrapper.unmount()
  })

  it('确认期间登录凭据变化时不会发出原会话的重置操作', async () => {
    const pendingConfirm = deferred<string>()
    confirm.mockReturnValueOnce(pendingConfirm.promise)
    const wrapper = mountUserManage()
    await flushPromises()
    await chooseAction(wrapper, '重置密码')
    await flushPromises()
    expect(confirm).toHaveBeenCalled()
    switchAdmin(1, 'fixture-rotated-token')
    await flushPromises()
    pendingConfirm.resolve('confirm')
    await flushPromises()
    expect(userApi.resetPassword).not.toHaveBeenCalled()
    wrapper.unmount()
  })

  it('实际浏览器令牌已切换而用户 store 尚未同步时，旧确认及密码回执均失效', async () => {
    const pendingConfirmation = deferred<string>()
    const pendingReceipt = deferred<{ temporary_password: string }>()
    confirm.mockResolvedValueOnce('confirm').mockReturnValueOnce(pendingConfirmation.promise)
    userApi.resetPassword.mockReturnValueOnce(pendingReceipt.promise)
    const wrapper = mountUserManage()
    await flushPromises()
    const reset = () => chooseAction(wrapper, '重置密码')
    await reset()
    await flushPromises()
    expect(userApi.resetPassword).toHaveBeenCalledTimes(1)
    await reset()
    await flushPromises()

    setToken('fixture-browser-already-changed')
    pendingConfirmation.resolve('confirm')
    pendingReceipt.resolve({ temporary_password: 'obsolete-fixture' })
    await flushPromises()
    expect(userApi.resetPassword).toHaveBeenCalledTimes(1)
    expect(wrapper.find('.temporary-password').exists()).toBe(false)
    wrapper.unmount()
  })

  it('现有账号接口将实际令牌快照传到原 HTTP 封装', async () => {
    const users = await vi.importActual<typeof import('@/api/user')>('@/api/user')
    const roles = await vi.importActual<typeof import('@/api/rbac')>('@/api/rbac')
    const token = 'fixture-request-snapshot'
    const options = { authTokenSnapshot: token }
    const page = { page: 1 }
    const role = { user_id: 42, role_ids: [2] }

    await users.getUsers(page, token)
    await users.resetPassword(42, token)
    await users.toggleUserStatus(42, 0, token)
    await users.deleteUser(42, token)
    await roles.listRoles(token)
    await roles.assignUserRoles(42, role, token)

    expect(authHttp.get).toHaveBeenCalledWith('/users', page, undefined, false, { ...options, silentErrorToast: true })
    expect(authHttp.get).toHaveBeenCalledWith('/rbac/roles', undefined, undefined, false, options)
    expect(authHttp.post).toHaveBeenCalledWith('/users/42/reset-password', undefined, undefined, undefined, false, options)
    expect(authHttp.post).toHaveBeenCalledWith('/users/42/toggle-status', { status: 0 }, undefined, undefined, false, options)
    expect(authHttp.del).toHaveBeenCalledWith('/users/42', options)
    expect(authHttp.post).toHaveBeenCalledWith('/rbac/users/42/roles', role, undefined, undefined, false, options)
  })

  it('角色目录请求挂起时仍并行加载用户列表', async () => {
    const pendingRoles = deferred<typeof ROLES>()
    rbacApi.listRoles.mockReturnValueOnce(pendingRoles.promise)
    const wrapper = mountUserManage()
    await flushPromises()

    expect(userApi.getUsers).toHaveBeenCalledWith({ page: 1, page_size: 20 }, 'fixture-account-a')
    expect(wrapper.text()).toContain('someone')
    expect(wrapper.text()).not.toContain('暂无用户')

    pendingRoles.resolve(ROLES)
    await flushPromises()
    wrapper.unmount()
  })

  it('用户列表请求失败显示错误重试，不显示误导性的暂无用户', async () => {
    userApi.getUsers.mockRejectedValueOnce(new Error('temporary network failure'))
    const wrapper = mountUserManage()
    await flushPromises()
    await flushPromises()

    expect(wrapper.find('[data-testid="users-error"]').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('暂无用户')

    userApi.getUsers.mockResolvedValueOnce({ items: [], total: 0 })
    await wrapper.get('[data-testid="retry-users"]').trigger('click')
    await flushPromises()
    expect(userApi.getUsers).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('暂无用户')
    expect(wrapper.find('[data-testid="users-error"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('卡片只展示唯一基础角色，不再查询或展示附加角色', async () => {
    const wrapper = mountUserManage()
    await flushPromises()
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('普通用户')
    expect(text).not.toContain('临时验收角色')
    wrapper.unmount()
  })

  it('编辑角色弹窗只允许选择一个基础角色并覆盖保存', async () => {
    const wrapper = mountUserManage()
    await flushPromises()
    await flushPromises()

    await chooseAction(wrapper, '编辑角色')
    await flushPromises()

    const vm = wrapper.vm as unknown as {
      selectedRole: string
    }
    expect(vm.selectedRole).toBe('user')

    // 模拟用户改选基础角色为评审员。
    vm.selectedRole = 'reviewer'
    const confirmBtn = wrapper.findAll('.el-dialog-stub button').find((b) => b.text().includes('确定'))
    expect(confirmBtn).toBeTruthy()
    await confirmBtn!.trigger('click')
    await flushPromises()

    expect(rbacApi.assignUserRoles).toHaveBeenCalledWith(42, {
      user_id: 42,
      role_ids: [2],
    }, 'fixture-account-a')
    wrapper.unmount()
  })
})

it('未提交关键词不用于翻页，提交新查询只读第 1 页', async () => {
  userApi.getUsers.mockResolvedValue({ items: USERS, total: 45 })
  const wrapper = mountUserManage()
  await flushPromises()
  const input = wrapper.get<HTMLInputElement>('[aria-label="搜索用户名或邮箱"]')
  await input.setValue('  needle  ')
  const pagination = wrapper.getComponent({ name: 'TestPagination' })
  pagination.vm.$emit('update:current-page', 2)
  await flushPromises()
  expect(userApi.getUsers).toHaveBeenLastCalledWith({ page: 2, page_size: 20 }, 'fixture-account-a')

  const query = wrapper.findAll('button').find(button => button.text() === '查询')!
  await query.trigger('click')
  await flushPromises()
  expect(userApi.getUsers).toHaveBeenCalledTimes(3)
  expect(userApi.getUsers).toHaveBeenLastCalledWith({ page: 1, page_size: 20, keyword: 'needle' }, 'fixture-account-a')
  wrapper.unmount()
})

it('第 2 页读取失败保留分页，原页重试成功；失权后隐藏旧行与管理入口', async () => {
  userApi.getUsers.mockResolvedValue({ items: USERS, total: 45 })
  const wrapper = mountUserManage()
  await flushPromises()
  const pagination = wrapper.getComponent({ name: 'TestPagination' })
  userApi.getUsers.mockRejectedValueOnce({ code: 50301, message: '第二页暂时无法读取' })
  pagination.vm.$emit('update:current-page', 2)
  await flushPromises()
  expect(wrapper.get('[data-testid="users-error"]').text()).toContain('第二页暂时无法读取')
  expect(pagination.attributes('total')).toBe('45')
  expect(pagination.attributes('current-page')).toBe('2')
  expect(wrapper.find('[aria-label="管理用户 someone"]').exists()).toBe(false)

  await wrapper.get('[data-testid="retry-users"]').trigger('click')
  await flushPromises()
  expect(userApi.getUsers).toHaveBeenCalledTimes(3)
  expect(userApi.getUsers).toHaveBeenLastCalledWith({ page: 2, page_size: 20 }, 'fixture-account-a')
  expect(wrapper.find('[aria-label="管理用户 someone"]').exists()).toBe(true)

  userApi.getUsers.mockRejectedValueOnce({ code: 40300, message: '权限不足' })
  await wrapper.findAll('button').find(button => button.text() === '查询')!.trigger('click')
  await flushPromises()
  expect(pagination.attributes('total')).toBe('0')
  expect(pagination.attributes('current-page')).toBe('1')
  expect(wrapper.find('[aria-label="管理用户 someone"]').exists()).toBe(false)
  wrapper.unmount()
})
