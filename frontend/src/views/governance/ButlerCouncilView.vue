<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  decideCouncilApproval,
  executeDynamicOps,
  fetchCouncilOverview,
  nudgePendingApprovals,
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
const executingAction = ref('')
const opsOutput = ref('')
const lastSyncLabel = ref('')
const autoSync = ref(true)

const msgCategory = ref<'all' | 'approvals' | 'ops' | 'chat'>('all')
const msgSearch = ref('')
const opsCategory = ref<'all' | 'health' | 'audit' | 'maintenance' | 'recovery'>('all')
const mobileTab = ref<'chat' | 'approvals' | 'ops'>('chat')

const feedRef = ref<HTMLElement | null>(null)
const isNearBottom = ref(true)
const unreadCount = ref(0)
let prevLatestMsgId = 0

// Structured ops parameter modal state
const paramModalVisible = ref(false)
const pendingOpsCap = ref<OpsCapability | null>(null)
const opsParamForm = ref<Record<string, string>>({})

let pollTimer: number | undefined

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

const filteredMessages = computed<CouncilMessage[]>(() => {
  const raw = overview.value?.messages || []
  const kw = msgSearch.value.trim().toLowerCase()
  return raw.filter((m) => {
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
  if (opsCategory.value === 'all') return list
  return list.filter((c) => c.category === opsCategory.value)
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
    const data = await fetchCouncilOverview(100)
    noAccess.value = false
    overview.value = data
    if (!targetEnterpriseId.value && data.me?.enterprises?.length) {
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

async function handleDecide(approvalId: number, approve: boolean): Promise<void> {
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
  decidingId.value = approvalId
  try {
    await decideCouncilApproval(approvalId, { approve, note })
    ElMessage.success(approve ? '已批复通过并记录群回执' : '已驳回申请并记录群回执')
    await loadOverview(true)
  } catch (err: unknown) {
    const msg = typeof err === 'object' && err !== null && 'message' in err ? String((err as { message?: unknown }).message) : '批复操作失败'
    ElMessage.error(msg)
  } finally {
    decidingId.value = null
  }
}

function triggerOpsCapability(cap: OpsCapability): void {
  const keys = cap.param_keys || []
  if (keys.length > 0) {
    pendingOpsCap.value = cap
    const init: Record<string, string> = {}
    keys.forEach((k) => { init[k] = '' })
    opsParamForm.value = init
    paramModalVisible.value = true
    return
  }
  void confirmAndExecuteOps(cap, {})
}

async function confirmAndExecuteOps(cap: OpsCapability, params: Record<string, unknown>): Promise<void> {
  if (!cap.read_only) {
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
    const cleaned: Record<string, string> = {}
    Object.entries(params).forEach(([k, v]) => {
      const s = String(v ?? '').trim()
      if (s) cleaned[k] = s
    })
    const res = await executeDynamicOps({ action: cap.action, params: cleaned })
    opsOutput.value = JSON.stringify(res, null, 2)
    paramModalVisible.value = false
    ElMessage.success(`运维动作「${cap.label || cap.action}」执行完成`)
    await loadOverview(true)
  } catch (err: unknown) {
    const msg = typeof err === 'object' && err !== null && 'message' in err ? String((err as { message?: unknown }).message) : '动态运维执行失败'
    ElMessage.error(msg)
  } finally {
    executingAction.value = ''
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
  const me = overview.value?.me
  if (!me) return false
  if (me.role_kind === 'super_admin') return true
  return me.role_kind === 'platform_admin' && !item.requires_super_admin
}

function handleReconnect(): void {
  void loadOverview(true)
}

onMounted(() => {
  void loadOverview(false)
  window.addEventListener('prism:network-reconnected', handleReconnect)
  pollTimer = window.setInterval(() => {
    if (autoSync.value && !noAccess.value && document.visibilityState === 'visible') {
      void loadOverview(true)
    }
  }, 15_000)
})

onBeforeUnmount(() => {
  window.removeEventListener('prism:network-reconnected', handleReconnect)
  if (pollTimer !== undefined) window.clearInterval(pollTimer)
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
          <strong class="kpi-val">{{ overview.participants.length }}</strong>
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
                  @click="handleDecide(item.id, true)"
                >通过</el-button>
                <el-button
                  size="small"
                  type="danger"
                  plain
                  :disabled="decidingId !== null"
                  @click="handleDecide(item.id, false)"
                >驳回</el-button>
              </div>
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
                <el-radio-button value="approvals">审批</el-radio-button>
                <el-radio-button v-if="canDynamicOps" value="ops">运维</el-radio-button>
                <el-radio-button value="chat">对话</el-radio-button>
              </el-radio-group>
            </div>
          </template>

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
                    <strong>{{ msg.sender_butler_name }}</strong>
                    <span class="chat-time">{{ formatClock(msg.create_time) }}</span>
                  </div>
                  <el-tag size="small" :type="kindBadge(msg.message_kind).tagType" effect="light">
                    {{ kindBadge(msg.message_kind).label }}
                  </el-tag>
                </div>
                <p class="chat-body">{{ msg.content }}</p>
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
                placeholder="以你的小菱身份发送协同提醒，点击左侧节点可 @ 成员（草稿自动暂存）…"
              />
              <el-button type="primary" native-type="submit" :loading="sending">发送</el-button>
            </div>
            <div class="compose-meta">
              <span v-if="selectedMentions.length">已 @ {{ selectedMentions.length }} 位协同小菱</span>
              <span>{{ draftMessage.length }} / 2000</span>
            </div>
          </form>
        </el-card>
      </section>

      <el-card v-if="canDynamicOps" shadow="never" class="council-card" :class="{ 'is-mobile-hidden': mobileTab !== 'ops' }">
        <template #header>
          <div class="stream-header">
            <span>{{ canExecuteOps ? '动态服务器运维指挥台（最高管理员直控）' : '动态服务器运维态势（只读观察）' }}</span>
            <el-radio-group v-model="opsCategory" size="small">
              <el-radio-button value="all">全部 ({{ overview.ops_summary.capabilities.length }})</el-radio-button>
              <el-radio-button value="health">健康巡检</el-radio-button>
              <el-radio-button value="audit">日志审计</el-radio-button>
              <el-radio-button value="maintenance">配置维护</el-radio-button>
              <el-radio-button value="recovery">备份恢复</el-radio-button>
            </el-radio-group>
          </div>
        </template>

        <div class="ops-grid">
          <div v-for="cap in filteredOpsCapabilities" :key="cap.action" class="ops-item">
            <div class="ops-info">
              <div class="ops-title-row">
                <strong>{{ cap.label || cap.action }}</strong>
                <el-tag size="small" :type="cap.read_only ? 'info' : 'warning'" effect="plain">
                  {{ cap.read_only ? '只读' : '变更' }} · {{ cap.risk_level }}
                </el-tag>
              </div>
              <small>{{ cap.description || cap.action }}</small>
              <code class="ops-code">{{ cap.action }}</code>
            </div>
            <el-button
              v-if="canExecuteOps"
              size="small"
              :type="cap.read_only ? 'default' : 'primary'"
              :loading="executingAction === cap.action"
              @click="triggerOpsCapability(cap)"
            >
              {{ (cap.param_keys?.length || 0) > 0 ? '配置参数并执行' : (cap.read_only ? '执行检查' : '执行运维') }}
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
    </template>

    <!-- Structured Ops Parameter Dialog -->
    <el-dialog v-model="paramModalVisible" :title="`配置运维参数 · ${pendingOpsCap?.label || pendingOpsCap?.action || ''}`" width="460px">
      <p v-if="pendingOpsCap?.description" class="param-desc">{{ pendingOpsCap.description }}</p>
      <el-form label-position="top">
        <el-form-item v-for="key in pendingOpsCap?.param_keys || []" :key="key" :label="key">
          <el-input
            v-model="opsParamForm[key]"
            :placeholder="pendingOpsCap?.param_hints?.[key] || `请输入 ${key}`"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="paramModalVisible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="Boolean(executingAction)"
          @click="pendingOpsCap && confirmAndExecuteOps(pendingOpsCap, opsParamForm)"
        >
          执行运维动作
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
.msg-filter-input { margin-bottom: 10px; }
.chat-stream-wrap { position: relative; }
.chat-stream { display: flex; flex-direction: column; gap: 8px; max-height: 430px; min-height: 200px; overflow-y: auto; margin-bottom: 12px; padding-right: 4px; }
.chat-msg { padding: 10px 12px; border-radius: 9px; border: 1px solid var(--el-border-color-lighter); background: var(--el-fill-color-blank); }
.chat-msg.is-auto_approved { border-color: rgba(16, 185, 129, 0.4); }
.chat-msg.is-approval_remind { border-color: rgba(245, 158, 11, 0.45); }
.chat-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; margin-bottom: 4px; }
.chat-sender { display: flex; align-items: center; gap: 8px; }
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
