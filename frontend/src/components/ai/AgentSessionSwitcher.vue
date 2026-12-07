<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import {
  createAgentChatSession,
  consumeAgentChatLoginFreshStart,
  loadActiveAgentChatSession,
  loadAgentChatSessions,
  loadAgentChatSnapshot,
  mergeAgentChatSessions,
  removeAgentChatSession,
  renameAgentChatSession,
  saveActiveAgentChatSession,
  saveAgentChatSessions,
  setAgentChatSessionPinned,
  agentChatStorageKey,
  migrateUnscopedAgentChatSessions,
  type AgentChatSessionMeta,
} from '@/utils/agentChatSessions'
import {
  listAgentMeshConversations,
  restoreAgentMeshConversation,
  type AgentMeshConversationStatus,
} from '@/api/agentMesh'
import { isAgentResponseSessionOccupied } from '@/utils/agentResponseSession'
import { serverTimeMs } from '@/utils/serverTime'

interface Props {
  /** localStorage 命名空间:user / admin 各自独立 */
  storageKey: string
  surface?: 'user' | 'admin'
  /** 旧版单会话 localStorage 键,用于迁移 */
  legacyKey: string
  /** 新会话 id 前缀 */
  idPrefix: string
  /** 本地欢迎语不计入有效消息,用于判断空会话能否复用 */
  welcomeText?: string
  /** 启用 Agent Mesh 服务端会话发现；user/admin 宿主显式传入。 */
  discoverRemote?: boolean
  /** 当前登录账号 ID；本地会话目录必须按账号隔离。 */
  accountKey?: string | number | null
}

const props = defineProps<Props>()
const storageNamespace = computed(() => agentChatStorageKey(props.storageKey, props.accountKey))
const emit = defineEmits<{
  select: [sessionId: string]
  'sessions-changed': [metas: AgentChatSessionMeta[]]
  'session-restored': [sessionId: string]
  /** 请求父组件把会话归档到服务端,再配合本地移除。 */
  archive: [sessionId: string]
}>()

const sessions = ref<AgentChatSessionMeta[]>([])
const archivedSessions = ref<AgentChatSessionMeta[]>([])
const activeId = ref('')
const menuFor = ref('')
const searchQuery = ref('')
const confirmingDeleteId = ref('')
const archivingId = ref('')
const busyIds = ref<Set<string>>(new Set())
const panelRef = ref<HTMLElement | null>(null)
const discoveryLoading = ref(false)
const archivedLoading = ref(false)
const restoringId = ref('')
const historyStatus = ref<AgentMeshConversationStatus>('active')
/** 服务端权威运行状态(仅 session 项);数据库为忙碌状态的唯一事实源。 */
const remoteRunState = ref<Map<string, string>>(new Map())
const discoveryLoadedOnce = ref(false)
let discoveryTimer: number | undefined
let archivedSearchTimer: number | undefined
let archivedRequestSerial = 0
let pendingHeartbeatId = ''
let scopeGeneration = 0
let discoveryEpoch = 0
let disposed = false
let queuedPreferredRefresh: { sessionId: string; isCurrent: () => boolean; resolve: () => void } | null = null

function clearQueuedPreferredRefresh(): void {
  queuedPreferredRefresh?.resolve()
  queuedPreferredRefresh = null
}

function isLoggingOut(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__prismLogoutInProgress)
}

function captureScope(): () => boolean {
  const generation = scopeGeneration
  const namespace = storageNamespace.value
  return () => !disposed && generation === scopeGeneration && namespace === storageNamespace.value
}

const currentTitle = computed(() => (
  sessions.value.find((item) => item.id === activeId.value)?.title ?? '对话'
))

