<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  connectCouncilStream,
  decideCouncilApproval,
  executeDynamicOps,
  fetchCouncilOverview,
  fetchOpsExecutionStatus,
  nudgePendingApprovals,
  postCouncilHeartbeat,
  requestDynamicOps,
  resolvePermissionEscalation,
  sendCouncilMessage,
  type CouncilApprovalItem,
  type CouncilMessage,
  type CouncilOverview,
  type CouncilParticipant,
  type OpsCapability,
} from '@/api/butlerCouncil'

const DRAFT_STORAGE_KEY = 'prism.council.draft'
const KIND_META: Record<string, { label: string; tagType: 'info' | 'warning' | 'success' | 'danger' | 'primary' }> = {
  chat: { label: '协同对话', tagType: 'info' },
  approval_remind: { label: '审批催办', tagType: 'warning' },
  approval_created: { label: '新待审', tagType: 'primary' },
  approval_decided: { label: '已批复', tagType: 'success' },
  auto_approved: { label: '超管自动通过', tagType: 'success' },
  ops_notice: { label: '运维回执', tagType: 'info' },
}
const RISK_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 }

const route = useRoute()
const router = useRouter()
const loading = ref(true)
const refreshing = ref(false)
const noAccess = ref(false)
const errorText = ref('')
const overview = ref<CouncilOverview | null>(null)
const draftMessage = ref('')
const selectedMentions = ref<string[]>([])
const targetEnterpriseId = ref<number | undefined>(undefined)
const sending = ref(false)
const nudging = ref(false)
const decidingId = ref<number | null>(null)
const resolvingEscalationId = ref<number | null>(null)
const executingAction = ref('')
const opsOutput = ref('')
const lastSyncLabel = ref('')
const autoSync = ref(true)

const msgCategory = ref<'all' | 'pending_tickets' | 'approvals' | 'ops' | 'chat'>('all')
const channelFilter = ref<string>('all')
const msgSearch = ref('')
const opsCategory = ref<'all' | 'health' | 'audit' | 'maintenance' | 'recovery'>('all')
const opsSearch = ref('')
const opsCardRef = ref<HTMLElement | null>(null)
const mobileTab = ref<'chat' | 'approvals' | 'ops'>('chat')

const feedRef = ref<HTMLElement | null>(null)
const isNearBottom = ref(true)
const unreadCount = ref(0)
let prevLatestMsgId = 0

// Structured ops parameter modal state
const paramModalVisible = ref(false)
const paramDialogMode = ref<'execute' | 'request'>('execute')
const pendingOpsCap = ref<OpsCapability | null>(null)
const opsParamForm = ref<Record<string, string | number | undefined>>({})
const opsRequestReason = ref('')
const sseConnected = ref(false)
const onlineCount = computed(() => (overview.value?.participants || []).filter((p) => p.online).length)

let pollTimer: number | undefined
let heartbeatTimer: number | undefined
let asyncPollTimer: number | undefined
let stopStream: (() => void) | undefined

try {
  draftMessage.value = window.sessionStorage.getItem(DRAFT_STORAGE_KEY) || ''
} catch { /* ignore storage unavailable */ }

watch(draftMessage, (val) => {
  try {
    if (val) window.sessionStorage.setItem(DRAFT_STORAGE_KEY, val)
    else window.sessionStorage.removeItem(DRAFT_STORAGE_KEY)
  } catch { /* ignore */ }
})

const canDynamicOps = computed(() => Boolean(overview.value?.ops_summary?.available))
const canExecuteOps = computed(() => Boolean(overview.value?.ops_summary?.can_execute_ops))

const sortedPendingApprovals = computed<CouncilApprovalItem[]>(() => {
  const list = [...(overview.value?.pending_approvals || [])]
  return list.sort((a, b) => {
    const ra = RISK_ORDER[String(a.risk_level || '').toLowerCase()] ?? 9
    const rb = RISK_ORDER[String(b.risk_level || '').toLowerCase()] ?? 9
    return ra - rb
  })
})

function isPendingTicketMessage(msg: CouncilMessage): boolean {
  return Boolean(getPendingOpsRequest(msg)) || getPermissionEscalation(msg)?.status === 'pending'
}

const pendingTicketCount = computed<number>(() => {
  return (overview.value?.messages || []).filter(isPendingTicketMessage).length
})

const filteredMessages = computed<CouncilMessage[]>(() => {
  const raw = overview.value?.messages || []
  const kw = msgSearch.value.trim().toLowerCase()
  return raw.filter((m) => {
    if (msgCategory.value === 'pending_tickets' && !isPendingTicketMessage(m)) return false
    if (msgCategory.value === 'approvals' && !['approval_remind', 'approval_created', 'approval_decided', 'auto_approved'].includes(m.message_kind)) {
      return false
    }
    if (msgCategory.value === 'ops' && m.message_kind !== 'ops_notice') return false
    if (msgCategory.value === 'chat' && m.message_kind !== 'chat') return false
    if (!kw) return true
    return m.content.toLowerCase().includes(kw) || m.sender_butler_name.toLowerCase().includes(kw)
  })
})

const filteredOpsCapabilities = computed<OpsCapability[]>(() => {
  const list = overview.value?.ops_summary?.capabilities || []
  const byCat = opsCategory.value === 'all' ? list : list.filter((c) => c.category === opsCategory.value)
  const kw = opsSearch.value.trim().toLowerCase()
  if (!kw) return byCat
  return byCat.filter((c) =>
    `${c.label || ''} ${c.action || ''} ${c.description || ''}`.toLowerCase().includes(kw),
  )
})

const topologyNodes = computed(() => {
  const list = (overview.value?.participants || []).slice(0, 10)
  const count = Math.max(1, list.length)
  const cx = 300
  const cy = 110
  return list.map((node, idx) => {
    const angle = (idx / count) * Math.PI * 2 - Math.PI / 2
    const x = Math.round(cx + Math.cos(angle) * 208)
    const y = Math.round(cy + Math.sin(angle) * 74)
    const ctrlX = Math.round((cx + x) / 2)
    const ctrlY = Math.round((cy + y) / 2 - 14)
    return {
      ...node,
      x,
      y,
      path: `M ${cx} ${cy} Q ${ctrlX} ${ctrlY} ${x} ${y}`,
      radius: node.role_kind === 'super_admin' ? 18 : 14,
      color: node.role_kind === 'super_admin'
        ? '#2563eb'
        : node.role_kind === 'platform_admin'
          ? '#0ea5e9'
          : '#10b981',
    }
  })
})

