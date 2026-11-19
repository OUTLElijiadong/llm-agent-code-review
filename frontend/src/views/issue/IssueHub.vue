<template>
  <div class="issue-hub-page">
    <div class="page-header">
      <div>
        <h2>问题追踪中心</h2>
        <p class="page-sub">跨项目统一查看所有审查问题，支持筛选与状态流转</p>
      </div>
      <el-button type="primary" @click="goReviewList">查看审查任务</el-button>
    </div>

    <el-card shadow="hover" class="filter-card">
      <el-alert
        v-if="projectLoadError"
        data-testid="issue-project-load-error"
        class="load-error"
        title="项目筛选选项加载失败"
        type="warning"
        :closable="false"
        show-icon
      >
        <span class="load-error-message">{{ projectLoadError }}</span>
        <el-button :loading="projectsLoading" @click="loadProjects">重新加载项目</el-button>
      </el-alert>
      <div class="filter-bar">
        <el-input
          v-model="filters.keyword"
          class="filter-search-input"
          aria-label="搜索标题或描述"
          placeholder="搜索标题或描述"
          clearable
          @input="onSearchInput"
          @keyup.enter="onSearchCommit"
          @clear="onSearchCommit"
        />
        <el-button
          aria-label="筛选问题"
          aria-haspopup="dialog"
          :disabled="!canViewIssues"
          @click="openFilters"
        >
          筛选
        </el-button>
        <span v-if="filterSummary" class="filter-summary" data-testid="issue-filter-summary">{{ filterSummary }}</span>
        <el-button v-if="canBatchIssues" type="primary" :loading="batchSubmitting" :disabled="!selected.length" @click="onBatchMarkFixed">
          批量标记已修复 ({{ selected.length }})
        </el-button>
      </div>
      <PrismOptionsDialog v-if="canViewIssues" v-model="filtersVisible" title="筛选问题">
        <div class="dialog-filter-fields">
          <div class="dialog-filter-field">
            <span>项目</span>
            <el-select v-model="draft.project_id" aria-label="项目" placeholder="全部项目" clearable filterable :value-on-clear="undefined">
              <el-option
                v-for="p in projects"
                :key="p.id"
                :label="p.project_name"
                :value="p.id"
              />
            </el-select>
            <p v-if="projectLoadError" class="dialog-filter-hint">项目选项加载失败，仍可筛选其他条件</p>
          </div>
          <div class="dialog-filter-field">
            <span>严重程度</span>
            <el-select v-model="draft.severity" aria-label="严重程度" placeholder="全部严重程度" clearable :value-on-clear="''">
              <el-option label="严重" value="严重" />
              <el-option label="高" value="高" />
              <el-option label="中" value="中" />
              <el-option label="低" value="低" />
            </el-select>
          </div>
          <div class="dialog-filter-field">
            <span>问题类型</span>
            <el-select v-model="draft.issue_type" aria-label="问题类型" placeholder="全部类型" clearable :value-on-clear="''">
              <el-option label="代码规范" value="代码规范" />
              <el-option label="潜在Bug" value="潜在Bug" />
              <el-option label="安全漏洞" value="安全漏洞" />
              <el-option label="性能问题" value="性能问题" />
              <el-option label="异常处理" value="异常处理" />
              <el-option label="命名规范" value="命名规范" />
              <el-option label="可维护性" value="可维护性" />
              <el-option label="注释完整性" value="注释完整性" />
            </el-select>
          </div>
          <div class="dialog-filter-field">
            <span>状态</span>
            <el-select v-model="draft.status" aria-label="状态" placeholder="状态">
              <el-option label="处理中（未修复/待复查）" value="active" />
              <el-option label="全部状态" value="all" />
              <el-option label="未修复" value="unfixed" />
              <el-option label="已修复" value="fixed" />
              <el-option label="已忽略" value="ignored" />
              <el-option label="待复查" value="pending_review" />
            </el-select>
          </div>
        </div>
        <template #footer>
          <el-button @click="filtersVisible = false">取消</el-button>
          <el-button type="primary" @click="applyFilters">应用</el-button>
        </template>
      </PrismOptionsDialog>
    </el-card>

    <el-card shadow="hover">
      <el-alert
        v-if="issueLoadError"
        data-testid="issue-load-error"
        class="load-error"
        title="问题列表加载失败"
        type="error"
        :closable="false"
        show-icon
      >
        <span class="load-error-message">{{ issueLoadError }}</span>
        <el-button :loading="loading" @click="loadIssues">重新加载问题</el-button>
      </el-alert>
      <div class="issue-cards" v-loading="loading" role="list" data-testid="issue-cards">
        <EmptyState v-if="!rows.length && !loading && !issueLoadError" description="暂无问题" />
        <article
          v-for="row in rows"
          :key="row.id"
          class="issue-card"
          :class="{ 'is-expanded': expandedIds.has(row.id) }"
          role="listitem"
        >
          <label v-if="canBatchIssues && row.can_handle === true" class="ic-check" @click.stop>
            <input
              type="checkbox"
              :checked="selected.some((i) => i.id === row.id)"
              :aria-label="`选择 ${row.title || '问题'}`"
              @change="toggleSelect(row)"
            >
          </label>
          <span v-else class="ic-check-placeholder" aria-hidden="true"></span>
          <span class="ic-band" :data-severity="String(severityClass(row.severity))" aria-hidden="true"></span>
          <div class="ic-main">
            <div class="ic-line1">
              <el-tag :type="severityTag(row.severity)" size="small">{{ severityLabel(row.severity) }}</el-tag>
              <b class="ic-title" :title="row.title || ''">{{ row.title || `问题 #${row.id}` }}</b>
              <el-tag :type="statusTag(row.status)" size="small">{{ statusLabel(row.status) }}</el-tag>
              <el-tag size="small" type="info" effect="plain">{{ typeLabel(row.issue_type) }}</el-tag>
            </div>
            <div class="ic-line2 font-mono">
              <span class="ic-file" :title="`${row.file_name || '未知文件'}${row.line_number ? ':' + row.line_number : ''}`">
                {{ row.file_name || '未知文件' }}{{ row.line_number ? `:${row.line_number}` : '' }}
              </span>
              <span class="ic-project" :title="row.project_name">{{ row.project_name }}</span>
              <span :title="`所属任务 #${row.task_id}`">{{ taskDisplayTitle(row.task_name, `任务 #${row.task_id}`) }}</span>
              <span :title="row.create_time">{{ formatServerTime(row.create_time, 'minute') }}</span>
            </div>
            <div v-if="expandedIds.has(row.id)" :id="`issue-description-${row.id}`" class="ic-desc">
              <span class="ic-desc-label">问题描述</span>
              <p class="ic-desc-text">{{ row.description || '（无描述）' }}</p>
            </div>
          </div>
          <div class="ic-actions">
            <button
              type="button"
              class="ic-toggle"
              :aria-expanded="expandedIds.has(row.id)"
              :aria-controls="`issue-description-${row.id}`"
              @click="toggleExpand(row.id)"
            >
              <el-icon :class="{ 'is-open': expandedIds.has(row.id) }"><ArrowDown /></el-icon>
              {{ expandedIds.has(row.id) ? '收起' : '详情' }}
            </button>
            <el-button link type="primary" size="small" @click="onJump(row)">查看任务</el-button>
            <span class="ic-status-slot">
              <el-dropdown v-if="canHandleIssues && row.can_handle === true" trigger="click" @command="(s: string) => onSetStatus(row, s)">
                <el-button link type="primary" size="small">改状态<el-icon><ArrowDown /></el-icon></el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item command="fixed">标记已修复</el-dropdown-item>
                    <el-dropdown-item command="ignored">标记已忽略</el-dropdown-item>
                    <el-dropdown-item command="pending_review">标记待复查</el-dropdown-item>
                    <el-dropdown-item command="unfixed">恢复未修复</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
            </span>
          </div>
        </article>
      </div>

      <div class="pagination-wrapper">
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
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import EmptyState from '@/components/common/EmptyState.vue'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { ArrowDown } from '@element-plus/icons-vue'
import { list as listIssues, updateStatus, batchUpdateStatus } from '@/api/issue'
import { getProjects } from '@/api/project'
import { formatServerTime } from '@/utils/serverTime'
import { taskDisplayTitle } from '@/utils/taskDisplayTitle'
import type { IssueListItemOut } from '@/types/review'
import type { ProjectOut } from '@/types/project'
import { severityClass, severityDisplayLabel } from '@/constants/severity'
import { dimLabel } from '@/constants/dim'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { ElMessage } from 'element-plus/es/components/message/index'
import { useUserStore } from '@/stores/user'