/** 搜索过滤 + 置顶优先;底层的 sessions 顺序仍由服务端合并结果决定。 */
const displaySessions = computed<AgentChatSessionMeta[]>(() => {
  if (historyStatus.value === 'archived') return archivedSessions.value
  const query = searchQuery.value.trim().toLowerCase()
  const base = query
    ? sessions.value.filter((item) => item.title.toLowerCase().includes(query))
    : [...sessions.value]
  return base.slice().sort((left, right) => Number(Boolean(right.pinned)) - Number(Boolean(left.pinned)))
})

const historyLoading = computed(() => (
  historyStatus.value === 'active' ? discoveryLoading.value : archivedLoading.value
))

/** 由父组件在恢复/轮询/流事件后同步各会话占用状态。 */
function setBusy(sessionId: string, busy: boolean): void {
  const next = new Set(busyIds.value)
  if (busy) next.add(sessionId)
  else next.delete(sessionId)
  busyIds.value = next
}

function notify(): void {
  emit('sessions-changed', sessions.value)
}

function select(sessionId: string): void {
  if (sessionId === activeId.value) {
    menuFor.value = ''
    return
  }
  activeId.value = sessionId
  saveActiveAgentChatSession(storageNamespace.value, sessionId)
  menuFor.value = ''
  emit('select', sessionId)
}

function createSession(): void {
  const meta = createAgentChatSession(storageNamespace.value, props.idPrefix)
  pendingHeartbeatId = meta.id
  sessions.value = loadAgentChatSessions(storageNamespace.value, props.legacyKey, props.idPrefix)
  notify()
  select(meta.id)
}

function dropSession(sessionId: string, confirmedGone = false): void {
  if (!confirmedGone && inferBusy(sessions.value.find((item) => item.id === sessionId) ?? { id: sessionId, title: '', createdAt: 0 })) return
  if (confirmedGone) {
    const nextBusy = new Set(busyIds.value)
    nextBusy.delete(sessionId)
    busyIds.value = nextBusy
    const nextRunState = new Map(remoteRunState.value)
    nextRunState.delete(sessionId)
    remoteRunState.value = nextRunState
  }
  if (pendingHeartbeatId === sessionId) pendingHeartbeatId = ''
  const wasActive = sessionId === activeId.value
  removeAgentChatSession(storageNamespace.value, sessionId)
  sessions.value = loadAgentChatSessions(storageNamespace.value, props.legacyKey, props.idPrefix)
  if (!sessions.value.length) {
    const meta = createAgentChatSession(storageNamespace.value, props.idPrefix)
    sessions.value = [meta]
  }
  notify()
  if (wasActive) select(sessions.value[0].id)
}

function togglePin(sessionId: string): void {
  const target = sessions.value.find((item) => item.id === sessionId)
  if (!target) return
  setAgentChatSessionPinned(storageNamespace.value, sessionId, target.pinned !== true)
  sessions.value = loadAgentChatSessions(storageNamespace.value, props.legacyKey, props.idPrefix)
  notify()
}

function requestDelete(sessionId: string): void {
  const target = sessions.value.find((item) => item.id === sessionId)
  if (!target || inferBusy(target)) return
  confirmingDeleteId.value = sessionId
}

function cancelDelete(): void {
  confirmingDeleteId.value = ''
}

function confirmDelete(sessionId: string): void {
  confirmingDeleteId.value = ''
  archivingId.value = sessionId
  // 通知父组件执行服务端归档;成功后父组件调用 removeSession 完成本地移除。
  emit('archive', sessionId)
}

/** 服务端归档成功后由父组件调用,完成本地移除与切换。 */
function removeSession(sessionId: string): void {
  archivingId.value = ''
  discoveryEpoch += 1
  dropSession(sessionId)
}

/** 后端已确认会话归档/失效，移出本地目录；本地陈旧忙碌状态不能把它留下。 */
async function removeGoneSession(sessionId: string): Promise<void> {
  discoveryEpoch += 1
  if (sessions.value.some((item) => item.id === sessionId)) dropSession(sessionId, true)
  await refreshFromAgentMesh()
}

