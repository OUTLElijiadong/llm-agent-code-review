<script setup lang="ts">
import { currentPageContext } from '@/utils/pageContext'
import { pageActionTargetHint, notifyCompletedPageAction, notifyVerifiedTeamPageActions, applyTeamResultToToolCalls } from '@/utils/agentPageActions'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { latestAssistantTarget, useChatAutoScroll } from '@/composables/useChatAutoScroll'
import { useRouter } from 'vue-router'
import {
  CircleCheck,
  CircleCloseFilled,
  Close,
  DocumentCopy,
  Picture,
  Promotion,
  VideoPause,
  WarningFilled,
} from '@element-plus/icons-vue'
import { isKnowledgeTool, isPageActionTool, toolRunningPhrase } from '@/utils/toolDisplay'
import { notifyRoundtableToolCompleted } from '@/utils/roundtableNotifications'
import { useAgentActivityStore } from '@/stores/agentActivity'

import {
  type AdminCopilotMessage,
} from '@/api/adminCopilot'
import { isAgentMeshResponseDeferred, cancelAgentResponseRun, getAgentResponseSession, getAgentResponseSessionMessages, type AgentResponseSession, type AgentResponseImageAsset } from '@/api/agentResponses'
import { AgentSessionHistoryWindow } from '@/utils/agentSessionHistory'
import { isAdminSharedRoute } from '@/utils/adminSharedLayout'
import AssistantSurfaceSwitch from '@/components/ai/AssistantSurfaceSwitch.vue'
import {
  acknowledgeAgentMeshMessage,
  archiveAgentMeshSession,
  type AgentMeshMessage,
} from '@/api/agentMesh'
import { getAgentTeam, listAgentTeams, type AgentTeamDetail } from '@/api/agentTeams'
import { shouldRefreshAgentTeamDetail } from '@/utils/agentTeamPolling'
import { agentTeamReceiptKey, isScopedTerminalAgentTeam, terminalTeamReceiptsForFailedRun } from '@/utils/agentTeamFallback'
import { createProject, updateProject, deleteProject } from '@/api/project'
import { upload as uploadCodeFile } from '@/api/codeFile'
import { createWechatBindQr } from '@/api/adminAutoloop'
import QRCode from 'qrcode'
import AgentSessionSwitcher from '@/components/ai/AgentSessionSwitcher.vue'
import AuthenticatedChatImage from '@/components/ai/AuthenticatedChatImage.vue'
import PrismMascot from '@/components/ai/PrismMascot.vue'
import ThinkingCity from '@/components/ai/ThinkingCity.vue'
import AgentTeamLiveGraph from '@/components/ai/AgentTeamLiveGraph.vue'
import { useLiveAgentTeamPolling } from '@/composables/useLiveAgentTeamPolling'
import FloatingChatResizeHandles from '@/components/ai/FloatingChatResizeHandles.vue'
import ResponseApprovalCard from '@/components/ai/responses/ResponseApprovalCard.vue'
import ResponseInputCard from '@/components/ai/responses/ResponseInputCard.vue'
import ResponseToolTimeline from '@/components/ai/responses/ResponseToolTimeline.vue'
import XiaolingActionOverlay from '@/components/ai/XiaolingActionOverlay.vue'
import AgentTeamCard from '@/components/ai/AgentTeamCard.vue'
import AgentTeamSidePanel from '@/components/ai/AgentTeamSidePanel.vue'
import TaskCancelConfirm from '@/components/ai/TaskCancelConfirm.vue'
import AgentNavLink from '@/components/ai/AgentNavLink.vue'
import {
  extractAgentNavigations,
  isNavigationPathAllowed,
  renderAuthorizedAgentMarkdown,
} from '@/utils/agentNavigation'
import { requestXiaolingNavigation } from '@/utils/xiaolingNavigation'
import { useXiaolingNavigationGuard } from '@/composables/useXiaolingNavigationGuard'
import { mergeLocalNavigationMessages, type LocalNavigationAction } from '@/utils/agentLocalNavigation'
import { useUserStore } from '@/stores/user'
import type { AgentNavigateDirective } from '@/types/agentGuide'
import { streamResponses } from '@/utils/responsesStream'
import {
  applyResponseToolEvent,
  attachApprovalToToolCall,
  attachInputToToolCall,
  finishResponseToolCalls,
  isResponseToolEvent,
  responseToolCallsFromEvents,
  setResponseToolCallStatus,
  type ResponseToolCall,
  type ResponseToolCallStatus,
} from '@/utils/responsesTimeline'
import dayjs from 'dayjs'
import type {
  ButlerAlternativeOption,
  ButlerDenialRecovery,
  ResponseApprovalRequiredEvent,
  ResponseApprovalDecision,
  ResponseInputRequiredEvent,
  ResponseSensitiveResultEvent,
  ResponsesStreamHandle,
  ResponseStreamEvent,
} from '@/types/responses'
import { escalatePermissionToCouncil, fetchMyEscalations } from '@/api/butlerCouncil'
import { useButlerPrefs } from '@/composables/useButlerPrefs'
import {
  agentResponseSessionPollInterval,
  isAgentResponseSessionActive,
  isAgentResponseSessionOccupied,
  isAgentResponseSessionWaiting,
} from '@/utils/agentResponseSession'
import { normalizeAgentText } from '@/utils/agentText'
import { createAgentMeshBridge } from '@/utils/agentMeshBridge'
import {
  agentMeshToolCalls,
  findAgentMeshTimeline,
  isAgentMeshReceiptFromCancelledRun,
  settleAgentMeshTimeline,
} from '@/utils/agentMeshTimeline'
import { useAgentChatScope } from '@/composables/useAgentChatScope'
import { useSiteBrowserBridge } from '@/composables/useSiteBrowserBridge'
import { useXiaolingFloatingChatPosition } from '@/composables/useFloatingChatPosition'
import { actionableError } from '@/composables/withFeedback'
import { humanizeUserError } from '@/utils/friendlyError'
import { CHAT_IMAGE_MIME, useChatImages } from '@/composables/useChatImages'
import {
  autoTitleAgentChatSession,
  loadAgentChatDraft,
  loadAgentChatSnapshot,
  saveAgentChatDraft,
  saveAgentChatSnapshot,
  agentChatStorageKey,
  type AgentChatSessionMeta,
} from '@/utils/agentChatSessions'
import { ElMessage } from 'element-plus/es/components/message/index'

interface ChatEntry {
  id: string
  role: 'user' | 'assistant'
  time: string
  localAction?: LocalNavigationAction
  runId?: string
  /** 多模态:该条用户消息携带的图片 data URL(仅内存展示,不落本地快照) */
  images?: string[]
  /** 历史资产仅供鉴权展示，与发送给模型的images分离。 */
  imageAssets?: AgentResponseImageAsset[]
  assetOwnerId?: number
  payload: AdminCopilotMessage
  approval?: ResponseApprovalRequiredEvent & {
    status: 'pending' | 'submitting' | 'approved' | 'rejected'
  }
  inputRequest?: ResponseInputRequiredEvent & {
    answer: string
    answerSent?: boolean
    status: 'pending' | 'submitting' | 'answered'
  }
  toolCalls?: ResponseToolCall[]
  /** 审计四阶段进度(侦察→分析→验证→汇报),由 response.audit.progress 累积 */
  auditPhases?: Array<{ phase: string; label: string; message: string }>
  sensitiveResult?: ResponseSensitiveResultEvent
  /** 助手回复末尾解析出的"带我去"导航指令 */
  navigations?: AgentNavigateDirective[]
  /** Codex-style: 子Agent团队条目 */
  agentTeam?: {
    teamId: number
    title: string
    members: Array<{ name: string; role: string; status: string; address: string }>
    status: string
    startedAt?: string
    completedAt?: string
  }
  /** 团队终态回执的自动部分答复，用于幂等与会话恢复。 */
  teamFallback?: boolean
  autoResultKey?: string
  teamIds?: number[]
}


const ASSISTANT_NAME = '小菱 · 管理助手'
const MASCOT_NAME = '小菱'
const WELCOME_TEXT = `我是${MASCOT_NAME}，可以查看系统、处理审批、协作审查。`
const LEGACY_WELCOME_TEXT = `你好,我是${MASCOT_NAME},Prism 的唯一主控 Agent。我会按当前登录账号权限处理代码审查、安全审计、Agent 团队协作、审批与管理运维;子 Agent 只负责我派发的专项任务,写操作仍走现有审批流程。点击「+」可开新对话,多个任务并行处理。`
function isWelcomeText(content: string): boolean {
  return content.trim() === WELCOME_TEXT || content.trim() === LEGACY_WELCOME_TEXT
}
const LEGACY_SESSION_KEY = 'prism-admin-copilot-session'
const legacySessionKey = computed(() => `${LEGACY_SESSION_KEY}:${userStore.profile?.id ?? 'anonymous'}`)
const PANEL_POSITION_KEY = 'prism-floating-chat-position:admin'
const COMPACT_DESKTOP_MIN_WIDTH = 1100
const COMPACT_DESKTOP_MAX_WIDTH = 1366
const COMPACT_DESKTOP_MIN_HEIGHT = 520
const COMPACT_DESKTOP_ACTION_GUTTER = 360

const router = useRouter()
const visible = ref(false)
const adminHeaderTriggerSlot = shallowRef<HTMLElement | null>(null)
let adminHeaderTriggerObserver: MutationObserver | undefined
const currentPath = computed(() => router?.currentRoute?.value?.path || window.location.pathname)
const shouldUseAdminHeaderTrigger = computed(() => isAdminSharedRoute(currentPath.value))
const useAdminHeaderTrigger = computed(() => (
  shouldUseAdminHeaderTrigger.value && adminHeaderTriggerSlot.value !== null
))
const triggerTeleportTarget = computed(() => useAdminHeaderTrigger.value ? adminHeaderTriggerSlot.value! : 'body')
const loading = ref(false)
const showTyping = ref(false)
const butlerPrefsOpen = ref(false)
const { butlerPrefs, hasCustomButlerPrefs, isSilentCursorMode } = useButlerPrefs()

interface MyEscalationReceipt {
  id: number
  permission: string
  status: string
  channel_scope: string
  enterprise_id: number | null
  resolved_by_name?: string | null
  resolution_note?: string
  resolved_at?: string | null
  create_time: string
}

const myEscalationsOpen = ref(false)
const myEscalationsLoading = ref(false)
const myEscalations = ref<MyEscalationReceipt[]>([])
const myEscalationsError = ref('')

function escalationStatusLabel(status: string): string {
  if (status === 'resolved') return '已协助处理'
  if (status === 'rejected') return '暂不放行'
  return '待处理'
}

async function loadMyEscalations(): Promise<void> {
  myEscalationsLoading.value = true
  myEscalationsError.value = ''
  try {
    const items = await fetchMyEscalations(10)
    myEscalations.value = Array.isArray(items) ? items : []
  } catch {
    myEscalationsError.value = '暂时无法获取转交回执，请稍后重试'
  } finally {
    myEscalationsLoading.value = false
  }
}

function toggleButlerPrefs(): void {
  const next = !butlerPrefsOpen.value
  butlerPrefsOpen.value = next
  if (next) myEscalationsOpen.value = false
}

function toggleMyEscalations(): void {
  const next = !myEscalationsOpen.value
  myEscalationsOpen.value = next
  if (next) {
    butlerPrefsOpen.value = false
    void loadMyEscalations()
  }
}

function exportConversationMarkdown(): void {
  const rows = messages.value.filter(entry => entry.payload.type === 'text' && entry.payload.content && !isWelcomeText(entry.payload.content))
  if (!rows.length) {
    ElMessage.info('当前对话暂无可导出的正文内容')
    return
  }
  const lines = [
    '# 小菱管理助手对话记录',
    '',
    `- 导出时间：${dayjs().format('YYYY-MM-DD HH:mm:ss')}`,
    `- 会话编号：${sessionId.value || '当前会话'}`,
    '',
    '---',
    '',
  ]
  for (const entry of rows) {
    const content = entry.payload.type === 'text' ? (entry.payload.content || '').trim() : ''
    if (!content) continue
    lines.push(entry.role === 'user' ? '## 管理员' : '## 小菱 · 管理助手', '', content, '')
    if (entry.toolCalls?.length) {
      lines.push('**执行步骤：**')
      for (const tc of entry.toolCalls) {
        const note = tc.subject || tc.resultPreview
        lines.push(`- \`${tc.name}\` · ${tc.status}${note ? `：${note}` : ''}`)
      }
      lines.push('')
    }
    lines.push('---', '')
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `prism-admin-xiaoling-${dayjs().format('YYYYMMDD-HHmmss')}.md`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
  ElMessage.success('已导出 Markdown 对话记录')
}

const escalatingAdminDenialKeys = reactive(new Set<string>())
const escalatedAdminDenialKeys = reactive(new Set<string>())

function openButlerCouncil(): void {
  void router.push('/butler-council')
}

async function handleAdminDenialAlternative(alt: ButlerAlternativeOption, recovery?: ButlerDenialRecovery, denialKey = ''): Promise<void> {
  const kind = alt.action_kind || (alt.route ? 'navigate' : 'ask_butler')
  const target = alt.target || alt.route || ''
  if (kind === 'navigate' && target && isNavigationPathAllowed(router, target, userStore)) {
    void router.push(target)
    return
  }
  if (kind === 'copy_command' && target) {
    void navigator.clipboard?.writeText(target)
    ElMessage.success('已复制建议说明到剪贴板')
    return
  }
  if (kind === 'escalate_council') {
    const key = denialKey || `${recovery?.permission || target}`
    if (escalatingAdminDenialKeys.has(key) || escalatedAdminDenialKeys.has(key)) return
    escalatingAdminDenialKeys.add(key)
    try {
      const pathMatch = router.currentRoute.value.path.match(/\/enterprises\/(\d+)/)
      const enterpriseId = pathMatch ? Number(pathMatch[1]) : undefined
      const res = await escalatePermissionToCouncil({
        permission: recovery?.permission || target || 'restricted_action',
        reason: recovery?.reason_plain || recovery?.butler_message || recovery?.message || '',
        handoff_template: recovery?.handoff_template || '',
        ...(enterpriseId ? { enterprise_id: enterpriseId } : {}),
      })
      escalatedAdminDenialKeys.add(key)
      ElMessage.success(res.deduped ? '30 秒内已投递过同类协同请求，管理员正在处理' : '已将协助请求投递至管理员小菱协同群')
      void loadMyEscalations()
    } catch {
      ElMessage.warning('暂未投递成功，已复制申请模板，可直接联系管理员')
      if (recovery?.handoff_template) void navigator.clipboard?.writeText(recovery.handoff_template)
    } finally {
      escalatingAdminDenialKeys.delete(key)
    }
    return
  }
  inputText.value = target || alt.description || `请用我有权限的方式协助完成：${alt.label}`
  void nextTick(() => chatInputRef.value?.focus())
}
/** 思考城市(想法可视化)展开态:默认收起，按需查看静态详情 */
const thinkingCityOpen = ref(false)
const inputText = ref('')
const chatInputRef = ref<HTMLTextAreaElement | null>(null)
const uploading = ref(false)
/** 上传进度:completed/total 驱动进度条,phase 描述当前阶段(与用户端对齐)。 */
const uploadProgress = ref({ completed: 0, total: 0, phase: '' })

function setUploadProgress(phase: string, completed: number, total: number): void {
  uploadProgress.value = { phase, completed, total }
}

function resetUploadProgress(): void {
  uploadProgress.value = { completed: 0, total: 0, phase: '' }
}

const uploadStatusVisible = computed(() => uploading.value && Boolean(uploadProgress.value.phase))
const uploadPercent = computed(() => {
  const { completed, total } = uploadProgress.value
  return total > 0 ? Math.round((completed / total) * 100) : 0
})
const dragActive = ref(false)
const imageInput = ref<HTMLInputElement>()
const unreadAlerts = ref(0)
const reportedAlertKeys = new Set<string>()

function markUnreadAlert(key?: string): void {
  if (key) {
    if (reportedAlertKeys.has(key)) return
    if (reportedAlertKeys.size >= 200) {
      const oldest = reportedAlertKeys.values().next().value
      if (oldest !== undefined) reportedAlertKeys.delete(oldest)
    }
    reportedAlertKeys.add(key)
  }
  if (!visible.value) unreadAlerts.value += 1
}
const props = withDefaults(defineProps<{ showLauncher?: boolean }>(), { showLauncher: true })
const emit = defineEmits<{ 'unread-change': [count: number]; 'switch-surface': [surface: 'user' | 'admin'] }>()
watch(unreadAlerts, count => emit('unread-change', count), { immediate: true })
const messageArea = ref<HTMLElement | null>(null)
const {
  panelRef, style: panelStyle, dragging, resizing, restoreOrAnchor,
  beginDrag, beginResize, resizeByKeyboard, moveDrag, endDrag,
} = useXiaolingFloatingChatPosition('admin')
const expandedTables = ref<Set<string>>(new Set())

function compactDesktopAnchor(panel: HTMLElement): { left: number; top: number } | null {
  if (
    window.innerWidth < COMPACT_DESKTOP_MIN_WIDTH
    || window.innerWidth > COMPACT_DESKTOP_MAX_WIDTH
    || window.innerHeight <= COMPACT_DESKTOP_MIN_HEIGHT
  ) return null
  const panelWidth = panel.offsetWidth || 370
  const panelHeight = panel.offsetHeight || 560
  return {
    left: Math.max(12, window.innerWidth - panelWidth - COMPACT_DESKTOP_ACTION_GUTTER),
    top: Math.max(12, window.innerHeight - panelHeight - 24),
  }
}

function restorePanelPosition(): void {
  const panel = panelRef.value
  if (!panel) return
  const compactAnchor = compactDesktopAnchor(panel)
  let hasSavedPosition = false
  try {
    hasSavedPosition = window.localStorage.getItem(PANEL_POSITION_KEY) !== null
  } catch { /* 存储不可用时回退到原始停靠逻辑 */ }

  if (compactAnchor && !hasSavedPosition) {
    try {
      // 借用现有浮窗坐标入口注入一次性默认点，不把自动停靠写成用户偏好。
      window.localStorage.setItem(PANEL_POSITION_KEY, JSON.stringify(compactAnchor))
      restoreOrAnchor()
      window.localStorage.removeItem(PANEL_POSITION_KEY)
      return
    } catch { /* 交给原有位置算法 */ }
  }

  restoreOrAnchor()
}

function handlePanelViewportResize(): void {
  syncAdminHeaderTriggerSlotPresence()
  if (!visible.value) return
  restorePanelPosition()
}

/**
 * 管理壳挂载后，将入口绑定到页头的实际 DOM 节点。
 */
function syncAdminHeaderTriggerSlotPresence(): void {
  const shouldUseHeader = shouldUseAdminHeaderTrigger.value
  adminHeaderTriggerSlot.value = shouldUseHeader ? document.getElementById('admin-copilot-trigger-slot') : null
  if (!shouldUseHeader) {
    adminHeaderTriggerObserver?.disconnect()
    adminHeaderTriggerObserver = undefined
    return
  }
  if (!adminHeaderTriggerObserver && document.body) {
    adminHeaderTriggerObserver = new MutationObserver(syncAdminHeaderTriggerSlotPresence)
    adminHeaderTriggerObserver.observe(document.body, { childList: true, subtree: true })
  }
}

watch(shouldUseAdminHeaderTrigger, syncAdminHeaderTriggerSlotPresence, { flush: 'post' })

const messages = ref<ChatEntry[]>([])
const historyWindow = new AgentSessionHistoryWindow()
const historyHasMore = ref(false)
const historyLoading = ref(false)
let latestHistorySession: AgentResponseSession | null = null
const sessionRun = ref<AgentResponseSession['run']>(null)
const cancelledResponseRunIds = reactive(new Set<string>())
const stopRequestedResponseRunIds = reactive(new Set<string>())
const cancellingResponseRunIds = reactive(new Set<string>())
const pendingCancelledRunReceipts = new Map<string, Set<string>>()
const sessionRestoring = ref(true)
const sessionPollError = ref('')
const sessionLastPolledAt = ref('')
const agentTeams = ref<AgentTeamDetail[]>([])
const agentTeamLoading = ref(false)
const agentTeamError = ref('')
let agentTeamRefreshGeneration = 0
const selectedTeamId = ref<number | null>(null)
const TERMINAL_TEAM_STATUSES = new Set(['completed', 'failed', 'blocked', 'cancelled', 'expired'])
const activeThinkingTeamIds = computed(() => (
  agentTeams.value
    .filter((team) => !TERMINAL_TEAM_STATUSES.has(team.status))
    .map((team) => team.team_id)
))
const thinkingCityActive = computed(() => showTyping.value || activeThinkingTeamIds.value.length > 0)
const liveGraphTeams = computed(() => {
  const active = agentTeams.value.filter(team => !TERMINAL_TEAM_STATUSES.has(team.status))
  return active.length ? active : agentTeams.value.slice(0, 1)
})
const teamForming = computed(() => loading.value && ['create_agent_team', 'user_execute_capability', 'admin_execute_capability'].includes(lastActiveToolName.value))
function openTeamPanel(teamId: number): void { selectedTeamId.value = teamId }

async function handleAskMember({ teamId, name, address }: { teamId: number; name: string; address: string }): Promise<void> {
  selectedTeamId.value = null
  inputText.value = `请向团队 #${teamId} 的子 Agent「${name}」（目标地址：${address}）发送补充要求：`
  await nextTick()
  const enabled = !loading.value && !uploading.value && !sessionRestoring.value && !sessionBusy.value
  if (enabled) {
    chatInputRef.value?.focus()
    return
  }
  const stop = watch(
    [loading, uploading, sessionRestoring, sessionBusy],
    () => {
      const canFocus = !loading.value && !uploading.value && !sessionRestoring.value && !sessionBusy.value
      if (!canFocus) return
      stop()
      nextTick(() => chatInputRef.value?.focus())
    },
  )
}
const userStore = useUserStore()
const chatStorageKey = computed(() => agentChatStorageKey('admin', userStore.profile?.id))
/** 管理端同样点亮全局彩框/虚拟鼠标:小菱替管理员操作页面时的实况反馈。 */
const activityStore = useAgentActivityStore()

const sessionId = ref('')
const captureNavigation = useXiaolingNavigationGuard(router, () => sessionId.value)
const siteBrowser = useSiteBrowserBridge({ surface: 'admin', sessionId: () => sessionId.value,
  runId: () => sessionRun.value?.run_id || '', status: () => sessionRun.value?.status || '',
  isStopped: () => {
    const runId = sessionRun.value?.run_id || ''
    return isResponseRunResumeBlocked(runId) || cancellingResponseRunIds.has(runId)
  }, router })
const chatAccountEpoch = ref(0)
const chatScope = useAgentChatScope(() => userStore.profile?.id, () => userStore.token, () => sessionId.value)
const switcherRef = ref<InstanceType<typeof AgentSessionSwitcher> | null>(null)
const meshSessions = ref<AgentChatSessionMeta[]>([])
const backgroundBusySessions = new Set<string>()
const lastActiveToolName = ref('')
const runningSinceMs = ref<number | null>(null)
const sandboxProgress = ref('')
const cancelPromptVisible = ref(false)
const nowTickMs = ref(Date.now())
const runningElapsedLabel = computed(() => {
  if (runningSinceMs.value === null) return ''
  const total = Math.max(0, Math.floor((nowTickMs.value - runningSinceMs.value) / 1000))
  const mm = Math.floor(total / 60)
  const ss = String(total % 60).padStart(2, '0')
  return `${mm}:${ss}`
})

let activeResponse: ResponsesStreamHandle | null = null
const responseStreams = new Map<string, { sessionId: string; runId: string; handle: ResponsesStreamHandle }>()
let restoreGeneration = 0
let sessionPollTimer: number | undefined
let sessionPollStopped = false
let sessionPollGeneration = 0
let sessionSnapshotSignature = ''
let sessionPollFailures = 0
const reconnectHint = ref(false)
let reconnectHintTimer: number | undefined
const sessionBusy = computed(() => isAgentResponseSessionOccupied(sessionRun.value?.status))

/** 尚未收到 created 的提交只保留在当前会话内存中，确认服务端状态后才能重发。 */
const unconfirmedStart = ref<{ payload: Record<string, unknown>; previousRunId: string | null } | null>(null)
const retryChecking = ref(false)
let submissionGeneration = 0
function clearUnconfirmedStart(): void {
  submissionGeneration += 1
  unconfirmedStart.value = null
  retryChecking.value = false
}
watch([sessionId, () => userStore.profile?.id], clearUnconfirmedStart, { flush: 'sync' })

/** 失败/未完成/超轮数的运行可手动重试（回退策略入口） */
const canRetryRun = computed(() => {
  const status = sessionRun.value?.status
  return Boolean((unconfirmedStart.value || (status && ['failed', 'incomplete', 'max_rounds_exceeded'].includes(status)))
    && !loading.value && !retryChecking.value && !sessionRestoring.value)
})

/** 吉祥物与标题栏共享的 agent 状态:运行中/等待用户/空闲 */
const mascotStatus = computed<'idle' | 'thinking' | 'working' | 'waiting' | 'error'>(() => {
  const status = sessionRun.value?.status
  if (loading.value || isAgentResponseSessionActive(status)) {
    const hasActiveTool = Boolean(lastActiveToolName.value) || messages.value.some((message) => (
      message.toolCalls?.some((call) => ['running', 'processing', 'queued'].includes(call.status))
    ))
    return hasActiveTool ? 'working' : 'thinking'
  }
  if (isAgentResponseSessionWaiting(status)) return 'waiting'
  if (status && ['failed', 'incomplete', 'max_rounds_exceeded'].includes(status)) return 'error'
  return 'idle'
})
const runStatusLabel = computed(() => (
  ({ idle: '空闲', thinking: '思考中', working: '运行中', waiting: '等待你操作', error: '遇到问题' })[mascotStatus.value]
))
/** 页面操作类工具运行中时显示全屏彩框与虚拟鼠标。 */
const pageActionActive = computed(() => (
  ['thinking', 'working'].includes(mascotStatus.value)
  && isPageActionTool(lastActiveToolName.value)
  && !isSilentCursorMode.value
))
const canSend = computed(() => (
  (inputText.value.trim().length > 0 || pendingImages.value.length > 0)
  && !loading.value
  && !readingImages.value
  && !retryChecking.value
  && !sessionRestoring.value
  && !sessionBusy.value
))

const meshBridge = createAgentMeshBridge({
  surface: 'admin',
  getSessionId: () => sessionId.value,
  getTitle: () => meshSessions.value.find((item) => item.id === sessionId.value)?.title ?? '小菱管理员对话',
  getSessions: () => meshSessions.value,
  getActiveRun: () => sessionRun.value,
  isBusy: isMeshSessionBusy,
  onMessage: handleMeshMessage,
  // 运维巡检简报默认只作为告警证据留存;打开会话不自动消耗模型额度。
  shouldAutoProcess: (message) => message.payload?.patrol_kind !== 'jarvis',
  onDeferredMessage: async (message, targetSessionId) => {
    const scopeCurrent = chatScope.captureAccount()
    if (message.payload?.patrol_kind !== 'jarvis') return false
    try {
      await acknowledgeAgentMeshMessage(
        'admin',
        targetSessionId,
        message.message_id,
        'completed',
        '运维巡检简报已记入告警;成本保护已阻止自动模型调用,请管理员明确发起核验。',
      )
      if (!scopeCurrent()) return false
      const evidence = message.payload?.evidence
      if (Array.isArray(evidence)) {
        for (const item of evidence) {
          if (item?.id != null && ['high', 'critical'].includes(item.severity)) {
            markUnreadAlert(`patrol:${item.id}`)
          }
        }
      }
      return true
    } catch {
      return false
    }
  },
  // 会话被服务端归档(空会话定时清理/他端删除)后,让切换器重新收敛列表并剔除它
  onSessionGone: (goneSessionId) => { void switcherRef.value?.removeGoneSession(goneSessionId) },
})

function isLoggingOut(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__prismLogoutInProgress)
}

