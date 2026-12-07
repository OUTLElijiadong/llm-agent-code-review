import { mount } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { describe, expect, it } from 'vitest'
import ShortcutsModal from './ShortcutsModal.vue'
import NetworkStatusBanner from './NetworkStatusBanner.vue'

describe('ShortcutsModal & NetworkStatusBanner', () => {
  it('opens ShortcutsModal on custom event and lists keyboard workflows', async () => {
    const wrapper = mount(ShortcutsModal, {
      attachTo: document.body,
      global: { plugins: [ElementPlus] },
    })
    window.dispatchEvent(new Event('prism:open-shortcuts'))
    await wrapper.vm.$nextTick()
    expect(document.body.textContent).toContain('快捷键速查')
    expect(document.body.textContent).toContain('J / K')
    wrapper.unmount()
  })

  it('toggles NetworkStatusBanner on offline and online events', async () => {
    const wrapper = mount(NetworkStatusBanner, {
      global: { plugins: [ElementPlus] },
    })
    window.dispatchEvent(new Event('offline'))
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('网络连接已断开')
    window.dispatchEvent(new Event('online'))
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).not.toContain('网络连接已断开')
    wrapper.unmount()
  })
})
