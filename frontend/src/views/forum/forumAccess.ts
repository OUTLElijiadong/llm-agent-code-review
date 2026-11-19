import { inject, onBeforeUnmount, type InjectionKey } from 'vue'

type ForumAccess = {
  capture: () => () => boolean
  isAllowed: () => boolean
  reportDenied: (error: unknown) => void
}

export const forumAccessKey: InjectionKey<ForumAccess> = Symbol('forumAccess')

export function useForumAccess() {
  const boundary = inject(forumAccessKey, null)
  const ownsPage = boundary?.capture()
  let mounted = true
  onBeforeUnmount(() => { mounted = false })
  const isCurrent = () => mounted && (ownsPage?.() ?? true)
  return {
    isCurrent,
    isAllowed: () => isCurrent() && (boundary?.isAllowed() ?? true),
    reportDenied: (error: unknown) => { if (isCurrent()) boundary?.reportDenied(error) },
  }
}
