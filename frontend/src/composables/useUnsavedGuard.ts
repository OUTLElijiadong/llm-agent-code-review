import { getCurrentInstance, onBeforeUnmount, watch, type Ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'

/**
 * 在长表单有未保存更改时拦截浏览器刷新与路由切换。
 * 单元测试未挂载 Vue Router 时安全退化为仅监听 beforeunload。
 */
export function useUnsavedGuard(
  isDirty: Ref<boolean>,
  message = '当前有尚未提交的更改，离开后输入将会丢失，确定离开吗？',
): void {
  function onBeforeUnload(event: BeforeUnloadEvent): void {
    if (!isDirty.value) return
    event.preventDefault()
    event.returnValue = ''
  }

  if (typeof window !== 'undefined') {
    watch(
      isDirty,
      (dirty) => {
        if (dirty) window.addEventListener('beforeunload', onBeforeUnload)
        else window.removeEventListener('beforeunload', onBeforeUnload)
      },
      { immediate: true },
    )
    onBeforeUnmount(() => {
      window.removeEventListener('beforeunload', onBeforeUnload)
    })
  }

  if (getCurrentInstance()) {
    try {
      onBeforeRouteLeave(() => {
        if (!isDirty.value) return true
        if (typeof window === 'undefined' || typeof window.confirm !== 'function') return true
        return window.confirm(message)
      })
    } catch {
      /* 测试环境未注入 Vue Router 时安全跳过路由守卫注册 */
    }
  }
}