function welcomeEntry(): ChatEntry {
  return { ...assistantEntry({ type: 'text', content: WELCOME_TEXT, status: 'completed' }), time: '' }
}

/** 空状态快捷问题:点击填入并直接发送,降低首次使用成本。 */
const QUICK_QUESTIONS = ['查看系统运行状态', '检查待审批事项', '生成平台报表']
function askQuickQuestion(question: string): void {
  if (loading.value || sessionRestoring.value || sessionBusy.value) return
  inputText.value = question
  void sendMessage()
}

/** 把当前会话的关键上下文写入本地快照,供切换会话与忙碌标记使用。 */
function persistSnapshot(): void {
  if (!sessionId.value) return
  saveAgentChatSnapshot(sessionId.value, {
    messages: messages.value.map((entry) => ({
      role: entry.role,
      content: entry.payload.content ?? '',
      teamIds: entry.teamIds?.length ? [...entry.teamIds] : undefined,
      teamFallback: entry.teamFallback,
      autoResultKey: entry.autoResultKey,
      localAction: entry.localAction,
    })),
    runStatus: sessionRun.value?.status ?? null,
    updatedAt: Date.now(),
  }, chatStorageKey.value)
}

function rememberCurrentDraft(): void {
  if (!sessionId.value) return
  saveAgentChatDraft(sessionId.value, inputText.value, chatStorageKey.value)
}

watch(inputText, (draft) => saveAgentChatDraft(sessionId.value, draft, chatStorageKey.value), { flush: 'sync' })

/** 清理当前会话的运行视图，避免步骤、进度和详情状态串入空会话。 */
function resetSessionRuntime(): void {
  loading.value = false
  showTyping.value = false
  lastActiveToolName.value = ''
  runningSinceMs.value = null
  sandboxProgress.value = ''
  cancelPromptVisible.value = false
  thinkingCityOpen.value = false
  selectedTeamId.value = null
  expandedTables.value = new Set()
}

/** 会话切换:中止本地流视图与轮询,清空后展示欢迎语并恢复目标会话。 */
async function handleSessionSelect(nextSessionId: string): Promise<void> {
  // 切换器重挂载等场景会重复发出当前会话的 select:避免中断正在运行的流;
  // 但若当前没有活动流且未在恢复中,重新拉一次快照兜底,防止恢复被跳过后界面停在空态。
  if (nextSessionId === sessionId.value) {
    if (!loading.value && !sessionRestoring.value && !activeResponse && !isLoggingOut()) {
      restoreGeneration += 1
      void restoreSession(restoreGeneration)
    }
    return
  }
  // 旧会话若在流式/运行中,保持其快照忙碌标记;服务端运行不受影响,可稍后切回接管。
  const wasBusy = isAgentResponseSessionOccupied(sessionRun.value?.status)
  // 面板重建后内存是初始空状态,不能用它覆盖已有快照;
  // 仅当当前会话有真实内容(非欢迎语)或运行状态时才持久化。
  const hasRealContent = messages.value.some((entry) => {
    const content = entry.payload.content ?? ''
    return content.trim().length > 0 && !isWelcomeText(content)
  })
  if (hasRealContent || sessionRun.value?.status) persistSnapshot()
  rememberCurrentDraft()
  if (wasBusy) switcherRef.value?.setBusy(sessionId.value, true)
  activityStore.suppressSessionTargets('admin', sessionId.value)
  activeResponse = null
  agentTeamRefreshGeneration += 1
  sessionPollStopped = true
  invalidateSessionPoll()
  sessionPollStopped = false
  sessionSnapshotSignature = ''
  historyWindow.reset('')
  latestHistorySession = null
  historyHasMore.value = false
  historyLoading.value = false
  sessionId.value = nextSessionId
  const scopeCurrent = chatScope.capture()
  // 每个会话独立保留草稿；页面刷新或跨布局后切回仍可继续编辑。
  inputText.value = loadAgentChatDraft(nextSessionId, chatStorageKey.value)
  sessionPollFailures = 0
  sessionPollError.value = ''
  sessionLastPolledAt.value = ''
  sessionRun.value = null
  agentTeams.value = []
  agentTeamLoading.value = false
  agentTeamError.value = ''
  resetSessionRuntime()
  activityStore.clear('admin', '')
  sessionRestoring.value = true
  messages.value = [welcomeEntry()]
  await forceScrollToBottom()
  if (!scopeCurrent()) return
  if (!isLoggingOut()) void restoreSession()
}

/** 切换器初始化后补同步一次忙碌状态,避免初始化竞态导致标记丢失。 */
function handleSwitcherReady(metas: AgentChatSessionMeta[]): void {
  meshSessions.value = metas
  syncBusy()
  if (!isLoggingOut()) void meshBridge.syncNow()
}

function syncBusy(): void {
  // loading 阶段 response.created 尚未到达时也保持忙碌标记,避免打开新对话误切走。
  const busy = loading.value || isAgentResponseSessionOccupied(sessionRun.value?.status)
  if (!busy) backgroundBusySessions.delete(sessionId.value)
  switcherRef.value?.setBusy(sessionId.value, busy)
}

function isMeshSessionBusy(targetSessionId: string): boolean {
  if (targetSessionId === sessionId.value) {
    return loading.value || sessionRestoring.value || sessionBusy.value
  }
  if (backgroundBusySessions.has(targetSessionId)) return true
  return isAgentResponseSessionOccupied(loadAgentChatSnapshot(targetSessionId, chatStorageKey.value)?.runStatus)
}

function now(): string {
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date())
}

function assistantEntry(payload: AdminCopilotMessage, images?: string[]): ChatEntry {
  return {
    id: crypto.randomUUID(),
    role: 'assistant',
    time: now(),
    images: images?.length ? images : undefined,
    payload,
  }
}

/** 错误留在消息流:失败/停止时追加带操作入口的错误卡片,Toast 之外留痕。 */
function appendErrorCard(
  content: string,
  metadata: { retryable?: boolean; nextAction?: string; requestId?: string; notifyUnread?: boolean } = {},
): void {
  const friendly = humanizeUserError(content, metadata.nextAction)
  messages.value.push(assistantEntry({
    type: 'error',
    content: friendly.message,
    collapsed: false,
    retryable: metadata.retryable,
    next_action: friendly.nextAction,
    request_id: metadata.requestId,
  }))
  const sessionKey = sessionId.value || 'unknown-session'
  const normalizedContent = friendly.message.trim().replace(/\s+/g, ' ')
  const incidentKey = metadata.requestId
    ? 'request:' + metadata.requestId
    : sessionRun.value?.run_id
      ? 'run:' + sessionRun.value.run_id + ':' + normalizedContent
      : 'message:' + sessionKey + ':' + normalizedContent
  if (metadata.notifyUnread !== false) markUnreadAlert('error:' + incidentKey)
  void scrollToBottom()
}

/** 错误卡「重试」入口:复用头部「重试运行」逻辑。 */
function retryFromErrorCard(): void {
  void retryRun()
}

/** 错误卡「新建对话」入口:交给会话切换器创建并切换。 */
function startNewChat(): void {
  switcherRef.value?.createSession()
}

function userEntry(content: string, images?: string[]): ChatEntry {
  return {
    id: crypto.randomUUID(),
    role: 'user',
    time: now(),
    images: images?.length ? images : undefined,
    payload: { type: 'text', content },
  }
}

function clearSessionPoll(): void {
  if (sessionPollTimer !== undefined) {
    window.clearTimeout(sessionPollTimer)
    sessionPollTimer = undefined
  }
}

function invalidateSessionPoll(): void {
  sessionPollGeneration += 1
  clearSessionPoll()
}

/** 团队账本是服务端事实源;会话恢复和每次轮询都重新读取当前会话的最新团队。 */
async function refreshAgentTeam(generation?: number): Promise<void> {
  const scopeCurrent = chatScope.capture()
  if (!sessionId.value) return
  const requestGeneration = ++agentTeamRefreshGeneration
  const requestedSessionId = sessionId.value
  const isCurrent = (): boolean => scopeCurrent() && requestedSessionId === sessionId.value
    && requestGeneration === agentTeamRefreshGeneration
    && (generation === undefined || generation === sessionPollGeneration)
  agentTeamLoading.value = true
  try {
    const listed = await listAgentTeams({ surface: 'admin', session_id: requestedSessionId, limit: 20 })
    if (!isCurrent()) return
    if (!listed.items.length) {
      agentTeams.value = []
      agentTeamError.value = ''
      return
    }
    const cachedById = new Map<number, AgentTeamDetail>(
      agentTeams.value.map((team) => [team.team_id, team]),
    )
    const requested = listed.items.filter((item) => shouldRefreshAgentTeamDetail(item, cachedById.get(item.team_id)))
    const settled = await Promise.allSettled(requested.map((item) => getAgentTeam(item.team_id)))
    if (!scopeCurrent()) return
    if (!isCurrent()) return
    const details = settled
      .filter((result): result is PromiseFulfilledResult<AgentTeamDetail> => result.status === 'fulfilled')
      .map((result) => result.value)
    for (const team of details) notifyVerifiedTeamPageActions(team, userStore.profile?.id)
    const failedCount = settled.length - details.length
    if (!details.length && failedCount) throw new Error('团队详情暂时无法同步')
    const currentById = new Map<number, AgentTeamDetail>(
      agentTeams.value.map((team) => [team.team_id, team]),
    )
    for (const team of details) currentById.set(team.team_id, team)
    agentTeams.value = listed.items
      .map((item) => currentById.get(item.team_id))
      .filter((team): team is AgentTeamDetail => team !== undefined)
    agentTeamError.value = failedCount ? `${failedCount} 个团队状态暂时未同步，已保留对应团队上次成功状态` : ''
  } catch {
    if (!scopeCurrent()) return
    if (isCurrent()) agentTeamError.value = '团队状态同步暂时中断'
  } finally {
    if (isCurrent()) agentTeamLoading.value = false
  }
}

useLiveAgentTeamPolling({
  active: () => loading.value,
  scope: () => sessionId.value ? `${userStore.profile?.id ?? 'anonymous'}:${sessionId.value}` : '',
  refresh: refreshAgentTeam,
})

function scheduleSessionPoll(immediate = false): void {
  clearSessionPoll()
  if (sessionPollStopped || !sessionId.value) return
  const generation = sessionPollGeneration
  // 网络抖动时指数退避,恢复后立即重试;活跃任务仍保持秒级反馈。
  const base = agentTeams.value.some(team => ['queued', 'running', 'verifying'].includes(team.status))
    ? 1000 : agentResponseSessionPollInterval(sessionRun.value?.status)
  const backoff = Math.min(sessionPollFailures, 3)
  const delay = immediate ? 0 : base * (2 ** backoff)
  sessionPollTimer = window.setTimeout(() => {
    sessionPollTimer = undefined
    void pollSessionSnapshot(generation)
  }, delay)
}

function pendingEntry(session: AgentResponseSession, restoredTime: string): ChatEntry | null {
  const pending = session.pending
  if (!pending) return null
  const toolCalls: ResponseToolCall[] = []
  const target = assistantEntry({ type: 'text', content: '', status: 'completed' })
  target.time = restoredTime
  target.runId = session.run?.run_id
  target.toolCalls = toolCalls
  if (pending.type === 'response.approval.required') {
    attachApprovalToToolCall(toolCalls, pending.call_id, pending.tool_name, pending.arguments)
    target.approval = { ...pending, status: 'pending' }
  } else {
    attachInputToToolCall(toolCalls, pending)
    target.inputRequest = { ...pending, answer: '', status: 'pending' }
  }
  return target
}

function restoredEntries(session: AgentResponseSession, restoredTime: string): ChatEntry[] {
  // 早期版本曾把本地欢迎语带入模型上下文并被服务端持久化,恢复时去重
  const serverEntries: ChatEntry[] = session.messages
    .filter((message) => !isWelcomeText(message.content))
    .map((message) => {
      if (message.role !== 'assistant') {
        return {
          id: crypto.randomUUID(),
          role: message.role,
          time: restoredTime,
          imageAssets: message.image_assets,
          assetOwnerId: userStore.profile?.id,
          payload: { type: 'text' as const, content: message.content },
        }
      }
      const { cleaned, directives } = extractAgentNavigations(message.content, router)
      return {
        id: crypto.randomUUID(),
        role: message.role,
        time: restoredTime,
        payload: { type: 'text' as const, content: compactOutsideCodeBlocks(cleaned) },
        navigations: directives.length ? directives : undefined,
      }
    })
  const restored = serverEntries
  const toolCalls = [
    ...agentMeshToolCalls(session.mesh_messages, `session:admin:${session.session_id}`),
    ...responseToolCallsFromEvents(session.events),
  ]
  if (toolCalls.length) {
    const timeline: ChatEntry = {
      ...assistantEntry({ type: 'text', content: '', status: 'completed' }),
      time: restoredTime,
      runId: session.run?.run_id,
      toolCalls,
    }
    let conclusionIndex = -1
    for (let index = restored.length - 1; index >= 0; index -= 1) {
      if (restored[index].role === 'assistant' && restored[index].payload.content?.trim()) {
        conclusionIndex = index
        break
      }
    }
    restored.splice(conclusionIndex >= 0 ? conclusionIndex : restored.length, 0, timeline)
  }
  // 非终态或已取消运行:展示模型尚未落库为完整消息的结论文本(取消原因/回滚提示)。
  const partialOutput = session.run?.output_text?.trim()
  if (
    partialOutput
    && (isAgentResponseSessionOccupied(session.run?.status) || session.run?.status === 'cancelled')
  ) {
    const lastAssistant = [...restored].reverse().find(
      (entry) => entry.role === 'assistant' && entry.payload.content?.trim(),
    )
    if (!lastAssistant || lastAssistant.payload.content?.trim() !== partialOutput) {
      restored.push({
        ...assistantEntry({ type: 'text', content: partialOutput, status: 'completed' }),
        time: restoredTime,
      })
    }
  }
  return mergeLocalNavigationEntries(restored, session.session_id, restoredTime)
}

function mergeLocalNavigationEntries(entries: ChatEntry[], targetSessionId: string, time = ''): ChatEntry[] {
  return mergeLocalNavigationMessages(entries,
    loadAgentChatSnapshot(targetSessionId, chatStorageKey.value)?.messages ?? [],
    entry => ({ role: entry.role, content: entry.payload.content ?? '', localAction: entry.localAction }),
    message => ({
      id: crypto.randomUUID(), role: message.role === 'user' ? 'user' as const : 'assistant' as const,
      time, payload: { type: 'text' as const, content: message.content }, localAction: message.localAction,
    }))
}

