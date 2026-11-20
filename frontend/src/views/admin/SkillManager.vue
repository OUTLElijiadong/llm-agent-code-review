<template>
  <div class="skill-manager-page">
    <!-- 页头 -->
    <div class="page-header">
      <h2>Skill 管理</h2>
      <div class="header-actions">
        <el-button :icon="Refresh" :loading="loading" @click="reloadAll">刷新</el-button>
      </div>
    </div>

    <!-- 顶部统计 -->
    <div class="stat-grid">
      <el-card shadow="hover" class="stat-card">
        <div class="stat-label">注册 Agent</div>
        <div class="stat-value">{{ runtimeAgents.length }}</div>
      </el-card>
      <el-card shadow="hover" class="stat-card">
        <div class="stat-label">近期调用</div>
        <div class="stat-value">{{ records.length }}</div>
        <div class="stat-foot">最近 {{ recordsLimit }} 条记录</div>
      </el-card>
      <el-card shadow="hover" class="stat-card">
        <div class="stat-label">成功率</div>
        <div class="stat-value" :class="successRateClass">{{ successRatePct }}</div>
        <div class="stat-foot">成功 {{ successCount }} / 失败 {{ failedCount }}</div>
      </el-card>
    </div>

    <!-- Agent 选择 + Skill 列表 + 手动调用 -->
    <el-card shadow="never" class="main-card">
      <template #header>
        <div class="card-head">
          <div class="card-title">Skill 列表与手动调用</div>
          <div class="card-actions">
            <el-select
              v-model="selectedAgentName"
              placeholder="选择 Agent"
              filterable
              aria-label="当前 Agent"
              class="agent-select"
            >
              <el-option
                v-for="a in runtimeAgents"
                :key="a.code"
                :label="`${a.name} (${a.code})`"
                :value="a.code"
              />
            </el-select>
          </div>
        </div>
      </template>

      <div v-if="skillsError" class="read-error" role="alert">
        <span>{{ skillsError }}</span>
        <el-button link type="primary" @click="loadAgentSkills">重试</el-button>
      </div>
      <PrismLoading v-if="skillsLoading && !agentSkills.length" label="读取 Skill" compact />

      <template v-else-if="agentSkills.length">
        <div class="skill-grid">
          <div
            v-for="{ meta: sk, draft } in agentSkills"
            :key="`${selectedAgentName}:${sk.name}`"
            class="skill-block"
            :class="`skill-${sk.type}`"
          >
            <div class="skill-block-head">
              <span class="skill-type-badge" :class="`badge-${sk.type}`">
                {{ skillTypeLabel(sk.type) }}
              </span>
              <code class="skill-block-name">{{ sk.name }}</code>
              <el-tag size="small" :type="sk.invocable ? 'success' : 'info'" effect="plain">
                {{ sk.invocable ? '可手动调用' : '仅自动触发' }}
              </el-tag>
            </div>
            <p class="skill-block-desc">{{ sk.description }}</p>

            <!-- 手动调用表单(仅 invocable Skill 显示) -->
            <div v-if="sk.invocable" class="invoke-form">
              <el-input
                v-model="draft.action"
                size="small"
                aria-label="Skill 动作"
                placeholder="动作（可选）"
                style="width: 240px"
              />
              <el-input
                v-model="draft.paramsJson"
                size="small"
                type="textarea"
                :rows="2"
                aria-label="Skill JSON 参数"
                placeholder="JSON 参数（可选）"
                style="flex: 1; min-width: min(200px, 100%)"
              />
              <el-button
                type="primary"
                size="small"
                :loading="draft.pending"
                :disabled="skillsLoading"
                @click="onInvokeSkill(sk, draft)"
              >
                调用
              </el-button>
            </div>

            <!-- 调用结果展示 -->
            <div
              v-if="draft.result"
              class="invoke-result"
              :class="draft.result?.success ? 'result-ok' : 'result-bad'"
            >
              <div class="result-head">
                <span class="result-status">{{ draft.result?.success ? '✓ 成功' : '✗ 失败' }}</span>
                <span v-if="draft.result?.effect" class="result-effect">
                  效果: {{ draft.result?.effect }}
                </span>
                <span v-if="draft.result?.duration_ms" class="result-duration">
                  耗时 {{ draft.result?.duration_ms }}ms
                </span>
                <span v-if="draft.result?.record_id" class="result-record">
                  记录 #{{ draft.result?.record_id }}
                </span>
              </div>
              <pre v-if="draft.result?.data" class="result-json">{{ prettyResult(draft.result?.data) }}</pre>
              <p v-if="draft.result?.error" class="result-error">{{ draft.result?.error }}</p>
            </div>
          </div>
        </div>
      </template>

      <EmptyState
        v-else-if="!skillsError"
        :description="selectedAgentName ? '该 Agent 暂无 Skill' : '请选择 Agent'"
      />
    </el-card>

    <!-- 调用记录 -->
    <el-card shadow="never" class="main-card">
      <template #header>
        <div class="card-head">
          <div class="card-title">Skill 调用记录</div>
          <div class="card-actions">
            <span v-if="filterSummary" class="filter-summary">{{ filterSummary }}</span>
            <el-button aria-label="筛选调用记录" aria-haspopup="dialog" @click="openRecordFilters">筛选</el-button>
            <el-button :icon="Refresh" :loading="recordsLoading" @click="loadRecords">刷新</el-button>
          </div>
        </div>
      </template>

      <PrismOptionsDialog v-model="filtersVisible" title="筛选调用记录">
        <div class="record-filter-fields">
          <label>
            <span>Agent</span>
            <el-select v-model="filterDraft.agentName" aria-label="调用记录 Agent" placeholder="全部 Agent" clearable filterable>
              <el-option v-for="agent in runtimeAgents" :key="agent.code" :label="agent.name" :value="agent.code" />
            </el-select>
          </label>
          <label>
            <span>触发类型</span>
            <el-select v-model="filterDraft.triggerType" aria-label="触发类型" placeholder="全部类型" clearable>
              <el-option v-for="type in triggerTypes" :key="type" :label="triggerTypeLabel(type)" :value="type" />
            </el-select>
          </label>
        </div>
        <template #footer>
          <el-button @click="filtersVisible = false">取消</el-button>
          <el-button type="primary" @click="applyRecordFilters">应用</el-button>
        </template>
      </PrismOptionsDialog>

      <el-table
        v-loading="recordsLoading"
        :data="records"
        stripe
        empty-text="暂无 Skill 调用记录"
        max-height="480"
      >
        <el-table-column label="Agent" width="160">
          <template #default="{ row }">
            <code class="rec-agent">{{ row.agent_name }}</code>
          </template>
        </el-table-column>
        <el-table-column label="Skill" min-width="200">
          <template #default="{ row }">
            <code class="rec-skill">{{ row.skill_name }}</code>
          </template>
        </el-table-column>
        <el-table-column label="触发类型" width="100">
          <template #default="{ row }">
            <el-tag size="small" :type="triggerTypeTag(row.trigger_type)">
              {{ triggerTypeLabel(row.trigger_type) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="效果" width="100">
          <template #default="{ row }">
            <span :class="effectClass(row.effect)">{{ row.effect || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="耗时" width="100">
          <template #default="{ row }">{{ row.duration_ms ? `${row.duration_ms}ms` : '-' }}</template>
        </el-table-column>
        <el-table-column label="触发来源" min-width="220" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="text-muted">{{ row.trigger_source || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column label="输出摘要" min-width="240" show-overflow-tooltip>
          <template #default="{ row }">{{ row.output_summary || '-' }}</template>
        </el-table-column>
        <el-table-column label="时间" width="170">
          <template #default="{ row }">{{ row.create_time ? formatDateTime(row.create_time) : '-' }}</template>
        </el-table-column>
      </el-table>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'

import { Refresh } from '@element-plus/icons-vue'
import { formatDateTime } from '@/utils/format'
import PrismLoading from '@/components/common/PrismLoading.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { useAgentChatScope } from '@/composables/useAgentChatScope'
import { useUserStore } from '@/stores/user'
import { getToken } from '@/utils/token'
import { ElMessage } from 'element-plus/es/components/message/index'
import {
  listRuntimeAgents,
  listAgentSkills,
  invokeAgentSkill,
  listSkillRecords,
} from '@/api/agent'
import type {
  AgentRuntimeOut,
  AgentSkillRecordOut,
  SkillMetaOut,
  SkillInvokeOut,
  SkillType,
} from '@/types/agent'

/**
 * Skill 类型中文标签
 * @param t - Skill 类型
 * @returns 中文标签
 */
function skillTypeLabel(t: SkillType): string {
  return t === 'self_improvement' ? '自我进化' : '主动监测'
}

/**
 * 触发类型中文标签
 * @param t - 触发类型
 * @returns 中文标签
 */
function triggerTypeLabel(t: string): string {
  const map: Record<string, string> = {
    manual: '手动',
    scheduled: '定时',
    event: '事件',
    orchestrator: '调度',
  }
  return map[t] ?? t
}

/**
 * 触发类型 el-tag type
 * @param t - 触发类型
 * @returns el-tag type
 */
function triggerTypeTag(t: string): 'primary' | 'success' | 'warning' | 'info' | 'danger' {
  const map: Record<string, 'primary' | 'success' | 'warning' | 'info' | 'danger'> = {
    manual: 'warning',
    scheduled: 'info',
    event: 'primary',
    orchestrator: 'success',
  }
  return map[t] ?? 'info'
}

/**
 * 效果标记样式类
 * @param e - 效果标记
 * @returns CSS 类名
 */
function effectClass(e?: string | null): string {
  if (e === 'success') return 'gate-ok'
  if (e === 'failed') return 'gate-bad'
  if (e === 'no_change') return 'text-muted'
  return ''
}

interface SkillDraft {
  action: string
  paramsJson: string
  pending: boolean
  result: SkillInvokeOut | null
}

const userStore = useUserStore()
const selectedAgentName = ref('')
const scope = useAgentChatScope(() => userStore.profile?.id, () => userStore.token, () => selectedAgentName.value)
const runtimeAgents = ref<AgentRuntimeOut[]>([])
const loading = ref(false)
const agentSkills = ref<Array<{ meta: SkillMetaOut; draft: SkillDraft }>>([])
const draftsByAgent = new Map<string, Map<string, SkillDraft>>()
const skillsLoading = ref(false)
const skillsError = ref('')
let skillRead = 0
let refreshRead = 0

const records = ref<AgentSkillRecordOut[]>([])
const recordsLoading = ref(false)
const recordsLimit = 30
const triggerTypes = ['manual', 'scheduled', 'event', 'orchestrator']
const filtersVisible = ref(false)
const recordFilter = reactive({ agentName: '', triggerType: '' })
const filterDraft = reactive({ ...recordFilter })
const filterSummary = computed(() => [
  runtimeAgents.value.find(agent => agent.code === recordFilter.agentName)?.name ?? recordFilter.agentName,
  recordFilter.triggerType ? triggerTypeLabel(recordFilter.triggerType) : '',
].filter(Boolean).join(' · '))
let recordRead = 0

const successCount = computed(() => records.value.filter((r) => r.success).length)
const failedCount = computed(() => records.value.filter((r) => !r.success).length)
const successRatePct = computed(() => {
  if (!records.value.length) return '-'
  return `${((successCount.value / records.value.length) * 100).toFixed(1)}%`
})
const successRateClass = computed(() => {
  if (!records.value.length) return ''
  const rate = successCount.value / records.value.length
  if (rate >= 0.8) return 'ok'
  if (rate >= 0.5) return 'warn'
  return 'bad'
})

async function loadRuntimeAgents(isCurrent: () => boolean): Promise<void> {
  try {
    const agents = await listRuntimeAgents(getToken())
    if (isCurrent()) runtimeAgents.value = agents
  } catch {
    if (isCurrent()) ElMessage.error('Agent 列表读取失败')
  }
}

async function loadAgentSkills(): Promise<void> {
  const agent = selectedAgentName.value
  if (!agent) return
  const selectionIsCurrent = scope.capture()
  const request = ++skillRead
  const isCurrent = () => request === skillRead && selectionIsCurrent()
  skillsLoading.value = true
  skillsError.value = ''
  try {
    const response = await listAgentSkills(agent, getToken())
    if (!isCurrent()) return
    const drafts = draftsByAgent.get(agent) ?? new Map<string, SkillDraft>()
    draftsByAgent.set(agent, drafts)
    agentSkills.value = response.filter(meta => meta.agent_name === agent).map(meta => {
      const draft = drafts.get(meta.name) ?? reactive<SkillDraft>({
        action: '', paramsJson: '', pending: false, result: null,
      })
      drafts.set(meta.name, draft)
      return { meta, draft }
    })
  } catch {
    if (isCurrent()) skillsError.value = 'Skill 列表读取失败'
  } finally {
    if (isCurrent()) skillsLoading.value = false
  }
}

async function onInvokeSkill(sk: SkillMetaOut, draft: SkillDraft): Promise<void> {
  const agent = selectedAgentName.value
  if (agent !== sk.agent_name || !sk.invocable || skillsLoading.value || draft.pending
      || !agentSkills.value.some(card => card.meta === sk && card.draft === draft)) return
  let params: Record<string, unknown> = {}
  const json = draft.paramsJson.trim()
  try {
    if (json) params = JSON.parse(json)
  } catch {
    ElMessage.error('JSON 参数格式错误')
    return
  }
  const selectionIsCurrent = scope.capture()
  const accountIsCurrent = scope.captureAccount()
  draft.pending = true
  draft.result = null
  try {
    const result = await invokeAgentSkill(agent, sk.name, { action: draft.action || undefined, params }, getToken())
    if (!accountIsCurrent()) return
    draft.result = result
    if (selectionIsCurrent()) {
      if (result.success) ElMessage.success('Skill 调用成功')
      else ElMessage.warning(result.error || 'Skill 调用失败')
      void loadRecords()
    }
  } catch {
    if (selectionIsCurrent()) ElMessage.error('Skill 调用异常')
  } finally {
    if (accountIsCurrent()) draft.pending = false
  }
}

/**
 * 格式化调用结果数据为可读 JSON
 * @param data - 调用结果 data
 * @returns 格式化后的 JSON 字符串
 */
function prettyResult(data: unknown): string {
  if (data === null || data === undefined) return '(空)'
  try {
    return JSON.stringify(data, null, 2)
  } catch {
    return String(data)
  }
}

function openRecordFilters(): void {
  Object.assign(filterDraft, recordFilter)
  filtersVisible.value = true
}

function applyRecordFilters(): void {
  filtersVisible.value = false
  const agentName = filterDraft.agentName || ''
  const triggerType = filterDraft.triggerType || ''
  if (recordFilter.agentName === agentName && recordFilter.triggerType === triggerType) return
  Object.assign(recordFilter, { agentName, triggerType })
  records.value = []
  void loadRecords()
}

async function loadRecords(): Promise<void> {
  const accountIsCurrent = scope.captureAccount()
  const request = ++recordRead
  const isCurrent = () => request === recordRead && accountIsCurrent()
  recordsLoading.value = true
  try {
    const response = await listSkillRecords({
      agentName: recordFilter.agentName || undefined,
      triggerType: recordFilter.triggerType || undefined,
      limit: recordsLimit,
    }, getToken())
    if (isCurrent()) records.value = response
  } catch {
    if (isCurrent()) ElMessage.error('调用记录读取失败')
  } finally {
    if (isCurrent()) recordsLoading.value = false
  }
}

async function reloadAll(): Promise<void> {
  const accountIsCurrent = scope.captureAccount()
  const request = ++refreshRead
  const isCurrent = () => request === refreshRead && accountIsCurrent()
  loading.value = true
  try {
    await Promise.all([loadRuntimeAgents(isCurrent), loadRecords(), loadAgentSkills()])
  } finally {
    if (isCurrent()) loading.value = false
  }
}

watch(selectedAgentName, () => {
  agentSkills.value = []
  skillsError.value = ''
  skillsLoading.value = false
  void loadAgentSkills()
}, { flush: 'sync' })

watch([() => userStore.profile?.id, () => userStore.token], () => {
  selectedAgentName.value = ''
  draftsByAgent.clear()
  runtimeAgents.value = []
  records.value = []
  recordsLoading.value = loading.value = false
  Object.assign(recordFilter, { agentName: '', triggerType: '' })
  Object.assign(filterDraft, recordFilter)
  filtersVisible.value = false
  if (userStore.profile && userStore.token) void reloadAll()
}, { flush: 'sync' })

onMounted(reloadAll)
</script>

<style scoped lang="scss">
.skill-manager-page {
  padding: var(--spacing-lg, 24px);
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: var(--spacing-lg, 24px);

  h2 {
    margin: 0 0 4px;
    font-size: 20px;
    font-weight: 600;
  }

}

.header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.stat-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  margin-bottom: 16px;
}

.stat-card {
  .stat-label {
    font-size: 13px;
    color: var(--color-text-secondary, #909399);
  }
  .stat-value {
    font-size: 28px;
    font-weight: 600;
    margin: 6px 0 4px;
    &.ok { color: #2f9e44; }
    &.warn { color: #e8a33d; }
    &.bad { color: #e5484d; }
  }
  .stat-foot {
    font-size: 12px;
    color: var(--color-text-secondary, #909399);
  }
}

.main-card {
  margin-bottom: 16px;
}

.card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.card-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--gray-900, #161A24);
}

.card-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.agent-select { width: min(260px, 100%); }

.filter-summary {
  color: var(--el-text-color-secondary);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.record-filter-fields {
  display: grid;
  gap: 14px;

  label {
    display: grid;
    gap: 6px;
    font-size: 13px;
  }

  :deep(.el-select) { width: 100%; }
}

.read-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-block-end: 12px;
}

.skill-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 420px), 1fr));
  gap: 16px;
}

.skill-block {
  background: var(--surface-1, #fff);
  border: 1px solid var(--color-border-light, #EEF0F4);
  border-radius: 10px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;

  &.skill-self_improvement {
    border-left: 3px solid var(--brand-500, #5B58E8);
  }
  &.skill-proactive {
    border-left: 3px solid #2BBFB9;
  }
}

.skill-block-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.skill-type-badge {
  display: inline-block;
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 10.5px;
  font-weight: 600;

  &.badge-self_improvement {
    background: rgba(91, 88, 232, 0.10);
    color: var(--brand-600, #5B58E8);
  }
  &.badge-proactive {
    background: rgba(43, 191, 185, 0.12);
    color: #1A8F8A;
  }
}

.skill-block-name {
  font-size: 11.5px;
  color: var(--gray-600, #606266);
  font-family: var(--font-mono, monospace);
}

.skill-block-desc {
  margin: 0;
  font-size: 12.5px;
  color: var(--gray-700, #303133);
  line-height: 1.55;
}

.invoke-form {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  flex-wrap: wrap;
  padding-top: 6px;
  border-top: 1px dashed var(--color-border-light, #EEF0F4);
}

@media (max-width: 900px) {
  .stat-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}

@media (max-width: 520px) {
  .stat-grid { grid-template-columns: minmax(0, 1fr); gap: 10px; }
  .stat-foot { overflow-wrap: anywhere; }
  .invoke-form :deep(.el-input) { width: 100% !important; }
}

.invoke-result {
  margin-top: 6px;
  padding: 10px 12px;
  border-radius: 6px;
  font-size: 11.5px;

  &.result-ok {
    background: rgba(47, 158, 68, 0.06);
    border: 1px solid rgba(47, 158, 68, 0.20);
  }
  &.result-bad {
    background: rgba(229, 72, 77, 0.06);
    border: 1px solid rgba(229, 72, 77, 0.20);
  }
}

.result-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}

.result-status {
  font-weight: 600;
}

.result-effect,
.result-duration,
.result-record {
  font-size: 10.5px;
  color: var(--gray-500, #909399);
  font-family: var(--font-mono, monospace);
}

.result-json {
  margin: 6px 0 0;
  padding: 8px 10px;
  background: #f6f7f9;
  border-radius: 4px;
  font-family: var(--font-mono, monospace);
  font-size: 10.5px;
  color: var(--gray-700, #303133);
  overflow-x: auto;
  max-height: 180px;
  overflow-y: auto;
  white-space: pre-wrap;
  word-break: break-all;
}

.result-error {
  margin: 4px 0 0;
  color: #e5484d;
  word-break: break-all;
}

.rec-agent,
.rec-skill {
  font-size: 11.5px;
  font-family: var(--font-mono, monospace);
}

.rec-agent { color: var(--gray-600, #606266); }
.rec-skill { color: var(--brand-600, #5B58E8); }

.text-muted { color: var(--color-text-secondary, #909399); }
.gate-ok, .ok { color: #2f9e44; }
.gate-bad, .bad { color: #e5484d; }
.warn { color: #e8a33d; }
</style>