const router = useRouter()
const userStore = useUserStore()
const canViewIssues = computed(() => userStore.hasPermission('issue:view'))
const canHandleIssues = computed(() => userStore.hasPermission('issue:handle'))
const canBatchIssues = computed(() => userStore.hasPermission('issue:batch'))

const loading = ref(false)
const projectsLoading = ref(false)
const projectLoadError = ref('')
const issueLoadError = ref('')
const lastSuccessfulIssueScope = ref('')
const rows = ref<IssueListItemOut[]>([])
const selected = ref<IssueListItemOut[]>([])
const batchSubmitting = ref(false)
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const projects = ref<ProjectOut[]>([])

const filters = reactive({
  project_id: undefined as number | undefined,
  severity: '',
  issue_type: '',
  // 后端未指定状态时只返回未修复与待复查；将该默认范围显式呈现在筛选器里。
  status: 'active',
  keyword: '',
})
const filtersVisible = ref(false)
const draft = reactive({
  project_id: undefined as number | undefined,
  severity: '',
  issue_type: '',
  status: 'active',
})
const statusFilterLabels: Record<string, string> = {
  active: '处理中（未修复/待复查）',
  all: '全部状态',
  unfixed: '未修复',
  fixed: '已修复',
  ignored: '已忽略',
  pending_review: '待复查',
}
const filterSummary = computed(() => [
  filters.project_id && (projects.value.find((item) => item.id === filters.project_id)?.project_name || `项目 #${filters.project_id}`),
  filters.severity && `严重度 ${filters.severity}`,
  filters.issue_type,
  statusFilterLabels[filters.status] || statusFilterLabels.active,
].filter(Boolean).join(' · '))