function withLoadedHistory(session: AgentResponseSession): AgentResponseSession {
  const page = session.history_page ?? {
    oldest_message_index: 0, total: session.messages.length, has_more: false,
  }
  historyWindow.apply(`${chatStorageKey.value}:${session.session_id}`, { ...page, messages: session.messages })
  historyHasMore.value = historyWindow.hasMore
  latestHistorySession = session
  return { ...session, messages: historyWindow.messages }
}

async function loadOlderHistory(): Promise<void> {
  if (!historyHasMore.value || historyLoading.value || loading.value || sessionRestoring.value || sessionBusy.value) return
  const scopeCurrent = chatScope.capture()
  const requestedSessionId = sessionId.value
  const before = historyWindow.oldestMessageIndex
  const area = messageArea.value
  const oldHeight = area?.scrollHeight ?? 0
  const oldTop = area?.scrollTop ?? 0
  historyLoading.value = true
  try {
    const page = await getAgentResponseSessionMessages('admin', requestedSessionId, before)
    if (!scopeCurrent() || requestedSessionId !== sessionId.value) return
    historyWindow.apply(`${chatStorageKey.value}:${requestedSessionId}`, page)
    historyHasMore.value = historyWindow.hasMore
    if (latestHistorySession) {
      messages.value = [welcomeEntry(), ...restoredEntries({ ...latestHistorySession, messages: historyWindow.messages }, '')]
      await nextTick()
      if (area) area.scrollTop = oldTop + area.scrollHeight - oldHeight
    }
  } catch (error) {
    if (scopeCurrent()) ElMessage.error(actionableError(error, '读取更早消息失败').message)
  } finally {
    if (scopeCurrent()) historyLoading.value = false
  }
}

function applySessionSnapshot(session: AgentResponseSession): void {
  sessionRun.value = session.run
  if (session.run?.status === 'cancelled' && session.run.run_id) cancelledResponseRunIds.add(session.run.run_id)
  if (!loading.value) showTyping.value = isAgentResponseSessionActive(session.run?.status)
  scheduleSessionPoll()

  const signature = JSON.stringify({
    run: session.run,
    messages: session.messages,
    events: session.events,
    mesh_messages: session.mesh_messages,
    pending: session.pending,
  })
  const emptySession = !session.run && !session.pending && !session.messages.length
    && !(session.history_page?.total) && !(session.events?.length) && !(session.mesh_messages?.length)
  // 空快照即使签名未变，也必须收掉上次流式事件留下的步骤。
  if (signature === sessionSnapshotSignature && !emptySession) return
  // Streaming owns the live DOM. Apply a poll snapshot after it settles so a
  // stale database read cannot erase text that is still arriving over SSE.
  if (loading.value) return
  // created 尚未确认时，服务端空态不能抹掉真实提交及其未送达提示。
  if (emptySession && unconfirmedStart.value) return
  if (emptySession) resetSessionRuntime()
  const displaySession = withLoadedHistory(session)
  sessionSnapshotSignature = signature
  // 检查点没有逐条发送时间，不能把整轮同步时间冒充历史消息时间。
  const restoredTime = ''
  const restored = restoredEntries(displaySession, restoredTime)
  // 权威空态也整体重建；本地导航回执仍由 restoredEntries 合并保留。
  if (restored.length || emptySession) messages.value = [welcomeEntry(), ...restored]
  const pending = pendingEntry(session, restoredTime)
  if (pending) messages.value.push(pending)
  // 失败/取消终态:把失败原因留在消息流,否则用户只见历史而不知道上次没做完
  const failedStatus = session.run?.status
  const failedError = (session.run?.error ?? '').trim()
  if (
    (failedStatus === 'failed' || failedStatus === 'incomplete' || failedStatus === 'max_rounds_exceeded')
    && failedError
  ) {
    messages.value.push({
      ...assistantEntry({ type: 'error', title: '上次任务没有完成', content: failedError }),
      time: '',
    })
  }
}

async function pollSessionSnapshot(generation: number): Promise<void> {
  const scopeCurrent = chatScope.capture()
  if (
    sessionPollStopped
    || generation !== sessionPollGeneration
  ) return
  try {
    const requestedUserId = userStore.profile?.id
    const session = await getAgentResponseSession('admin', sessionId.value, true)
    if (!scopeCurrent() || sessionPollStopped || generation !== sessionPollGeneration || requestedUserId !== userStore.profile?.id) return
    sessionPollError.value = ''
    sessionPollFailures = 0
    sessionLastPolledAt.value = now()
    // 活动流持有最新状态,轮询快照可能落后于 SSE,不能在 loading 期间覆盖。
    if (!loading.value) applySessionSnapshot(session)
    await refreshAgentTeam(generation)
    if (!scopeCurrent()) return
    if (!loading.value) await restoreTerminalTeamProgress(session, scopeCurrent)
    if (!scopeCurrent()) return
  } catch {
    if (!scopeCurrent()) return
    sessionPollFailures += 1
    sessionPollError.value = '同步暂时中断,正在重试'
  } finally {
    if (scopeCurrent()) {
      syncBusy()
      persistSnapshot()
      if (!sessionPollStopped && generation === sessionPollGeneration) scheduleSessionPoll()
    }
  }
}

async function restoreSession(generation = restoreGeneration + 1): Promise<void> {
  if (isLoggingOut()) return
  const scopeCurrent = chatScope.capture()
  restoreGeneration = generation
  try {
    const requestedSessionId = sessionId.value
    const requestedUserId = userStore.profile?.id
    // 即使服务端暂时不可用，也保留只存本地的导航问答，恢复不会执行导航。
    messages.value = mergeLocalNavigationEntries(messages.value, requestedSessionId)
    const session = await getAgentResponseSession('admin', requestedSessionId)
    if (!scopeCurrent()) return
    // 恢复过程中用户已切到其他会话或发起新流:旧恢复结果作废,不覆盖当前状态。
    if (!scopeCurrent() || generation !== restoreGeneration || requestedSessionId !== sessionId.value || requestedUserId !== userStore.profile?.id || loading.value || activeResponse) {
      scheduleSessionPoll()
      return
    }
    applySessionSnapshot(session)
    await refreshAgentTeam()
    if (!scopeCurrent()) return
    await restoreTerminalTeamProgress(session, scopeCurrent)
    if (!scopeCurrent()) return
  } catch {
    if (!scopeCurrent()) return
    // HTTP 层已给出错误提示；保留空对话仍允许用户重试。
  } finally {
    if (scopeCurrent()) {
      if (generation === restoreGeneration) {
        sessionRestoring.value = false
        syncBusy()
        persistSnapshot()
        await forceScrollToBottom()
        if (scopeCurrent()) void meshBridge.syncNow()
      }
    }
  }
}

async function handleMeshMessage(message: AgentMeshMessage, targetSessionId: string): Promise<boolean> {
  const scopeCurrent = chatScope.capture()
  const parentRunId = typeof message.context?.parent_run_id === 'string' ? message.context.parent_run_id : ''
  if (parentRunId && cancellingResponseRunIds.has(parentRunId)) {
    const pending = pendingCancelledRunReceipts.get(parentRunId) ?? new Set<string>()
    pending.add(message.message_id)
    pendingCancelledRunReceipts.set(parentRunId, pending)
    return false
  }
  const stopWasUnconfirmed = parentRunId && stopRequestedResponseRunIds.has(parentRunId)
  const parentWasCancelled = isAgentMeshReceiptFromCancelledRun(message, cancelledResponseRunIds)
  if (targetSessionId !== sessionId.value && (stopWasUnconfirmed || parentWasCancelled)) {
    const acknowledgement = stopWasUnconfirmed
      ? '停止请求尚未确认；团队回执仅保留审计，不触发新的模型运行'
      : '父级响应已取消；团队回执仅保留审计，不触发新的模型运行'
    try {
      await acknowledgeAgentMeshMessage('admin', targetSessionId, message.message_id, 'completed', acknowledgement)
      return true
    } catch {
      return false
    }
  }
  if (targetSessionId !== sessionId.value) return runBackgroundMeshMessage(message, targetSessionId)
  if (!findAgentMeshTimeline(messages.value, message.message_id)) {
    messages.value.push({
      ...assistantEntry({ type: 'text', content: '', status: 'completed' }),
      toolCalls: agentMeshToolCalls([message], `session:admin:${sessionId.value}`),
    })
  }
  await forceScrollToBottom()
  if (!scopeCurrent()) return false
  if (parentWasCancelled || stopWasUnconfirmed) {
    const timelineMessage = stopWasUnconfirmed
      ? '停止请求尚未确认，团队回执仅保留审计，不再自动续跑'
      : '父级响应已停止，不再自动续跑'
    const acknowledgement = stopWasUnconfirmed
      ? '停止请求尚未确认；团队回执仅保留审计，不触发新的模型运行'
      : '父级响应已取消；团队回执仅保留审计，不触发新的模型运行'
    settleAgentMeshTimeline(messages.value, message.message_id, false, 'cancelled', timelineMessage)
    try {
      await acknowledgeAgentMeshMessage(
        'admin', targetSessionId, message.message_id, 'completed', acknowledgement,
      )
      return true
    } catch {
      return false
    }
  }
  let deferred = false
  const succeeded = await runResponse({
    action: 'start',
    surface: 'admin',
    session_id: sessionId.value,
    messages: [],
    use_server_history: true,
    mesh_message_id: message.message_id,
  }, () => { deferred = true })
  if (!scopeCurrent() || deferred) return false
  settleAgentMeshTimeline(
    messages.value,
    message.message_id,
    succeeded,
    sessionRun.value?.status,
    sessionRun.value?.error,
  )
  if (succeeded) return true
  return refreshTerminalTeamProgress(message, targetSessionId, scopeCurrent)
}

function rememberResponseStop(set: Set<string>, runId: string): void {
  set.add(runId)
  if (set.size > 200) {
    const oldest = set.values().next().value
    if (oldest) set.delete(oldest)
  }
}

function isResponseRunResumeBlocked(runId: string): boolean {
  return cancelledResponseRunIds.has(runId) || stopRequestedResponseRunIds.has(runId)
}

function settlePendingCancelledRunReceipts(runId: string, message = '父级响应已停止，不再自动续跑'): void {
  const messageIds = pendingCancelledRunReceipts.get(runId)
  if (!messageIds) return
  for (const messageId of messageIds) {
    settleAgentMeshTimeline(messages.value, messageId, false, 'cancelled', message)
  }
  pendingCancelledRunReceipts.delete(runId)
}

async function acknowledgeTeamProgressReceipt(message: AgentMeshMessage, targetSessionId: string): Promise<void> {
  try {
    // 团队回执消费与小菱汇总分开记账，避免汇总失败后反复投递同一回执。
    await acknowledgeAgentMeshMessage('admin', targetSessionId, message.message_id, 'processing', agentTeamReceiptKey(message.message_id))
    await acknowledgeAgentMeshMessage('admin', targetSessionId, message.message_id, 'completed', '团队执行进度已更新；小菱最终总结尚未生成。')
  } catch {
    // 确认失败保留服务端回执，后续重投仍只更新进度，不合成聊天结论。
  }
}

async function refreshTerminalTeamProgress(
  message: AgentMeshMessage,
  targetSessionId: string,
  scopeCurrent: () => boolean,
): Promise<boolean> {
  if (message.context?.team_terminal !== true || message.send_to !== `session:admin:${targetSessionId}`) return false
  const teamId = Number(message.payload?.team_id ?? message.context?.team_id)
  if (!Number.isSafeInteger(teamId) || teamId <= 0) return false
  try {
    const team = await getAgentTeam(teamId)
    if (!scopeCurrent() || !isScopedTerminalAgentTeam(team, { teamId, surface: 'admin', sessionId: targetSessionId })) return false
    // 请求返回期间可能切换对话，必须此时重新判断当前会话。
    if (targetSessionId === sessionId.value) {
      agentTeams.value = [...agentTeams.value.filter((item) => item.team_id !== teamId), team]
      persistSnapshot()
    } else {
      const cached = loadAgentChatSnapshot(targetSessionId, chatStorageKey.value)
      saveAgentChatSnapshot(targetSessionId, {
        messages: cached?.messages ?? [],
        teams: [...(cached?.teams ?? []).filter((item) => item.team_id !== teamId), team],
        runStatus: cached?.runStatus ?? 'failed',
        updatedAt: Date.now(),
      }, chatStorageKey.value)
    }
    if (!scopeCurrent()) return false
    await acknowledgeTeamProgressReceipt(message, targetSessionId)
    return true
  } catch {
    return false
  }
}

/** 刷新只恢复当前失败运行的团队进度，不把成员结果伪装成小菱答复。 */
async function restoreTerminalTeamProgress(
  session: AgentResponseSession,
  scopeCurrent: () => boolean,
): Promise<void> {
  const run = session.run
  if (session.surface !== 'admin' || session.session_id !== sessionId.value || !run
    || !['failed', 'incomplete', 'max_rounds_exceeded'].includes(run.status)) return
  for (const receipt of terminalTeamReceiptsForFailedRun(session)) {
    const teamId = Number(receipt.payload?.team_id ?? receipt.context?.team_id)
    if (!Number.isSafeInteger(teamId) || teamId <= 0) continue
    try {
      const team = agentTeams.value.find((item) => item.team_id === teamId) ?? await getAgentTeam(teamId)
      if (!scopeCurrent() || session.session_id !== sessionId.value || sessionRun.value?.run_id !== run.run_id) return
      if (!isScopedTerminalAgentTeam(team, { teamId, surface: 'admin', sessionId: session.session_id })) continue
      agentTeams.value = [...agentTeams.value.filter((item) => item.team_id !== teamId), team]
      persistSnapshot()
    } catch {
      // 团队详情暂不可用时保留小菱错误卡，后续轮询继续恢复。
    }
  }
}

async function runBackgroundMeshMessage(
  message: AgentMeshMessage,
  targetSessionId: string,
): Promise<boolean> {
  const scopeCurrent = chatScope.captureAccount()
  backgroundBusySessions.add(targetSessionId)
  switcherRef.value?.setBusy(targetSessionId, true)
  let waiting = false
  // 只有 completed 才算成功:failed/incomplete/error 时后端可能重新入队,
  // 返回 true 会被 mesh 桥标记 handled,同 message_id 重投将被永久跳过。
  let succeeded = false
  let deferred = false
  const handle = streamResponses({
    action: 'start',
    surface: 'admin',
    session_id: targetSessionId,
    messages: [],
    use_server_history: true,
    mesh_message_id: message.message_id,
  }, {
    async onEvent(event) {
      if (!scopeCurrent() || deferred) return
      if (isAgentMeshResponseDeferred(event, message.message_id)) {
        deferred = true
        waiting = false
        return
      }
      if (event.type === 'response.approval.required' || event.type === 'response.input.required') {
        waiting = true
      }
      if (event.type === 'response.completed') {
        succeeded = true
      }
      if (
        event.type === 'response.completed'
        || event.type === 'response.incomplete'
        || event.type === 'response.failed'
        || event.type === 'response.cancelled'
        || event.type === 'error'
      ) {
        waiting = false
      }
    },
  })
  chatScope.track(handle)
  try {
    await handle.done
    if (!scopeCurrent() || deferred) return false
    if (succeeded) return true
    return refreshTerminalTeamProgress(message, targetSessionId, scopeCurrent)
  } catch {
    return false
  } finally {
    if (scopeCurrent() && !waiting) {
      backgroundBusySessions.delete(targetSessionId)
      switcherRef.value?.setBusy(targetSessionId, false)
    }
  }
}

/** 删除代码围栏之外的空白行和旧版展示哨兵。 */
function compactOutsideCodeBlocks(value: string): string {
  return normalizeAgentText(value)
}

/** 流式渲染与历史恢复使用同一文本契约。 */
function formatStreamContent(value: string): string {
  return normalizeAgentText(value)
}

function conversationHistory(): Array<{ role: 'user' | 'assistant'; content: string; images?: string[] }> {
  const history = messages.value
    .filter(entry => !entry.localAction)
    .map((entry) => ({ role: entry.role, content: entry.payload.content ?? '', images: entry.images }))
    // 欢迎语是本地开屏气泡,不参与模型上下文,避免被服务端持久化后恢复重复
    .filter((entry) => entry.content.trim().length > 0 && !isWelcomeText(entry.content))
  const lastUserIndex = (() => {
    for (let i = history.length - 1; i >= 0; i -= 1) {
      if (history[i].role === 'user') return i
    }
    return -1
  })()
  return history.map((entry, index) => {
    const item: { role: 'user' | 'assistant'; content: string; images?: string[] } = {
      role: entry.role, content: entry.content,
    }
    // 多模态:仅最后一条用户消息带图(历史图片服务端已留档)
    if (index === lastUserIndex && entry.images?.length) item.images = entry.images
    return item
  })
}

function eventErrorMessage(event: ResponseStreamEvent): string {
  if (event.type === 'error') return event.error?.message || event.message || ''
  if (event.type === 'response.incomplete') return '模型响应未完整结束，请重新发起任务'
  if (event.type === 'response.cancelled') return 'Agent 任务已取消'
  if (event.type !== 'response.failed') return ''
  const error = event.response.error
  if (typeof error === 'string') return error
  if (error && typeof error === 'object') {
    const message = (error as Record<string, unknown>).message
    if (typeof message === 'string') return message
  }
  return ''
}

// 团队终态结论（“团队 N 已完成。…”）以结论样式突出，首行即状态。
const TEAM_CONCLUSION = /^\s*\**\s*团队\s*\d+\s*(?:已完成|执行失败|已阻塞|已取消|已超时)/
function isTeamConclusion(content: string): boolean {
  return TEAM_CONCLUSION.test(content)
}
const TEAM_PROGRESS = /^任务已派发给团队成员执行，(?:当前排队中|成员已交付结果，当前核验中|当前进行中)/
function isSupersededProgress(index: number): boolean {
  const content = String(messages.value[index]?.payload?.content ?? '')
  if (!TEAM_PROGRESS.test(content)) return false
  return messages.value.slice(index + 1).some(item => item.role === 'assistant'
    && isTeamConclusion(String(item.payload?.content ?? '')))
}

// 星图可收起为一行，给消息区让位；偏好按端保存。
// 团队执行中默认展开星图；全部团队收口后自动收起，把空间让给小菱结论。用户手动切换优先。
const graphManualState = ref<boolean | null>(null)
const graphTeamsRunning = computed(() => teamForming.value
  || liveGraphTeams.value.some(team => !TERMINAL_TEAM_STATUSES.has(team.status)))
const graphCollapsed = computed(() => graphManualState.value ?? !graphTeamsRunning.value)
// 只在团队执行/组建期间出现在消息流末尾；收口后隐藏，结果由团队卡片承载。
const showLiveGraph = computed(() => graphTeamsRunning.value
  && (liveGraphTeams.value.length > 0 || teamForming.value || Boolean(agentTeamError.value)))
watch(graphTeamsRunning, () => { graphManualState.value = null })
function toggleGraphCollapsed(): void {
  graphManualState.value = !graphCollapsed.value
}

// 用户停在底部时跟随最新结论/询问；主动上翻阅读时不打断。
const { scrollToBottom: forceScrollToBottomNow, followIfPinned } = useChatAutoScroll(messageArea)

// 星图在消息流里，团队账本变化会改变内容高度；仅在用户停在底部时跟随。
watch(liveGraphTeams, () => { void nextTick().then(followIfPinned) })

async function scrollToBottom(): Promise<void> {
  await nextTick()
  followIfPinned()
}

async function forceScrollToBottom(): Promise<void> {
  await nextTick()
  forceScrollToBottomNow()
}

/**
 * 执行指令导航:仅跳站内路由,目标由 AgentNavLink 同源守卫再次校验。
 * 导航前收起面板,让目标管理页完整呈现,模拟管理员真实操作路径。
 */
function followNavigation(directive: AgentNavigateDirective): void {
  if (!isNavigationPathAllowed(router, directive.route, userStore)) return
  const canExecute = captureNavigation(directive.route)
  if (!canExecute()) return
  requestXiaolingNavigation(
    directive.route,
    directive.label || '目标管理页',
    () => router.push(directive.route),
    undefined,
    { canExecute, onSettled: () => undefined },
  )
}

/**
 * 拦截助手回复中的站内 markdown 链接点击:
 * 命中路由表则由 AgentNavLink 同源守卫决定是否渲染,点击后 SPA 内跳转。
 */
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg'])
const CODE_EXTS = new Set(['py', 'js', 'jsx', 'ts', 'tsx', 'vue', 'html', 'css', 'java', 'go', 'php', 'rb', 'c', 'h', 'cpp', 'cc', 'cs', 'rs'])
const LANGUAGE_BY_EXT: Record<string, string> = {
  py: 'Python', js: 'JavaScript', jsx: 'JavaScript', ts: 'TypeScript', tsx: 'TypeScript',
  vue: 'JavaScript', html: 'JavaScript', css: 'JavaScript', java: 'Java', go: 'Go',
  php: 'PHP', rb: 'Ruby', c: 'C', h: 'C', cpp: 'C++', cc: 'C++', cs: 'C#', rs: 'Rust',
}

