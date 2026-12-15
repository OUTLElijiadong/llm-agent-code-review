<script setup lang="ts">
import { currentPageContext, type ButlerPrefsHint } from '@/utils/pageContext'
import { pageActionTargetHint, notifyCompletedPageAction, notifyVerifiedTeamPageActions, applyTeamResultToToolCalls } from '@/utils/agentPageActions'
import { computed, inject, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { adminAssistantUnreadKey } from '@/utils/assistantSurface'
import AssistantSurfaceSwitch from '@/components/ai/AssistantSurfaceSwitch.vue'
import { latestAssistantTarget, useChatAutoScroll } from '@/composables/useChatAutoScroll'
import { Check, CircleCheck, CircleCloseFilled, Close, Connection, CopyDocument, Upload, WarningFilled } from '@element-plus/icons-vue'

import dayjs from 'dayjs'
import { isAgentMeshResponseDeferred, cancelAgentResponseRun, getAgentResponseSession, getAgentResponseSessionMessages, type AgentResponseImageAsset, type AgentResponseSession } from '@/api/agentResponses'
import { acknowledgeAgentMeshMessage, archiveAgentMeshSession, type AgentMeshMessage } from '@/api/agentMesh'
import { getAgentTeam, listAgentTeams, type AgentTeamDetail, type AgentTeamSummary } from '@/api/agentTeams'
import { shouldRefreshAgentTeamDetail } from '@/utils/agentTeamPolling'
import { getProjects, createProject, updateProject, deleteProject } from '@/api/project'
import { upload as uploadCodeFile } from '@/api/codeFile'
import AgentAvatar from '@/components/agent/AgentAvatar.vue'
import AgentNavLink from '@/components/ai/AgentNavLink.vue'
import AgentSessionSwitcher from '@/components/ai/AgentSessionSwitcher.vue'
import AuthenticatedChatImage from '@/components/ai/AuthenticatedChatImage.vue'
import PrismMascot from '@/components/ai/PrismMascot.vue'
import ThinkingCity from '@/components/ai/ThinkingCity.vue'
import AgentTeamLiveGraph from '@/components/ai/AgentTeamLiveGraph.vue'
import { useLiveAgentTeamPolling } from '@/composables/useLiveAgentTeamPolling'
import AgentActivityDisclosure from '@/components/ai/AgentActivityDisclosure.vue'
import FloatingChatResizeHandles from '@/components/ai/FloatingChatResizeHandles.vue'
import ResponseApprovalCard from '@/components/ai/responses/ResponseApprovalCard.vue'
import ResponseInputCard from '@/components/ai/responses/ResponseInputCard.vue'
import ResponseToolTimeline from '@/components/ai/responses/ResponseToolTimeline.vue'
import AgentTeamTrace from '@/components/ai/AgentTeamTrace.vue'
import AgentTeamWindow from '@/components/ai/AgentTeamWindow.vue'
import TaskCancelConfirm from '@/components/ai/TaskCancelConfirm.vue'
import { isPageActionTool, toolDisplayInfo, toolRunningPhrase } from '@/utils/toolDisplay'
import { notifyRoundtableToolCompleted } from '@/utils/roundtableNotifications'
import { useAgentActivityStore } from '@/stores/agentActivity'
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
import type { AgentEvent, ClarifyPayload, ClarifyQuestion } from '@/types/agentEvent'
import type { AgentStatus } from '@/types/agent'
import { ElMessage } from 'element-plus/es/components/message/index'
import { useRouter } from 'vue-router'
import { escalatePermissionToCouncil, fetchMyEscalations } from '@/api/butlerCouncil'
import {
  CUSTOM_PROJECT_OPTION_VALUE,
  resolveProjectClarifyOptions,
  type ClarifyProjectOption,
} from '@/utils/clarifyProjectOptions'
import { streamResponses } from '@/utils/responsesStream'
import {
  agentResponseSessionPollInterval,
  isAgentResponseSessionActive,
  isAgentResponseSessionOccupied,
  isAgentResponseSessionWaiting,
} from '@/utils/agentResponseSession'
import { normalizeAgentText } from '@/utils/agentText'
import { AgentSessionHistoryWindow } from '@/utils/agentSessionHistory'
import { createAgentMeshBridge } from '@/utils/agentMeshBridge'
import { agentTeamReceiptKey, isScopedTerminalAgentTeam, terminalTeamReceiptsForFailedRun } from '@/utils/agentTeamFallback'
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
import { buildAutoValidationPrompt } from '@/utils/autoValidation'
import {
  autoTitleAgentChatSession,
  loadAgentChatDraft,
  loadAgentChatSnapshot,
  saveActiveAgentChatSession,
  saveAgentChatDraft,
  saveAgentChatSnapshot,
  agentChatStorageKey,
  type AgentChatSessionMeta,
  type AgentChatSnapshotMessage,
  type AgentChatSnapshotTeam,
} from '@/utils/agentChatSessions'
import {
  applyResponseToolEvent,
  attachApprovalToToolCall,
  attachInputToToolCall,
  finishResponseToolCalls,
  isResponseToolEvent,
  recoveredToolCallKeys,
  responseToolCallsFromEvents,
  setResponseToolCallStatus,
  type ResponseToolCall,
  type ResponseToolCallStatus,
} from '@/utils/responsesTimeline'
import type {
  ButlerAlternativeOption,
  ButlerDenialRecovery,
  ResponseApprovalRequiredEvent,
  ResponseApprovalDecision,
  ResponseInputRequiredEvent,
  ResponsesStreamHandle,
  ResponseStreamEvent,
} from '@/types/responses'

interface StepBubble {
  agent: string
  type: AgentEvent['type']
  message: string
  time: string
}

/**
 * v3.0 双层调度单步调用结果(对齐后端 PlanStepOut)
 */
interface PlanStep {
  step_index: number
  tool_name: string
  reason: string
  arguments: Record<string, unknown>
  success: boolean
  duration_ms: number
  error?: string | null
  data_preview?: string | null
}

interface ChatMessage {
  id?: string
  role: 'user' | 'assistant' | 'error'
  content: string
  time: string
  localAction?: LocalNavigationAction
  /** 多模态:该条用户消息携带的图片 data URL(仅内存展示,不落本地快照) */
  images?: string[]
  /** 历史图片仅保留受鉴权的资产编号，与发送到模型的images分离。 */
  imageAssets?: AgentResponseImageAsset[]
  assetOwnerId?: number
  /** 错误卡片:失败后留在消息流里,带「重试」与「新建对话」 */
  errorCard?: { retryable: boolean; nextAction?: string; requestId?: string }
  runId?: string
  trace_id?: string
  steps?: StepBubble[]
  clarify?: ClarifyPayload
  clarifyError?: { message: string; expired: boolean; nextAction?: string; requestId?: string }
  /** v3.0 双层调度调用链(空表示未触发双层调度) */
  planSteps?: PlanStep[]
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
  /** 助手回复末尾解析出的"带我去"导航指令 */
  navigations?: AgentNavigateDirective[]
  /** 这条时间线消息发起时已创建/发现的子 Agent 团队。 */
  teamIds?: number[]
  /** 子 Agent 终态账本生成的自动部分结果，用于幂等与会话恢复。 */
  teamFallback?: boolean
  autoResultKey?: string
}

const props = defineProps<{
  visible: boolean
  prefill?: string
  /** 页面把任务交给小菱时置为 true：预填后在会话空闲时自动发送。 */
  autoSendPrefill?: boolean
  showLauncher?: boolean
  preferredSessionId?: string
  preferredSessionRequestId?: number
}>()
const emit = defineEmits<{ 'update:visible': [value: boolean]; 'consumed-prefill': []; 'switch-surface': [surface: 'user' | 'admin'] }>()

const router = useRouter()
const userStore = useUserStore()
const adminUnread = inject(adminAssistantUnreadKey, ref(0))
/** 全局「小菱工作中」活动信号:驱动彩框与虚拟鼠标。 */
const activityStore = useAgentActivityStore()

const MASCOT_NAME = '小菱'
const ORCHESTRATOR_MODEL = 'deepseek-v4-pro'
const WELCOME_TEXT = `我是${MASCOT_NAME}，可以审查代码、解读报告、查询项目。`
const LEGACY_WELCOME_TEXT = `你好呀,我是${MASCOT_NAME},Prism 棱镜智能代码审查平台的小助手!我可以帮你发起代码审查、解读报告、查询项目与漏洞。点击左上角「+」可以随时开新对话,多个任务我会并行帮你盯着。`
function isWelcomeText(content: string): boolean {
  return content.trim() === WELCOME_TEXT || content.trim() === LEGACY_WELCOME_TEXT
}

/** 空状态快捷问题:点击填入输入框并直接发送。 */
const QUICK_QUESTIONS = ['帮我发起代码审查', '查看我的项目', '有什么安全问题']

const messages = ref<ChatMessage[]>([])
const historyWindow = new AgentSessionHistoryWindow()
const historyHasMore = ref(false)
const historyLoading = ref(false)
let latestHistorySession: AgentResponseSession | null = null
const inputText = ref('')
const slashIndex = ref(0)
const slashPresets = [
  { cmd: '/审查', desc: '全面排查注入、越权与边界漏洞', fill: '请帮我重点审查目标代码中的鉴权越权、注入及异常边界问题，并给出修复建议：' },
  { cmd: '/解释', desc: '梳理核心逻辑与调用链路', fill: '请帮我梳理当前页面或代码模块的完整运行流程与关键注意点：' },
  { cmd: '/修安全', desc: '给出可落地的安全修复代码', fill: '请给出可直接落地的安全加固方案和修改前后对照代码：' },
  { cmd: '/补单测', desc: '补充高覆盖率单元测试', fill: '请为关键函数和边界异常分支补充完整单元测试用例：' },
  { cmd: '/看报告', desc: '前往审查报告中心', route: '/reports' },
]
const slashMatches = computed(() => {
  const val = inputText.value
  if (!val.startsWith('/') || val.includes('\n')) return []
  const q = val.slice(1).trim().toLowerCase()
  return slashPresets.filter(item => !q || item.cmd.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q))
})
function selectSlashItem(item: typeof slashPresets[number]): void {
  if (item.route) {
    inputText.value = ''
    void router.push(item.route)
    close()
    return
  }
  inputText.value = item.fill || ''
  void nextTick(() => chatInputRef.value?.focus())
}

// @ context completion alongside `/` slash commands
const atIndex = ref(0)
const atPresets = [
  { tag: '@当前页面', desc: '结合当前路由与页面上下文分析', fill: '@当前页面 ' },
  { tag: '@当前项目', desc: '关联我最近打开的项目与代码仓', fill: '@当前项目 ' },
  { tag: '@最近报告', desc: '结合最近一次代码审查报告', fill: '@最近报告 ' },
  { tag: '@未解决问题', desc: '聚焦当前待处理的未关闭问题', fill: '@未解决问题 ' },
  { tag: '@高危漏洞', desc: '重点筛选高危 / 严重安全漏洞', fill: '@高危漏洞 ' },
  { tag: '@评审规则', desc: '参照团队安全与质量评审规范', fill: '@评审规则 ' },
]
const atTokenQuery = computed(() => {
  const match = inputText.value.match(/(?:^|\s)@([^\s@]*)$/)
  return match ? match[1].toLowerCase() : null
})
const atMatches = computed(() => {
  if (atTokenQuery.value === null || slashMatches.value.length > 0) return []
  const q = atTokenQuery.value
  return atPresets.filter(item => !q || item.tag.toLowerCase().includes(q) || item.desc.toLowerCase().includes(q))
})
function selectAtItem(item: typeof atPresets[number]): void {
  inputText.value = inputText.value.replace(/@([^\s@]*)$/, item.fill)
  atIndex.value = 0
  void nextTick(() => chatInputRef.value?.focus())
}

// Xiaoling Butler preferences (persisted locally + forwarded to AgentPageContext.butler_prefs)
const BUTLER_PREFS_KEY = 'prism:butler:prefs'
const butlerPrefsOpen = ref(false)
const hasCustomButlerPrefs = ref(false)
function loadButlerPrefs(): Required<ButlerPrefsHint> {
  try {
    const raw = localStorage.getItem(BUTLER_PREFS_KEY)
    if (raw) hasCustomButlerPrefs.value = true
    const parsed = raw ? JSON.parse(raw) : {}
    return {
      reply_style: ['concise', 'detailed', 'coach'].includes(parsed.reply_style) ? parsed.reply_style : 'concise',
      review_focus: ['security', 'performance', 'maintainability', 'balanced'].includes(parsed.review_focus) ? parsed.review_focus : 'balanced',
      cursor_mode: parsed.cursor_mode === 'guided' ? 'guided' : 'silent',
      custom_note: typeof parsed.custom_note === 'string' ? parsed.custom_note.slice(0, 200) : '',
    }
  } catch {
    return { reply_style: 'concise', review_focus: 'balanced', cursor_mode: 'silent', custom_note: '' }
  }
}
const butlerPrefs = reactive<Required<ButlerPrefsHint>>(loadButlerPrefs())
watch(butlerPrefs, (val) => {
  hasCustomButlerPrefs.value = (
    val.reply_style !== 'concise'
    || val.review_focus !== 'balanced'
    || val.cursor_mode !== 'silent'
    || Boolean(val.custom_note?.trim())
  )
  try {
    if (hasCustomButlerPrefs.value) {
      localStorage.setItem(BUTLER_PREFS_KEY, JSON.stringify({
        reply_style: val.reply_style,
        review_focus: val.review_focus,
        cursor_mode: val.cursor_mode,
        custom_note: String(val.custom_note || '').slice(0, 200),
      }))
    } else {
      localStorage.removeItem(BUTLER_PREFS_KEY)
    }
  } catch { /* ignore */ }
}, { deep: true })

function exportConversationMarkdown(): void {
  const rows = messages.value.filter(m => m.content && !isWelcomeText(m.content))
  if (!rows.length) {
    ElMessage.info('当前对话暂无可导出的正文内容')
    return
  }
  const lines = [
    `# 小菱管家对话记录`,
    '',
    `- 导出时间：${dayjs().format('YYYY-MM-DD HH:mm:ss')}`,
    `- 会话编号：${sessionId.value || '当前会话'}`,
    '',
    '---',
    '',
  ]
  for (const m of rows) {
    lines.push(m.role === 'user' ? `## 我 (${m.time})` : `## 小菱 (${m.time})`, '', m.content, '')
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `prism-xiaoling-${dayjs().format('YYYYMMDD-HHmmss')}.md`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
  ElMessage.success('已导出 Markdown 对话记录')
}

const escalatingDenialKeys = reactive(new Set<string>())
const escalatedDenialKeys = reactive(new Set<string>())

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

function toggleMyEscalations(): void {
  const next = !myEscalationsOpen.value
  myEscalationsOpen.value = next
  if (next) {
    butlerPrefsOpen.value = false
    void loadMyEscalations()
  }
}

function toggleButlerPrefs(): void {
  const next = !butlerPrefsOpen.value
  butlerPrefsOpen.value = next
  if (next) myEscalationsOpen.value = false
}

async function handleDenialAlternative(alt: ButlerAlternativeOption, recovery?: ButlerDenialRecovery, denialKey = ''): Promise<void> {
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
    if (escalatingDenialKeys.has(key) || escalatedDenialKeys.has(key)) return
    escalatingDenialKeys.add(key)
    try {
      const pathMatch = router.currentRoute.value.path.match(/\/enterprises\/(\d+)/)
      const enterpriseId = pathMatch ? Number(pathMatch[1]) : undefined
      const res = await escalatePermissionToCouncil({
        permission: recovery?.permission || target || 'restricted_action',
        reason: recovery?.reason_plain || recovery?.butler_message || recovery?.message || '',
        handoff_template: recovery?.handoff_template || '',
        ...(enterpriseId ? { enterprise_id: enterpriseId } : {}),
      })
      escalatedDenialKeys.add(key)
      ElMessage.success(res.deduped ? '30 秒内已投递过同类协同请求，管理员正在处理' : '已将协助请求投递至管理员小菱协同群')
      void loadMyEscalations()
    } catch {
      ElMessage.warning('暂未投递成功，已复制申请模板，可直接联系管理员')
      if (recovery?.handoff_template) void navigator.clipboard?.writeText(recovery.handoff_template)
    } finally {
      escalatingDenialKeys.delete(key)
    }
    return
  }
  inputText.value = target || alt.description || `请用我有权限的方式协助完成：${alt.label}`
  void nextTick(() => chatInputRef.value?.focus())
}
const loading = ref(false)
const showTyping = ref(false)
/** 思考城市(想法可视化)展开态:默认收起，按需查看静态详情 */
const thinkingCityOpen = ref(false)
// 新会话尚未收到 response.created 时展示总调度默认值；若实际回退，SSE 会覆盖为真实模型。
const modelName = ref(ORCHESTRATOR_MODEL)
const chatBody = ref<HTMLElement>()
const chatInputRef = ref<HTMLTextAreaElement>()
const {
  panelRef, style: panelStyle, dragging, resizing, restoreOrAnchor,
  beginDrag, beginResize, resizeByKeyboard, moveDrag, endDrag,
} = useXiaolingFloatingChatPosition('user')
const LEGACY_SESSION_KEY = 'prism-user-agent-session'
const legacySessionKey = computed(() => `${LEGACY_SESSION_KEY}:${userStore.profile?.id ?? 'anonymous'}`)
const sessionId = ref('')
const captureNavigation = useXiaolingNavigationGuard(router, () => sessionId.value)
const chatAccountEpoch = ref(0)
const chatScope = useAgentChatScope(() => userStore.profile?.id, () => userStore.token, () => sessionId.value)
let activeResponse: ResponsesStreamHandle | null = null
const responseStreams = new Map<string, { sessionId: string; runId: string; handle: ResponsesStreamHandle }>()
let sessionRestoreStarted = false
let sessionPollFailures = 0
let sessionPollTimer: number | undefined
let sessionPollStopped = false
let sessionPollGeneration = 0
let sessionSnapshotSignature = ''
const sessionRun = ref<Awaited<ReturnType<typeof getAgentResponseSession>>['run']>(null)
const cancelledResponseRunIds = reactive(new Set<string>())
const stopRequestedResponseRunIds = reactive(new Set<string>())
const cancellingResponseRunIds = reactive(new Set<string>())
const pendingCancelledRunReceipts = new Map<string, Map<string, AgentMeshMessage>>()
const siteBrowser = useSiteBrowserBridge({ surface: 'user', sessionId: () => sessionId.value,
  runId: () => sessionRun.value?.run_id || '', status: () => sessionRun.value?.status || '',
  isStopped: () => {
    const runId = sessionRun.value?.run_id || ''
    return isResponseRunResumeBlocked(runId) || cancellingResponseRunIds.has(runId)
  }, router })
const sessionRestoring = ref(true)
const sessionPollError = ref('')
const sessionLastPolledAt = ref('')
const reconnectHint = ref(false)
let reconnectHintTimer: number | undefined
const cancelPromptVisible = ref(false)
const cancelUnconfirmedRunId = ref('')
const pendingCancelKey = ref('')
const currentCancelKey = computed(() => {
  const runId = sessionRun.value?.run_id
  if (!runId || !sessionId.value) return ''
  return `${userStore.profile?.id}:${sessionId.value}:${runId}`
})
const cancelRequestPending = computed(() => Boolean(
  currentCancelKey.value && pendingCancelKey.value === currentCancelKey.value,
))
const cancelRequestUnconfirmed = computed(() => Boolean(
  sessionRun.value?.run_id && cancelUnconfirmedRunId.value === sessionRun.value.run_id,
))
const runStatusSyncPending = ref(false)
const agentTeams = ref<AgentTeamDetail[]>([])
const cachedAgentTeams = ref<AgentTeamSummary[]>([])
const agentTeamLoading = ref(false)
const agentTeamError = ref('')
let agentTeamRefreshGeneration = 0
const sessionBusy = computed(() => isAgentResponseSessionOccupied(sessionRun.value?.status))

/** 失败/未完成/超轮数的运行可手动重试（回退策略入口） */
const canRetryRun = computed(() => {
  const status = sessionRun.value?.status
  return Boolean(status && ['failed', 'incomplete', 'max_rounds_exceeded'].includes(status) && !loading.value)
})
const switcherRef = ref<InstanceType<typeof AgentSessionSwitcher> | null>(null)
const chatStorageKey = computed(() => agentChatStorageKey('user', userStore.profile?.id))
const meshSessions = ref<AgentChatSessionMeta[]>([])
const backgroundBusySessions = new Set<string>()
const lastActiveToolName = ref('')
const uploading = ref(false)
/** 上传进度:completed/total 驱动进度条,phase 描述当前阶段。 */
const uploadProgress = ref({ completed: 0, total: 0, phase: '' })
/** 最近一次失败/取消的运行:支撑错误卡片的「重试最后一条消息」。 */
const lastFailedRun = ref<{ kind: 'user-message' | 'approval' | 'input' }>({ kind: 'user-message' })

