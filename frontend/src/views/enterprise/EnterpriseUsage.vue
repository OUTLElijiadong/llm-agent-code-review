<template>
  <section class="usage" :aria-busy="loading || quotaLoading">
    <div class="heading">
      <div class="heading-copy">
        <h2>企业 Token 用量</h2>
        <p v-if="validScope" class="applied-scope" data-testid="usage-applied-scope">
          已用范围：{{ appliedScopeSummary }}
        </p>
      </div>
      <div class="heading-actions">
        <button
          type="button"
          data-action="open-usage-options"
          aria-haspopup="dialog"
          :aria-label="`更改统计范围与时间，当前：${appliedScopeSummary}`"
          :disabled="!validScope"
          @click="openOptions"
        >筛选范围</button>
        <button data-action="refresh-usage" type="button" :disabled="loading || !validScope" @click="refreshUsage">刷新</button>
      </div>
    </div>
    <PrismOptionsDialog :model-value="optionsVisible" title="统计范围与时间" @update:model-value="onOptionsVisibleChange">
      <form class="usage-options-form" @submit.prevent>
        <span class="field">
          <label for="usage-group">统计小组</label>
          <select id="usage-group" v-model.number="draftGroupId">
            <option v-if="isAdmin" :value="0">整个企业</option>
            <option v-for="group in managedGroups" :key="group.id" :value="group.id">{{ group.name }}</option>
          </select>
        </span>
        <span class="field">
          <label for="usage-member">成员</label>
          <select id="usage-member" v-model.number="draftMemberId" :disabled="draftMembersLoading">
            <option :value="0">全部成员</option>
            <option v-for="member in draftActiveMembers" :key="member.user_id" :value="member.user_id">{{ member.display_name }}</option>
            <optgroup v-if="draftHistoricalMembers.length" label="历史成员">
              <option v-for="id in draftHistoricalMembers" :key="id" :value="id">{{ draftGroupId ? '已移组成员' : '已移出成员' }} #{{ id }}</option>
            </optgroup>
          </select>
        </span>
        <p v-if="draftMembersLoading" class="muted" role="status">正在加载小组成员…</p>
        <p v-if="draftMembersError" class="error" role="alert">
          {{ draftMembersError }}
          <button type="button" class="inline-retry" @click="retryDraftGroupMembers">重试</button>
        </p>
        <div v-if="directoryHasMore || canLoadMoreDraftHistory" class="dialog-more-actions">
          <button v-if="directoryHasMore" type="button" @click="emit('load-more-members')">加载更多成员</button>
          <button v-if="canLoadMoreDraftHistory" type="button" data-action="more-usage-history" :disabled="loading"
            @click="loadMoreHistory">加载更多历史成员</button>
        </div>
        <span class="field">
          <label for="usage-period">时间（UTC）</label>
          <select id="usage-period" v-model.number="draftDays">
            <option :value="7">最近 7 天</option>
            <option :value="30">最近 30 天</option>
            <option :value="90">最近 90 天</option>
          </select>
        </span>
      </form>
      <template #footer>
        <ElButton @click="closeOptions">取消</ElButton>
        <ElButton type="primary" :disabled="!canApplyOptions || !draftDirty" @click="applyOptions">应用</ElButton>
      </template>
    </PrismOptionsDialog>
    <section class="quota" aria-labelledby="quota-heading">
      <div class="section-heading"><h3 id="quota-heading">月度积分额度 <span class="quota-context">已计量调用</span></h3>
        <span class="field"><label for="quota-period">额度月份</label>
        <select id="quota-period" v-model="quotaPeriod"><option v-for="period in quotaPeriods" :key="period" :value="period">{{ period }}</option></select></span>
      </div>
      <p v-if="quotaError" class="error" role="alert">{{ quotaError }}</p>
      <p v-if="quotaStatus" role="status">{{ quotaStatus }}</p>
      <p v-if="quotaPeriodNotice" role="status">{{ quotaPeriodNotice }}</p>
      <form class="quota-form" @submit.prevent="saveLimit">
        <span class="field"><label for="quota-scope">设置范围</label>
        <select id="quota-scope" v-model="quotaScope">
          <option v-if="isAdmin" value="enterprise">整个企业</option>
          <option value="group">小组</option><option value="member">成员</option>
        </select></span>
        <span class="field"><label for="quota-group">目标小组</label>
        <select id="quota-group" v-model.number="quotaGroupId" :disabled="!isAdmin && managedGroups.length === 1">
          <option v-if="isAdmin" :value="0">企业范围</option>
          <option v-for="group in managedGroups" :key="group.id" :value="group.id">{{ group.name }}</option>
        </select></span>
        <span v-if="quotaScope === 'member'" class="field"><label for="quota-member">目标成员</label>
        <select id="quota-member" v-model.number="quotaMemberId">
          <option :value="0">选择成员</option>
          <option v-for="member in quotaMembers" :key="member.user_id" :value="member.user_id">
            {{ member.display_name || `成员 ${member.user_id}` }}
          </option>
        </select></span>
        <span class="field"><label for="quota-credits">每月积分</label>
        <input id="quota-credits" v-model.number="quotaCredits" type="number" min="0" max="100000000" step="1" required @input="quotaPeriodNotice = ''" /></span>
        <button type="submit" :disabled="savingLimit || !canSaveLimit">{{ savingLimit ? '保存中…' : '保存额度' }}</button>
      </form>
      <p v-if="validScope && !quotaLoading && !quotaError && !limits.length" class="muted">该月份尚未设置企业、小组或成员额度。</p>
      <p v-if="quotaLoading && !limits.length" role="status">正在加载月度额度…</p>
      <div v-if="limits.length" class="table-wrap"><table><thead><tr><th>范围</th><th>已用</th><th>预占</th><th>上限</th><th>剩余</th></tr></thead>
        <tbody><tr v-for="limit in limits" :key="`${limit.scope}:${limit.group_id || 0}:${limit.member_id || 0}`">
          <td>{{ limitTitle(limit) }}</td><td>{{ credits(limit.used_milli) }}</td><td>{{ credits(limit.reserved_milli) }}</td>
          <td>{{ credits(limit.limit_milli) }}</td><td>{{ credits(limit.remaining_milli) }}</td>
        </tr></tbody></table></div>
    </section>
    <p v-if="!validScope" class="notice">暂无可查看的小组。</p>
    <p v-if="loading && !usage" role="status">正在加载用量…</p>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <template v-if="usage">
      <p class="usage-period">已计量调用 · UTC</p>
      <div class="summary"><span>已记录合计：<strong>{{ number(totals.input + totals.output) }}</strong></span>
        <span>模型扣费积分：<strong>{{ credits(totals.modelChargedMilli) }}</strong></span>
        <span>未知用量调用：<strong>{{ number(totals.unknown) }}</strong></span>
        <span>待结算调用：<strong>{{ number(totals.pending) }}</strong></span></div>
      <p v-if="totals.searchUnknownCalls || totals.fetchUnknownCalls || totals.searchPendingCalls || totals.fetchPendingCalls"
        class="pending-tools" role="status">工具调用有未知或待结算记录，详情见下方。</p>
      <div ref="chartElement" class="chart" role="img" aria-label="每日已记录 Token 趋势；详细数据见下表" />
      <details class="usage-details">
        <summary>详细数据</summary>
        <p class="caption">{{ usage.scope_note }}；按 UTC 自然日统计。独立 Search/Fetch 按成功请求计费；模型响应内的工具计数单独展示。未知调用保持额度冻结。</p>
        <div class="summary detail-summary"><span>已记录输入：<strong>{{ number(totals.input) }}</strong></span>
        <span>已记录输出：<strong>{{ number(totals.output) }}</strong></span>
        <span>独立 Search 成功 / 扣费：<strong>{{ number(totals.searchSuccessCalls) }} / {{ credits(totals.searchChargedMilli) }}</strong></span>
        <span>独立 Search 未知（冻结）：<strong>{{ number(totals.searchUnknownCalls) }} / {{ credits(totals.searchUnknownMilli) }}</strong></span>
        <span>独立 Search 待处理（冻结）：<strong>{{ number(totals.searchPendingCalls) }} / {{ credits(totals.searchPendingMilli) }}</strong></span>
        <span>独立 Search 明确不计费：<strong>{{ number(totals.searchNotBillableCalls) }}</strong></span>
        <span>独立 Fetch 成功 / 扣费：<strong>{{ number(totals.fetchSuccessCalls) }} / {{ credits(totals.fetchChargedMilli) }}</strong></span>
        <span>独立 Fetch 未知（冻结）：<strong>{{ number(totals.fetchUnknownCalls) }} / {{ credits(totals.fetchUnknownMilli) }}</strong></span>
        <span>独立 Fetch 待处理（冻结）：<strong>{{ number(totals.fetchPendingCalls) }} / {{ credits(totals.fetchPendingMilli) }}</strong></span>
        <span>独立 Fetch 明确不计费：<strong>{{ number(totals.fetchNotBillableCalls) }}</strong></span>
        <span>模型内工具计数请求：<strong>{{ number(totals.toolUsageReportedCalls) }}</strong></span></div>
      <div class="table-wrap"><table><thead><tr><th>日期（UTC）</th><th>输入</th><th>输出</th><th>模型扣费积分</th><th>未知模型调用</th><th>待结算模型调用</th><th>独立 Search 成功 / 未知 / 待处理</th><th>Search 扣费 / 不计费</th><th>独立 Fetch 成功 / 未知 / 待处理</th><th>Fetch 扣费 / 不计费</th><th>模型内 Search / Fetch（计数请求）</th></tr></thead>
        <tbody><tr v-for="day in [...usage.items].reverse()" :key="day.date"><td>{{ day.date }}</td><td>{{ number(day.input_tokens) }}</td><td>{{ number(day.output_tokens) }}</td><td>{{ credits(day.charged_milli) }}</td><td>{{ number(day.unknown_calls) }}</td><td>{{ number(day.pending_calls) }}</td>
          <td>{{ number(day.search_success_calls) }} / {{ number(day.search_unknown_calls) }} / {{ number(day.search_pending_calls) }}</td>
          <td>{{ credits(day.search_charged_milli) }} / {{ number(day.search_not_billable_calls) }}</td>
          <td>{{ number(day.fetch_success_calls) }} / {{ number(day.fetch_unknown_calls) }} / {{ number(day.fetch_pending_calls) }}</td>
          <td>{{ credits(day.fetch_charged_milli) }} / {{ number(day.fetch_not_billable_calls) }}</td>
          <td>{{ number(day.server_tool_search_calls) }} / {{ number(day.server_tool_fetch_calls) }}（{{ number(day.server_tool_usage_reported_calls) }} 次）</td></tr></tbody></table></div>
      </details>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { ElButton } from 'element-plus/es/components/button/index'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { getEnterpriseLimits, getEnterpriseUsage, setEnterpriseLimit, type EnterpriseMonthlyLimit, type EnterpriseUsageTrend } from '@/api/personalUsage'