function inferProjectLanguage(files: File[]): string {
  for (const file of files) {
    const language = LANGUAGE_BY_EXT[file.name.split('.').pop()?.toLowerCase() ?? '']
    if (language) return language
  }
  return 'Python'
}

function onDragEnter(event: DragEvent): void {
  if (event.dataTransfer?.types?.includes('Files')) dragActive.value = true
}

function onDragOver(event: DragEvent): void {
  if (event.dataTransfer?.types?.includes('Files')) dragActive.value = true
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}

function onDragLeave(event: DragEvent): void {
  if (!event.currentTarget || !(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) {
    dragActive.value = false
  }
}

async function onDrop(event: DragEvent): Promise<void> {
  const scopeCurrent = chatScope.capture()
  dragActive.value = false
  const files = Array.from(event.dataTransfer?.files ?? [])
  if (!files.length || uploading.value) return
  uploading.value = true
  setUploadProgress('准备上传…', 0, files.length)
  try {
    const images = files.filter((f) => IMAGE_EXTS.has(f.name.split('.').pop()?.toLowerCase() ?? '') && CHAT_IMAGE_MIME.test(f.type))
    const codeFiles = files.filter((f) => CODE_EXTS.has(f.name.split('.').pop()?.toLowerCase() ?? ''))
    if (images.length && !codeFiles.length) {
      // 多模态:纯图片作为聊天附件,发送时自动切换视觉模型
      resetUploadProgress()
      const added = await addPendingImageFiles(images)
      if (!scopeCurrent()) return
      if (added) ElMessage.success(`已添加 ${added} 张图片，发送后将自动用视觉模型分析`)
      return
    }
    const targets = files.slice(0, 20)
    const skipped = files.length - targets.length
    if (skipped > 0) ElMessage.warning(`单次最多上传 20 个文件,已跳过后面的 ${skipped} 个`)
    await uploadFilesAsProject(targets, images.length)
    if (!scopeCurrent()) return
  } catch (err) {
    if (!scopeCurrent()) return
    resetUploadProgress()
    ElMessage.error(`上传失败: ${err instanceof Error ? err.message : '请重试'}`)
  } finally {
    if (scopeCurrent()) {
      uploading.value = false
    }
  }
}

/** 把拖拽的文件建成一个新项目并导入,然后由小菱引导下一步。 */
async function uploadFilesAsProject(files: File[], imageCount = 0): Promise<void> {
  const scopeCurrent = chatScope.capture()
  setUploadProgress('正在验证文件…', 0, files.length)
  const readableFiles: File[] = []
  const preflightFailures: string[] = []
  for (const file of files) {
    try {
      if (file.size <= 0) throw new Error('文件为空')
      await file.slice(0, 1).arrayBuffer()
      if (!scopeCurrent()) return
      readableFiles.push(file)
    } catch (err) {
    if (!scopeCurrent()) return
      preflightFailures.push(`${file.name}: ${err instanceof Error ? err.message : '文件不可读取'}`)
    }
    setUploadProgress('正在验证文件…', readableFiles.length + preflightFailures.length, files.length)
  }
  if (!readableFiles.length) {
    resetUploadProgress()
    throw new Error(`没有可上传的文件${preflightFailures.length ? ` (${preflightFailures[0]})` : ''}`)
  }
  const base = readableFiles.find((file) => !IMAGE_EXTS.has(file.name.split('.').pop()?.toLowerCase() ?? ''))?.name.replace(/\.[^.]+$/, '') || '拖拽上传'
  const suffix = `${new Date().toISOString().slice(5, 10).replace('-', '')}-${crypto.randomUUID().slice(0, 6)}`
  const projectName = `${base}-${suffix}`
  const language = inferProjectLanguage(readableFiles)
  setUploadProgress(`正在创建项目「${projectName}」…`, 0, readableFiles.length)
  const created = await createProject({ project_name: projectName, description: `小菱管理员端拖拽上传导入(${readableFiles.map((f) => f.name).join(', ')})`, language })
  if (!scopeCurrent()) return
  const projectId = created.id
  let okCount = 0
  const failures: string[] = [...preflightFailures]
  for (let i = 0; i < readableFiles.length; i++) {
    const file = readableFiles[i]
    if (!scopeCurrent()) return
    setUploadProgress(file.name, i, readableFiles.length)
    try {
      const fd = new FormData()
      fd.append('project_id', String(projectId))
      fd.append('file', file)
      fd.append('file_path', file.name)
      await uploadCodeFile(fd)
      if (!scopeCurrent()) return
      okCount += 1
    } catch (err) {
    if (!scopeCurrent()) return
      failures.push(`${file.name}: ${err instanceof Error ? err.message : '上传失败'}`)
    }
    if (!scopeCurrent()) return
    setUploadProgress(file.name, i + 1, readableFiles.length)
  }
  if (!scopeCurrent()) return
  resetUploadProgress()
  if (!okCount) {
    try { await deleteProject(projectId) } catch { /* 仍优先把真实上传失败反馈给用户 */ }
    throw new Error(`所有文件上传失败,未保留项目${failures.length ? ` (${failures[0]})` : ''}`)
  }
  const uploadedLanguage = inferProjectLanguage(readableFiles.filter((f) => !IMAGE_EXTS.has(f.name.split('.').pop()?.toLowerCase() ?? '')))
  if (uploadedLanguage !== language) {
    try { await updateProject(projectId, { language: uploadedLanguage }) } catch { /* 不影响已上传文件 */ }
  }
  if (!scopeCurrent()) return
  const imageNote = imageCount ? `（含 ${imageCount} 张图片附件）` : ''
  const summary = `我已帮你把 ${okCount} 个文件${imageNote}上传到项目「${projectName}」(#${projectId},语言 ${uploadedLanguage})${failures.length ? `,${failures.length} 个失败(${failures[0]})` : ''}。接下来你想让我帮你对这个项目做什么?比如发起代码审查、安全扫描或沙箱部署。`
  messages.value.push(assistantEntry({ type: 'text', content: summary }))
  await forceScrollToBottom()
  if (!scopeCurrent()) return
  if (failures.length) ElMessage.warning(`已上传 ${okCount} 个,${failures.length} 个失败`)
  else ElMessage.success(`已创建项目「${projectName}」并上传 ${okCount} 个文件`)
  await runResponse({
    action: 'start',
    surface: 'admin',
    session_id: sessionId.value,
    messages: [{ role: 'user', content: `我刚通过拖拽上传了 ${okCount} 个文件,已建好项目「${projectName}」(id=${projectId},语言 ${language})。请告诉我下一步可以做什么。` }],
    use_server_history: true,
  })
}

function onMessageClick(event: MouseEvent): void {
  const anchor = (event.target as HTMLElement | null)?.closest?.('a')
  if (!anchor) return
  const href = anchor.getAttribute('href') ?? ''
  if (!href.startsWith('/') || href.startsWith('//')) return
  event.preventDefault()
  const label = anchor.textContent?.trim() || '前往页面'
  followNavigation({ action: 'navigate', route: href, label })
}

async function openPanel(): Promise<void> {
  visible.value = true
  window.dispatchEvent(new Event('prism:admin-copilot-opened'))
  unreadAlerts.value = 0
  await nextTick()
  restorePanelPosition()
  switcherRef.value?.ensureFreshOnOpen()
  await forceScrollToBottom()
}

function closePanel(restoreFocus = true): void {
  // 关闭前持久化运行状态,确保重开后能识别未完成会话(运行中/等待审批/等待输入)并跳回
  persistSnapshot()
  visible.value = false
  if (restoreFocus) void nextTick(() => document.querySelector<HTMLButtonElement>('.agent-trigger, .copilot-trigger')?.focus())
}

function handleExternalClose(): void {
  if (visible.value) closePanel(false)
}

function setTimelineCallStatus(
  callId: string | undefined,
  status: ResponseToolCallStatus,
  error?: string,
): void {
  for (let index = messages.value.length - 1; index >= 0; index -= 1) {
    const calls = messages.value[index].toolCalls
    if (calls && setResponseToolCallStatus(calls, callId, status, error)) return
  }
}

function applyExistingTimelineToolEvent(event: ResponseStreamEvent): boolean {
  const callId = 'call_id' in event && typeof event.call_id === 'string' ? event.call_id : undefined
  if (!callId) return false
  for (let index = messages.value.length - 1; index >= 0; index -= 1) {
    const entry = messages.value[index]
    const calls = entry.toolCalls
    if (!calls?.some((call) => call.callId === callId)) continue
    applyResponseToolEvent(calls, event)
    return true
  }
  return false
}

function finishExistingTimelineToolCalls(runId: string | undefined, error: string): void {
  if (!runId) return
  for (const entry of messages.value) {
    if (entry.runId !== runId) continue
    finishResponseToolCalls(entry.toolCalls ?? [], 'failed', error)
  }
}

async function retryRun(): Promise<void> {
  if (!canRetryRun.value || retryChecking.value) return
  const pending = unconfirmedStart.value
  if (pending) {
    const generation = submissionGeneration
    const requestedSessionId = sessionId.value
    retryChecking.value = true
    invalidateSessionPoll()
    try {
      const session = await getAgentResponseSession('admin', requestedSessionId)
      if (generation !== submissionGeneration || requestedSessionId !== sessionId.value) return
      // 连接中断可能发生在服务端已接受提交之后，先恢复该运行，不能重复 start。
      if (session.run?.run_id && session.run.run_id !== pending.previousRunId) {
        unconfirmedStart.value = null
        applySessionSnapshot(session)
        syncBusy()
        persistSnapshot()
        ElMessage.info('服务端已接收上次提交，已恢复任务状态')
        return
      }
      await runResponse(pending.payload)
    } catch (error) {
      if (generation !== submissionGeneration || requestedSessionId !== sessionId.value) return
      const info = actionableError(error, '未能确认上次提交状态')
      appendErrorCard(`未能确认上次提交状态：${info.message}`, {
        retryable: true,
        nextAction: '请稍后重试，核对成功前保留原消息与图片',
        requestId: info.requestId,
      })
    } finally {
      if (generation === submissionGeneration && requestedSessionId === sessionId.value) retryChecking.value = false
    }
    return
  }
  const runId = sessionRun.value?.run_id
  if (!runId || cancellingResponseRunIds.has(runId)) return
  // 只有用户显式重试才撤销此运行的未确认停止意图，轮询/SSE 不得自动解锁。
  stopRequestedResponseRunIds.delete(runId)
  await runResponse({
    action: 'retry',
    surface: 'admin',
    session_id: sessionId.value,
    messages: [],
    run_id: runId,
  })
}

async function runResponse(payload: Record<string, unknown>, onDeferred?: () => void): Promise<boolean> {
  const scopeCurrent = chatScope.capture()
  const accountCurrent = chatScope.captureAccount()
  const generation = submissionGeneration
  const requestedSessionId = sessionId.value
  const activityOwner = crypto.randomUUID()
  const sameView = () => scopeCurrent() && generation === submissionGeneration && requestedSessionId === sessionId.value
  const isCurrentSubmission = () => sameView() && activeResponse === handle
  const meshStart = payload.action === 'start' && typeof payload.mesh_message_id === 'string' && Boolean(payload.mesh_message_id)
  const activeRoute = router?.currentRoute?.value
  const requestPayload = payload.action === 'start'
    ? {
      ...payload,
      page_context: currentPageContext(
        activeRoute?.path || window.location.pathname,
        typeof activeRoute?.query?.section === 'string' ? activeRoute.query.section : '',
        hasCustomButlerPrefs.value ? butlerPrefs : undefined,
      ),
    }
    : payload
  if (payload.action === 'start' && !meshStart) {
    // JSON 请求对象只在内存暂存，不将图片写入 localStorage 或会话快照。
    unconfirmedStart.value = {
      payload: JSON.parse(JSON.stringify(requestPayload)) as Record<string, unknown>,
      previousRunId: sessionRun.value?.run_id ?? null,
    }
  }
  invalidateSessionPoll()
  loading.value = true
  showTyping.value = true
  syncBusy()
  let rawText = ''
  let textTarget: ChatEntry | null = null
  let timelineTarget: ChatEntry | null = null
  const runToolCalls: ResponseToolCall[] = []
  let activeRunId = sessionRun.value?.run_id
  let protocolError = ''

  const syncTimeline = (includeAudit = false): ChatEntry | null => {
    if (!runToolCalls.length && !includeAudit) return null
    if (!timelineTarget) {
      timelineTarget = {
        ...assistantEntry({ type: 'text', content: '', status: 'completed' }),
        runId: activeRunId,
        toolCalls: [...runToolCalls],
      }
      messages.value.push(timelineTarget)
      // 后续事件修改响应式条目，阶段更新不依赖其他状态偶然触发重绘。
      timelineTarget = messages.value[messages.value.length - 1]
    } else {
      timelineTarget.toolCalls = [...runToolCalls]
    }
    return timelineTarget
  }

  /** 应用文本增量:剥离导航指令并渲染为可点击的「前往页面」确认按钮(不自动跳转) */
  const applyTextDelta = (): void => {
    const { cleaned, directives } = extractAgentNavigations(rawText, router)
    const content = formatStreamContent(cleaned)
    if (!content.trim()) return
    showTyping.value = false
    if (!textTarget) {
      messages.value.push(assistantEntry({ type: 'text', content, status: 'completed' }))
      textTarget = messages.value[messages.value.length - 1]
    } else {
      textTarget.payload.content = content
    }
    textTarget.navigations = directives.length ? directives : undefined
  }

  let deferred = false
  let pendingMeshResponse: Record<string, unknown> | null = null
  function observeActivity(event: ResponseStreamEvent): void {
    if (event.type === 'response.tool.started' && typeof event.tool_name === 'string'
      && isPageActionTool(event.tool_name) && pageActionTargetHint(event)) {
      activityStore.begin(toolRunningPhrase(event.tool_name, MASCOT_NAME), event.call_id, isCurrentSubmission() ? pageActionTargetHint(event) : undefined, 'admin', activityOwner, requestedSessionId)
    } else if ((event.type === 'response.tool.completed' || event.type === 'response.tool.failed' || event.type === 'response.tool.rejected')
      && typeof event.call_id === 'string') {
      if (event.type === 'response.tool.completed') activityStore.complete(event.call_id, undefined, 'admin', activityOwner)
      else activityStore.end(event.call_id, 'admin', activityOwner)
    } else if (['response.completed', 'response.incomplete', 'response.failed', 'response.cancelled', 'error', 'auth_expired'].includes(event.type)) {
      activityStore.clear('admin', activityOwner)
    }
  }
  const applyCreatedResponse = (response: Record<string, unknown>): void => {
    if (typeof response.id === 'string' && response.id) unconfirmedStart.value = null
    const runId = typeof response.id === 'string' ? response.id : sessionRun.value?.run_id ?? ''
    activeRunId = runId || activeRunId
    sessionRun.value = {
      run_id: runId,
      status: 'running',
      model: typeof response.model === 'string' ? response.model : sessionRun.value?.model ?? '',
      rounds: sessionRun.value?.rounds ?? 0,
      error: '',
      updated_at: new Date().toISOString(),
    }
    syncBusy()
  }

  const handle = streamResponses(requestPayload, {
    async onEvent(event) {
      if (!accountCurrent() || deferred) return
      if (event.type === 'response.created' && typeof event.response.id === 'string') {
        const stream = responseStreams.get(activityOwner)
        if (stream) stream.runId = event.response.id
      }
      if (!isCurrentSubmission()) {
        if (isAgentMeshResponseDeferred(event, payload.mesh_message_id) && meshStart) {
          deferred = true
          activityStore.clear('admin', activityOwner)
          return
        }
        if (event.type === 'response.created' && typeof event.response.id === 'string') activeRunId = event.response.id
        if (activeRunId && isResponseRunResumeBlocked(activeRunId)) {
          activityStore.clear('admin', activityOwner)
          return
        }
        observeActivity(event)
        return
      }
      if (isAgentMeshResponseDeferred(event, payload.mesh_message_id) && meshStart) {
        deferred = true
        pendingMeshResponse = null
        onDeferred?.()
        return
      }
      const eventRunId = event.type === 'response.created' && typeof event.response.id === 'string'
        ? event.response.id
        : ''
      const guardedRunId = eventRunId || (typeof pendingMeshResponse?.id === 'string' ? pendingMeshResponse.id : activeRunId)
      if (guardedRunId && isResponseRunResumeBlocked(guardedRunId)) return
      if (pendingMeshResponse && event.type !== 'response.created') {
        applyCreatedResponse(pendingMeshResponse)
        pendingMeshResponse = null
      }
      if (siteBrowser.handle(event)) return
      if (event.type === 'response.created') {
        if (meshStart) {
          // API 会先发 created；直到下一条真实运行事件才确认新 run 存在。
          pendingMeshResponse = event.response
          return
        }
        applyCreatedResponse(event.response)
      } else if (event.type === 'response.audit.progress') {
        // 审计四阶段进度:挂在当前时间线条目上,渲染成角色阶段卡
        showTyping.value = false
        if (event.phase && event.label) {
          const target = syncTimeline(true)
          if (target && target.auditPhases) {
            const existing = target.auditPhases.find((item) => item.phase === event.phase)
            if (existing) {
              existing.label = event.label
              if (event.message) existing.message = event.message
            } else {
              target.auditPhases.push({ phase: event.phase, label: event.label, message: event.message || '' })
            }
          } else if (target) {
            target.auditPhases = [{ phase: event.phase, label: event.label, message: event.message || '' }]
          }
        }
      } else if (isResponseToolEvent(event)) {
        showTyping.value = false
        notifyRoundtableToolCompleted(event, userStore.profile?.id)
        notifyCompletedPageAction(event, userStore.profile?.id)
        if (event.type === 'response.sandbox.progress' && typeof event.message === 'string') {
          sandboxProgress.value = event.message
        }
        if (event.type === 'response.tool.started' && typeof event.tool_name === 'string' && event.tool_name) {
          lastActiveToolName.value = event.tool_name
          runningSinceMs.value = Date.now()
          if (isPageActionTool(event.tool_name) || isKnowledgeTool(event.tool_name)) {
            ElMessage.info(toolRunningPhrase(event.tool_name, MASCOT_NAME))
          }
          // 页面操作类:点亮彩框+虚拟鼠标,targetHint 带目标路由供真实定位
        }
        observeActivity(event)
        if (!applyExistingTimelineToolEvent(event)) {
          applyResponseToolEvent(runToolCalls, event)
          syncTimeline()
        }
        if (['response.tool.started', 'response.tool.completed'].includes(event.type)
          && ['create_agent_team', 'user_execute_capability', 'admin_execute_capability'].includes(String(event.tool_name))) {
          await refreshAgentTeam()
          if (!isCurrentSubmission()) return
        }
        syncBusy()
      } else if (event.type === 'response.output_text.delta') {
        rawText += event.delta
        applyTextDelta()
      } else if (event.type === 'response.approval.required') {
        showTyping.value = false
        activeRunId = event.run_id
        sessionRun.value = { ...(sessionRun.value ?? { run_id: event.run_id, model: '', rounds: 0, error: '', updated_at: '' }), run_id: event.run_id, status: 'waiting_approval' }
        clearSessionPoll()
        attachApprovalToToolCall(runToolCalls, event.call_id, event.tool_name, event.arguments)
        // 小菱的询问挂在本轮最新一条助手消息上，始终出现在对话最底部。
        const target = latestAssistantTarget(messages.value, syncTimeline())
        const duplicate = messages.value.some((entry) => (
          entry.approval?.run_id === event.run_id && entry.approval.call_id === event.call_id
        ))
        if (!duplicate && target) {
          target.approval = { ...event, status: 'pending' }
        }
      } else if (event.type === 'response.input.required') {
        showTyping.value = false
        activeRunId = event.run_id
        sessionRun.value = { ...(sessionRun.value ?? { run_id: event.run_id, model: '', rounds: 0, error: '', updated_at: '' }), run_id: event.run_id, status: 'waiting_input' }
        clearSessionPoll()
        attachInputToToolCall(runToolCalls, event)
        const target = latestAssistantTarget(messages.value, syncTimeline())
        const duplicate = messages.value.some((entry) => (
          entry.inputRequest?.run_id === event.run_id
          && entry.inputRequest.call_id === event.call_id
        ))
        if (!duplicate && target) {
          target.inputRequest = { ...event, answer: '', status: 'pending' }
        }
      } else if (event.type === 'response.sensitive.result') {
        showTyping.value = false
        messages.value.push({
          ...assistantEntry({ type: 'text', content: '', status: 'completed' }),
          sensitiveResult: event,
        })
      } else if (
        event.type === 'response.completed'
        || event.type === 'response.incomplete'
        || event.type === 'response.failed'
        || event.type === 'response.cancelled'
        || event.type === 'error'
      ) {
        showTyping.value = false
        lastActiveToolName.value = ''
        runningSinceMs.value = null
        sandboxProgress.value = ''
        activityStore.clear('admin', activityOwner)
        protocolError ||= eventErrorMessage(event)
        const terminalStatus = event.type === 'response.completed'
          ? 'completed'
          : event.type === 'response.cancelled' ? 'cancelled' : 'failed'
        if (sessionRun.value) sessionRun.value = { ...sessionRun.value, status: terminalStatus, error: protocolError }
        invalidateSessionPoll()
        syncBusy()
        persistSnapshot()
        const terminalError = protocolError || '响应已结束，但工具未返回完成事件'
        finishResponseToolCalls(
          runToolCalls,
          'failed',
          terminalError,
        )
        finishExistingTimelineToolCalls(activeRunId, terminalError)
        syncTimeline()
        // 导航不再自动跳转:PRISM_NAVIGATE 已渲染为「前往页面」按钮,由管理员点击确认,且不关闭面板。
      }
      void scrollToBottom()
    },
  })
  activeResponse = handle
  responseStreams.set(activityOwner, { sessionId: requestedSessionId,
    runId: payload.action === 'start' ? '' : String(payload.run_id || sessionRun.value?.run_id || ''), handle })
  chatScope.track(handle)

  try {
    await handle.done
    if (!isCurrentSubmission() || deferred) return false
    if (protocolError) {
      ElMessage.error(humanizeUserError(protocolError).message)
      appendErrorCard(protocolError)
      return false
    }
    return true
  } catch (error) {
    activityStore.clear('admin', activityOwner)
    if (!isCurrentSubmission() || deferred) return false
    if (!(error instanceof Error && error.name === 'AbortError')) {
      const info = actionableError(error, 'Agent 请求失败')
      ElMessage.error(humanizeUserError(info.message).message)
      appendErrorCard(info.message, {
        retryable: info.retryable,
        nextAction: info.nextAction,
        requestId: info.requestId,
      })
      if (isAgentResponseSessionActive(sessionRun.value?.status)) scheduleSessionPoll()
    } else if (sessionRun.value?.status !== 'completed' && sessionRun.value?.status !== 'failed' && sessionRun.value?.status !== 'incomplete') {
      appendErrorCard('已停止本次回答,可点「重试运行」继续,或新建对话', { notifyUnread: false })
    }
    return false
  } finally {
    responseStreams.delete(activityOwner)
    activityStore.clear('admin', activityOwner)
    if (isCurrentSubmission()) {
      activeResponse = null
      loading.value = false
      showTyping.value = false
      syncBusy()
      await scrollToBottom()
      if (sameView() && activeResponse === null) scheduleSessionPoll(deferred)
    }
  }
}

/** 取消当前正在运行的 Agent 响应,可选附带取消原因用于历史沉淀。 */
let pendingCancelKey = ''
async function cancelResponse(reason = ''): Promise<void> {
  const runId = sessionRun.value?.run_id
  const requestedSessionId = sessionId.value
  const requestedUserId = userStore.profile?.id
  if (!runId || !requestedSessionId) {
    ElMessage.warning('尚未收到运行标识，请等待状态同步后再停止')
    return
  }
  const key = `${requestedUserId}:${requestedSessionId}:${runId}`
  if (pendingCancelKey === key) return
  pendingCancelKey = key
  cancellingResponseRunIds.add(runId)
  const isCurrent = () => !sessionPollStopped && requestedSessionId === sessionId.value
    && requestedUserId === userStore.profile?.id && sessionRun.value?.run_id === runId
  try {
    const result = await cancelAgentResponseRun('admin', requestedSessionId, runId, reason)
    if (requestedUserId !== userStore.profile?.id) return
    if (result.status === 'cancelled') {
      stopRequestedResponseRunIds.delete(runId)
      rememberResponseStop(cancelledResponseRunIds, runId)
      if (requestedSessionId === sessionId.value) settlePendingCancelledRunReceipts(runId)
    }
    for (const [owner, stream] of responseStreams) {
      if (stream.sessionId !== requestedSessionId || stream.runId !== runId) continue
      activityStore.clear('admin', owner)
      stream.handle.abort()
    }
    if (!isCurrent()) return
    sessionRun.value = { ...sessionRun.value!, status: result.status, error: result.error || '', output_text: result.output_text }
    activeResponse = null
    activityStore.clear('admin', '')
    loading.value = false
    showTyping.value = false
    syncBusy()
    invalidateSessionPoll()
    if (result.status === 'failed' || result.status === 'incomplete') {
      appendErrorCard(result.status === 'failed'
        ? `任务已失败：${result.error || '请查看运行详情'}`
        : `任务未完成：${result.error || '请查看运行详情'}`)
    } else {
      if (result.status === 'completed' && result.output_text && !messages.value.some((message) => message.role === 'assistant' && message.payload.content === result.output_text)) {
        messages.value.push(assistantEntry({ type: 'text', content: result.output_text, status: 'completed' }))
      }
      const hint = result.status === 'completed'
        ? '任务已完成，无需停止；已保留最终结果。'
        : reason.trim()
          ? `已停止任务（原因：${reason.trim()}），未执行剩余操作；如需继续可重新发起。`
          : '已停止任务，未执行剩余操作；如需继续可重新发起。'
      messages.value.push(assistantEntry({ type: 'text', content: hint, status: 'completed' }))
    }
    await scrollToBottom()
    if (isCurrent()) scheduleSessionPoll()
  } catch (error) {
    if (requestedUserId !== userStore.profile?.id) return
    // 用户已明确停止；后端未确认时仍关闭本地响应，并禁止团队回执重启模型。
    rememberResponseStop(stopRequestedResponseRunIds, runId)
    if (requestedSessionId === sessionId.value) {
      settlePendingCancelledRunReceipts(runId, '停止请求尚未确认，团队回执仅保留审计，不再自动续跑')
    }
    for (const [owner, stream] of responseStreams) {
      if (stream.sessionId !== requestedSessionId || stream.runId !== runId) continue
      activityStore.clear('admin', owner)
      stream.handle.abort()
    }
    if (!isCurrent()) return
    activeResponse = null
    activityStore.clear('admin', '')
    loading.value = false
    showTyping.value = false
    syncBusy()
    invalidateSessionPoll()
    const info = actionableError(error, '停止请求未确认')
    const content = `停止请求尚未确认，已阻止关联团队回执自动续跑。${info.message.includes('停止请求未确认') ? info.message : `请查看任务状态：${info.message}`}`
    ElMessage.error(content)
    appendErrorCard(content, {
      retryable: false,
      nextAction: info.nextAction || '当前任务状态尚未确认，可再次点击“停止响应”，或等待状态同步',
      requestId: info.requestId,
    })
    scheduleSessionPoll()
  } finally {
    cancellingResponseRunIds.delete(runId)
    if (pendingCancelKey === key) pendingCancelKey = ''
  }
}

/** 用户在取消确认弹层中确认取消,把原因透传给后端。 */
function handleCancelConfirm(reason: string): void {
  cancelPromptVisible.value = false
  void cancelResponse(reason)
}
/* ── 多模态:待发送图片(≤4张/单张≤1.5MB;拖入或粘贴,随下一条消息发送并自动切视觉模型) ── */
const { pendingImages, imageErrors, readingImages, addFiles: addPendingImageFiles, removePendingImage } = useChatImages(
  computed(() => `${userStore.profile?.id ?? ''}:${sessionId.value}`),
)

async function onImageInput(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  await addPendingImageFiles(files)
}

function onComposerPaste(event: ClipboardEvent): void {
  const files = Array.from(event.clipboardData?.files ?? []).filter(
    (file) => CHAT_IMAGE_MIME.test(file.type),
  )
  if (files.length) {
    event.preventDefault()
    void addPendingImageFiles(files)
  }
}

/** 管理小菱微信绑定：识别指令后直接在对话框返回二维码图片。 */
async function handleWechatBindIntent(content: string): Promise<boolean> {
  if (!/微信/.test(content) || !/(绑定|配置|二维码|推送)/.test(content)) return false
  try {
    const binding = await createWechatBindQr()
    const qrImage = await QRCode.toDataURL(binding.qr_content, {
      width: 360,
      margin: 1,
      color: { dark: '#151827', light: '#ffffff' },
    })
    messages.value.push(assistantEntry({
      type: 'text',
      status: 'completed',
      content: [
        '已生成一次性微信绑定二维码，请用手机扫码，在打开的页面粘贴 Webhook 地址或推送 Token。',
        `二维码 10 分钟内有效，绑定成功后立即失效。也可以直接打开：${binding.qr_content}`,
      ].join('\n\n'),
    }, [qrImage]))
    persistSnapshot()
    await forceScrollToBottom()
    return true
  } catch (error: unknown) {
    messages.value.push(assistantEntry({
      type: 'text',
      status: 'failed',
      content: `微信绑定二维码生成失败：${error instanceof Error ? error.message : '请确认已配置 SECOPS_PUBLIC_BASE_URL 后重试。'}`,
    }))
    persistSnapshot()
    await forceScrollToBottom()
    return true
  }
}

async function sendMessage(): Promise<void> {
  const scopeCurrent = chatScope.capture()
  const content = inputText.value.trim()
  const images = [...pendingImages.value]
  if ((!content && !images.length) || readingImages.value || retryChecking.value || loading.value || sessionRestoring.value || sessionBusy.value) return
  messages.value.push(userEntry(content || '(图片)', images.length ? images.map((item) => item.dataUrl) : undefined))
  persistSnapshot()
  pendingImages.value = []
  inputText.value = ''
  // 新对话自动命名:首条用户消息提炼为会话标题
  if (autoTitleAgentChatSession(chatStorageKey.value, sessionId.value, content)) {
    switcherRef.value?.reload?.()
  }
  await forceScrollToBottom()
  if (!scopeCurrent()) return

  if (!images.length && await handleWechatBindIntent(content)) return

  const currentUserMessage = [...conversationHistory()].reverse().find((item) => item.role === 'user')
  await runResponse({
    action: 'start',
    surface: 'admin',
    session_id: sessionId.value,
    messages: currentUserMessage ? [currentUserMessage] : [],
    use_server_history: true,
  })
}

async function decideApproval(entry: ChatEntry, decision: ResponseApprovalDecision): Promise<void> {
  const scopeCurrent = chatScope.capture()
  const approval = entry.approval
  if (!approval || approval.status !== 'pending' || loading.value) return
  const { action, confirmation = '' } = decision
  approval.status = 'submitting'
  setTimelineCallStatus(approval.call_id, action === 'approve' ? 'running' : 'rejected')
  const succeeded = await runResponse({
    action,
    surface: 'admin',
    session_id: sessionId.value,
    messages: [],
    run_id: approval.run_id,
    call_id: approval.call_id,
    confirmation,
  })
  if (!scopeCurrent()) return
  approval.status = succeeded ? (action === 'approve' ? 'approved' : 'rejected') : 'pending'
  if (!succeeded) setTimelineCallStatus(approval.call_id, 'failed', '审批续跑失败，可重试')
  else if (action === 'reject') setTimelineCallStatus(approval.call_id, 'rejected')
}

async function copySensitiveValues(entry: ChatEntry): Promise<void> {
  const values = entry.sensitiveResult?.values ?? []
  if (!values.length) return
  try {
    await navigator.clipboard.writeText(values.join('\n'))
    ElMessage.success('已复制')
  } catch {
    ElMessage.error('复制失败，请手动选择文本')
  }
}

/** 消息复制反馈:记录最近复制成功的条目 id,图标短暂变勾(与用户端对齐)。 */
const copiedEntryId = ref('')
let copiedResetTimer: number | undefined

async function copyMessage(entry: ChatEntry): Promise<void> {
  const text = entry.payload.content ?? ''
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success('已复制')
  } catch {
    ElMessage.error('复制失败，请手动选择文本')
    return
  }
  copiedEntryId.value = entry.id
  window.clearTimeout(copiedResetTimer)
  copiedResetTimer = window.setTimeout(() => { copiedEntryId.value = '' }, 1500)
}

