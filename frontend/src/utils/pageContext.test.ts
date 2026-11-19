import { afterEach, describe, expect, it } from 'vitest'
import { currentPageContext } from './pageContext'

describe('currentPageContext', () => {
  afterEach(() => { document.body.innerHTML = '' })

  it('reads the currently visible enterprise section instead of a stale route query', () => {
    document.body.innerHTML = '<main data-xiaoling-page="/enterprise" data-xiaoling-section="knowledge"></main>'
    expect(currentPageContext('/enterprise', 'chat')).toEqual({ path: '/enterprise', section: 'knowledge' })
    document.querySelector('main')?.setAttribute('data-xiaoling-section', 'management')
    expect(currentPageContext('/enterprise', 'chat')?.section).toBe('management')
    expect(currentPageContext('/projects', 'list')).toEqual({ path: '/projects', section: 'list' })
  })

  it('does not invent an enterprise section when no enterprise is selected', () => {
    document.body.innerHTML = '<main data-xiaoling-page="/enterprise" data-xiaoling-section=""></main>'
    expect(currentPageContext('/enterprise', 'chat')?.section).toBe('')
  })

  it('clears a dynamic section while unmounted or when more than one page claims the route', () => {
    expect(currentPageContext('/enterprise', 'chat')?.section).toBe('')
    document.body.innerHTML = '<main data-xiaoling-page="/enterprise" data-xiaoling-section="chat"></main>' +
      '<main data-xiaoling-page="/enterprise" data-xiaoling-section="management"></main>'
    expect(currentPageContext('/enterprise', 'management')?.section).toBe('')
  })

  it('uses rendered admin and support sections, not stale or invalid queries', () => {
    document.body.innerHTML = '<div data-xiaoling-page="/admin/platform" data-xiaoling-section="beta-codes"></div>' +
      '<div data-xiaoling-page="/support" data-xiaoling-section="maintenance"></div>'
    expect(currentPageContext('/admin/platform', 'llm')?.section).toBe('beta-codes')
    expect(currentPageContext('/support', 'invalid')?.section).toBe('maintenance')
    expect(currentPageContext('/admin/access', 'users')?.section).toBe('')
  })

  it('reads wallet scope and enterprise from the rendered page, not the route query', () => {
    document.body.innerHTML = '<main data-xiaoling-page="/billing" data-xiaoling-section="personal"></main>'
    expect(currentPageContext('/billing', 'enterprise')).toEqual({ path: '/billing', section: 'personal' })
    const wallet = document.querySelector('main')!
    wallet.setAttribute('data-xiaoling-section', 'enterprise')
    wallet.setAttribute('data-xiaoling-enterprise-id', '10')
    expect(currentPageContext('/billing/', 'personal')).toEqual({ path: '/billing', section: 'enterprise', enterprise_id: 10 })
    wallet.setAttribute('data-xiaoling-enterprise-id', '20')
    expect(currentPageContext('/billing', 'personal')?.enterprise_id).toBe(20)
    wallet.setAttribute('data-xiaoling-section', 'personal')
    expect(currentPageContext('/billing', 'enterprise')).toEqual({ path: '/billing', section: 'personal' })
  })

  it('does not pass noncanonical wallet IDs, unknown scopes or ambiguous mounted views', () => {
    expect(currentPageContext('/billing', 'enterprise')).toEqual({ path: '/billing', section: '' })
    document.body.innerHTML = '<main data-xiaoling-page="/billing" data-xiaoling-section="enterprise"></main>'
    const wallet = document.querySelector('main')!
    for (const id of ['0', '1e2', '-1', '9007199254740992', '012']) {
      wallet.setAttribute('data-xiaoling-enterprise-id', id)
      expect(currentPageContext('/billing', 'personal')).toEqual({ path: '/billing', section: 'enterprise' })
    }
    wallet.setAttribute('data-xiaoling-section', 'unknown')
    expect(currentPageContext('/billing', 'enterprise')?.section).toBe('')
    wallet.setAttribute('data-xiaoling-section', 'enterprise')
    wallet.setAttribute('data-xiaoling-enterprise-id', '10')
    document.body.append(wallet.cloneNode(true))
    expect(currentPageContext('/billing', 'enterprise')).toEqual({ path: '/billing', section: '' })
  })

  it('discards invalid section hints and omits an invalid path', () => {
    expect(currentPageContext('/reviews', '待处理')).toEqual({ path: '/reviews', section: '' })
    expect(currentPageContext('/reviews', 'a'.repeat(81))?.section).toBe('')
    expect(currentPageContext('/reviews/含空格', '')).toBeUndefined()
  })
})
it('Agent 实际子页缺失或重复标记时不猜测，未知标记不传递', () => {
  expect(currentPageContext('/agents', 'studio')?.section).toBe('')
  document.body.innerHTML = '<main data-xiaoling-page="/agents" data-xiaoling-section="unknown"></main>'
  expect(currentPageContext('/agents', 'studio')?.section).toBe('')
  document.body.innerHTML = '<main data-xiaoling-page="/agents" data-xiaoling-section="studio"></main><main data-xiaoling-page="/agents" data-xiaoling-section="directory"></main>'
  expect(currentPageContext('/agents', 'studio')?.section).toBe('')
})
