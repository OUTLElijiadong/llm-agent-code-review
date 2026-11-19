import { expect, test } from '@playwright/test'

test('Prism 安装清单和客户端图标从应用自身提供', async ({ baseURL, request }) => {
  const html = await request.get('/login')
  expect(html.ok()).toBe(true)
  expect(await html.text()).toContain('rel="manifest" href="/manifest.webmanifest"')

  const response = await request.get('/manifest.webmanifest')
  expect(response.ok()).toBe(true)
  expect(response.headers()['content-type']).toMatch(/^application\/manifest\+json\b/)
  const manifest = await response.json()
  expect(manifest).toMatchObject({
    id: '/', scope: '/', start_url: '/', display: 'standalone',
    name: '棱镜 Prism', short_name: 'Prism', lang: 'zh-CN',
  })

  const icons: { src: string; size: number }[] = [192, 512].map(size => {
    const icon = manifest.icons.find((entry: { sizes: string }) => entry.sizes === `${size}x${size}`)
    expect(icon).toMatchObject({ type: 'image/png', purpose: 'any' })
    return { src: icon.src, size }
  })
  expect(await html.text()).toContain('rel="apple-touch-icon" href="/icons/prism-180.png"')
  icons.push({ src: '/icons/prism-180.png', size: 180 })

  for (const { src, size } of icons) {
    const url = new URL(src, baseURL!)
    expect(url.origin).toBe(new URL(baseURL!).origin)
    const image = await request.get(url.toString())
    expect(image.ok()).toBe(true)
    expect(image.headers()['content-type']).toMatch(/^image\/png\b/)
    const png = await image.body()
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
    expect(png.readUInt32BE(16)).toBe(size)
    expect(png.readUInt32BE(20)).toBe(size)
  }
})