let searchTimer: ReturnType<typeof setTimeout> | null = null
let committedKeyword = ''

function clearSearchTimer(): boolean {
  if (!searchTimer) return false
  clearTimeout(searchTimer)
  searchTimer = null
  return true
}

function openFilters(): void {
  if (disposed || !canViewIssues.value) return
  draft.project_id = filters.project_id
  draft.severity = filters.severity
  draft.issue_type = filters.issue_type
  draft.status = filters.status || 'active'
  filtersVisible.value = true
}

function applyFilters(): void {
  if (!filtersVisible.value || disposed || !canViewIssues.value) return
  filtersVisible.value = false
  const nextProjectId = typeof draft.project_id === 'number' ? draft.project_id : undefined
  const nextSeverity = draft.severity || ''
  const nextIssueType = draft.issue_type || ''
  const nextStatus = draft.status || 'active'
  const hadPendingSearch = clearSearchTimer()
  const filterChanged = nextProjectId !== filters.project_id
    || nextSeverity !== filters.severity
    || nextIssueType !== filters.issue_type
    || nextStatus !== filters.status
  if (!filterChanged && !hadPendingSearch && filters.keyword === committedKeyword) return
  filters.project_id = nextProjectId
  filters.severity = nextSeverity
  filters.issue_type = nextIssueType
  filters.status = nextStatus
  page.value = 1
  void loadIssues()
}

function severityTag(s: string): 'danger' | 'warning' | 'primary' | 'info' {
  // v2.0: 兼容中英文混存 (severityClass 把 high/medium/severe 归一化为 key)
  const key = severityClass(s)
  if (key === 'severe') return 'danger'
  if (key === 'high') return 'warning'
  if (key === 'medium') return 'primary'
  return 'info'
}

function severityLabel(s: string): string {
  return severityDisplayLabel(s)
}

function typeLabel(s: string): string {
  return dimLabel(s)
}

function statusTag(s: string): 'success' | 'info' | 'warning' | 'primary' {
  switch (s) {
    case 'fixed':
      return 'success'
    case 'ignored':
      return 'info'
    case 'pending_review':
      return 'warning'
    default:
      return 'primary'
  }
}

function statusLabel(s: string): string {
  return {
    all: '全部状态',
    unfixed: '未修复',
    fixed: '已修复',
    ignored: '已忽略',
    pending_review: '待复查',
  }[s] || s
}