function kindBadge(kind: string): { label: string; tagType: 'info' | 'warning' | 'success' | 'danger' | 'primary' } {
  return KIND_META[kind] || { label: kind, tagType: 'info' }
}

function formatClock(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function toggleMention(node: CouncilParticipant): void {
  const idx = selectedMentions.value.indexOf(node.butler_key)
  const tag = `@${node.owner_name}`
  if (idx >= 0) {
    selectedMentions.value.splice(idx, 1)
    draftMessage.value = draftMessage.value.replace(tag, '').replace(/\s{2,}/g, ' ').trimStart()
  } else {
    selectedMentions.value.push(node.butler_key)
    if (!draftMessage.value.includes(tag)) {
      draftMessage.value = `${draftMessage.value}${draftMessage.value && !draftMessage.value.endsWith(' ') ? ' ' : ''}${tag} `
    }
  }
}

function clearMentions(): void {
  const keys = new Set(selectedMentions.value)
  for (const node of overview.value?.participants || []) {
    if (keys.has(node.butler_key)) {
      draftMessage.value = draftMessage.value.replace(`@${node.owner_name}`, '')
    }
  }
  draftMessage.value = draftMessage.value.replace(/\s{2,}/g, ' ').trimStart()
  selectedMentions.value = []
}

function mentionMessageSender(msg: CouncilMessage): void {
  const participants = overview.value?.participants || []
  const match = participants.find(
    (p) => p.butler_key === msg.sender_butler_key || p.butler_name === msg.sender_butler_name,
  )
  if (match) {
    if (!selectedMentions.value.includes(match.butler_key)) {
      toggleMention(match)
    }
    return
  }
  const tag = `@${msg.sender_butler_name}`
  if (!draftMessage.value.includes(tag)) {
    draftMessage.value = `${draftMessage.value}${draftMessage.value && !draftMessage.value.endsWith(' ') ? ' ' : ''}${tag} `
  }
}

function onFeedScroll(): void {
  const el = feedRef.value
  if (!el) return
  isNearBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight <= 80
  if (isNearBottom.value) unreadCount.value = 0
}

function scrollFeedToBottom(smooth = true): void {
  const el = feedRef.value
  if (!el) return
  unreadCount.value = 0
  el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
}

async function loadOverview(silent = false): Promise<void> {
  if (!overview.value) loading.value = true
  else if (!silent) refreshing.value = true
  if (!silent) errorText.value = ''
  try {
    const activeChannel = channelFilter.value !== 'all' ? channelFilter.value : undefined
    const data = await fetchCouncilOverview(100, undefined, activeChannel)
    noAccess.value = false
    overview.value = data
    if (activeChannel?.startsWith('enterprise:')) {
      const parsedEnt = Number(activeChannel.split(':')[1])
      if (Number.isInteger(parsedEnt) && parsedEnt > 0) targetEnterpriseId.value = parsedEnt
    } else if (activeChannel === 'platform') {
      targetEnterpriseId.value = undefined
    } else if (!targetEnterpriseId.value && data.me?.enterprises?.length) {
      targetEnterpriseId.value = data.me.enterprises[0].id
    }
    const now = new Date()
    lastSyncLabel.value = now.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

    const newestId = data.latest_message_id ?? (data.messages?.length ? data.messages[data.messages.length - 1].id : 0)
    const added = prevLatestMsgId > 0 && newestId > prevLatestMsgId
      ? data.messages.filter((m) => m.id > prevLatestMsgId).length
      : 0
    await nextTick()
    if (prevLatestMsgId === 0 || isNearBottom.value) {
      scrollFeedToBottom(false)
    } else if (added > 0) {
      unreadCount.value += added
    }
    prevLatestMsgId = Math.max(prevLatestMsgId, newestId)
  } catch (err: unknown) {
    const code = typeof err === 'object' && err !== null && 'code' in err ? Number((err as { code?: unknown }).code) : 0
    if (code === 40300) {
      noAccess.value = true
      overview.value = null
      errorText.value = ''
    } else if (!silent) {
      const msg = err instanceof Error
        ? err.message
        : (typeof err === 'object' && err !== null && 'message' in err ? String((err as { message?: unknown }).message) : '加载小菱协同群失败，请检查网络连接后重试')
      errorText.value = msg
    }
  } finally {
    loading.value = false
    refreshing.value = false
  }
}

async function handleSend(): Promise<void> {
  const text = draftMessage.value.trim()
  if (!text || sending.value) return
  sending.value = true
  try {
    await sendCouncilMessage({
      content: text,
      mentions: [...selectedMentions.value],
      ...(targetEnterpriseId.value ? { enterprise_id: targetEnterpriseId.value } : {}),
    })
    draftMessage.value = ''
    selectedMentions.value = []
    await loadOverview(true)
    await nextTick()
    scrollFeedToBottom(true)
  } catch (err: unknown) {
    const msg = typeof err === 'object' && err !== null && 'message' in err ? String((err as { message?: unknown }).message) : '发送消息失败'
    ElMessage.error(msg)
  } finally {
    sending.value = false
  }
}

async function handleNudge(): Promise<void> {
  if (nudging.value) return
  nudging.value = true
  try {
    const res = await nudgePendingApprovals()
    ElMessage.success(
      res.pending_count > 0
        ? `已在协同群发出催办提醒（当前 ${res.pending_count} 项待审批）`
        : '已确认当前暂无待审批事项，并同步状态至协同群',
    )
    await loadOverview(true)
    await nextTick()
    scrollFeedToBottom(true)
  } catch (err: unknown) {
    const msg = typeof err === 'object' && err !== null && 'message' in err ? String((err as { message?: unknown }).message) : '催办失败'
    ElMessage.error(msg)
  } finally {
    nudging.value = false
  }
}

function selectChannel(key: string): void {
  if (channelFilter.value === key) return
  channelFilter.value = key
  prevLatestMsgId = 0
  unreadCount.value = 0
  void loadOverview(false)
}

async function handleDecide(item: CouncilApprovalItem, approve: boolean): Promise<void> {
  if (decidingId.value !== null) return
  let note = approve ? '协同群批复通过' : '协同群驳回'
  if (!approve) {
    try {
      const promptRes = await ElMessageBox.prompt('请输入驳回原因（可选，将同步至群回执与审计）', '驳回审批', {
        confirmButtonText: '确认驳回',
        cancelButtonText: '取消',
        inputValue: '存在安全或合规风险，暂不予放行',
      })
      note = (promptRes.value || '').trim() || note
    } catch {
      return
    }
  }
  decidingId.value = item.id
  try {
    await decideCouncilApproval(item.id, {
      approve,
      note,
      approval_domain: item.approval_domain,
      enterprise_id: item.enterprise_id ?? undefined,
    })
    ElMessage.success(approve ? '已批复通过并记录群回执' : '已驳回申请并记录群回执')
    await loadOverview(true)
  } catch (err: unknown) {
    const msg = typeof err === 'object' && err !== null && 'message' in err ? String((err as { message?: unknown }).message) : '批复操作失败'
    ElMessage.error(msg)
  } finally {
    decidingId.value = null
  }
}

function isParamRequired(cap: OpsCapability | null | undefined, key: string): boolean {
  if (!cap) return false
  if (cap.required_params?.includes(key)) return true
  return Boolean(cap.param_schema?.required?.includes(key))
}

function paramSchemaProp(cap: OpsCapability | null | undefined, key: string) {
  return cap?.param_schema?.properties?.[key] || {}
}

function triggerOpsCapability(cap: OpsCapability, mode: 'execute' | 'request' = 'execute'): void {
  const keys = cap.param_keys || []
  if (keys.length > 0 || mode === 'request') {
    paramDialogMode.value = mode
    pendingOpsCap.value = cap
    opsRequestReason.value = ''
    const init: Record<string, string | number | undefined> = {}
    keys.forEach((k) => {
      const prop = paramSchemaProp(cap, k)
      init[k] = prop.type === 'integer' ? undefined : ''
    })
    opsParamForm.value = init
    paramModalVisible.value = true
    return
  }
  void confirmAndExecuteOps(cap, {})
}

function collectTypedParams(cap: OpsCapability, params: Record<string, unknown>): Record<string, string | number> | null {
  const missing = (cap.param_keys || []).filter((k) => {
    if (!isParamRequired(cap, k)) return false
    const raw = params[k]
    return raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim())
  })
  if (missing.length > 0) {
    ElMessage.warning(`请先填写必填参数：${missing.join('、')}`)
    return null
  }
  const cleaned: Record<string, string | number> = {}
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue
    const prop = paramSchemaProp(cap, k)
    if (prop.type === 'integer') {
      const n = typeof v === 'number' ? v : Number(String(v).trim())
      if (!Number.isInteger(n)) {
        ElMessage.warning(`参数 ${k} 必须是整数`)
        return null
      }
      cleaned[k] = n
    } else {
      const s = String(v).trim()
      if (s) cleaned[k] = s
    }
  }
  return cleaned
}

