<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  decideCouncilApproval,
  executeDynamicOps,
  fetchCouncilOverview,
  nudgePendingApprovals,
  sendCouncilMessage,
  type CouncilOverview,
  type CouncilParticipant,
} from '@/api/butlerCouncil'

const loading = ref(true)
const errorText = ref('')
const overview = ref<CouncilOverview | null>(null)
const draftMessage = ref('')
const selectedMentions = ref<string[]>([])
const sending = ref(false)
const nudging = ref(false)
const opsOutput = ref('')
const executingAction = ref('')

const canDynamicOps = computed(() => Boolean(overview.value?.ops_summary?.available))
const canExecuteOps = computed(() => Boolean(overview.value?.ops_summary?.can_execute_ops))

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

function toggleMention(node: CouncilParticipant): void {
  if (!selectedMentions.value.includes(node.butler_key)) {
    selectedMentions.value.push(node.butler_key)
  }
  const tag = `@${node.owner_name} `
  if (!draftMessage.value.includes(tag)) {
    draftMessage.value = `${draftMessage.value}${draftMessage.value ? ' ' : ''}${tag}`
  }
}

async function loadOverview(): Promise<void> {
  loading.value = true
  errorText.value = ''
  try {
    overview.value = await fetchCouncilOverview(80)
  } catch (err) {
    errorText.value = err instanceof Error ? err.message : '加载小菱协同群失败'
  } finally {
    loading.value = false
  }
}

async function handleSend(): Promise<void> {
  const text = draftMessage.value.trim()
  if (!text) return
  sending.value = true
  try {
    await sendCouncilMessage({ content: text, mentions: [...selectedMentions.value] })
    draftMessage.value = ''
    selectedMentions.value = []
    await loadOverview()
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '发送消息失败')
  } finally {
    sending.value = false
  }
}

async function handleNudge(): Promise<void> {
  nudging.value = true
  try {
    const res = await nudgePendingApprovals()
    ElMessage.success(`已在协同群发出催办提醒（关联 ${res.nudged} 条待审）`)
    await loadOverview()
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '催办失败')
  } finally {
    nudging.value = false
  }
}

async function handleDecide(approvalId: number, approve: boolean): Promise<void> {
  try {
    await decideCouncilApproval(approvalId, {
      approve,
      note: approve ? '协同群批复通过' : '协同群驳回',
    })
    ElMessage.success(approve ? '已批复通过' : '已驳回申请')
    await loadOverview()
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '批复操作失败')
  }
}

async function handleRunOps(action: string, readOnly: boolean): Promise<void> {
  if (!readOnly) {
    try {
      await ElMessageBox.confirm(
        `即将在宿主机白名单执行运维动作 ${action}，结果会自动同步到小菱协同群。确认执行？`,
        '确认动态运维',
        { type: 'warning', confirmButtonText: '确认执行', cancelButtonText: '取消' },
      )
    } catch {
      return
    }
  }
  executingAction.value = action
  try {
    const res = await executeDynamicOps({ action, params: {} })
    opsOutput.value = JSON.stringify(res, null, 2)
    ElMessage.success(`运维动作 ${action} 执行完成`)
    await loadOverview()
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : '动态运维执行失败')
  } finally {
    executingAction.value = ''
  }
}