async function submitInput(entry: ChatEntry, selectedAnswer?: string): Promise<void> {
  const scopeCurrent = chatScope.capture()
  const request = entry.inputRequest
  if (request && selectedAnswer !== undefined) request.answer = selectedAnswer
  const answer = request?.answer.trim() ?? ''
  if (!request || request.status !== 'pending' || !answer || loading.value) return
  request.status = 'submitting'
  if (!request.answerSent) {
    messages.value.push(userEntry(answer))
    request.answerSent = true
  }
  setTimelineCallStatus(request.call_id, 'running')
  const succeeded = await runResponse({
    action: 'answer',
    surface: 'admin',
    session_id: sessionId.value,
    messages: [],
    run_id: request.run_id,
    call_id: request.call_id ?? '',
    answer,
  })
  if (!scopeCurrent()) return
  request.status = succeeded ? 'answered' : 'pending'
  setTimelineCallStatus(
    request.call_id,
    succeeded ? 'completed' : 'failed',
    succeeded ? undefined : '提交答案后续跑失败，可重试',
  )
}

function toggleTable(id: string): void {
  const next = new Set(expandedTables.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedTables.value = next
}

function visibleRows(entry: ChatEntry): Array<Record<string, unknown>> {
  const rows = entry.payload.rows ?? []
  return expandedTables.value.has(entry.id) ? rows : rows.slice(0, 10)
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && visible.value) {
    closePanel()
    return
  }
  // 与用户端对齐:面板可见时按 / 聚焦输入框(输入中/组合键不拦截)
  if (!visible.value || event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return
  const target = event.target as HTMLElement | null
  if (target?.closest('input, textarea, [contenteditable="true"]')) return
  event.preventDefault()
  chatInputRef.value?.focus()
}

function handleSubmitKey(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault()
    void sendMessage()
  }
}

/** 会话归档:服务端成功后才本地移除;失败保留会话并重新发现。 */
async function handleSessionArchive(sessionId: string): Promise<void> {
  const scopeCurrent = chatScope.captureAccount()
  try {
    await archiveAgentMeshSession('admin', sessionId)
    if (!scopeCurrent()) return
    switcherRef.value?.removeSession(sessionId)
  } catch {
    if (!scopeCurrent()) return
    ElMessage.warning('服务端归档失败,会话保留在列表中')
    switcherRef.value?.restoreSessionAfterArchiveFailure()
    switcherRef.value?.refreshFromAgentMesh()
  }
}

function handleAlertAction(prompt?: string): void {
  if (!prompt) return
  inputText.value = prompt
  void sendMessage()
}

function showReconnectHint(): void {
  reconnectHint.value = true
  if (reconnectHintTimer !== undefined) window.clearTimeout(reconnectHintTimer)
  reconnectHintTimer = window.setTimeout(() => { reconnectHint.value = false }, 6000)
}

/** 网络恢复后立即无感接管进度,无需用户手动刷新。 */
function handleOnline(): void {
  sessionPollFailures = 0
  showReconnectHint()
  scheduleSessionPoll(true)
}

function handleOffline(): void {
  sessionPollError.value = '网络断开,恢复后自动继续'
}

/** 回到前台时立即同步一次,避免长任务被标签页冻结后出现陈旧进度。 */
function handleVisibilityChange(): void {
  if (document.visibilityState !== 'visible') return
  if (!sessionPollStopped && sessionId.value && isAgentResponseSessionOccupied(sessionRun.value?.status)) {
    scheduleSessionPoll(true)
  }
}

watch([() => userStore.profile?.id, () => userStore.token], () => {
  chatAccountEpoch.value += 1
  agentTeamRefreshGeneration += 1
  meshBridge.stop()
  activeResponse = null
  sessionPollStopped = true
  invalidateSessionPoll()
  sessionId.value = ''
  historyWindow.reset('')
  latestHistorySession = null
  historyHasMore.value = false
  historyLoading.value = false
  inputText.value = ''
  messages.value = []
  meshSessions.value = []
  backgroundBusySessions.clear()
  sessionRun.value = null
  sessionSnapshotSignature = ''
  sessionPollFailures = 0
  sessionPollError.value = ''
  sessionLastPolledAt.value = ''
  sessionRestoring.value = true
  agentTeams.value = []
  agentTeamLoading.value = false
  agentTeamError.value = ''
  loading.value = false
  showTyping.value = false
  uploading.value = false
  resetUploadProgress()
  dragActive.value = false
  cancelPromptVisible.value = false
  lastActiveToolName.value = ''
  activityStore.clear('admin')
  restoreGeneration += 1
  clearUnconfirmedStart()
  unreadAlerts.value = 0
  reportedAlertKeys.clear()
  expandedTables.value = new Set()
  selectedTeamId.value = null
  runningSinceMs.value = null
  sandboxProgress.value = ''
  sessionPollStopped = false
  if (userStore.profile && !isLoggingOut()) meshBridge.start()
}, { flush: 'sync' })

onBeforeUnmount(() => {
  agentTeamRefreshGeneration += 1
  adminHeaderTriggerObserver?.disconnect()
  adminHeaderTriggerObserver = undefined
  clearUnconfirmedStart()
  rememberCurrentDraft()
  if (elapsedTimer !== undefined) window.clearInterval(elapsedTimer)
  meshBridge.stop()
  persistSnapshot()
  sessionPollStopped = true
  invalidateSessionPoll()
  activeResponse?.abort()
  activityStore.clear('admin')
  if (reconnectHintTimer !== undefined) window.clearTimeout(reconnectHintTimer)
  window.clearTimeout(copiedResetTimer)
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('online', handleOnline)
  window.removeEventListener('offline', handleOffline)
  window.removeEventListener('resize', handlePanelViewportResize)
  window.removeEventListener('prism:open-admin-copilot', handleExternalOpen)
  window.removeEventListener('prism:close-admin-copilot', handleExternalClose)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
})

/** 页面主动引导唤起管理副驾驶，可按服务端验证的当前账号会话定位来源。 */
async function handleExternalOpen(event: Event): Promise<void> {
  const detail = (event as CustomEvent<{ prefill?: string; sessionId?: string }>).detail
  if (detail?.prefill) inputText.value = detail.prefill
  await openPanel()
  if (typeof detail?.sessionId === 'string' && detail.sessionId.length <= 128) {
    await switcherRef.value?.refreshFromAgentMesh(detail.sessionId)
  }
  nextTick(() => chatInputRef.value?.focus())
}

let elapsedTimer: number | undefined
onMounted(() => {
  syncAdminHeaderTriggerSlotPresence()
  if (!isLoggingOut()) meshBridge.start()
  elapsedTimer = window.setInterval(() => { nowTickMs.value = Date.now() }, 1000)
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('online', handleOnline)
  window.addEventListener('offline', handleOffline)
  window.addEventListener('resize', handlePanelViewportResize)
  window.addEventListener('prism:open-admin-copilot', handleExternalOpen)
  window.addEventListener('prism:close-admin-copilot', handleExternalClose)
  document.addEventListener('visibilitychange', handleVisibilityChange)
})

// 团队卡插在最近一次用户提问后的第一条“有正文或询问”的助手回复之前：
// 执行过程在上，小菱结论与询问始终在对话最下面。
const teamCardsIndex = computed(() => {
  const list = messages.value
  let lastUser = -1
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (list[index].role === 'user') { lastUser = index; break }
  }
  for (let index = lastUser + 1; index < list.length; index += 1) {
    const entry = list[index]
    if (entry.role !== 'assistant') continue
    const hasAnswer = Boolean(String(entry.payload?.content ?? '').trim())
      || Boolean(entry.approval || entry.inputRequest)
    if (hasAnswer) return index
  }
  return list.length
})

// SSE 提交完成后，实际写入与独立核验仍由团队账本持续提供。
watch(() => [agentTeams.value, messages.value, messages.value.length], () => {
  for (const team of agentTeams.value) {
    if (team.user_id !== undefined && team.user_id !== userStore.profile?.id) continue
    for (const message of messages.value) applyTeamResultToToolCalls(message.toolCalls ?? [], team)
  }
})
</script>

