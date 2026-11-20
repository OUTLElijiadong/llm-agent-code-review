<template>
  <div class="ai-log-list-page">
    <div v-if="!embedded" class="page-header">
      <h2>AI 调用日志</h2>
    </div>

    <el-card shadow="hover">
      <div class="filter-bar">
        <el-button aria-label="筛选 AI 调用日志" aria-haspopup="dialog" @click="openFilters">筛选</el-button>
        <el-button :disabled="loading" @click="loadData">刷新</el-button>
        <span v-if="filterSummary" class="filter-summary">{{ filterSummary }}</span>
      </div>
      <PrismOptionsDialog v-model="filtersVisible" title="筛选 AI 调用日志">
        <div class="dialog-filter-fields">
          <label class="dialog-filter-field">
            <span>调用状态</span>
            <el-select v-model="draft.status" aria-label="调用状态" placeholder="全部状态" clearable>
              <el-option label="成功" value="success" />
              <el-option label="失败" value="failed" />
            </el-select>
          </label>
          <PrismDateRangeFields v-model:start="draft.start" v-model:end="draft.end" />
          <label class="dialog-filter-field">
            <span>本页排序</span>
            <el-select v-model="draft.sortField" aria-label="本页排序" placeholder="默认顺序" clearable>
              <el-option v-for="option in sortOptions" :key="option.value" :label="option.label" :value="option.value" />
            </el-select>
          </label>
          <label v-if="draft.sortField" class="dialog-filter-field">
            <span>排序方向</span>
            <el-select v-model="draft.sortOrder" aria-label="排序方向">
              <el-option label="降序" value="desc" />
              <el-option label="升序" value="asc" />
            </el-select>
          </label>
          <p v-if="!dateRangeValid" class="filter-error" role="status">请填写完整且有效的日期范围</p>
        </div>
        <template #footer>
          <el-button @click="filtersVisible = false">取消</el-button>
          <el-button type="primary" :disabled="!dateRangeValid" @click="applyFilters">应用</el-button>
        </template>
      </PrismOptionsDialog>

      <div class="log-cards" v-loading="loading" :aria-busy="loading" role="list" data-testid="log-cards">
        <div v-if="loadError" class="log-load-error" role="alert" data-testid="logs-error">
          <span>{{ loadError }}</span>
          <button type="button" data-testid="retry-logs" :disabled="loading" @click="loadData">
            {{ loading ? '正在重试…' : '重试' }}
          </button>
        </div>
        <EmptyState
          v-else-if="!loading && !logs.length"
          compact
          description="当前过滤条件下没有调用记录,试试放宽条件"
        />
        <article
          v-for="row in displayLogs"
          :key="row.id"
          class="log-card"
          :class="{ expanded: expandedId === row.id }"
          :data-status="row.status"
          :data-testid="'log-card-' + row.id"
          role="listitem"
          @click="toggleExpand(row)"
        >
          <span class="tc-band" :data-status="row.status" aria-hidden="true"></span>
          <div class="tc-main">
            <div class="tc-line1">
              <b class="tc-title">调用 #{{ row.id }}</b>
              <span class="tc-model font-mono" :title="row.model_name">{{ row.model_name }}</span>
              <el-tag :type="row.status === 'success' ? 'success' : 'danger'" size="small">
                {{ row.status === 'success' ? '成功' : '失败' }}
              </el-tag>
            </div>
            <div class="tc-line2 font-mono">
              <span class="tc-meta">
                <el-button
                  v-if="row.project_id"
                  link
                  type="primary"
                  size="small"
                  class="tc-link"
                  @click.stop="goProject(row.project_id)"
                >{{ row.project_name || `项目 #${row.project_id}` }}</el-button>
                <template v-else>项目 -</template>
              </span>
              <span class="tc-meta">
                <el-button
                  v-if="row.task_id"
                  link
                  type="primary"
                  size="small"
                  class="tc-link"
                  @click.stop="goTask(row.task_id)"
                >{{ row.task_name || `任务 #${row.task_id}` }}</el-button>
                <template v-else>任务 -</template>
              </span>
              <span class="tc-meta">
                <el-button
                  v-if="row.project_id && row.file_id"
                  link
                  type="primary"
                  size="small"
                  class="tc-link"
                  @click.stop="goFile(row.project_id, row.file_id)"
                >{{ row.file_name || `文件 #${row.file_id}` }}</el-button>
                <template v-else>{{ row.file_name || (row.file_id ? `文件 #${row.file_id}` : '文件 -') }}</template>
              </span>
              <span class="tc-meta">用户 {{ row.user_name || (row.user_id ? `#${row.user_id}` : '-') }}</span>
              <span class="tc-meta">分片 {{ row.chunk_index ?? '-' }}</span>
              <span class="tc-meta">{{ formatDateTime(row.create_time) }}</span>
            </div>
          </div>
          <div
            class="tc-metrics font-mono"
            :title="`输入 ${row.prompt_tokens ?? '-'} / 输出 ${row.completion_tokens ?? '-'} Token`"
          >
            <span class="tc-tokens">总Token {{ row.total_tokens ?? '—' }}</span>
            <span class="tc-duration">{{ formatDuration(row.duration_ms) }}</span>
          </div>
          <button
            type="button"
            class="tc-chevron"
            :class="{ open: expandedId === row.id }"
            :aria-expanded="expandedId === row.id"
            :aria-controls="expandedId === row.id ? `ai-log-detail-${row.id}` : undefined"
            :aria-label="expandedId === row.id ? `收起调用 ${row.id} 详情` : `展开调用 ${row.id} 详情`"
            @click.stop="toggleExpand(row)"
          >
            <el-icon><ArrowDown /></el-icon>
          </button>

          <div v-if="expandedId === row.id" :id="`ai-log-detail-${row.id}`" class="tc-detail" @click.stop>
            <div v-if="detailLoading" class="tc-detail-loading" role="status">正在读取日志详情…</div>
            <div v-else-if="detailError" class="log-load-error" role="alert">
              <span>{{ detailError }}</span>
              <button type="button" @click="readDetail(row.id)">重试详情</button>
            </div>
            <template v-else-if="activeDetail">
              <div class="tc-detail-grid font-mono">
                <div class="td-item"><span class="td-k">日志ID</span><span class="td-v">{{ activeDetail.id }}</span></div>
                <div class="td-item"><span class="td-k">模型</span><span class="td-v">{{ activeDetail.model_name }}</span></div>
                <div class="td-item">
                  <span class="td-k">状态</span>
                  <span class="td-v">
                    <el-tag :type="activeDetail.status === 'success' ? 'success' : 'danger'" size="small">
                      {{ activeDetail.status === 'success' ? '成功' : '失败' }}
                    </el-tag>
                  </span>
                </div>
                <div class="td-item"><span class="td-k">输入Token</span><span class="td-v">{{ activeDetail.prompt_tokens ?? '-' }}</span></div>
                <div class="td-item"><span class="td-k">输出Token</span><span class="td-v">{{ activeDetail.completion_tokens ?? '-' }}</span></div>
                <div class="td-item"><span class="td-k">总Token</span><span class="td-v">{{ activeDetail.total_tokens ?? '-' }}</span></div>
                <div class="td-item"><span class="td-k">耗时</span><span class="td-v">{{ formatDuration(activeDetail.duration_ms) }}</span></div>
                <div class="td-item"><span class="td-k">分片</span><span class="td-v">{{ activeDetail.chunk_index ?? '-' }}</span></div>
                <div class="td-item">
                  <span class="td-k">用户</span>
                  <span class="td-v">{{ activeDetail.user_name || (activeDetail.user_id ? `#${activeDetail.user_id}` : '-') }}</span>
                </div>
                <div class="td-item"><span class="td-k">调用时间</span><span class="td-v">{{ formatDateTime(activeDetail.create_time) }}</span></div>
              </div>

              <div class="tc-trace">
                <span class="td-k">追溯</span>
                <el-button v-if="activeDetail.project_id" link type="primary" size="small" @click="goProject(activeDetail.project_id)">
                  项目
                </el-button>
                <el-button v-if="activeDetail.task_id" link type="primary" size="small" @click="goTask(activeDetail.task_id)">
                  任务
                </el-button>
                <el-button
                  v-if="activeDetail.project_id && activeDetail.file_id"
                  link
                  type="primary"
                  size="small"
                  @click="goFile(activeDetail.project_id, activeDetail.file_id)"
                >
                  文件
                </el-button>
                <span v-if="!activeDetail.project_id && !activeDetail.task_id && !(activeDetail.project_id && activeDetail.file_id)" class="text-muted">仅日志</span>
              </div>

              <p v-if="activeDetail.content_redacted" class="text-muted" role="status">原文按账号隔离，仅记录所有者可查看私人聊天内容；此处保留调用与用量信息。</p>

              <div v-if="!activeDetail.content_redacted && activeDetail.error_message" class="detail-section">
                <div class="detail-label">错误信息</div>
                <div class="detail-content error-content">{{ activeDetail.error_message }}</div>
              </div>

              <div v-if="!activeDetail.content_redacted && activeDetail.prompt" class="detail-section">
                <div class="detail-label">
                  <span>请求Prompt</span>
                  <el-button link type="primary" size="small" @click="copyText(activeDetail.prompt || '')">复制</el-button>
                </div>
                <div class="detail-code">
                  <pre><code>{{ activeDetail.prompt }}</code></pre>
                </div>
              </div>

              <div v-if="!activeDetail.content_redacted && activeDetail.response" class="detail-section">
                <div class="detail-label">
                  <span>AI响应</span>
                  <el-button link type="primary" size="small" @click="copyText(activeDetail.response || '')">复制</el-button>
                </div>
                <div class="detail-code">
                  <pre><code>{{ activeDetail.response }}</code></pre>
                </div>
              </div>
            </template>
          </div>
        </article>
      </div>

      <div class="pagination-wrapper">
        <el-pagination
          :current-page="page"
          :page-size="pageSize"
          :total="total"
          :page-sizes="[20, 50, 100]"
          :pager-count="5"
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
import { ref, computed, onMounted, reactive, watch } from 'vue'
import { useRouter } from 'vue-router'
import { useUserStore } from '@/stores/user'
import { useAgentChatScope } from '@/composables/useAgentChatScope'
import { useActivityLogPage } from '@/composables/useActivityLogPage'
import { getToken } from '@/utils/token'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import PrismDateRangeFields from '@/components/common/PrismDateRangeFields.vue'
import { ArrowDown } from '@element-plus/icons-vue'