/** 服务端归档失败时由父组件调用,清空归档中状态并保留会话。 */
function restoreSessionAfterArchiveFailure(): void {
  archivingId.value = ''
}

async function ensureFreshOnOpen(): Promise<void> {
  // 打开/重开只同步服务端状态,不改变用户最后显式选择的当前会话。
  // 本次登录首次新建由挂载阶段的一次性标记控制。
  if (props.discoverRemote && !discoveryLoadedOnce.value && !isLoggingOut()) {
    await refreshFromAgentMesh()
  }
}

function toggleMenu(): void {
  menuFor.value = menuFor.value ? '' : 'open'
  if (menuFor.value && props.discoverRemote) {
    if (historyStatus.value === 'archived') void refreshArchivedSessions()
    else void refreshFromAgentMesh()
  }
}

function setHistoryStatus(status: AgentMeshConversationStatus): void {
  historyStatus.value = status
  confirmingDeleteId.value = ''
  if (status === 'archived' && props.discoverRemote) void refreshArchivedSessions()
}

function closeMenu(): void {
  menuFor.value = ''
  confirmingDeleteId.value = ''
}

function handleOutsideClick(event: MouseEvent): void {
  if (!menuFor.value) return
  if (panelRef.value && !panelRef.value.contains(event.target as Node)) closeMenu()
}

/** 根据服务端权威状态与本地快照推断会话是否忙碌。 */
function inferBusy(meta: AgentChatSessionMeta): boolean {
  if (busyIds.value.has(meta.id)) return true
  // 服务端 agent_response_run 是权威事实源:后台已完成时,即使本地快照陈旧为
  // running/waiting,也不能继续显示为忙碌或阻止归档等显式操作。
  const remote = remoteRunState.value.get(meta.id)
  if (remote !== undefined) return isAgentResponseSessionOccupied(remote)
  const snapshot = loadAgentChatSnapshot(meta.id, storageNamespace.value)
  return isAgentResponseSessionOccupied(snapshot?.runStatus)
}

function initializeSessions(): void {
  migrateUnscopedAgentChatSessions(props.surface ?? (props.storageKey.startsWith('admin') ? 'admin' : 'user'), storageNamespace.value)
  sessions.value = loadAgentChatSessions(storageNamespace.value, props.legacyKey, props.idPrefix)
  if (!sessions.value.length) {
    const meta = createAgentChatSession(storageNamespace.value, props.idPrefix)
    sessions.value = [meta]
    pendingHeartbeatId = meta.id
  }
  const surface = props.surface ?? (props.storageKey.startsWith('admin') ? 'admin' : 'user')
  if (consumeAgentChatLoginFreshStart(surface)) {
    const fresh = createAgentChatSession(storageNamespace.value, props.idPrefix)
    pendingHeartbeatId = fresh.id
    sessions.value = loadAgentChatSessions(storageNamespace.value, props.legacyKey, props.idPrefix)
    activeId.value = fresh.id
    saveActiveAgentChatSession(storageNamespace.value, fresh.id)
  } else {
    activeId.value = sessions.value[0].id
    const persistedActiveId = loadActiveAgentChatSession(storageNamespace.value)
    if (persistedActiveId && sessions.value.some((item) => item.id === persistedActiveId)) {
      activeId.value = persistedActiveId
    }
  }
  notify()
  emit('select', activeId.value)
  // 首次挂载同步服务端目录；当前会话只由登录标记或用户动作决定。
  void ensureFreshOnOpen()
}

watch(storageNamespace, () => {
  clearQueuedPreferredRefresh()
  scopeGeneration += 1
  discoveryEpoch += 1
  archivedRequestSerial += 1
  sessions.value = []
  archivedSessions.value = []
  activeId.value = ''
  busyIds.value = new Set()
  remoteRunState.value = new Map()
  discoveryLoading.value = false
  discoveryLoadedOnce.value = false
  archivedLoading.value = false
  restoringId.value = ''
  archivingId.value = ''
  pendingHeartbeatId = ''
  menuFor.value = ''
  searchQuery.value = ''
  historyStatus.value = 'active'
  initializeSessions()
}, { flush: 'sync' })