import { listEnterpriseGroupMembers, type EnterpriseDirectoryMember, type EnterpriseGroup, type EnterpriseGroupMember } from '@/api/enterprise'
import { getToken } from '@/utils/token'

echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer])
const props = defineProps<{ enterpriseId: number; role: 'owner' | 'admin' | 'member';
  groups: EnterpriseGroup[]; directory: EnterpriseDirectoryMember[]; directoryHasMore?: boolean }>()
const emit = defineEmits<{ 'access-lost': []; 'load-more-members': [] }>()
const usagePeriods = [7, 30, 90] as const
const isAdmin = computed(() => props.role === 'owner' || props.role === 'admin')
const managedGroups = computed(() => props.groups.filter(group => group.enterprise_id === props.enterpriseId
  && (isAdmin.value || group.my_role === 'leader')))
const groupId = ref(0), memberId = ref(0), days = ref(30)
const validScope = computed(() => isAdmin.value || managedGroups.value.some(group => group.id === groupId.value))
const usage = ref<EnterpriseUsageTrend | null>(null), loading = ref(false), error = ref('')
const chartElement = ref<HTMLElement | null>(null)
let chart: echarts.EChartsType | null = null
let observer: ResizeObserver | null = null
let generation = 0
let lastUsageScope = ''
let lastUsageToken: ReturnType<typeof getToken> | undefined
let lastUsageMember = 0
let displayedUsageMember = 0
const historyIds = ref<number[]>([])
const historyNextAfter = ref<number | null>(null)
let historyWindow: string | null = null
interface HistoryContext {
  enterpriseId: number
  groupId: number
  days: number
  window: string
}
const historyContext = ref<HistoryContext | null>(null)
const number = (n: number) => n.toLocaleString('zh-CN')
const credits = (milli: number) => (milli / 1000).toLocaleString('zh-CN', { maximumFractionDigits: 3 })
function currentShanghaiPeriod() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit' }).formatToParts()
  return `${parts.find(part => part.type === 'year')?.value}-${parts.find(part => part.type === 'month')?.value}`
}
function addMonth(period: string) {
  const [year, month] = period.split('-').map(Number)
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`
}
const currentPeriod = ref(currentShanghaiPeriod())
const quotaPeriods = computed(() => [currentPeriod.value, addMonth(currentPeriod.value)])
const quotaPeriod = ref(currentPeriod.value)
const quotaScope = ref<'enterprise' | 'group' | 'member'>('enterprise')
const quotaGroupId = ref(0)
const quotaMemberId = ref(0)
const quotaCredits = ref<number | null>(null)
const quotaLoading = ref(false)
const savingLimit = ref(false)
const quotaError = ref('')
const quotaStatus = ref('')
const quotaPeriodNotice = ref('')
const limits = ref<EnterpriseMonthlyLimit[]>([])
const groupMembers = ref<EnterpriseGroupMember[]>([])
let quotaGeneration = 0
const quotaMembers = computed(() => {
  const source = quotaGroupId.value
    ? groupMembers.value.map(item => ({ user_id: item.user_id,
        display_name: props.directory.find(person => person.user_id === item.user_id)?.display_name }))
    : props.directory
  return source.filter(member => member.user_id !== 0)
})
const usageGroupMembers = ref<EnterpriseGroupMember[]>([])
const usageGroupMembersLoadedKey = ref('')
let usageMemberGeneration = 0
const usageMembers = computed(() => {
  if (!groupId.value && isAdmin.value) return props.directory
  return usageGroupMembers.value.map(item => ({
    user_id: item.user_id,
    display_name: props.directory.find(person => person.user_id === item.user_id)?.display_name || `成员 ${item.user_id}`,
  }))
})
const historyMatchesCurrent = computed(() =>
  historyContext.value !== null
  && historyContext.value.enterpriseId === props.enterpriseId
  && historyContext.value.groupId === groupId.value
  && historyContext.value.days === days.value,
)
const historicalUsageMembers = computed(() => {
  if (!historyMatchesCurrent.value) return []
  const activeIds = new Set(usageMembers.value.map(member => member.user_id))
  return historyIds.value.filter(id => !activeIds.has(id))
})
const appliedGroupLabel = computed(() => {
  if (!groupId.value && isAdmin.value) return '整个企业'
  return managedGroups.value.find(group => group.id === groupId.value)?.name || `小组 ${groupId.value}`
})
const appliedMemberLabel = computed(() => {
  if (!memberId.value) return '全部成员'
  const active = usageMembers.value.find(member => member.user_id === memberId.value)
  if (active) return active.display_name
  return `${groupId.value ? '已移组成员' : '已移出成员'} #${memberId.value}`
})
const appliedScopeSummary = computed(() =>
  `${appliedGroupLabel.value} · ${appliedMemberLabel.value} · 最近 ${days.value} 天（UTC）`,
)

