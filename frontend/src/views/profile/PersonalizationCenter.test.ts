import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import {
  ElAlert, ElButton, ElCard, ElDescriptions, ElDescriptionsItem, ElEmpty, ElForm,
  ElFormItem, ElInput, ElOption, ElSelect, ElSwitch,
} from 'element-plus'
import { reactive } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AxiosAdapter } from 'axios'
import type { UserProfile } from '@/api/profile'

const api = vi.hoisted(() => ({
  getProfile: vi.fn(),
  updateProfile: vi.fn(),
  relearnProfile: vi.fn(),
}))
const storedToken = vi.hoisted(() => ({ value: 'profile-first-fixture' }))
const messages = vi.hoisted(() => ({ success: vi.fn() }))
vi.mock('@/api/profile', () => api)
vi.mock('@/utils/token', () => ({ getToken: () => storedToken.value, clearToken: vi.fn() }))
vi.mock('@/router', () => ({ default: { replace: vi.fn() } }))
vi.mock('@/stores/user', () => ({ useUserStore: () => account }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: messages }))

import http from '@/api/http'
import PersonalizationCenter from './PersonalizationCenter.vue'

const account = reactive({ profile: { id: 701 } as { id: number } | null, token: 'profile-first-fixture' })
const wrappers: VueWrapper[] = []
const savedProfile: UserProfile = {
  user_id: 701,
  hobbies: '已保存的兴趣',
  goals: '已保存的目标',
  tech_stack: 'TypeScript',
  focus_areas: ['代码规范'],
  preferred_language: 'Python',
  experience_level: 'intermediate',
  auto_learn: true,
  derived_summary: '上次学习结果',
  derived_stats: { forum_posts: 1 },
  last_learned_at: '2026-11-18T00:00:00Z',
}
const learnedProfile: UserProfile = {
  ...savedProfile,
  derived_summary: '重新学习得到的统计',
  derived_stats: { forum_posts: 5 },
  last_learned_at: '2026-11-20T00:00:00Z',
}
const secondProfile: UserProfile = {
  ...savedProfile,
  user_id: 702,
  goals: '第二个账号的目标',
  derived_summary: '第二个账号的统计',
}