<template>
  <div class="admin-copilot" :class="{ 'is-open': visible }">
    <Teleport :to="triggerTeleportTarget">
      <button
        v-if="!visible && props.showLauncher !== false"
        class="copilot-trigger"
        :class="{ 'is-busy': mascotStatus !== 'idle', 'is-header-trigger': useAdminHeaderTrigger, 'is-floating-trigger': !useAdminHeaderTrigger }"
        type="button"
        :aria-label="unreadAlerts ? '打开' + ASSISTANT_NAME + '，有' + unreadAlerts + '项未读异常' : '打开' + ASSISTANT_NAME"
        :title="ASSISTANT_NAME"
        @click="openPanel"
      >
        <PrismMascot :size="useAdminHeaderTrigger ? 32 : 44" :status="mascotStatus" />
        <span v-if="unreadAlerts" class="unread-dot" aria-hidden="true"></span>
      </button>
    </Teleport>

    <section
      v-if="visible"
      ref="panelRef"
      class="copilot-panel"
      data-assistant-panel="admin"
      :class="{ 'is-dragging': dragging, 'is-resizing': resizing, 'drag-over': dragActive }"
      :style="panelStyle"
      role="dialog"
      aria-label="管理副驾驶对话"
      @pointermove="moveDrag"
      @pointerup="endDrag"
      @pointercancel="endDrag"
          @lostpointercapture="endDrag"
      @dragenter.prevent="onDragEnter"
      @dragover.prevent="onDragOver"
      @dragleave.prevent="onDragLeave"
      @drop.prevent="onDrop"
    >
      <div v-if="dragActive" class="drop-mask">
        <div class="drop-mask-text">松开鼠标,把文件交给小菱建项目</div>
      </div>
      <header class="copilot-header" :class="{ 'is-running': ['thinking', 'working'].includes(mascotStatus) }">
        <button class="panel-drag-handle" type="button" aria-label="移动管理副驾驶窗口" title="拖拽移动窗口" @pointerdown="beginDrag">
          ⠿
        </button>
        <div class="copilot-identity">
          <div class="copilot-avatar">
            <PrismMascot :size="30" :status="mascotStatus" />
          </div>
          <div class="copilot-title-block">
            <div class="copilot-title-line">
              <strong>{{ ASSISTANT_NAME }}</strong>
              <span class="copilot-run-badge" :class="`run-${mascotStatus}`"><i></i>{{ runStatusLabel }}</span>
              <span v-if="sessionPollError" class="copilot-sync-status is-error" role="status">{{ sessionPollError }}</span>
              <span v-else-if="reconnectHint" class="copilot-sync-status is-reconnect" role="status">网络已恢复,继续执行</span>
              <span v-else-if="sessionLastPolledAt" class="copilot-sync-status" role="status">已同步 {{ sessionLastPolledAt }}</span>
              <button
                v-if="canRetryRun"
                class="retry-run-btn"
                type="button"
                title="从失败位置继续运行，不会重放已执行的审批操作"
                @click="retryRun()"
              >重试运行</button>
            </div>
            <AgentSessionSwitcher
              ref="switcherRef"
                  :key="`${chatStorageKey}:${chatAccountEpoch}`"
              class="copilot-session-switch"
              :storage-key="chatStorageKey"
              :account-key="userStore.profile?.id"
              :legacy-key="legacySessionKey"
              id-prefix="admin"
              :welcome-text="WELCOME_TEXT"
              :discover-remote="true"
              @select="handleSessionSelect"
              @sessions-changed="handleSwitcherReady"
              @session-restored="meshBridge.reviveSession"
              @archive="handleSessionArchive"
            />
          </div>
        </div>
        <div class="copilot-header-actions">
          <button
            class="header-mini-btn"
            type="button"
            title="进入管理员小菱协同群与动态运维"
            @click="openButlerCouncil"
          >协同群</button>
          <button
            class="header-mini-btn"
            type="button"
            title="设置小菱管家偏好"
            :aria-expanded="butlerPrefsOpen"
            @click="toggleButlerPrefs"
          >偏好</button>
          <button
            class="header-mini-btn"
            type="button"
            title="查看我的权限转交回执"
            :aria-expanded="myEscalationsOpen"
            @click="toggleMyEscalations"
          >回执</button>
          <button
            class="header-mini-btn"
            type="button"
            title="导出当前对话为 Markdown"
            @click="exportConversationMarkdown"
          >导出</button>
          <AssistantSurfaceSwitch current="admin" :admin-unread="unreadAlerts" @select="emit('switch-surface', $event)" />
          <div id="roundtable-admin-assistant-slot" class="roundtable-assistant-slot"></div>
          <button class="icon-button" type="button" aria-label="收起管理副驾驶" title="收起" @click="closePanel()">
            <el-icon><Close /></el-icon>
          </button>
        </div>
      </header>

      <div v-if="butlerPrefsOpen" class="butler-prefs-popover">
        <label class="butler-pref-field">
          <span>回答风格</span>
          <select v-model="butlerPrefs.reply_style">
            <option value="concise">精炼直给</option>
            <option value="detailed">详尽展开</option>
            <option value="coach">教学引导</option>
          </select>
        </label>
        <label class="butler-pref-field">
          <span>默认侧重</span>
          <select v-model="butlerPrefs.review_focus">
            <option value="balanced">全面均衡</option>
            <option value="security">安全优先</option>
            <option value="performance">性能优先</option>
            <option value="maintainability">可维护性</option>
          </select>
        </label>
        <label class="butler-pref-field">
          <span>页面演示</span>
          <select v-model="butlerPrefs.cursor_mode">
            <option value="silent">静默快执</option>
            <option value="guided">视觉演示</option>
          </select>
        </label>
        <label class="butler-pref-field">
          <span>自定义嘱咐</span>
          <input v-model="butlerPrefs.custom_note" maxlength="200" placeholder="例如：涉及高危运维先给出回滚方案" >
        </label>
      </div>

      <div v-if="myEscalationsOpen" class="butler-escalations-popover" role="region" aria-label="权限转交回执">
        <div class="butler-esc-head">
          <strong>我的权限转交回执</strong>
          <button
            type="button"
            class="header-mini-btn"
            :disabled="myEscalationsLoading"
            @click="loadMyEscalations()"
          >{{ myEscalationsLoading ? '刷新中…' : '刷新' }}</button>
        </div>
        <p v-if="myEscalationsLoading && !myEscalations.length" class="butler-esc-empty">正在加载转交记录…</p>
        <p v-else-if="myEscalationsError" class="butler-esc-error">{{ myEscalationsError }}</p>
        <p v-else-if="!myEscalations.length" class="butler-esc-empty">近期暂无转交至协同群的协助请求。</p>
        <ul v-else class="butler-esc-list">
          <li v-for="item in myEscalations" :key="item.id" class="butler-esc-item">
            <div class="butler-esc-row">
              <code class="butler-esc-perm">{{ item.permission }}</code>
              <span
                class="butler-esc-badge"
                :class="item.status === 'resolved' ? 'is-resolved' : item.status === 'rejected' ? 'is-rejected' : 'is-pending'"
              >{{ escalationStatusLabel(item.status) }}</span>
            </div>
            <div class="butler-esc-meta">
              <span>{{ dayjs(item.create_time).format('MM-DD HH:mm') }}</span>
              <span v-if="item.resolved_by_name"> · 处理人：{{ item.resolved_by_name }}</span>
            </div>
            <p v-if="item.resolution_note" class="butler-esc-note">说明：{{ item.resolution_note }}</p>
          </li>
        </ul>
      </div>

      <div v-if="['thinking', 'working'].includes(mascotStatus) && lastActiveToolName" class="copilot-progress">
        {{ toolRunningPhrase(lastActiveToolName, MASCOT_NAME) }}
        <span v-if="runningElapsedLabel" class="progress-elapsed"> · 已运行 {{ runningElapsedLabel }}</span>
        <span v-if="sandboxProgress" class="progress-sandbox"> · {{ sandboxProgress }}</span>
        <span class="progress-watch" title="小菱正在自动跟踪执行进度,无需手动刷新"> · 自动监控</span>
      </div>



      <div ref="messageArea" class="copilot-messages" :class="{ 'is-restoring': sessionRestoring }" aria-live="polite" @click="onMessageClick">
        <Transition name="mascot-float" :css="false">
          <div v-if="sessionRestoring" class="session-restoring-hint" role="status">
            <span class="session-restoring-spinner" aria-hidden="true"></span>
            <span>正在同步对话与进度…</span>
          </div>
        </Transition>
        <button v-if="historyHasMore" class="history-load-button" type="button"
          :disabled="historyLoading || loading || sessionRestoring || sessionBusy"
          @click="loadOlderHistory">{{ historyLoading ? '正在读取…' : '加载更早消息' }}</button>
        <Transition name="copilot-hero" :css="false">
          <div v-if="messages.length <= 1 && !showTyping" class="copilot-hero" aria-hidden="true">
            <div class="copilot-hero-orb">
              <PrismMascot :size="64" status="idle" />
            </div>
            <p class="copilot-hero-title">项目与管理助手</p>
            <p class="copilot-hero-sub">输入任务，我来处理</p>
          </div>
        </Transition>
        <div v-if="messages.length <= 1 && !showTyping" class="quick-questions" aria-label="快捷问题">
          <button
            v-for="question in QUICK_QUESTIONS"
            :key="question"
            class="quick-question"
            type="button"
            :disabled="loading || sessionRestoring || sessionBusy"
            @click="askQuickQuestion(question)"
          >{{ question }}</button>
        </div>
        <template v-for="(entry, entryIndex) in messages" :key="entry.id">
        <template v-if="entryIndex === teamCardsIndex">
          <AgentTeamCard
            v-for="team in agentTeams"
            :key="team.team_id"
            :team="team"
            :loading="agentTeamLoading"
            @open-panel="openTeamPanel"
          />
        </template>
        <article
          v-show="!isSupersededProgress(entryIndex)"
          class="message-row"
          :class="[`is-${entry.role}`, { 'has-timeline': entry.toolCalls?.length || entry.auditPhases?.length, 'has-error': entry.payload.type === 'error' }]"
        >
          <div v-if="entry.role === 'assistant'" class="message-avatar">
            <PrismMascot :size="22" :status="'idle'" />
          </div>
          <div class="message-stack" :class="{ 'has-response-control': entry.toolCalls?.length || entry.approval || entry.inputRequest }">
            <ResponseToolTimeline
              v-if="entry.toolCalls?.length || entry.auditPhases?.length"
              :calls="entry.toolCalls ?? []"
              :audit-phases="entry.auditPhases"
              :active="Boolean(entry.runId && entry.runId === sessionRun?.run_id && isAgentResponseSessionActive(sessionRun?.status))"
              :subject="MASCOT_NAME"
            />
            <template v-for="tc in entry.toolCalls ?? []" :key="`denial-${tc.key}`">
              <div v-if="tc.denialRecovery" class="butler-denial-card" role="note">
                <div class="butler-denial-head">
                  <span class="butler-denial-badge">小菱管家贴士</span>
                  <strong>{{ tc.denialRecovery.title || '换个方式帮你推进' }}</strong>
                </div>
                <p class="butler-denial-msg">
                  {{ tc.denialRecovery.butler_message || tc.denialRecovery.reason_plain || tc.denialRecovery.message }}
                </p>
                <div v-if="tc.denialRecovery.alternatives?.length" class="butler-denial-actions">
                  <button
                    v-for="(alt, altIdx) in tc.denialRecovery.alternatives"
                    :key="altIdx"
                    type="button"
                    class="butler-denial-chip"
                    :title="alt.description || alt.label"
                    :disabled="alt.action_kind === 'escalate_council' && (escalatingAdminDenialKeys.has(`denial-${tc.key}`) || escalatedAdminDenialKeys.has(`denial-${tc.key}`))"
                    @click="handleAdminDenialAlternative(alt, tc.denialRecovery, `denial-${tc.key}`)"
                  >
                    {{
                      alt.action_kind === 'escalate_council'
                        ? (escalatedAdminDenialKeys.has(`denial-${tc.key}`) ? '已转交协同群' : escalatingAdminDenialKeys.has(`denial-${tc.key}`) ? '转交中…' : alt.label)
                        : alt.label
                    }}
                  </button>
                </div>
              </div>
            </template>
            <div
              v-if="entry.payload.type === 'text' && entry.role === 'assistant' && (entry.payload.content || entry.images?.length)"
              class="message-bubble markdown-body"
              :class="{ 'is-conclusion': isTeamConclusion(entry.payload.content || '') }"
            >
              <div v-if="entry.images?.length" class="msg-images">
                <img v-for="(img, imgIndex) in entry.images" :key="imgIndex" :src="img" alt="小菱发送的图片">
              </div>
              <div
                v-if="entry.payload.content"
                v-html="renderAuthorizedAgentMarkdown(entry.payload.content, router, userStore)"
              />
            </div>
            <!-- 助手消息 hover 复制按钮(与用户端对齐) -->
            <button
              v-if="entry.payload.type === 'text' && entry.payload.content && entry.role === 'assistant'"
              class="message-copy-btn"
              :class="{ 'is-copied': copiedEntryId === entry.id }"
              type="button"
              :title="copiedEntryId === entry.id ? '已复制' : '复制这条回复'"
              :aria-label="copiedEntryId === entry.id ? '已复制' : '复制这条回复'"
              @click="copyMessage(entry)"
            >
              <el-icon v-if="copiedEntryId === entry.id" aria-hidden="true"><CircleCheck /></el-icon>
              <el-icon v-else aria-hidden="true"><DocumentCopy /></el-icon>
            </button>
            <div
              v-else-if="entry.payload.type === 'text' && (entry.payload.content || entry.images?.length || entry.imageAssets?.length)"
              class="message-bubble"
            >
              <div v-if="entry.images?.length" class="msg-images">
                <img v-for="(img, imgIndex) in entry.images" :key="imgIndex" :src="img" alt="图片附件" >
              </div>
              <div v-if="entry.imageAssets?.length" class="msg-images">
                <AuthenticatedChatImage
                  v-for="asset in entry.imageAssets" :key="asset.id"
                  :asset-id="asset.id" :owner-id="entry.assetOwnerId"
                />
              </div>
              {{ entry.payload.content }}
            </div>

            <!-- 页面引导:模型约定路由 + 指令导航按钮,鉴权由 AgentNavLink 同源守卫裁决 -->
            <div v-if="entry.role === 'assistant' && entry.navigations?.length" class="nav-directives">
              <AgentNavLink
                v-for="nav in entry.navigations"
                :key="nav.route"
                :href="nav.route"
                :label="nav.label || '前往对应管理页'"
                :hint="nav.hint"
                :session-id="sessionId"
                prominent
              />
            </div>

            <section v-if="entry.sensitiveResult" class="sensitive-result" aria-live="assertive">
              <header>
                <strong>{{ entry.sensitiveResult.title }}</strong>
                <button
                  type="button"
                  class="sensitive-copy"
                  aria-label="复制全部一次性结果"
                  title="复制全部"
                  @click="copySensitiveValues(entry)"
                >
                  <el-icon><DocumentCopy /></el-icon>
                </button>
              </header>

      <div v-if="butlerPrefsOpen" class="butler-prefs-popover">
        <label class="butler-pref-field">
          <span>回答风格</span>
          <select v-model="butlerPrefs.reply_style">
            <option value="concise">精炼直给</option>
            <option value="detailed">详尽展开</option>
            <option value="coach">教学引导</option>
          </select>
        </label>
        <label class="butler-pref-field">
          <span>默认侧重</span>
          <select v-model="butlerPrefs.review_focus">
            <option value="balanced">全面均衡</option>
            <option value="security">安全优先</option>
            <option value="performance">性能优先</option>
            <option value="maintainability">可维护性</option>
          </select>
        </label>
        <label class="butler-pref-field">
          <span>页面演示</span>
          <select v-model="butlerPrefs.cursor_mode">
            <option value="silent">静默快执</option>
            <option value="guided">视觉演示</option>
          </select>
        </label>
        <label class="butler-pref-field">
          <span>自定义嘱咐</span>
          <input v-model="butlerPrefs.custom_note" maxlength="200" placeholder="例如：涉及高危运维先给出回滚方案" >
        </label>
      </div>

      <div v-if="myEscalationsOpen" class="butler-escalations-popover" role="region" aria-label="权限转交回执">
        <div class="butler-esc-head">
          <strong>我的权限转交回执</strong>
          <button
            type="button"
            class="header-mini-btn"
            :disabled="myEscalationsLoading"
            @click="loadMyEscalations()"
          >{{ myEscalationsLoading ? '刷新中…' : '刷新' }}</button>
        </div>
        <p v-if="myEscalationsLoading && !myEscalations.length" class="butler-esc-empty">正在加载转交记录…</p>
        <p v-else-if="myEscalationsError" class="butler-esc-error">{{ myEscalationsError }}</p>
        <p v-else-if="!myEscalations.length" class="butler-esc-empty">近期暂无转交至协同群的协助请求。</p>
        <ul v-else class="butler-esc-list">
          <li v-for="item in myEscalations" :key="item.id" class="butler-esc-item">
            <div class="butler-esc-row">
              <code class="butler-esc-perm">{{ item.permission }}</code>
              <span
                class="butler-esc-badge"
                :class="item.status === 'resolved' ? 'is-resolved' : item.status === 'rejected' ? 'is-rejected' : 'is-pending'"
              >{{ escalationStatusLabel(item.status) }}</span>
            </div>
            <div class="butler-esc-meta">
              <span>{{ dayjs(item.create_time).format('MM-DD HH:mm') }}</span>
              <span v-if="item.resolved_by_name"> · 处理人：{{ item.resolved_by_name }}</span>
            </div>
            <p v-if="item.resolution_note" class="butler-esc-note">说明：{{ item.resolution_note }}</p>
          </li>
        </ul>
      </div>
              <code v-for="value in entry.sensitiveResult.values" :key="value">{{ value }}</code>
              <p>{{ entry.sensitiveResult.notice }}</p>
            </section>

            <div v-else-if="entry.payload.type === 'report'" class="report-card">
              <div class="card-title">{{ entry.payload.title }}</div>
              <p class="report-summary">{{ entry.payload.summary }}</p>
              <div class="report-counts">
                <div v-for="key in ['completed', 'in_progress', 'not_started']" :key="key">
                  <strong>{{ entry.payload.counts?.[key] ?? 0 }}</strong>
                  <span>{{ entry.payload.count_labels?.[key] ?? key }}</span>
                </div>
              </div>
              <div v-if="entry.payload.risks?.length" class="report-section">
                <b>风险与阻塞</b>
                <ul><li v-for="risk in entry.payload.risks" :key="risk">{{ risk }}</li></ul>
              </div>
              <div class="report-section">
                <b>下一步建议</b>
                <ol><li v-for="item in entry.payload.suggestions" :key="item">{{ item }}</li></ol>
              </div>
            </div>

            <!-- 错误卡片:失败/停止留在消息流,带重试与新建对话(与用户端对齐) -->
            <div v-if="entry.payload.type === 'error'" class="copilot-error-card">
              <div class="copilot-error-head">
                <el-icon aria-hidden="true"><CircleCloseFilled /></el-icon>
                <span>这次没有完成</span>
              </div>
              <p class="copilot-error-text">{{ entry.payload.content }}</p>
              <p v-if="entry.payload.next_action" class="copilot-error-next">{{ entry.payload.next_action }}</p>
              <p v-if="entry.payload.request_id" class="copilot-error-request">请求编号：{{ entry.payload.request_id }}</p>
              <div class="copilot-error-actions">
                <button
                  v-if="entry.payload.retryable !== false"
                  class="copilot-error-btn is-retry"
                  type="button"
                  :disabled="!canRetryRun"
                  title="从失败位置继续运行"
                  @click="retryFromErrorCard()"
                >重试</button>
                <button
                  class="copilot-error-btn"
                  type="button"
                  aria-label="新建独立对话"
                  title="新建独立对话,当前任务记录保留"
                  @click="startNewChat()"
                >新建对话</button>
              </div>
            </div>

            <div v-else-if="entry.payload.type === 'alert'" class="alert-card">
              <div class="card-title"><el-icon><WarningFilled /></el-icon>{{ entry.payload.title }}</div>
              <p>{{ entry.payload.description }}</p>
              <p><b>影响：</b>{{ entry.payload.impact }}</p>
              <p><b>建议：</b>{{ entry.payload.suggestion }}</p>
              <button class="warning-action" type="button" @click="handleAlertAction(entry.payload.action_prompt)">
                {{ entry.payload.action_label || '立即处理' }}
              </button>
            </div>

            <div v-else-if="entry.payload.type === 'table'" class="table-card">
              <div class="table-heading">
                <strong>{{ entry.payload.title }}</strong>
                <span>共 {{ entry.payload.total ?? 0 }} 条</span>
              </div>
              <div v-if="entry.payload.rows?.length" class="table-scroll">
                <table>
                  <thead><tr><th v-for="column in entry.payload.columns" :key="column">{{ column }}</th></tr></thead>
                  <tbody>
                    <tr v-for="(row, index) in visibleRows(entry)" :key="index">
                      <td v-for="column in entry.payload.columns" :key="column">{{ row[column] ?? '-' }}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div v-else class="empty-table">没有查到数据</div>
              <button
                v-if="(entry.payload.rows?.length ?? 0) > 10"
                class="expand-button"
                type="button"
                @click="toggleTable(entry.id)"
              >
                {{ expandedTables.has(entry.id) ? '收起' : '展开全部' }}
              </button>
            </div>

            <ResponseApprovalCard
              v-if="entry.approval"
              :approval="entry.approval"
              :loading="loading"
              @decide="decideApproval(entry, $event)"
            />

            <ResponseInputCard
              v-if="entry.inputRequest"
              :request="entry.inputRequest"
              :loading="loading"
              @update:answer="entry.inputRequest.answer = $event"
              @submit="submitInput(entry, $event)"
            />

            <time v-if="entry.time">{{ entry.time }}</time>
          </div>
        </article>
        </template>

        <!-- 本轮还没有小菱结论时，团队卡在最下方；有结论后卡片位于结论之前。 -->
        <template v-if="teamCardsIndex >= messages.length">
          <AgentTeamCard
            v-for="team in agentTeams"
            :key="team.team_id"
            :team="team"
            :loading="agentTeamLoading"
            @open-panel="openTeamPanel"
          />
        </template>


        <!-- 星图随消息流滚动，不再钉在消息区上方挤占对话；团队全部收口后隐藏，结果见团队卡片。 -->
        <section v-if="showLiveGraph" class="copilot-team-graph" :class="{ 'is-collapsed': graphCollapsed }" aria-label="团队实时进度">
          <AgentTeamLiveGraph collapsible :collapsed="graphCollapsed" @toggle-collapse="toggleGraphCollapsed" :teams="liveGraphTeams" :forming="teamForming" :error="agentTeamError" @open-detail="openTeamPanel($event.team_id)" />
        </section>

        <div v-if="thinkingCityActive" class="typing-row">
          <div class="message-avatar">
            <PrismMascot :size="22" :status="'running'" />
          </div>
          <div class="typing-bubble" :class="{ 'is-city-open': thinkingCityOpen }">
            <PrismMascot :size="28" :status="mascotStatus" />
            <span class="typing-label">{{ showTyping ? '小菱正在想' : '子 Agent 正在协作' }}</span>
            <i></i><i></i><i></i>
            <button
              class="thinking-city-toggle"
              type="button"
              :aria-expanded="thinkingCityOpen"
              :title="thinkingCityOpen ? '收起思考城市' : '看看小菱的执行进度'"
              @click="thinkingCityOpen = !thinkingCityOpen"
            >{{ thinkingCityOpen ? '收起' : '看看在想什么' }}</button>
          </div>
        </div>
        <Transition name="thinking-city" :css="false">
          <div v-if="thinkingCityActive && thinkingCityOpen" class="thinking-city-wrap">
            <ThinkingCity :animated="false" :active="thinkingCityActive" :team-ids="activeThinkingTeamIds" />
          </div>
        </Transition>
      </div>

      <footer class="copilot-input-area">
        <div v-if="uploadStatusVisible" class="upload-status" role="status" aria-label="上传进度">
          <span class="upload-status-text" :title="uploadProgress.phase">{{ uploadProgress.phase }}</span>
          <progress
            class="upload-status-fluid"
            :value="uploadPercent" max="100" aria-label="上传进度"
          />
          <span class="upload-status-count">{{ uploadProgress.completed }}/{{ uploadProgress.total }} 个文件</span>
        </div>
        <p v-if="retryChecking" role="status" class="chat-image-feedback">正在核对上次提交状态，请稍候…</p>
        <p v-if="readingImages" role="status" class="chat-image-feedback">正在读取图片，请稍候…</p>
            <div v-if="imageErrors.length" role="alert" class="chat-image-feedback is-error">
              <p v-for="(error, index) in imageErrors" :key="index">{{ error }}</p>
              <button type="button" @click="imageErrors = []">收起提示</button>
            </div>
            <div v-if="pendingImages.length" class="chat-image-tray" aria-label="待发送图片">
          <div v-for="img in pendingImages" :key="img.id" class="chat-image-chip">
            <img :src="img.dataUrl" :alt="img.name" >
            <button type="button" class="chip-remove" :aria-label="`移除${img.name}`" @click="removePendingImage(img.id)">×</button>
          </div>
          <span class="tray-hint">发送时自动切换视觉模型</span>
        </div>
        <input ref="imageInput" type="file" class="image-upload-input" accept="image/png,image/jpeg,image/gif,image/webp" multiple aria-label="选择图片附件" @change="onImageInput" />
        <div class="composer">
          <textarea
            ref="chatInputRef"
            v-model="inputText"
            rows="1"
            maxlength="2000"
            @paste="onComposerPaste"
            :placeholder="sessionRestoring ? '正在恢复小菱会话' : sessionBusy ? (isAgentResponseSessionWaiting(sessionRun?.status) ? '请先处理待办，或 + 新建对话' : '任务进行中，可 + 新建对话') : '输入指令，或拖入代码文件'"
            aria-label="输入管理指令"
            :disabled="loading || uploading || sessionRestoring || sessionBusy"
            @keydown="handleSubmitKey"
          ></textarea>
          <button
            type="button"
            class="image-upload-button"
            aria-label="添加图片"
            title="添加图片"
            :disabled="loading || readingImages || sessionRestoring || sessionBusy"
            @click="imageInput?.click()"
          >
            <el-icon><Picture /></el-icon>
            <span>添加图片</span>
          </button>
          <button
            v-if="sessionBusy"
            type="button"
            class="stop-button"
            aria-label="取消任务"
            title="取消当前任务"
            @click="cancelPromptVisible = true"
          >
            <el-icon><VideoPause /></el-icon>
          </button>
          <button v-else type="button" class="send-button" :disabled="!canSend" aria-label="发送" title="发送" @click="sendMessage()">
            <el-icon><Promotion /></el-icon>
          </button>
        </div>
      </footer>
      <FloatingChatResizeHandles @resize-start="beginResize" @resize-keydown="resizeByKeyboard" />
    </section>

    <AgentTeamSidePanel :team-id="selectedTeamId" @close="selectedTeamId = null" @ask-member="handleAskMember" />
    <TaskCancelConfirm :visible="cancelPromptVisible" @confirm="handleCancelConfirm" @dismiss="cancelPromptVisible = false" />
    <XiaolingActionOverlay
      v-if="pageActionActive"
      :step-label="lastActiveToolName ? toolRunningPhrase(lastActiveToolName, MASCOT_NAME) : ''"
      :can-stop="sessionBusy"
      @stop="cancelPromptVisible = true"
    />
  </div>