const optionsVisible = ref(false)
const draftGroupId = ref(0)
const draftMemberId = ref(0)
const draftDays = ref(30)
const draftGroupMembers = ref<EnterpriseGroupMember[]>([])
const draftMembersLoading = ref(false)
const draftMembersError = ref('')
const draftMembersLoadedKey = ref('')
let dialogGeneration = 0
let draftMemberRequestSeq = 0
let initializingDraft = false
let openedUsageToken: ReturnType<typeof getToken> | undefined

const draftActiveMembers = computed(() => {
  if (!draftGroupId.value && isAdmin.value) return props.directory
  if (draftMembersLoadedKey.value !== `${props.enterpriseId}:${draftGroupId.value}`) return []
  return draftGroupMembers.value.map(item => ({
    user_id: item.user_id,
    display_name: props.directory.find(person => person.user_id === item.user_id)?.display_name || `成员 ${item.user_id}`,
  }))
})
const historyMatchesDraft = computed(() =>
  historyContext.value !== null
  && historyContext.value.enterpriseId === props.enterpriseId
  && historyContext.value.groupId === draftGroupId.value
  && historyContext.value.days === draftDays.value,
)
const draftHistoricalMembers = computed(() => {
  if (!historyMatchesDraft.value) return []
  const activeIds = new Set(draftActiveMembers.value.map(member => member.user_id))
  return historyIds.value.filter(id => !activeIds.has(id))
})
const canLoadMoreDraftHistory = computed(() =>
  historyNextAfter.value !== null
  && historyMatchesDraft.value
  && draftGroupId.value === groupId.value
  && draftDays.value === days.value,
)
const validDraftGroup = computed(() =>
  (isAdmin.value && draftGroupId.value === 0)
  || managedGroups.value.some(group => group.id === draftGroupId.value),
)
const validDraftPeriod = computed(() => usagePeriods.includes(draftDays.value as (typeof usagePeriods)[number]))
function isDraftActiveMember(id: number) {
  return id > 0 && draftActiveMembers.value.some(member => member.user_id === id)
}
const validDraftMember = computed(() => {
  if (!validDraftGroup.value) return false
  if (draftMemberId.value === 0) return true
  if (isDraftActiveMember(draftMemberId.value)) return true
  return draftHistoricalMembers.value.includes(draftMemberId.value)
})
const canApplyOptions = computed(() =>
  validScope.value && validDraftGroup.value && validDraftPeriod.value && validDraftMember.value,
)
const draftDirty = computed(() =>
  draftGroupId.value !== groupId.value
  || draftMemberId.value !== memberId.value
  || draftDays.value !== days.value,
)

