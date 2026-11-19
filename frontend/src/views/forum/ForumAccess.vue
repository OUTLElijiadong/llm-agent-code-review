<script setup lang="ts">
import { onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import { RouterView, useRouter } from 'vue-router'
import { useUserStore } from '@/stores/user'
import { useWorkspaceStore } from '@/stores/workspace'
import { ENTERPRISE_FORUM_DENIAL, forumErrorCode, isForumForbidden } from '@/utils/forumAccessCode'
import { forumAccessKey } from './forumAccess'

const user = useUserStore()
const workspace = useWorkspaceStore()
const router = useRouter()
const path = router.currentRoute.value.path
const state = ref<'checking' | 'allowed' | 'unavailable' | 'member'>('checking')
const showPage = ref(false)
let active = true
let revision = 0
let identityRevision = 0
let pending: number | null = null

function ownsRoute() {
  return active && router.currentRoute.value.path === path
}

function capture() {
  const account = user.profile?.id, token = user.token, identity = identityRevision
  return () => ownsRoute() && state.value !== 'member' && identity === identityRevision
    && user.profile?.id === account && user.token === token
}

function applyMembership(isMember: boolean) {
  if (!ownsRoute() || state.value === 'member') return
  if (!isMember) {
    showPage.value = true
    state.value = 'allowed'
    return
  }
  state.value = 'member'
  showPage.value = false
  revision++
  pending = null
  void router.replace('/enterprise')
}

async function checkMembership() {
  if (!ownsRoute() || state.value === 'member' || pending !== null) return
  if (!user.profile?.id || !user.token) {
    state.value = 'unavailable'
    return
  }

  const isCurrent = capture()
  const request = ++revision
  pending = request
  state.value = 'checking'
  let isMember: boolean | null = null
  try {
    isMember = await workspace.refreshEnterpriseMembership(true)
  } catch { /* Keep the current personal draft hidden until a confirmed retry. */ }
  if (pending !== request || !isCurrent()) return
  pending = null
  if (isMember === null) state.value = 'unavailable'
  else applyMembership(isMember)
}

function reportDenied(error: unknown) {
  const code = forumErrorCode(error)
  if (code === ENTERPRISE_FORUM_DENIAL) {
    applyMembership(true)
    workspace.setEnterpriseMembership(true)
  } else if (isForumForbidden(code)) {
    void checkMembership()
  }
}

function recheckWhenVisible() {
  if (document.visibilityState === 'visible') void checkMembership()
}

function handlePageShow(event: PageTransitionEvent) {
  if (event.persisted) recheckWhenVisible()
}

provide(forumAccessKey, { capture, isAllowed: () => state.value === 'allowed', reportDenied })
watch(() => workspace.hasEnterpriseMembership, isMember => {
  if (isMember === true && user.token && workspace.membershipForToken(user.token) === true) applyMembership(true)
}, { flush: 'sync' })
watch([() => user.profile?.id, () => user.token], () => {
  if (!ownsRoute()) return
  identityRevision++
  revision++
  pending = null
  showPage.value = false
  state.value = 'checking'
  workspace.syncIdentity(user.profile?.id, user.token)
  void checkMembership()
}, { flush: 'sync' })

onMounted(() => {
  document.addEventListener('visibilitychange', recheckWhenVisible)
  window.addEventListener('focus', recheckWhenVisible)
  window.addEventListener('pageshow', handlePageShow)
  const isMember = user.token ? workspace.membershipForToken(user.token) : null
  if (isMember === null || !user.profile?.id) void checkMembership()
  else applyMembership(isMember)
})

onBeforeUnmount(() => {
  active = false
  document.removeEventListener('visibilitychange', recheckWhenVisible)
  window.removeEventListener('focus', recheckWhenVisible)
  window.removeEventListener('pageshow', handlePageShow)
})
</script>

<template>
  <div class="forum-access">
    <div
      v-if="showPage"
      :style="state === 'allowed' ? undefined : { visibility: 'hidden', opacity: 0 }"
      :inert="state !== 'allowed' || undefined"
      :aria-hidden="state !== 'allowed' || undefined"
      class="forum-access-content"
    >
      <RouterView />
    </div>
    <p v-if="state === 'checking'" class="forum-access-status" role="status">正在核对论坛访问权限…</p>
    <div v-else-if="state === 'unavailable'" class="forum-access-status forum-access-retry">
      <p role="alert">无法核对论坛访问权限。</p>
      <el-button @click="checkMembership">重试</el-button>
    </div>
  </div>
</template>

<style scoped>
.forum-access { display: grid; }
.forum-access-content, .forum-access-status { grid-area: 1 / 1; min-width: 0; }
.forum-access-status {
  position: sticky;
  inset-block-start: var(--layout-main-padding, 12px);
  align-self: start;
  margin: 0;
  padding: 10px 4px;
  color: var(--el-text-color-secondary);
}
.forum-access-retry { display: flex; align-items: center; flex-wrap: wrap; gap: 12px; }
.forum-access-retry p { margin: 0; }
</style>
