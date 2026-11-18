import { createApp } from 'vue'
import { describe, expect, it } from 'vitest'
import { registerElementPlus } from './elementPlus'

describe('管理员常用 Element Plus 控件', () => {
  it('按需注册治理、内测码和小菱安全页面的控件', () => {
    const app = createApp({})
    registerElementPlus(app)

    for (const name of ['ElCol', 'ElProgress', 'ElRow', 'ElSegmented', 'ElSlider']) {
      expect(app.component(name), name).toBeDefined()
    }
  })
})