/** 子 Agent 团队独立悬浮窗:当前点中查看的团队。 */
const teamWindowRef = ref<InstanceType<typeof AgentTeamWindow> | null>(null)
const teamWindowVisible = ref(false)
const teamWindowTeamId = ref<number | null>(null)
const teamWindowTeam = computed(() => (
  agentTeams.value.find((team) => team.team_id === teamWindowTeamId.value) ?? null
))
const visibleAgentTeams = computed<Array<AgentTeamDetail | AgentTeamSummary>>(() => {
  const merged = new Map<number, AgentTeamDetail | AgentTeamSummary>()
  for (const team of cachedAgentTeams.value) merged.set(team.team_id, team)
  for (const team of agentTeams.value) merged.set(team.team_id, team)
  return [...merged.values()]
})
const teamById = (teamId: number): AgentTeamDetail | AgentTeamSummary | undefined => (
  visibleAgentTeams.value.find((team) => team.team_id === teamId)
)

function hasMessageActivity(message: ChatMessage): boolean {
  return message.role === 'assistant' && Boolean(
    message.steps?.length || message.planSteps?.length || message.toolCalls?.length
    || message.auditPhases?.length || message.teamIds?.length,
  )
}

function isLoggingOut(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__prismLogoutInProgress)
}

function messageActivitySummary(message: ChatMessage): string {
  const parts: string[] = []
  const calls = message.toolCalls ?? []
  const recovered = recoveredToolCallKeys(calls)
  const completedCalls = calls.filter((call) => call.status === 'completed').length
  const activeCalls = calls.filter((call) => (
    ['streaming', 'queued', 'delivered', 'acknowledged', 'processing', 'running'].includes(call.status)
  )).length
  const failedCalls = calls.filter((call) => call.status === 'failed' && !recovered.has(call.key))
  const waitingCalls = calls.filter((call) => ['waiting_input', 'waiting_approval'].includes(call.status)).length

  const teams = (message.teamIds ?? []).map((teamId) => teamById(teamId)).filter(
    (team): team is AgentTeamDetail | AgentTeamSummary => Boolean(team),
  )
  const teamProblems = teams.reduce((sum, team) => sum + (team.counts?.failed ?? 0) + (team.counts?.blocked ?? 0), 0)

  if (failedCalls.length) {
    const failedNames = failedCalls.slice(0, 2).map((call) => call.subject || toolDisplayInfo(call.name).label)
    parts.push(`${failedCalls.length} 项失败：${failedNames.join('、')}${failedCalls.length > 2 ? ` 等 ${failedCalls.length} 项` : ''}`)
  }
  if (waitingCalls) parts.push(`${waitingCalls} 项待你确认`)
  if (teams.length && teamProblems) parts.push(`团队失败/阻塞 ${teamProblems}`)

  if (calls.length) {
    parts.push(`${completedCalls}/${calls.length - recovered.size} 步完成`)
    if (activeCalls) parts.push(`${activeCalls} 个进行中`)
  }

  if (teams.length) {
    const completed = teams.reduce((sum, team) => sum + (team.counts?.completed ?? 0), 0)
    const total = teams.reduce((sum, team) => sum + (team.counts?.total ?? 0), 0)
    parts.push(total ? `Agent 团队 ${completed}/${total} 项` : `Agent 团队 ${teams.length} 个`)
  } else if (message.teamIds?.length) {
    parts.push('Agent 团队正在准备')
  }

  const latestPhase = message.auditPhases?.at(-1)
  if (latestPhase && message.runId === sessionRun.value?.run_id && isAgentResponseSessionActive(sessionRun.value?.status)) {
    parts.push(`当前阶段：${latestPhase.label}`)
  }
  if (!parts.length) {
    const count = message.steps?.length ?? message.planSteps?.length ?? 0
    parts.push(`${count} 个执行步骤`)
  }
  return parts.join(' · ')
}

function messageActivityState(message: ChatMessage): 'running' | 'completed' | 'attention' {
  const calls = message.toolCalls ?? []
  const recovered = recoveredToolCallKeys(calls)
  const teams = (message.teamIds ?? []).map((teamId) => teamById(teamId)).filter(Boolean)
  const hasProblem = calls.some((call) => (
    (call.status === 'failed' && !recovered.has(call.key))
    || ['waiting_input', 'waiting_approval'].includes(call.status)
  ))
    || teams.some((team) => Boolean(team?.counts && team.counts.failed + team.counts.blocked > 0))
  if (hasProblem) return 'attention'
  const activeCalls = calls.some((call) => (
    ['streaming', 'queued', 'delivered', 'acknowledged', 'processing', 'running'].includes(call.status)
  ))
  const activeTeams = teams.some((team) => Boolean(team && !TERMINAL_TEAM_STATUSES.has(team.status)))
  if (activeCalls || activeTeams || (
    message.runId === sessionRun.value?.run_id && isAgentResponseSessionActive(sessionRun.value?.status)
  )) return 'running'
  return 'completed'
}
const anchoredTeamIds = computed(() => new Set(
  messages.value.flatMap((message) => message.teamIds ?? []),
))
const unanchoredAgentTeams = computed(() => (
  visibleAgentTeams.value.filter((team) => !anchoredTeamIds.value.has(team.team_id))
))
const TERMINAL_TEAM_STATUSES = new Set(['completed', 'failed', 'blocked', 'cancelled', 'expired'])
const activeThinkingTeamIds = computed(() => (
  visibleAgentTeams.value
    .filter((team) => !TERMINAL_TEAM_STATUSES.has(team.status))
    .map((team) => team.team_id)
))
const thinkingCityActive = computed(() => showTyping.value || activeThinkingTeamIds.value.length > 0)
const liveGraphTeams = computed(() => {
  const active = agentTeams.value.filter(team => !TERMINAL_TEAM_STATUSES.has(team.status))
  return active.length ? active : agentTeams.value.slice(0, 1)
})
const teamForming = computed(() => loading.value && ['create_agent_team', 'user_execute_capability', 'admin_execute_capability'].includes(lastActiveToolName.value))

function snapshotTeam(team: AgentTeamDetail | AgentTeamSummary): AgentChatSnapshotTeam {
  return {
    team_id: team.team_id,
    title: team.title,
    objective: team.objective,
    surface: team.surface,
    session_id: team.session_id,
    status: team.status,
    max_active_children: team.max_active_children,
    trace_id: team.trace_id,
    counts: team.counts,
    created_at: team.created_at,
    updated_at: team.updated_at,
  }
}

function restoreCachedTeams(teams: AgentChatSnapshotTeam[] | undefined): void {
  cachedAgentTeams.value = (teams ?? [])
    .filter((team) => team.surface === 'user' && team.session_id === sessionId.value)
    .map((team) => ({ ...team, status: team.status as AgentTeamSummary['status'] }))
}

function openTeamWindow(team: AgentTeamDetail | AgentTeamSummary): void {
  teamWindowTeamId.value = team.team_id
  teamWindowVisible.value = true
  void refreshAgentTeam()
}

async function retryTeamFailed(team: AgentTeamDetail | AgentTeamSummary): Promise<void> {
  teamWindowTeamId.value = team.team_id
  teamWindowVisible.value = true
  await refreshAgentTeam()
  await nextTick()
  if (teamWindowVisible.value && teamWindowTeam.value?.team_id === team.team_id) {
    void teamWindowRef.value?.retryFailed()
  }
}

/** 吉祥物与标题栏共享的agent状态:运行中/等待用户/空闲 */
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

/** 小菱执行进度:统计当前会话中「最新一轮」工具调用的完成情况。 */
const toolStepProgress = computed(() => {
  const activeRunId = sessionRun.value?.run_id
  // 运行中取当前 run 的调用;无 run(或运行已结束)时回退到会话里最后一组调用
  const source = activeRunId
    ? [...messages.value].reverse().find((msg) => msg.runId === activeRunId && msg.toolCalls?.length)
    : [...messages.value].reverse().find((msg) => msg.toolCalls?.length)
  const calls = source?.toolCalls ?? []
  const countable = calls.filter((call) => call.status !== 'rejected')
  const done = countable.filter((call) => ['completed', 'failed'].includes(call.status)).length
  const current = countable.find((call) =>
    ['streaming', 'queued', 'delivered', 'acknowledged', 'processing', 'running'].includes(call.status))
    ?? countable.find((call) => ['waiting_approval', 'waiting_input'].includes(call.status))
  const hasPending = countable.some((call) =>
    !['completed', 'failed'].includes(call.status))
  return { done, total: countable.length, current, hasPending }
})
/** 存在工具调用且未全部完成时才显示执行进度条。 */
const showToolProgress = computed(() => (
  toolStepProgress.value.total > 0 && toolStepProgress.value.hasPending
))
const toolProgressPercent = computed(() => {
  const { done, total } = toolStepProgress.value
  return total > 0 ? Math.round((done / total) * 100) : 0
})
/** 面板是否可发起新的运行(发送/重试共用同一套守卫)。 */
const canStartRun = computed(() => (
  !loading.value
  && !uploading.value
  && !sessionRestoring.value
  && !runStatusSyncPending.value
  && !sessionBusy.value
))
const canSend = computed(() => (inputText.value.trim().length > 0 || pendingImages.value.length > 0) && !readingImages.value && canStartRun.value)
/** 小菱服务端运行中:显示取消入口;仅在服务端确认后才关闭当前 SSE。 */
const canStopResponse = computed(() => (
  Boolean(sessionRun.value?.run_id)
  && (loading.value || isAgentResponseSessionActive(sessionRun.value?.status))
))

const meshBridge = createAgentMeshBridge({
  surface: 'user',
  getSessionId: () => sessionId.value,
  getTitle: () => meshSessions.value.find((item) => item.id === sessionId.value)?.title ?? '用户端小菱对话',
  getSessions: () => meshSessions.value,
  getActiveRun: () => sessionRun.value,
  isBusy: isMeshSessionBusy,
  onMessage: handleMeshMessage,
  // 会话被服务端归档(空会话定时清理/他端删除)后,让切换器重新收敛列表并剔除它
  onSessionGone: (goneSessionId) => { void switcherRef.value?.removeGoneSession(goneSessionId) },
})

function messageId(): string {
  return crypto.randomUUID()
}

function welcomeMessage(): ChatMessage {
  return {
    id: messageId(),
    role: 'assistant',
    content: WELCOME_TEXT,
    time: '',
  }
}

/** 把当前会话的关键上下文写入本地快照,供切换会话与忙碌标记使用。 */
function persistSnapshot(): void {
  if (!sessionId.value) return
  saveAgentChatSnapshot(sessionId.value, {
    messages: messages.value.map((message) => ({
      role: message.role,
      content: message.images?.length && !message.content.trim() ? '(图片)' : message.content,
      teamIds: message.teamIds?.length ? [...message.teamIds] : undefined,
      teamFallback: message.teamFallback,
      autoResultKey: message.autoResultKey,
      runId: message.runId,
      errorCard: message.errorCard,
      localAction: message.localAction,
      // 图片字节不落本地快照，历史缩略图从服务器的本人资产恢复。
    })),
    teams: visibleAgentTeams.value.map(snapshotTeam),
    runStatus: sessionRun.value?.status ?? null,
    updatedAt: Date.now(),
  }, chatStorageKey.value)
}

function rememberCurrentDraft(): void {
  if (!sessionId.value) return
  saveAgentChatDraft(sessionId.value, inputText.value, chatStorageKey.value)
}

watch(inputText, (draft) => saveAgentChatDraft(sessionId.value, draft, chatStorageKey.value), { flush: 'sync' })

/** 会话切换:脱离旧流视图但保留生命周期监听，恢复目标会话。 */
async function handleSessionSelect(nextSessionId: string): Promise<void> {
  // 切换器重挂载等场景会重复发出当前会话的 select:避免中断正在运行的流;
  // 但若没有活动流且未在恢复中,重新拉一次快照兜底。
  if (nextSessionId === sessionId.value) {
    if (!loading.value && !sessionRestoring.value && !activeResponse) {
      sessionRestoreStarted = false
      void restoreSession()
    }
    return
  }
  // 面板重建后内存是初始空状态,不能用它覆盖已有快照;
  // 仅当当前会话有真实内容(非欢迎语)或运行状态时才持久化。
  const hasRealContent = messages.value.some((message) => {
    const content = message.content ?? ''
    return content.trim().length > 0 && !isWelcomeText(content)
  })
  if (hasRealContent || sessionRun.value?.status) persistSnapshot()
  rememberCurrentDraft()
  activityStore.suppressSessionTargets('user', sessionId.value)
  activeResponse = null
  agentTeamRefreshGeneration += 1
  sessionPollStopped = true
  invalidateSessionPoll()
  sessionPollStopped = false
  sessionSnapshotSignature = ''
  sessionRestoreStarted = false
  latestHistorySession = null
  historyHasMore.value = false
  historyLoading.value = false
  sessionId.value = nextSessionId
  const scopeCurrent = chatScope.capture()
  // 每个会话独立保留草稿；页面刷新后切回仍可继续编辑。
  inputText.value = loadAgentChatDraft(nextSessionId, chatStorageKey.value)
  sessionPollFailures = 0
  cancelPromptVisible.value = false
  sessionRun.value = null
  runStatusSyncPending.value = false
  modelName.value = ORCHESTRATOR_MODEL
  agentTeams.value = []
  cachedAgentTeams.value = []
  agentTeamLoading.value = false
  agentTeamError.value = ''
  teamWindowVisible.value = false
  teamWindowTeamId.value = null
  loading.value = false
  showTyping.value = false
  lastActiveToolName.value = ''
  activityStore.clear('user', '')
  sessionRestoring.value = true
  messages.value = [welcomeMessage()]
  await nextTick()
  if (!scopeCurrent()) return
  forceScrollToBottom()
  if (!isLoggingOut()) void restoreSession()
}

function syncBusy(): void {
  // loading 阶段 response.created 尚未到达时也保持忙碌标记,避免打开新对话误切走。
  const busy = loading.value || isAgentResponseSessionOccupied(sessionRun.value?.status)
  if (!busy) backgroundBusySessions.delete(sessionId.value)
  switcherRef.value?.setBusy(sessionId.value, busy)
}

function handleSwitcherReady(metas: AgentChatSessionMeta[]): void {
  meshSessions.value = metas
  syncBusy()
  if (!isLoggingOut()) void meshBridge.syncNow()
}

function isMeshSessionBusy(targetSessionId: string): boolean {
  if (targetSessionId === sessionId.value) {
    return loading.value || sessionRestoring.value || sessionBusy.value
  }
  if (backgroundBusySessions.has(targetSessionId)) return true
  return isAgentResponseSessionOccupied(loadAgentChatSnapshot(targetSessionId, chatStorageKey.value)?.runStatus)
}

function restoredMessages(
  session: Awaited<ReturnType<typeof getAgentResponseSession>>,
  restoredTime: string,
): ChatMessage[] {
  return restoredSessionMessages(session, restoredTime, loadAgentChatSnapshot(session.session_id, chatStorageKey.value)?.messages)
}

/**
 * SSE 终态先于服务端历史落库;紧接着的轮询可能只拿到失败状态,没有 error 文本。
 * 这种快照仍要保留刚刚展示的本地错误卡片,否则用户只能看到“遇到问题”而看不到
 * 可操作的上游错误和 request id。错误卡片带 runId,只合并当前失败运行,避免串入旧会话。
 */
function mergeLocalErrorCards(
  restored: ChatMessage[],
  run: Awaited<ReturnType<typeof getAgentResponseSession>>['run'],
): ChatMessage[] {
  if (!run || !['failed', 'incomplete', 'max_rounds_exceeded'].includes(run.status)) return restored
  if (restored.some((message) => message.role === 'error' && message.runId === run.run_id)) return restored
  const local = messages.value.filter((message) => (
    message.role === 'error' && message.runId === run.run_id
  ))
  return local.length ? [...restored, ...local] : restored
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
  const area = chatBody.value
  const oldHeight = area?.scrollHeight ?? 0
  const oldTop = area?.scrollTop ?? 0
  historyLoading.value = true
  try {
    const page = await getAgentResponseSessionMessages('user', requestedSessionId, before)
    if (!scopeCurrent() || requestedSessionId !== sessionId.value) return
    historyWindow.apply(`${chatStorageKey.value}:${requestedSessionId}`, page)
    historyHasMore.value = historyWindow.hasMore
    if (latestHistorySession) {
      const restored = restoredMessages({ ...latestHistorySession, messages: historyWindow.messages }, '')
      messages.value = [welcomeMessage(), ...restored]
      await nextTick()
      if (area) area.scrollTop = oldTop + area.scrollHeight - oldHeight
    }
  } catch (error) {
    if (scopeCurrent()) ElMessage.error(actionableError(error, '读取更早消息失败').message)
  } finally {
    if (scopeCurrent()) historyLoading.value = false
  }
}

function persistedTeamBuckets(
  persistedMessages: readonly AgentChatSnapshotMessage[] | undefined,
): Map<string, number[][]> {
  const buckets = new Map<string, number[][]>()
  for (const message of persistedMessages ?? []) {
    if (!message.teamIds?.length) continue
    const key = `${message.role}\u0000${message.content}`
    const entries = buckets.get(key) ?? []
    entries.push(message.teamIds)
    buckets.set(key, entries)
  }
  return buckets
}

function takePersistedTeamIds(
  buckets: Map<string, number[][]>,
  role: 'user' | 'assistant',
  content: string,
): number[] | undefined {
  const key = `${role}\u0000${content}`
  const entries = buckets.get(key)
  if (!entries?.length) return undefined
  const ids = entries.shift()
  if (!entries.length) buckets.delete(key)
  return ids?.length ? [...ids] : undefined
}

/** 恢复会话消息:完整历史 + 非终态运行的部分输出(模型已生成但尚未结束的文本)。 */
function restoredSessionMessages(
  session: Awaited<ReturnType<typeof getAgentResponseSession>>,
  restoredTime: string,
  persistedMessages?: readonly AgentChatSnapshotMessage[],
): ChatMessage[] {
  // 早期版本曾把本地欢迎语带入模型上下文并被服务端持久化,恢复时去重
  const teamBuckets = persistedTeamBuckets(persistedMessages)
  const restored: ChatMessage[] = session.messages
    .filter((message) => !isWelcomeText(message.content))
    .map((message) => {
      if (message.role !== 'assistant') {
        return {
          id: messageId(), role: message.role, content: message.content, time: restoredTime,
          imageAssets: message.image_assets,
          assetOwnerId: userStore.profile?.id,
          teamIds: takePersistedTeamIds(teamBuckets, message.role, message.content),
        }
      }
      const { cleaned, directives } = extractAgentNavigations(message.content, router)
      return {
        id: messageId(),
        role: message.role,
        content: compactOutsideCodeBlocks(cleaned),
        time: restoredTime,
        navigations: directives.length ? directives : undefined,
        teamIds: takePersistedTeamIds(teamBuckets, message.role, message.content),
      }
    })
  // 建立 run 前网络中断时服务端尚无检查点；同账号同会话的本地快照
  // 是这条未送达消息及错误反馈的唯一恢复来源。
  if (!session.run && !session.messages.length) {
    const pending = (persistedMessages ?? []).filter((message) => !message.localAction && (message.role === 'user' || message.role === 'error'))
    if (pending.some((message) => message.role === 'user')) {
      restored.push(...pending.map((message) => ({
        id: messageId(), role: message.role, content: message.content,
        time: restoredTime, runId: message.runId, errorCard: message.errorCard,
      })))
      if (!pending.some((message) => message.role === 'error')) {
        restored.push({
          id: messageId(), role: 'error',
          content: '这条提问未在服务器留痕，页面已恢复本地内容；请点击重试重新发送。',
          time: restoredTime, errorCard: { retryable: true },
        })
      }
    }
  }
  const toolCalls = [
    ...agentMeshToolCalls(session.mesh_messages, `session:user:${session.session_id}`),
    ...responseToolCallsFromEvents(session.events),
  ]
  const emptyTeamAnchors = (persistedMessages ?? [])
    .filter((message) => message.role === 'assistant' && !message.content.trim() && message.teamIds?.length)
    .flatMap((message) => message.teamIds ?? [])
  if (toolCalls.length || emptyTeamAnchors.length) {
    const timeline: ChatMessage = {
      id: messageId(),
      role: 'assistant',
      content: '',
      time: restoredTime,
      runId: session.run?.run_id,
      toolCalls,
    }
    // 本地快照中的空时间线消息就是团队卡片的稳定锚点。
    if (emptyTeamAnchors.length) timeline.teamIds = [...new Set(emptyTeamAnchors)]
    let conclusionIndex = -1
    for (let index = restored.length - 1; index >= 0; index -= 1) {
      if (restored[index].role === 'assistant' && restored[index].content.trim()) {
        conclusionIndex = index
        break
      }
    }
    restored.splice(conclusionIndex >= 0 ? conclusionIndex : restored.length, 0, timeline)
  }
  // 非终态运行:把模型已生成的部分输出(尚未作为完整消息落库)展示出来。
  const partialOutput = session.run?.output_text?.trim()
  if (
    partialOutput
    && (isAgentResponseSessionOccupied(session.run?.status) || session.run?.status === 'cancelled')
  ) {
    const lastAssistant = [...restored].reverse().find(
      (message) => message.role === 'assistant' && message.content.trim(),
    )
    if (!lastAssistant || lastAssistant.content.trim() !== partialOutput) {
      restored.push({
        id: messageId(),
        role: 'assistant',
        content: partialOutput,
        time: restoredTime,
      })
    }
  }
  // 失败/取消终态:把失败原因留在消息流(错误卡带重试),否则用户只见历史
  // 消息而不知道上次没做完,误以为「已经完成」。
  const failedStatus = session.run?.status
  const failedError = (session.run?.error ?? '').trim()
  const persistedErrors = (persistedMessages ?? [])
    .filter((message) => message.role === 'error' && message.runId === session.run?.run_id)
  if (
    (failedStatus === 'failed' || failedStatus === 'incomplete' || failedStatus === 'max_rounds_exceeded')
    && (failedError || persistedErrors.length)
  ) {
    if (failedError) {
      restored.push({
        id: messageId(),
        role: 'error',
        content: failedError,
        time: restoredTime,
        runId: session.run?.run_id,
        errorCard: { retryable: true },
      })
    } else {
      restored.push(...persistedErrors.map((message) => ({
        id: messageId(),
        role: 'error' as const,
        content: message.content,
        time: restoredTime,
        runId: message.runId,
        errorCard: message.errorCard ?? { retryable: true },
      })))
    }
  }
  return mergeLocalNavigationMessages(restored, persistedMessages ?? [], message => message, message => ({
    ...message, id: messageId(), time: restoredTime,
  }))
}