import EmptyState from '@/components/common/EmptyState.vue'
import { getAiLogs, getAiLogDetail } from '@/api/aiLog'
import type { AiLogOut, AiLogDetailOut } from '@/types/aiLog'
import { formatDateTime } from '@/utils/format'
import { ElMessage } from 'element-plus/es/components/message/index'

defineProps<{ embedded?: boolean }>()

const router = useRouter()
const userStore = useUserStore()
const logScope = useAgentChatScope(() => userStore.profile?.id, () => userStore.token, () => '')
const sortOptions = [
  { label: '调用时间', value: 'create_time' },
  { label: '输入 Token', value: 'prompt_tokens' },
  { label: '输出 Token', value: 'completion_tokens' },
  { label: '总 Token', value: 'total_tokens' },
  { label: '耗时', value: 'duration_ms' },
] as const

type SortField = typeof sortOptions[number]['value']
type LogFilters = { status: string; start: string; end: string; sortField: SortField | ''; sortOrder: 'asc' | 'desc' }

const defaultFilters: LogFilters = { status: '', start: '', end: '', sortField: '', sortOrder: 'desc' }
const filters = reactive({ ...defaultFilters })
const draft = reactive({ ...defaultFilters })
const filtersVisible = ref(false)
const dateRangeValid = computed(() => (!draft.start && !draft.end)
  || Boolean(draft.start && draft.end && draft.start <= draft.end))