</template>

<style scoped lang="scss">
.admin-copilot {
  /* 管理端主色统一到品牌紫(原亮蓝 #006eff 与全站品牌紫脱节),
     与全局 --brand-500 对齐;--agent-* 变量保留以兼容内部引用。 */
  --agent-primary: var(--brand-500, #5B58E8);
  --agent-primary-strong: var(--brand-600, #4A46D4);
  --agent-primary-soft: var(--brand-50, #EFEEFE);
  --agent-bg: #ffffff;
  --agent-text: #1f2329;
  --agent-text-secondary: #8f959e;
  --agent-border: #e5e6eb;
  --agent-danger: #d54941;
  --agent-warning: #ed7b2f;
  --agent-radius: 12px;
  --agent-shadow: 0 6px 24px rgba(91, 88, 232, 0.16);
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: var(--layer-assistant);
  color: var(--agent-text);
}

button,
textarea,
input { font: inherit; }

.copilot-trigger {
  position: relative;
  width: 60px;
  height: 60px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 50%;
  background: linear-gradient(145deg, #ffffff, #eef0fb);
  box-shadow: 0 8px 24px rgba(91, 88, 232, 0.24), 0 2px 6px rgba(15, 18, 34, 0.1);
  cursor: pointer;
  transition: transform 160ms ease, box-shadow 160ms ease;
}

.copilot-trigger.is-floating-trigger {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: var(--layer-assistant);
}

.copilot-trigger.is-header-trigger {
  width: 44px;
  height: 44px;
  flex: 0 0 44px;
  box-shadow: 0 4px 12px rgba(91, 88, 232, 0.2);
}

.copilot-trigger:hover { transform: scale(1.06) translateY(-2px); box-shadow: 0 12px 30px rgba(91, 88, 232, 0.32), 0 3px 8px rgba(15, 18, 34, 0.12); }
.copilot-trigger.is-busy::after {
  content: '';
  position: absolute;
  inset: -3px;
  border-radius: 50%;
  border: 2px solid transparent;
  border-top-color: var(--agent-primary);
  border-right-color: #2ba471;
  animation: copilot-fab-spin 1.2s linear infinite;
}
@keyframes copilot-fab-spin { to { transform: rotate(360deg); } }
.unread-dot { position: absolute; top: 1px; right: 1px; width: 11px; height: 11px; border: 2px solid #fff; border-radius: 50%; background: var(--agent-danger); }

.copilot-panel {
  display: grid;
  grid-template-areas:
    'header'
    'progress'
    'graph'
    'messages'
    'input';
  /* 消息区保底高度：星图与进度先让位给对话内容。 */
  grid-template-rows: auto auto auto minmax(min(160px, 35cqh), 1fr) auto;
}

.copilot-panel.is-dragging { user-select: none; }
.copilot-panel.is-resizing { user-select: none; }
.copilot-panel > * { min-width: 0; }
.panel-drag-handle { display: grid; place-items: center; flex: 0 0 auto; width: 24px; height: 30px; margin-left: -10px; border: 0; border-radius: 6px; background: transparent; color: var(--agent-text-secondary); font-size: 18px; line-height: 1; cursor: grab; touch-action: none; }
.panel-drag-handle:hover { color: var(--agent-primary); background: rgba(91, 88, 232, 0.08); }
.copilot-panel.is-dragging .panel-drag-handle { cursor: grabbing; }
.copilot-header {
  grid-area: header;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px 10px 16px;
  border-bottom: 1px solid var(--agent-border);
  background: linear-gradient(135deg, rgba(91, 88, 232, 0.06), rgba(61, 188, 217, 0.05) 70%, transparent);
  /* 会话切换下拉(.session-menu)绝对定位在 header 内,不能被裁剪 */
  overflow: visible;
  position: relative;
  z-index: 6;
  border-radius: 18px 18px 0 0;
}
.copilot-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
}
.roundtable-assistant-slot {
  display: flex;
  align-items: center;
  min-width: 0;
}

/* 运行中头部底边流动光线,与用户端 chat-header-flow 呼应 */
.copilot-header::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  background: linear-gradient(90deg, transparent, var(--brand-400, #8E88F5), var(--accent-400, #3DBCD9), transparent);
  background-size: 200% 100%;
  opacity: 0;
  transition: opacity 0.25s ease;
  pointer-events: none;
}
.copilot-header.is-running::after {
  opacity: 1;
  animation: copilot-header-flow 2.2s linear infinite;
}
@keyframes copilot-header-flow {
  0% { background-position: 100% 0; }
  100% { background-position: -100% 0; }
}
.copilot-identity { display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; }
.copilot-title-block { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.copilot-title-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.copilot-identity strong { display: block; font-size: 15px; line-height: 20px; }
.copilot-avatar,
.message-avatar { display: grid; place-items: center; flex: 0 0 auto; border-radius: 50%; background: linear-gradient(145deg, #f2f3ff, #e4ecfb); box-shadow: inset 0 0 0 1px rgba(91, 88, 232, 0.16); overflow: hidden; }
.copilot-avatar { width: 40px; height: 40px; }
.message-avatar { width: 26px; height: 26px; margin-top: 3px; }

.retry-run-btn {
  margin-left: 6px;
  padding: 1px 8px;
  border: 1px solid #d9dce0;
  border-radius: 999px;
  background: #fff;
  color: var(--agent-primary-strong);
  font-size: 11px;
  line-height: 18px;
  cursor: pointer;
}
.retry-run-btn:hover { border-color: var(--agent-primary); background: var(--agent-primary-soft); }
.copilot-run-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  font-weight: 500;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid transparent;
}
.copilot-run-badge i { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.copilot-run-badge.run-idle { color: var(--agent-text-secondary); background: #f2f3f5; border-color: var(--agent-border); }
.copilot-run-badge.run-thinking, .copilot-run-badge.run-working { color: #2f7a3d; background: rgba(43, 164, 113, 0.12); border-color: rgba(43, 164, 113, 0.35); }
.copilot-run-badge.run-thinking i, .copilot-run-badge.run-working i { animation: copilot-run-blink 1s ease-in-out infinite; }
.copilot-run-badge.run-waiting { color: #b68039; background: rgba(217, 168, 87, 0.16); border-color: rgba(217, 168, 87, 0.4); }
.copilot-run-badge.run-waiting i { animation: copilot-run-blink 1s ease-in-out infinite; }
.copilot-sync-status { color: var(--agent-text-secondary); font-size: 9.5px; white-space: nowrap; }
.copilot-sync-status.is-error { color: var(--agent-danger); font-weight: 600; }
.copilot-sync-status.is-reconnect { color: #2e9e5b; font-weight: 600; }
.progress-watch { color: var(--agent-text-placeholder, #9aa1aa); }
@keyframes copilot-run-blink { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }

.copilot-progress {
  grid-area: progress;
  font-size: 11px;
  color: var(--agent-text-secondary);
  background: linear-gradient(90deg, rgba(91, 88, 232, 0.05), rgba(61, 188, 217, 0.05));
  border-bottom: 1px solid var(--agent-border);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.copilot-progress code {
  font-family: monospace;
  color: var(--agent-primary);
  font-size: 10.5px;
  background: rgba(91, 88, 232, 0.08);
  padding: 0 5px;
  border-radius: 3px;
}
.icon-button { flex: 0 0 auto; width: 34px; height: 34px; display: grid; place-items: center; border: 0; border-radius: 50%; color: var(--agent-text-secondary); background: transparent; cursor: pointer; }
.icon-button:hover { color: var(--agent-text); background: #f2f3f5; }

.copilot-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 18px 12px 6px;
}
.copilot-hero-orb {
  filter: drop-shadow(0 10px 26px rgba(91, 88, 232, 0.24)) drop-shadow(0 2px 8px rgba(61, 188, 217, 0.16));
}
.copilot-hero-title {
  margin: 10px 0 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--agent-text);
}
.copilot-hero-sub {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--agent-text-secondary);
}
.copilot-hero-enter-active,
.copilot-hero-leave-active { transition: opacity 0.3s ease, transform 0.3s ease; }
.copilot-hero-enter-from,
.copilot-hero-leave-to { opacity: 0; transform: translateY(8px) scale(0.96); }

.quick-questions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  padding: 4px 0 12px;
}
.quick-question {
  border: 1px solid rgba(91, 88, 232, 0.22);
  border-radius: 999px;
  background: linear-gradient(135deg, rgba(255, 255, 255, 0.92), rgba(239, 238, 254, 0.78));
  color: var(--agent-primary-strong);
  font-size: 12px;
  padding: 6px 14px;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(91, 88, 232, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.7);
  transition: all 160ms ease;
  white-space: nowrap;
  animation: copilot-quick-in 0.4s cubic-bezier(0.16, 0.84, 0.44, 1) backwards;
}
.history-load-button {
  display: block;
  margin: 0 auto 12px;
  min-height: 36px;
  padding: 7px 16px;
  border: 1px solid rgba(91, 88, 232, 0.22);
  border-radius: 999px;
  background: #fff;
  color: var(--agent-primary-strong);
  cursor: pointer;
}
.history-load-button:disabled { cursor: wait; opacity: 0.6; }
.quick-question:nth-child(2) { animation-delay: 60ms; }
.quick-question:nth-child(3) { animation-delay: 120ms; }
@keyframes copilot-quick-in { from { opacity: 0; transform: translateX(10px); } to { opacity: 1; transform: translateX(0); } }
.quick-question:hover:not(:disabled) {
  background: linear-gradient(135deg, #ffffff, var(--agent-primary-soft));
  border-color: rgba(91, 88, 232, 0.4);
  box-shadow: 0 4px 14px rgba(91, 88, 232, 0.18);
  transform: translateY(-1px);
}
.quick-question:disabled { opacity: 0.5; cursor: not-allowed; }

.session-restoring-hint {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 14px 0;
  padding: 8px 12px;
  border: 1px dashed var(--brand-200, #b7b3fb);
  border-radius: 10px;
  background: var(--brand-50, #efefef);
  color: var(--brand-700, #3f3cc7);
  font-size: 12px;
}
.session-restoring-spinner {
  flex: none;
  width: 13px;
  height: 13px;
  border: 2px solid var(--brand-200, #b7b3fb);
  border-top-color: var(--brand-500, #5b58e8);
  border-radius: 50%;
  animation: session-restoring-spin 0.9s linear infinite;
}
@keyframes session-restoring-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .session-restoring-spinner { animation: none; } }

.copilot-team-graph { position: relative; min-width: 0; }
.copilot-team-graph :deep(.live-map-scroll) { max-height: clamp(72px, 20cqh, 240px); }
.copilot-team-graph :deep(.live-work-list) { max-height: clamp(40px, 8cqh, 120px); }
.copilot-messages { grid-area: messages; min-height: 0; min-width: 0; overflow-x: hidden; overflow-y: auto; overscroll-behavior: contain; padding: 16px 14px;
  /* 极淡品牌氛围底 + 滚动渐隐,替代平涂灰 */
  background:
    radial-gradient(circle at 88% 0%, rgba(142, 136, 245, 0.10), transparent 42%),
    radial-gradient(circle at 6% 100%, rgba(61, 188, 217, 0.07), transparent 46%),
    linear-gradient(180deg, #fbfbfe 0%, #f7f8fc 100%);
  -webkit-mask-image: linear-gradient(180deg, transparent 0, #000 8px, #000 calc(100% - 8px), transparent 100%);
  mask-image: linear-gradient(180deg, transparent 0, #000 8px, #000 calc(100% - 8px), transparent 100%);
}
.message-row { display: flex; align-items: flex-start; gap: 8px; margin-bottom: 14px; animation: copilot-msg-in 0.26s cubic-bezier(0.16, 0.84, 0.44, 1) backwards; }
.message-row.is-user { justify-content: flex-end; animation-name: copilot-msg-in-user; }
/* 恢复历史时整片渲染,跳过入场动画避免整屏闪烁 */
.copilot-messages.is-restoring .message-row,
.message-row.has-error,
.message-row.has-timeline { animation: none; }
@keyframes copilot-msg-in { from { opacity: 0; transform: translateY(8px) translateX(-6px); } to { opacity: 1; transform: translateY(0) translateX(0); } }
@keyframes copilot-msg-in-user { from { opacity: 0; transform: translateY(8px) translateX(6px); } to { opacity: 1; transform: translateY(0) translateX(0); } }
.message-stack { max-width: calc(100% - 34px); min-width: 0; position: relative; }

/* hover 复制按钮:默认淡出,气泡悬停/键盘聚焦时可见(与用户端对齐) */
.message-copy-btn {
  position: absolute;
  top: 2px;
  right: 2px;
  z-index: 2;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--gray-200, #e0e3ea);
  border-radius: 6px;
  background: #fff;
  color: var(--gray-500, #6e7689);
  font-size: 13px;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.message-stack:hover .message-copy-btn,
.message-copy-btn:focus-visible { opacity: 1; }
.message-copy-btn:hover { color: var(--brand-600, #4a46d4); border-color: var(--brand-300, #8e88f5); }
.message-copy-btn.is-copied { color: var(--color-success, #4fb87a); border-color: var(--color-success, #4fb87a); opacity: 1; }
.message-stack.has-response-control { width: calc(100% - 34px); }
.message-row.is-user .message-stack { display: flex; align-items: flex-end; flex-direction: column; }
.message-stack time { display: block; margin-top: 5px; color: var(--agent-text-secondary); font-size: 10px; }
.message-bubble { max-width: 100%; min-width: 0; padding: 9px 12px; border-radius: 12px; color: var(--agent-text); font-size: 13px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; position: relative; transition: box-shadow 0.2s ease, transform 0.2s ease; }
/* assistant 气泡:极浅品牌渐变白卡 + 微阴影,替代平涂灰块 */
.message-row.is-assistant .message-bubble,
.message-row.is-assistant .message-bubble.markdown-body {
  background: linear-gradient(160deg, #ffffff 0%, #f7f7ff 55%, #f2f6ff 100%);
  border: 1px solid #e6e4f8;
  border-top-left-radius: 4px;
  box-shadow: 0 2px 10px rgba(91, 88, 232, 0.07), 0 1px 3px rgba(15, 23, 42, 0.05);
}
.message-row.is-assistant .message-stack:hover .message-bubble {
  box-shadow: 0 6px 18px rgba(91, 88, 232, 0.13), 0 2px 6px rgba(15, 23, 42, 0.06);
  transform: translateY(-1px);
}
/* user 气泡:品牌紫渐变 + 投影,替代纯平蓝(置于 assistant 之后确保优先级) */
.is-user .message-bubble {
  color: #fff;
  background: linear-gradient(135deg, var(--agent-primary), var(--agent-primary-strong));
  border: none;
  border-top-right-radius: 4px;
  box-shadow: 0 3px 10px rgba(91, 88, 232, 0.24);
}
.message-bubble.markdown-body {
  max-width: 100%;
  overflow-x: auto;
  white-space: normal;
  -webkit-overflow-scrolling: touch;
}
.message-bubble.markdown-body :deep(p) { margin: 0; }
.message-bubble.markdown-body :deep(ul) { list-style: none; padding-left: 0; margin: 0; }
.message-bubble.markdown-body :deep(li) { margin: 2px 0; }
.message-bubble.markdown-body :deep(ol) { padding-left: 18px; margin: 4px 0; }
/* inline code:灰底品牌字,与用户端对齐 */
.message-bubble.markdown-body :deep(p code),
.message-bubble.markdown-body :deep(li code) {
  font-family: var(--font-mono, 'JetBrains Mono', monospace);
  font-size: 12px;
  background: rgba(91, 88, 232, 0.08);
  color: var(--agent-primary-strong);
  padding: 1px 5px;
  border-radius: 4px;
}
.message-bubble.markdown-body :deep(pre) {
  background: #1e1e2e; color: #cdd6f4;
  border-radius: 8px; padding: 12px;
  overflow-x: auto; font-size: 12px; line-height: 1.5; margin: 8px 0;
}
/* 站内页面引导链接:品牌色导航样式,未授权目标已由守卫隐藏 */
.message-bubble.markdown-body :deep(a) {
  color: var(--agent-primary, #5b58e8);
  font-weight: 600;
  text-decoration: none;
  border-bottom: 1px dashed var(--agent-primary, #5b58e8);
  cursor: pointer;
  transition: border-bottom-color 0.15s ease;
}
.message-bubble.markdown-body :deep(a:hover) {
  border-bottom-style: solid;
}
.nav-directives {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.message-bubble.markdown-body.is-conclusion { border-left: 3px solid var(--brand-500, #5b58e8); }
.message-bubble.markdown-body.is-conclusion :deep(p:first-child) { font-weight: 600; color: var(--gray-900, #1d1f2c); margin-bottom: 4px; }
.message-bubble.markdown-body.is-conclusion :deep(ul) { margin: 4px 0 0; padding-left: 18px; }
.message-bubble.markdown-body :deep(table) {
  display: block;
  width: max-content;
  min-width: 100%;
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  border-collapse: collapse;
  white-space: nowrap;
}
.message-bubble.markdown-body :deep(th),
.message-bubble.markdown-body :deep(td) {
  padding: 7px 9px;
  border-bottom: 1px solid #dfe2e6;
  overflow-wrap: normal;
  text-align: left;
  white-space: nowrap;
  word-break: normal;
}
.message-bubble.markdown-body :deep(th) {
  color: #5b616b;
  background: #fafafa;
  font-weight: 600;
}
.message-bubble.markdown-body :deep(pre) {
  max-width: 100%;
  margin: 7px 0 0;
  padding: 9px;
  overflow-x: auto;
  border-radius: 6px;
  color: #e9edf4;
  background: #20242c;
  white-space: pre;
}

.action-card,
.report-card,
.alert-card,
.table-card { width: 292px; max-width: 100%; overflow: hidden; border: 1px solid var(--agent-border); border-radius: 8px; background: #fff; font-size: 12px; line-height: 1.5; }
.action-card,
.report-card,
.alert-card { padding: 12px; }

/* 错误卡片:失败/停止留痕,带重试与新建对话 */
.copilot-error-card {
  padding: 2px 0 2px 10px;
  border-left: 3px solid var(--color-danger, #dc4961);
}
.copilot-error-head {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--color-danger, #dc4961);
  font-weight: 600;
  font-size: 12.5px;
}
.copilot-error-text {
  margin: 5px 0 0;
  color: var(--color-text-regular, #4f5667);
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}
.copilot-error-next,
.copilot-error-request {
  margin: 4px 0 0;
  color: var(--color-text-secondary, #7b8290);
  font-size: 11.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.copilot-error-actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}
.copilot-error-btn {
  min-height: 32px;
  padding: 0 14px;
  border: 1px solid var(--gray-300, #c8cdd6);
  border-radius: 6px;
  background: #fff;
  color: var(--gray-700, #383e4d);
  font-size: 12px;
  cursor: pointer;
  transition: all 0.15s ease;
}
.copilot-error-btn:hover:not(:disabled) { border-color: var(--brand-400, #6f69ee); color: var(--brand-600, #4a46d4); }
.copilot-error-btn.is-retry { border-color: var(--brand-500, #5b58e8); color: #fff; background: var(--brand-500, #5b58e8); }
.copilot-error-btn.is-retry:hover:not(:disabled) { border-color: var(--brand-600, #4a46d4); background: var(--brand-600, #4a46d4); color: #fff; }
.copilot-error-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.action-card.is-danger { border-color: rgba(213, 73, 65, 0.75); }
.card-title { display: flex; align-items: center; gap: 5px; margin-bottom: 8px; font-size: 13px; font-weight: 650; }
.is-danger .card-title { color: var(--agent-danger); }
.action-card p,
.alert-card p { margin: 6px 0 0; color: #5b616b; }
.action-card .consequence { color: var(--agent-danger); }
.danger-input { width: 100%; height: 34px; margin-top: 10px; padding: 0 9px; border: 1px solid #d8dade; border-radius: 6px; outline: none; }
.danger-input:focus { border-color: var(--agent-danger); }
.card-actions { display: flex; gap: 8px; margin-top: 10px; }
.primary-action,
.secondary-action,
.warning-action { min-height: 32px; padding: 0 11px; border-radius: 6px; cursor: pointer; }
.primary-action { border: 1px solid var(--agent-primary); color: #fff; background: var(--agent-primary); }
.secondary-action { border: 1px solid var(--agent-border); color: #4e5969; background: #fff; }
.action-card.is-danger .primary-action { border-color: var(--agent-danger); background: var(--agent-danger); }
button:disabled { opacity: 0.45; cursor: not-allowed; }
.card-result { margin-top: 10px; padding: 6px 8px; border-radius: 6px; color: #137c4b; background: #e8f7ef; }
.card-result.cancelled { color: #6b7078; background: #f2f3f5; }
.response-tool-name { display: block; margin-top: 7px; overflow-wrap: anywhere; color: var(--agent-primary); }
.response-question { display: block; margin-bottom: 8px; font-weight: 650; }
.response-answer {
  width: 100%;
  min-height: 70px;
  resize: vertical;
  padding: 8px 9px;
  border: 1px solid #d8dade;
  border-radius: 6px;
  outline: none;
}
.response-answer:focus { border-color: var(--agent-primary); }
.response-answer-submit { margin-top: 9px; }

.sensitive-result { width: 100%; margin-top: 8px; padding: 10px 11px; border: 1px solid #d88b22; border-radius: 7px; background: #fff8e8; }
.sensitive-result header { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 7px; color: #8a4b08; }
.sensitive-result code { display: block; margin-top: 5px; padding: 6px 7px; overflow-wrap: anywhere; border: 1px solid #ead6ad; border-radius: 5px; background: #fff; color: #442604; font-size: 11px; user-select: all; }
.sensitive-result p { margin: 7px 0 0; color: #71552f; font-size: 10px; }
.sensitive-copy { display: grid; flex: 0 0 30px; width: 30px; height: 30px; place-items: center; border: 1px solid #d9b36d; border-radius: 5px; color: #8a4b08; background: #fff; cursor: pointer; }

.report-summary { margin: 0 0 10px; font-weight: 600; }
.report-counts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); border: 1px solid #edf0f2; border-radius: 6px; }
.report-counts div { min-width: 0; padding: 8px 4px; text-align: center; }
.report-counts div + div { border-left: 1px solid #edf0f2; }
.report-counts strong,
.report-counts span { display: block; }
.report-counts strong { font-size: 17px; color: var(--agent-primary); }
.report-counts span { margin-top: 2px; color: var(--agent-text-secondary); font-size: 10px; overflow-wrap: anywhere; }
.report-section { margin-top: 10px; }
.report-section ul,
.report-section ol { margin: 5px 0 0; padding-left: 18px; color: #5b616b; }

.alert-card { border-left: 4px solid var(--agent-warning); }
.alert-card .card-title { color: #b55316; }
.warning-action { margin-top: 9px; border: 1px solid var(--agent-warning); color: #a44710; background: #fff7e8; }

.table-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px 11px; border-bottom: 1px solid var(--agent-border); }
.table-heading span { color: var(--agent-text-secondary); font-size: 10px; }
.table-scroll { overflow-x: auto; }
.table-scroll table { width: 100%; border-collapse: collapse; white-space: nowrap; }
.table-scroll th,
.table-scroll td { max-width: 150px; padding: 7px 9px; border-bottom: 1px solid #f0f1f2; text-align: left; overflow: hidden; text-overflow: ellipsis; }
.table-scroll th { color: #5b616b; background: #fafafa; font-weight: 600; }
.empty-table { padding: 28px 12px; color: var(--agent-text-secondary); text-align: center; }
.expand-button { width: 100%; padding: 7px; border: 0; color: var(--agent-primary); background: #fff; cursor: pointer; }

.typing-row { display: flex; align-items: flex-start; gap: 8px; }
.typing-bubble { display: flex; align-items: center; gap: 8px; padding: 8px 13px 8px 9px; border-radius: 12px; border-top-left-radius: 4px; background: linear-gradient(160deg, #ffffff 0%, #f7f7ff 55%, #f2f6ff 100%); border: 1px solid #e6e4f8; box-shadow: 0 2px 10px rgba(91, 88, 232, 0.07); }
.typing-bubble.is-city-open { border-bottom-right-radius: 4px; }
.thinking-city-toggle { margin-left: 2px; border: none; background: transparent; color: var(--agent-primary); font-size: 11px; cursor: pointer; padding: 2px 4px; border-radius: 4px; white-space: nowrap; transition: background 0.2s ease; }
.thinking-city-toggle:hover { background: rgba(91, 88, 232, 0.08); }
.thinking-city-wrap { margin: 2px 0 10px 30px; max-width: 560px; }
.thinking-city-enter-active,
.thinking-city-leave-active { transition: opacity 0.32s ease, transform 0.32s cubic-bezier(0.16, 0.84, 0.44, 1); }
.thinking-city-enter-from,
.thinking-city-leave-to { opacity: 0; transform: translateY(-6px) scale(0.985); }
@media (prefers-reduced-motion: reduce) {
  .copilot-trigger, .copilot-trigger.is-busy::after { animation: none; transition: none; }
  .copilot-trigger:hover { transform: none; }
  .thinking-city-enter-active,
  .thinking-city-leave-active,
  .thinking-city-toggle { transition: none; }
}
.typing-label { font-size: 11.5px; color: var(--agent-text-secondary); animation: copilot-run-blink 1.6s ease-in-out infinite; }
.typing-bubble i { width: 5px; height: 5px; border-radius: 50%; background: var(--agent-primary); animation: typing 1s infinite ease-in-out; }
.typing-bubble i:nth-of-type(1) { animation-delay: 0ms; }
.typing-bubble i:nth-of-type(2) { animation-delay: 120ms; }
.typing-bubble i:nth-of-type(3) { animation-delay: 240ms; }
@keyframes typing { 0%, 60%, 100% { transform: translateY(0); } 30% { transform: translateY(-4px); } }

.copilot-panel.drag-over::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 19;
  border-radius: inherit;
  background: rgba(91, 88, 232, 0.06);
  pointer-events: none;
}
.drop-mask {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(91, 88, 232, 0.08);
  backdrop-filter: blur(2px);
  pointer-events: none;
  border-radius: inherit;
}
.drop-mask-text {
  padding: 14px 22px;
  border-radius: 12px;
  background: #f5f6ff;
  border: 1.5px dashed #8f8cf0;
  color: #5b58e8;
  font-size: 14px;
  font-weight: 600;
}
.upload-status {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  margin-bottom: 2px;
  border-radius: 8px;
  background: var(--brand-50, #f5f6ff);
  border: 1px solid var(--brand-200, #d4d2f8);
  font-size: 12.5px;
  color: var(--brand-500, #5b58e8);
}
.upload-status-text {
  flex: none;
  max-width: 45%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 流体进度:取代原 CSS 渐变轨道 */
.upload-status-fluid {
  flex: 1 1 60px;
  min-width: 48px;
}
.upload-status-count {
  flex: none;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--brand-600, #4a46d4);
  white-space: nowrap;
}
.upload-status-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.copilot-input-area { grid-area: input; min-width: 0; border-top: 1px solid var(--agent-border); background: rgba(255, 255, 255, 0.92); backdrop-filter: blur(8px); border-radius: 0 0 18px 18px; }
.composer { display: grid; grid-template-columns: minmax(0, 1fr) auto 38px; align-items: end; gap: 8px; padding: 9px 38px 10px 10px; }
/* ── 多模态图片附件 ── */
.image-upload-input { display: none; }
.image-upload-button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-width: 76px; height: 38px; padding: 0 10px; border: 1px solid var(--agent-border); border-radius: 8px; color: var(--agent-primary); background: white; font-size: 12px; white-space: nowrap; cursor: pointer; }
.image-upload-button:disabled { opacity: 0.5; cursor: not-allowed; }
.chat-image-feedback { font-size: 12px; margin: 6px 0; overflow-wrap: anywhere; }
.chat-image-feedback.is-error { color: var(--color-danger, #c43d36); }
.chat-image-feedback p { margin: 4px 0; }
.chat-image-tray {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
  padding: 6px 12px 2px;
}
.chat-image-chip {
  position: relative; width: 46px; height: 46px; border-radius: 9px; overflow: hidden;
  border: 1px solid var(--agent-border); background: #fff;
}
.chat-image-chip img { width: 100%; height: 100%; object-fit: cover; display: block; }
.chip-remove {
  position: absolute; top: 1px; right: 1px; width: 15px; height: 15px; border-radius: 50%;
  border: none; cursor: pointer; font-size: 10px; line-height: 1; color: #fff;
  background: rgba(31, 35, 41, .55);
}
.chip-remove:hover { background: rgba(213, 73, 65, .85); }
.tray-hint { font-size: 11px; color: var(--brand-500, #5B58E8); }
.msg-images { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 6px; }
.msg-images img {
  max-width: 168px; max-height: 126px; border-radius: 9px; object-fit: cover;
  border: 1px solid rgba(255, 255, 255, .5);
}

.composer textarea { min-height: 38px; max-height: 84px; resize: none; padding: 9px 12px; border: 1px solid #d8dade; border-radius: 10px; color: var(--agent-text); outline: none; line-height: 18px; background: rgba(255, 255, 255, 0.85); transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease; }
.composer textarea:focus { border-color: var(--agent-primary); background: #fff; box-shadow: 0 0 0 3px rgba(91, 88, 232, 0.12), 0 2px 8px rgba(91, 88, 232, 0.08); }
.send-button { width: 38px; height: 38px; display: grid; place-items: center; border: 0; border-radius: 50%; color: #fff; background: linear-gradient(135deg, var(--agent-primary), var(--agent-primary-strong)); cursor: pointer; box-shadow: 0 3px 10px rgba(91, 88, 232, 0.3); transition: all 0.15s ease; }
.send-button:hover:not(:disabled) { box-shadow: 0 5px 14px rgba(91, 88, 232, 0.4); transform: translateY(-1px); }
.send-button:active:not(:disabled) { transform: translateY(0) scale(0.96); }
.send-button:disabled { opacity: 0.5; cursor: not-allowed; box-shadow: none; }
.stop-button { width: 38px; height: 38px; display: grid; place-items: center; border: 0; border-radius: 50%; color: #fff; background: var(--agent-danger, #d54941); cursor: pointer; animation: stop-pulse 1.5s ease-in-out infinite; }
@keyframes stop-pulse { 0%, 100% { box-shadow: 0 0 0 0 rgba(213, 73, 65, 0.4); } 50% { box-shadow: 0 0 0 6px rgba(213, 73, 65, 0); } }

@media (prefers-reduced-motion: reduce) {
  .copilot-panel { animation: none; }
  .copilot-header.is-running::after { animation: none; opacity: 0.6; }
  .message-row { animation: none !important; }
  .quick-question { animation: none !important; transition: none; }
  .quick-question:hover:not(:disabled) { transform: none; }
  .copilot-hero-enter-active, .copilot-hero-leave-active { transition: none; }
  .typing-label { animation: none; }
  .typing-bubble i { animation: none; opacity: 1; transform: none; }
  .stop-button { animation: none; }
  .copilot-run-badge.run-thinking i, .copilot-run-badge.run-working i, .copilot-run-badge.run-waiting i { animation: none; opacity: 1; }
  .message-row.is-assistant .message-stack:hover .message-bubble { transform: none; }
  .send-button { transition: none; }
  .send-button:hover:not(:disabled) { transform: none; }
  .composer textarea { transition: none; }
}

@media (max-width: 520px) {
  .admin-copilot { right: 12px; bottom: 12px; left: 12px; }
  .copilot-trigger.is-floating-trigger { right: 12px; bottom: 12px; }
  .panel-drag-handle { display: none; }
  .panel-resize-handle { display: none; }
  .icon-button,
  .send-button,
  .stop-button { width: 40px; height: 40px; }
  .message-copy-btn { width: 40px; height: 40px; opacity: 1; }
  .message-row.is-assistant .message-bubble { padding-right: 48px; }
  .quick-question { min-height: 40px; }
}

/* 手机横屏/低高度窗口:按动态视口收敛高度，保持头部、消息区和输入区都可操作。 */
@media (max-height: 520px) and (min-width: 521px) {
  .admin-copilot { right: 12px; bottom: 12px; }
  .panel-drag-handle { display: none; }
  .panel-resize-handle { display: none; }
  .icon-button,
  .send-button,
  .stop-button { width: 40px; height: 40px; }
  .message-copy-btn { width: 40px; height: 40px; opacity: 1; }
  .message-row.is-assistant .message-bubble { padding-right: 48px; }
  .quick-question { min-height: 40px; }
}

/* Codex-style: 子Agent团队内联条目 */
.agent-team-inline {
  margin: 8px 0;
  padding: 12px 14px;
  border-radius: 10px;
  border: 1px solid #e5e7eb;
  background: #fafbfc;
  cursor: pointer;
  transition: all 0.15s ease;
}
.agent-team-inline:hover { border-color: #93c5fd; background: #f0f7ff; }
.agent-team-header { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.agent-team-icon { font-size: 16px; }
.agent-team-label { font-size: 12px; color: #6b7280; }
.agent-team-title { font-size: 13px; font-weight: 600; color: #1f2937; }
.agent-team-status {
  font-size: 11px; padding: 2px 8px; border-radius: 10px; font-weight: 500; margin-left: auto;
}
.st-running { background: #dbeafe; color: #1d4ed8; }
.st-completed { background: #dcfce7; color: #15803d; }
.st-failed { background: #fee2e2; color: #dc2626; }
.st-queued { background: #f3f4f6; color: #6b7280; }
.agent-team-members { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.agent-team-meta { display: flex; align-items: center; gap: 10px; font-size: 12px; color: #6b7280; }
.agent-team-count { color: #6b7280; }
.agent-team-working { color: #9ca3af; font-style: italic; }
.header-mini-btn {
  padding: 3px 8px;
  border-radius: 7px;
  border: 1px solid var(--color-border-light);
  background: rgba(255, 255, 255, 0.72);
  color: var(--color-text-secondary);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}
.header-mini-btn:hover {
  color: var(--brand-600);
  border-color: var(--brand-300);
}
.butler-denial-card {
  margin-top: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  border: 1px solid rgba(91, 88, 232, 0.24);
  background: rgba(91, 88, 232, 0.05);
}
.butler-denial-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  margin-bottom: 4px;
}
.butler-denial-badge {
  padding: 1px 7px;
  border-radius: 999px;
  background: rgba(91, 88, 232, 0.14);
  color: var(--brand-600);
  font-size: 11px;
  font-weight: 600;
}
.butler-denial-msg {
  margin: 0 0 8px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--color-text-primary);
}
.butler-denial-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.butler-denial-chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--color-border-light);
  background: #ffffff;
  color: var(--color-text-primary);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease;
}
.butler-denial-chip:hover:not(:disabled) {
  border-color: var(--brand-300);
  color: var(--brand-600);
}
.butler-denial-chip:disabled {
  opacity: 0.65;
  cursor: default;
}
.butler-prefs-popover {
  padding: 10px 14px;
  border-bottom: 1px solid var(--color-border-light);
  background: rgba(91, 88, 232, 0.04);
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px 10px;
}
.butler-pref-field {
  display: flex;
  flex-direction: column;
  gap: 3px;
  font-size: 11.5px;
  color: var(--color-text-secondary);
  select, input {
    height: 28px;
    padding: 0 8px;
    border-radius: 7px;
    border: 1px solid var(--color-border-light);
    background: var(--el-bg-color, #fff);
    color: var(--color-text-primary);
    font-size: 12px;
  }
}
.butler-escalations-popover {
  padding: 10px 14px;
  border-bottom: 1px solid var(--color-border-light);
  background: rgba(91, 88, 232, 0.04);
  max-height: 210px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.butler-esc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
  color: var(--color-text-primary);
}
.butler-esc-empty,
.butler-esc-error {
  margin: 0;
  font-size: 12px;
  color: var(--color-text-secondary);
}
.butler-esc-error {
  color: var(--el-color-danger, #dc2626);
}
.butler-esc-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.butler-esc-item {
  padding: 7px 9px;
  border-radius: 8px;
  border: 1px solid var(--color-border-light);
  background: var(--el-bg-color, #fff);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.butler-esc-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.butler-esc-perm {
  font-size: 11.5px;
  color: var(--color-text-primary);
  word-break: break-all;
}
.butler-esc-badge {
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.butler-esc-badge.is-pending {
  background: rgba(245, 158, 11, 0.14);
  color: #b45309;
}
.butler-esc-badge.is-resolved {
  background: rgba(16, 185, 129, 0.14);
  color: #047857;
}
.butler-esc-badge.is-rejected {
  background: rgba(239, 68, 68, 0.14);
  color: #b91c1c;
}
.butler-esc-meta {
  font-size: 11px;
  color: var(--color-text-secondary);
}
.butler-esc-note {
  margin: 2px 0 0;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--color-text-primary);
}
</style>

<style scoped src="../ai/floatingChat.css"></style>

<style lang="scss">
html.dark .admin-copilot :is(.retry-run-btn, .table-card, .secondary-action, .expand-button, .history-load-button, .copilot-input-area, .image-upload-button, .composer textarea, .header-mini-btn, .butler-denial-card, .butler-denial-chip, .butler-prefs-popover, .butler-escalations-popover, .butler-esc-item) {
  background: var(--color-bg-card);
  border-color: var(--color-border-light);
  color: var(--color-text-primary);
}
html.dark .admin-copilot :is(.copilot-run-badge.run-idle, .table-scroll th, .agent-team-inline, .st-queued) {
  background: var(--gray-100);
  border-color: var(--color-border-light);
  color: var(--color-text-regular);
}
html.dark .admin-copilot .quick-question {
  background: var(--gray-100);
  border-color: var(--color-border-base);
  color: var(--el-color-primary);
  box-shadow: none;
}
html.dark .admin-copilot .agent-team-title { color: var(--color-text-primary); }
</style>
