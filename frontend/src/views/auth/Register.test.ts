import ElementPlus from 'element-plus'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const userStore = vi.hoisted(() => ({ register: vi.fn() }))
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }))
const authApi = vi.hoisted(() => ({ getCaptcha: vi.fn() }))
const messages = vi.hoisted(() => ({ success: vi.fn() }))

vi.mock('@/stores/user', () => ({ useUserStore: () => userStore }))
vi.mock('vue-router', () => ({
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
  useRouter: () => router,
}))
vi.mock('@/api/auth', () => authApi)
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: messages }))

import Register from './Register.vue'

async function mountRegister(email: string) {
  const wrapper = mount(Register, { global: { plugins: [ElementPlus] } })
  await flushPromises()
  await wrapper.find('input[autocomplete="username"]').setValue('tester26')
  const passwords = wrapper.findAll('input[autocomplete="new-password"]')
  await passwords[0].setValue('correct horse battery staple')
  await passwords[1].setValue('correct horse battery staple')
  await wrapper.find('input[autocomplete="email"]').setValue(email)
  await wrapper.find('input[autocomplete="off"]').setValue('4')
  await wrapper.find('.btn-register').trigger('click')
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  authApi.getCaptcha.mockResolvedValue({
    captcha_id: 'captcha-1',
    question: '2 + 2 = ?',
    image_data: 'data:image/png;base64,aGVsbG8=',
    beta_registration_enabled: false,
  })
  userStore.register.mockResolvedValue(undefined)
})