async function loadProjects(): Promise<void> {
  if (disposed || projectsLoading.value || !userStore.hasPermission('project:view')) return
  const isCurrent = captureAccountTarget()
  const generation = ++projectRequestGeneration
  projectsLoading.value = true
  try {
    const data = await getProjects({ page: 1, page_size: 100 })
    if (!isCurrent() || generation !== projectRequestGeneration) return
    projects.value = data.items
    projectLoadError.value = ''
  } catch (error) {
    if (!isCurrent() || generation !== projectRequestGeneration) return
    projectLoadError.value = requestErrorMessage(error, '暂时无法读取项目选项，请稍后重试。')
  } finally {
    if (isCurrent() && generation === projectRequestGeneration) projectsLoading.value = false
  }
}

function requestErrorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message || fallback
  }
  return fallback
}

let issueRequestGeneration = 0
let projectRequestGeneration = 0
let accountGeneration = 0
let scopeGeneration = 0
let actionPermissionGeneration = 0
let disposed = false
function captureAccountTarget(): () => boolean {
  const generation = accountGeneration
  const accountId = userStore.profile?.id
  const token = userStore.token
  return () => !disposed && generation === accountGeneration
    && accountId === userStore.profile?.id && token === userStore.token
}
onBeforeUnmount(() => {
  disposed = true
  accountGeneration += 1
  projectRequestGeneration += 1
  issueRequestGeneration += 1
  clearSearchTimer()
})

function losesIssueVisibility(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const value = error as { code?: unknown; status?: unknown; response?: { status?: unknown } }
  return [value.status, value.response?.status, value.code].some((candidate) => {
    const numeric = Number(candidate)
    return Number.isFinite(numeric)
      && ([401, 403, 404].includes(numeric) || [401, 403, 404].includes(Math.floor(numeric / 100)))
  })
}

function issueScopeLabel(query: {
  project_id?: number
  severity?: string
  issue_type?: string
  status?: string
  keyword?: string
  page: number
}): string {
  const project = projects.value.find((item) => item.id === query.project_id)?.project_name
    || (query.project_id ? `项目 #${query.project_id}` : '全部项目')
  return [
    project,
    query.severity ? `严重度 ${query.severity}` : '',
    query.issue_type ? `类型 ${query.issue_type}` : '',
    query.status ? `状态 ${statusLabel(query.status)}` : '状态 处理中',
    query.keyword ? `关键词“${query.keyword}”` : '',
    `第 ${query.page} 页`,
  ].filter(Boolean).join(' · ')
}

function syncSelectedWithRows(): void {
  if (!canBatchIssues.value) {
    selected.value = []
    return
  }
  const handleableById = new Map(
    rows.value.filter((r) => r.can_handle === true).map((r) => [r.id, r]),
  )
  selected.value = Array.from(new Set(selected.value.map((s) => s.id)))
    .map((id) => handleableById.get(id))
    .filter((r): r is IssueListItemOut => Boolean(r))
}

async function loadIssues(): Promise<void> {
  if (disposed || !canViewIssues.value) return
  const isCurrent = captureAccountTarget()
  const requestGeneration = ++issueRequestGeneration
  committedKeyword = filters.keyword
  const query = {
    project_id: filters.project_id,
    severity: filters.severity || undefined,
    issue_type: filters.issue_type || undefined,
    status: filters.status === 'active' || !filters.status ? undefined : filters.status,
    keyword: filters.keyword || undefined,
    page: page.value,
    page_size: pageSize.value,
  }
  loading.value = true
  try {
    const data = await listIssues(query)
    if (!isCurrent() || requestGeneration !== issueRequestGeneration) return
    rows.value = data.items
    total.value = data.total
    lastSuccessfulIssueScope.value = issueScopeLabel(query)
    issueLoadError.value = ''
    // 数据刷新后用新列表中仍可处理的同 id 行替换勾选,禁止保留 can_handle !== true 或已消失的项
    syncSelectedWithRows()
  } catch (error) {
    if (!isCurrent() || requestGeneration !== issueRequestGeneration) return
    const message = requestErrorMessage(error, '暂时无法读取问题，请稍后重试。')
    if (losesIssueVisibility(error)) {
      filtersVisible.value = false
      rows.value = []
      total.value = 0
      selected.value = []
      issueLoadError.value = `${message} 旧问题已清空，请确认当前账号仍有查看权限后重试。`
    } else {
      issueLoadError.value = rows.value.length
        ? `${message} 当前显示上次成功加载的结果（范围：${lastSuccessfulIssueScope.value}）。`
        : message
    }
  } finally {
    if (isCurrent() && requestGeneration === issueRequestGeneration) loading.value = false
  }
}