const filterSummary = computed(() => [
  filters.status && (filters.status === 'success' ? '成功' : '失败'),
  filters.start && `${filters.start} 至 ${filters.end}`,
  sortOptions.find(option => option.value === filters.sortField)?.label,
].filter(Boolean).join(' · '))

const { rows: logs, total, page, pageSize, loading, loadError, load: loadData, reset, changePage, changePageSize, loadForCurrentAccount } = useActivityLogPage(
  () => ({
    status: filters.status || undefined,
    start: filters.start || undefined,
    end: filters.end || undefined,
  }),
  getAiLogs,
  'AI 调用日志加载失败，请重试。',
)

function openFilters(): void {
  Object.assign(draft, filters)
  filtersVisible.value = true
}

function applyFilters(): void {
  if (!filtersVisible.value || !dateRangeValid.value) return
  const queryChanged = draft.status !== filters.status || draft.start !== filters.start || draft.end !== filters.end
  Object.assign(filters, draft)
  filtersVisible.value = false
  if (queryChanged) {
    page.value = 1
    void loadData()
  }
}

const displayLogs = computed<AiLogOut[]>(() => {
  const field = filters.sortField
  if (!field) return logs.value
  const dir = filters.sortOrder === 'asc' ? 1 : -1
  return [...logs.value].sort((a, b) => {
    const av = a[field]
    const bv = b[field]
    if (av == null && bv == null) return 0
    if (av == null) return 1
    if (bv == null) return -1
    if (av === bv) return 0
    return (av > bv ? 1 : -1) * dir
  })
})