describe('Register 选填邮箱', () => {
  it('注册页只保留品牌、必需字段和注册入口', async () => {
    const wrapper = mount(Register, { global: { plugins: [ElementPlus] } })
    await flushPromises()
    expect(wrapper.get('h1').text()).toBe('创建账号')
    expect(wrapper.text()).toContain('Prism · 棱镜')
    expect(wrapper.text()).toContain('昵称（选填）')
    expect(wrapper.text()).toContain('邮箱（选填）')
    expect(wrapper.text()).not.toMatch(/TEAM ONBOARDING|质量、安全、性能问题|报告与 AI 修复提示词|NEW ACCOUNT|© 2026|密码长度 ·/)
    expect(wrapper.find('.captcha-hint').exists()).toBe(false)
    wrapper.unmount()
  })

  it('显示位图挑战，题目或字符不作为可复制文本展示', async () => {
    const wrapper = mount(Register, { global: { plugins: [ElementPlus] } })
    await flushPromises()
    expect(wrapper.find('img[alt="注册验证码图片"]').attributes('src')).toBe('data:image/png;base64,aGVsbG8=')
    expect(wrapper.text()).not.toContain('2 + 2 = ?')
    wrapper.unmount()
  })

  it('挑战加载失败时禁用提交并提供刷新入口', async () => {
    authApi.getCaptcha.mockRejectedValueOnce(new Error('unavailable'))
    const wrapper = mount(Register, { global: { plugins: [ElementPlus] } })
    await flushPromises()
    expect(wrapper.find('.btn-register').attributes('disabled')).toBeDefined()
    expect(wrapper.find('button[aria-label="刷新验证码"]').exists()).toBe(true)
    wrapper.unmount()
  })

  it('图片解码失败可刷新恢复，失败期间不提交注册', async () => {
    const wrapper = mount(Register, { global: { plugins: [ElementPlus] } })
    await flushPromises()
    await wrapper.get('img[alt="注册验证码图片"]').trigger('error')
    expect(wrapper.find('.btn-register').attributes('disabled')).toBeDefined()
    await wrapper.find('button[aria-label="刷新验证码"]').trigger('click')
    await flushPromises()
    expect(wrapper.find('img[alt="注册验证码图片"]').exists()).toBe(true)
    expect(wrapper.find('.btn-register').attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('非PNG数据地址不会渲染也不能提交', async () => {
    authApi.getCaptcha.mockResolvedValueOnce({ captcha_id: 'bad-image', question: 'hidden', image_data: 'data:image/svg+xml,<svg/>', beta_registration_enabled: false })
    const wrapper = mount(Register, { global: { plugins: [ElementPlus] } })
    await flushPromises()
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.find('.btn-register').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
  it('把纯空白邮箱当作未填，不阻断注册也不向 API 发空白串', async () => {
    const wrapper = await mountRegister('   ')

    expect(userStore.register).toHaveBeenCalledWith(expect.objectContaining({ email: undefined }))
    expect(wrapper.text()).not.toContain('请输入有效的邮箱地址')
    wrapper.unmount()
  })

  it('去除有效邮箱两端空格后再提交', async () => {
    const wrapper = await mountRegister('  tester@example.com  ')

    expect(userStore.register).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'tester@example.com' }),
    )
    wrapper.unmount()
  })

  it('保留 Element Plus 原生邮箱类型校验，并在校验前归一化空格', async () => {
    const wrapper = mount(Register, { global: { plugins: [ElementPlus] } })
    await flushPromises()
    const state = (wrapper.vm as unknown as { $: { setupState: Record<string, any> } }).$.setupState
    const emailRule = state.rules.email[0]

    expect(emailRule.type).toBe('email')
    expect(emailRule.transform('   ')).toBe('')
    expect(emailRule.transform('  tester@example.com  ')).toBe('tester@example.com')
    wrapper.unmount()
  })

  it('统一账号标签，不暴露供应商在线状态或伪造版本号', async () => {
    const wrapper = mount(Register, { global: { plugins: [ElementPlus] } })
    await flushPromises()
    expect(wrapper.text()).toContain('账号')
    expect(wrapper.text()).not.toContain('账号 / 学号')
    expect(wrapper.text()).not.toContain('DeepSeek V4 在线')
    expect(wrapper.text()).not.toContain('v1.0 · 2026')
    wrapper.unmount()
  })
})

describe('注册失败恢复', () => {
  it('服务端 400 后保留错误、输入和刷新线索，填写新验证码不会清除错误', async () => {
    userStore.register.mockRejectedValueOnce({ code: 40000, message: '该密码过于常见，请更换密码' })
    const wrapper = await mountRegister('tester@example.com')
    expect(wrapper.get('[role="alert"]').text()).toContain('该密码过于常见，请更换密码')
    expect(wrapper.get('[role="alert"]').text()).toContain('验证码已刷新，请重新填写')
    expect((wrapper.get('input[autocomplete="username"]').element as HTMLInputElement).value).toBe('tester26')
    expect((wrapper.findAll('input[autocomplete="new-password"]')[0].element as HTMLInputElement).value).toBe('correct horse battery staple')
    expect((wrapper.get('input[aria-label="验证码，不区分大小写"]').element as HTMLInputElement).value).toBe('')
    await wrapper.get('input[aria-label="验证码，不区分大小写"]').setValue('5')
    expect(wrapper.get('[role="alert"]').text()).toContain('该密码过于常见，请更换密码')
    wrapper.unmount()
  })
  it('失败后验证码刷新失败时保留原因并提示手动刷新，恢复后可重试', async () => {
    userStore.register.mockRejectedValueOnce({ code: 40002, message: '参数校验失败', next_action: '请检查输入后重新提交' })
    authApi.getCaptcha.mockRejectedValueOnce(new Error('unavailable'))
    const wrapper = mount(Register, { global: { plugins: [ElementPlus] } })
    await flushPromises()
    await wrapper.get('button[aria-label="刷新验证码"]').trigger('click'); await flushPromises()
    await wrapper.get('input[autocomplete="username"]').setValue('tester26')
    const passwords = wrapper.findAll('input[autocomplete="new-password"]')
    await passwords[0].setValue('correct horse battery staple'); await passwords[1].setValue('correct horse battery staple')
    await wrapper.get('input[aria-label="验证码，不区分大小写"]').setValue('4')
    authApi.getCaptcha.mockRejectedValueOnce(new Error('unavailable'))
    await wrapper.get('.btn-register').trigger('click'); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('参数校验失败')
    expect(wrapper.get('[role="alert"]').text()).toContain('请刷新验证码')
    expect(wrapper.get('.btn-register').attributes('disabled')).toBeDefined()
    await wrapper.get('button[aria-label="刷新验证码"]').trigger('click'); await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('验证码已刷新，请重新填写')
    expect(wrapper.get('[role="alert"]').text()).toContain('参数校验失败')
    wrapper.unmount()
  })
  it('网络异常不假定注册失败，可先登录确认', async () => {
    userStore.register.mockRejectedValueOnce(new Error('Network Error'))
    const wrapper = await mountRegister('tester@example.com')
    expect(wrapper.get('[role="alert"]').text()).toContain('登录确认')
    wrapper.unmount()
  })
  it('内测码在请求失败和验证码刷新后保留', async () => {
    authApi.getCaptcha.mockResolvedValue({ captcha_id: 'captcha-1', question: '', image_data: 'data:image/png;base64,aGVsbG8=', beta_registration_enabled: true })
    userStore.register.mockRejectedValueOnce({ code: 40000, message: '注册未通过' })
    const wrapper = mount(Register, { global: { plugins: [ElementPlus] } }); await flushPromises()
    await wrapper.get('input[autocomplete="username"]').setValue('tester26')
    const passwords = wrapper.findAll('input[autocomplete="new-password"]')
    await passwords[0].setValue('correct horse battery staple'); await passwords[1].setValue('correct horse battery staple')
    await wrapper.get('.beta-code-input input').setValue('PRISM-AAAAA-BBBBB-CCCCC-DDDDD')
    await wrapper.get('input[aria-label="验证码，不区分大小写"]').setValue('4')
    await wrapper.get('.btn-register').trigger('click'); await flushPromises()
    expect((wrapper.get('.beta-code-input input').element as HTMLInputElement).value).toBe('PRISM-AAAAA-BBBBB-CCCCC-DDDDD')
    expect(wrapper.get('[role="alert"]').text()).toContain('注册未通过')
    wrapper.unmount()
  })
})
it('填写新验证码成功提交后才清除错误并转到登录', async () => {
  userStore.register.mockRejectedValueOnce({ code: 40002, message: '参数校验失败' })
  const wrapper = await mountRegister('tester@example.com')
  expect(wrapper.get('[role="alert"]').text()).toContain('参数校验失败')
  await wrapper.get('input[aria-label="验证码，不区分大小写"]').setValue('5')
  await wrapper.get('.btn-register').trigger('click'); await flushPromises()
  expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  expect(router.replace).toHaveBeenCalledWith('/login')
  wrapper.unmount()
})
it('注册被拒后刷新仍在进行时显示等待并禁止再次提交', async () => {
  let resolveCaptcha!: (value: { captcha_id: string; question: string; image_data: string; beta_registration_enabled: boolean }) => void
  userStore.register.mockRejectedValueOnce({ code: 40000, message: '注册未通过' })
  authApi.getCaptcha.mockResolvedValueOnce({ captcha_id: 'one', question: '', image_data: 'data:image/png;base64,aGVsbG8=', beta_registration_enabled: false })
  authApi.getCaptcha.mockReturnValueOnce(new Promise(resolve => { resolveCaptcha = resolve }))
  const wrapper = await mountRegister('tester@example.com')
  expect(wrapper.get('[role="alert"]').text()).toContain('正在刷新验证码')
  expect(wrapper.get('.btn-register').attributes('disabled')).toBeDefined()
  resolveCaptcha({ captcha_id: 'two', question: '', image_data: 'data:image/png;base64,aGVsbG8=', beta_registration_enabled: false })
  await flushPromises()
  expect(wrapper.get('[role="alert"]').text()).toContain('验证码已刷新，请重新填写')
  wrapper.unmount()
})
it('密码显隐切换无障碍并保留登录与桌面端下载链接', async () => {
  const wrapper = mount(Register, { global: { plugins: [ElementPlus] } })
  await flushPromises()
  const toggles = wrapper.findAll('button.password-toggle-btn')
  expect(toggles).toHaveLength(2)
  expect(toggles[0].attributes('aria-label')).toBe('显示密码')
  await toggles[0].trigger('click')
  expect(toggles[0].attributes('aria-label')).toBe('隐藏密码')
  expect(toggles[0].attributes('aria-pressed')).toBe('true')
  expect(wrapper.get('a[href="/login"]').text()).toBe('登录')
  expect(wrapper.find('a[href="/download"]').exists()).toBe(true)
  wrapper.unmount()
})