async function restoreSession(): Promise<void> {
  if (isLoggingOut()) return
  const scopeCurrent = chatScope.capture()
  if (sessionRestoreStarted) return
  sessionRestoreStarted = true
  try {
    const requestedSessionId = sessionId.value
    const requestedUserId = userStore.profile?.id
    const cached = loadAgentChatSnapshot(requestedSessionId, chatStorageKey.value)
    restoreCachedTeams(cached?.teams)
    // 本地导航没有服务端副本；先恢复显示，网络失败也不能用欢迎语覆盖唯一记录。
    messages.value = mergeLocalNavigationMessages(messages.value, cached?.messages ?? [], message => message, message => ({
      ...message, id: messageId(), time: '',
    }))
    const session = await getAgentResponseSession('user', requestedSessionId)
    if (!scopeCurrent()) return
    // 恢复过程中用户已切到其他会话或发起新流:旧恢复结果作废,不覆盖当前状态。
    if (!scopeCurrent() || requestedSessionId !== sessionId.value || requestedUserId !== userStore.profile?.id || loading.value || activeResponse) {
      scheduleSessionPoll()
      return
    }
    sessionRun.value = session.run
    if (session.run?.status === 'cancelled' && session.run.run_id) cancelledResponseRunIds.add(session.run.run_id)
    if (session.run?.model) modelName.value = session.run.model
    // 服务端检查点没有逐条消息时间，不能用整轮更新时间冒充发送时间。
    const restoredTime = ''
    const restored = restoredMessages(withLoadedHistory(session), restoredTime)
    // 服务端恢复出历史时,按欢迎语+历史整体重建,避免与本地占位重复
    if (restored.length) messages.value = [welcomeMessage(), ...restored]
    sessionSnapshotSignature = JSON.stringify({
      run: session.run,
      messages: session.messages,
      events: session.events,
      mesh_messages: session.mesh_messages,
      pending: session.pending,
    })
    const pending = session.pending
    if (!pending) {
      showTyping.value = isAgentResponseSessionActive(session.run?.status)
      await refreshAgentTeam()
      if (!scopeCurrent()) return
      await restoreTerminalTeamProgress(session, scopeCurrent)
      if (!scopeCurrent()) return
      scheduleSessionPoll()
      return
    }
    const toolCalls: ResponseToolCall[] = []
    const target: ChatMessage = {
      id: messageId(),
      role: 'assistant',
      content: '',
      time: restoredTime,
      runId: session.run?.run_id,
      toolCalls,
    }
    if (pending.type === 'response.approval.required') {
      attachApprovalToToolCall(toolCalls, pending.call_id, pending.tool_name, pending.arguments)
      target.approval = { ...pending, status: 'pending' }
    } else {
      attachInputToToolCall(toolCalls, pending)
      target.inputRequest = { ...pending, answer: '', status: 'pending' }
    }
    messages.value.push(target)
    await refreshAgentTeam()
    if (!scopeCurrent()) return
    await restoreTerminalTeamProgress(session, scopeCurrent)
    if (!scopeCurrent()) return
    scheduleSessionPoll()
  } catch {
    if (!scopeCurrent()) return
    // HTTP 层已给出错误提示；保留本地会话不覆盖用户输入。
  } finally {
    if (scopeCurrent()) {
      sessionRestoring.value = false
      syncBusy()
      persistSnapshot()
      await nextTick()
      if (scopeCurrent()) {
        forceScrollToBottom()
        void meshBridge.syncNow()
      }
    }
  }
}

