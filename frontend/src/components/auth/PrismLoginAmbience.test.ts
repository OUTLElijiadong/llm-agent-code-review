import { mount } from "@vue/test-utils"
import { afterEach, describe, expect, it, vi } from "vitest"
import PrismLoginAmbience from "./PrismLoginAmbience.vue"

describe("PrismLoginAmbience", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("渲染 24 颗外围渐散短粒子，避开中央 32%~68% 表单安全区", () => {
    const wrapper = mount(PrismLoginAmbience)
    const particles = wrapper.findAll(".login-particle")
    expect(particles.length).toBe(24)

    for (const p of particles) {
      const style = p.attributes("style") || ""
      const topMatch = style.match(/--p-top:\s*([\d.]+)%/)
      const leftMatch = style.match(/--p-left:\s*([\d.]+)%/)
      expect(topMatch).not.toBeNull()
      expect(leftMatch).not.toBeNull()
      const top = Number(topMatch![1])
      const left = Number(leftMatch![1])
      const inCenterFormZone = top >= 36 && top <= 60 && left >= 30 && left <= 70
      expect(inCenterFormZone).toBe(false)
    }
    wrapper.unmount()
  })

  it("页面切到后台 (visibilityState=hidden) 时暂停动画并清理指针偏移", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible")

    const wrapper = mount(PrismLoginAmbience, { attachTo: document.body })
    const root = wrapper.find(".login-ambience")
    expect(root.classes()).not.toContain("is-paused")

    ;(root.element as HTMLElement).style.setProperty("--login-light-x", "20px")
    visibility.mockReturnValue("hidden")
    document.dispatchEvent(new Event("visibilitychange"))
    await wrapper.vm.$nextTick()

    expect(root.classes()).toContain("is-paused")
    expect((root.element as HTMLElement).style.getPropertyValue("--login-light-x")).toBe("")
    wrapper.unmount()
  })
})
