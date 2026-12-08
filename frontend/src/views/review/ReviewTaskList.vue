<template>
  <div class="review-task-list-page">
    <div class="page-header">
      <h2>审查任务</h2>
      <el-button v-if="canStartReview" type="primary" @click="startReview">
        <el-icon><Plus /></el-icon>发起审查
      </el-button>
    </div>

    <el-card shadow="hover">
      <div class="filter-bar">
        <div class="status-tabs" role="group" aria-label="按状态快捷筛选">
          <button
            v-for="tab in quickStatusTabs"
            :key="tab.value || 'all'"
            type="button"
            class="status-tab-btn"
            :class="{ active: filterStatus === tab.value }"
            :aria-pressed="filterStatus === tab.value"
            :data-testid="`task-status-tab-${tab.value || 'all'}`"
            @click="selectQuickStatus(tab.value)"
          >{{ tab.label }}</button>
        </div>
        <el-input
          v-model="searchKeyword"
          data-testid="task-keyword-input"
          class="task-search-input"
          aria-label="搜索任务或项目"
          placeholder="搜索任务名或项目…"
          clearable
        />
        <el-button aria-label="筛选审查任务" aria-haspopup="dialog" @click="openFilters">筛选</el-button>
        <el-button link size="small" @click="saveCurrentTaskPreset">保存筛选</el-button>
        <span v-for="p in taskPresets" :key="p.id" class="saved-preset-chip">
          <el-button size="small" plain @click="applySavedTaskPreset(p.id)">{{ p.name }}</el-button>
          <button type="button" class="preset-remove-btn" aria-label="删除任务筛选预设" @click="deleteTaskPreset(p.id)">×</button>
        </span>
        <span v-if="filterSummary" class="filter-summary">{{ filterSummary }}</span>
        <div role="status" aria-live="polite" class="task-sync-meta">
          <span v-if="refreshing" class="sync-text">正在读取任务状态…</span>
          <span v-else-if="lastUpdatedAt" class="sync-text" :title="`最近成功读取：${formatServerTime(lastUpdatedAt, 'datetime')}`">最近成功读取：{{ formatServerTime(lastUpdatedAt, 'datetime') }}</span>
          <el-button v-if="!loadError" link size="small" :disabled="refreshing" @click="loadData()">刷新任务状态</el-button>
        </div>
      </div>
      <PrismOptionsDialog v-model="filtersVisible" title="筛选审查任务">
        <div class="dialog-filter-fields">
          <div class="dialog-filter-field">
            <span>任务状态</span>
            <el-select v-model="draft.status" aria-label="任务状态" placeholder="全部状态" clearable>
              <el-option v-for="value in statusFilterOptions" :key="value" :label="statusLabels[value]" :value="value" />
            </el-select>
          </div>
          <div class="dialog-filter-field">
            <span>项目</span>
            <el-select v-model="draft.projectId" aria-label="项目" placeholder="全部项目" clearable filterable>
              <el-option v-for="project in projects" :key="project.id" :label="project.project_name" :value="project.id" />
            </el-select>
          </div>
          <PrismDateRangeFields v-model:start="draft.start" v-model:end="draft.end" />
          <p v-if="!dateRangeValid" class="filter-error" role="status">请填写完整且有效的日期范围</p>
        </div>
        <template #footer>
          <el-button @click="filtersVisible = false">取消</el-button>
          <el-button type="primary" :disabled="!dateRangeValid" @click="applyFilters">应用</el-button>
        </template>
      </PrismOptionsDialog>

      <el-alert v-if="loadError" type="warning" :closable="false" show-icon title="任务状态刷新失败，后台最新状态尚未确认">
        <p>{{ loadError }}。保留最近成功读取的结果；自动重试间隔 {{ retryDelayMs / 1000 }} 秒。</p>
        <el-button :loading="refreshing" :disabled="refreshing" @click="loadData()">立即重试</el-button>
      </el-alert>
      <el-alert v-if="projectsError" type="warning" :closable="false" :title="projectsError">
        <el-button @click="loadProjects">重试项目筛选加载</el-button>
      </el-alert>

      <div class="task-cards" v-loading="loading" role="list" data-testid="task-cards">
        <ListSkeleton v-if="loading && !displayedTasks.length && !loadError" :rows="4" label="正在加载审查任务" />
        <EmptyState
          v-else-if="hasLoaded && !refreshing && !displayedTasks.length"
          :description="loadError ? '任务列表读取失败，请重试' : ((hasFilter || searchKeyword.trim()) ? '当前筛选条件下没有审查任务,试试放宽条件' : '还没有审查任务')"
          :action-text="loadError || hasFilter || searchKeyword.trim() || !canStartReview ? '' : '启动第一个审查'"
          :action-to="loadError || hasFilter || searchKeyword.trim() || !canStartReview ? '' : '/reviews/start'"
        />
        <article
          v-for="row in displayedTasks"
          :key="row.id"
          class="task-card"
          :class="{ 'is-risk': row.status === 'failed' || (row.status === 'success' && row.score != null && row.score < 60) }"
          :data-status="row.status"
          role="listitem"
          @click="onRowClick(row)"
        >
          <div class="tc-check-slot">
            <label v-if="canCancelReview && row.can_cancel === true" class="tc-check" @click.stop>
              <input
                type="checkbox"
                :checked="selectedRows.some((t) => t.id === row.id)"
                :aria-label="`选择 ${taskDisplayTitle(row.task_name, '任务')}`"
                @change="toggleSelect(row)"
              >
            </label>
          </div>
          <span class="tc-band" :data-status="row.status" aria-hidden="true"></span>
          <div class="tc-main">
            <div class="tc-line1">
              <button class="tc-name" type="button" @click.stop="onRowClick(row)">{{ taskDisplayTitle(row.task_name, `审查 #${row.id}`) }}</button>
              <el-tag size="small" type="info" effect="plain">{{ reviewTypeLabel(row.review_type, row.coverage?.requested_mode) }}</el-tag>
              <el-tag :type="statusType(row.status)" size="small">{{ statusLabel(row.status) }}</el-tag>
            </div>
            <div class="tc-line2 font-mono">
              <span class="tc-project">{{ row.project_name }}</span>
              <span>问题 {{ reportMetricsRestricted(row) ? '报告受限' : (row.review_type === 'sandbox_test' ? (row.report_issue_summary?.total ?? '—') : (row.total_issues ?? '—')) }}</span>
              <span>{{ formatDuration(row.duration_ms) }}</span>
              <span>{{ formatServerTime(row.create_time, 'minute') }}</span>
            </div>
            <div v-if="row.status === 'running' && row.total_files" class="tc-progress" :title="`${row.processed_files}/${row.total_files} 文件`">
              <span class="tc-progress-fill" :style="{ width: `${Math.min(100, Math.round(((row.processed_files || 0) / row.total_files) * 100))}%` }"></span>
            </div>
          </div>
          <div class="tc-score">
            <svg v-if="row.status === 'success' && !reportMetricsRestricted(row) && row.score != null" viewBox="0 0 36 36" class="tc-ring" aria-hidden="true">
              <circle cx="18" cy="18" r="15.9" fill="none" stroke="var(--gray-100, #eef0f4)" stroke-width="3.5" />
              <circle
                cx="18" cy="18" r="15.9" fill="none" stroke-width="3.5" stroke-linecap="round"
                :stroke="row.score >= 80 ? 'var(--color-success)' : row.score >= 60 ? 'var(--color-warning)' : 'var(--color-danger)'"
                :stroke-dasharray="`${Math.max(0, Math.min(100, row.score))} 100`"
                stroke-dashoffset="25"
              />
            </svg>
            <span v-if="reportMetricsRestricted(row)" class="no-score">报告受限</span>
            <span v-else-if="row.review_type === 'sandbox_test' && row.score != null" :class="scoreClass(row.score)">
              {{ row.score }}
              <small v-if="row.coverage?.coverage_status !== 'complete'" class="no-score">{{ sandboxCoverageLabel(row.coverage?.coverage_status) }}</small>
            </span>
            <span v-else-if="row.review_type === 'sandbox_test'" class="no-score">
              {{ row.coverage?.score_unavailable_reason ? '未执行检查项' : sandboxCoverageLabel(row.coverage?.coverage_status) }}
            </span>
            <span v-else-if="row.status === 'success' && row.score != null" :class="scoreClass(row.score)">{{ row.score }}</span>
            <span v-else class="no-score">未形成评分</span>
          </div>
          <div class="tc-actions" @click.stop>
            <el-button
              v-if="canCancelReview && row.can_cancel === true && row.status === 'running'"
              link type="warning" size="small"
              @click="handleCancel(row)"
            >停止</el-button>
            <el-button v-if="canCancelReview && row.can_cancel === true" link type="danger" size="small" @click="handleDelete(row)">删除</el-button>
          </div>
        </article>
      </div>

      <div v-if="canCancelReview && selectedRows.length" class="batch-bar">
        <span class="batch-info">已选 {{ selectedRows.length }} 项</span>
        <el-button
          size="small"
          type="warning"
          plain
          :disabled="!selectedRunning.length"
          :loading="batchStopping"
          @click="handleBatchStop"
        >批量停止{{ selectedRunning.length ? ` (${selectedRunning.length})` : '' }}</el-button>
        <el-button
          size="small"
          type="danger"
          plain
          :loading="batchDeleting"
          @click="handleBatchDelete"
        >批量删除</el-button>
        <el-button size="small" link @click="clearSelection">取消选择</el-button>
      </div>

      <div v-if="hasLoaded && (tasks.length > 0 || (!refreshing && !loadError))" class="pagination-wrapper" data-testid="task-pagination">
        <el-pagination
          :current-page="page"
          :page-size="pageSize"
          :total="total"
          :page-sizes="[20, 50, 100]"
          layout="total, sizes, prev, pager, next"
          @update:current-page="changePage"
          @update:page-size="changePageSize"
        />
      </div>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { useAgentPageRefresh } from '@/composables/useAgentPageRefresh'