onMounted(() => {
  void loadOverview()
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
            最高管理员（审批自动通过已启用）
          </el-tag>
          <el-tag v-else type="info" size="small" effect="light">
            {{ overview.me.role_kind === 'platform_admin' ? '平台管理员协同视角' : '企业范围隔离视角' }}
          </el-tag>
        </p>
      </div>
      <div class="council-actions">
        <el-button type="warning" :loading="nudging" @click="handleNudge">一键催办待审</el-button>
        <el-button :loading="loading" @click="loadOverview">刷新全景</el-button>
      </div>
    </header>

    <el-alert v-if="errorText" type="error" :title="errorText" show-icon :closable="false" />

    <template v-if="overview">
      <section class="council-kpis">
        <el-card shadow="never">
          <span class="kpi-label">在线协同小菱</span>
          <strong class="kpi-val">{{ overview.participants.length }}</strong>
        </el-card>
        <el-card shadow="never">
          <span class="kpi-label">待批复事项</span>
          <strong class="kpi-val">{{ overview.pending_approvals.length }}</strong>
        </el-card>
        <el-card shadow="never">
          <span class="kpi-label">超管自动通过</span>
          <strong class="kpi-val">{{ overview.recent_auto_approved.length }}</strong>
        </el-card>
        <el-card shadow="never">
          <span class="kpi-label">动态运维能力</span>
          <strong class="kpi-val">{{ canDynamicOps ? `${overview.ops_summary.capabilities.length} 项` : '仅平台可见' }}</strong>
        </el-card>
      </section>

      <section class="council-grid">
        <el-card shadow="never" class="council-card">
          <template #header>
            <span>小菱协同网络拓扑（点击成员节点 @ 提醒）</span>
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
              :type="p.role_kind === 'super_admin' ? 'primary' : 'default'"
              plain
              @click="toggleMention(p)"
            >
              {{ p.butler_name }}
            </el-button>
          </div>

          <h3 class="sec-subtitle">可见审批事项 ({{ overview.pending_approvals.length }})</h3>
          <div v-if="!overview.pending_approvals.length" class="empty-hint">
            当前暂无待批复事项；最高管理员发起或批复的事项会自动通过并同步通知。
          </div>
          <div v-else class="approval-list">
            <div v-for="item in overview.pending_approvals" :key="item.id" class="approval-row">
              <div class="approval-meta">
                <strong>{{ item.title }}</strong>
                <small>{{ item.action }} · {{ item.resource }} · 风险 {{ item.risk_level }}</small>
              </div>
              <div v-if="overview.me.role_kind === 'super_admin' || (overview.me.role_kind === 'platform_admin' && !item.requires_super_admin)" class="approval-btns">
                <el-button size="small" type="primary" @click="handleDecide(item.id, true)">通过</el-button>
                <el-button size="small" type="danger" plain @click="handleDecide(item.id, false)">驳回</el-button>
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

        <el-card shadow="never" class="council-card">
          <template #header>
            <span>协同群实时消息与审批通知流</span>
          </template>
          <div class="chat-stream">
            <div
              v-for="msg in overview.messages"
              :key="msg.id"
              class="chat-msg"
              :class="`is-${msg.message_kind}`"
            >
              <div class="chat-head">
                <strong>{{ msg.sender_butler_name }}</strong>
                <el-tag size="small" effect="plain">{{ msg.message_kind }}</el-tag>
              </div>
              <p class="chat-body">{{ msg.content }}</p>
            </div>
          </div>
          <form class="chat-compose" @submit.prevent="handleSend">
            <el-input v-model="draftMessage" placeholder="以你的小菱身份发送协同提醒，支持点击左侧节点 @ 成员…" />
            <el-button type="primary" native-type="submit" :loading="sending">发送</el-button>
          </form>
        </el-card>
      </section>

      <el-card v-if="canDynamicOps" shadow="never" class="council-card">
        <template #header>
          <span>{{ canExecuteOps ? '动态服务器运维指挥台（最高管理员直控）' : '动态服务器运维态势（只读观察）' }}</span>
        </template>
        <div class="ops-grid">
          <div v-for="cap in overview.ops_summary.capabilities" :key="cap.action" class="ops-item">
            <div>
              <strong>{{ cap.action }}</strong>
              <small>风险：{{ cap.risk_level }} · {{ cap.read_only ? '只读检查' : '状态变更' }}</small>
            </div>
            <el-button
              v-if="canExecuteOps"
              size="small"
              :type="cap.read_only ? 'default' : 'primary'"
              :loading="executingAction === cap.action"
              @click="handleRunOps(cap.action, cap.read_only)"
            >
              {{ cap.read_only ? '执行检查' : '执行运维' }}
            </el-button>
          </div>
        </div>
        <pre v-if="opsOutput" class="ops-output">{{ opsOutput }}</pre>
      </el-card>
    </template>
  </div>
</template>

<style scoped>
.council-page { display: flex; flex-direction: column; gap: 16px; }
.council-hero { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.council-hero h1 { margin: 0; font-size: 20px; }
.council-sub { margin: 4px 0 0; display: flex; align-items: center; gap: 8px; color: var(--el-text-color-secondary); }
.council-actions { display: flex; gap: 8px; }
.council-kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
.kpi-label { display: block; font-size: 12px; color: var(--el-text-color-secondary); }
.kpi-val { font-size: 22px; font-weight: 700; }
.council-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 16px; }
.topology-box { border: 1px solid var(--el-border-color-lighter); border-radius: 10px; padding: 8px; margin-bottom: 10px; }
.topology-svg { width: 100%; height: 220px; display: block; }
.topology-arc { stroke: var(--el-color-primary); stroke-width: 1.8; stroke-dasharray: 5 4; fill: none; opacity: 0.72; }
.topology-node { cursor: pointer; }
.roster-pills { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 12px; }
.sec-subtitle { margin: 14px 0 8px; font-size: 14px; }
.empty-hint { color: var(--el-text-color-secondary); font-size: 13px; }
.approval-list { display: flex; flex-direction: column; gap: 8px; }
.approval-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--el-border-color-lighter); }
.approval-meta { display: flex; flex-direction: column; gap: 2px; }
.approval-meta small { color: var(--el-text-color-secondary); }
.approval-btns { display: flex; gap: 6px; }
.chat-stream { display: flex; flex-direction: column; gap: 8px; max-height: 420px; overflow-y: auto; margin-bottom: 12px; }
.chat-msg { padding: 10px 12px; border-radius: 9px; border: 1px solid var(--el-border-color-lighter); background: var(--el-fill-color-blank); }
.chat-head { display: flex; align-items: center; justify-content: space-between; font-size: 12px; margin-bottom: 4px; }
.chat-body { margin: 0; font-size: 13px; white-space: pre-wrap; }
.chat-compose { display: flex; gap: 8px; }
.ops-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
.ops-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 10px; border-radius: 8px; border: 1px solid var(--el-border-color-lighter); }
.ops-item small { display: block; color: var(--el-text-color-secondary); }
.ops-output { margin-top: 12px; padding: 12px; border-radius: 8px; background: var(--el-fill-color-light); overflow: auto; font-size: 12px; }
</style>
