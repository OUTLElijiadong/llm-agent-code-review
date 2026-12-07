import { h } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'

export interface UndoToastOptions {
  message: string
  undoLabel?: string
  duration?: number
  onUndo: () => Promise<void> | void
}

/**
 * 弹出带 5 秒撤销按钮的轻提示；若用户点击撤销则立即执行恢复回调并关闭提示。
 */
export function showUndoToast({
  message,
  undoLabel = '撤销',
  duration = 5000,
  onUndo,
}: UndoToastOptions): void {
  let handle: { close?: () => void } | null = null
  handle = ElMessage({
    type: 'success',
    duration,
    message: h('span', { class: 'prism-undo-toast-row', style: 'display:inline-flex;align-items:center;gap:10px' }, [
      h('span', message),
      h(
        'button',
        {
          type: 'button',
          class: 'prism-undo-toast-btn',
          style: 'border:0;border-radius:999px;padding:2px 10px;background:var(--el-color-primary,#5B58E8);color:#fff;font-size:12px;font-weight:600;cursor:pointer',
          onClick: () => {
            handle?.close?.()
            void onUndo()
          },
        },
        undoLabel,
      ),
    ]),
  }) as { close?: () => void } | null
}