import { taskDisplayTitle } from '@/utils/taskDisplayTitle'
import { useSavedFilters } from '@/composables/useSavedFilters'
import { ElMessage } from 'element-plus/es/components/message/index'
import EmptyState from '@/components/common/EmptyState.vue'
import ListSkeleton from '@/components/common/ListSkeleton.vue'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { readUrlQuery, syncUrlQuery } from '@/utils/urlFilters'
import PrismDateRangeFields from '@/components/common/PrismDateRangeFields.vue'
import { ref, computed, reactive, onMounted, onUnmounted, watch } from 'vue'
import { useRouter } from 'vue-router'

import { formatServerTime } from '@/utils/serverTime'
import { Plus } from '@element-plus/icons-vue'
import { getReviewTasks, deleteReviewTask, cancelReviewTask } from '@/api/review'
import { getProjects } from '@/api/project'
import type { TaskOut } from '@/types/review'
import type { ProjectOut } from '@/types/project'
import { reviewTypeLabel } from '@/constants/reviewType'
import { confirmDanger } from '@/composables/useDangerConfirm'
import { useUserStore } from '@/stores/user'

const router = useRouter()
const userStore = useUserStore()

const loading = ref(false)
const refreshing = ref(false)
const hasLoaded = ref(false)
const loadError = ref('')
const projectsError = ref('')
const lastUpdatedAt = ref('')
const retryDelayMs = ref(4000)
const tasks = ref<TaskOut[]>([])
const projects = ref<ProjectOut[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const _initTaskQuery = readUrlQuery()
const _initTaskProj = Number(_initTaskQuery.get('project_id'))
const filterStatus = ref(_initTaskQuery.get('status') || '')
const searchKeyword = ref(_initTaskQuery.get('keyword') || '')
const filterProjectId = ref<number | null>(Number.isInteger(_initTaskProj) && _initTaskProj > 0 ? _initTaskProj : null)
const dateRange = ref<[string, string] | null>(
  _initTaskQuery.get('start') && _initTaskQuery.get('end')
    ? [_initTaskQuery.get('start')!, _initTaskQuery.get('end')!]
    : null,
)
const filtersVisible = ref(false)
const quickStatusTabs = [
  { value: '', label: '全部' },
  { value: 'running', label: '进行中' },
  { value: 'success', label: '已完成' },
  { value: 'failed', label: '失败' },
  { value: 'pending', label: '待处理' },
] as const
const displayedTasks = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase()
  if (!kw) return tasks.value
  return tasks.value.filter((row) => {
    const title = taskDisplayTitle(row.task_name, `审查 #${row.id}`).toLowerCase()
    const proj = String(row.project_name || '').toLowerCase()
    return title.includes(kw) || proj.includes(kw)
  })
})
function selectQuickStatus(nextStatus: string) {
  if (filterStatus.value === nextStatus) return
  filterStatus.value = nextStatus
  draft.status = nextStatus
  selectedRows.value = []
  page.value = 1
  void loadData()
}
const statusFilterOptions = ['pending', 'running', 'success', 'failed', 'cancelled'] as const
const draft = reactive({ projectId: null as number | null, start: '', end: '', status: '' })
const dateRangeValid = computed(() => draft.start === '' && draft.end === ''
  || draft.start !== '' && draft.end !== '' && draft.start <= draft.end)
