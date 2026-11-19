import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import ProfileCenter from './ProfileCenter.vue'
import { useUserStore } from '@/stores/user'
import { setToken } from '@/utils/token'

const { setBuiltinAvatar, uploadAvatarImage, clearAvatar } = vi.hoisted(() => ({
  setBuiltinAvatar: vi.fn(),
  uploadAvatarImage: vi.fn(),
  clearAvatar: vi.fn(),
}))
vi.mock('@/api/avatar', () => ({ setBuiltinAvatar, uploadAvatarImage, clearAvatar }))
vi.mock('@/components/common/UserAvatar.vue', () => ({ default: { template: '<span />' } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), error: vi.fn() } }))

const DialogStub = defineComponent({
  props: { modelValue: Boolean },
  emits: ['update:modelValue', 'closed'],
  template: '<div v-if="modelValue" class="avatar-dialog"><slot /><slot name="footer" /></div>',
})

async function mountProfile() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
  const wrapper = mount(ProfileCenter, {
    global: {
      plugins: [router],
      stubs: { PrismOptionsDialog: DialogStub, 'el-card': { template: '<section><slot /></section>' }, 'el-button': { template: '<button><slot /></button>' }, 'el-descriptions': true, 'el-descriptions-item': true, 'el-tag': true },
    },
  })
  await router.isReady()
  return wrapper
}

describe('个人中心头像浮层', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    setToken('token-1')
    const user = useUserStore()
    user.token = 'token-1'
    user.profile = { id: 1, username: 'li', nickname: '', email: '', role: 'user', status: 1, avatar: 'builtin:fox' } as never
    setBuiltinAvatar.mockReset()
    uploadAvatarImage.mockReset()
    clearAvatar.mockReset()
  })

  it('用实际令牌保存内置头像后关闭', async () => {
    setBuiltinAvatar.mockResolvedValueOnce({ avatar: 'builtin:cat' })
    const wrapper = await mountProfile()
    const opener = wrapper.get('button[aria-haspopup="dialog"]')
    const focus = vi.spyOn(opener.element as HTMLButtonElement, 'focus')
    await opener.trigger('click')
    await flushPromises()
    await wrapper.get('.avatar-dialog .builtin-item').trigger('click')
    await flushPromises()
    expect(setBuiltinAvatar).toHaveBeenCalledWith('cat', 'token-1')
    expect(wrapper.find('.avatar-dialog').exists()).toBe(false)
    wrapper.getComponent(DialogStub).vm.$emit('closed')
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    wrapper.unmount()
  })

  it('浮层内失败可重试，关闭后不再提交旧选择', async () => {
    setBuiltinAvatar.mockRejectedValueOnce(new Error('failed')).mockResolvedValueOnce({ avatar: 'builtin:cat' })
    const wrapper = await mountProfile()
    const open = wrapper.findAll('button').find(item => item.text() === '更换头像')!
    await open.trigger('click')
    await wrapper.get('.avatar-dialog .builtin-item').trigger('click')
    await flushPromises()
    expect(wrapper.get('.avatar-dialog [role="alert"]').text()).toContain('头像更新失败')
    await wrapper.get('.avatar-dialog .avatar-retry').trigger('click')
    await flushPromises()
    expect(setBuiltinAvatar).toHaveBeenNthCalledWith(2, 'cat', 'token-1')
    setBuiltinAvatar.mockRejectedValueOnce(new Error('failed again'))
    await open.trigger('click')
    await wrapper.get('.avatar-dialog .builtin-item').trigger('click')
    await flushPromises()
    await wrapper.get('.avatar-dialog').findAll('button').find(item => item.text() === '取消')!.trigger('click')
    expect(wrapper.find('.avatar-retry').exists()).toBe(false)
    wrapper.unmount()
  })

  it('浮层通过关闭按钮或 Escape 请求关闭后不保留失败的重试动作', async () => {
    setBuiltinAvatar.mockRejectedValueOnce(new Error('failed'))
    const wrapper = await mountProfile()
    try {
      await wrapper.get('button[aria-haspopup="dialog"]').trigger('click')
      await wrapper.get('.avatar-dialog .builtin-item').trigger('click')
      await flushPromises()
      expect(wrapper.get('.avatar-dialog .avatar-retry').text()).toBe('重试')
      wrapper.getComponent(DialogStub).vm.$emit('update:modelValue', false)
      await flushPromises()
      expect(wrapper.find('.avatar-retry').exists()).toBe(false)
      expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    } finally { wrapper.unmount() }
  })

  it('账号变化后丢弃迟到结果，非法文件不重试旧选择', async () => {
    let resolveOld!: (value: { avatar: string }) => void
    setBuiltinAvatar.mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve }))
    const wrapper = await mountProfile()
    await wrapper.findAll('button').find(item => item.text() === '更换头像')!.trigger('click')
    await wrapper.get('.avatar-dialog .builtin-item').trigger('click')
    useUserStore().token = 'token-2'
    setToken('token-2')
    await flushPromises()
    resolveOld({ avatar: 'builtin:cat' })
    await flushPromises()
    expect(useUserStore().profile?.avatar).toBe('builtin:fox')
    const input = wrapper.get('input[type="file"]')
    const file = new File([new Uint8Array(512 * 1024 + 1)], 'large.png', { type: 'image/png' })
    Object.defineProperty(input.element, 'files', { value: [file] })
    await input.trigger('change')
    expect(uploadAvatarImage).not.toHaveBeenCalled()
    expect(wrapper.find('.avatar-retry').exists()).toBe(false)
    wrapper.unmount()
  })
})