const canSaveLimit = computed(() => (quotaScope.value !== 'member' || quotaMemberId.value > 0)
  && (quotaScope.value !== 'group' || quotaGroupId.value > 0))
const totals = computed(() => (usage.value?.items || []).reduce((sum, item) => ({
  input: sum.input + item.input_tokens, output: sum.output + item.output_tokens,
  modelChargedMilli: sum.modelChargedMilli + item.charged_milli,
  unknown: sum.unknown + item.unknown_calls, pending: sum.pending + item.pending_calls,
  searchSuccessCalls: sum.searchSuccessCalls + item.search_success_calls,
  searchChargedMilli: sum.searchChargedMilli + item.search_charged_milli,
  searchUnknownCalls: sum.searchUnknownCalls + item.search_unknown_calls,
  searchUnknownMilli: sum.searchUnknownMilli + item.search_unknown_milli,
  searchPendingCalls: sum.searchPendingCalls + item.search_pending_calls,
  searchPendingMilli: sum.searchPendingMilli + item.search_pending_milli,
  searchNotBillableCalls: sum.searchNotBillableCalls + item.search_not_billable_calls,
  fetchSuccessCalls: sum.fetchSuccessCalls + item.fetch_success_calls,
  fetchChargedMilli: sum.fetchChargedMilli + item.fetch_charged_milli,
  fetchUnknownCalls: sum.fetchUnknownCalls + item.fetch_unknown_calls,
  fetchUnknownMilli: sum.fetchUnknownMilli + item.fetch_unknown_milli,
  fetchPendingCalls: sum.fetchPendingCalls + item.fetch_pending_calls,
  fetchPendingMilli: sum.fetchPendingMilli + item.fetch_pending_milli,
  fetchNotBillableCalls: sum.fetchNotBillableCalls + item.fetch_not_billable_calls,
  toolUsageReportedCalls: sum.toolUsageReportedCalls + item.server_tool_usage_reported_calls,
}), { input: 0, output: 0, modelChargedMilli: 0, unknown: 0, pending: 0,
  searchSuccessCalls: 0, searchChargedMilli: 0, searchUnknownCalls: 0, searchUnknownMilli: 0,
  searchPendingCalls: 0, searchPendingMilli: 0, searchNotBillableCalls: 0,
  fetchSuccessCalls: 0, fetchChargedMilli: 0, fetchUnknownCalls: 0, fetchUnknownMilli: 0,
  fetchPendingCalls: 0, fetchPendingMilli: 0, fetchNotBillableCalls: 0, toolUsageReportedCalls: 0 }))

function clearUsage() {
  observer?.disconnect()
  observer = null
  chart?.dispose()
  chart = null
  usage.value = null
}

function clearHistory() {
  historyIds.value = []
  historyNextAfter.value = null
  historyWindow = null
  historyContext.value = null
}

function usageWindow({ items }: EnterpriseUsageTrend) {
  return `${items[0]?.date ?? ''}:${items[items.length - 1]?.date ?? ''}`
}

function accessDenied(cause: unknown) {
  const code = typeof cause === 'object' && cause !== null && 'code' in cause ? Number(cause.code) : 0
  return (code >= 40300 && code < 40500) || code === 403 || code === 404
}

function reconcileDraftMember() {
  if (!draftMemberId.value) return
  if (isDraftActiveMember(draftMemberId.value)) return
  if (draftHistoricalMembers.value.includes(draftMemberId.value)) return
  draftMemberId.value = 0
}

function closeOptions() {
  ++dialogGeneration
  ++draftMemberRequestSeq
  initializingDraft = true
  optionsVisible.value = false
  draftMembersLoading.value = false
  draftMembersError.value = ''
  draftGroupMembers.value = []
  draftMembersLoadedKey.value = ''
  openedUsageToken = undefined
  initializingDraft = false
}

function onOptionsVisibleChange(visible: boolean) {
  if (!visible) closeOptions()
}