const filterSummary = computed(() => [
  filterStatus.value && statusLabels[filterStatus.value],
  filterProjectId.value && (projects.value.find(project => project.id === filterProjectId.value)?.project_name || `项目 #${filterProjectId.value}`),
  dateRange.value?.join(' 至 '),
].filter(Boolean).join(' · '))

const {
  presets: taskPresets,
  savePreset: saveTaskPreset,
  deletePreset: deleteTaskPreset,
  applyPreset: getTaskPreset,
} = useSavedFilters<{ status: string; projectId: number | null; keyword: string }>('review-tasks')

function saveCurrentTaskPreset() {
  const name = filterSummary.value || searchKeyword.value.trim() || '全部任务'
  saveTaskPreset(name, {
    status: filterStatus.value,
    projectId: filterProjectId.value,
    keyword: searchKeyword.value,
  })
  ElMessage.success('已保存任务筛选')
}

function applySavedTaskPreset(id: string) {
  const vals = getTaskPreset(id)
  if (!vals) return
  filterStatus.value = vals.status || ''
  filterProjectId.value = vals.projectId ?? null
  searchKeyword.value = vals.keyword || ''
  selectedRows.value = []
  page.value = 1
  void loadData()
}

function openFilters() {
  draft.projectId = filterProjectId.value
  draft.start = dateRange.value?.[0] ?? ''
  draft.end = dateRange.value?.[1] ?? ''
  draft.status = filterStatus.value
  filtersVisible.value = true
}