const expandedId = ref<number | null>(null)
const activeDetail = ref<AiLogDetailOut | null>(null)
const detailLoading = ref(false)
const detailError = ref('')
let detailRequest = 0

function clearDetail(): void {
  detailRequest += 1
  expandedId.value = null
  activeDetail.value = null
  detailLoading.value = false
  detailError.value = ''
}

async function readDetail(id: number): Promise<void> {
  const token = getToken()
  if (!token || token !== userStore.token || !userStore.profile || expandedId.value !== id) return
  const accountIsCurrent = logScope.captureAccount()
  const request = ++detailRequest
  const isCurrent = () => accountIsCurrent() && request === detailRequest && expandedId.value === id
  activeDetail.value = null
  detailLoading.value = true
  detailError.value = ''
  try {
    const data = await getAiLogDetail(id, token)
    if (isCurrent()) activeDetail.value = data
  } catch {
    if (isCurrent()) detailError.value = '日志详情加载失败'
  } finally {
    if (isCurrent()) detailLoading.value = false
  }
}

function toggleExpand(row: AiLogOut): void {
  if (expandedId.value === row.id) {
    clearDetail()
  } else {
    expandedId.value = row.id
    void readDetail(row.id)
  }
}

watch(logs, (items) => {
  const id = expandedId.value
  if (id === null) return
  if (!items.some(item => item.id === id)) clearDetail()
  else void readDetail(id)
}, { flush: 'sync' })