function reload(): void {
  clearSearchTimer()
  page.value = 1
  void loadIssues()
}

// 关键词搜索防抖:输入停顿 400ms 后才触发,避免每次击键都请求；普通失焦不抢跑，回车或清空时立即提交并取消待发防抖
function onSearchInput(): void {
  clearSearchTimer()
  if (disposed || !canViewIssues.value) return
  if (filters.keyword === committedKeyword) return
  searchTimer = setTimeout(() => {
    searchTimer = null
    reload()
  }, 400)
}

function onSearchCommit(): void {
  clearSearchTimer()
  if (disposed || !canViewIssues.value) return
  if (filters.keyword === committedKeyword) return
  reload()
}

function changePage(value: number): void {
  const keywordPending = clearSearchTimer() || filters.keyword !== committedKeyword
  if (disposed || !canViewIssues.value) return
  if (keywordPending) {
    page.value = 1
    void loadIssues()
    return
  }
  if (page.value === value) return
  page.value = value
  void loadIssues()
}

function changePageSize(value: number): void {
  const keywordPending = clearSearchTimer() || filters.keyword !== committedKeyword
  if (disposed || !canViewIssues.value) return
  if (!keywordPending && pageSize.value === value) return
  pageSize.value = value
  page.value = keywordPending
    ? 1
    : Math.min(page.value, Math.max(1, Math.ceil(total.value / value)))
  void loadIssues()
}

/** 展开区(描述全文)状态:按问题 id 记录,默认全部收起 */
const expandedIds = ref<Set<number>>(new Set())

watch(
  [() => userStore.profile?.id, () => userStore.token, () => userStore.hasPermission('issue:view')],
  ([nextId, nextToken], [prevId, prevToken]) => {
    const generation = ++accountGeneration
    issueRequestGeneration += 1
    projectRequestGeneration += 1
    filtersVisible.value = false
    rows.value = []
    total.value = 0
    selected.value = []
    expandedIds.value = new Set()
    projects.value = []
    projectLoadError.value = ''
    issueLoadError.value = ''
    lastSuccessfulIssueScope.value = ''
    projectsLoading.value = false
    loading.value = false
    batchSubmitting.value = false
    filters.project_id = undefined
    if (nextId !== prevId || nextToken !== prevToken) {
      filters.severity = ''
      filters.issue_type = ''
      filters.status = 'active'
      filters.keyword = ''
      committedKeyword = ''
      page.value = 1
    }
    draft.project_id = filters.project_id
    draft.severity = filters.severity
    draft.issue_type = filters.issue_type
    draft.status = filters.status
    clearSearchTimer()
    void nextTick(() => {
      if (!disposed && generation === accountGeneration) void Promise.all([loadProjects(), loadIssues()])
    })
  },
  { flush: 'sync' },
)

watch(
  () => [filters.project_id, filters.severity, filters.issue_type, filters.status, filters.keyword, page.value, pageSize.value],
  () => { scopeGeneration += 1 },
  { flush: 'sync' },
)

watch([canHandleIssues, canBatchIssues], () => {
  actionPermissionGeneration += 1
  if (!canBatchIssues.value) selected.value = []
}, { flush: 'sync' })
watch(() => rows.value.map(row => `${row.id}:${row.can_handle}`).join('|'), () => {
  actionPermissionGeneration += 1
  syncSelectedWithRows()
}, { flush: 'sync' })
watch(
  () => userStore.hasPermission('project:view'),
  (allowed) => {
    projectRequestGeneration += 1
    projects.value = []
    projectsLoading.value = false
    projectLoadError.value = ''
    if (!allowed) {
      filters.project_id = undefined
      draft.project_id = undefined
    } else {
      void loadProjects()
    }
  },
  { flush: 'sync' },
)

function toggleExpand(id: number): void {
  if (expandedIds.value.has(id)) expandedIds.value.delete(id)
  else expandedIds.value.add(id)
}

function toggleSelect(row: IssueListItemOut): void {
  if (!canBatchIssues.value || row.can_handle !== true) return
  const index = selected.value.findIndex((i) => i.id === row.id)
  if (index >= 0) selected.value.splice(index, 1)
  else selected.value.push(row)
}