function applyFilters() {
  if (!filtersVisible.value || !dateRangeValid.value) return
  filtersVisible.value = false
  const projectId = draft.projectId ?? null
  const nextRange: [string, string] | null = draft.start && draft.end ? [draft.start, draft.end] : null
  if (projectId === filterProjectId.value && (draft.status ?? '') === filterStatus.value
    && nextRange?.[0] === dateRange.value?.[0] && nextRange?.[1] === dateRange.value?.[1]) return
  filterProjectId.value = projectId
  dateRange.value = nextRange
  filterStatus.value = draft.status ?? ''
  selectedRows.value = []
  page.value = 1
  void loadData()
}

function changePage(value: number) {
  if (page.value === value) return
  page.value = value
  void loadData()
}

function changePageSize(value: number) {
  if (pageSize.value === value) return
  pageSize.value = value
  page.value = Math.min(page.value, Math.max(1, Math.ceil(total.value / value)))
  void loadData()
}

/** 空态文案依据:是否有筛选条件(区分「没有任务」与「筛选无结果」)。 */
const hasFilter = computed(() => Boolean(filterStatus.value || filterProjectId.value || dateRange.value))
const canStartReview = computed(() => userStore.hasPermission('review:start'))
const canCancelReview = computed(() => userStore.hasPermission('review:cancel'))

