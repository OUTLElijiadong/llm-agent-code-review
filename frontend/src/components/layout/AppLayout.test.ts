import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import source from './AppLayout.vue?raw'
import AppLayout from './AppLayout.vue'

vi.mock('@/stores/user', () => ({ useUserStore: () => ({ isAdmin: () => false }) }))
vi.mock('vue-router', async (importOriginal) => ({
  ...await importOriginal<typeof import('vue-router')>(),
  useRoute: () => ({ path: '/dashboard' }),
}))

const styles = source.split('<style scoped lang="scss">')[1].split('</style>')[0]
const themeSource = readFileSync(resolve(process.cwd(), 'src/assets/styles/variables.scss'), 'utf8')

describe('全站工作台背景', () => {
  it('用户工作台使用共享主题背景，报告打印继续使用白底', () => {
    const shell = styles.match(/\.app-layout\s*\{([^}]+)\}/)?.[1] ?? ''
    const print = styles.split('@media print')[1] ?? ''
    expect(shell).toContain('background: var(--workspace-backdrop)')
    expect(print).toContain('background: #fff')
  })

  it('暗色主题使用低强度主题色光晕', () => {
    expect(themeSource).toMatch(/html\.dark[\s\S]*?--workspace-backdrop:/)
    expect(themeSource).toMatch(/html\.dark[\s\S]*?var\(--el-color-primary\) 14%/)
  })
})

describe('用户布局底部操作区避让小菱入口', () => {
  it('主滚动区为60px入口、24px底距和16px间隔保留空间，并包含设备安全区', () => {
    const main = styles.match(/\.app-layout-main\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(main).toContain('--assistant-action-clearance: calc(100px + env(safe-area-inset-bottom, 0px))')
    expect(main).toContain('padding-bottom: max(var(--layout-main-padding), var(--assistant-action-clearance))')
    expect(main).toContain('scroll-padding-bottom: var(--assistant-action-clearance)')
    expect(main).toContain('overflow-y: auto')
  })

  it('宽内容在全局主滚动区可横向访问，不会被主布局静默裁切', () => {
    const main = styles.match(/\.app-layout-main\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(main).toContain('overflow-x: auto')
    expect(main).not.toContain('overflow-x: hidden')
  })

  it.each([768, 420])('宽度不超过%dpx时只缩横向间距，不覆盖底部安全区', (width) => {
    const media = styles.split(`@media (max-width: ${width}px)`)[1]?.split('@media')[0] ?? ''
    const main = media.match(/\.app-layout-main\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(main).toContain('padding-inline:')
    expect(main).not.toMatch(/(?:^|;)\s*padding(?:-bottom)?\s*:/)
  })
})

describe('移动端导航抽屉', () => {
  it('默认收起，打开时提供可访问遮罩并可点击关闭', async () => {
    const wrapper = mount(AppLayout, {
      global: {
        stubs: {
          AppSidebar: defineComponent({
            props: ['mobileOpen'],
            template: '<aside :data-open="mobileOpen" />',
          }),
          AppHeader: defineComponent({
            emits: ['toggle-sidebar'],
            template: '<button class="open-sidebar" @click="$emit(\'toggle-sidebar\')" />',
          }),
          RouterView: true,
          ProactivePageGuide: true,
          XiaolingGreeter: true,
        },
      },
    })

    expect(wrapper.get('aside').attributes('data-open')).toBe('false')
    expect(wrapper.find('.sidebar-mask').exists()).toBe(false)
    await wrapper.get('.open-sidebar').trigger('click')
    const mask = wrapper.get('.sidebar-mask')
    expect(mask.element.tagName).toBe('BUTTON')
    expect(mask.attributes('aria-label')).toBe('关闭导航菜单')
    await mask.trigger('click')
    expect(wrapper.get('aside').attributes('data-open')).toBe('false')
    wrapper.unmount()
  })

  it('打开后按 Esc 关闭', async () => {
    const wrapper = mount(AppLayout, {
      global: {
        stubs: {
          AppSidebar: defineComponent({
            props: ['mobileOpen'],
            template: '<aside :data-open="mobileOpen" />',
          }),
          AppHeader: defineComponent({
            emits: ['toggle-sidebar'],
            template: '<button class="open-sidebar" @click="$emit(\'toggle-sidebar\')" />',
          }),
          RouterView: true,
          ProactivePageGuide: true,
          XiaolingGreeter: true,
        },
      },
    })

    await wrapper.get('.open-sidebar').trigger('click')
    expect(wrapper.get('aside').attributes('data-open')).toBe('true')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await wrapper.vm.$nextTick()
    expect(wrapper.get('aside').attributes('data-open')).toBe('false')
    wrapper.unmount()
  })
})