function render() {
  const wrapper = mount(PersonalizationCenter, {
    global: { components: {
      ElAlert, ElButton, ElCard, ElDescriptions, ElDescriptionsItem, ElEmpty, ElForm,
      ElFormItem, ElInput, ElOption, ElSelect, ElSwitch,
    } },
  })
  wrappers.push(wrapper)
  return wrapper
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function goals(wrapper: VueWrapper) {
  return wrapper.get<HTMLTextAreaElement>('textarea[placeholder^="如:成为"]')
}

function language(wrapper: VueWrapper) {
  return wrapper.get<HTMLInputElement>('input[placeholder="如:Python"]')
}

async function press(wrapper: VueWrapper, label: string) {
  const button = wrapper.findAll('button').find(candidate => candidate.text() === label)
  if (!button) throw new Error('找不到按钮 ' + label)
  await button.trigger('click')
  await flushPromises()
}

async function switchAccount(response: Promise<UserProfile> | UserProfile = secondProfile) {
  api.getProfile.mockReturnValueOnce(Promise.resolve(response))
  account.profile = null
  storedToken.value = 'profile-second-fixture'
  account.token = storedToken.value
  account.profile = { id: 702 }
  await flushPromises()
}

beforeEach(() => {
  Object.values(api).forEach(mock => mock.mockReset())
  messages.success.mockReset()
  account.profile = { id: 701 }
  storedToken.value = 'profile-first-fixture'
  account.token = storedToken.value
  api.getProfile.mockResolvedValue(savedProfile)
  api.updateProfile.mockImplementation(async payload => ({ ...savedProfile, ...payload }))
  api.relearnProfile.mockResolvedValue(learnedProfile)
})
afterEach(() => { wrappers.splice(0).forEach(wrapper => wrapper.unmount()) })

describe('个性化画像的偏好与学习结果', () => {
  it('重新学习只更新统计并保留尚未保存的显式偏好', async () => {
    const wrapper = render()
    await flushPromises()
    await goals(wrapper).setValue('正在编辑的新目标')
    await language(wrapper).setValue('Rust')
    const previousLearningTime = wrapper.get('.learned-at').text()

    await press(wrapper, '重新学习')

    expect(api.relearnProfile).toHaveBeenCalledExactlyOnceWith('profile-first-fixture')
    expect(api.updateProfile).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('重新学习得到的统计')
    expect(wrapper.text()).toContain('论坛发帖数')
    expect(wrapper.get('.stats').text()).toContain('5')
    expect(wrapper.get('.learned-at').text()).not.toBe(previousLearningTime)
    expect(goals(wrapper).element.value).toBe('正在编辑的新目标')
    expect(language(wrapper).element.value).toBe('Rust')

    await press(wrapper, '保存画像')
    expect(api.updateProfile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      goals: '正在编辑的新目标', preferred_language: 'Rust',
    }), 'profile-first-fixture')
  })

  it('重新学习失败时保留原统计和草稿，并允许重试', async () => {
    const wrapper = render()
    await flushPromises()
    await goals(wrapper).setValue('仍待保存的目标')
    api.relearnProfile.mockRejectedValueOnce(new Error('夹具读取失败'))

    await press(wrapper, '重新学习')

    expect(wrapper.get('[role="alert"]').text()).toContain('学习暂不可用')
    expect(wrapper.text()).toContain('上次学习结果')
    expect(goals(wrapper).element.value).toBe('仍待保存的目标')
    await press(wrapper, '重新学习')
    expect(wrapper.text()).toContain('重新学习得到的统计')
    expect(goals(wrapper).element.value).toBe('仍待保存的目标')
    expect(api.updateProfile).not.toHaveBeenCalled()
  })

  it('浏览器凭据已切换而会话显示尚未同步时，草稿不会被提交', async () => {
    const wrapper = render()
    await flushPromises()
    await goals(wrapper).setValue('尚未保存的目标')
    storedToken.value = 'profile-other-fixture'

    await press(wrapper, '保存画像')
    await press(wrapper, '重新学习')

    expect(api.updateProfile).not.toHaveBeenCalled()
    expect(api.relearnProfile).not.toHaveBeenCalled()
    expect(goals(wrapper).element.value).toBe('尚未保存的目标')
  })

  it('切换账号后忽略原账号迟到的读取结果', async () => {
    const oldRead = deferred<UserProfile>()
    api.getProfile.mockReturnValueOnce(oldRead.promise)
    const wrapper = render()
    expect(api.getProfile).toHaveBeenCalledTimes(1)
    await switchAccount()
    expect(api.getProfile).toHaveBeenCalledTimes(2)

    oldRead.resolve(savedProfile)
    await flushPromises()

    expect(goals(wrapper).element.value).toBe('第二个账号的目标')
    expect(wrapper.text()).toContain('第二个账号的统计')
    expect(wrapper.text()).not.toContain('上次学习结果')
  })

  it.each(['重新学习', '保存画像'] as const)('%s 的旧回执不会切换新账号的草稿或发出成功提示', async (action) => {
    const operation = action === '重新学习' ? api.relearnProfile : api.updateProfile
    const oldAction = deferred<UserProfile>()
    operation.mockReturnValueOnce(oldAction.promise)
    const wrapper = render()
    await flushPromises()
    await goals(wrapper).setValue('第一个账号的草稿')
    await press(wrapper, action)
    expect(operation).toHaveBeenCalledTimes(1)

    const nextRead = deferred<UserProfile>()
    await switchAccount(nextRead.promise)
    expect(goals(wrapper).element.value).toBe('')
    expect(wrapper.text()).not.toContain('上次学习结果')
    nextRead.resolve(secondProfile)
    await flushPromises()
    await goals(wrapper).setValue('第二个账号的新草稿')

    oldAction.resolve(learnedProfile)
    await flushPromises()

    expect(goals(wrapper).element.value).toBe('第二个账号的新草稿')
    expect(wrapper.text()).toContain('第二个账号的统计')
    expect(wrapper.text()).not.toContain('重新学习得到的统计')
    expect(messages.success).not.toHaveBeenCalled()
  })

  it('切换账号后忽略旧请求失败，第二个账号仍可继续编辑', async () => {
    const oldLearning = deferred<UserProfile>()
    api.relearnProfile.mockReturnValueOnce(oldLearning.promise)
    const wrapper = render()
    await flushPromises()
    await press(wrapper, '重新学习')
    await switchAccount()
    await goals(wrapper).setValue('第二个账号正在编辑')

    oldLearning.reject(new Error('旧账号的学习请求失败'))
    await flushPromises()

    expect(goals(wrapper).element.value).toBe('第二个账号正在编辑')
    expect(wrapper.text()).not.toContain('学习暂不可用')
    expect(wrapper.text()).toContain('第二个账号的统计')
    expect(messages.success).not.toHaveBeenCalled()
  })

  it.each(['重新学习', '保存画像'] as const)('离开页面后 %s 的迟到回执不会发出成功提示', async (action) => {
    const operation = action === '重新学习' ? api.relearnProfile : api.updateProfile
    const oldAction = deferred<UserProfile>()
    operation.mockReturnValueOnce(oldAction.promise)
    const wrapper = render()
    await flushPromises()
    await goals(wrapper).setValue('原页面的目标')
    await press(wrapper, action)
    expect(operation).toHaveBeenCalledTimes(1)
    wrappers.pop()
    wrapper.unmount()

    oldAction.resolve(learnedProfile)
    await flushPromises()

    expect(messages.success).not.toHaveBeenCalled()
  })
})

describe('画像 API 会话快照', () => {
  it.each(['get', 'put', 'post'] as const)('%s 的过期快照在 Axios 发送之前取消', async (method) => {
    const profileApi = await vi.importActual<typeof import('@/api/profile')>('@/api/profile')
    const originalAdapter = http.defaults.adapter
    const adapter = vi.fn<AxiosAdapter>(async config => ({
      data: { code: 0, message: 'ok', data: savedProfile },
      status: 200,
      statusText: 'OK',
      headers: {},
      config,
    }))
    http.defaults.adapter = adapter
    const request = (token?: string) => {
      if (method === 'get') return profileApi.getProfile(token)
      if (method === 'put') return profileApi.updateProfile({ goals: '合成目标' }, token)
      return profileApi.relearnProfile(token)
    }

    try {
      const pending = request('profile-first-fixture')
      expect(adapter).not.toHaveBeenCalled()
      storedToken.value = 'profile-other-fixture'
      await expect(pending).rejects.toMatchObject({ code: 'ERR_CANCELED' })
      expect(adapter).not.toHaveBeenCalled()

      await expect(request()).resolves.toEqual(savedProfile)
      expect(adapter).toHaveBeenCalledTimes(1)
      expect(adapter.mock.calls[0]?.[0].headers.get('Authorization')).toBe('Bearer profile-other-fixture')
    } finally {
      http.defaults.adapter = originalAdapter
    }
  })
})