onMounted(() => {
  initializeSessions()
  if (props.discoverRemote && !isLoggingOut()) {
    void refreshFromAgentMesh()
    discoveryTimer = window.setInterval(() => void refreshFromAgentMesh(), 10_000)
  }
  document.addEventListener('click', handleOutsideClick)
})

onBeforeUnmount(() => {
  clearQueuedPreferredRefresh()
  disposed = true
  scopeGeneration += 1
  if (discoveryTimer !== undefined) window.clearInterval(discoveryTimer)
  if (archivedSearchTimer !== undefined) window.clearTimeout(archivedSearchTimer)
  document.removeEventListener('click', handleOutsideClick)
})

watch(searchQuery, () => {
  if (!props.discoverRemote || historyStatus.value !== 'archived' || !menuFor.value) return
  if (archivedSearchTimer !== undefined) window.clearTimeout(archivedSearchTimer)
  archivedSearchTimer = window.setTimeout(() => void refreshArchivedSessions(), 180)
})

function renameActive(title: string): void {
  if (!activeId.value) return
  renameAgentChatSession(storageNamespace.value, activeId.value, title)
  sessions.value = loadAgentChatSessions(storageNamespace.value, props.legacyKey, props.idPrefix)
  notify()
}

/** 重新从本地存储加载会话列表(自动命名等外部改动后刷新标题)。 */
function reload(): void {
  sessions.value = loadAgentChatSessions(storageNamespace.value, props.legacyKey, props.idPrefix)
  notify()
}

/**
 * 以 Agent Mesh 服务端会话目录为事实源，合并当前 surface 的本地标题和最近顺序。
 * 未被服务端发现的本地条目不会继续出现在切换器中，避免账户或 user/admin 数据串线。
 */