async function loadDraftGroupMembers(targetGroupId: number) {
  const requestSeq = ++draftMemberRequestSeq
  const currentDialogGen = dialogGeneration
  const token = getToken()
  const enterpriseId = props.enterpriseId
  const role = props.role
  draftMembersError.value = ''
  draftGroupMembers.value = []
  draftMembersLoadedKey.value = ''
  if (!optionsVisible.value || !validScope.value || targetGroupId <= 0
    || !managedGroups.value.some(group => group.id === targetGroupId)
    || (openedUsageToken !== undefined && token !== openedUsageToken)) {
    draftMembersLoading.value = false
    return
  }
  const isCurrentDraft = () =>
    optionsVisible.value
    && currentDialogGen === dialogGeneration
    && requestSeq === draftMemberRequestSeq
    && token === getToken()
    && (openedUsageToken === undefined || token === openedUsageToken)
    && enterpriseId === props.enterpriseId
    && role === props.role
    && targetGroupId === draftGroupId.value
    && managedGroups.value.some(group => group.id === targetGroupId)
  draftMembersLoading.value = true
  try {
    const members = await listEnterpriseGroupMembers(enterpriseId, targetGroupId, token)
    if (!isCurrentDraft()) return
    draftGroupMembers.value = members
    draftMembersLoadedKey.value = `${enterpriseId}:${targetGroupId}`
    reconcileDraftMember()
  } catch (cause) {
    if (!isCurrentDraft()) return
    if (accessDenied(cause)) {
      clearDeniedUsage()
    } else {
      draftMembersError.value = '小组成员加载失败，请重试。'
      if (draftMemberId.value > 0 && !draftHistoricalMembers.value.includes(draftMemberId.value)) {
        draftMemberId.value = 0
      }
    }
  } finally {
    if (currentDialogGen === dialogGeneration && requestSeq === draftMemberRequestSeq) {
      draftMembersLoading.value = false
    }
  }
}

function retryDraftGroupMembers() {
  if (draftGroupId.value > 0) void loadDraftGroupMembers(draftGroupId.value)
}

function openOptions() {
  if (!validScope.value) return
  initializingDraft = true
  ++dialogGeneration
  ++draftMemberRequestSeq
  openedUsageToken = getToken()
  draftGroupId.value = groupId.value
  draftMemberId.value = memberId.value
  draftDays.value = days.value
  draftMembersError.value = ''
  draftMembersLoading.value = false
  const groupKey = `${props.enterpriseId}:${draftGroupId.value}`
  if (!draftGroupId.value && isAdmin.value) {
    draftGroupMembers.value = []
    draftMembersLoadedKey.value = groupKey
  } else if (usageGroupMembersLoadedKey.value === groupKey) {
    draftGroupMembers.value = usageGroupMembers.value
    draftMembersLoadedKey.value = groupKey
  } else {
    draftGroupMembers.value = []
    draftMembersLoadedKey.value = ''
  }
  optionsVisible.value = true
  initializingDraft = false
  if (draftGroupId.value > 0 && draftMembersLoadedKey.value !== groupKey) {
    void loadDraftGroupMembers(draftGroupId.value)
  }
}

function applyOptions() {
  if (!optionsVisible.value || !canApplyOptions.value) return
  if (openedUsageToken !== undefined && getToken() !== openedUsageToken) {
    closeOptions()
    void load(0)
    return
  }
  const nextGroup = draftGroupId.value
  const nextMember = draftMemberId.value
  const nextDays = draftDays.value
  const nextMembers = draftGroupMembers.value
  const nextMembersKey = draftMembersLoadedKey.value
  closeOptions()
  if (nextGroup === groupId.value && nextMember === memberId.value && nextDays === days.value) return
  if (nextGroup !== groupId.value || nextDays !== days.value) {
    clearHistory()
  }
  if (!nextGroup && isAdmin.value) {
    ++usageMemberGeneration
    usageGroupMembers.value = []
    usageGroupMembersLoadedKey.value = ''
  } else if (nextMembersKey === `${props.enterpriseId}:${nextGroup}`) {
    ++usageMemberGeneration
    usageGroupMembers.value = nextMembers
    usageGroupMembersLoadedKey.value = nextMembersKey
  } else {
    ++usageMemberGeneration
    usageGroupMembers.value = []
    usageGroupMembersLoadedKey.value = ''
  }
  // Commit all three atomically without reactive watchers clearing memberId.
  groupId.value = nextGroup
  memberId.value = nextMember
  days.value = nextDays
}

function clearDeniedUsage() {
  ++generation
  ++usageMemberGeneration
  closeOptions()
  loading.value = false
  usageGroupMembers.value = []
  usageGroupMembersLoadedKey.value = ''
  clearUsage()
  clearHistory()
  error.value = '当前范围的权限已变化。'
  emit('access-lost')
}

