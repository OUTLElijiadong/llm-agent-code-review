<template>
  <div class="report-list-page">
    <div class="page-header">
      <h2>审查报告列表</h2>
    </div>

    <section v-if="exportErrorMessage" class="report-export-error" role="alert">
      <strong>{{ exportErrorMessage }}</strong>
      <span v-if="exportErrorNextAction">{{ exportErrorNextAction }}</span>
      <el-button v-if="retryExportRow && retryExportFormat" size="small" @click="retryExport">重试导出</el-button>
    </section>

    <el-card shadow="hover">
      <div class="filter-bar">
        <el-button aria-label="筛选审查报告" aria-haspopup="dialog" @click="openFilters" :disabled="!canViewReport">筛选</el-button>
        <el-button link size="small" :disabled="!canViewReport" @click="saveCurrentReportPreset">保存筛选</el-button>
        <span v-for="p in reportPresets" :key="p.id" class="saved-preset-chip">
          <el-button size="small" plain @click="applySavedReportPreset(p.id)">{{ p.name }}</el-button>
          <button type="button" class="preset-remove-btn" aria-label="删除报告筛选预设" @click="deleteReportPreset(p.id)">×</button>
        </span>
        <span v-if="filterSummary" class="filter-summary">{{ filterSummary }}</span>
      </div>
      <PrismOptionsDialog v-model="filtersVisible" title="筛选审查报告">
        <div class="dialog-filter-fields">
          <div class="dialog-filter-field">
            <span>项目</span>
            <el-select v-model="draft.projectId" aria-label="项目" placeholder="全部项目" clearable filterable>
              <el-option v-for="project in projects" :key="project.id" :label="project.project_name" :value="project.id" />
            </el-select>
          </div>
          <PrismDateRangeFields v-model:start="draft.start" v-model:end="draft.end" />
          <p v-if="!dateRangeValid" class="filter-error" role="status">请填写完整且有效的日期范围</p>
          <el-checkbox v-model="draft.includeHistory">包含失败或无有效评分的历史记录</el-checkbox>
        </div>
        <template #footer>
          <el-button @click="filtersVisible = false">取消</el-button>
          <el-button type="primary" :disabled="!dateRangeValid || !canViewReport" @click="applyFilters">应用</el-button>
        </template>
      </PrismOptionsDialog>

      <div class="report-cards" v-loading="loading" role="list" data-testid="report-cards">
        <ListSkeleton v-if="loading && !reports.length && !loadErrorMessage" :rows="4" label="正在加载审查报告" />
        <section v-else-if="loadErrorMessage" class="report-list-error" role="alert">
          <strong>{{ loadErrorMessage }}</strong>
          <el-button size="small" @click="loadData">重试加载</el-button>
        </section>
        <EmptyState
          v-else-if="!loading && !reports.length"
          :description="includeHistory ? (hasFilter ? '该项目没有可见的审查记录' : '暂无可见的审查记录') : (hasFilter ? '该项目暂无已完成且有有效评分的报告' : '暂无已完成且有有效评分的报告')"
          :action-text="hasFilter || !canStartReview ? '' : '去启动审查'"
          :action-to="hasFilter || !canStartReview ? '' : '/reviews/start'"
        />
        <article
          v-for="row in reports"
          :key="row.task_id"
          class="report-card"
          :data-status="row.status"
          role="listitem"
          @click="onRowClick(row)"
        >
          <span class="rc-band" :data-status="row.status" aria-hidden="true"></span>
          <div class="rc-main">
            <div class="rc-line1">
              <b class="rc-name" :title="taskDisplayTitle(row.task_name, `审查 #${row.task_id}`)">{{ taskDisplayTitle(row.task_name, `审查 #${row.task_id}`) }}</b>
              <el-tag v-if="row.source?.type" size="small" type="info" effect="plain">
                {{ reviewTypeLabel(row.source.type, row.source.test_mode) }}
              </el-tag>
              <el-tag :type="reportStatusType(row)" size="small">
                {{ reportStatusLabel(row) }}
              </el-tag>
              <el-tag v-if="hasIncompleteCoverage(row)" type="warning" size="small" effect="plain">
                {{ reportCoverageLabel(row) }}
              </el-tag>
              <el-tag
                v-if="sandboxAiReviewStatus(row) !== 'complete'"
                :type="sandboxAiReviewStatus(row) === 'skipped' ? 'info' : 'warning'"
                size="small"
                effect="plain"
                :title="sandboxAiReviewTitle(row)"
              >{{ sandboxAiReviewLabel(row) }}</el-tag>
            </div>
            <div class="rc-line2 font-mono">
              <span class="rc-project" :title="row.project_name">{{ row.project_name }}</span>
              <span v-if="row.source?.type === 'sandbox_test'">{{ row.source.report_issue_summary?.total ?? '—' }} 条报告条目</span>
              <span v-else>问题 {{ row.total_issues }}</span>
              <span>{{ formatServerTime(row.create_time, 'minute') }}</span>
            </div>
            <p
              v-if="reportStatusNote(row)"
              class="rc-status-note"
              :data-status="row.status"
              :title="reportStatusNote(row)"
              :aria-label="reportStatusNote(row)"
            >
              {{ reportStatusNote(row) }}
            </p>
          </div>
          <div v-if="displayScore(row) !== null" class="rc-score" :title="sandboxScoreTitle(row)">
            <svg viewBox="0 0 36 36" class="rc-ring" aria-hidden="true">
              <circle cx="18" cy="18" r="15.9" fill="none" stroke="var(--gray-100, #eef0f4)" stroke-width="3.5" />
              <circle
                cx="18" cy="18" r="15.9" fill="none" stroke-width="3.5" stroke-linecap="round"
                :stroke="displayScore(row)! >= 80 ? 'var(--color-success)' : displayScore(row)! >= 60 ? 'var(--color-warning)' : 'var(--color-danger)'"
                :stroke-dasharray="`${Math.max(0, Math.min(100, displayScore(row)!))} 100`"
                stroke-dashoffset="25"
              />
            </svg>
            <span :class="scoreClass(displayScore(row)!)">{{ displayScore(row) }}</span>
          </div>
          <div v-else class="rc-score rc-score--unknown" :title="sandboxCoverageLabel(row.coverage?.verification_status)">
            {{ row.source?.type === 'sandbox_test' || row.source?.type === 'pentest' ? '暂无可核验评分' : '—' }}
          </div>
          <div class="rc-actions" @click.stop>
            <el-tooltip content="查看详情" placement="top">
              <el-button link type="primary" size="small" :icon="ViewIcon" aria-label="查看详情" @click.stop="goDetail(row)" />
            </el-tooltip>
            <el-tooltip content="生成报告" placement="top">
              <el-button link type="primary" size="small" :icon="MagicStick" aria-label="生成报告" @click.stop="goGenerate(row)" />
            </el-tooltip>
            <el-dropdown
              v-if="hasRowMenuActions(row)"
              trigger="click"
              @command="(cmd: string) => handleRowCommand(row, cmd)"
            >
              <el-button
                link
                type="primary"
                size="small"
                :loading="exportingTaskId === row.task_id"
                :aria-label="canExportReport() ? '导出报告' : '报告操作'"
                @click.stop
              >
                {{ canExportReport() ? '导出' : '操作' }}<el-icon class="el-icon--right"><ArrowDown /></el-icon>
              </el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item v-if="canExport('json')" command="export:json">导出 JSON</el-dropdown-item>
                  <el-dropdown-item v-if="canExport('html')" command="export:html">导出 HTML</el-dropdown-item>
                  <el-dropdown-item v-if="canExport('pdf')" command="export:pdf">导出 PDF</el-dropdown-item>
                  <el-dropdown-item v-if="canExport('word')" command="export:word">导出 Word</el-dropdown-item>
                  <el-dropdown-item v-if="canDeleteReport && row.can_delete === true" command="delete" divided>
                    <span class="danger-item">删除报告</span>
                  </el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </div>
        </article>
      </div>

      <div v-if="!loading && !loadErrorMessage" class="pagination-wrapper">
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
import { computed, ref, reactive, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRouter } from 'vue-router'