function startReview(): void {
  if (!canStartReview.value) return
  router.push('/reviews/start')
}

function reportMetricsRestricted(row: TaskOut): boolean {
  return ['sandbox_test', 'pentest'].includes(row.review_type) && row.can_view_report === false
}

const statusLabels: Record<string, string> = {
  pending: '待处理',
  running: '运行中',
  success: '成功',
  partial: '部分完成',
  failed: '失败',
  cancelled: '已取消',
  stopped: '已停止',
  expired: '已过期',
}

const statusTypeMap: Record<string, string> = {
  pending: 'info',
  running: 'warning',
  success: 'success',
  partial: 'warning',
  failed: 'danger',
  cancelled: 'info',
}

function statusLabel(status: string) {
  return statusLabels[status] ?? status
}

function statusType(status: string) {
  return statusTypeMap[status] ?? 'info'
}

function scoreClass(score: number) {
  if (score >= 80) return 'score-high'
  if (score >= 60) return 'score-medium'
  return 'score-low'
}

function sandboxCoverageLabel(status?: string | null) {
  if (status === 'partial') return '验证范围不完整'
  if (status === 'complete') return '验证完整'
  if (status === 'failed') return '验证未通过'
  return '历史任务未保存覆盖证据'
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)}m${seconds % 60}s`
}

let pollTimer: ReturnType<typeof setTimeout> | null = null
const POLL_INTERVAL = 4000
const MAX_POLL_INTERVAL = 30000
let failureCount = 0
let loadRequest = 0
let requestKey = ''
let disposed = false
let actionGeneration = 0
let accountGeneration = 0
function canCancelTask(row: TaskOut): boolean {
  return !disposed && canCancelReview.value && row.can_cancel === true
    && tasks.value.some(task => task.id === row.id && task.can_cancel === true)
}
function captureAction(rows: TaskOut[]) {
  const generation = actionGeneration
  return () => !disposed && generation === actionGeneration && rows.every(canCancelTask)
}

function clearPoll() {
  if (pollTimer) {
    clearTimeout(pollTimer)
    pollTimer = null
  }
}

function maybeSchedulePoll() {
  clearPoll()
  if (disposed || refreshing.value) return
  if (loadError.value || tasks.value.some(task => task.status === 'running' || task.status === 'pending')) {
    retryDelayMs.value = loadError.value
      ? Math.min(POLL_INTERVAL * 2 ** Math.max(0, failureCount - 1), MAX_POLL_INTERVAL)
      : POLL_INTERVAL
    pollTimer = setTimeout(() => {
      pollTimer = null
      void loadData(true)
    }, retryDelayMs.value)
  }
}

async function loadData(silent = false) {
  if (disposed) return
  const params: Record<string, unknown> = {
    page: page.value,
    page_size: pageSize.value,
  }
  if (filterStatus.value) params.status = filterStatus.value
  if (filterProjectId.value) params.project_id = filterProjectId.value
  if (dateRange.value) {
    params.start = dateRange.value[0]
    params.end = dateRange.value[1]
  }
  const nextKey = JSON.stringify(params)
  if (refreshing.value && requestKey === nextKey) return
  requestKey = nextKey
  const request = ++loadRequest
  const account = accountGeneration
  clearPoll()
  refreshing.value = true
  if (!silent) loading.value = true
  try {
    const data = await getReviewTasks(params)
    if (disposed || request !== loadRequest || account !== accountGeneration) return
    tasks.value = data.items
    total.value = data.total
    loadError.value = ''
    lastUpdatedAt.value = new Date().toISOString()
    failureCount = 0
    const runningTasks = data.items.filter((item) => item.status === 'running' || item.status === 'pending').length
    window.dispatchEvent(new CustomEvent('prism:sidebar-counts', { detail: { runningTasks } }))
    syncUrlQuery({
      status: filterStatus.value,
      project_id: filterProjectId.value,
      keyword: searchKeyword.value,
      start: dateRange.value?.[0],
      end: dateRange.value?.[1],
    }, router)
  } catch (error) {
    if (disposed || request !== loadRequest || account !== accountGeneration) return
    loadError.value = error && typeof error === 'object' && 'message' in error && typeof error.message === 'string'
      ? error.message || '任务状态读取失败' : '任务状态读取失败'
    failureCount = Math.min(failureCount + 1, 4)
  } finally {
    if (!disposed && request === loadRequest) {
      loading.value = false
      refreshing.value = false
      hasLoaded.value = true
      maybeSchedulePoll()
    }
  }
}

async function loadProjects() {
  const account = accountGeneration
  try {
    const data = await getProjects({ page_size: 100 })
    if (disposed || account !== accountGeneration) return
    projects.value = data.items
    projectsError.value = ''
  } catch {
    if (!disposed && account === accountGeneration) projectsError.value = '项目筛选加载失败，仍可查看任务列表或重试'
  }
}

function onRowClick(row: TaskOut) {
  router.push(`/reviews/${row.id}`)
}

async function handleDelete(row: TaskOut) {
  if (!canCancelTask(row)) return
  const current = captureAction([row])
  const ok = await confirmDanger({ target: `删除任务「${taskDisplayTitle(row.task_name, `审查 #${row.id}`)}」` })
  if (!ok || !current()) return
  try {
    await deleteReviewTask(row.id)
    if (!current()) return
    ElMessage.success('任务已删除')
    await loadData()
  } catch {
    /* http 拦截器已处理 */
  }
}

async function handleCancel(row: TaskOut) {
  if (!canCancelTask(row)) return
  const current = captureAction([row])
  const ok = await confirmDanger({
    target: `停止任务「${taskDisplayTitle(row.task_name, `审查 #${row.id}`)}」`,
    consequence: '已处理的部分将保留',
    confirmText: '确定停止',
  })
  if (!ok || !current()) return
  try {
    await cancelReviewTask(row.id)
    if (!current()) return
    ElMessage.success('任务已停止')
    await loadData()
  } catch {
    /* http 拦截器已处理 */
  }
}

// ── 批量操作 ──
const selectedRows = ref<TaskOut[]>([])
const batchStopping = ref(false)
const batchDeleting = ref(false)

const selectedRunning = computed(() => selectedRows.value.filter((t) => t.status === 'running'))

function toggleSelect(row: TaskOut) {
  if (!canCancelTask(row)) return
  const index = selectedRows.value.findIndex((t) => t.id === row.id)
  if (index >= 0) selectedRows.value.splice(index, 1)
  else selectedRows.value.push(row)
}

function clearSelection() {
  selectedRows.value = []
}

async function handleBatchStop() {
  if (!canCancelReview.value) return
  const targets = [...selectedRunning.value]
  if (!targets.length || !targets.every(canCancelTask)) return
  const current = captureAction(targets)
  const account = accountGeneration
  const ok = await confirmDanger({
    target: `停止选中的 ${targets.length} 个运行中任务`,
    consequence: '各任务已处理的部分将保留',
    confirmText: '确定停止',
  })
  if (!ok || !current()) return
  batchStopping.value = true
  let failed = 0
  try {
    for (const t of targets) {
      if (!current()) return
      try {
        await cancelReviewTask(t.id)
      } catch {
        failed++
      }
    }
    if (!current()) return
    if (failed) ElMessage.warning(`${failed} 个任务停止失败，其余已停止`)
    else ElMessage.success(`已停止 ${targets.length} 个任务`)
    await loadData()
  } finally {
    if (account === accountGeneration && !disposed) batchStopping.value = false
  }
}

async function handleBatchDelete() {
  if (!canCancelReview.value) return
  const targets = [...selectedRows.value]
  if (!targets.length || !targets.every(canCancelTask)) return
  const current = captureAction(targets)
  const account = accountGeneration
  const ok = await confirmDanger({ target: `删除选中的 ${targets.length} 个任务` })
  if (!ok || !current()) return
  batchDeleting.value = true
  let failed = 0
  try {
    for (const t of targets) {
      if (!current()) return
      try {
        await deleteReviewTask(t.id)
      } catch {
        failed++
      }
    }
    if (!current()) return
    if (failed) ElMessage.warning(`${failed} 个任务删除失败，其余已删除`)
    else ElMessage.success(`已删除 ${targets.length} 个任务`)
    clearSelection()
    await loadData()
  } finally {
    if (account === accountGeneration && !disposed) batchDeleting.value = false
  }
}

onMounted(() => {
  loadProjects()
  loadData()
})

watch(() => [userStore.token, userStore.profile?.id, canCancelReview.value], () => { actionGeneration++ }, { flush: 'sync' })
watch(() => tasks.value.map(row => `${row.id}:${row.can_cancel}`).join('|'), () => { actionGeneration++ }, { flush: 'sync' })
watch(() => [userStore.token, userStore.profile?.id], () => {
  accountGeneration++
  filtersVisible.value = false
  filterStatus.value = ''
  filterProjectId.value = null
  dateRange.value = null
  page.value = 1
  projectsError.value = ''
  loadRequest++
  clearPoll()
  tasks.value = []
  projects.value = []
  selectedRows.value = []
  batchStopping.value = false
  batchDeleting.value = false
  loading.value = false
  refreshing.value = false
  hasLoaded.value = false
  loadError.value = ''
  if (userStore.token && userStore.profile) {
    void loadProjects()
    void loadData()
  }
}, { flush: 'sync' })

onUnmounted(() => {
  disposed = true
  loadRequest++
  clearPoll()
})

useAgentPageRefresh({ pages: ['/reviews'], refresh: loadData })
</script>

<style scoped lang="scss">

/* ── 任务卡片列表(替代表格:突出任务本身,次要信息降级为次行) ── */
.task-cards { display: grid; gap: 10px; min-height: 120px; }
.task-card {
  position: relative; display: grid;
  grid-template-columns: 16px 4px minmax(0, 1fr) 64px 96px;
  grid-template-areas: 'check band main score actions';
  gap: 14px; align-items: center;
  padding: 13px 16px 13px 12px; border-radius: 12px;
  background: #fff; border: 1px solid var(--gray-100, #eef0f4);
  cursor: pointer; transition: transform .16s ease, box-shadow .16s ease, border-color .16s ease;
}
.task-card:hover {
  transform: translateY(-1.5px);
  box-shadow: 0 10px 24px rgba(23, 34, 62, .07);
  border-color: var(--brand-300, #a8c4fa);
}
.task-card.is-risk {
  border-color: rgba(220, 73, 97, .24);
  background: linear-gradient(90deg, rgba(220, 73, 97, .035), #fff 18%);
}
.tc-check-slot { grid-area: check; display: grid; place-items: center; }
.tc-check { display: grid; place-items: center; cursor: pointer; }
.tc-check input { width: 15px; height: 15px; accent-color: var(--brand-500, #4078f4); cursor: pointer; }
.tc-band { grid-area: band; width: 4px; height: 38px; border-radius: 999px; }
.tc-band[data-status='running'] { background: var(--brand-500, #4078f4); }
.tc-band[data-status='pending'] { background: var(--gray-300, #cfd4dc); }
.tc-band[data-status='success'] { background: var(--color-success, #4fb87a); }
.tc-band[data-status='failed'] { background: var(--sev-severe, #dc4961); }
.tc-band[data-status='cancelled'] { background: var(--gray-200, #e3e6eb); }
.tc-main { grid-area: main; display: grid; gap: 5px; min-width: 0; }
.tc-name:focus-visible { outline: 2px solid var(--brand-500); outline-offset: 3px; }
.tc-line1 { display: flex; align-items: flex-end; gap: 8px; flex-wrap: wrap; }
.tc-name { background: transparent; border: 0; padding: 0; color: inherit; cursor: pointer; text-align: left; font-family: inherit; font-size: 13.5px; font-weight: 600; line-height: 20px; max-width: 420px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tc-line2 { display: flex; gap: 14px; flex-wrap: wrap; font-size: 11px; color: var(--gray-500); }
.tc-project { max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tc-progress { position: relative; height: 5px; border-radius: 999px; background: var(--gray-100, #eef0f4); overflow: hidden; max-width: 360px; }
.tc-progress-fill {
  position: absolute; inset: 0 auto 0 0; border-radius: 999px;
  background: linear-gradient(90deg, var(--brand-400, #6f9df7), var(--brand-600, #2f5ce0));
  transition: width .5s ease;
}
.tc-score { grid-area: score; display: grid; place-items: center; gap: 2px; min-width: 56px; }
.tc-ring { width: 38px; height: 38px; transform: rotate(0deg); }
.tc-score span { font-size: 12.5px; font-weight: 700; }
.no-score { font-size: 11px; color: var(--gray-400); font-weight: 400; }
.tc-actions { grid-area: actions; display: flex; justify-content: flex-end; gap: 4px; width: 96px; }

@media (prefers-reduced-motion: reduce) {
  .task-card, .tc-progress-fill { transition: none; }
}
@media (max-width: 760px) {
  .task-card {
    grid-template-columns: 16px minmax(0, 1fr) 64px;
    grid-template-areas: 'check main score' '. actions actions';
  }
  .tc-band { display: none; }
  .tc-actions {
    grid-area: actions;
    justify-content: flex-start;
    width: auto;
  }
  .tc-line1 {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 4px;
    align-items: flex-end;
  }
  .tc-name {
    flex: 0 0 100%;
    max-width: 100%;
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
.review-task-list-page {
  .page-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 20px;

    h2 {
      margin: 0;
      font-size: 20px;
      font-weight: 600;
    }
  }
}

.filter-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}

.status-tabs {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  border-radius: 999px;
  background: var(--gray-50, #f5f7fa);
  border: 1px solid var(--gray-100, #e8ecf2);
}

.status-tab-btn {
  border: 0;
  background: transparent;
  padding: 5px 12px;
  border-radius: 999px;
  font-size: 12.5px;
  color: var(--gray-600, #606266);
  cursor: pointer;
  transition: background-color .15s ease, color .15s ease;
}

.status-tab-btn:hover {
  color: var(--gray-900, #1f2937);
}

.status-tab-btn.active {
  background: #fff;
  color: var(--brand-600, #2f5ce0);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(15, 23, 42, .08);
}

.task-search-input {
  width: min(210px, 100%);
}

.task-sync-meta {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--gray-400, #9ca3af);
}

.filter-summary {
  align-self: center;
  max-width: 100%;
  overflow-wrap: anywhere;
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.dialog-filter-fields,
.dialog-filter-field {
  display: grid;
  gap: 12px;
  min-width: 0;
}

.dialog-filter-field { gap: 6px; }
.filter-error { margin: 0; color: var(--el-color-danger); }

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

.batch-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 12px;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-radius: 8px;

  .batch-info {
    font-size: 13px;
    color: var(--el-text-color-secondary);
  }
}

.score-high { color: #67c23a; font-weight: 600; }
.score-medium { color: #e6a23c; font-weight: 600; }
.score-low { color: #f56c6c; font-weight: 600; }
</style>
