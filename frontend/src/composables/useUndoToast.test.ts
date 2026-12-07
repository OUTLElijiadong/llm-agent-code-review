import { beforeEach, describe, expect, it, vi } from 'vitest'

const mockMessage = vi.hoisted(() => {
  const close = vi.fn()
  const fn = vi.fn((_opts?: unknown) => ({ close }))
  return { fn, close }
})

vi.mock('element-plus/es/components/message/index', () => ({
  ElMessage: mockMessage.fn,
}))

import { showUndoToast } from './useUndoToast'

describe('useUndoToast', () => {
  beforeEach(() => {
    mockMessage.fn.mockClear()
    mockMessage.close.mockClear()
  })

  it('弹出带撤销按钮的消息，并在点击撤销时关闭提示且调用回调', () => {
    const onUndo = vi.fn()
    showUndoToast({ message: '已标记为已修复', onUndo })

    expect(mockMessage.fn).toHaveBeenCalledTimes(1)
    const arg = mockMessage.fn.mock.calls[0][0] as { duration: number; message: { children: Array<{ props?: { onClick?: () => void } }> } }
    expect(arg.duration).toBe(5000)

    const undoBtn = arg.message.children[1]
    undoBtn.props?.onClick?.()
    expect(mockMessage.close).toHaveBeenCalledTimes(1)
    expect(onUndo).toHaveBeenCalledTimes(1)
  })
})