async function load(historyAfter = 0, refreshHistory = false) {
  const current = ++generation
  const token = getToken()
  const enterpriseId = props.enterpriseId, role = props.role, group = groupId.value, period = days.value
  const scope = `${enterpriseId}:${role}:${group}:${period}`
  const accountChanged = lastUsageToken !== undefined && token !== lastUsageToken
  const scopeChanged = accountChanged || scope !== lastUsageScope
  if (scopeChanged || !validScope.value) {
    clearHistory()
    historyAfter = 0
  }
  if (scopeChanged || memberId.value !== lastUsageMember || !validScope.value) clearUsage()
  lastUsageScope = scope
  lastUsageToken = token
  error.value = ''
  if (accountChanged && memberId.value) {
    memberId.value = 0
    return
  }
  lastUsageMember = memberId.value
  if (!validScope.value) { loading.value = false; return }

  const selectedMember = memberId.value
  const selectedHistorical = historicalUsageMembers.value.includes(selectedMember)
  const isCurrent = () => current === generation && token === getToken() && validScope.value
    && enterpriseId === props.enterpriseId && role === props.role && group === groupId.value
    && period === days.value && selectedMember === memberId.value
  const read = (after: number) => getEnterpriseUsage(
    enterpriseId, period, group || undefined, selectedMember || undefined, token, after,
  )
  loading.value = true
  try {
    let result = await read(historyAfter)
    if (!isCurrent()) return
    if (historyAfter && usageWindow(result) !== historyWindow) {
      clearHistory()
      historyAfter = 0
      result = await read(0)
      if (!isCurrent()) return
    }
    const nextWindow = usageWindow(result)
    const replaceHistory = refreshHistory || nextWindow !== historyWindow
    if (replaceHistory) clearHistory()
    const history = result.historical_members
    if (history && (replaceHistory || historyAfter)) {
      const pageIds = history.items.map(item => item.user_id)
      if (historyAfter === 0 && selectedMember > 0 && history.selected_user_id === selectedMember) {
        pageIds.push(selectedMember)
      }
      historyIds.value = [...new Set([...historyIds.value, ...pageIds])].sort((a, b) => a - b)
      historyNextAfter.value = history.next_after
      historyWindow = nextWindow
      historyContext.value = { enterpriseId, groupId: group, days: period, window: nextWindow }
    }
    if (optionsVisible.value && draftGroupId.value === group && draftDays.value === period && !draftMembersLoading.value) {
      reconcileDraftMember()
    }
    if (replaceHistory && selectedHistorical && !historyIds.value.includes(selectedMember)
      && !usageMembers.value.some(member => member.user_id === selectedMember)) {
      // Retain the chart while the member watcher reloads the unfiltered totals.
      lastUsageMember = 0
      memberId.value = 0
      return
    }
    usage.value = result
    displayedUsageMember = selectedMember
    await nextTick()
    if (!isCurrent() || !chartElement.value) return
    if (!chart) {
      chart = echarts.init(chartElement.value)
      if (typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(() => chart?.resize())
        observer.observe(chartElement.value)
      }
    }
    chart.setOption({ grid: { left: 58, right: 20, top: 28, bottom: 42 }, tooltip: { trigger: 'axis' },
      xAxis: { type: 'category', data: result.items.map(item => item.date.slice(5)), boundaryGap: false },
      yAxis: { type: 'value', minInterval: 1 }, series: [{ type: 'line', smooth: true,
        data: result.items.map(item => item.reported_calls ? item.input_tokens + item.output_tokens
          : (item.unknown_calls || item.pending_calls ? null : 0)) }] })
  } catch (cause) {
    if (!isCurrent()) return
    if (accessDenied(cause)) clearDeniedUsage()
    else {
      if (displayedUsageMember !== selectedMember) clearUsage()
      error.value = historyAfter ? '历史成员加载失败，请重试。' : '用量加载失败，请重试。'
    }
  } finally {
    if (current === generation) {
      if (token !== getToken()) {
        clearUsage()
        clearHistory()
      }
      loading.value = false
    }
  }
}

function loadMoreHistory() {
  if (historyNextAfter.value !== null && !loading.value) void load(historyNextAfter.value)
}