async function refreshFromAgentMesh(preferredSessionId = ''): Promise<void> {
  if (!props.discoverRemote || isLoggingOut()) return
  if (discoveryLoading.value) {
    if (!preferredSessionId) return
    return new Promise<void>((resolve) => {
      clearQueuedPreferredRefresh()
      queuedPreferredRefresh = { sessionId: preferredSessionId, isCurrent: captureScope(), resolve }
    })
  }
  const isCurrent = captureScope()
  const requestEpoch = discoveryEpoch
  discoveryLoading.value = true
  const surface = props.surface ?? (props.storageKey.startsWith('admin') ? 'admin' : 'user')
  const previousActiveId = activeId.value
  try {
    const page = await listAgentMeshConversations({
      surface,
      status: 'active',
      // 经服务端验证的审批来源会话可能不在最近 20 条内，定位时扫描该接口上限。
      limit: preferredSessionId ? 100 : 20,
      offset: 0,
    })
    if (!isCurrent() || requestEpoch !== discoveryEpoch) return
    const discovered = page.items
      .filter((item) => item.surface === surface && item.status !== 'archived' && item.session_id)
      .map((item) => ({
        id: item.session_id,
        title: item.title || (item as typeof item & { name?: string }).name || '未命名对话',
        surface,
        kind: 'session' as const,
        lastSeenAt: item.last_seen_at,
        activeRunId: item.active_run_id,
        activeRunStatus: item.active_run_status,
      }))
    const localBeforeMerge = loadAgentChatSessions(storageNamespace.value, props.legacyKey, props.idPrefix)
    // 服务端发现前,当前会话也必须保留,否则首次心跳尚未落库时会被误删并切走,
    // 正在运行/等待审批的会话尤其不能因为一次空发现而丢失上下文。
    const preserveIds = new Set<string>()
    if (pendingHeartbeatId) preserveIds.add(pendingHeartbeatId)
    if (activeId.value) preserveIds.add(activeId.value)
    let merged = mergeAgentChatSessions(
      localBeforeMerge,
      discovered,
      surface,
      preserveIds,
    )
    if (pendingHeartbeatId && discovered.some((item) => item.id === pendingHeartbeatId)) pendingHeartbeatId = ''
    if (!merged.length) {
      // 服务端还未收到当前窗口的首次 heartbeat，建立一个干净的当前端会话。
      const current = createAgentChatSession(storageNamespace.value, props.idPrefix)
      pendingHeartbeatId = current.id
      merged = [current]
    }
    saveAgentChatSessions(storageNamespace.value, merged)
    sessions.value = merged
    const nextRunState = new Map<string, string>()
    for (const item of discovered) {
      // 服务端已发现该会话却没有运行记录时，权威状态等价于“已完成/不忙”，
      // 必须覆盖陈旧本地快照，否则无 run 行的历史会话仍会被误判为忙碌。
      const status = typeof item.activeRunStatus === 'string' && item.activeRunStatus.length > 0
        ? item.activeRunStatus
        : 'completed'
      nextRunState.set(item.id, status)
    }
    remoteRunState.value = nextRunState
    discoveryLoadedOnce.value = true
    if (preferredSessionId && merged.some((item) => item.id === preferredSessionId)) {
      activeId.value = preferredSessionId
      saveActiveAgentChatSession(storageNamespace.value, preferredSessionId)
      notify()
      emit('select', preferredSessionId)
      return
    }
    if (!merged.some((item) => item.id === activeId.value)) {
      const busy = busyIds.value.has(activeId.value)
      if (busy) {
        // 当前会话正在运行/等待:不自动切走,保留其上下文直到服务端权威状态收敛。
        const activeMeta = sessions.value.find((item) => item.id === activeId.value)
        if (activeMeta && !merged.some((item) => item.id === activeMeta.id)) merged.unshift(activeMeta)
      } else {
        activeId.value = merged[0].id
        if (activeId.value !== previousActiveId) emit('select', activeId.value)
      }
    }
    notify()
  } catch {
    // 发现接口短暂不可用时保留本地列表，下一次打开或轮询继续收敛。
  } finally {
    if (isCurrent()) {
      discoveryLoading.value = false
      const queued = queuedPreferredRefresh
      queuedPreferredRefresh = null
      if (queued?.isCurrent()) {
        // 恢复可能在旧目录请求飞行时完成；带上恢复目标重查，而非用旧响应覆盖。
        void refreshFromAgentMesh(queued.sessionId).then(queued.resolve, queued.resolve)
      } else if (requestEpoch !== discoveryEpoch) {
        // 失效通知可能在目录请求飞行中到达；丢弃旧响应后立即读一次新目录。
        void refreshFromAgentMesh()
      }
    }
  }
}

/** 已归档目录始终直接来自当前登录账号的服务端，不写入本地索引。 */
async function refreshArchivedSessions(): Promise<void> {
  if (!props.discoverRemote || isLoggingOut()) return
  const isCurrent = captureScope()
  const requestSerial = ++archivedRequestSerial
  archivedLoading.value = true
  const surface = props.surface ?? (props.storageKey.startsWith('admin') ? 'admin' : 'user')
  try {
    const page = await listAgentMeshConversations({
      surface,
      status: 'archived',
      query: searchQuery.value.trim(),
      limit: 50,
      offset: 0,
    })
    if (!isCurrent() || requestSerial !== archivedRequestSerial) return
    archivedSessions.value = page.items
      .filter((item) => item.surface === surface && item.status === 'archived' && item.session_id)
      .map((item) => ({
        id: item.session_id,
        title: item.title.trim() || '未命名对话',
        createdAt: Number.isFinite(serverTimeMs(item.last_seen_at)) ? serverTimeMs(item.last_seen_at) : 0,
      }))
  } catch {
    // 归档目录读取失败时保留上次结果，用户可重新打开后重试。
  } finally {
    if (isCurrent() && requestSerial === archivedRequestSerial) archivedLoading.value = false
  }
}