function startAsyncOpsPolling(requestId: string, label: string): void {
  if (asyncPollTimer !== undefined) window.clearInterval(asyncPollTimer)
  let attempts = 0
  asyncPollTimer = window.setInterval(async () => {
    attempts += 1
    if (attempts > 45) {
      if (asyncPollTimer !== undefined) window.clearInterval(asyncPollTimer)
      asyncPollTimer = undefined
      return
    }
    try {
      const detail = await fetchOpsExecutionStatus(requestId)
      opsOutput.value = JSON.stringify(detail, null, 2)
      if (detail.status && detail.status !== 'running') {
        if (asyncPollTimer !== undefined) window.clearInterval(asyncPollTimer)
        asyncPollTimer = undefined
        ElMessage[detail.status === 'success' ? 'success' : 'warning'](
          `异步运维「${label}」已结束（${detail.status}）`,
        )
        void loadOverview(true)
      }
    } catch {
      // record may still be initializing
    }
  }, 4000)
}

async function confirmAndExecuteOps(
  cap: OpsCapability,
  params: Record<string, unknown>,
  requestMessageId?: number,
): Promise<void> {
  const cleaned = collectTypedParams(cap, params)
  if (cleaned === null) return

  if (paramDialogMode.value === 'request') {
    executingAction.value = cap.action
    try {
      await requestDynamicOps({
        action: cap.action,
        params: cleaned,
        reason: opsRequestReason.value.trim(),
      })
      paramModalVisible.value = false
      ElMessage.success(`已向最高管理员提交「${cap.label || cap.action}」运维申请`)
      await loadOverview(true)
    } catch (err: unknown) {
      const msg = typeof err === 'object' && err !== null && 'message' in err ? String((err as { message?: unknown }).message) : '运维申请提交失败'
      ElMessage.error(msg)
    } finally {
      executingAction.value = ''
    }
    return
  }

  if (cap.risk_level === 'critical') {
    try {
      await ElMessageBox.prompt(
        `「${cap.label || cap.action}」属于极高风险不可逆变更，请输入动作编码 \`${cap.action}\` 以确认执行：`,
        '高危运维双重确认',
        {
          confirmButtonText: '确认执行',
          cancelButtonText: '取消',
          inputPlaceholder: cap.action,
          inputValidator: (val) => (String(val || '').trim() === cap.action ? true : `请准确输入 ${cap.action}`),
        },
      )
    } catch {
      return
    }
  } else if (!cap.read_only) {
    try {
      await ElMessageBox.confirm(
        `即将在宿主机白名单执行「${cap.label || cap.action}」，结果会自动广播到小菱协同群。确认执行？`,
        '确认动态运维变更',
        { type: 'warning', confirmButtonText: '确认执行', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
  }
  executingAction.value = cap.action
  try {
    const res = await executeDynamicOps({
      action: cap.action,
      params: cleaned,
      ...(requestMessageId ? { request_message_id: requestMessageId } : {}),
    })
    opsOutput.value = JSON.stringify(res, null, 2)
    paramModalVisible.value = false
    if (res.async_mode && res.request_id) {
      ElMessage.info(res.message || `运维动作「${cap.label || cap.action}」已进入后台异步执行`)
      startAsyncOpsPolling(res.request_id, cap.label || cap.action)
    } else {
      ElMessage.success(`运维动作「${cap.label || cap.action}」执行完成`)
    }
    await loadOverview(true)
  } catch (err: unknown) {
    const msg = typeof err === 'object' && err !== null && 'message' in err ? String((err as { message?: unknown }).message) : '动态运维执行失败'
    ElMessage.error(msg)
  } finally {
    executingAction.value = ''
  }
}

function getPendingOpsRequest(msg: CouncilMessage): { action: string; params: Record<string, unknown>; label?: string; status?: string } | null {
  const raw = msg.meta?.ops_request
  if (!raw || typeof raw !== 'object') return null
  const req = raw as Record<string, unknown>
  if (req.status !== 'pending' || typeof req.action !== 'string') return null
  return {
    action: req.action,
    params: (req.params && typeof req.params === 'object' ? req.params : {}) as Record<string, unknown>,
    label: typeof req.label === 'string' ? req.label : req.action,
    status: String(req.status),
  }
}

async function approveOpsRequestMsg(msg: CouncilMessage): Promise<void> {
  const req = getPendingOpsRequest(msg)
  if (!req) return
  const matched = (overview.value?.ops_summary?.capabilities || []).find((c) => c.action === req.action)
  const cap: OpsCapability = matched || {
    action: req.action,
    label: req.label || req.action,
    risk_level: 'high',
    read_only: false,
    auto_allowed: false,
    super_admin_only: true,
    param_keys: Object.keys(req.params || {}),
  }
  paramDialogMode.value = 'execute'
  await confirmAndExecuteOps(cap, req.params || {}, msg.id)
}

function getPermissionEscalation(msg: CouncilMessage): {
  permission: string
  status: string
  note?: string
  resolvedBy?: string
} | null {
  const m = msg.meta
  if (!m || typeof m !== 'object' || m.type !== 'permission_escalation') return null
  return {
    permission: String(m.permission || ''),
    status: String(m.status || 'pending'),
    note: typeof m.resolution_note === 'string' ? m.resolution_note : '',
    resolvedBy: typeof m.resolved_by_name === 'string' ? m.resolved_by_name : '',
  }
}

function canResolveEscalation(msg: CouncilMessage): boolean {
  const esc = getPermissionEscalation(msg)
  const me = overview.value?.me
  if (!esc || esc.status !== 'pending' || !me) return false
  if (esc.permission.startsWith('server_ops')) return me.role_kind === 'super_admin'
  return me.role_kind === 'super_admin' || me.role_kind === 'platform_admin' || me.role_kind === 'enterprise_admin'
}

async function handleResolveEscalation(msg: CouncilMessage, resolution: 'resolved' | 'rejected'): Promise<void> {
  const esc = getPermissionEscalation(msg)
  if (!esc) return
  let note = ''
  if (resolution === 'rejected') {
    try {
      const promptRes = await ElMessageBox.prompt('可填写暂不放行的说明或替代指引（可选）：', '暂不放行该协助请求', {
        confirmButtonText: '确认提交',
        cancelButtonText: '取消',
        inputPlaceholder: '例如：请先完成安全评审或由项目负责人补充审批单',
      })
      note = String(promptRes.value || '').trim()
    } catch {
      return
    }
  }
  resolvingEscalationId.value = msg.id
  try {
    await resolvePermissionEscalation(msg.id, { resolution, note })
    ElMessage.success(resolution === 'resolved' ? '已标记为已协助处理并回告协同群' : '已标记为暂不放行并发送说明')
    await loadOverview(true)
  } catch (err: unknown) {
    const msgText = typeof err === 'object' && err !== null && 'message' in err ? String((err as { message?: unknown }).message) : '工单处置失败'
    ElMessage.error(msgText)
  } finally {
    resolvingEscalationId.value = null
  }
}

async function copyOpsOutput(): Promise<void> {
  if (!opsOutput.value) return
  try {
    await navigator.clipboard.writeText(opsOutput.value)
    ElMessage.success('已复制运维回执输出')
  } catch {
    ElMessage.warning('剪贴板不可用，请手动复制')
  }
}

function canDecideItem(item: CouncilApprovalItem): boolean {
  if (typeof item.can_decide === 'boolean') return item.can_decide
  const me = overview.value?.me
  if (!me) return false
  if (me.role_kind === 'super_admin') return true
  return me.role_kind === 'platform_admin' && !item.requires_super_admin
}

function ensureRealtimeStream(): void {
  stopStream?.()
  stopStream = undefined
  if (!autoSync.value || noAccess.value) {
    sseConnected.value = false
    return
  }
  stopStream = connectCouncilStream({
    onUpdate: (payload) => {
      if (document.visibilityState !== 'visible') return
      const incomingMsg = (payload?.message && typeof payload.message === 'object')
        ? (payload.message as CouncilMessage)
        : null
      const kind = String(payload?.message_kind || incomingMsg?.message_kind || '')
      const entId = incomingMsg?.enterprise_id ?? payload?.enterprise_id ?? null
      const matchesChannel = channelFilter.value === 'all'
        || (channelFilter.value === 'platform' && entId === null)
        || (channelFilter.value.startsWith('enterprise:') && Number(channelFilter.value.split(':')[1]) === Number(entId))

      if (overview.value && incomingMsg && matchesChannel && kind === 'chat') {
        const list = overview.value.messages
        const idx = list.findIndex((m) => m.id === incomingMsg.id)
        if (idx >= 0) list[idx] = incomingMsg
        else list.push(incomingMsg)
        prevLatestMsgId = Math.max(prevLatestMsgId, incomingMsg.id)
        if (isNearBottom.value) {
          void nextTick().then(() => scrollFeedToBottom(true))
        } else if (idx < 0) {
          unreadCount.value += 1
        }
        return
      }
      void loadOverview(true)
    },
    onStateChange: (connected) => {
      sseConnected.value = connected
    },
  })
}

watch(autoSync, (enabled) => {
  if (enabled) ensureRealtimeStream()
  else {
    stopStream?.()
    stopStream = undefined
    sseConnected.value = false
  }
})

function handleReconnect(): void {
  void loadOverview(true)
  ensureRealtimeStream()
}

onMounted(() => {
  if (route.query.tab === 'ops') {
    mobileTab.value = 'ops'
  }
  void loadOverview(false).then(async () => {
    if (!noAccess.value && autoSync.value) ensureRealtimeStream()
    if (route.query.tab === 'ops') {
      await nextTick()
      opsCardRef.value?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
    }
  })
  window.addEventListener('prism:network-reconnected', handleReconnect)
  pollTimer = window.setInterval(() => {
    if (autoSync.value && !noAccess.value && document.visibilityState === 'visible') {
      if (!sseConnected.value) void loadOverview(true)
    }
  }, 25_000)
  heartbeatTimer = window.setInterval(() => {
    if (!noAccess.value && document.visibilityState === 'visible') {
      void postCouncilHeartbeat().catch(() => {})
    }
  }, 60_000)
})

onBeforeUnmount(() => {
  window.removeEventListener('prism:network-reconnected', handleReconnect)
  stopStream?.()
  if (pollTimer !== undefined) window.clearInterval(pollTimer)
  if (heartbeatTimer !== undefined) window.clearInterval(heartbeatTimer)
  if (asyncPollTimer !== undefined) window.clearInterval(asyncPollTimer)
})
</script>

<template>
  <div class="council-page">
    <header class="council-hero">
      <div>
        <h1>小菱多方协同群与动态运维台</h1>
        <p v-if="overview?.me" class="council-sub">
          当前节点：<strong>{{ overview.me.butler_name }}</strong>
          <el-tag v-if="overview.me.auto_approve_privilege" type="success" size="small" effect="light">
            最高管理员（受保护审批自动通过）
          </el-tag>
          <el-tag v-else type="info" size="small" effect="light">
            {{ overview.me.role_kind === 'platform_admin' ? '平台管理员协同视角' : '企业范围隔离视角' }}
          </el-tag>
          <el-tag v-if="sseConnected" type="success" size="small" effect="plain">SSE 实时同步</el-tag>
          <el-tag v-else-if="autoSync" type="info" size="small" effect="plain">轮询备援同步</el-tag>
          <span v-if="lastSyncLabel" class="sync-stamp">最后同步 {{ lastSyncLabel }}</span>
        </p>
      </div>
      <div v-if="!noAccess" class="council-actions">
        <el-switch v-model="autoSync" active-text="自动同步" size="small" />
        <el-button type="warning" :loading="nudging" @click="handleNudge">一键催办待审</el-button>
        <el-button :loading="refreshing" @click="loadOverview(false)">刷新全景</el-button>
      </div>
    </header>

    <el-skeleton v-if="loading && !overview && !noAccess && !errorText" :rows="6" animated />

    <el-card v-else-if="noAccess" shadow="never" class="council-empty-card">
      <el-empty description="小菱多方协同群仅面向平台管理员及企业所有者 / 企业管理员开放">
        <div class="empty-actions">
          <el-button type="primary" @click="router.push('/enterprise')">前往企业空间</el-button>
          <el-button @click="router.push('/dashboard')">返回工作台</el-button>
        </div>
      </el-empty>
    </el-card>

    <el-alert v-else-if="errorText" type="error" :title="errorText" show-icon :closable="false">
      <template #default>
        <el-button size="small" type="primary" @click="loadOverview(false)">重新连接</el-button>
      </template>
    </el-alert>

    <template v-else-if="overview">
      <section class="council-kpis">
        <el-card shadow="never">
          <span class="kpi-label">在线协同小菱</span>
          <strong class="kpi-val">{{ onlineCount }} / {{ overview.participants.length }}</strong>
        </el-card>
        <el-card shadow="never">
          <span class="kpi-label">待批复事项</span>
          <strong class="kpi-val">{{ sortedPendingApprovals.length }}</strong>
        </el-card>
        <el-card shadow="never">
          <span class="kpi-label">超管自动通过</span>
          <strong class="kpi-val">{{ overview.recent_auto_approved.length }}</strong>
        </el-card>
        <el-card shadow="never">
          <span class="kpi-label">动态运维能力</span>
          <strong class="kpi-val">{{ canDynamicOps ? `${overview.ops_summary.capabilities.length} 项` : '企业范围隔离' }}</strong>
        </el-card>
      </section>

      <!-- Mobile / Narrow Tab Bar -->
      <div class="mobile-tabs" role="tablist" aria-label="协同面板切换">
        <el-radio-group v-model="mobileTab" size="small">
          <el-radio-button value="chat">协同对话 ({{ filteredMessages.length }})</el-radio-button>
          <el-radio-button value="approvals">拓扑与审批 ({{ sortedPendingApprovals.length }})</el-radio-button>
          <el-radio-button v-if="canDynamicOps" value="ops">动态运维</el-radio-button>
        </el-radio-group>
      </div>

      <section class="council-grid">
        <el-card shadow="never" class="council-card" :class="{ 'is-mobile-hidden': mobileTab !== 'approvals' }">
          <template #header>
            <span>小菱协同网络拓扑（点击成员节点 @ / 取消 @）</span>
          </template>
          <div class="topology-box">
            <svg viewBox="0 0 600 220" class="topology-svg" role="img" aria-label="小菱协同网络拓扑">
              <path v-for="n in topologyNodes" :key="`p-${n.butler_key}`" :d="n.path" class="topology-arc" />
              <g v-for="n in topologyNodes" :key="n.butler_key" class="topology-node" @click="toggleMention(n)">
                <circle :cx="n.x" :cy="n.y" :r="n.radius" :fill="n.color" stroke="#fff" stroke-width="2" />
                <text :x="n.x" :y="n.y + 28" text-anchor="middle" font-size="11" fill="currentColor">
                  {{ n.owner_name }}
                </text>
              </g>
              <circle cx="300" cy="110" r="26" fill="#1d4ed8" stroke="#93c5fd" stroke-width="3" />
              <text x="300" y="114" text-anchor="middle" font-size="11" font-weight="700" fill="#fff">小菱中枢</text>
            </svg>
          </div>
          <div class="roster-pills">
            <el-button
              v-for="p in overview.participants"
              :key="p.butler_key"
              size="small"
              :type="selectedMentions.includes(p.butler_key) ? 'primary' : (p.role_kind === 'super_admin' ? 'success' : 'default')"
              :plain="!selectedMentions.includes(p.butler_key)"
              @click="toggleMention(p)"
            >
              <span class="online-dot" :class="{ 'is-online': p.online }" aria-hidden="true" />
              {{ selectedMentions.includes(p.butler_key) ? `✓ ${p.butler_name}` : p.butler_name }}
            </el-button>
          </div>

          <h3 class="sec-subtitle">可见审批事项 ({{ sortedPendingApprovals.length }})</h3>
          <div v-if="!sortedPendingApprovals.length" class="empty-hint">
            当前暂无待批复事项；最高管理员发起或批复的事项会自动通过并同步通知。
          </div>
          <div v-else class="approval-list">
            <div v-for="item in sortedPendingApprovals" :key="item.id" class="approval-row" :class="`risk-${item.risk_level}`">
              <div class="approval-meta">
                <strong>{{ item.title }}</strong>
                <small>{{ item.action }} · {{ item.resource }} · 风险 {{ item.risk_level }}</small>
              </div>
              <div v-if="canDecideItem(item)" class="approval-btns">
                <el-button
                  size="small"
                  type="primary"
                  :loading="decidingId === item.id"
                  :disabled="decidingId !== null"
                  @click="handleDecide(item, true)"
                >通过</el-button>
                <el-button
                  size="small"
                  type="danger"
                  plain
                  :disabled="decidingId !== null"
                  @click="handleDecide(item, false)"
                >驳回</el-button>
              </div>
              <el-button
                v-else-if="item.approval_domain?.startsWith('enterprise_')"
                size="small"
                type="info"
                plain
                @click="router.push(item.route || '/enterprise')"
              >前往企业空间处理</el-button>
              <el-tag v-else size="small" type="warning">待最高管理员批复</el-tag>
            </div>
          </div>

          <template v-if="overview.recent_auto_approved.length">
            <h3 class="sec-subtitle">最高管理员自动通过审计</h3>
            <div class="approval-list">
              <div v-for="item in overview.recent_auto_approved.slice(0, 6)" :key="item.id" class="approval-row is-auto">
                <div class="approval-meta">
                  <strong>{{ item.title }}</strong>
                  <small>{{ item.action }} · {{ item.resource }}</small>
                </div>
                <el-tag size="small" type="success">自动通过</el-tag>
              </div>
            </div>
          </template>
        </el-card>

        <el-card shadow="never" class="council-card" :class="{ 'is-mobile-hidden': mobileTab !== 'chat' }">
          <template #header>
            <div class="stream-header">
              <span>协同群实时消息与通知流</span>
              <el-radio-group v-model="msgCategory" size="small">
                <el-radio-button value="all">全部</el-radio-button>
                <el-radio-button value="pending_tickets">
                  待处理工单{{ pendingTicketCount ? ` (${pendingTicketCount})` : '' }}
                </el-radio-button>
                <el-radio-button value="approvals">审批</el-radio-button>
                <el-radio-button v-if="canDynamicOps" value="ops">运维</el-radio-button>
                <el-radio-button value="chat">对话</el-radio-button>
              </el-radio-group>
            </div>
          </template>

          <div v-if="(overview.channels?.length || 0) > 1" class="channel-bar" role="group" aria-label="协同频道筛选">
            <el-button
              v-for="ch in overview.channels"
              :key="ch.key"
              size="small"
              :type="channelFilter === ch.key ? 'primary' : 'default'"
              :plain="channelFilter !== ch.key"
              @click="selectChannel(ch.key)"
            >
              {{ ch.label }}
            </el-button>
          </div>

          <el-input
            v-model="msgSearch"
            placeholder="筛选协同消息内容或发送者…"
            size="small"
            clearable
            class="msg-filter-input"
          />

          <div class="chat-stream-wrap">
            <div ref="feedRef" class="chat-stream" @scroll.passive="onFeedScroll">
              <div v-if="!filteredMessages.length" class="empty-hint">暂无匹配的协同消息</div>
              <div
                v-for="msg in filteredMessages"
                :key="msg.id"
                class="chat-msg"
                :class="`is-${msg.message_kind}`"
              >
                <div class="chat-head">
                  <div class="chat-sender">
                    <button
                      type="button"
                      class="sender-mention-btn"
                      title="点击 @ 该成员"
                      @click="mentionMessageSender(msg)"
                    >{{ msg.sender_butler_name }}</button>
                    <span class="chat-time">{{ formatClock(msg.create_time) }}</span>
                  </div>
                  <div class="chat-badges">
                    <el-tag v-if="msg.channel_label" size="small" type="info" effect="plain">
                      {{ msg.channel_label }}
                    </el-tag>
                    <el-tag size="small" :type="kindBadge(msg.message_kind).tagType" effect="light">
                      {{ kindBadge(msg.message_kind).label }}
                    </el-tag>
                  </div>
                </div>
                <p class="chat-body">{{ msg.content }}</p>
                <div v-if="canExecuteOps && getPendingOpsRequest(msg)" class="msg-ops-action">
                  <el-button
                    size="small"
                    type="primary"
                    :loading="executingAction === getPendingOpsRequest(msg)?.action"
                    @click="approveOpsRequestMsg(msg)"
                  >批准并执行此运维工单</el-button>
                </div>
                <div v-if="getPermissionEscalation(msg)" class="msg-ops-action">
                  <template v-if="canResolveEscalation(msg)">
                    <el-button
                      size="small"
                      type="success"
                      :loading="resolvingEscalationId === msg.id"
                      @click="handleResolveEscalation(msg, 'resolved')"
                    >标记已协助处理</el-button>
                    <el-button
                      size="small"
                      type="warning"
                      plain
                      :loading="resolvingEscalationId === msg.id"
                      @click="handleResolveEscalation(msg, 'rejected')"
                    >暂不放行</el-button>
                  </template>
                  <el-tag
                    v-else-if="getPermissionEscalation(msg)?.status !== 'pending'"
                    size="small"
                    :type="getPermissionEscalation(msg)?.status === 'resolved' ? 'success' : 'info'"
                    effect="light"
                  >
                    {{ getPermissionEscalation(msg)?.status === 'resolved' ? '已协助处理' : '暂不放行' }}
                    <template v-if="getPermissionEscalation(msg)?.resolvedBy"> · {{ getPermissionEscalation(msg)?.resolvedBy }}</template>
                  </el-tag>
                </div>
              </div>
            </div>
            <button v-if="unreadCount > 0" type="button" class="jump-unread-pill" @click="scrollFeedToBottom(true)">
              ↓ {{ unreadCount }} 条新动态
            </button>
          </div>

          <form class="chat-compose" @submit.prevent="handleSend">
            <div v-if="overview.me.enterprises.length > 1" class="enterprise-picker">
              <el-select v-model="targetEnterpriseId" size="small" placeholder="选择所属企业">
                <el-option
                  v-for="ent in overview.me.enterprises"
                  :key="ent.id"
                  :label="ent.name"
                  :value="ent.id"
                />
              </el-select>
            </div>
            <div class="compose-row">
              <el-input
                v-model="draftMessage"
                maxlength="2000"
                placeholder="以你的小菱身份发送协同提醒，点击左侧节点或消息发送者可 @ 成员（⌘/Ctrl+Enter 发送）…"
                @keydown.meta.enter.prevent="handleSend"
                @keydown.ctrl.enter.prevent="handleSend"
              />
              <el-button type="primary" native-type="submit" :loading="sending">发送</el-button>
            </div>
            <div class="compose-meta">
              <span v-if="selectedMentions.length" class="mention-status">
                已 @ {{ selectedMentions.length }} 位协同小菱
                <button type="button" class="clear-mentions-btn" @click="clearMentions">清空 @</button>
              </span>
              <span>{{ draftMessage.length }} / 2000</span>
            </div>
          </form>
        </el-card>
      </section>

      <section id="council-ops-panel" ref="opsCardRef">
      <el-card v-if="canDynamicOps" shadow="never" class="council-card" :class="{ 'is-mobile-hidden': mobileTab !== 'ops' }">
        <template #header>
          <div class="stream-header">
            <span>{{ canExecuteOps ? '动态服务器运维指挥台（最高管理员直控）' : '动态服务器运维态势（只读观察）' }}</span>
            <div class="ops-toolbar-controls">
              <el-input
                v-model="opsSearch"
                size="small"
                clearable
                class="ops-search-input"
                placeholder="筛选运维动作、名称或说明…"
              />
              <el-radio-group v-model="opsCategory" size="small">
                <el-radio-button value="all">全部 ({{ overview.ops_summary.capabilities.length }})</el-radio-button>
                <el-radio-button value="health">健康巡检</el-radio-button>
                <el-radio-button value="audit">日志审计</el-radio-button>
                <el-radio-button value="maintenance">配置维护</el-radio-button>
                <el-radio-button value="recovery">备份恢复</el-radio-button>
              </el-radio-group>
            </div>
          </div>
        </template>

        <div v-if="overview.ops_summary.health_snapshot?.length" class="ops-health-strip">
          <div v-for="hs in overview.ops_summary.health_snapshot" :key="hs.action" class="ops-health-chip">
            <span class="online-dot" :class="{ 'is-online': hs.status === 'success' }" />
            <strong>{{ hs.label }}</strong>
            <small>{{ hs.status }}{{ hs.duration_ms != null ? ` · ${hs.duration_ms}ms` : '' }}</small>
          </div>
        </div>

        <div v-if="!filteredOpsCapabilities.length" class="empty-hint ops-empty-hint">
          未找到匹配的运维能力。
          <button
            v-if="opsSearch || opsCategory !== 'all'"
            type="button"
            class="clear-mentions-btn"
            @click="opsSearch = ''; opsCategory = 'all'"
          >清空筛选</button>
        </div>
        <div v-else class="ops-grid">
          <div v-for="cap in filteredOpsCapabilities" :key="cap.action" class="ops-item">
            <div class="ops-info">
              <div class="ops-title-row">
                <strong>{{ cap.label || cap.action }}</strong>
                <el-tag size="small" :type="cap.read_only ? 'info' : 'warning'" effect="plain">
                  {{ cap.read_only ? '只读' : '变更' }} · {{ cap.risk_level }}
                </el-tag>
              </div>
              <small>{{ cap.description || cap.action }}</small>
              <code class="ops-code">{{ cap.action }}{{ cap.async_execution ? ' · 异步 202' : '' }}</code>
            </div>
            <el-button
              v-if="canExecuteOps"
              size="small"
              :type="cap.read_only ? 'default' : 'primary'"
              :loading="executingAction === cap.action"
              @click="triggerOpsCapability(cap, 'execute')"
            >
              {{ (cap.param_keys?.length || 0) > 0 ? '配置参数并执行' : (cap.read_only ? '执行检查' : '执行运维') }}
            </el-button>
            <el-button
              v-else-if="overview.ops_summary.can_request_ops"
              size="small"
              plain
              :loading="executingAction === cap.action"
              @click="triggerOpsCapability(cap, 'request')"
            >
              向超管申请执行
            </el-button>
          </div>
        </div>

        <div v-if="opsOutput" class="ops-output-box">
          <div class="ops-output-head">
            <strong>最近一次执行回执</strong>
            <el-button size="small" text @click="copyOpsOutput">复制输出</el-button>
          </div>
          <pre class="ops-output">{{ opsOutput }}</pre>
        </div>

        <template v-if="overview.ops_summary.recent_executions?.length">
          <h3 class="sec-subtitle">近期宿主机运维执行轨迹</h3>
          <el-table :data="overview.ops_summary.recent_executions.slice(0, 8)" size="small" stripe>
            <el-table-column prop="action" label="动作" min-width="140" />
            <el-table-column prop="risk_level" label="风险" width="90" />
            <el-table-column prop="status" label="状态" width="100" />
            <el-table-column label="耗时" width="90">
              <template #default="{ row }">{{ row.duration_ms != null ? `${row.duration_ms} ms` : '—' }}</template>
            </el-table-column>
            <el-table-column label="时间" width="110">
              <template #default="{ row }">{{ formatClock(row.started_at) }}</template>
            </el-table-column>
          </el-table>
        </template>
      </el-card>
      </section>
    </template>

    <!-- Structured Ops Parameter Dialog -->
    <el-dialog
      v-model="paramModalVisible"
      :title="`${paramDialogMode === 'request' ? '向超管申请运维' : '配置运维参数'} · ${pendingOpsCap?.label || pendingOpsCap?.action || ''}`"
      width="460px"
    >
      <p v-if="pendingOpsCap?.description" class="param-desc">{{ pendingOpsCap.description }}</p>
      <el-form label-position="top">
        <el-form-item
          v-for="key in pendingOpsCap?.param_keys || []"
          :key="key"
          :label="`${key}${isParamRequired(pendingOpsCap, key) ? '（必填）' : '（可选）'}`"
          :required="isParamRequired(pendingOpsCap, key)"
        >
          <el-select
            v-if="paramSchemaProp(pendingOpsCap, key).enum?.length"
            v-model="opsParamForm[key]"
            :clearable="!isParamRequired(pendingOpsCap, key)"
            :placeholder="pendingOpsCap?.param_hints?.[key] || `请选择 ${key}`"
            style="width: 100%"
          >
            <el-option
              v-for="opt in paramSchemaProp(pendingOpsCap, key).enum"
              :key="opt"
              :label="opt"
              :value="opt"
            />
          </el-select>
          <el-input-number
            v-else-if="paramSchemaProp(pendingOpsCap, key).type === 'integer'"
            v-model="opsParamForm[key]"
            :min="paramSchemaProp(pendingOpsCap, key).minimum ?? 1"
            :max="paramSchemaProp(pendingOpsCap, key).maximum ?? 1000000"
            :step="1"
            step-strictly
            controls-position="right"
            style="width: 100%"
            :placeholder="pendingOpsCap?.param_hints?.[key] || `请输入整数 ${key}`"
          />
          <el-input
            v-else
            v-model="opsParamForm[key]"
            :maxlength="paramSchemaProp(pendingOpsCap, key).maxLength"
            :placeholder="pendingOpsCap?.param_hints?.[key] || `请输入 ${key}`"
          />
        </el-form-item>
        <el-form-item v-if="paramDialogMode === 'request'" label="申请原因 / 工单说明（可选）">
          <el-input v-model="opsRequestReason" maxlength="400" placeholder="例如：发现响应延迟升高，申请最高管理员排查状态或重启服务" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="paramModalVisible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="Boolean(executingAction)"
          @click="pendingOpsCap && confirmAndExecuteOps(pendingOpsCap, opsParamForm)"
        >
          {{ paramDialogMode === 'request' ? '提交运维申请' : '执行运维动作' }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.council-page { display: flex; flex-direction: column; gap: 16px; }
.council-hero { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.council-hero h1 { margin: 0; font-size: 20px; }
.council-sub { margin: 4px 0 0; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; color: var(--el-text-color-secondary); }
.sync-stamp { font-size: 12px; opacity: 0.78; }
.council-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.council-empty-card { padding: 24px 12px; }
.empty-actions { display: flex; gap: 10px; justify-content: center; }
.council-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
.kpi-label { display: block; font-size: 12px; color: var(--el-text-color-secondary); }
.kpi-val { font-size: 22px; font-weight: 700; }
.mobile-tabs { display: none; }
.council-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 16px; }
.topology-box { border: 1px solid var(--el-border-color-lighter); border-radius: 10px; padding: 8px; margin-bottom: 10px; }
.topology-svg { width: 100%; height: 220px; display: block; }
.topology-arc { stroke: var(--el-color-primary); stroke-width: 1.8; stroke-dasharray: 5 4; fill: none; opacity: 0.72; }
.topology-node { cursor: pointer; }
.roster-pills { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.sec-subtitle { margin: 14px 0 8px; font-size: 14px; }
.empty-hint { color: var(--el-text-color-secondary); font-size: 13px; padding: 12px 0; }
.approval-list { display: flex; flex-direction: column; gap: 8px; }
.approval-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 9px 12px; border-radius: 8px; border: 1px solid var(--el-border-color-lighter); border-left-width: 3px; }
.approval-row.risk-critical, .approval-row.risk-high { border-left-color: var(--el-color-danger); }
.approval-row.risk-medium { border-left-color: var(--el-color-warning); }
.approval-row.is-auto { border-left-color: var(--el-color-success); }
.approval-meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.approval-meta small { color: var(--el-text-color-secondary); word-break: break-all; }
.approval-btns { display: flex; gap: 6px; flex-shrink: 0; }
.stream-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 8px; }
.channel-bar { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
.msg-filter-input { margin-bottom: 10px; }
.chat-badges { display: flex; align-items: center; gap: 6px; }
.online-dot {
  display: inline-block; width: 7px; height: 7px; border-radius: 50%;
  background: var(--el-border-color-darker, #94a3b8); margin-right: 5px;
}
.online-dot.is-online { background: var(--el-color-success, #10b981); }
.msg-ops-action { margin-top: 8px; }
.ops-health-strip { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.ops-health-chip {
  display: inline-flex; align-items: center; gap: 6px; padding: 6px 10px;
  border-radius: 8px; border: 1px solid var(--el-border-color-lighter);
  background: var(--el-fill-color-light); font-size: 12px;
}
.chat-stream-wrap { position: relative; }
.chat-stream { display: flex; flex-direction: column; gap: 8px; max-height: 430px; min-height: 200px; overflow-y: auto; margin-bottom: 12px; padding-right: 4px; }
.chat-msg { padding: 10px 12px; border-radius: 9px; border: 1px solid var(--el-border-color-lighter); background: var(--el-fill-color-blank); }
.chat-msg.is-auto_approved { border-color: rgba(16, 185, 129, 0.4); }
.chat-msg.is-approval_remind { border-color: rgba(245, 158, 11, 0.45); }
.chat-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; margin-bottom: 4px; }
.chat-sender { display: flex; align-items: center; gap: 8px; }
.sender-mention-btn {
  padding: 0; border: 0; background: transparent; font: inherit; font-weight: 700;
  color: inherit; cursor: pointer; text-align: left;
}
.sender-mention-btn:hover { color: var(--el-color-primary); text-decoration: underline; }
.ops-toolbar-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.ops-search-input { width: 210px; }
.ops-empty-hint { display: flex; align-items: center; gap: 8px; }
.chat-time { color: var(--el-text-color-secondary); font-size: 11px; }
.chat-body { margin: 0; font-size: 13px; white-space: pre-wrap; word-break: break-word; }
.jump-unread-pill {
  position: absolute; right: 14px; bottom: 14px; z-index: 5;
  padding: 5px 12px; border-radius: 999px; border: 0;
  background: var(--el-color-primary); color: #fff; font-size: 12px; font-weight: 600;
  box-shadow: 0 6px 16px rgba(37, 99, 235, 0.28); cursor: pointer;
}
.chat-compose { display: flex; flex-direction: column; gap: 6px; }
.compose-row { display: flex; gap: 8px; }
.compose-meta { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--el-text-color-secondary); }
.mention-status { display: inline-flex; align-items: center; gap: 6px; }
.clear-mentions-btn {
  padding: 0 6px;
  border: 1px solid var(--el-border-color);
  border-radius: 999px;
  background: transparent;
  color: var(--el-text-color-secondary);
  font-size: 11px;
  cursor: pointer;
}
.clear-mentions-btn:hover { color: var(--el-color-primary); border-color: var(--el-color-primary-light-5); }
.ops-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 10px; }
.ops-item { display: flex; flex-direction: column; justify-content: space-between; gap: 10px; padding: 12px; border-radius: 8px; border: 1px solid var(--el-border-color-lighter); }
.ops-info { display: flex; flex-direction: column; gap: 4px; }
.ops-title-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.ops-info small { color: var(--el-text-color-secondary); font-size: 12px; }
.ops-code { font-size: 11px; color: var(--el-text-color-secondary); }
.ops-output-box { margin-top: 12px; }
.ops-output-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 6px; }
.ops-output { margin: 0; padding: 12px; border-radius: 8px; background: var(--el-fill-color-light); overflow: auto; font-size: 12px; max-height: 220px; }
.param-desc { margin: 0 0 12px; font-size: 13px; color: var(--el-text-color-secondary); }

@media (max-width: 900px) {
  .mobile-tabs { display: block; }
  .council-grid { grid-template-columns: 1fr; }
  .council-card.is-mobile-hidden { display: none; }
}
</style>