function syncQuotaPeriods(): boolean {
  const period = currentShanghaiPeriod()
  if (period !== currentPeriod.value) currentPeriod.value = period
  if (quotaPeriods.value.includes(quotaPeriod.value)) return true
  quotaPeriod.value = period
  quotaCredits.value = null
  quotaPeriodNotice.value = '月份已更新，请重新输入额度。'
  return false
}
function refreshUsage() {
  const previousPeriod = quotaPeriod.value
  const sameAccount = lastUsageToken === getToken()
  if (!sameAccount) closeOptions()
  syncQuotaPeriods()
  void load(0, true)
  // A period change triggers the existing quota watcher. Otherwise refresh it
  // explicitly, including after a failed request, without issuing two reads.
  if (quotaPeriod.value === previousPeriod) void loadLimits(sameAccount)
  void loadUsageGroupMembers(sameAccount)
}
async function loadLimits(keepVisible = false) {
  const current = ++quotaGeneration
  const token = getToken()
  if (!keepVisible) {
    limits.value = []
    groupMembers.value = []
  }
  quotaError.value = ''; quotaStatus.value = ''
  if (!validScope.value || (!isAdmin.value && !managedGroups.value.some(group => group.id === quotaGroupId.value))) {
    quotaLoading.value = false
    return
  }
  quotaLoading.value = true
  try {
    const [result, members] = await Promise.all([
      getEnterpriseLimits(props.enterpriseId, quotaPeriod.value, isAdmin.value ? undefined : quotaGroupId.value, token),
      quotaGroupId.value ? listEnterpriseGroupMembers(props.enterpriseId, quotaGroupId.value, token) : Promise.resolve([]),
    ])
    if (current !== quotaGeneration || token !== getToken()) return
    limits.value = result.items
    groupMembers.value = members
  } catch (cause) {
    if (current !== quotaGeneration || token !== getToken()) return
    if (accessDenied(cause)) {
      limits.value = []
      groupMembers.value = []
      quotaError.value = '当前范围的权限已变化。'; emit('access-lost')
    } else quotaError.value = '月度额度加载失败，请重试。'
  } finally { if (current === quotaGeneration) quotaLoading.value = false }
}
async function saveLimit() {
  if (!syncQuotaPeriods()) return
  if (savingLimit.value || !canSaveLimit.value || quotaCredits.value === null) return
  const requestGeneration = quotaGeneration
  const token = getToken()
  const requestEnterpriseId = props.enterpriseId
  const requestScope = quotaScope.value
  const requestPeriod = quotaPeriod.value
  const requestGroupId = requestScope === 'enterprise' ? 0 : quotaGroupId.value
  const requestMemberId = requestScope === 'member' ? quotaMemberId.value : 0
  const requestTargetName = requestScope === 'member'
    ? (props.directory.find(member => member.user_id === requestMemberId)?.display_name || `成员 ${requestMemberId}`)
    : requestGroupId ? (props.groups.find(group => group.id === requestGroupId)?.name || '上一项') : '企业'
  const sameTarget = () => requestEnterpriseId === props.enterpriseId && requestScope === quotaScope.value
    && requestPeriod === quotaPeriod.value && (requestScope === 'enterprise' || requestGroupId === quotaGroupId.value)
    && (requestScope !== 'member' || requestMemberId === quotaMemberId.value)
  const sameSelection = () => requestGeneration === quotaGeneration && sameTarget()
  savingLimit.value = true; quotaError.value = ''; quotaStatus.value = ''
  try {
    const groupIdForLimit = requestGroupId || undefined
    await setEnterpriseLimit(props.enterpriseId, {
      period: requestPeriod, scope: requestScope, limit_credits: quotaCredits.value,
      group_id: groupIdForLimit,
      member_id: requestMemberId || undefined,
    }, token)
    if (token !== getToken()) return
    if (sameSelection()) {
      await loadLimits()
      // The save is already confirmed, but its subsequent refresh may finish
      // after the user has selected another scope. Report the original target.
      if (token === getToken() && requestEnterpriseId === props.enterpriseId && !sameTarget()) {
        quotaStatus.value = `${requestTargetName}的额度已保存（${requestPeriod}）。`
      }
    } else if (requestEnterpriseId === props.enterpriseId) quotaStatus.value = `${requestTargetName}的额度已保存（${requestPeriod}）。`
  } catch (cause) {
    if (token !== getToken()) return
    if (!sameSelection()) {
      if (requestEnterpriseId === props.enterpriseId) {
        quotaError.value = `${requestTargetName}的额度保存结果未知，请切换回原范围刷新核对（${requestPeriod}）。`
      }
      return
    }
    const code = typeof cause === 'object' && cause !== null && 'code' in cause ? Number(cause.code) : 0
    if ((code >= 40300 && code < 40500) || code === 403 || code === 404) {
      quotaError.value = '当前范围的权限已变化。'; emit('access-lost')
    } else quotaError.value = '额度保存失败，请刷新确认后重试。'
  } finally { savingLimit.value = false }
}
function limitTitle(limit: EnterpriseMonthlyLimit) {
  if (limit.scope === 'enterprise') return '整个企业'
  if (limit.scope === 'group') return props.groups.find(group => group.id === limit.group_id)?.name || `小组 ${limit.group_id}`
  const member = props.directory.find(person => person.user_id === limit.member_id)
  return member?.display_name || `成员 ${limit.member_id}`
}
async function loadUsageGroupMembers(keepVisible = false) {
  const current = ++usageMemberGeneration
  const token = getToken()
  const enterpriseId = props.enterpriseId
  const targetGroupId = groupId.value
  if (!keepVisible) {
    usageGroupMembers.value = []
    usageGroupMembersLoadedKey.value = ''
  }
  if (!validScope.value || !targetGroupId) return
  try {
    const members = await listEnterpriseGroupMembers(enterpriseId, targetGroupId, token)
    if (current === usageMemberGeneration && token === getToken()
      && enterpriseId === props.enterpriseId && targetGroupId === groupId.value && validScope.value) {
      usageGroupMembers.value = members
      usageGroupMembersLoadedKey.value = `${enterpriseId}:${targetGroupId}`
    }
  } catch (cause) {
    if (current !== usageMemberGeneration || token !== getToken()
      || enterpriseId !== props.enterpriseId || targetGroupId !== groupId.value) return
    if (accessDenied(cause)) clearDeniedUsage()
    else error.value = '小组成员加载失败，请重试。'
  }
}
watch([() => props.enterpriseId, () => props.role, managedGroups], ([enterpriseId, role], previous) => {
  const firstLoad = !previous?.length
  const identityChanged = !firstLoad && (previous[0] !== enterpriseId || previous[1] !== role)
  if (firstLoad || identityChanged) {
    if (identityChanged) {
      closeOptions()
      ++usageMemberGeneration
      usageGroupMembers.value = []
      usageGroupMembersLoadedKey.value = ''
      clearUsage()
      clearHistory()
    }
    groupId.value = isAdmin.value ? 0 : (managedGroups.value[0]?.id || 0)
    memberId.value = 0
    return
  }
  if (!isAdmin.value && !managedGroups.value.some(group => group.id === groupId.value)) {
    groupId.value = managedGroups.value[0]?.id || 0
    memberId.value = 0
    ++usageMemberGeneration
    usageGroupMembers.value = []
    usageGroupMembersLoadedKey.value = ''
    clearHistory()
    clearUsage()
  } else if (isAdmin.value && groupId.value && !managedGroups.value.some(group => group.id === groupId.value)) {
    groupId.value = 0
    memberId.value = 0
    ++usageMemberGeneration
    usageGroupMembers.value = []
    usageGroupMembersLoadedKey.value = ''
    clearHistory()
    clearUsage()
  }
  if (optionsVisible.value) {
    if (!validScope.value) {
      closeOptions()
    } else if ((!isAdmin.value && !managedGroups.value.some(group => group.id === draftGroupId.value))
      || (isAdmin.value && draftGroupId.value && !managedGroups.value.some(group => group.id === draftGroupId.value))) {
      draftGroupId.value = isAdmin.value ? 0 : (managedGroups.value[0]?.id || 0)
      draftMemberId.value = 0
    }
  }
}, { immediate: true, flush: 'sync' })
watch(draftGroupId, (nextGroup, prevGroup) => {
  if (!optionsVisible.value || initializingDraft) return
  if (openedUsageToken !== undefined && getToken() !== openedUsageToken) {
    closeOptions()
    void load(0)
    return
  }
  ++draftMemberRequestSeq
  draftMembersError.value = ''
  const prevGroupKey = `${props.enterpriseId}:${prevGroup}`
  const wasActiveInPrevGroup = draftMemberId.value > 0 && (
    (!prevGroup && isAdmin.value && props.directory.some(member => member.user_id === draftMemberId.value))
    || (prevGroup > 0 && draftMembersLoadedKey.value === prevGroupKey
      && draftGroupMembers.value.some(member => member.user_id === draftMemberId.value))
  )
  if (draftMemberId.value > 0 && !wasActiveInPrevGroup) {
    draftMemberId.value = 0
  }
  if (!nextGroup && isAdmin.value) {
    draftMembersLoading.value = false
    draftGroupMembers.value = []
    draftMembersLoadedKey.value = `${props.enterpriseId}:0`
    reconcileDraftMember()
    return
  }
  if (nextGroup > 0) {
    void loadDraftGroupMembers(nextGroup)
  } else {
    draftMembersLoading.value = false
    draftGroupMembers.value = []
    draftMembersLoadedKey.value = ''
    draftMemberId.value = 0
  }
}, { flush: 'sync' })
watch(draftDays, () => {
  if (!optionsVisible.value || initializingDraft) return
  if (draftMemberId.value > 0 && !draftMembersLoading.value) {
    reconcileDraftMember()
  }
}, { flush: 'sync' })
watch([() => props.enterpriseId, () => props.role, quotaPeriod, quotaGroupId, validScope], () => { void loadLimits() }, { immediate: true })
watch(quotaGroupId, () => { quotaMemberId.value = 0 })
watch([() => props.enterpriseId, () => props.role, managedGroups], ([enterpriseId, role], previous) => {
  const firstLoad = !previous?.length
  const identityChanged = !firstLoad && (previous[0] !== enterpriseId || previous[1] !== role)
  if (firstLoad || identityChanged) {
    quotaScope.value = isAdmin.value ? 'enterprise' : 'group'
    quotaGroupId.value = isAdmin.value ? 0 : (managedGroups.value[0]?.id || 0)
    quotaMemberId.value = 0
    if (identityChanged) { quotaCredits.value = null; quotaPeriodNotice.value = '' }
    return
  }
  if (quotaGroupId.value && !managedGroups.value.some(group => group.id === quotaGroupId.value)) {
    if (quotaScope.value !== 'enterprise') quotaCredits.value = null
    quotaMemberId.value = 0
    quotaGroupId.value = isAdmin.value ? 0 : (managedGroups.value[0]?.id || 0)
  } else if (!isAdmin.value && !quotaGroupId.value && managedGroups.value.length) {
    quotaGroupId.value = managedGroups.value[0].id
  }
}, { immediate: true, flush: 'sync' })
watch([() => props.enterpriseId, () => props.role, groupId, validScope], () => {
  if (!validScope.value || !groupId.value) {
    ++usageMemberGeneration
    usageGroupMembers.value = []
    usageGroupMembersLoadedKey.value = ''
    return
  }
  if (usageGroupMembersLoadedKey.value === `${props.enterpriseId}:${groupId.value}`) return
  void loadUsageGroupMembers()
}, { immediate: true })
watch([() => props.enterpriseId, () => props.role, groupId, memberId, days, validScope], () => { void load() }, { immediate: true })
watch(quotaScope, value => { if (value !== 'member') quotaMemberId.value = 0 })
onMounted(() => {
  window.addEventListener('focus', syncQuotaPeriods)
  document.addEventListener('visibilitychange', syncQuotaPeriods)
})
onBeforeUnmount(() => {
  window.removeEventListener('focus', syncQuotaPeriods)
  document.removeEventListener('visibilitychange', syncQuotaPeriods)
  ++generation; ++quotaGeneration; ++usageMemberGeneration; ++dialogGeneration; ++draftMemberRequestSeq; clearUsage()
})
</script>