import { ArrowDown, MagicStick, View as ViewIcon } from '@element-plus/icons-vue'
import { formatServerTime } from '@/utils/serverTime'
import { getReports, deleteReport, exportReport } from '@/api/report'
import { getProjects } from '@/api/project'
import type { ReportListItem, ReportFormat } from '@/types/report'
import EmptyState from '@/components/common/EmptyState.vue'
import ListSkeleton from '@/components/common/ListSkeleton.vue'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { readUrlQuery, syncUrlQuery } from '@/utils/urlFilters'
import PrismDateRangeFields from '@/components/common/PrismDateRangeFields.vue'
import type { ProjectOut } from '@/types/project'
import { reviewTypeLabel } from '@/constants/reviewType'
import { scoreKindOf } from '@/constants/scoreKind'
import { ElMessage } from 'element-plus/es/components/message/index'
import { confirmDanger } from '@/composables/useDangerConfirm'
import { useUserStore } from '@/stores/user'
import { useSavedFilters } from '@/composables/useSavedFilters'

const router = useRouter()
const userStore = useUserStore()

const loading = ref(false)
const loadErrorMessage = ref('')
let loadRequestGeneration = 0
let lifecycleGeneration = 0
let deleteGeneration = 0
let disposed = false
function captureAccount() {
  const generation = lifecycleGeneration
  return () => !disposed && generation === lifecycleGeneration
}
const reports = ref<ReportListItem[]>([])
const projects = ref<ProjectOut[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const _initReportQuery = readUrlQuery()
const _initReportProj = Number(_initReportQuery.get('project_id'))
const filterProjectId = ref<number | null>(Number.isInteger(_initReportProj) && _initReportProj > 0 ? _initReportProj : null)
const includeHistory = ref(_initReportQuery.get('history') === '1')

const hasFilter = computed(() => Boolean(filterProjectId.value || dateRange.value))
const canViewReport = computed(() => userStore.hasPermission('report:view'))
const canStartReview = computed(() => userStore.hasPermission('review:start'))
const canDeleteReport = computed(() => userStore.hasPermission('review:cancel'))
const dateRange = ref<[string, string] | null>(
  _initReportQuery.get('start') && _initReportQuery.get('end')
    ? [_initReportQuery.get('start')!, _initReportQuery.get('end')!]
    : null,
)
const filtersVisible = ref(false)
const draft = reactive({ projectId: null as number | null, start: '', end: '', includeHistory: false })
const dateRangeValid = computed(() => draft.start === '' && draft.end === ''
  || draft.start !== '' && draft.end !== '' && draft.start <= draft.end)
const filterSummary = computed(() => [
  filterProjectId.value && (projects.value.find(project => project.id === filterProjectId.value)?.project_name || `项目 #${filterProjectId.value}`),
  dateRange.value?.join(' 至 '),
  includeHistory.value && '含历史记录',
].filter(Boolean).join(' · '))

const {
  presets: reportPresets,
  savePreset: saveReportPreset,
  deletePreset: deleteReportPreset,
  applyPreset: getReportPreset,
} = useSavedFilters<{ projectId: number | null; includeHistory: boolean }>('report-list')

function saveCurrentReportPreset() {
  const name = filterSummary.value || '默认视图'
  saveReportPreset(name, {
    projectId: filterProjectId.value,
    includeHistory: includeHistory.value,
  })
  ElMessage.success('已保存报告筛选')
}

function applySavedReportPreset(id: string) {
  const vals = getReportPreset(id)
  if (!vals) return
  filterProjectId.value = vals.projectId ?? null
  includeHistory.value = Boolean(vals.includeHistory)
  page.value = 1
  void loadData()
}

function openFilters() {
  if (!canViewReport.value) return
  draft.projectId = filterProjectId.value
  draft.start = dateRange.value?.[0] ?? ''
  draft.end = dateRange.value?.[1] ?? ''
  draft.includeHistory = includeHistory.value
  filtersVisible.value = true
}

function applyFilters() {
  if (!filtersVisible.value || !dateRangeValid.value || !canViewReport.value) return
  filtersVisible.value = false
  const projectId = draft.projectId ?? null
  const nextRange: [string, string] | null = draft.start && draft.end ? [draft.start, draft.end] : null
  if (projectId === filterProjectId.value && draft.includeHistory === includeHistory.value
    && nextRange?.[0] === dateRange.value?.[0] && nextRange?.[1] === dateRange.value?.[1]) return
  filterProjectId.value = projectId
  dateRange.value = nextRange
  includeHistory.value = draft.includeHistory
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
/** 当前正在导出的任务 ID(用于导出按钮 loading 态),null 表示无操作 */
const exportingTaskId = ref<number | null>(null)
const exportErrorMessage = ref('')
const exportErrorNextAction = ref('')
const retryExportRow = ref<ReportListItem | null>(null)
const retryExportFormat = ref<ReportFormat | null>(null)

/** 服务端基于所有权与来源权限给出显式结论；缺失或 false 一律不展示。 */
function canDisplayReport(row: ReportListItem): boolean {
  if (row.can_view_report !== true || !userStore.hasPermission('report:view')) return false
  const sourceType = String(row.source?.type || '')
  if (row.source?.security_report || ['security_scan', 'fullchain_audit'].includes(sourceType)) {
    return userStore.hasPermission('security:view')
  }
  if (sourceType === 'pentest') return userStore.hasPermission('pentest:view')
  if (sourceType === 'sandbox_test') return true
  return userStore.hasPermission('issue:view')
}

function displayScore(row: ReportListItem): number | null {
  // 后端评分范围是唯一口径：部分覆盖也按规则出分，只有没有已审内容时不出分。
  if (row.score_scope) {
    return row.score_scope.available && typeof row.score === 'number' && Number.isFinite(row.score) ? row.score : null
  }
  // 沙箱只展示后端按检查项通过率规则给出的验证分（score_basis 为规则版本）。
  if (row.source?.type === 'sandbox_test' && row.coverage?.score_basis !== 'sandbox-check-pass-rate-v1') return null
  const coverageAvailable = row.coverage?.score_available
  const sourceScoreAvailable = row.source?.security_report?.score_available
  if (coverageAvailable === false || sourceScoreAvailable === false) return null
  if (['sandbox_test', 'pentest'].includes(String(row.source?.type || '')) && coverageAvailable !== true) {
    return null
  }
  return typeof row.score === 'number' && Number.isFinite(row.score) ? row.score : null
}

function canExport(format: ReportFormat): boolean {
  return userStore.hasPermission(`report:export:${format}`)
}

function canExportReport(): boolean {
  return ['json', 'html', 'pdf', 'word'].some(format => canExport(format as ReportFormat))
}

function hasRowMenuActions(row: ReportListItem): boolean {
  return canExportReport() || (canDeleteReport.value && row.can_delete === true)
}

function scoreClass(score: number) {
  if (score >= 80) return 'score-high'
  if (score >= 60) return 'score-medium'
  return 'score-low'
}

function coverageStatus(row: ReportListItem): string {
  const sourceCoverage = row.source?.security_report?.coverage
  const sourceState = sourceCoverage && typeof sourceCoverage === 'object'
    ? String(sourceCoverage.verification_status || sourceCoverage.coverage_status || '')
    : ''
  return String(row.coverage?.verification_status || row.coverage?.coverage_status || sourceState
    || (row.source?.type === 'sandbox_test' ? 'unknown' : ''))
}

function hasIncompleteCoverage(row: ReportListItem): boolean {
  return ['partial', 'unknown', 'failed'].includes(coverageStatus(row))
}

function isUnverifiedSandboxReport(row: ReportListItem) {
  return row.source?.type === 'sandbox_test' && coverageStatus(row) !== 'complete'
}

function reportCoverageLabel(row: ReportListItem): string {
  const state = coverageStatus(row)
  if (row.source?.type === 'sandbox_test') return sandboxCoverageLabel(state)
  if (state === 'partial') return '覆盖范围不完整'
  if (state === 'failed') return '覆盖验证未通过'
  return '覆盖范围未知'
}

function reportStatusLabel(row: ReportListItem) {
  const coverage = coverageStatus(row)
  if (row.source?.type === 'sandbox_test' && coverage === 'partial') return '验证未完成'
  if (row.source?.type === 'sandbox_test' && coverage === 'unknown') return '结果未知'
  if (row.source?.type === 'sandbox_test' && coverage === 'failed') return '验证未通过'
  if (row.status === 'success' && coverage === 'partial') return '覆盖不完整'
  if (row.status === 'success' && coverage === 'unknown') return '覆盖未知'
  if (row.status === 'success' && coverage === 'failed') return '覆盖验证未通过'
  const labels: Record<string, string> = {
    success: isUnverifiedSandboxReport(row) ? '基础检查完成' : '已完成',
    failed: '执行失败',
    cancelled: '已取消',
    expired: '授权已过期',
    stopped: '已停止',
  }
  return labels[row.status] || '执行未完成'
}

function reportStatusType(row: ReportListItem) {
  const coverage = coverageStatus(row)
  if (row.status === 'success' && ['partial', 'unknown'].includes(coverage)) {
    return 'warning'
  }
  if (row.status === 'success' && coverage === 'failed') return 'danger'
  if (row.source?.type === 'sandbox_test' && ['partial', 'unknown'].includes(coverage)) return 'warning'
  if (row.status === 'success') return isUnverifiedSandboxReport(row) ? 'warning' : 'success'
  return row.status === 'failed' ? 'danger' : 'warning'
}

function reportStatusNote(row: ReportListItem) {
  const error = String(row.error_message || '').trim()
  if (error) return `执行说明：${error}`
  const sourceCoverage = row.source?.security_report?.coverage
  const sourceReason = sourceCoverage && typeof sourceCoverage === 'object'
    ? String(sourceCoverage.reason || '') : ''
  const coverageReason = String(row.coverage?.reason || sourceReason).trim()
  return coverageReason ? `覆盖说明：${coverageReason}` : ''
}

function sandboxCoverageLabel(status?: string | null) {
  if (status === 'complete') return '验证完整'
  if (status === 'partial') return '验证范围不完整'
  if (status === 'failed') return '验证未通过'
  return '历史任务未保存覆盖证据'
}

function sandboxAiReviewStatus(row: ReportListItem): string {
  return row.source?.type === 'sandbox_test' ? String(row.source.ai_review?.status || 'unknown') : 'complete'
}

function sandboxAiReviewLabel(row: ReportListItem): string {
  const status = sandboxAiReviewStatus(row)
  if (status === 'skipped') return 'AI 审查已跳过'
  if (status === 'incomplete') return 'AI 审查未完成'
  return 'AI 审查状态未知'
}

function sandboxAiReviewTitle(row: ReportListItem): string {
  const review = row.source?.ai_review
  if (review?.status === 'skipped') return review.skip_reason || '本次任务按策略跳过多 Agent AI 审查'
  return review?.failure_reason || '历史报告未保存 AI 审查状态'
}

function sandboxScoreTitle(row: ReportListItem) {
  const score = displayScore(row)
  if (score === null) {
    return String(row.score_scope?.reason || row.coverage?.score_unavailable_reason || '没有可核验的评分回执；0 分与未知分数分别处理')
  }
  const scope = row.score_scope?.label ? `，${row.score_scope.label}` : ''
  // 评分类型与工作台、项目页、任务页、报告页共用同一判定。
  const kind = scoreKindOf({ review_type: row.source?.type, coverage: row.coverage })
  return `${kind.label} ${score}（${kind.basis}${scope}）`
}

async function loadData() {
  if (disposed) return
  if (!userStore.hasPermission('report:view')) {
    loadRequestGeneration++
    reports.value = []
    total.value = 0
    loading.value = false
    loadErrorMessage.value = '当前账号没有报告查看权限。'
    return
  }
  const current = captureAccount()
  const requestGeneration = ++loadRequestGeneration
  loading.value = true
  loadErrorMessage.value = ''
  try {
    const params: Record<string, unknown> = {
      page: page.value,
      page_size: pageSize.value,
      include_history: includeHistory.value,
    }
    if (filterProjectId.value) params.project_id = filterProjectId.value
    if (dateRange.value) {
      params.start = dateRange.value[0]
      params.end = dateRange.value[1]
    }

    const data = await getReports(params)
    if (!current() || requestGeneration !== loadRequestGeneration) return
    const containsUnauthorizedItem = data.items.some(row => !canDisplayReport(row))
    if (containsUnauthorizedItem) {
      // 服务端列表契约应在分页与计数前完成授权过滤。收到混合权限页时
      // 整页 fail-closed，避免卡片泄露，也避免用当前页条数伪造总页数。
      reports.value = []
      total.value = 0
      loadErrorMessage.value = '报告列表授权信息不一致，请重新加载。'
      return
    }
    reports.value = data.items
    total.value = data.total
    syncUrlQuery({
      project_id: filterProjectId.value,
      start: dateRange.value?.[0],
      end: dateRange.value?.[1],
      history: includeHistory.value ? '1' : '',
    }, router)
  } catch {
    if (!current() || requestGeneration !== loadRequestGeneration) return
    reports.value = []
    total.value = 0
    loadErrorMessage.value = '报告列表加载失败，请重试。'
  } finally {
    if (current() && requestGeneration === loadRequestGeneration) loading.value = false
  }
}

async function loadProjects() {
  const current = captureAccount()
  try {
    const data = await getProjects({ page_size: 100 })
    if (current()) projects.value = data.items
  } catch { /* 筛选选项失败不阻断报告列表；HTTP 拦截器负责提示。 */ }
}

function onRowClick(row: ReportListItem) {
  if (!canDisplayReport(row)) return
  router.push(`/reports/${row.task_id}`)
}

function goDetail(row: ReportListItem) {
  if (!canDisplayReport(row)) return
  router.push(`/reports/${row.task_id}`)
}

/**
 * 跳转到报告详情页并自动触发生成(通过 query 参数 generate=1,
 * 详情页 onMounted 时检测并调用 handleGenerate 自动生成 HTML 报告)。
 * @param taskId - 审查任务 ID
 */
function goGenerate(row: ReportListItem): void {
  if (!canDisplayReport(row)) return
  router.push({ path: `/reports/${row.task_id}`, query: { generate: '1' } })
}

/**
 * 触发浏览器下载 Blob 文件。
 * @param blob - 文件二进制内容
 * @param filename - 下载文件名
 */
function downloadBlob(blob: Blob, filename: string): void {
  const url = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  window.URL.revokeObjectURL(url)
}

/**
 * 导出报告(在列表页直接调用 exportReport 下载文件)。
 * @param row - 报告行数据
 * @param format - 导出格式 json/html/pdf/word
 */
async function handleExport(row: ReportListItem, format: ReportFormat): Promise<void> {
  if (!canDisplayReport(row) || !canExport(format)) return
  if (exportingTaskId.value !== null) return
  const current = captureAccount()
  exportingTaskId.value = row.task_id
  exportErrorMessage.value = ''
  exportErrorNextAction.value = ''
  retryExportRow.value = null
  retryExportFormat.value = null
  try {
    const blob = await exportReport(row.task_id, format, 'detailed')
    if (!current() || !canDisplayReport(row) || !canExport(format)) return
    const extMap: Record<ReportFormat, string> = {
      json: 'json', html: 'html', pdf: 'pdf', word: 'docx',
    }
    const taskName = taskDisplayTitle(row.task_name, `task_${row.task_id}`)
    downloadBlob(blob, `review_report_${taskName}_${row.task_id}.${extMap[format]}`)
    ElMessage.success(`${format.toUpperCase()} 报告导出成功`)
  } catch (error) {
    if (current()) showExportError(error, format, row)
  } finally {
    if (current()) exportingTaskId.value = null
  }
}

function showExportError(error: unknown, format: ReportFormat, row?: ReportListItem): void {
  const payload = error as { message?: string; next_action?: string }
  exportErrorMessage.value = payload?.message || `${format.toUpperCase()} 报告导出失败`
  exportErrorNextAction.value = payload?.next_action || '请检查报告状态后重试'
  retryExportRow.value = row ?? null
  retryExportFormat.value = row ? format : null
  ElMessage.error(exportErrorMessage.value)
}

function retryExport(): void {
  if (retryExportRow.value && retryExportFormat.value) {
    void handleExport(retryExportRow.value, retryExportFormat.value)
  }
}

/**
 * 删除报告(带统一危险确认)
 * @param row - 报告行数据
 */
async function handleDelete(row: ReportListItem) {
  if (!canDisplayReport(row) || !canDeleteReport.value || row.can_delete !== true || disposed) return
  const accountCurrent = captureAccount()
  const generation = deleteGeneration
  const current = () => accountCurrent() && generation === deleteGeneration && canDisplayReport(row) && canDeleteReport.value && row.can_delete === true
    && !reports.value.some(report => report.task_id === row.task_id && report.can_delete !== true)
  const ok = await confirmDanger({ target: `删除报告「${taskDisplayTitle(row.task_name, `审查 #${row.task_id}`)}」` })
  if (!ok || !current()) return
  try {
    await deleteReport(row.task_id)
    if (!current()) return
    ElMessage.success('报告已删除')
    await loadData()
  } catch {
    /* http 拦截器已处理 */
  }
}

watch(canDeleteReport, () => { deleteGeneration++ }, { flush: 'sync' })
watch(() => reports.value.map(row => `${row.task_id}:${row.can_delete}`).join('|'), () => { deleteGeneration++ }, { flush: 'sync' })
watch(() => [
  userStore.hasPermission('report:view'),
  userStore.hasPermission('security:view'),
  userStore.hasPermission('pentest:view'),
], () => {
  const visible = reports.value.filter(canDisplayReport)
  if (visible.length !== reports.value.length) {
    reports.value = visible
    total.value = visible.length
  }
  if (!canViewReport.value) {
    filtersVisible.value = false
    loadRequestGeneration++
    reports.value = []
    total.value = 0
    loading.value = false
    loadErrorMessage.value = '当前账号没有报告查看权限。'
    return
  }
  if (userStore.token && userStore.profile) {
    loadErrorMessage.value = ''
    void loadData()
    void loadProjects()
  }
}, { flush: 'sync' })
watch(() => [userStore.token, userStore.profile?.id], () => {
  lifecycleGeneration++
  filtersVisible.value = false
  filterProjectId.value = null
  dateRange.value = null
  includeHistory.value = false
  page.value = 1
  deleteGeneration++
  loadRequestGeneration++
  reports.value = []
  projects.value = []
  total.value = 0
  loading.value = false
  exportingTaskId.value = null
  exportErrorMessage.value = ''
  retryExportRow.value = null
  if (userStore.token && userStore.profile) {
    void loadData()
    void loadProjects()
  }
}, { flush: 'sync' })
onBeforeUnmount(() => { disposed = true; lifecycleGeneration++; loadRequestGeneration++ })

/**
 * 卡片「导出」下拉命令分发:export:* 导出,delete 删除。
 */
function handleRowCommand(row: ReportListItem, cmd: string): void {
  if (cmd === 'delete') {
    void handleDelete(row)
    return
  }
  if (cmd.startsWith('export:')) {
    void handleExport(row, cmd.slice('export:'.length) as ReportFormat)
  }
}

onMounted(() => {
  if (userStore.hasPermission('report:view')) {
    loadProjects()
    loadData()
  } else {
    loadErrorMessage.value = '当前账号没有报告查看权限。'
  }
})

useAgentPageRefresh({ pages: ['/reports', '/reviews'], refresh: loadData })
</script>

<style scoped lang="scss">

/* ── 报告卡片列表(替代表格:评分色环+任务名+类型徽章为主,项目/问题数/时间降级为次行) ── */
.report-cards { display: grid; gap: 10px; min-height: 120px; }
.report-list-error {
  display: flex; align-items: center; justify-content: center; gap: 12px;
  min-height: 120px; color: var(--el-color-danger); text-align: center;
}
.report-card {
  position: relative; display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  gap: 14px; align-items: center;
  padding: 13px 16px 13px 12px; border-radius: 12px;
  background: #fff; border: 1px solid var(--gray-100, #eef0f4);
  cursor: pointer; transition: transform .16s ease, box-shadow .16s ease, border-color .16s ease;
}
.report-card:hover {
  transform: translateY(-1.5px);
  box-shadow: 0 10px 24px rgba(23, 34, 62, .07);
  border-color: var(--brand-300, #a8c4fa);
}
.rc-band { width: 4px; height: 38px; border-radius: 999px; }
.rc-band[data-status='success'] { background: var(--color-success, #4fb87a); }
.rc-band[data-status='failed'] { background: var(--sev-severe, #dc4961); }
.rc-main { display: grid; gap: 5px; min-width: 0; }
.rc-line1 { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.rc-name { font-size: 13.5px; font-weight: 600; max-width: 420px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rc-line2 { display: flex; gap: 14px; flex-wrap: wrap; font-size: 11px; color: var(--gray-500); }
.rc-status-note {
  margin: 0;
  color: var(--color-warning-text, #8a5a00);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  line-clamp: 2;
  overflow: hidden;
}
.rc-status-note[data-status='failed'] { color: var(--color-danger, #b42318); }
.rc-project { max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rc-score { display: grid; place-items: center; gap: 2px; min-width: 56px; }
.rc-ring { width: 38px; height: 38px; }
.rc-score span { font-size: 12.5px; font-weight: 700; }
.rc-actions { display: flex; gap: 4px; align-items: center; }

@media (prefers-reduced-motion: reduce) {
  .report-card { transition: none; }
  .report-card:hover { transform: none; }
}
@media (max-width: 760px) {
  .report-card { grid-template-columns: minmax(0, 1fr) auto; padding: 12px; }
  .rc-band { display: none; }
  .rc-score { min-width: 48px; }
  .rc-actions {
    grid-column: 1 / -1; flex-wrap: wrap;
    padding-top: 8px; border-top: 1px dashed var(--gray-100, #eef0f4);
  }
  .rc-name { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
  .rc-project { max-width: 60vw; }
}

.report-list-page {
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
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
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

.score-high { color: var(--color-success, #4fb87a); font-weight: 600; }
.score-medium { color: var(--color-warning, #d9a857); font-weight: 600; }
.score-low { color: var(--color-danger, #dc4961); font-weight: 600; }

.danger-item { color: var(--el-color-danger); }
@media (max-width: 760px) {
  .report-list-page .page-header {
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
  }
}
</style>