async function onSetStatus(row: IssueListItemOut, status: string): Promise<void> {
  if (!canHandleIssues.value || row.can_handle !== true) return
  const isCurrent = captureAccountTarget()
  const requestedScope = scopeGeneration
  const requestedPermission = actionPermissionGeneration
  try {
    await updateStatus(row.id, { status })
    if (!isCurrent() || requestedScope !== scopeGeneration || requestedPermission !== actionPermissionGeneration || !canHandleIssues.value || row.can_handle !== true) return
    ElMessage.success('状态已更新')
    if (status === 'fixed' || status === 'ignored') {
      loadIssues()
    } else {
      row.status = status
    }
  } catch {
    if (!isCurrent()) return
    ElMessage.error('状态更新失败')
  }
}

async function onBatchMarkFixed(): Promise<void> {
  if (!canBatchIssues.value || batchSubmitting.value) return
  if (
    !selected.value.length
    || selected.value.some(row => row.can_handle !== true || !rows.value.some(current => current.id === row.id && current.can_handle === true))
  ) return
  const ids = selected.value.map((row) => row.id)
  const isCurrent = captureAccountTarget()
  const requestedScope = scopeGeneration
  const requestedPermission = actionPermissionGeneration
  batchSubmitting.value = true
  try {
    // 二次确认,避免误点一次批量改几十条状态
    await ElMessageBox.confirm(
      `确定将选中的 ${ids.length} 条问题标记为已修复吗?`,
      '批量标记已修复',
      { confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning' },
    )
  } catch {
    if (isCurrent()) batchSubmitting.value = false
    return // 用户取消
  }
  if (!isCurrent() || requestedScope !== scopeGeneration || requestedPermission !== actionPermissionGeneration || !canBatchIssues.value
    || ids.some(id => !rows.value.some(row => row.id === id && row.can_handle === true))) {
    if (isCurrent()) {
      batchSubmitting.value = false
      ElMessage.error('账号、权限或筛选范围已变化，本次批量操作已取消。')
    }
    return
  }
  try {
    await batchUpdateStatus({
      ids,
      status: 'fixed',
    })
    if (!isCurrent() || requestedScope !== scopeGeneration) return
    ElMessage.success(`已批量标记 ${ids.length} 条为已修复`)
    selected.value = selected.value.filter((row) => !ids.includes(row.id))
    loadIssues()
  } catch {
    if (!isCurrent()) return
    ElMessage.error('批量更新失败')
  } finally {
    if (isCurrent()) batchSubmitting.value = false
  }
}

function onJump(row: IssueListItemOut): void {
  router.push(`/reviews/${row.task_id}`)
}

function goReviewList(): void {
  router.push('/reviews')
}

onMounted(async () => {
  await Promise.all([loadProjects(), loadIssues()])
})

useAgentPageRefresh({
  pages: ['/issues', '/reviews', '/security'],
  refresh: loadIssues,
  canRefresh: () => !batchSubmitting.value && !filtersVisible.value,
})
</script>

<style scoped lang="scss">
.issue-hub-page {
  min-width: 0;
}

.page-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  margin-bottom: var(--spacing-lg);
  gap: var(--spacing-md);
  flex-wrap: wrap;

  h2 {
    margin: 0 0 4px;
    font-size: 20px;
    font-weight: 600;
  }

  .page-sub {
    margin: 0;
    color: var(--color-text-secondary, #909399);
    font-size: 13px;
  }
}

.filter-card {
  margin-bottom: var(--spacing-md);
}

.load-error {
  margin-bottom: var(--spacing-md);
}

.load-error-message {
  display: block;
  margin-bottom: var(--spacing-sm);
}

.filter-bar {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  align-items: center;
}

.filter-search-input {
  width: min(220px, 100%);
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

.dialog-filter-field {
  gap: 6px;
}

.dialog-filter-hint {
  margin: 0;
  font-size: 12px;
  color: var(--el-color-warning);
}

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

/* ── 问题卡片列表(替代表格:标题为主行,文件/任务/时间为次行,描述全文进展开区) ── */
.issue-cards {
  container-type: inline-size;
  display: grid;
  gap: 10px;
  min-height: 120px;
}

.issue-card {
  display: grid;
  grid-template-columns: 16px 4px minmax(0, 1fr) 192px;
  grid-template-areas: 'check band main actions';
  gap: 14px;
  align-items: start;
  padding: 13px 16px 13px 12px;
  border-radius: 12px;
  background: var(--el-bg-color, #fff);
  border: 1px solid var(--gray-100, #eef0f4);
  transition: transform .16s ease, box-shadow .16s ease, border-color .16s ease;
}

.issue-card:hover {
  transform: translateY(-1.5px);
  box-shadow: 0 10px 24px rgba(23, 34, 62, .07);
  border-color: var(--brand-300, #a8c4fa);
}

.ic-check {
  grid-area: check;
  display: grid;
  place-items: center;
  padding-top: 3px;
  cursor: pointer;
}

.ic-check-placeholder {
  grid-area: check;
  width: 16px;
}

.ic-check input {
  width: 15px;
  height: 15px;
  accent-color: var(--brand-500, #4078f4);
  cursor: pointer;
}

/* 严重度色带:危急红/高黄/中蓝/低灰,随展开区一起拉伸 */
.ic-band {
  grid-area: band;
  width: 4px;
  align-self: stretch;
  margin: 2px 0;
  border-radius: 999px;
}

.ic-band[data-severity='severe'] { background: var(--sev-severe, #dc4961); }
.ic-band[data-severity='high'] { background: #e6a23c; }
.ic-band[data-severity='medium'] { background: var(--brand-500, #4078f4); }
.ic-band[data-severity='low'] { background: var(--gray-300, #cfd4dc); }

.ic-main {
  grid-area: main;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 6px;
  min-width: 0;
}

.ic-line1 {
  display: flex;
  align-items: flex-end;
  min-height: 24px;
  gap: 8px;
  flex-wrap: wrap;
}

.ic-title {
  font-size: 13.5px;
  font-weight: 600;
  max-width: min(100%, 420px);
  min-width: 0;
  line-height: 20px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ic-toggle {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  justify-content: center;
  padding: 0;
  width: 48px;
  height: 24px;
  font-size: 12px;
  color: var(--gray-500);
  background: transparent;
  border: none;
  border-radius: 6px;
  cursor: pointer;
}

.ic-toggle:hover,
.ic-toggle:focus-visible {
  color: var(--brand-600, #2f5ce0);
  background: var(--gray-100, #eef0f4);
}

.ic-toggle .el-icon { transition: transform .18s ease; }
.ic-toggle .el-icon.is-open { transform: rotate(180deg); }

.ic-line2 {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--gray-500);

  > span {
    min-width: 0;
    max-width: 100%;
    overflow-wrap: anywhere;
  }
}

.ic-line2 .ic-file,
.ic-line2 .ic-project {
  max-width: min(100%, 240px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ic-desc {
  display: grid;
  gap: 4px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--gray-50, #f7f8fa);
  border: 1px dashed var(--gray-200, #e3e6eb);
}

.ic-desc-label {
  font-size: 11px;
  color: var(--gray-400);
}

.ic-desc-text {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--gray-700, #4e5969);
  white-space: pre-wrap;
  word-break: break-word;
}

.ic-actions {
  grid-area: actions;
  display: grid;
  grid-template-columns: 48px 64px 72px;
  align-items: end;
  gap: 4px;
  width: 192px;
  white-space: nowrap;

  :deep(.el-button) {
    margin: 0;
    min-height: 24px;
    padding: 2px 0;
  }
}

.ic-status-slot {
  display: flex;
  justify-content: center;
  min-width: 0;
}

@media (prefers-reduced-motion: reduce) {
  .issue-card,
  .ic-toggle .el-icon {
    transition: none;
  }

  .issue-card:hover {
    transform: none;
  }
}

/* 以卡片容器宽度响应，桌面收起/展开侧栏后也保持可用。 */
@container (max-width: 680px) {
  .issue-card {
    grid-template-columns: 16px 4px minmax(0, 1fr);
    grid-template-areas: 'check band main' '. band actions';
    gap: 10px;
  }

  .ic-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: flex-start;
    width: auto;
    padding-top: 8px;
    border-top: 1px solid var(--gray-100, #eef0f4);
  }
}

@media (max-width: 768px) {
  .ic-toggle,
  .ic-actions :deep(.el-button) {
    min-height: 40px;
  }
}
</style>