<style scoped>
.usage { padding: 20px; background: white; border: 1px solid #e9eaf3; border-radius: 14px; }
.heading,.summary,.section-heading,.quota-form,.heading-actions,.dialog-more-actions { display:flex; align-items:center; flex-wrap:wrap; gap:12px; }
.heading,.section-heading { justify-content:space-between; }
.heading-copy { display:grid; gap:4px; min-width:0; }
.applied-scope { margin:0; color:#69718a; font-size:13px; overflow-wrap:anywhere; }
.heading-actions,.dialog-more-actions { gap:8px; }
.usage-options-form { display:grid; gap:14px; }
.usage-options-form .field { display:grid; gap:6px; width:100%; }
.usage-options-form .field select { width:100%; }
.inline-retry { margin-left:8px; padding:4px 10px; font-size:12px; }
.muted { margin:0; color:#69718a; font-size:13px; }
.field { display:inline-flex; align-items:center; gap:8px; max-width:100%; } .field label { white-space:nowrap; } .field select,.field input { min-width:0; max-width:100%; }
h2 { font-size: 16px; margin:0; }.notice,.caption { color:#69718a; font-size:13px; line-height:1.6; }
.usage-period { color:#69718a; font-size:12px; margin:20px 0 8px; }
.usage-details { margin-top:12px; border-top:1px solid #e9eaf3; padding-top:12px; }
.usage-details summary { cursor:pointer; font-size:13px; font-weight:600; }
.usage-details summary:focus-visible { outline:2px solid #7379ec; outline-offset:3px; }
.pending-tools { color:#806128; font-size:13px; }
select,button:not(.el-button),input { border:1px solid #d9ddeb; background:white; border-radius:8px; padding:8px 10px; color:inherit; }
button:not(.el-button) { cursor:pointer; }
button:not(.el-button):disabled { opacity:.6; cursor:not-allowed; }
.summary { gap:18px; font-size:13px; margin-top:14px; }.summary strong { color:#3946a3; }
.quota { margin:20px 0; padding:16px; border:1px solid #e9eaf3; border-radius:12px; }.quota h3 { font-size:15px; margin:0; }
.quota-context { color:#69718a; font-size:12px; font-weight:400; }
.quota-form { margin:14px 0; }.quota-form label { font-size:13px; }.quota-form input { width:140px; }
.chart { width:100%; height:260px; }.table-wrap { overflow:auto; max-height:420px; } table { border-collapse:collapse; width:100%; text-align:left; font-size:13px; }
th,td { padding:10px; border-bottom:1px solid #eef0f5; white-space:nowrap; }.error { color:#a23434; }
button:not(.el-button):focus-visible, select:focus-visible, input:focus-visible { outline:2px solid #7379ec; outline-offset:2px; }
</style>