function formatDuration(ms?: number): string {
  if (!ms) return '-'
  if (ms < 1000) return `${ms}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    ElMessage.success('已复制到剪贴板')
  } catch {
    ElMessage.error('复制失败')
  }
}

/**
 * 跳转到项目详情页。
 * @param projectId - 项目 ID
 * @returns void
 */
function goProject(projectId: number): void {
  router.push(`/projects/${projectId}`)
}

/**
 * 跳转到审查任务详情页。
 * @param taskId - 审查任务 ID
 * @returns void
 */
function goTask(taskId: number): void {
  router.push(`/reviews/${taskId}`)
}

/**
 * 跳转到代码文件编辑页。
 * @param projectId - 文件所属项目 ID
 * @param fileId - 代码文件 ID
 * @returns void
 */
function goFile(projectId: number, fileId: number): void {
  router.push(`/code/${projectId}/file/${fileId}`)
}

watch([() => userStore.profile?.id, () => userStore.token], () => {
  clearDetail()
  reset()
  Object.assign(filters, defaultFilters)
  Object.assign(draft, defaultFilters)
  filtersVisible.value = false
  loadForCurrentAccount()
}, { flush: 'sync' })

onMounted(loadData)

useAgentPageRefresh({ pages: ['/admin/operations'], refresh: loadData })
</script>

<style scoped lang="scss">
.ai-log-list-page {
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
  align-items: center;
}

.filter-summary { color: var(--el-text-color-secondary); font-size: 13px; overflow-wrap: anywhere; }
.dialog-filter-fields { display: grid; gap: 16px; }
.dialog-filter-field { display: grid; gap: 6px; }
.filter-error { margin: 0; color: var(--el-color-danger); font-size: 13px; }

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

.pagination-wrapper :deep(.el-pagination) {
  flex-wrap: wrap;
  justify-content: flex-end;
  row-gap: 8px;
  max-width: 100%;
}

.text-muted {
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

/* ── 日志卡片列表(替代表格:摘要行突出模型/状态/Token/耗时,详情点击展开) ── */
.log-cards {
  display: grid;
  gap: 10px;
  min-height: 120px;
}

.log-load-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid #f4c7c7;
  border-radius: 10px;
  background: #fff7f7;
  color: #9b2c2c;
  font-size: 13px;
}

.log-load-error button {
  flex: 0 0 auto;
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid currentColor;
  border-radius: 7px;
  background: #fff;
  color: #6a63e9;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.log-load-error button:disabled { opacity: 0.6; cursor: wait; }
.log-load-error button:focus-visible { outline: 2px solid #5b58e8; outline-offset: 2px; }

.log-card {
  position: relative;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto auto;
  gap: 14px;
  align-items: center;
  padding: 13px 16px 13px 12px;
  border-radius: 12px;
  background: #fff;
  border: 1px solid var(--gray-100, #eef0f4);
  cursor: pointer;
  transition: transform 0.16s ease, box-shadow 0.16s ease, border-color 0.16s ease;
}

.log-card:hover {
  transform: translateY(-1.5px);
  box-shadow: 0 10px 24px rgba(23, 34, 62, 0.07);
  border-color: var(--brand-300, #a8c4fa);
}

/* 失败调用视觉锚点:左侧红条(band)+ 极浅红底,扫读时一眼定位 */
.log-card[data-status='failed'] {
  background: rgba(220, 73, 97, 0.035);
}

.log-card.expanded {
  border-color: var(--brand-300, #a8c4fa);
  box-shadow: 0 6px 18px rgba(23, 34, 62, 0.06);
}

.tc-band {
  width: 4px;
  height: 38px;
  border-radius: 999px;
}

.tc-band[data-status='success'] {
  background: #40a35f;
}

.tc-band[data-status='failed'] {
  background: var(--sev-severe, #dc4961);
}

.tc-main {
  display: grid;
  gap: 5px;
  min-width: 0;
}

.tc-line1 {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.tc-title {
  font-size: 13.5px;
  font-weight: 600;
}

.tc-model {
  padding: 1px 8px;
  border: 1px solid var(--gray-200, #e3e6eb);
  border-radius: 6px;
  font-size: 11px;
  color: var(--gray-600, #4e5769);
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tc-line2 {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--gray-500, #8a93a5);
}

.tc-meta {
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tc-link {
  font-size: 11px;
  height: auto;
  padding: 0;
}

.tc-metrics {
  display: grid;
  gap: 3px;
  justify-items: end;
  text-align: right;
  min-width: 92px;
}

.tc-tokens {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--gray-700, #3b4256);
}

.tc-duration {
  font-size: 11px;
  color: var(--gray-500, #8a93a5);
}

.tc-chevron {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--gray-400, #b6bdc9);
  cursor: pointer;
  transition: transform 0.18s ease, color 0.18s ease;
}

.tc-chevron:hover {
  color: var(--brand-500, #4078f4);
}

.tc-chevron.open {
  transform: rotate(180deg);
  color: var(--brand-500, #4078f4);
}

/* ── 展开详情:三段Token分解/分片/追溯/原始报文 ── */
.tc-detail {
  grid-column: 1 / -1;
  margin-top: 2px;
  padding-top: 12px;
  border-top: 1px dashed var(--gray-200, #e3e6eb);
  display: grid;
  gap: 12px;
  cursor: default;
}

.tc-detail-loading {
  font-size: 12px;
  color: var(--gray-500, #8a93a5);
}

.tc-detail-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px 18px;
}

.td-item {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.td-k {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--gray-400, #b6bdc9);
}

.td-v {
  font-size: 12px;
  color: var(--gray-700, #3b4256);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tc-trace {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.detail-section {
  margin-top: 4px;
}

.detail-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  margin-bottom: 8px;
}

.detail-content {
  font-size: 13px;
  line-height: 1.8;
  color: var(--el-text-color-regular);
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-radius: 4px;

  &.error-content {
    color: #f56c6c;
    white-space: pre-wrap;
    word-break: break-all;
  }
}

.detail-code {
  background: #1e1e1e;
  border-radius: 4px;
  padding: 12px;
  max-height: 350px;
  overflow: auto;

  pre {
    margin: 0;
    white-space: pre-wrap;
    word-break: break-all;

    code {
      color: #d4d4d4;
      font-size: 12px;
      line-height: 1.6;
      font-family: 'Consolas', 'Monaco', 'Courier New', monospace;
    }
  }
}

@media (prefers-reduced-motion: reduce) {
  .log-card,
  .tc-chevron {
    transition: none;
  }
}

@media (max-width: 760px) {
  .log-card {
    grid-template-columns: minmax(0, 1fr) auto;
  }

  .tc-band,
  .tc-chevron {
    display: none;
  }

  .tc-line2 {
    gap: 8px;
  }

  .tc-meta {
    max-width: 44vw;
  }

  .tc-detail-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