async function handleMeshMessage(message: AgentMeshMessage, targetSessionId: string): Promise<boolean> {
  const scopeCurrent = chatScope.capture()
  const parentRunId = typeof message.context?.parent_run_id === 'string' ? message.context.parent_run_id : ''
  if (parentRunId && cancellingResponseRunIds.has(parentRunId)) {
    const pending = pendingCancelledRunReceipts.get(parentRunId) ?? new Map<string, AgentMeshMessage>()
    pending.set(message.message_id, message)
    pendingCancelledRunReceipts.set(parentRunId, pending)
    return false
  }
  const parentWasCancelled = isAgentMeshReceiptFromCancelledRun(message, cancelledResponseRunIds)
  const stopWasUnconfirmed = Boolean(parentRunId && stopRequestedResponseRunIds.has(parentRunId))
  if (targetSessionId !== sessionId.value && (parentWasCancelled || stopWasUnconfirmed)) {
    const acknowledgement = stopWasUnconfirmed
      ? '停止请求尚未确认；团队回执仅保留审计，不触发新的模型运行'
      : '父级响应已取消；团队回执仅保留审计，不触发新的模型运行'
    try {
      await acknowledgeAgentMeshMessage(
        'user', targetSessionId, message.message_id, 'completed', acknowledgement,
      )
      return true
    } catch {
      return false
    }
  }
  if (targetSessionId !== sessionId.value) return runBackgroundMeshMessage(message, targetSessionId)
  if (!findAgentMeshTimeline(messages.value, message.message_id)) {
    messages.value.push({
      id: messageId(),
      role: 'assistant',
      content: '',
      time: dayjs().format('HH:mm'),
      trace_id: message.trace_id,
      toolCalls: agentMeshToolCalls([message], `session:user:${sessionId.value}`),
    })
  }
  await nextTick()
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
        'user', targetSessionId, message.message_id, 'completed', acknowledgement,
      )
      return true
    } catch {
      return false
    }
  }
  forceScrollToBottom()
  let deferred = false
  const succeeded = await runResponse({
    action: 'start',
    surface: 'user',
    session_id: sessionId.value,
    messages: [],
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

function settlePendingCancelledRunReceipts(runId: string, timelineMessage = '父级响应已停止，不再自动续跑'): void {
  const receipts = pendingCancelledRunReceipts.get(runId)
  if (!receipts) return
  for (const receipt of receipts.values()) {
    if (!findAgentMeshTimeline(messages.value, receipt.message_id)) {
      messages.value.push({
        id: messageId(),
        role: 'assistant',
        content: '',
        time: dayjs().format('HH:mm'),
        trace_id: receipt.trace_id,
        toolCalls: agentMeshToolCalls([receipt], `session:user:${sessionId.value}`),
      })
    }
    settleAgentMeshTimeline(messages.value, receipt.message_id, false, 'cancelled', timelineMessage)
  }
  pendingCancelledRunReceipts.delete(runId)
}

async function acknowledgeTeamProgressReceipt(message: AgentMeshMessage, targetSessionId: string): Promise<void> {
  try {
    // 团队回执消费与小菱汇总分开记账，避免汇总失败后反复投递同一回执。
    await acknowledgeAgentMeshMessage('user', targetSessionId, message.message_id, 'processing', agentTeamReceiptKey(message.message_id))
    await acknowledgeAgentMeshMessage('user', targetSessionId, message.message_id, 'completed', '团队执行进度已更新；小菱最终总结尚未生成。')
  } catch {
    // 确认失败保留服务端回执，后续重投仍只更新进度，不合成聊天结论。
  }
}

async function refreshTerminalTeamProgress(
  message: AgentMeshMessage,
  targetSessionId: string,
  scopeCurrent: () => boolean,
): Promise<boolean> {
  if (message.context?.team_terminal !== true || message.send_to !== `session:user:${targetSessionId}`) return false
  const teamId = Number(message.payload?.team_id ?? message.context?.team_id)
  if (!Number.isSafeInteger(teamId) || teamId <= 0) return false
  try {
    const team = await getAgentTeam(teamId)
    if (!scopeCurrent() || !isScopedTerminalAgentTeam(team, { teamId, surface: 'user', sessionId: targetSessionId })) return false
    // 请求返回期间可能切换对话，必须此时重新判断当前会话。
    if (targetSessionId === sessionId.value) {
      agentTeams.value = [...agentTeams.value.filter((item) => item.team_id !== teamId), team]
      persistSnapshot()
    } else {
      const cached = loadAgentChatSnapshot(targetSessionId, chatStorageKey.value)
      saveAgentChatSnapshot(targetSessionId, {
        messages: cached?.messages ?? [],
        teams: [...(cached?.teams ?? []).filter((item) => item.team_id !== teamId), snapshotTeam(team)],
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
  session: Awaited<ReturnType<typeof getAgentResponseSession>>,
  scopeCurrent: () => boolean,
): Promise<void> {
  const run = session.run
  if (session.surface !== 'user' || session.session_id !== sessionId.value || !run
    || !['failed', 'incomplete', 'max_rounds_exceeded'].includes(run.status)) return
  for (const receipt of terminalTeamReceiptsForFailedRun(session)) {
    const teamId = Number(receipt.payload?.team_id ?? receipt.context?.team_id)
    if (!Number.isSafeInteger(teamId) || teamId <= 0) continue
    try {
      const team = agentTeams.value.find((item) => item.team_id === teamId) ?? await getAgentTeam(teamId)
      if (!scopeCurrent() || session.session_id !== sessionId.value || sessionRun.value?.run_id !== run.run_id) return
      if (!isScopedTerminalAgentTeam(team, { teamId, surface: 'user', sessionId: session.session_id })) continue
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
  let activeRunId = ''
  // 只有 completed 才算成功:failed/incomplete/error 时后端可能把消息重新入队,
  // 这里若返回 true 会被 mesh 桥标记 handled,同 message_id 的重投将被永久跳过。
  let succeeded = false
  let deferred = false
  const handle = streamResponses({
    action: 'start',
    surface: 'user',
    session_id: targetSessionId,
    messages: [],
    mesh_message_id: message.message_id,
  }, {
    onEvent(event) {
      if (!scopeCurrent() || deferred) return
      if (isAgentMeshResponseDeferred(event, message.message_id)) {
        deferred = true
        waiting = false
        return
      }
      const eventRunId = event.type === 'response.created' && typeof event.response.id === 'string'
        ? event.response.id
        : 'run_id' in event && typeof event.run_id === 'string'
          ? event.run_id
          : ''
      if (eventRunId) activeRunId = eventRunId
      const guardedRunId = eventRunId || activeRunId
      if (guardedRunId && isResponseRunResumeBlocked(guardedRunId)) return
      if (siteBrowser.handle(event)) return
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

/** 团队状态由服务端账本提供,会话切换和轮询均按当前 session 对齐。 */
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
    const listed = await listAgentTeams({ surface: 'user', session_id: requestedSessionId, limit: 20 })
    if (!isCurrent()) return
    if (!listed.items.length) {
      // 成功的空列表是服务端事实；只有请求失败或详情局部失败时才保留快照。
      agentTeams.value = []
      cachedAgentTeams.value = []
      agentTeamError.value = ''
      return
    }
    const cachedById = new Map<number, AgentTeamDetail>(
      agentTeams.value.map((team) => [team.team_id, team]),
    )
    const requested = listed.items.filter((item) => shouldRefreshAgentTeamDetail(
      item, cachedById.get(item.team_id),
      teamWindowVisible.value && item.team_id === teamWindowTeamId.value,
    ))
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
    const merged = listed.items
      .map((item) => currentById.get(item.team_id))
      .filter((team): team is AgentTeamDetail => team !== undefined)
    agentTeams.value = merged
    cachedAgentTeams.value = merged
    const unanchored = merged.filter((team) => !anchoredTeamIds.value.has(team.team_id))
    if (unanchored.length) {
      let anchor = [...messages.value].reverse().find((message) => (
        message.role === 'assistant'
        && message.runId === sessionRun.value?.run_id
        && (!message.content.trim() || message.toolCalls?.length)
      ))
      if (!anchor) {
        let conclusionIndex = -1
        for (let index = messages.value.length - 1; index >= 0; index -= 1) {
          if (messages.value[index].role === 'assistant' && messages.value[index].content.trim().length > 0) {
            conclusionIndex = index
            break
          }
        }
        anchor = {
          id: messageId(),
          role: 'assistant',
          content: '',
          time: dayjs().format('HH:mm'),
          runId: sessionRun.value?.run_id,
        }
        messages.value.splice(conclusionIndex >= 0 ? conclusionIndex : messages.value.length, 0, anchor)
      }
      anchor.teamIds = [...new Set([...(anchor.teamIds ?? []), ...unanchored.map((team) => team.team_id)])]
    }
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

async function pollSessionSnapshot(generation: number): Promise<void> {
  const scopeCurrent = chatScope.capture()
  if (!scopeCurrent() || sessionPollStopped || generation !== sessionPollGeneration) return
  try {
    const requestedUserId = userStore.profile?.id
    const session = await getAgentResponseSession('user', sessionId.value, true)
    if (!scopeCurrent() || sessionPollStopped || generation !== sessionPollGeneration || requestedUserId !== userStore.profile?.id) return
    sessionPollError.value = ''
    runStatusSyncPending.value = false
    if (!session.run || session.run.run_id !== cancelUnconfirmedRunId.value) {
      cancelUnconfirmedRunId.value = ''
    }
    sessionPollFailures = 0
    sessionLastPolledAt.value = dayjs().format('HH:mm:ss')
    await refreshAgentTeam(generation)
    if (!scopeCurrent() || sessionPollStopped || generation !== sessionPollGeneration) return
    // 活动流持有最新状态,轮询快照可能落后于 SSE,不能在 loading 期间覆盖。
    if (!loading.value) {
      sessionRun.value = session.run
      if (session.run?.status === 'cancelled' && session.run.run_id) cancelledResponseRunIds.add(session.run.run_id)
      if (session.run?.model) modelName.value = session.run.model
      const signature = JSON.stringify({
        run: session.run,
        messages: session.messages,
        events: session.events,
        mesh_messages: session.mesh_messages,
        pending: session.pending,
      })
      if (signature !== sessionSnapshotSignature) {
        sessionSnapshotSignature = signature
        const restoredTime = ''
        const restored = mergeLocalErrorCards(
          restoredMessages(withLoadedHistory(session), restoredTime),
          session.run,
        )
        // 轮询恢复快照:欢迎语置顶 + 服务端历史,替换本地占位
        messages.value = restored.length ? [welcomeMessage(), ...restored] : restored
        const pending = session.pending
        if (pending) {
          const toolCalls: ResponseToolCall[] = []
          const target: ChatMessage = {
            id: messageId(),
            role: 'assistant',
            content: '',
            time: restoredTime,
            runId: session.run?.run_id,
            toolCalls,
          }
          if (pending.type === 'response.approval.required') {
            attachApprovalToToolCall(toolCalls, pending.call_id, pending.tool_name, pending.arguments)
            target.approval = { ...pending, status: 'pending' }
          } else {
            attachInputToToolCall(toolCalls, pending)
            target.inputRequest = { ...pending, answer: '', status: 'pending' }
          }
          messages.value.push(target)
        }
      }
      await restoreTerminalTeamProgress(session, scopeCurrent)
      if (!scopeCurrent() || sessionPollStopped || generation !== sessionPollGeneration) return
    }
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
    // 欢迎语是本地开屏气泡,错误卡片是本地展示层,两者都不参与模型上下文
    .filter((message) => (
      message.role !== 'error'
      && !message.localAction
      && message.content.trim().length > 0
      && !isWelcomeText(message.content)
    ))
  const lastUserIndex = (() => {
    for (let i = history.length - 1; i >= 0; i -= 1) {
      if (history[i].role === 'user') return i
    }
    return -1
  })()
  return history.map((message, index) => {
    const item: { role: 'user' | 'assistant'; content: string; images?: string[] } = {
      role: message.role as 'user' | 'assistant',
      content: message.content,
    }
    // 多模态:仅最后一条用户消息带图(历史图片服务端已留档,不重复发送 base64)
    if (index === lastUserIndex && message.images?.length) item.images = message.images
    return item
  })
}

function eventErrorMessage(event: ResponseStreamEvent): string {
  if (event.type === 'error') return event.error?.message || event.message || ''
  if (event.type === 'response.incomplete') return '小菱的回答没说完,重发一次试试'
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

/** 错误留在消息流:失败/取消不再只是 Toast,追加一张带重试/新建对话的错误卡片。 */
function appendErrorCard(
  content: string,
  retryable: boolean,
  metadata: { nextAction?: string; requestId?: string } = {},
): void {
  const friendly = humanizeUserError(content, metadata.nextAction)
  messages.value.push({
    id: messageId(),
    role: 'error',
    content: friendly.message,
    time: dayjs().format('HH:mm'),
    runId: sessionRun.value?.run_id,
    errorCard: { retryable, ...metadata, nextAction: friendly.nextAction },
  })
  persistSnapshot()
  void nextTick().then(scrollToBottom)
}

/** 重试:按最近一次失败的来源续跑(用户消息 / 审批 / 追问),复用发送守卫。 */
async function retryLastAction(): Promise<void> {
  if (!canStartRun.value) return
  const kind = lastFailedRun.value.kind
  if (kind === 'user-message') {
    const lastUserMessage = [...messages.value].reverse().find((message) => message.role === 'user')
    if (!lastUserMessage) return
    // 刷新页面后，历史图片只保留服务端资产引用(imageAssets)，内存里已没有
    // 原始 data URL。优先续跑原失败 run，让后端从受权资产表恢复图片；只有
    // 运行尚未落库(例如请求在建 run 前就断网)时才重新 start。
    if (canRetryRun.value && sessionRun.value?.run_id) {
      await retryRun()
      return
    }
    await runResponse({
      action: 'start',
      surface: 'user',
      session_id: sessionId.value,
      messages: [{
        role: 'user', content: lastUserMessage.content,
        ...(lastUserMessage.images?.length ? { images: lastUserMessage.images } : {}),
      }],
      use_server_history: true,
    })
    return
  }
  if (kind === 'approval') {
    const target = [...messages.value].reverse().find((message) => message.approval?.status === 'pending')
    if (target?.approval) {
      ElMessage.warning('审批不会自动重放，请在原审批卡中重新确认')
      await nextTick()
      scrollToBottom()
    }
    return
  }
  const target = [...messages.value].reverse().find((message) => message.inputRequest?.status === 'pending')
  if (target) await submitInput(target)
}

/** 新建对话:交给会话切换器创建并切换(正在运行的对话会在后台继续)。 */
function startNewChat(): void {
  switcherRef.value?.createSession()
}

/** 会话归档:服务端成功后才本地移除;失败保留会话并重新发现。 */
/** 团队成员追问:关闭悬浮窗并把追问指令预填到输入框。 */
async function handleAskMember({ teamId, name, address }: { teamId: number; name: string; address: string }): Promise<void> {
  teamWindowVisible.value = false
  inputText.value = `请向团队 #${teamId} 的子 Agent「${name}」（目标地址：${address}）发送补充要求：`
  await nextTick()
  // 追问模板全选:打字即替换模板前缀,避免「模板+输入」拼接
  const askInput = chatInputRef.value
  if (askInput) {
    askInput.focus()
    askInput.setSelectionRange(0, askInput.value.length)
  }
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

async function handleSessionArchive(sessionId: string): Promise<void> {
  const scopeCurrent = chatScope.captureAccount()
  try {
    await archiveAgentMeshSession('user', sessionId)
    if (!scopeCurrent()) return
    switcherRef.value?.removeSession(sessionId)
  } catch {
    if (!scopeCurrent()) return
    ElMessage.warning('服务端归档失败,会话保留在列表中')
    switcherRef.value?.restoreSessionAfterArchiveFailure()
    switcherRef.value?.refreshFromAgentMesh()
  }
}

/**
 * 停止响应:先弹原因确认;确认后读取服务端实际终态并给出对应反馈。
 */
function requestStopResponse(): void {
  if (!canStopResponse.value || cancelRequestPending.value) return
  cancelPromptVisible.value = true
}

async function cancelResponse(reason = ''): Promise<void> {
  const runId = sessionRun.value?.run_id
  const requestedSessionId = sessionId.value
  const requestedUserId = userStore.profile?.id
  if (!runId || !requestedSessionId) {
    ElMessage.warning('尚未收到运行标识，请等待状态同步后再停止')
    return
  }
  const key = `${requestedUserId}:${requestedSessionId}:${runId}`
  if (pendingCancelKey.value === key) return
  pendingCancelKey.value = key
  cancelUnconfirmedRunId.value = ''
  cancellingResponseRunIds.add(runId)
  const isCurrent = () => !sessionPollStopped && requestedSessionId === sessionId.value
    && requestedUserId === userStore.profile?.id && sessionRun.value?.run_id === runId
  try {
    const result = await cancelAgentResponseRun('user', requestedSessionId, runId, reason)
    if (requestedUserId !== userStore.profile?.id) return
    if (result.status === 'cancelled') {
      stopRequestedResponseRunIds.delete(runId)
      rememberResponseStop(cancelledResponseRunIds, runId)
      if (requestedSessionId === sessionId.value) settlePendingCancelledRunReceipts(runId)
    }
    for (const [owner, stream] of responseStreams) {
      if (stream.sessionId !== requestedSessionId || stream.runId !== runId) continue
      activityStore.clear('user', owner)
      stream.handle.abort()
    }
    if (!isCurrent()) return
    cancelUnconfirmedRunId.value = ''
    sessionRun.value = { ...sessionRun.value!, status: result.status, error: result.error || '', output_text: result.output_text }
    activityStore.clear('user', '')
    loading.value = false
    showTyping.value = false
    syncBusy()
    if (result.status === 'failed' || result.status === 'incomplete') {
      appendErrorCard(result.status === 'failed'
        ? `任务已失败：${result.error || '请查看运行详情'}`
        : `任务未完成：${result.error || '请查看运行详情'}`, true)
    } else {
      if (result.status === 'completed' && result.output_text && !messages.value.some((message) => message.role === 'assistant' && message.content === result.output_text)) {
        messages.value.push({ id: messageId(), role: 'assistant', content: result.output_text, time: dayjs().format('HH:mm'), runId })
      }
      const hint = result.status === 'completed'
        ? '任务已完成，无需停止；已保留最终结果。'
        : `${reason.trim() ? `已停止任务（原因：${reason.trim()}）` : '已停止任务'}，未执行剩余操作${result.cancelled_teams ? `；同时停止了 ${result.cancelled_teams} 个关联子 Agent 团队` : ''}；如需继续请重新发起。`
      messages.value.push({ id: messageId(), role: 'assistant', content: hint, time: dayjs().format('HH:mm') })
    }
    await nextTick()
    if (!isCurrent()) return
    scrollToBottom()
    scheduleSessionPoll()
  } catch (error) {
    if (requestedUserId !== userStore.profile?.id) return
    // 用户已明确停止；即使取消接口回执不确定，也不允许关联团队回执再次启动模型。
    rememberResponseStop(stopRequestedResponseRunIds, runId)
    if (requestedSessionId === sessionId.value) {
      settlePendingCancelledRunReceipts(runId, '停止请求尚未确认，团队回执仅保留审计，不再自动续跑')
    }
    if (!isCurrent()) return
    const info = actionableError(error, '停止请求未确认')
    if (isAgentResponseSessionActive(sessionRun.value?.status)) {
      // 取消回执失败时不能 abort 原 SSE:断流只会停止浏览器订阅,后台协程仍会继续。
      // 保留运行/停止状态,让用户可重试;绝不显示已停止。
      cancelUnconfirmedRunId.value = runId
      const content = `停止未确认，任务仍可能运行。${info.message.includes('停止请求未确认') ? info.message : `取消原因：${info.message}`}`
      ElMessage.error(content)
      if (!loading.value) scheduleSessionPoll(true)
    } else {
      // 取消响应可能晚于本轮自然完成。按当前真实终态展示,不伪报取消成功。
      cancelUnconfirmedRunId.value = ''
      ElMessage.warning(`停止请求未确认，但运行已进入终态：${sessionRun.value?.status || '状态未知'}`)
    }
  } finally {
    cancellingResponseRunIds.delete(runId)
    if (pendingCancelKey.value === key) pendingCancelKey.value = ''
  }
}

function handleCancelConfirm(reason: string): void {
  cancelPromptVisible.value = false
  void cancelResponse(reason)
}

/** 消息复制反馈:记录最近复制成功的消息 id,图标短暂变勾。 */
const copiedMessageId = ref('')
let copiedResetTimer: number | undefined

function fallbackCopyText(text: string): boolean {
  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  document.body.appendChild(textarea)
  textarea.select()
  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    textarea.remove()
  }
}

async function copyMessage(message: ChatMessage): Promise<void> {
  const text = message.content
  let succeeded: boolean
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      succeeded = true
    } else {
      succeeded = fallbackCopyText(text)
    }
  } catch {
    succeeded = fallbackCopyText(text)
  }
  if (!succeeded) {
    ElMessage.error('复制失败,请手动选择文本复制')
    return
  }
  if (!message.id) return
  copiedMessageId.value = message.id
  window.clearTimeout(copiedResetTimer)
  copiedResetTimer = window.setTimeout(() => { copiedMessageId.value = '' }, 1500)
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
    const message = messages.value[index]
    const calls = message.toolCalls
    if (!calls?.some((call) => call.callId === callId)) continue
    applyResponseToolEvent(calls, event)
    return true
  }
  return false
}

function finishExistingTimelineToolCalls(runId: string | undefined, error: string): void {
  if (!runId) return
  for (const message of messages.value) {
    if (message.runId !== runId) continue
    finishResponseToolCalls(message.toolCalls ?? [], 'failed', error)
  }
}

async function retryRun(): Promise<void> {
  const runId = sessionRun.value?.run_id
  if (!runId || loading.value || !canRetryRun.value || cancellingResponseRunIds.has(runId)) return
  // 只有用户显式重试才撤销此运行的未确认停止意图，轮询/SSE 不得自动解锁。
  stopRequestedResponseRunIds.delete(runId)
  await runResponse({
    action: 'retry',
    surface: 'user',
    session_id: sessionId.value,
    messages: [],
    run_id: runId,
  })
}

function createAgentResponseRunId(): string {
  return `run_${crypto.randomUUID()}`
}

async function runResponse(payload: Record<string, unknown>, onDeferred?: () => void): Promise<boolean> {
  const scopeCurrent = chatScope.capture()
  const accountCurrent = chatScope.captureAccount()
  const activitySessionId = sessionId.value
  const activityOwner = crypto.randomUUID()
  const isCurrentSubmission = () => scopeCurrent() && activeResponse === handle
  // start 的 run_id 由客户端先生成并提交，避免 response.created 到达前没有可取消目标。
  // 后端字段已兼容可选 run_id；续跑/审批仍沿用原 run_id。
  const action = typeof payload.action === 'string' ? payload.action : 'start'
  const meshStart = action === 'start' && typeof payload.mesh_message_id === 'string' && Boolean(payload.mesh_message_id)
  const requestedRunId = action === 'start'
    ? (typeof payload.run_id === 'string' && payload.run_id ? payload.run_id : createAgentResponseRunId())
    : (typeof payload.run_id === 'string' && payload.run_id ? payload.run_id : sessionRun.value?.run_id ?? '')
  const activeRoute = router?.currentRoute?.value
  const requestPayload = action === 'start'
    ? {
      ...payload,
      run_id: requestedRunId,
      page_context: currentPageContext(
        activeRoute?.path || window.location.pathname,
        typeof activeRoute?.query?.section === 'string' ? activeRoute.query.section : '',
        hasCustomButlerPrefs.value ? butlerPrefs : undefined,
      ),
    }
    : payload
  if (action === 'start' && requestedRunId && !meshStart) {
    cancelUnconfirmedRunId.value = ''
    sessionRun.value = {
      run_id: requestedRunId,
      status: 'running',
      model: modelName.value,
      rounds: 0,
      error: '',
      updated_at: new Date().toISOString(),
    }
  }
  invalidateSessionPoll()
  loading.value = true
  showTyping.value = true
  let rawText = ''
  let textTarget: ChatMessage | null = null
  let timelineTarget: ChatMessage | null = null
  const runToolCalls: ResponseToolCall[] = []
  let activeRunId = requestedRunId || sessionRun.value?.run_id
  let receivedResponseCreated = false
  let protocolError = ''

  const syncTimeline = (includeAudit = false): ChatMessage | null => {
    if (!runToolCalls.length && !includeAudit) return null
    if (!timelineTarget) {
      timelineTarget = {
        id: messageId(),
        role: 'assistant',
        content: '',
        time: dayjs().format('HH:mm'),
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
      messages.value.push({
        id: messageId(),
        role: 'assistant',
        content,
        time: dayjs().format('HH:mm'),
      })
      textTarget = messages.value[messages.value.length - 1]
    } else {
      textTarget.content = content
    }
    textTarget.navigations = directives.length ? directives : undefined
  }

  let deferred = false
  let pendingMeshResponse: Record<string, unknown> | null = null
  function observeActivity(event: ResponseStreamEvent): void {
    if (event.type === 'response.tool.started' && typeof event.tool_name === 'string'
      && isPageActionTool(event.tool_name) && pageActionTargetHint(event)) {
      activityStore.begin(toolRunningPhrase(event.tool_name), event.call_id, isCurrentSubmission() ? pageActionTargetHint(event) : undefined, 'user', activityOwner, activitySessionId)
    } else if ((event.type === 'response.tool.completed' || event.type === 'response.tool.failed' || event.type === 'response.tool.rejected')
      && typeof event.call_id === 'string') {
      if (event.type === 'response.tool.completed') activityStore.complete(event.call_id, undefined, 'user', activityOwner)
      else activityStore.end(event.call_id, 'user', activityOwner)
    } else if (['response.completed', 'response.incomplete', 'response.failed', 'response.cancelled', 'error', 'auth_expired'].includes(event.type)) {
      activityStore.clear('user', activityOwner)
    }
  }
  const applyCreatedResponse = (response: Record<string, unknown>): void => {
    receivedResponseCreated = true
    const model = response.model
    if (typeof model === 'string' && model) modelName.value = model
    const runId = typeof response.id === 'string' && response.id
      ? response.id : sessionRun.value?.run_id ?? activeRunId ?? ''
    activeRunId = runId || activeRunId
    sessionRun.value = {
      run_id: runId,
      status: 'running', model: modelName.value, rounds: sessionRun.value?.rounds ?? 0, error: '', updated_at: new Date().toISOString(),
    }
  }

  const handle = streamResponses(requestPayload, {
    onEvent(event) {
      if (!accountCurrent() || deferred) return
      if (event.type === 'response.created' && typeof event.response.id === 'string') {
        const stream = responseStreams.get(activityOwner)
        if (stream) stream.runId = event.response.id
      }
      if (!isCurrentSubmission()) {
        if (isAgentMeshResponseDeferred(event, payload.mesh_message_id) && meshStart) {
          deferred = true
          activityStore.clear('user', activityOwner)
          return
        }
        if (event.type === 'response.created' && typeof event.response.id === 'string') activeRunId = event.response.id
        if (activeRunId && isResponseRunResumeBlocked(activeRunId)) {
          activityStore.clear('user', activityOwner)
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
        // 审计四阶段进度:优先挂在当前工具时间线消息上;还没有时间线时自建审计行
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
        observeActivity(event)
        if (event.type === 'response.tool.started' && typeof event.tool_name === 'string' && event.tool_name) {
          lastActiveToolName.value = event.tool_name
          // 页面操作类工具:点亮全屏彩框 + 虚拟鼠标;targetHint 携带目标路由,
          // 虚拟光标会定位到页面上真实元素并在需要时真实点击跳转
        }
        if (!applyExistingTimelineToolEvent(event)) {
          applyResponseToolEvent(runToolCalls, event)
          syncTimeline()
        }
        syncBusy()
      } else if (event.type === 'response.output_text.delta') {
        rawText += event.delta
        applyTextDelta()
      } else if (event.type === 'response.approval.required') {
        showTyping.value = false
        activeRunId = event.run_id
        sessionRun.value = { ...(sessionRun.value ?? { run_id: event.run_id, status: 'running', model: modelName.value, rounds: 0, error: '', updated_at: '' }), run_id: event.run_id, status: 'waiting_approval' }
        clearSessionPoll()
        attachApprovalToToolCall(runToolCalls, event.call_id, event.tool_name, event.arguments)
        // 小菱的询问挂在本轮最新一条助手消息上，始终出现在对话最底部。
        const target = latestAssistantTarget(messages.value, syncTimeline())
        const duplicate = messages.value.some((message) => (
          message.approval?.run_id === event.run_id && message.approval.call_id === event.call_id
        ))
        if (!duplicate && target) {
          target.approval = { ...event, status: 'pending' }
        }
      } else if (event.type === 'response.input.required') {
        showTyping.value = false
        activeRunId = event.run_id
        sessionRun.value = { ...(sessionRun.value ?? { run_id: event.run_id, status: 'running', model: modelName.value, rounds: 0, error: '', updated_at: '' }), run_id: event.run_id, status: 'waiting_input' }
        clearSessionPoll()
        attachInputToToolCall(runToolCalls, event)
        const target = latestAssistantTarget(messages.value, syncTimeline())
        const duplicate = messages.value.some((message) => (
          message.inputRequest?.run_id === event.run_id
          && message.inputRequest.call_id === event.call_id
        ))
        if (!duplicate && target) {
          target.inputRequest = { ...event, answer: '', status: 'pending' }
        }
      } else if (
        event.type === 'response.completed'
        || event.type === 'response.incomplete'
        || event.type === 'response.failed'
        || event.type === 'response.cancelled'
        || event.type === 'error'
      ) {
        showTyping.value = false
        lastActiveToolName.value = ''
        if (cancelUnconfirmedRunId.value && cancelUnconfirmedRunId.value === activeRunId) {
          cancelUnconfirmedRunId.value = ''
        }
        // 流进入终态:兜底熄灭彩框/虚拟鼠标(单工具结束事件已按 call_id 精确清除)
        activityStore.clear('user', activityOwner)
        if (sessionRun.value) {
          sessionRun.value = {
            ...sessionRun.value,
            status: event.type === 'response.completed'
              ? 'completed'
              : event.type === 'response.cancelled' ? 'cancelled' : 'failed',
            error: event.type === 'response.completed' ? '' : eventErrorMessage(event) || sessionRun.value.error,
          }
        }
        invalidateSessionPoll()
        syncBusy()
        persistSnapshot()
        protocolError ||= eventErrorMessage(event)
        const terminalError = protocolError || '响应已结束，但工具未返回完成事件'
        finishResponseToolCalls(
          runToolCalls,
          'failed',
          terminalError,
        )
        finishExistingTimelineToolCalls(activeRunId, terminalError)
        syncTimeline()
        // 导航卡片交由用户点击；页面执行由站点团队及浏览器桥完成。
      }
      void nextTick().then(followIfPinned)
    },
  })
  activeResponse = handle
  responseStreams.set(activityOwner, { sessionId: activitySessionId, runId: requestedRunId, handle })
  chatScope.track(handle)

  try {
    await handle.done
    if (!isCurrentSubmission() || deferred) return false
    if (protocolError) {
      ElMessage.error(humanizeUserError(protocolError).message)
      appendErrorCard(protocolError, true)
      return false
    }
    return true
  } catch (error) {
    activityStore.clear('user', activityOwner)
    if (!isCurrentSubmission() || deferred) return false
    if (error instanceof Error && error.name === 'AbortError') {
      // 停止请求可能晚于真实完成；仅服务端确认cancelled才显示取消卡片。
      if (sessionRun.value?.status === 'completed') return true
      if (sessionRun.value?.status === 'failed' || sessionRun.value?.status === 'incomplete') return false
      if (sessionRun.value?.status === 'cancelled') return false
      appendErrorCard('已停止本次回答,你可以点「重试」继续,或新建对话', true)
      return false
    }
    if (action === 'start' && !receivedResponseCreated && requestedRunId
      && sessionRun.value?.run_id === requestedRunId) {
      // 尚未收到服务端创建事件时不能把客户端预置状态伪装成确定运行中。
      // 先阻止重发并立即读服务端快照;若实际已启动,恢复成可停止的真实运行状态。
      sessionRun.value = null
      runStatusSyncPending.value = true
    }
    const info = actionableError(error, '小菱这次没连上,请再试一次')
    ElMessage.error(humanizeUserError(info.message).message)
    appendErrorCard(info.message, info.retryable, {
      nextAction: info.nextAction,
      requestId: info.requestId,
    })
    if (isAgentResponseSessionActive(sessionRun.value?.status)) scheduleSessionPoll()
    return false
  } finally {
    responseStreams.delete(activityOwner)
    activityStore.clear('user', activityOwner)
    if (isCurrentSubmission()) {
      activeResponse = null
      loading.value = false
      showTyping.value = false
      await nextTick()
      if (scopeCurrent() && activeResponse === null) {
        scrollToBottom()
        scheduleSessionPoll(deferred || runStatusSyncPending.value)
      }
    }
  }
}

// === Clarify 选项加载 ===
const projectOptions = ref<ClarifyProjectOption[]>([])
const projectSearchOptions = ref<ClarifyProjectOption[]>([])
const projectSearchKeyword = ref('')
const taskOptions = ref<{ value: number; label: string }[]>([])
const projectOptionsLoading = ref(false)

let projectSearchTimer: number | undefined
let projectSearchRequestId = 0

/**
 * 从项目 API 加载当前用户可见的项目选项。
 * @param keyword - 可选项目名称关键词，后端使用 contains 做模糊查询。
 * @returns 请求完成后更新项目候选，无直接返回值。
 */
async function loadProjectOptions(keyword = ''): Promise<void> {
  const scopeCurrent = chatScope.capture()
  const normalizedKeyword = keyword.trim()
  const requestId = ++projectSearchRequestId
  projectOptionsLoading.value = true
  try {
    const data = await getProjects({
      page: 1,
      page_size: 100,
      keyword: normalizedKeyword,
    })
    if (!scopeCurrent() || requestId !== projectSearchRequestId) return
    const options = (data.items ?? []).map((p) => ({
      value: p.id,
      label: `#${p.id} ${p.project_name}`,
    }))
    if (normalizedKeyword) projectSearchOptions.value = options
    else projectOptions.value = options
  } catch {
    if (!scopeCurrent()) return
    if (scopeCurrent() && requestId === projectSearchRequestId) {
      if (normalizedKeyword) projectSearchOptions.value = []
      else projectOptions.value = []
    }
  } finally {
    if (scopeCurrent() && requestId === projectSearchRequestId) projectOptionsLoading.value = false
  }
}

/**
 * 对项目选择器输入做防抖远程查询，避免项目较多时只搜索本地候选子集。
 * @param query - 用户在选择器内输入的项目名称关键词。
 * @returns 无返回值，防抖结束后更新项目候选。
 */
function searchProjectOptions(query: string): void {
  projectSearchKeyword.value = query.trim()
  if (!projectSearchKeyword.value) projectSearchOptions.value = []
  window.clearTimeout(projectSearchTimer)
  projectSearchTimer = window.setTimeout(() => {
    void loadProjectOptions(query)
  }, 250)
}

const clarifyAnswers = ref<Record<string, Record<string, string | number>>>({})
const clarifyCustomProjectInputs = ref<Record<string, Record<string, string>>>({})

/**
 * 合并单个项目追问的推荐项、远程查询结果和自定义入口。
 * @param question - 项目类型 Clarify 问题。
 * @returns 可渲染的完整项目选项列表。
 */
function clarifyProjectOptions(question: ClarifyQuestion): ClarifyProjectOption[] {
  return resolveProjectClarifyOptions(
    question.options ?? [],
    projectOptions.value,
    projectSearchOptions.value,
    projectSearchKeyword.value,
  )
}

/**
 * 判断当前项目问题是否已选择“其他（自定义输入）”。
 * @param clarifyId - Clarify 会话 ID。
 * @param questionKey - 项目问题字段名。
 * @returns 需要展示自定义输入框时返回 true。
 */
function isCustomProjectSelected(clarifyId: string, questionKey: string): boolean {
  return clarifyAnswers.value[clarifyId]?.[questionKey] === CUSTOM_PROJECT_OPTION_VALUE
}

function confirmationQuestion(message: ChatMessage): ClarifyQuestion | undefined {
  return message.clarify?.questions.find((question) => (
    question.type === 'confirm' || question.type === 'danger_confirm'
  ))
}

function submitConfirmation(message: ChatMessage, answer: '确认' | '取消'): void {
  const clarify = message.clarify
  const question = confirmationQuestion(message)
  if (!clarify || !question) return
  clarifyAnswers.value[clarify.clarify_id][question.key] = (
    question.type === 'danger_confirm' && answer === '确认' ? '确认执行' : answer
  )
  void submitClarify(message)
}

/**
 * 旧版 Clarify 追问卡片（4.1.20 起 /agents/clarify 已下线）：所有执行都必须经小菱团队，
 * 因此把原问题放回输入框，由用户确认后重新交给小菱，不再直接派发旧意图。
 * @param message - 携带旧 Clarify 协议的助手消息。
 */
async function submitClarify(message: ChatMessage): Promise<void> {
  if (!message.clarify) return
  ElMessage.info('旧版追问已停用，已把原问题放回输入框，请确认后重新发给小菱')
  await restartExpiredClarify(message)
}

/** 追问失效后恢复原始问题到输入框，必须由用户确认后重新发送。 */
async function restartExpiredClarify(message: ChatMessage): Promise<void> {
  const index = messages.value.indexOf(message)
  const original = messages.value
    .slice(0, index >= 0 ? index : messages.value.length)
    .reverse()
    .find((item) => item.role === 'user' && item.content.trim())
  const clarifyId = message.clarify?.clarify_id
  if (clarifyId) delete clarifyCustomProjectInputs.value[clarifyId]
  message.clarify = undefined
  message.clarifyError = undefined
  inputText.value = original?.content ?? ''
  await nextTick()
  chatInputRef.value?.focus()
  chatInputRef.value?.setSelectionRange(0, inputText.value.length)
}

const STATUS_BY_TYPE: Record<AgentEvent['type'], AgentStatus> = {
  dispatch: 'thinking',
  thinking: 'thinking',
  progress: 'working',
  complete: 'idle',
  failed: 'error',
  clarify: 'blocked',
  // 安全告警为系统级事件,不改变气泡进度状态,仅展示标签
  admin_alert: 'idle',
}

const TYPE_LABELS: Record<AgentEvent['type'], string> = {
  dispatch: '派发',
  thinking: '思考',
  progress: '进行中',
  complete: '完成',
  failed: '失败',
  clarify: '等待用户',
  admin_alert: '安全告警',
}

function stepStatus(s: StepBubble): AgentStatus {
  return STATUS_BY_TYPE[s.type] ?? 'idle'
}

function stepLabel(s: StepBubble): string {
  return TYPE_LABELS[s.type] ?? s.type
}

/* ── 多模态:待发送图片(≤4张,单张≤1.5MB;随下一条消息发送并自动切视觉模型) ── */
const { pendingImages, imageErrors, readingImages, addFiles: addPendingImageFiles, removePendingImage } = useChatImages(
  computed(() => `${userStore.profile?.id ?? ''}:${sessionId.value}`),
)

function onChatInputPaste(event: ClipboardEvent): void {
  const files = Array.from(event.clipboardData?.files ?? []).filter(
    (file) => file.type.startsWith('image/'),
  )
  if (files.length) {
    event.preventDefault()
    void addPendingImageFiles(files)
  }
}

async function sendMessage(): Promise<void> {
  const scopeCurrent = chatScope.capture()
  const text = inputText.value.trim()
  const images = [...pendingImages.value]
  if ((!text && !images.length) || readingImages.value || loading.value || sessionRestoring.value || sessionBusy.value) return

  messages.value.push({
    id: messageId(), role: 'user', content: text || '(图片)',
    images: images.length ? images.map((item) => item.dataUrl) : undefined,
    time: dayjs().format('HH:mm'),
  })
  persistSnapshot()
  pendingImages.value = []
  inputText.value = ''
  lastFailedRun.value = { kind: 'user-message' }
  // 新对话自动命名:首条用户消息提炼为会话标题
  if (autoTitleAgentChatSession(chatStorageKey.value, sessionId.value, text)) {
    switcherRef.value?.reload?.()
  }

  await nextTick()
  if (!scopeCurrent()) return
  forceScrollToBottom()

  const currentUserMessage = [...conversationHistory()].reverse().find((item) => item.role === 'user')
  await runResponse({
    action: 'start',
    surface: 'user',
    session_id: sessionId.value,
    messages: currentUserMessage ? [currentUserMessage] : [],
    use_server_history: true,
  })
}

/** 空状态快捷问题:填入输入框并直接走现有发送逻辑。 */
function askQuickQuestion(question: string): void {
  if (loading.value || sessionRestoring.value || sessionBusy.value) return
  inputText.value = question
  void sendMessage()
}

async function decideApproval(
  message: ChatMessage,
  decision: ResponseApprovalDecision,
): Promise<void> {
  const scopeCurrent = chatScope.capture()
  const approval = message.approval
  if (!approval || approval.status !== 'pending' || loading.value) return
  const { action, confirmation = '' } = decision
  approval.status = 'submitting'
  lastFailedRun.value = { kind: 'approval' }
  setTimelineCallStatus(approval.call_id, action === 'approve' ? 'running' : 'rejected')
  const succeeded = await runResponse({
    action,
    surface: 'user',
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

async function submitInput(message: ChatMessage, selectedAnswer?: string): Promise<void> {
  const scopeCurrent = chatScope.capture()
  const request = message.inputRequest
  if (request && selectedAnswer !== undefined) request.answer = selectedAnswer
  const answer = request?.answer.trim() ?? ''
  if (!request || request.status !== 'pending' || !answer || loading.value) return
  request.status = 'submitting'
  lastFailedRun.value = { kind: 'input' }
  if (!request.answerSent) {
    messages.value.push({
      id: messageId(),
      role: 'user',
      content: answer,
      time: dayjs().format('HH:mm'),
    })
    request.answerSent = true
  }
  setTimelineCallStatus(request.call_id, 'running')
  const succeeded = await runResponse({
    action: 'answer',
    surface: 'user',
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

function handleKeydown(e: KeyboardEvent): void {
  if (e.isComposing || e.keyCode === 229) return
  if (atMatches.value.length > 0) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      atIndex.value = (atIndex.value + 1) % atMatches.value.length
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      atIndex.value = (atIndex.value - 1 + atMatches.value.length) % atMatches.value.length
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      const picked = atMatches.value[atIndex.value] || atMatches.value[0]
      if (picked) selectAtItem(picked)
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      inputText.value = inputText.value.replace(/@([^\s@]*)$/, '')
      return
    }
  }
  if (slashMatches.value.length > 0) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      slashIndex.value = (slashIndex.value + 1) % slashMatches.value.length
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      slashIndex.value = (slashIndex.value - 1 + slashMatches.value.length) % slashMatches.value.length
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      const picked = slashMatches.value[slashIndex.value] || slashMatches.value[0]
      if (picked) selectSlashItem(picked)
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      inputText.value = ''
      return
    }
  }
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault()
    sendMessage()
    return
  }
  // ↑:输入框为空时把最后一条自己发的消息填回来改,避免重复打字
  if (e.key === 'ArrowUp' && !inputText.value.trim()) {
    const lastUserMessage = [...messages.value].reverse().find((message) => message.role === 'user')
    if (!lastUserMessage) return
    e.preventDefault()
    inputText.value = lastUserMessage.content
    void nextTick(() => {
      const input = e.target as HTMLTextAreaElement | null
      if (input) {
        input.focus()
        input.setSelectionRange(input.value.length, input.value.length)
      }
    })
  }
}

/** 面板级快捷键:`/` 从任意处聚焦输入框(输入中不拦截,不影响中文输入)。 */
function handleGlobalKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && props.visible) {
    close()
    return
  }
  if (!props.visible || e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return
  const target = e.target as HTMLElement | null
  if (target?.closest('input, textarea, [contenteditable="true"]')) return
  e.preventDefault()
  chatInputRef.value?.focus()
}

/**
 * 计算双层调度调用链的总耗时
 * @param steps - 调用链步骤列表
 * @returns 总耗时(毫秒)
 */
function planTotalMs(steps: PlanStep[]): number {
  return steps.reduce((sum, s) => sum + (s.duration_ms || 0), 0)
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0ms'
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`
}

/**
 * 执行指令导航:仅跳站内路由,目标由 AgentNavLink 同源守卫再次校验。
 * 导航前收起抽屉,让目标页面完整呈现,模拟用户真实浏览路径。
 */
function followNavigation(directive: AgentNavigateDirective): void {
  if (!isNavigationPathAllowed(router, directive.route, userStore)) return
  const canExecute = captureNavigation(directive.route)
  if (!canExecute()) return
  requestXiaolingNavigation(
    directive.route,
    directive.label || '目标页面',
    () => router.push(directive.route),
    undefined,
    { canExecute, onSettled: () => undefined },
  )
}

/**
 * 拦截助手回复中的站内 markdown 链接点击:
 * 命中路由表则由 AgentNavLink 同源守卫决定是否渲染,点击后 SPA 内跳转,
 * 模拟用户点击真实页面入口;外部链接不拦截。
 */
function onMessageClick(event: MouseEvent): void {
  const anchor = (event.target as HTMLElement | null)?.closest?.('a')
  if (!anchor) return
  const href = anchor.getAttribute('href') ?? ''
  if (!href.startsWith('/') || href.startsWith('//')) return
  event.preventDefault()
  const label = anchor.textContent?.trim() || '前往页面'
  followNavigation({ action: 'navigate', route: href, label })
}

// 团队终态结论（“团队 N 已完成。…”）以结论样式突出，首行即状态。
const TEAM_CONCLUSION = /^\s*\**\s*团队\s*\d+\s*(?:已完成|执行失败|已阻塞|已取消|已超时)/
function isTeamConclusion(content: string): boolean {
  return TEAM_CONCLUSION.test(content)
}
// 服务端固定的“排队/执行中/核验中”进度回复：之后已出现团队结论时折叠，避免旧进度压在结论上方。
const TEAM_PROGRESS = /^任务已派发给团队成员执行，(?:当前排队中|成员已交付结果，当前核验中|当前进行中)/
function isSupersededProgress(index: number): boolean {
  const content = messages.value[index]?.content ?? ''
  if (!TEAM_PROGRESS.test(content)) return false
  return messages.value.slice(index + 1).some(item => item.role === 'assistant' && isTeamConclusion(item.content ?? ''))
}

// 星图可收起为一行，给消息区让位；偏好按端保存。
// 团队执行中默认展开星图；全部团队收口后自动收起，把空间让给小菱结论。用户手动切换优先。
const graphManualState = ref<boolean | null>(null)
const graphTeamsRunning = computed(() => teamForming.value
  || liveGraphTeams.value.some(team => !TERMINAL_TEAM_STATUSES.has(team.status)))
const graphCollapsed = computed(() => graphManualState.value ?? !graphTeamsRunning.value)
// 只在团队执行/组建期间出现在消息流末尾；收口后隐藏，结果由消息内团队卡片承载。
const showLiveGraph = computed(() => graphTeamsRunning.value && (liveGraphTeams.value.length > 0 || teamForming.value))
watch(graphTeamsRunning, () => { graphManualState.value = null })
function toggleGraphCollapsed(): void {
  graphManualState.value = !graphCollapsed.value
}

// 用户停在底部时跟随最新结论/询问；主动上翻阅读时不打断。尺寸变化时若在底部也重新贴底。
const { scrollToBottom: forceScrollToBottom, followIfPinned } = useChatAutoScroll(chatBody)

// 星图在消息流里，团队账本变化会改变内容高度；仅在用户停在底部时跟随。
watch(liveGraphTeams, () => { void nextTick().then(followIfPinned) })

function scrollToBottom(): void {
  followIfPinned()
}

/* ── 拖拽上传文件建项目 ─────────────────────────────── */
const dragActive = ref(false)
const uploadInput = ref<HTMLInputElement>()

/** 更新上传进度展示:阶段文案 + 已完成/总数驱动进度条。 */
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

function onDragEnter(event: DragEvent): void {
  if (event.dataTransfer?.types?.includes('Files')) dragActive.value = true
}
function onDragOver(event: DragEvent): void {
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}
function onDragLeave(event: DragEvent): void {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node)) {
    dragActive.value = false
  }
}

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

async function processIncomingFiles(files: File[]): Promise<void> {
  const scopeCurrent = chatScope.capture()
  if (!files.length || uploading.value) return
  uploading.value = true
  setUploadProgress(`准备上传…`, 0, files.length)
  try {
    const images = files.filter((f) => IMAGE_EXTS.has(f.name.split('.').pop()?.toLowerCase() ?? '') && f.type.startsWith('image/'))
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

async function onDrop(event: DragEvent): Promise<void> {
  dragActive.value = false
  await processIncomingFiles(Array.from(event.dataTransfer?.files ?? []))
}

async function onFileInput(event: Event): Promise<void> {
  const scopeCurrent = chatScope.capture()
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  const imageFiles = files.filter((f) => CHAT_IMAGE_MIME.test(f.type))
  const rest = files.filter((f) => !CHAT_IMAGE_MIME.test(f.type))
  if (imageFiles.length) await addPendingImageFiles(imageFiles)
  if (!scopeCurrent()) return
  if (rest.length) await processIncomingFiles(rest)
}

/** 把拖拽的文件建成一个新项目并导入,然后让 Agent 接手引导下一步。 */
async function uploadFilesAsProject(files: File[], imageCount = 0): Promise<void> {
  const scopeCurrent = chatScope.capture()
  setUploadProgress('正在验证文件…', 0, files.length)
  // 创建项目前先逐个读取,空文件/读取失败时不调用创建接口,避免留下空项目。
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
  const created = await createProject({ project_name: projectName, description: `小菱拖拽上传导入(${readableFiles.map((f) => f.name).join(', ')})`, language })
  if (!scopeCurrent()) return
  const projectId = created.id
  let okCount = 0
  const failures: string[] = [...preflightFailures]
  const targets = readableFiles
  for (let i = 0; i < targets.length; i++) {
    const file = targets[i]
    if (!scopeCurrent()) return
    setUploadProgress(file.name, i, targets.length)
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
    setUploadProgress(file.name, i + 1, targets.length)
  }
  if (!scopeCurrent()) return
  resetUploadProgress()
  // 若所有上传请求都失败,立即软删除刚建的空项目,不把失败项目留给用户。
  if (!okCount) {
    try { await deleteProject(projectId) } catch { /* 仍优先把真实上传失败反馈给用户 */ }
    throw new Error(`所有文件上传失败,未保留项目${failures.length ? ` (${failures[0]})` : ''}`)
  }
  // 后端逐文件上传会分别识别语言;若首个可识别源码文件更可靠,回填项目主语言。
  const uploadedLanguage = inferProjectLanguage(targets.filter((f) => !IMAGE_EXTS.has(f.name.split('.').pop()?.toLowerCase() ?? '')))
  if (uploadedLanguage !== language) {
    try { await updateProject(projectId, { language: uploadedLanguage }) } catch { /* 不影响已上传文件 */ }
  }
  if (!scopeCurrent()) return
  const imageNote = imageCount ? `（含 ${imageCount} 张图片附件）` : ''
  const summary = `我已帮你把 ${okCount} 个文件${imageNote}上传到项目「${projectName}」(#${projectId},语言 ${uploadedLanguage})${failures.length ? `,${failures.length} 个失败(${failures[0]})` : ''}。小菱正在自动启动隔离沙箱全量验证，完成后会返回白盒、黑盒与多 Agent 审查报告。`
  messages.value.push({ id: messageId(), role: 'assistant', content: summary, time: dayjs().format('HH:mm') })
  await nextTick()
  if (!scopeCurrent()) return
  forceScrollToBottom()
  if (failures.length) ElMessage.warning(`已上传 ${okCount} 个,${failures.length} 个失败`)
  else ElMessage.success(`已创建项目「${projectName}」并上传 ${okCount} 个文件`)
  // 上传成功后交给固定全量验证工具，避免模型只回复“下一步做什么”而不执行。
  await runResponse({
    action: 'start',
    surface: 'user',
    session_id: sessionId.value,
    use_server_history: true,
    messages: [{
      role: 'user',
      content: buildAutoValidationPrompt(projectId, uploadedLanguage, projectName),
    }],
  })
}

function close(): void {
  // 关闭前持久化运行状态,确保重开后能识别未完成会话(运行中/等待审批/等待输入)并跳回
  saveActiveAgentChatSession(chatStorageKey.value, sessionId.value)
  persistSnapshot()
  emit('update:visible', false)
  void nextTick(() => document.querySelector<HTMLButtonElement>('.agent-trigger, .copilot-trigger')?.focus())
}

watch(() => props.visible, async (val) => {
  if (!val) return
  await nextTick()
  restoreOrAnchor()
  switcherRef.value?.ensureFreshOnOpen()
  forceScrollToBottom()
})

watch([() => props.visible, () => props.preferredSessionRequestId], async ([visible, requestId]) => {
  if (!visible || !requestId || !props.preferredSessionId) return
  await nextTick()
  // 仅在当前账号与 surface 的服务端会话目录确认该 ID 后才切换。
  switcherRef.value?.refreshFromAgentMesh(props.preferredSessionId)
})

// 页面交办的原文单独保存：首次挂载切换会话时会用草稿覆盖输入框
const pendingAutoSend = ref('')

watch(() => props.prefill, (prefill) => {
  if (!prefill) return
  inputText.value = prefill
  pendingAutoSend.value = props.autoSendPrefill ? prefill : ''
  emit('consumed-prefill')
  // 预填文本整体选中:用户直接打字即整体替换,不会与预填拼接污染首条消息
  void nextTick(() => {
    const input = chatInputRef.value
    if (input) {
      input.focus()
      input.setSelectionRange(0, input.value.length)
    }
  })
}, { immediate: true })

// 页面交办的任务等会话恢复、上一轮运行结束后再发，避免 sendMessage 静默丢弃。
watch(
  () => [pendingAutoSend.value, loading.value, sessionRestoring.value, sessionBusy.value, readingImages.value] as const,
  ([pending, busy, restoring, sessionLocked, reading]) => {
    if (!pending || busy || restoring || sessionLocked || reading) return
    pendingAutoSend.value = ''
    inputText.value = pending
    void sendMessage()
  },
  // 带预填挂载时之后可能再无状态变化；sessionRestoring 初值为 true，不会抢在恢复前发送
  { immediate: true },
)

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
  activityStore.clear('user')
  sessionRestoreStarted = false
  cachedAgentTeams.value = []
  teamWindowVisible.value = false
  teamWindowTeamId.value = null
  projectSearchRequestId += 1
  window.clearTimeout(projectSearchTimer)
  projectOptions.value = []
  projectSearchOptions.value = []
  taskOptions.value = []
  clarifyAnswers.value = {}
  clarifyCustomProjectInputs.value = {}
  sessionPollStopped = false
  if (userStore.profile && !isLoggingOut()) meshBridge.start()
}, { flush: 'sync' })

onBeforeUnmount(() => {
  agentTeamRefreshGeneration += 1
  rememberCurrentDraft()
  meshBridge.stop()
  persistSnapshot()
  sessionPollStopped = true
  invalidateSessionPoll()
  // 组件卸载（退出登录/离开布局）只断开本地订阅。服务端任务由持久检查点继续执行；
  // 只有用户点击“停止”才走 cancelResponse() 并取消服务端运行。
  activeResponse?.abort()
  activeResponse = null
  activityStore.clear('user')
  window.clearTimeout(projectSearchTimer)
  window.clearTimeout(copiedResetTimer)
  if (reconnectHintTimer !== undefined) window.clearTimeout(reconnectHintTimer)
  window.removeEventListener('keydown', handleGlobalKeydown)
  window.removeEventListener('online', handleOnline)
  window.removeEventListener('offline', handleOffline)
  document.removeEventListener('visibilitychange', handleVisibilityChange)
})

onMounted(() => {
  if (!isLoggingOut()) meshBridge.start()
  // 登录后恢复“上次保持打开”时 visible 在首次挂载前已为 true，普通 watch 不会触发。
  if (props.visible) void nextTick(restoreOrAnchor)
  window.addEventListener('keydown', handleGlobalKeydown)
  window.addEventListener('online', handleOnline)
  window.addEventListener('offline', handleOffline)
  document.addEventListener('visibilitychange', handleVisibilityChange)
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
  <Teleport to="body">
    <button
      v-if="!visible && showLauncher !== false"
      class="chat-fab"
      :class="{ 'is-busy': mascotStatus !== 'idle' }"
      type="button"
      :aria-label="`打开${MASCOT_NAME}助手`"
      :title="`${MASCOT_NAME} · Prism 小助手`"
      @click="emit('update:visible', true)"
    >
      <PrismMascot :size="44" :status="mascotStatus" />
    </button>
    <Transition name="drawer" :css="false">
      <div v-if="visible" class="chat-overlay">
        <div
          ref="panelRef"
          class="chat-drawer"
          data-assistant-panel="user"
          :class="{ 'is-dragging': dragging, 'is-resizing': resizing, 'drag-over': dragActive }"
          :style="panelStyle"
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
          <div class="chat-header" :class="{ 'is-running': ['thinking', 'working'].includes(mascotStatus) }">
            <button class="panel-drag-handle" type="button" aria-label="移动 Agent 助手窗口" title="拖拽移动窗口" @pointerdown="beginDrag">⠿</button>
            <div class="chat-title">
              <span class="mascot-badge">
                <PrismMascot :size="34" :status="mascotStatus" />
              </span>
              <div class="chat-title-text">
                <div class="chat-title-line">
                  <span :title="`当前模型:${modelName}`">{{ MASCOT_NAME }} · 代码助手</span>
                  <span class="run-badge" :class="`run-${mascotStatus}`">
                    <i></i>{{ runStatusLabel }}
                  </span>
                  <span v-if="sessionPollError" class="sync-status is-error" role="status">{{ sessionPollError }}</span>
                  <span v-else-if="reconnectHint" class="sync-status is-reconnect" role="status">网络已恢复,继续执行</span>
                  <span v-else-if="sessionLastPolledAt" class="sync-status" role="status">已同步 {{ sessionLastPolledAt }}</span>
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
                  class="chat-session-switch"
                  :storage-key="chatStorageKey"
                  :account-key="userStore.profile?.id"
                  :legacy-key="legacySessionKey"
                  id-prefix="user"
                  :welcome-text="WELCOME_TEXT"
                  :discover-remote="true"
                  @select="handleSessionSelect"
                  @sessions-changed="handleSwitcherReady"
                  @session-restored="meshBridge.reviveSession"
                  @archive="handleSessionArchive"
                />
              </div>
            </div>
            <div class="chat-header-actions">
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
              <AssistantSurfaceSwitch v-if="userStore.isAdmin()" current="user" :admin-unread="adminUnread" @select="emit('switch-surface', $event)" />
              <div id="roundtable-user-assistant-slot" class="roundtable-assistant-slot"></div>
              <button
                class="close-btn"
                type="button"
                :aria-label="`关闭${MASCOT_NAME}助手`"
                :title="`关闭${MASCOT_NAME}助手`"
                @click="close"
              >
                <el-icon><Close /></el-icon>
              </button>
            </div>
          </div>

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
              <input v-model="butlerPrefs.custom_note" maxlength="200" placeholder="例如：发现越权时先给安全替代方案" >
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

          <div class="chat-body-region">
            <Transition name="mascot-float" :css="false">
              <div v-if="messages.length <= 1 && !showTyping && !sessionRestoring" class="mascot-hero" aria-hidden="true">
                <PrismMascot :size="88" :status="mascotStatus" />
              </div>
            </Transition>

            <Transition name="mascot-float" :css="false">
              <div v-if="messages.length <= 1 && !showTyping && !sessionRestoring" class="quick-questions" aria-label="快捷问题">
                <button
                  v-for="question in QUICK_QUESTIONS"
                  :key="question"
                  class="quick-question"
                  type="button"
                  @click="askQuickQuestion(question)"
                >
                  {{ question }}
                </button>
              </div>
            </Transition>

            <div
              v-if="showToolProgress || (['thinking', 'working'].includes(mascotStatus) && lastActiveToolName)"
              class="chat-progress"
              :class="{ 'is-busy': ['thinking', 'working'].includes(mascotStatus) }"
              role="status"
              aria-label="小菱执行进度"
            >
              <span class="chat-progress-phrase">
                <template v-if="['thinking', 'working'].includes(mascotStatus) && lastActiveToolName">
                  {{ toolRunningPhrase(lastActiveToolName) }}
                </template>
                <template v-else-if="toolStepProgress.current">
                  当前:{{ toolRunningPhrase(toolStepProgress.current.name) }}
                </template>
                <template v-else>小菱正在推进…</template>
              </span>
              <template v-if="showToolProgress">
                <progress
                  class="chat-progress-fluid"
                  :value="toolProgressPercent" max="100" aria-label="任务执行进度"
                />
                <span class="chat-progress-count">{{ toolStepProgress.done }}/{{ toolStepProgress.total }} 步</span>
              </template>
            </div>

            <Transition name="mascot-float" :css="false">
              <div v-if="sessionRestoring" class="session-restoring-hint" role="status" aria-live="polite">
                <span class="session-restoring-spinner" aria-hidden="true"></span>
                <span class="session-restoring-text">
                  正在同步对话与进度…
                </span>
              </div>
            </Transition>

            <div ref="chatBody" class="chat-body" :class="{ 'is-restoring': sessionRestoring }" @click="onMessageClick">
            <button v-if="historyHasMore" class="history-load-button" type="button"
              :disabled="historyLoading || loading || sessionRestoring || sessionBusy"
              @click="loadOlderHistory">{{ historyLoading ? '正在读取…' : '加载更早消息' }}</button>
            <div v-for="(msg, i) in messages" v-show="!isSupersededProgress(i)" :key="msg.id ?? i" class="msg-row" :class="[msg.role, { 'has-timeline': msg.toolCalls?.length || msg.auditPhases?.length }]">
              <div class="msg-avatar">
                <template v-if="msg.role === 'user'">U</template>
                <PrismMascot v-else :size="26" :status="'idle'" />
              </div>
              <div class="msg-bubble" :class="{ 'has-response-control': msg.toolCalls?.length || msg.approval || msg.inputRequest }">
                <AgentActivityDisclosure
                  v-if="hasMessageActivity(msg)"
                  :summary="messageActivitySummary(msg)"
                  :state="messageActivityState(msg)"
                >
                  <section v-if="msg.steps?.length" class="step-stream">
                    <h4 class="step-summary">协作过程 · 共 {{ msg.steps.length }} 步</h4>
                    <ol class="step-list">
                      <li
                        v-for="(s, idx) in msg.steps"
                        :key="idx"
                        class="step-item"
                        :class="`step-${s.type}`"
                      >
                        <AgentAvatar :code="s.agent" :status="stepStatus(s)" :size="24" :label="s.agent" />
                        <div class="step-info">
                          <div class="step-line">
                            <span class="step-agent font-mono">{{ s.agent }}</span>
                            <span class="step-type">{{ stepLabel(s) }}</span>
                            <span class="step-time font-mono">{{ s.time }}</span>
                          </div>
                          <div class="step-msg">{{ s.message }}</div>
                        </div>
                      </li>
                    </ol>
                  </section>

                  <section v-if="msg.planSteps?.length" class="plan-tree">
                    <h4 class="plan-summary">
                      <el-icon class="plan-icon" aria-hidden="true"><Connection /></el-icon>
                      执行规划 · {{ msg.planSteps.length }} 步
                      <span class="plan-total-ms">共耗时 {{ formatDurationMs(planTotalMs(msg.planSteps)) }}</span>
                    </h4>
                    <ol class="plan-list">
                      <li v-for="step in msg.planSteps" :key="step.step_index" class="plan-step" :class="{ 'plan-failed': !step.success }">
                        <div class="plan-step-head">
                          <span class="plan-step-idx">#{{ step.step_index + 1 }}</span>
                          <span class="plan-tool-label">{{ toolDisplayInfo(step.tool_name).label }}</span>
                          <span class="plan-step-status" :class="step.success ? 'plan-ok' : 'plan-bad'">{{ step.success ? '✓' : '✗' }}</span>
                          <span class="plan-step-ms">{{ formatDurationMs(step.duration_ms) }}</span>
                        </div>
                        <p v-if="step.reason" class="plan-reason">{{ step.reason }}</p>
                        <p v-if="!step.success && step.error" class="plan-error">{{ step.error }}</p>
                        <details
                          v-if="step.tool_name || (step.arguments && Object.keys(step.arguments).length) || step.data_preview"
                          class="plan-tech-details"
                        >
                          <summary>查看技术细节</summary>
                          <div class="plan-tech-body">
                            <p v-if="step.tool_name" class="plan-tech-tool">接口：<code class="plan-tool">{{ step.tool_name }}</code></p>
                            <details v-if="step.arguments && Object.keys(step.arguments).length" class="plan-args">
                              <summary>参数 ({{ Object.keys(step.arguments).length }})</summary>
                              <pre class="plan-json">{{ JSON.stringify(step.arguments, null, 2) }}</pre>
                            </details>
                            <details v-if="step.data_preview" class="plan-preview">
                              <summary>输出预览</summary>
                              <pre class="plan-json">{{ step.data_preview }}</pre>
                            </details>
                          </div>
                        </details>
                      </li>
                    </ol>
                  </section>

                  <ResponseToolTimeline
                    v-if="msg.toolCalls?.length || msg.auditPhases?.length"
                    :calls="msg.toolCalls ?? []"
                    :audit-phases="msg.auditPhases"
                    :active="Boolean(msg.runId && msg.runId === sessionRun?.run_id && isAgentResponseSessionActive(sessionRun?.status))"
                  />

                  <template v-for="tc in msg.toolCalls ?? []" :key="`denial-${tc.key}`">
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
                          class="quick-chip"
                          :title="alt.description || alt.label"
                          :disabled="alt.action_kind === 'escalate_council' && (escalatingDenialKeys.has(`denial-${tc.key}`) || escalatedDenialKeys.has(`denial-${tc.key}`))"
                          @click="handleDenialAlternative(alt, tc.denialRecovery, `denial-${tc.key}`)"
                        >
                          {{
                            alt.action_kind === 'escalate_council'
                              ? (escalatedDenialKeys.has(`denial-${tc.key}`) ? '已转交协同群' : escalatingDenialKeys.has(`denial-${tc.key}`) ? '转交中…' : alt.label)
                              : alt.label
                          }}
                        </button>
                      </div>
                    </div>
                  </template>

                  <template v-for="(teamId, teamIndex) in msg.teamIds ?? []" :key="`team-${teamId}`">
                    <AgentTeamTrace
                      v-if="teamById(teamId)"
                      :team="teamById(teamId) ?? null"
                      :loading="agentTeamLoading"
                      :error="teamIndex === 0 ? agentTeamError : ''"
                      @open-detail="openTeamWindow"
                      @retry-failed="retryTeamFailed"
                    />
                  </template>
                </AgentActivityDisclosure>

                <!-- 错误卡片:失败/取消留在消息流,带重试与新建对话 -->
                <div v-if="msg.role === 'error'" class="msg-error-card">
                  <div class="msg-error-head">
                    <el-icon aria-hidden="true"><CircleCloseFilled /></el-icon>
                    <span>这次没有完成</span>
                  </div>
                  <p class="msg-error-text">{{ msg.content }}</p>
                  <p v-if="msg.errorCard?.nextAction" class="msg-error-next">{{ msg.errorCard.nextAction }}</p>
                  <p v-if="msg.errorCard?.requestId" class="msg-error-request">请求编号：{{ msg.errorCard.requestId }}</p>
                  <div class="msg-error-actions">
                    <button
                      v-if="msg.errorCard?.retryable"
                      class="msg-error-btn is-retry"
                      type="button"
                      :disabled="!canStartRun"
                      @click="retryLastAction()"
                    >重试</button>
                    <button
                      class="msg-error-btn"
                      type="button"
                      aria-label="新建独立对话"
                      title="新建独立对话,当前任务记录保留"
                      @click="startNewChat()"
                    >新建对话</button>
                  </div>
                </div>

                <div
                  v-if="msg.role === 'assistant' && msg.content"
                  class="msg-content markdown-body"
                  :class="{ 'is-conclusion': isTeamConclusion(msg.content) }"
                  v-html="renderAuthorizedAgentMarkdown(msg.content, router, userStore)"
                />
                <div v-else-if="msg.role === 'user'" class="msg-content">
                  <div v-if="msg.images?.length" class="msg-images">
                    <img v-for="(img, imgIndex) in msg.images" :key="imgIndex" :src="img" alt="用户图片" >
                  </div>
                  <div v-if="msg.imageAssets?.length" class="msg-images">
                    <AuthenticatedChatImage
                      v-for="asset in msg.imageAssets" :key="asset.id"
                      :asset-id="asset.id" :owner-id="msg.assetOwnerId"
                    />
                  </div>
                  {{ msg.content }}
                </div>
                <!-- 助手消息 hover 显示复制按钮 -->
                <button
                  v-if="msg.role === 'assistant' && msg.content"
                  class="msg-copy-btn"
                  :class="{ 'is-copied': copiedMessageId === msg.id }"
                  type="button"
                  :title="copiedMessageId === msg.id ? '已复制' : '复制这条回复'"
                  :aria-label="copiedMessageId === msg.id ? '已复制' : '复制这条回复'"
                  @click="copyMessage(msg)"
                >
                  <el-icon v-if="copiedMessageId === msg.id" aria-hidden="true"><Check /></el-icon>
                  <el-icon v-else aria-hidden="true"><CopyDocument /></el-icon>
                </button>

                <!-- 页面引导:模型约定路由 + 指令导航按钮,鉴权由 AgentNavLink 同源守卫裁决 -->
                <div v-if="msg.role === 'assistant' && msg.navigations?.length" class="nav-directives">
                  <AgentNavLink
                    v-for="nav in msg.navigations"
                    :key="nav.route"
                    :href="nav.route"
                    :label="nav.label || '前往对应页面'"
                    :hint="nav.hint"
                    :session-id="sessionId"
                    prominent
                  />
                </div>

                <ResponseApprovalCard
                  v-if="msg.approval"
                  :approval="msg.approval"
                  :loading="loading"
                  @decide="decideApproval(msg, $event)"
                />

                <ResponseInputCard
                  v-if="msg.inputRequest"
                  :request="msg.inputRequest"
                  :loading="loading"
                  @update:answer="msg.inputRequest.answer = $event"
                  @submit="submitInput(msg, $event)"
                />

                <!-- Clarify 主动追问表单 -->
                <div
                  v-if="msg.clarify"
                  class="clarify-card"
                  :class="{ 'is-danger': confirmationQuestion(msg)?.type === 'danger_confirm' }"
                >
                  <header class="clarify-head">
                    <el-icon class="clarify-icon">
                      <WarningFilled v-if="confirmationQuestion(msg)?.type === 'danger_confirm'" />
                      <CircleCheck v-else />
                    </el-icon>
                    <span>{{ confirmationQuestion(msg) ? '请确认本次操作' : '请补充以下信息,我再继续执行' }}</span>
                  </header>
                  <div v-if="msg.clarifyError" class="clarify-recovery" role="status">
                    <strong>{{ msg.clarifyError.expired ? '这次追问已失效' : '提交没有完成' }}</strong>
                    <span>{{ msg.clarifyError.message }}</span>
                    <small v-if="msg.clarifyError.nextAction">{{ msg.clarifyError.nextAction }}</small>
                    <small v-if="msg.clarifyError.requestId">请求编号：{{ msg.clarifyError.requestId }}</small>
                  </div>
                  <template v-if="!msg.clarifyError?.expired">
                    <div
                      v-for="q in msg.clarify.questions"
                      :key="q.key"
                      class="clarify-field"
                    >
                    <label class="clarify-label">
                      {{ q.label }}
                      <span v-if="q.hint" class="clarify-hint">{{ q.hint }}</span>
                    </label>
                    <el-input
                      v-if="q.type === 'text'"
                      v-model="clarifyAnswers[msg.clarify.clarify_id][q.key] as string"
                      size="small"
                    />
                    <el-input
                      v-else-if="q.type === 'textarea' || q.type === 'code'"
                      v-model="clarifyAnswers[msg.clarify.clarify_id][q.key] as string"
                      type="textarea"
                      :rows="4"
                      size="small"
                    />
                    <el-input-number
                      v-else-if="q.type === 'number'"
                      v-model="clarifyAnswers[msg.clarify.clarify_id][q.key] as number"
                      size="small"
                    />
                    <el-select
                      v-else-if="q.type === 'select'"
                      v-model="clarifyAnswers[msg.clarify.clarify_id][q.key]"
                      size="small"
                      popper-class="agent-clarify-popper"
                      style="width: 100%"
                    >
                      <el-option
                        v-for="opt in q.options ?? []"
                        :key="String(opt.value)"
                        :label="opt.label"
                        :value="opt.value"
                      />
                    </el-select>
                    <el-select
                      v-else-if="q.type === 'select_project'"
                      v-model="clarifyAnswers[msg.clarify.clarify_id][q.key]"
                      size="small"
                      filterable
                      remote
                      reserve-keyword
                      default-first-option
                      :remote-method="searchProjectOptions"
                      :loading="projectOptionsLoading"
                      popper-class="agent-clarify-popper"
                      placeholder="搜索并选择项目"
                      style="width: 100%"
                    >
                      <el-option
                        v-for="opt in clarifyProjectOptions(q)"
                        :key="String(opt.value)"
                        :label="opt.label"
                        :value="opt.value"
                      />
                    </el-select>
                    <el-input
                      v-if="q.type === 'select_project' && isCustomProjectSelected(msg.clarify.clarify_id, q.key)"
                      v-model="clarifyCustomProjectInputs[msg.clarify.clarify_id][q.key]"
                      class="clarify-custom-input"
                      size="small"
                      clearable
                      placeholder="输入项目名称或项目 ID"
                    />
                    <el-select
                      v-else-if="q.type === 'select_task'"
                      v-model="clarifyAnswers[msg.clarify.clarify_id][q.key]"
                      size="small"
                      filterable
                      allow-create
                      default-first-option
                      popper-class="agent-clarify-popper"
                      placeholder="选择或输入任务 ID"
                      style="width: 100%"
                    >
                      <el-option
                        v-for="opt in (q.options && q.options.length ? q.options : taskOptions)"
                        :key="String(opt.value)"
                        :label="opt.label"
                        :value="opt.value"
                      />
                    </el-select>
                    </div>
                  </template>
                  <footer class="clarify-foot">
                    <el-button
                      v-if="msg.clarifyError?.expired"
                      size="small"
                      type="primary"
                      @click="restartExpiredClarify(msg)"
                    >
                      重新提问
                    </el-button>
                    <template v-else-if="confirmationQuestion(msg)">
                      <el-button
                        size="small"
                        :disabled="loading"
                        @click="submitConfirmation(msg, '取消')"
                      >
                        取消
                      </el-button>
                      <el-button
                        size="small"
                        :type="confirmationQuestion(msg)?.type === 'danger_confirm' ? 'danger' : 'primary'"
                        :loading="loading"
                        @click="submitConfirmation(msg, '确认')"
                      >
                        {{ confirmationQuestion(msg)?.type === 'danger_confirm' ? '执行' : '批准' }}
                      </el-button>
                    </template>
                    <el-button
                      v-else
                      size="small"
                      type="primary"
                      :loading="loading"
                      @click="submitClarify(msg)"
                    >
                      提交并继续
                    </el-button>
                  </footer>
                </div>

                <div v-if="msg.time" class="msg-time">{{ msg.time }}</div>
              </div>
            </div>

            <AgentTeamTrace
              v-for="(team, index) in unanchoredAgentTeams"
              :key="`unanchored-team-${team.team_id}`"
              :team="team"
              :loading="agentTeamLoading"
              :error="index === 0 ? agentTeamError : ''"
              @open-detail="openTeamWindow"
              @retry-failed="retryTeamFailed"
            />

            <!-- 星图随消息流滚动，不再钉在消息区上方挤占对话；团队全部收口后隐藏，结果见消息内团队卡片。 -->
            <div
              v-if="showLiveGraph"
              class="live-team-graph-region"
              :class="{ 'is-collapsed': graphCollapsed }"
              role="region"
              aria-label="团队实时状态区域"
              tabindex="0"
            >
              <AgentTeamLiveGraph
                collapsible
                :collapsed="graphCollapsed"
                @toggle-collapse="toggleGraphCollapsed"
                :teams="liveGraphTeams"
                :forming="teamForming"
                :error="agentTeamError"
                @open-detail="openTeamWindow"
              />
            </div>

            <div v-if="thinkingCityActive" class="msg-row assistant">
              <div class="msg-avatar">
                <PrismMascot :size="26" :status="'running'" />
              </div>
              <div class="msg-bubble typing" :class="{ 'is-city-open': thinkingCityOpen }" :aria-label="showTyping ? '小菱正在思考' : '子 Agent 正在协作'">
                <PrismMascot :size="28" :status="mascotStatus" />
                <span class="typing-label">{{ showTyping ? '小菱正在想' : '子 Agent 正在协作' }}</span>
                <span class="typing-dot" />
                <span class="typing-dot" />
                <span class="typing-dot" />
                <button
                  class="thinking-city-toggle"
                  type="button"
                  :aria-expanded="thinkingCityOpen"
                  :title="thinkingCityOpen ? '收起思考城市' : '看看小菱的脑子里在想什么'"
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
          </div>

          <div class="chat-input-area">
            <div v-if="uploadStatusVisible" class="upload-status" role="status" aria-label="上传进度">
              <span class="upload-status-text" :title="uploadProgress.phase">{{ uploadProgress.phase }}</span>
              <progress
                class="upload-status-fluid"
                :value="uploadPercent" max="100" aria-label="上传进度"
              />
              <span class="upload-status-count">{{ uploadProgress.completed }}/{{ uploadProgress.total }} 个文件</span>
            </div>
            <p v-else class="chat-input-hint">可拖入代码或图片 · Shift+Enter 换行</p>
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
            <input
              ref="uploadInput"
              class="source-upload-input"
              type="file"
              multiple
              accept=".py,.js,.jsx,.ts,.tsx,.vue,.html,.css,.java,.go,.php,.rb,.c,.h,.cpp,.cc,.cs,.rs,.json,.yaml,.yml,.toml,.md,.txt,.png,.jpg,.jpeg,.gif,.webp,.bmp,.svg"
              aria-label="选择源码文件"
              @change="onFileInput"
            />
            <p
              v-if="runStatusSyncPending"
              class="stop-unconfirmed is-pending"
              role="status"
              aria-live="polite"
            >
              连接中断，正在核对服务端任务状态；确认前不会重复发起，也不会误报已停止。
            </p>
            <p
              v-else-if="cancelRequestUnconfirmed"
              class="stop-unconfirmed"
              role="status"
              aria-live="polite"
            >
              停止未确认，任务仍可能运行；可重试停止，团队回执不会自动触发新的模型运行。
            </p>
            <p
              v-else-if="cancelRequestPending"
              class="stop-unconfirmed is-pending"
              role="status"
              aria-live="polite"
            >
              正在等待服务端确认停止…
            </p>
            <div v-if="atMatches.length" class="slash-command-menu" role="listbox" aria-label="引用上下文">
              <button
                v-for="(item, idx) in atMatches"
                :key="item.tag"
                type="button"
                class="slash-command-item"
                :class="{ active: idx === atIndex }"
                role="option"
                :aria-selected="idx === atIndex"
                @mousedown.prevent="selectAtItem(item)"
              >
                <strong>{{ item.tag }}</strong>
                <span>{{ item.desc }}</span>
              </button>
            </div>
            <div v-if="slashMatches.length" class="slash-command-menu" role="listbox" aria-label="快捷指令">
              <button
                v-for="(item, idx) in slashMatches"
                :key="item.cmd"
                type="button"
                class="slash-command-item"
                :class="{ active: idx === slashIndex }"
                role="option"
                :aria-selected="idx === slashIndex"
                @mousedown.prevent="selectSlashItem(item)"
              >
                <strong>{{ item.cmd }}</strong>
                <span>{{ item.desc }}</span>
              </button>
            </div>
            <textarea
              ref="chatInputRef"
              v-model="inputText"
              class="chat-input"
              :placeholder="sessionRestoring ? '正在恢复 Agent 会话' : sessionBusy ? (isAgentResponseSessionWaiting(sessionRun?.status) ? '请先处理待办，或 + 新建对话' : '任务进行中，可 + 新建对话') : '输入问题，或输入 / 调用快捷指令（Enter 发送）'"
              rows="2"
              :disabled="loading || uploading || sessionRestoring || sessionBusy"
              @keydown="handleKeydown"
              @paste="onChatInputPaste"
            />
            <div class="chat-input-actions">
              <button
                class="upload-btn"
                type="button"
                :disabled="loading || uploading || sessionRestoring || sessionBusy"
                title="选择源码文件或图片附件"
                @click="uploadInput?.click()"
              >
                <el-icon aria-hidden="true"><Upload /></el-icon>
                选择源码
              </button>
              <button
                v-if="canStopResponse"
                class="stop-btn"
                type="button"
                :disabled="cancelRequestPending"
                :title="cancelRequestPending ? '正在等待服务端确认停止' : cancelRequestUnconfirmed ? '停止尚未确认，可重试' : '停止小菱本次回答'"
                @click="requestStopResponse"
              >
                <span class="stop-btn-icon" aria-hidden="true"></span>
                {{ cancelRequestPending ? '正在确认停止…' : cancelRequestUnconfirmed ? '重试停止' : '停止响应' }}
              </button>
              <button
                v-else
                class="send-btn"
                type="button"
                :disabled="!canSend"
                @click="sendMessage"
              >
                发送
              </button>
            </div>
          </div>
          <FloatingChatResizeHandles @resize-start="beginResize" @resize-keydown="resizeByKeyboard" />
        </div>
      </div>
    </Transition>
    <AgentTeamWindow
      ref="teamWindowRef"
      v-model:visible="teamWindowVisible"
      :team="teamWindowTeam"
      @refreshed="void refreshAgentTeam()"
      @ask-member="handleAskMember"
    />
    <TaskCancelConfirm :visible="cancelPromptVisible" @confirm="handleCancelConfirm" @dismiss="cancelPromptVisible = false" />
  </Teleport>
</template>

<style scoped>
.chat-overlay {
  position: fixed;
  right: 24px;
  bottom: 24px;
  z-index: var(--layer-assistant);
}

.chat-drawer {
  display: flex;
  flex-direction: column;
}

.chat-drawer.drag-over {
  border-color: var(--brand-500, #5b58e8);
  border-style: dashed;
  border-width: 2px;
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
}

.drop-mask-text {
  padding: 14px 22px;
  border-radius: 12px;
  background: var(--brand-50, #f5f6ff);
  border: 1.5px dashed var(--brand-400, #8f8cf0);
  color: var(--brand-600, #5b58e8);
  font-size: 14px;
  font-weight: 600;
}

.chat-fab {
  position: fixed; right: 24px; bottom: 24px; z-index: var(--layer-assistant);
  width: 60px; height: 60px; border: 0; border-radius: 50%;
  background: linear-gradient(145deg, #ffffff, #eef0fb);
  display: grid; place-items: center;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(91, 88, 232, 0.28), 0 2px 6px rgba(15, 18, 34, 0.1);
  transition: transform .16s ease, box-shadow .16s ease;
}
.chat-fab:hover { transform: scale(1.06) translateY(-2px); box-shadow: 0 12px 30px rgba(91, 88, 232, 0.36), 0 3px 8px rgba(15, 18, 34, 0.12); }
.chat-fab.is-busy::after {
  content: '';
  position: absolute;
  inset: -3px;
  border-radius: 50%;
  border: 2px solid transparent;
  border-top-color: var(--brand-500);
  border-right-color: var(--accent-400);
  animation: fab-spin 1.2s linear infinite;
}
@keyframes fab-spin { to { transform: rotate(360deg); } }

.mascot-badge {
  flex-shrink: 0;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: linear-gradient(145deg, #f2f3ff, #e4ecfb);
  box-shadow: inset 0 0 0 1px rgba(91, 88, 232, 0.16);
  overflow: hidden;
}

.chat-title-text {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.chat-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.chat-session-switch {
  align-self: flex-start;
}

.retry-run-btn {
  margin-left: 6px;
  padding: 1px 8px;
  border: 1px solid var(--color-border);
  border-radius: 999px;
  background: #fff;
  color: var(--color-primary);
  font-size: 11px;
  line-height: 18px;
  cursor: pointer;
}
.retry-run-btn:hover { border-color: var(--color-primary); background: #eef5ff; }
.run-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  font-weight: 500;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid transparent;
}
.run-badge i {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.run-idle { color: var(--gray-500); background: var(--gray-100); border-color: var(--gray-200, #e5e6eb); }
.run-thinking, .run-working { color: #2f7a3d; background: rgba(79, 184, 122, 0.12); border-color: rgba(79, 184, 122, 0.35); }
.run-thinking i, .run-working i { animation: run-blink 1s ease-in-out infinite; }
.run-waiting { color: #b68039; background: rgba(217, 168, 87, 0.16); border-color: rgba(217, 168, 87, 0.4); }
.run-waiting i { animation: run-blink 1s ease-in-out infinite; }
.sync-status { color: var(--color-text-secondary); font-size: 9.5px; white-space: nowrap; }
.sync-status.is-error { color: #c43d36; font-weight: 600; }
.sync-status.is-reconnect { color: #2e9e5b; font-weight: 600; }
@keyframes run-blink { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }

.chat-progress {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 20px;
  font-size: 11px;
  color: var(--color-text-secondary);
  background: linear-gradient(90deg, rgba(91, 88, 232, 0.06), rgba(61, 188, 217, 0.06));
  border-bottom: 1px solid var(--color-border-light);
  overflow: hidden;
}
.chat-progress-phrase {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chat-progress-count {
  flex: none;
  color: var(--brand-600);
  font-weight: 600;
  font-size: 10.5px;
  white-space: nowrap;
}
.chat-progress code {
  font-family: var(--font-mono, monospace);
  color: var(--brand-600);
  font-size: 10.5px;
  background: rgba(91, 88, 232, 0.1);
  padding: 0 5px;
  border-radius: 3px;
}

.chat-drawer.is-dragging { user-select: none; }
.chat-drawer.is-resizing { user-select: none; }
.chat-drawer > * { min-width: 0; }
.panel-drag-handle { display: grid; place-items: center; flex: 0 0 auto; width: 24px; height: 30px; margin-left: -8px; border: 0; border-radius: 6px; background: transparent; color: var(--color-text-placeholder, #8f959e); font-size: 18px; line-height: 1; cursor: grab; touch-action: none; }
.panel-drag-handle:hover { color: var(--primary-color, #5b58e8); background: rgba(91, 88, 232, .08); }
.chat-drawer.is-dragging .panel-drag-handle { cursor: grabbing; }
.chat-header {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--color-border-light);
  background: linear-gradient(135deg, rgba(91, 88, 232, 0.07), rgba(61, 188, 217, 0.06) 70%, transparent);
  flex-shrink: 0;
}
.chat-header-actions {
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
/* 运行中:头部底边泛起品牌色流动光线,一眼知道小菱在工作(尼尔森·状态可见) */
.chat-header::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: -1px;
  height: 2px;
  background: linear-gradient(90deg, transparent, var(--brand-400), var(--accent-400), transparent);
  background-size: 200% 100%;
  opacity: 0;
  transition: opacity 0.3s ease;
}
.chat-header.is-running::after {
  opacity: 1;
  animation: chat-header-flow 2.2s linear infinite;
}
@keyframes chat-header-flow {
  0% { background-position: 100% 0; }
  100% { background-position: -100% 0; }
}

.chat-title {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 15px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.title-icon {
  color: var(--brand-500);
  font-size: 18px;
}

.close-btn {
  flex: 0 0 40px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;
  font-size: 16px;
  transition: all var(--transition-fast);
}

.close-btn:hover {
  background: var(--gray-100);
  color: var(--color-text-primary);
}

.chat-body-region {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.live-team-graph-region {
  position: relative;
  flex: 0 0 auto;
  min-width: 0;
}

.live-team-graph-region.is-collapsed :deep(.agent-team-live) { padding-block: 4px; }



.live-team-graph-region :deep(.agent-team-live) {
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
}

.live-team-graph-region :deep(.live-heading),
.live-team-graph-region :deep(.live-team-heading) {
  gap: 4px 8px;
  font-size: 12px;
  overflow-wrap: anywhere;
}

.live-team-graph-region :deep(.live-heading > span) {
  font-size: 11px;
  overflow-wrap: anywhere;
}

.live-team-graph-region :deep(.live-controls) {
  flex-wrap: wrap;
  margin-left: 0;
}

.live-team-graph-region :deep(.live-team) { margin-top: 6px; }
.live-team-graph-region :deep(.live-map-scroll) { max-height: clamp(72px, 20cqh, 240px); }
.live-team-graph-region :deep(.live-work-list) { max-height: clamp(40px, 8cqh, 120px); }

.mascot-hero {
  flex: 0 0 auto;
  align-self: center;
  margin-top: 8px;
  pointer-events: none;
  opacity: 0.95;
  /* 吉祥物周围的光谱环境光晕,营造「AI 在场」的氛围 */
  filter: drop-shadow(0 8px 24px rgba(91, 88, 232, 0.22)) drop-shadow(0 2px 8px rgba(61, 188, 217, 0.14));
}

.quick-questions {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 6px;
  padding: 8px 12px;
}

.quick-question {
  border: 1px solid var(--brand-200);
  border-radius: 999px;
  /* 玻璃拟态白胶囊:半透渐变 + 内高光 */
  background: linear-gradient(135deg, rgba(255, 255, 255, 0.92), rgba(239, 238, 254, 0.78));
  color: var(--brand-700);
  font-size: var(--fs-xs);
  min-height: 36px;
  padding: 8px var(--sp-4);
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(91, 88, 232, 0.10), inset 0 1px 0 rgba(255, 255, 255, 0.7);
  transition: all var(--transition-fast);
  white-space: nowrap;
  /* 逐个错峰入场 */
  animation: quick-question-in 0.4s cubic-bezier(0.16, 0.84, 0.44, 1) backwards;
}
.quick-question:nth-child(2) { animation-delay: 60ms; }
.quick-question:nth-child(3) { animation-delay: 120ms; }

@keyframes quick-question-in {
  from { opacity: 0; transform: translateX(10px); }
  to   { opacity: 1; transform: translateX(0); }
}

.quick-question:hover {
  background: linear-gradient(135deg, #ffffff, var(--brand-100));
  border-color: var(--brand-300);
  transform: translateY(-1px);
  box-shadow: 0 4px 14px rgba(91, 88, 232, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.8);
}

@media (prefers-reduced-motion: reduce) {
  .quick-question { transition: none; animation: none; }
  .quick-question:hover { transform: none; }
  .msg-copy-btn { transition: none; }
  .typing-label { animation: none; }
  .typing-dot { animation: none; opacity: 1; transform: none; }
  .msg-bubble { animation: none; }
  .msg-row.assistant .msg-bubble { transition: none; }
  .msg-row.assistant .msg-bubble:hover { transform: none; }
  .chat-header.is-running::after { animation: none; opacity: 0.6; }
  .stop-btn { transition: none; }
  .run-thinking i, .run-working i, .run-waiting i { animation: none; opacity: 1; }
  .send-btn { transition: none; }
  .send-btn:hover:not(:disabled) { transform: none; }
  .chat-input { transition: none; }
}

.mascot-float-enter-active,
.mascot-float-leave-active { transition: opacity 0.35s ease, transform 0.35s ease; }
.mascot-float-enter-from,
.mascot-float-leave-to { opacity: 0; transform: translateY(10px) scale(0.9); }

.session-restoring-hint {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 16px 0;
  padding: 8px 12px;
  border: 1px dashed var(--brand-200);
  border-radius: 10px;
  background: var(--brand-50);
  color: var(--brand-700);
  font-size: 12px;
}
.session-restoring-spinner {
  flex: none;
  width: 13px;
  height: 13px;
  border: 2px solid var(--brand-200);
  border-top-color: var(--brand-500);
  border-radius: 50%;
  animation: session-restoring-spin 0.9s linear infinite;
}
@keyframes session-restoring-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) {
  .session-restoring-spinner { animation: none; }
}

.chat-body {
  flex: 1;
  /* 消息区保底高度：星图、进度、输入区都要先让位给对话内容。 */
  min-height: min(160px, 35cqh);
  min-width: 0;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  /* 极淡品牌氛围底:斜向紫青渐变 + 顶部光晕,替代纯白贯穿 */
  background:
    radial-gradient(circle at 85% 0%, rgba(142, 136, 245, 0.10), transparent 42%),
    radial-gradient(circle at 8% 100%, rgba(61, 188, 217, 0.07), transparent 46%),
    linear-gradient(180deg, #fbfbfe 0%, #f7f8fc 100%);
  /* 滚动内容在顶/底部轻微柔化(8px),不切文字与阴影 */
  -webkit-mask-image: linear-gradient(180deg, transparent 0, #000 8px, #000 calc(100% - 8px), transparent 100%);
  mask-image: linear-gradient(180deg, transparent 0, #000 8px, #000 calc(100% - 8px), transparent 100%);
}

.history-load-button {
  align-self: center;
  min-height: 36px;
  padding: 7px 16px;
  border: 1px solid var(--brand-200);
  border-radius: 999px;
  background: #fff;
  color: var(--brand-600);
  cursor: pointer;
}
.history-load-button:disabled { cursor: wait; opacity: 0.6; }

/* 恢复历史时整片渲染,跳过入场动画避免整屏闪烁 */
.chat-body.is-restoring .msg-bubble,
.msg-row.error .msg-bubble,
.msg-row.has-timeline .msg-bubble { animation: none; }

.msg-row {
  display: flex;
  gap: 10px;
  max-width: 100%;
}

.msg-row.user { flex-direction: row-reverse; }

.msg-avatar {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 600;
  flex-shrink: 0;
  overflow: hidden;
}

.msg-row.user .msg-avatar { background: var(--brand-500); color: #fff; }
.msg-row.assistant .msg-avatar {
  background: linear-gradient(145deg, #f2f3ff, #e4ecfb);
  box-shadow: inset 0 0 0 1px rgba(91, 88, 232, 0.16);
}

.msg-bubble {
  position: relative;
  max-width: calc(100% - 48px);
  padding: 10px 14px;
  border-radius: 12px;
  font-size: 13px;
  line-height: 1.6;
  animation: msg-bubble-in 0.24s ease-out;
}

@keyframes msg-bubble-in {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}

.msg-bubble.has-response-control { width: calc(100% - 48px); }

/* 用户气泡深底:时间戳用半透明白 */
.msg-row.user .msg-time { color: rgba(255, 255, 255, 0.75); }

/* hover 复制按钮:默认淡出,气泡悬停/键盘聚焦时可见 */
.msg-copy-btn {
  position: absolute;
  top: 4px;
  right: 4px;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 1px solid var(--color-border-light);
  border-radius: 6px;
  background: var(--color-bg-card);
  color: var(--color-text-secondary);
  font-size: 13px;
  cursor: pointer;
  opacity: 0;
  transition: opacity var(--transition-fast), color var(--transition-fast), border-color var(--transition-fast);
}

.msg-bubble:hover .msg-copy-btn,
.msg-copy-btn:focus-visible { opacity: 1; }
.msg-copy-btn:hover { color: var(--brand-600); border-color: var(--brand-300); }
.msg-copy-btn.is-copied { color: var(--color-success); border-color: var(--color-success); opacity: 1; }

/* 错误卡片:红色左边条,失败/取消留在消息流里 */
.msg-row.error .msg-avatar { background: var(--color-danger-light); box-shadow: inset 0 0 0 1px rgba(220, 73, 97, 0.25); }

.msg-error-card {
  padding: 2px 0 2px 10px;
  border-left: 3px solid var(--color-danger);
}

.msg-error-head {
  display: flex;
  align-items: center;
  gap: 5px;
  color: var(--color-danger);
  font-weight: 600;
  font-size: 12.5px;
}

.msg-error-text {
  margin: 5px 0 0;
  color: var(--color-text-regular);
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.msg-error-next,
.msg-error-request {
  margin: 4px 0 0;
  color: var(--color-text-secondary);
  font-size: 11.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.msg-error-actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;
}

.msg-error-btn {
  min-height: 28px;
  padding: 0 12px;
  border: 1px solid var(--color-border-base);
  border-radius: 6px;
  background: var(--color-bg-card);
  color: var(--color-text-regular);
  font-size: 12px;
  cursor: pointer;
  transition: all var(--transition-fast);
}

.msg-error-btn:hover:not(:disabled) { border-color: var(--brand-400); color: var(--brand-600); }
.msg-error-btn.is-retry { border-color: var(--brand-500); color: #fff; background: var(--brand-500); }
.msg-error-btn.is-retry:hover:not(:disabled) { border-color: var(--brand-600); background: var(--brand-600); color: #fff; }
.msg-error-btn:disabled { opacity: 0.5; cursor: not-allowed; }

.msg-row.user .msg-bubble {
  background: linear-gradient(135deg, var(--brand-500), var(--brand-600));
  border: 1px solid var(--brand-600);
  border-top-right-radius: 4px;
  color: #fff;
  box-shadow: 0 3px 10px rgba(91, 88, 232, 0.22);
}

.msg-row.assistant .msg-bubble {
  /* 极浅品牌渐变底 + 光谱发丝线,替代纯白平涂,与用户气泡的渐变质感呼应 */
  background: linear-gradient(160deg, #ffffff 0%, #f7f7ff 55%, #f2f6ff 100%);
  border: 1px solid var(--gray-200);
  border-top-left-radius: 4px;
  box-shadow: 0 2px 10px rgba(91, 88, 232, 0.06), 0 1px 3px rgba(15, 23, 42, 0.05);
  overflow: hidden;
  transition: box-shadow var(--transition-base), transform var(--transition-base);
}

/* 顶部光谱发丝线:贴合气泡顶边,overflow:hidden 裁出圆角,hover 时显色 */
.msg-row.assistant .msg-bubble::before {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: linear-gradient(90deg,
    var(--brand-400), var(--accent-400), var(--brand-300));
  opacity: 0.35;
  transition: opacity var(--transition-base);
  pointer-events: none;
}

.msg-row.assistant .msg-bubble:hover {
  box-shadow: 0 6px 18px rgba(91, 88, 232, 0.12), 0 2px 6px rgba(15, 23, 42, 0.06);
  transform: translateY(-1px);
}

.msg-row.assistant .msg-bubble:hover::before {
  opacity: 0.85;
}

.msg-content {
  white-space: pre-wrap;
  word-break: break-word;
}

.msg-content.markdown-body { white-space: normal; }
/* 小菱最终结论：首行状态加粗、左侧强调条，和执行过程明显区分。 */
.msg-content.markdown-body.is-conclusion {
  padding: 2px 0 2px 10px;
  border-left: 3px solid var(--brand-500, #5b58e8);
}
.msg-content.markdown-body.is-conclusion :deep(p:first-child) {
  font-weight: 600;
  color: var(--gray-900, #1d1f2c);
  margin-bottom: 4px;
}
.msg-content.markdown-body.is-conclusion :deep(ul) { margin: 4px 0 0; padding-left: 18px; }
.msg-content.markdown-body.is-conclusion :deep(li) { margin: 2px 0; }
.msg-content.markdown-body :deep(p)        { margin: 0; }
/* 表格在任何窗口宽度下都横向滚动，单元格不换成竖排。 */
.msg-content.markdown-body :deep(table) {
  display: block;
  width: max-content;
  min-width: 100%;
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  -webkit-overflow-scrolling: touch;
  border-collapse: collapse;
  margin: 6px 0;
  font-size: 12px;
}
.msg-content.markdown-body :deep(th),
.msg-content.markdown-body :deep(td) {
  padding: 4px 8px;
  border: 1px solid var(--gray-200, #e6e8ef);
  white-space: nowrap;
  text-align: left;
  vertical-align: top;
}
.msg-content.markdown-body :deep(th) { background: var(--gray-50, #f7f8fb); font-weight: 600; }
.msg-content.markdown-body :deep(pre) {
  background: #1e1e2e; color: #cdd6f4;
  border-radius: 6px; padding: 12px;
  overflow-x: auto; font-size: 12px; line-height: 1.5; margin: 8px 0;
}
.msg-content.markdown-body :deep(code) {
  font-family: 'JetBrains Mono', 'Fira Code', monospace; font-size: 12px;
}
.msg-content.markdown-body :deep(p code) {
  background: var(--gray-100); padding: 1px 5px;
  border-radius: 3px; color: var(--brand-600);
}
.msg-content.markdown-body :deep(ul) { list-style: none; padding-left: 0; margin: 0; }
.msg-content.markdown-body :deep(ol) { padding-left: 18px; margin: 4px 0; }
.msg-content.markdown-body :deep(li) { margin: 2px 0; }

/* 站内页面引导链接:渲染成品牌色导航样式,未授权目标已由守卫隐藏 */
.msg-content.markdown-body :deep(a) {
  color: var(--brand-600, #5b58e8);
  font-weight: 600;
  text-decoration: none;
  border-bottom: 1px dashed var(--brand-300, #b7bcf5);
  cursor: pointer;
}
.msg-content.markdown-body :deep(a:hover) {
  color: var(--brand-500, #5b58e8);
  border-bottom-style: solid;
}

.nav-directives {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.msg-time {
  font-size: 10px;
  color: var(--color-text-placeholder);
  margin-top: 4px;
  text-align: right;
}

.msg-bubble.typing {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 10px 16px 10px 12px;

  /* AI 思考球与文字行对齐 */
  .ai-orb {
    flex: none;
  }

  &.is-city-open {
    border-bottom-right-radius: 4px;
  }
}

/* 思考城市展开/收起按钮 */
.thinking-city-toggle {
  margin-left: 2px;
  border: none;
  background: transparent;
  color: var(--color-primary);
  font-size: 11px;
  cursor: pointer;
  padding: 2px 4px;
  border-radius: 4px;
  white-space: nowrap;
  transition: background 0.2s ease;

  &:hover {
    background: var(--el-color-primary-light-9);
  }
}

.thinking-city-wrap {
  margin: 2px 0 10px 34px; /* 与消息气泡左对齐(头像宽 26 + 间距) */
  max-width: 560px;
}

/* 展开/收起过渡 */
.thinking-city-enter-active,
.thinking-city-leave-active {
  transition: opacity 0.32s ease, transform 0.32s cubic-bezier(0.16, 0.84, 0.44, 1);
}

.thinking-city-enter-from,
.thinking-city-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.985);
}

@media (prefers-reduced-motion: reduce) {
  .thinking-city-enter-active,
  .thinking-city-leave-active {
    transition: none;
  }
  .thinking-city-toggle {
    transition: none;
  }
}

/* 「小菱正在想」标签:跟三点动画同色呼吸,状态拟人化 */
.typing-label {
  margin-right: 6px;
  color: var(--gray-500);
  font-size: 11.5px;
  animation: run-blink 1.6s ease-in-out infinite;
}

.typing-dot {
  width: 6px; height: 6px;
  border-radius: 50%;
  background: var(--color-text-placeholder);
  animation: typing 1.4s infinite;
}
.typing-dot:nth-child(2) { animation-delay: 0.2s; }
.typing-dot:nth-child(3) { animation-delay: 0.4s; }

@keyframes typing {
  0%, 60%, 100% { opacity: 0.3; transform: translateY(0); }
  30% { opacity: 1; transform: translateY(-4px); }
}

/* === StepStream === */
.step-stream {
  margin: -4px -6px 8px;
  padding: 8px 10px;
  background: #fff;
  border: 1px solid var(--color-border-light);
  border-radius: 8px;
  font-size: 12px;
}

/* v3.0 双层调度 step tree 样式 */
.plan-tree {
  margin: -4px -6px 8px;
  padding: 10px 12px;
  background: linear-gradient(135deg, rgba(91, 88, 232, 0.04), rgba(43, 191, 185, 0.04));
  border: 1px solid rgba(91, 88, 232, 0.18);
  border-radius: 8px;
  font-size: 12px;
}

.plan-summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--brand-600, #5B58E8);
  font-size: 12px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.plan-icon { font-size: 14px; color: var(--brand-500); }

.plan-total-ms {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--gray-500, #909399);
  font-weight: 400;
}

.plan-list {
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.plan-step {
  padding: 8px 10px;
  background: #fff;
  border: 1px solid var(--color-border-light, #EEF0F4);
  border-radius: 6px;
  border-left: 3px solid #2f9e44;

  &.plan-failed {
    border-left-color: #e5484d;
    background: rgba(229, 72, 77, 0.04);
  }
}

.plan-step-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
}

.plan-step-idx {
  font-weight: 600;
  color: var(--gray-500, #909399);
  font-size: 10.5px;
}

.plan-tool-label {
  font-weight: 600;
  color: var(--gray-800, #23283b);
  font-size: 12px;
}

.plan-tool {
  font-family: var(--font-mono, monospace);
  color: var(--brand-600, #5B58E8);
  font-size: 11px;
  background: rgba(91, 88, 232, 0.08);
  padding: 1px 6px;
  border-radius: 3px;
}

.plan-tech-details {
  margin-top: 6px;
  padding-top: 5px;
  border-top: 1px dashed var(--gray-200, #e5e7ef);
  font-size: 11px;

  > summary {
    cursor: pointer;
    color: var(--gray-500, #8a90a2);
    font-size: 10.5px;
    user-select: none;
  }
}

.plan-tech-body {
  margin-top: 4px;
  display: grid;
  gap: 4px;
}

.plan-tech-tool {
  margin: 0;
  color: var(--gray-600, #606266);
  font-size: 11px;
}

.plan-step-status {
  font-weight: 700;
  font-size: 12px;

  &.plan-ok { color: #2f9e44; }
  &.plan-bad { color: #e5484d; }
}

.plan-step-ms {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--gray-500, #909399);
  font-family: var(--font-mono, monospace);
}

.plan-reason {
  margin: 4px 0 0;
  font-size: 11.5px;
  color: var(--gray-600, #606266);
  line-height: 1.5;
}

.plan-args,
.plan-preview {
  margin-top: 4px;
  font-size: 11px;

  summary {
    cursor: pointer;
    color: var(--gray-500, #909399);
    font-size: 10.5px;
  }
}

.plan-json {
  margin: 4px 0 0;
  padding: 6px 8px;
  background: #f6f7f9;
  border-radius: 4px;
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
  color: var(--gray-700, #303133);
  overflow-x: auto;
  max-height: 120px;
  overflow-y: auto;
}

.plan-error {
  margin: 4px 0 0;
  font-size: 11px;
  color: #e5484d;
  word-break: break-all;
}

.step-summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--gray-700);
  margin-bottom: 4px;
  font-size: 12px;
}

.step-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.step-item {
  display: grid;
  grid-template-columns: 24px 1fr;
  align-items: center;
  gap: 8px;
}

.step-info { min-width: 0; }

.step-line {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
}

.step-agent {
  color: var(--gray-700);
  font-weight: 600;
}

.step-type {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--gray-100);
  color: var(--gray-600);
}

.step-time {
  margin-left: auto;
  color: var(--gray-400);
  font-size: 10px;
}

.step-msg {
  font-size: 11px;
  color: var(--gray-600);
  margin-top: 1px;
  line-height: 1.4;
}

.step-complete .step-type { background: rgba(79, 184, 122, 0.12); color: #4FB87A; }
.step-failed .step-type   { background: rgba(220, 73, 97, 0.12); color: #DC4961; }
.step-clarify .step-type  { background: rgba(217, 168, 87, 0.18); color: #B68039; }
.step-dispatch .step-type { background: rgba(91, 88, 232, 0.12); color: #5B58E8; }

/* === Clarify 表单 === */
.clarify-card {
  margin-top: 10px;
  border: 1px dashed #D9A857;
  background: #FFFBF0;
  border-radius: 8px;
  padding: 12px 14px;
}

.clarify-card.is-danger {
  border-style: solid;
  border-color: #D54941;
  background: #FFF6F5;
}

.clarify-card.is-danger .clarify-head {
  color: #B42318;
}

.clarify-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
  font-size: 13px;
  color: #8B6A2F;
  margin-bottom: 10px;
}

.clarify-icon {
  font-size: 14px;
}

.clarify-recovery {
  display: grid;
  gap: 4px;
  margin-bottom: 10px;
  padding: 9px 10px;
  border-left: 3px solid #D54941;
  background: #FFF6F5;
  color: #7A271A;
  font-size: 12px;
  line-height: 1.5;
}

.clarify-recovery small {
  color: var(--gray-600);
  overflow-wrap: anywhere;
}

.clarify-field {
  margin-bottom: 10px;
}

.clarify-label {
  display: block;
  font-size: 12px;
  color: var(--gray-700);
  margin-bottom: 4px;
}

.clarify-hint {
  display: inline-block;
  margin-left: 6px;
  font-size: 10.5px;
  color: var(--gray-500);
}

.clarify-custom-input {
  margin-top: 8px;
}

:global(.agent-clarify-popper) {
  /* 使用 Element Plus 全局递增层级，不能盖过后续确认窗。 */
}

.clarify-foot {
  display: flex;
  justify-content: flex-end;
  margin-top: 6px;
  gap: 8px;
}

.response-control-card {
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--color-border-light);
  border-radius: 8px;
  background: #fff;
}

.response-control-card.is-danger { border-color: #d54941; }
.response-control-head { display: flex; align-items: center; gap: 6px; font-weight: 600; }
.response-control-card p { margin: 7px 0; color: var(--gray-600); }
.response-tool-name { display: block; overflow-wrap: anywhere; color: var(--brand-600); }
.response-control-actions { display: flex; gap: 8px; margin-top: 10px; }
.response-control-actions button,
.response-answer-submit {
  min-width: 64px;
  min-height: 32px;
  padding: 0 12px;
  border-radius: 6px;
  cursor: pointer;
}
.response-approve,
.response-answer-submit { border: 1px solid var(--brand-500); color: #fff; background: var(--brand-500); }
.response-reject { border: 1px solid var(--color-border-light); color: var(--gray-700); background: #fff; }
.response-control-actions button:disabled,
.response-answer-submit:disabled { opacity: .5; cursor: not-allowed; }
.response-question { display: block; margin-bottom: 8px; color: var(--gray-700); font-weight: 600; }
.response-answer {
  width: 100%;
  resize: vertical;
  padding: 8px 10px;
  border: 1px solid var(--color-border-light);
  border-radius: 6px;
  font: inherit;
}
.response-answer-submit { margin-top: 8px; }
.response-control-result { margin-top: 9px; color: var(--gray-600); font-size: 12px; }

.chat-input-area {
  display: flex;
  min-width: 0;
  gap: 10px;
  padding: 12px 48px 12px 20px;
  border-top: 1px solid var(--color-border-light);
  flex-shrink: 0;
  flex-wrap: wrap;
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
  color: var(--brand-600, #5b58e8);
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

.chat-progress-fluid {
  flex: 1 1 72px;
  min-width: 48px;
  max-width: 160px;
}

.upload-status-count {
  flex: none;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--brand-600, #5b58e8);
  white-space: nowrap;
}

/* ── 多模态图片附件 ── */
.chat-image-feedback { font-size: 12px; margin: 6px 0; overflow-wrap: anywhere; }
.chat-image-feedback.is-error { color: var(--color-danger, #c43d36); }
.chat-image-feedback p { margin: 4px 0; }
.chat-image-tray {
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px;
}
.chat-image-chip {
  position: relative; width: 52px; height: 52px; border-radius: 10px; overflow: hidden;
  border: 1px solid var(--gray-200, #dcdfe6); background: #fff;
}
.chat-image-chip img { width: 100%; height: 100%; object-fit: cover; display: block; }
.chip-remove {
  position: absolute; top: 1px; right: 1px; width: 16px; height: 16px; border-radius: 50%;
  border: none; cursor: pointer; font-size: 11px; line-height: 1; color: #fff;
  background: rgba(23, 34, 62, .55);
}
.chip-remove:hover { background: rgba(220, 73, 97, .85); }
.tray-hint { font-size: 11px; color: var(--brand-500, #4078f4); }
.msg-images { display: flex; gap: 6px; flex-wrap: wrap; margin-bottom: 6px; }
.msg-images img {
  max-width: 180px; max-height: 140px; border-radius: 10px; object-fit: cover;
  border: 1px solid rgba(255, 255, 255, .5);
}

.chat-input-hint {
  width: 100%;
  margin: 0 0 2px;
  color: var(--color-text-placeholder);
  font-size: 10.5px;
  line-height: 1.4;
}

.chat-input {
  flex: 1;
  border: 1px solid var(--color-border-light);
  border-radius: 10px;
  padding: 10px 12px;
  font-size: 13px;
  line-height: 1.5;
  resize: none;
  outline: none;
  font-family: inherit;
  background: rgba(255, 255, 255, 0.85);
  transition: border-color var(--transition-fast), box-shadow var(--transition-fast), background var(--transition-fast);
}

/* focus 时品牌紫光晕,替代仅换边色 */
.chat-input:focus {
  border-color: var(--brand-400);
  background: #fff;
  box-shadow: 0 0 0 3px rgba(91, 88, 232, 0.12), 0 2px 8px rgba(91, 88, 232, 0.08);
}

.source-upload-input {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.chat-input-actions {
  display: flex;
  flex-direction: column;
  align-self: stretch;
  justify-content: flex-end;
  gap: 6px;
}

.upload-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 32px;
  padding: 6px 10px;
  border: 1px solid var(--color-border-light);
  border-radius: 6px;
  background: #fff;
  color: var(--color-text-secondary);
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.upload-btn:hover:not(:disabled) {
  border-color: var(--brand-400);
  color: var(--brand-600);
}

.upload-btn:disabled { opacity: 0.5; cursor: not-allowed; }

.send-btn {
  align-self: flex-end;
  min-height: 40px;
  padding: 8px 24px;
  border: none;
  border-radius: 10px;
  /* 品牌紫渐变 + 投影,替代纯平色 */
  background: linear-gradient(135deg, var(--brand-500), var(--brand-600));
  color: #fff;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  box-shadow: 0 3px 10px rgba(91, 88, 232, 0.28);
  transition: all var(--transition-fast);
  white-space: nowrap;
}

.send-btn:hover:not(:disabled) {
  background: linear-gradient(135deg, var(--brand-400), var(--brand-600));
  box-shadow: 0 6px 16px rgba(91, 88, 232, 0.38);
  transform: translateY(-1px);
}
.send-btn:active:not(:disabled) { transform: translateY(0) scale(0.98); }
.send-btn:disabled { opacity: 0.5; cursor: not-allowed; box-shadow: none; }

/* 停止响应:红色醒目,运行中替换发送按钮 */
.stop-btn {
  align-self: flex-end;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 40px;
  padding: 8px 18px;
  border: 1px solid var(--color-danger);
  border-radius: 8px;
  background: var(--color-danger);
  color: #fff;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all var(--transition-fast);
  white-space: nowrap;
}

.stop-btn:hover { background: var(--sev-severe); border-color: var(--sev-severe); }
.stop-btn:disabled { opacity: 0.65; cursor: wait; }

.stop-unconfirmed {
  width: 100%;
  align-self: stretch;
  margin: 0;
  color: var(--sev-severe);
  font-size: 12px;
  line-height: 1.5;
}

.stop-unconfirmed.is-pending { color: var(--text-secondary); }

.stop-btn-icon {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  background: #fff;
}

.drawer-enter-active,
.drawer-leave-active { transition: all 0.3s ease; }

.drawer-enter-active .chat-drawer,
.drawer-leave-active .chat-drawer { transition: transform 0.3s ease; }

.drawer-enter-from,
.drawer-leave-to { opacity: 0; }

.drawer-enter-from .chat-drawer,
.drawer-leave-to .chat-drawer { transform: translateY(8px) scale(.98); }

/* 放在本组件动效声明之后，避免较晚的基础规则重新启用呼吸或面板位移。 */
@media (prefers-reduced-motion: reduce) {
  .chat-fab, .chat-fab::after, .chat-overlay,
  .chat-drawer, .mascot-float-enter-active, .mascot-float-leave-active,
  .msg-bubble, .typing-label, .typing-dot { animation: none !important; transition: none !important; }
  .drawer-enter-active, .drawer-leave-active,
  .drawer-enter-active .chat-drawer, .drawer-leave-active .chat-drawer { transition: none; }
  .drawer-enter-from, .drawer-leave-to,
  .drawer-enter-from .chat-drawer, .drawer-leave-to .chat-drawer,
  .mascot-float-enter-from, .mascot-float-leave-to { transform: none; opacity: 1; }
  .chat-fab:hover { transform: none; }
}

@media (max-width: 520px) {
  .chat-overlay { right: 16px; bottom: 16px; }
  .chat-fab { right: 16px; bottom: 16px; }
  /* 触控适配:关键按钮加大到 40px,更好点 */
  .panel-drag-handle { display: none; }
  .panel-resize-handle { display: none; }
  .mascot-hero { display: none; }
  .quick-questions {
    position: static;
    flex: 0 0 auto;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 6px;
    padding: 8px 12px;
  }
  .quick-question {
    width: 100%;
    min-height: 40px;
    padding-inline: 10px;
    white-space: normal;
  }
  .quick-question:last-child:nth-child(odd) { grid-column: 1 / -1; }
  .chat-body { padding: 12px; gap: 12px; }
  .chat-input-area { padding: 12px; }
  .close-btn { width: 40px; height: 40px; }
  .msg-row.assistant .msg-bubble { padding-right: 48px; }
  .msg-copy-btn {
    top: 2px;
    right: 2px;
    width: 40px;
    height: 40px;
    opacity: 1;
  }
  .msg-error-btn,
  .response-control-actions button,
  .response-answer-submit { min-height: 40px; }
  .send-btn,
  .stop-btn { min-height: 40px; padding: 8px 22px; }
  .upload-btn { min-height: 40px; }
}

/* 手机横屏/低高度窗口:隐藏装饰，把快捷操作放回文档流并保留完整输入区。 */
@media (max-height: 520px) and (min-width: 521px) {
  .chat-overlay,
  .chat-fab { right: 12px; bottom: 12px; }
  .panel-drag-handle { display: none; }
  .panel-resize-handle { display: none; }
  .mascot-hero { display: none; }
  .quick-questions {
    position: static;
    flex: 0 0 auto;
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
    padding: 8px 12px;
  }
  .quick-question {
    width: 100%;
    min-height: 40px;
    padding-inline: 8px;
    white-space: normal;
  }
  .close-btn,
  .msg-copy-btn { width: 40px; height: 40px; }
  .msg-copy-btn { opacity: 1; }
  .msg-row.assistant .msg-bubble { padding-right: 48px; }
  .msg-error-btn,
  .response-control-actions button,
  .response-answer-submit,
  .send-btn,
  .stop-btn,
  .upload-btn { min-height: 40px; }
}
.chat-input-area { position: relative; }
.slash-command-menu {
  position: absolute;
  bottom: 100%;
  left: 12px;
  right: 12px;
  margin-bottom: 6px;
  padding: 6px;
  border-radius: 10px;
  background: var(--el-bg-color-overlay, #fff);
  border: 1px solid var(--el-border-color);
  box-shadow: var(--shadow-3);
  display: grid;
  gap: 2px;
  z-index: 20;
}
.slash-command-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  border-radius: 7px;
  border: 0;
  background: transparent;
  text-align: left;
  font-size: 12.5px;
  color: var(--el-text-color-primary);
  cursor: pointer;
}
.slash-command-item.active,
.slash-command-item:hover {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}
.slash-command-item span { font-size: 12px; color: var(--el-text-color-secondary); }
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
:global(html.dark) :is(.chat-panel, .chat-drawer, .chat-composer, .chat-input-box, .quick-chip, .slash-command-menu, .butler-prefs-popover, .butler-escalations-popover, .butler-esc-item, .butler-denial-card) {
  background: var(--color-bg-card);
  border-color: var(--color-border-light);
  color: var(--color-text-primary);
}
:global(html.dark) .chat-composer textarea {
  background: var(--gray-50);
  color: var(--color-text-primary);
}
</style>

<style scoped src="./floatingChat.css"></style>
