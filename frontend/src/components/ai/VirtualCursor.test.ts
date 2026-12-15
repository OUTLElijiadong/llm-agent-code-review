import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRouter, createWebHistory } from 'vue-router'

import { requestXiaolingNavigation } from '@/utils/xiaolingNavigation'
import { performLocalNavigation } from '@/utils/agentLocalNavigation'
import VirtualCursor from './VirtualCursor.vue'
import { useAgentActivityStore } from '@/stores/agentActivity'

describe('VirtualCursor real navigation click', () => {
  let wrapper: ReturnType<typeof mount> | null = null
  let target: HTMLButtonElement | null = null

  beforeEach(() => {
    vi.useFakeTimers()
    setActivePinia(createPinia())
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      callback(0)
      return 1
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => undefined)
  })

  afterEach(() => {
    wrapper?.unmount()
    target?.remove()
    wrapper = null
    target = null
    window.history.replaceState({}, '', '/')
  })

  it('切离会话后取消旧目标尚未触发的导航，同时保留后台活动提示', async () => {
    const navigate = vi.fn()
    target = document.createElement('button')
    target.dataset.route = '/reports'
    target.getBoundingClientRect = () => ({ left: 20, top: 30, right: 140, bottom: 70, width: 120, height: 40 } as DOMRect)
    target.addEventListener('click', navigate)
    document.body.appendChild(target)
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })
    const store = useAgentActivityStore()
    store.begin('旧会话任务', 'old-call', '/reports', 'user', 'old-stream', 'old-session')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(700)
    store.suppressSessionTargets('user', 'old-session')
    await flushPromises()
    await vi.advanceTimersByTimeAsync(2000)
    expect(navigate).not.toHaveBeenCalled()
    expect(store.isActing).toBe(true)
    expect(store.current?.targetHint).toBeUndefined()
  })

  it.each(['success', 'redirect', 'account'] as const)('本地导航真实菜单回执：%s，仅真实到达且账号有效才结算成功', async outcome => {
    const history = createWebHistory()
    const router = createRouter({ history, routes: [
      { path: '/', component: {} }, { path: '/audit', component: {} }, { path: '/403', component: {} },
    ] })
    await router.push('/')
    if (outcome === 'redirect') router.beforeEach(to => to.path === '/audit' ? '/403' : true)
    let accountCurrent = true
    const push = vi.spyOn(router, 'push')
    const settled = vi.fn()
    target = document.createElement('button')
    target.dataset.route = '/audit'
    target.getBoundingClientRect = () => ({ left: 20, top: 30, right: 140, bottom: 70, width: 120, height: 40 } as DOMRect)
    target.addEventListener('click', () => { void router.push('/audit') })
    document.body.appendChild(target)
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })
    try {
      const navigation = performLocalNavigation(router, '/audit', '操作审计', () => accountCurrent, settled)
      await flushPromises()
      if (outcome === 'account') accountCurrent = false
      await vi.advanceTimersByTimeAsync(4000)
      await flushPromises()
      expect(settled).toHaveBeenCalledExactlyOnceWith(outcome === 'success' ? 'completed' : 'failed', expect.any(String))
      expect(router.currentRoute.value.path).toBe(outcome === 'success' ? '/audit' : outcome === 'redirect' ? '/403' : '/')
      expect(push).toHaveBeenCalledTimes(outcome === 'account' ? 0 : 1)
      await navigation
    } finally { history.destroy() }
  })

  it.each([
    ['clear', false], ['replace', false], ['unmount', false],
    ['clear', true], ['replace', true], ['unmount', true],
  ] as const)('本地导航中断：%s，已点击=%s，旧请求必须结算且不能补点', async (interruption, clicked) => {
    const history = createWebHistory()
    const router = createRouter({ history, routes: [
      { path: '/', component: {} }, { path: '/audit', component: {} }, { path: '/reports', component: {} },
    ] })
    await router.push('/')
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    router.beforeEach(to => to.path === '/audit' ? gate : undefined)
    const push = vi.spyOn(router, 'push')
    const settled = vi.fn(), replacementSettled = vi.fn()
    target = document.createElement('button')
    target.dataset.route = '/audit'
    target.getBoundingClientRect = () => ({ left: 20, top: 30, right: 140, bottom: 70, width: 120, height: 40 } as DOMRect)
    target.addEventListener('click', () => { void router.push('/audit') })
    document.body.appendChild(target)
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })
    try {
      const navigation = performLocalNavigation(router, '/audit', '操作审计', () => true, settled)
      await flushPromises()
      if (clicked) await vi.advanceTimersByTimeAsync(1400)
      expect(push).toHaveBeenCalledTimes(clicked ? 1 : 0)
      let replacement: Promise<void> | undefined
      if (interruption === 'clear') useAgentActivityStore().clear()
      else if (interruption === 'unmount') { wrapper.unmount(); wrapper = null }
      else replacement = performLocalNavigation(router, '/reports', '审查报告', () => true, replacementSettled)
      await flushPromises()
      expect(settled).toHaveBeenCalledExactlyOnceWith('failed', expect.any(String))
      await navigation
      // 已发出的路由允许自行结束；中断不得补发旧跳转，也不得再次回写成功。
      release()
      await vi.advanceTimersByTimeAsync(4000)
      await flushPromises()
      expect(settled).toHaveBeenCalledTimes(1)
      expect(push).toHaveBeenCalledTimes(Number(clicked) + Number(interruption === 'replace'))
      if (replacement) {
        expect(replacementSettled).toHaveBeenCalledExactlyOnceWith('completed', expect.any(String))
        expect(router.currentRoute.value.path).toBe('/reports')
        await replacement
      }
    } finally { release(); history.destroy() }
  })

  it.each([
    ['/enterprise?section=announcement', true],
    ['/enterprise?section=announcement', false],
    ['/enterprise?enterprise_id=10', true],
    ['/enterprise?enterprise_id=10', false],
  ] as const)('企业导航草稿确认可超过动画期限（%s，继续=%s），只结算一次', async (destination, accept) => {
    const history = createWebHistory()
    const router = createRouter({ history, routes: [
      { path: '/', component: {} }, { path: '/enterprise', component: {} },
    ] })
    await router.push('/')
    let finishGuard!: (result: boolean) => void
    router.beforeEach(to => to.path === '/enterprise' ? new Promise<boolean>(resolve => { finishGuard = resolve }) : true)
    const settled = vi.fn()
    const push = vi.spyOn(router, 'push')
    const page = document.createElement('main')
    page.dataset.xiaolingPage = '/enterprise'
    page.dataset.xiaolingEnterprises = ''
    document.body.append(page)
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })
    try {
      requestXiaolingNavigation(destination, '企业公告', () => router.push(destination), null, { onSettled: settled })
      await flushPromises()
      await vi.advanceTimersByTimeAsync(5500)
      expect(push).toHaveBeenCalledExactlyOnceWith(destination)
      expect(settled).not.toHaveBeenCalled()
      expect(router.currentRoute.value.path).toBe('/')

      finishGuard(accept)
      await flushPromises()
      if (accept) {
        expect(settled).not.toHaveBeenCalled()
        page.dataset.xiaolingEnterprise = '10'
        page.dataset.xiaolingSection = 'announcement'
        await vi.advanceTimersByTimeAsync(100)
      }
      expect(settled).toHaveBeenCalledExactlyOnceWith(accept)
      expect(push).toHaveBeenCalledTimes(1)
    } finally {
      finishGuard?.(false)
      page.remove()
      history.destroy()
    }
  })

  it('moves to a visible route button and triggers its real click', async () => {
    const navigate = vi.fn()
    target = document.createElement('button')
    target.dataset.route = '/reports'
    target.textContent = '审查报告'
    target.getBoundingClientRect = () => ({
      x: 20, y: 30, left: 20, top: 30, right: 140, bottom: 70,
      width: 120, height: 40, toJSON: () => ({}),
    })
    target.addEventListener('click', () => {
      navigate()
      window.history.pushState({}, '', '/reports')
    })
    document.body.appendChild(target)
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })

    requestXiaolingNavigation('/reports', '审查报告', vi.fn())
    await flushPromises()
    vi.advanceTimersByTime(1360)
    await flushPromises()

    expect(navigate).toHaveBeenCalledOnce()
    expect(wrapper.find('.virtual-cursor-click-label').text()).toBe('已打开')
    expect(wrapper.find('.virtual-cursor').exists()).toBe(true)
  })

  it('does not guess an unrelated create button when the tool has no authorized page target', async () => {
    const main = document.createElement('main')
    const unrelated = document.createElement('button')
    unrelated.textContent = '创建项目'
    unrelated.getBoundingClientRect = () => ({
      x: 20, y: 30, left: 20, top: 30, right: 140, bottom: 70,
      width: 120, height: 40, toJSON: () => ({}),
    })
    main.appendChild(unrelated)
    document.body.appendChild(main)
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })
    useAgentActivityStore().begin('小菱正在回复反馈', 'unknown-target')
    await flushPromises()
    vi.advanceTimersByTime(1400)
    await flushPromises()
    expect(unrelated.classList.contains('xl-vcursor-target')).toBe(false)
    expect(wrapper.find('.virtual-cursor').exists()).toBe(false)
    main.remove()
  })

  it('does not point to or activate a route hidden behind a modal', async () => {
    target = document.createElement('button')
    target.dataset.route = '/reports'
    target.getBoundingClientRect = () => ({ left: 20, top: 30, right: 140, bottom: 70, width: 120, height: 40 } as DOMRect)
    const clicked = vi.fn()
    target.addEventListener('click', clicked)
    document.body.appendChild(target)
    const modal = document.createElement('div')
    document.body.appendChild(modal)
    const original = document.elementFromPoint
    document.elementFromPoint = vi.fn(() => modal)
    try {
      wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })
      requestXiaolingNavigation('/reports', '审查报告', vi.fn())
      await flushPromises()
      vi.advanceTimersByTime(1400)
      await flushPromises()
      expect(clicked).not.toHaveBeenCalled()
      expect(wrapper.find('.virtual-cursor-layer').exists()).toBe(false)
    } finally {
      document.elementFromPoint = original
      modal.remove()
    }
  })

  it('still executes the authorized navigation when the route button is covered', async () => {
    target = document.createElement('button')
    target.dataset.route = '/reports'
    target.getBoundingClientRect = () => ({ left: 20, top: 30, right: 140, bottom: 70, width: 120, height: 40 } as DOMRect)
    document.body.appendChild(target)
    const modal = document.createElement('div')
    document.body.appendChild(modal)
    const original = document.elementFromPoint
    document.elementFromPoint = vi.fn(() => modal)
    const execute = vi.fn()
    try {
      wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })
      requestXiaolingNavigation('/reports', '审查报告', execute)
      await flushPromises()
      vi.advanceTimersByTime(1400)
      await flushPromises()
      expect(execute).toHaveBeenCalledOnce()
    } finally {
      document.elementFromPoint = original
      modal.remove()
    }
  })

  it('treats a redirected legacy route as a successful navigation', async () => {
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })
    const execute = vi.fn(() => {
      window.history.pushState({}, '', '/admin/governance?section=agents')
    })
    requestXiaolingNavigation('/admin/agents', 'Agent 管理', execute)
    await flushPromises()
    vi.advanceTimersByTime(1400)
    await flushPromises()
    vi.advanceTimersByTime(100)
    await flushPromises()
    expect(execute).toHaveBeenCalledOnce()
    expect(wrapper.find('.virtual-cursor-click-label').text()).toBe('已打开')
  })

  it('executes a pending navigation once when the activity is cleared before the click', async () => {
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })
    const execute = vi.fn()
    requestXiaolingNavigation('/reviews/7', '审查详情', execute)
    await flushPromises()
    useAgentActivityStore().clear()
    await flushPromises()
    vi.advanceTimersByTime(5000)
    await flushPromises()
    expect(execute).toHaveBeenCalledOnce()
  })

  it('visualizes the exact browser bridge element without clicking it again', async () => {
    target = document.createElement('button')
    target.getBoundingClientRect = () => ({ left: 20, top: 30, right: 140, bottom: 70, width: 120, height: 40 } as DOMRect)
    const clicked = vi.fn()
    target.addEventListener('click', clicked)
    document.body.appendChild(target)
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })
    window.dispatchEvent(new CustomEvent('prism:site-browser-target', { detail: { element: target, action: 'click', label: '论坛发表' } }))
    await flushPromises()
    vi.advanceTimersByTime(800)
    await flushPromises()
    expect(target.classList.contains('xl-vcursor-target')).toBe(true)
    expect(wrapper.find('.virtual-cursor').exists()).toBe(true)
    expect(clicked).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000)
    await flushPromises()
    expect(wrapper.find('.virtual-cursor').exists()).toBe(false)
  })

  it('uses the authorized callback once when no page navigation element exists', async () => {
    const navigate = vi.fn()
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })

    requestXiaolingNavigation('/reviews/42', '审查详情', () => {
      navigate()
      window.history.pushState({}, '', '/reviews/42')
    })
    await flushPromises()
    vi.advanceTimersByTime(1400)
    await flushPromises()

    expect(navigate).toHaveBeenCalledOnce()
  })

  it('skips a hidden matching route button and clicks the visible one', async () => {
    const hidden = document.createElement('button')
    hidden.dataset.route = '/reports'
    hidden.style.display = 'none'
    const hiddenClick = vi.fn()
    hidden.addEventListener('click', hiddenClick)
    document.body.appendChild(hidden)

    const visibleClick = vi.fn()
    target = document.createElement('button')
    target.dataset.route = '/reports'
    target.getBoundingClientRect = () => ({
      x: 30, y: 40, left: 30, top: 40, right: 150, bottom: 80,
      width: 120, height: 40, toJSON: () => ({}),
    })
    target.addEventListener('click', () => {
      visibleClick()
      window.history.pushState({}, '', '/reports')
    })
    document.body.appendChild(target)
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })

    requestXiaolingNavigation('/reports', '审查报告', vi.fn())
    await flushPromises()
    vi.advanceTimersByTime(1400)
    await flushPromises()

    expect(hiddenClick).not.toHaveBeenCalled()
    expect(visibleClick).toHaveBeenCalledOnce()
    hidden.remove()
  })

  it('shows a failure state when the authorized navigation callback rejects', async () => {
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })

    requestXiaolingNavigation('/reviews/42', '审查详情', async () => {
      throw new Error('navigation failed')
    })
    await flushPromises()
    vi.advanceTimersByTime(1400)
    await flushPromises()

    expect(wrapper.find('.virtual-cursor-click-label').text()).toBe('跳转失败')
  })

  it('scrolls an offscreen route button into view before the visible click', async () => {
    const navigate = vi.fn()
    let scrolled = false
    target = document.createElement('button')
    target.dataset.route = '/admin/audit'
    target.textContent = '系统操作审计'
    target.scrollIntoView = vi.fn(() => {
      scrolled = true
    })
    target.getBoundingClientRect = () => ({
      x: 20,
      y: scrolled ? 120 : window.innerHeight + 80,
      left: 20,
      top: scrolled ? 120 : window.innerHeight + 80,
      right: 180,
      bottom: scrolled ? 160 : window.innerHeight + 120,
      width: 160,
      height: 40,
      toJSON: () => ({}),
    })
    target.addEventListener('click', navigate)
    document.body.appendChild(target)
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })

    requestXiaolingNavigation('/admin/audit', '系统操作审计', vi.fn())
    await flushPromises()
    vi.advanceTimersByTime(1400)
    await flushPromises()

    expect(target.scrollIntoView).toHaveBeenCalledWith({
      behavior: 'auto',
      block: 'center',
      inline: 'nearest',
    })
    expect(navigate).toHaveBeenCalledOnce()
  })

  it('uses the clicked Agent link for same-page query navigation instead of an unrelated primary action', async () => {
    window.history.replaceState({}, '', '/reviews?tab=all')
    const navigate = vi.fn()
    const main = document.createElement('main')
    const unrelated = document.createElement('button')
    unrelated.textContent = '创建任务'
    main.appendChild(unrelated)
    document.body.appendChild(main)
    target = document.createElement('button')
    target.textContent = '我的审查'
    target.getBoundingClientRect = () => ({
      x: 30, y: 40, left: 30, top: 40, right: 150, bottom: 80,
      width: 120, height: 40, toJSON: () => ({}),
    })
    document.body.appendChild(target)
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })

    requestXiaolingNavigation('/reviews?tab=mine#latest', '我的审查', navigate, target)
    await flushPromises()
    vi.advanceTimersByTime(800)
    await flushPromises()

    expect(target.classList.contains('xl-vcursor-target')).toBe(true)
    expect(unrelated.classList.contains('xl-vcursor-target')).toBe(false)
    vi.advanceTimersByTime(700)
    await flushPromises()
    expect(navigate).toHaveBeenCalledOnce()
    main.remove()
  })

  it('executes navigation immediately without cursor animation when explicit silent mode is stored', async () => {
    window.localStorage.setItem('prism:butler:prefs', JSON.stringify({ cursor_mode: 'silent' }))
    const navigate = vi.fn()
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })

    requestXiaolingNavigation('/reviews', '审查任务', navigate)
    await flushPromises()

    expect(navigate).toHaveBeenCalledOnce()
    expect(wrapper.find('.virtual-cursor-layer').exists()).toBe(false)
  })

  it('dismisses the visible cursor layer when pressing Escape', async () => {
    const navigate = vi.fn()
    target = document.createElement('button')
    target.dataset.route = '/projects'
    target.textContent = '我的项目'
    target.getBoundingClientRect = () => ({
      x: 40, y: 60, left: 40, top: 60, right: 160, bottom: 100,
      width: 120, height: 40, toJSON: () => ({}),
    })
    document.body.appendChild(target)
    wrapper = mount(VirtualCursor, { global: { stubs: { Transition: false } } })

    requestXiaolingNavigation('/projects', '我的项目', navigate, target)
    await flushPromises()
    expect(wrapper.find('.virtual-cursor-layer').exists()).toBe(true)

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    expect(wrapper.find('.virtual-cursor-layer').exists()).toBe(false)
  })
})