async function restoreArchivedSession(sessionId: string): Promise<void> {
  if (restoringId.value) return
  const isCurrent = captureScope()
  const surface = props.surface ?? (props.storageKey.startsWith('admin') ? 'admin' : 'user')
  restoringId.value = sessionId
  try {
    await restoreAgentMeshConversation(surface, sessionId)
    if (!isCurrent()) return
    discoveryEpoch += 1
    emit('session-restored', sessionId)
    archivedSessions.value = archivedSessions.value.filter((item) => item.id !== sessionId)
    historyStatus.value = 'active'
    searchQuery.value = ''
    await refreshFromAgentMesh(sessionId)
    if (!isCurrent()) return
    menuFor.value = ''
  } finally {
    if (isCurrent()) restoringId.value = ''
  }
}

defineExpose({ setBusy, renameActive, createSession, ensureFreshOnOpen, reload, refreshFromAgentMesh, refreshArchivedSessions, removeSession, removeGoneSession, restoreSessionAfterArchiveFailure })
</script>

<template>
  <div ref="panelRef" class="session-switch">
    <button
      class="session-current"
      type="button"
      :title="`当前对话:${currentTitle},点击切换对话`"
      @click.stop="toggleMenu"
    >
      <span class="session-name">{{ currentTitle }}</span>
      <svg class="session-caret" :class="{ 'is-open': !!menuFor }" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <path d="M2 3.5 L5 6.5 L8 3.5" stroke="currentColor" stroke-width="1.4" fill="none" stroke-linecap="round" stroke-linejoin="round" />
      </svg>
    </button>
    <button
      class="session-new"
      type="button"
      title="新建对话(正在运行的对话会在后台继续)"
      aria-label="新建对话"
      @click.stop="createSession"
    >
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M6 1.5 V10.5 M1.5 6 H10.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
      </svg>
    </button>

    <Transition name="session-pop">
      <div v-if="menuFor" class="session-menu" role="menu">
        <div class="session-menu-title">我的对话</div>
        <div class="session-status-tabs" role="tablist" aria-label="会话状态">
          <button
            class="session-status-tab"
            :class="{ 'is-active': historyStatus === 'active' }"
            type="button"
            role="tab"
            :aria-selected="historyStatus === 'active'"
            @click.stop="setHistoryStatus('active')"
          >活动</button>
          <button
            class="session-status-tab"
            :class="{ 'is-active': historyStatus === 'archived' }"
            type="button"
            role="tab"
            :aria-selected="historyStatus === 'archived'"
            @click.stop="setHistoryStatus('archived')"
          >已归档</button>
        </div>
        <input
          v-model="searchQuery"
          class="session-search"
          type="search"
          placeholder="搜索对话"
          aria-label="搜索对话"
        />
        <div v-if="historyLoading && !displaySessions.length" class="session-empty">正在读取会话…</div>
        <div v-else-if="!displaySessions.length" class="session-empty">没有匹配的对话</div>
        <div
          v-for="item in displaySessions"
          :key="item.id"
          class="session-entry"
        >
          <button
            v-if="historyStatus === 'active'"
            class="session-item"
            :class="{ 'is-active': item.id === activeId }"
            type="button"
            role="menuitem"
            @click.stop="select(item.id)"
          >
            <span
              v-if="inferBusy(item)"
              class="session-busy-dot"
              title="正在后台运行，暂不可删除"
              aria-label="正在后台运行"
            />
            <span class="session-item-name">{{ item.title }}</span>
            <span
              class="session-pin"
              :class="{ 'is-pinned': item.pinned === true }"
              role="button"
              tabindex="-1"
              :aria-label="item.pinned ? `取消置顶 ${item.title}` : `置顶 ${item.title}`"
              :title="item.pinned ? '取消置顶' : '置顶'"
              @click.stop="togglePin(item.id)"
            >{{ item.pinned ? '📍' : '📌' }}</span>
            <span
              v-if="sessions.length > 1 && !inferBusy(item) && archivingId !== item.id"
              class="session-delete"
              role="button"
              tabindex="-1"
              :aria-label="`归档对话 ${item.title}`"
              :title="`归档对话 ${item.title}`"
              @click.stop="requestDelete(item.id)"
            >×</span>
            <span
              v-else-if="sessions.length > 1 && archivingId === item.id"
              class="session-archiving"
              title="正在归档"
              aria-label="正在归档"
            >…</span>
            <span
              v-else-if="sessions.length > 1"
              class="session-lock"
              title="运行中，不可删除"
              aria-label="运行中，不可删除"
            >🔒</span>
          </button>
          <div v-else class="session-item session-item-archived">
            <span class="session-item-name">{{ item.title }}</span>
            <button
              class="session-restore"
              type="button"
              :disabled="Boolean(restoringId)"
              :aria-label="`恢复对话 ${item.title}`"
              :title="`恢复对话 ${item.title}`"
              @click.stop="restoreArchivedSession(item.id)"
            >{{ restoringId === item.id ? '恢复中…' : '恢复' }}</button>
          </div>
          <div
            v-if="historyStatus === 'active' && confirmingDeleteId === item.id"
            class="session-confirm"
            role="alertdialog"
            aria-label="确认删除对话"
            @click.stop
          >
            <span class="session-confirm-text">确认归档该对话？归档后将从会话列表移除。</span>
            <button class="session-confirm-yes" type="button" @click.stop="confirmDelete(item.id)">归档</button>
            <button class="session-confirm-no" type="button" @click.stop="cancelDelete()">取消</button>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.session-switch {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.session-current {
  display: flex;
  align-items: center;
  gap: 5px;
  max-width: 132px;
  padding: 4px 8px;
  border: 1px solid var(--color-border-light, #e5e6eb);
  border-radius: 7px;
  background: var(--gray-50, #f7f8fa);
  color: var(--color-text-secondary, #5b616b);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.15s ease;
}

.session-current:hover {
  border-color: var(--brand-400, #7a77ee);
  color: var(--brand-600, #4a47d1);
}

.session-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-caret {
  flex-shrink: 0;
  transition: transform 0.15s ease;
}

.session-caret.is-open {
  transform: rotate(180deg);
}

.session-new {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: 1px dashed var(--color-border-light, #d8dade);
  border-radius: 7px;
  background: transparent;
  color: var(--color-text-secondary, #8f959e);
  cursor: pointer;
  transition: all 0.15s ease;
}

.session-new:hover {
  border-color: var(--brand-500, #5b58e8);
  color: var(--brand-500, #5b58e8);
}

.session-menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 20;
  width: 220px;
  max-height: 260px;
  overflow-y: auto;
  padding: 6px;
  border: 1px solid var(--color-border-light, #e5e6eb);
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 10px 30px rgba(15, 18, 34, 0.14);
}

.session-menu-title {
  padding: 4px 8px 6px;
  font-size: 10.5px;
  color: var(--color-text-placeholder, #a8abb2);
}

.session-status-tabs {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px;
  margin: 0 0 6px;
  padding: 3px;
  border-radius: 8px;
  background: var(--gray-50, #f4f5f8);
}

.session-status-tab {
  min-height: 28px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-secondary, #5b616b);
  font-size: 12px;
  cursor: pointer;
}

.session-status-tab.is-active {
  background: #fff;
  color: var(--brand-600, #4a47d1);
  font-weight: 600;
  box-shadow: 0 1px 4px rgba(15, 18, 34, 0.1);
}

.session-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 7px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--color-text-primary, #1f2329);
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.session-item:hover {
  background: var(--gray-50, #f4f5f8);
}

.session-item.is-active {
  background: var(--brand-50, #eef0ff);
  color: var(--brand-600, #4a47d1);
  font-weight: 600;
}

.session-item-archived {
  cursor: default;
}

.session-restore {
  flex-shrink: 0;
  min-width: 46px;
  padding: 3px 7px;
  border: 1px solid var(--brand-200, #c9c7ff);
  border-radius: 6px;
  background: var(--brand-50, #eef0ff);
  color: var(--brand-600, #4a47d1);
  font-size: 11.5px;
  cursor: pointer;
}

.session-restore:disabled {
  cursor: wait;
  opacity: 0.55;
}

.session-item-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.session-busy-dot {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #3dbcd9;
  animation: session-busy-pulse 1.1s ease-in-out infinite;
}

.session-delete {
  flex-shrink: 0;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  color: var(--color-text-placeholder, #a8abb2);
  font-size: 13px;
  line-height: 1;
}

.session-delete:hover {
  background: rgba(220, 73, 97, 0.12);
  color: #dc4961;
}

.session-search {
  width: 100%;
  box-sizing: border-box;
  margin: 0 0 6px;
  padding: 6px 9px;
  border: 1px solid var(--color-border-light, #e5e6eb);
  border-radius: 7px;
  background: var(--gray-50, #f7f8fa);
  color: var(--color-text-primary, #1f2329);
  font-size: 12.5px;
  outline: none;
}

.session-search:focus {
  border-color: var(--brand-400, #7a77ee);
  background: #fff;
}

.session-empty {
  padding: 14px 8px;
  color: var(--color-text-placeholder, #a8abb2);
  font-size: 12.5px;
  text-align: center;
}

.session-pin {
  flex-shrink: 0;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: 5px;
  font-size: 11px;
  line-height: 1;
  opacity: 0.35;
}

.session-pin:hover {
  background: rgba(122, 119, 238, 0.12);
  opacity: 1;
}

.session-pin.is-pinned {
  opacity: 1;
}

.session-lock {
  flex-shrink: 0;
  display: grid;
  place-items: center;
  width: 18px;
  height: 18px;
  font-size: 10px;
  line-height: 1;
  opacity: 0.65;
}

.session-archiving {
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  color: var(--brand-500, #5b58e8);
  font-size: 12px;
  animation: session-busy-pulse 0.9s ease-in-out infinite;
}

.session-confirm {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-radius: 7px;
  background: rgba(220, 73, 97, 0.08);
}

.session-confirm-text {
  flex: 1;
  font-size: 11.5px;
  color: #a33c4e;
}

.session-confirm-yes,
.session-confirm-no {
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 11.5px;
  cursor: pointer;
}

.session-confirm-yes {
  border: 1px solid #dc4961;
  background: #dc4961;
  color: #fff;
}

.session-confirm-no {
  border: 1px solid var(--color-border-light, #d8dade);
  background: #fff;
  color: var(--color-text-secondary, #5b616b);
}

@keyframes session-busy-pulse {
  0%, 100% { opacity: 0.35; transform: scale(0.85); }
  50% { opacity: 1; transform: scale(1.1); }
}

@media (max-width: 520px) {
  .session-current,
  .session-search,
  .session-item { min-height: 40px; }

  .session-new {
    width: 40px;
    height: 40px;
  }

  .session-menu {
    width: min(320px, calc(100vw - 48px));
    max-height: min(360px, calc(100dvh - 180px));
  }

  .session-pin,
  .session-delete,
  .session-lock,
  .session-archiving {
    width: 32px;
    height: 32px;
  }
}

.session-pop-enter-active,
.session-pop-leave-active {
  transition: opacity 0.16s ease, transform 0.16s ease;
}

.session-pop-enter-from,
.session-pop-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>
