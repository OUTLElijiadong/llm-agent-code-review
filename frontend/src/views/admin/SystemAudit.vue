<template>
  <div class="system-audit-page">
    <div class="page-header">
      <div>
        <h2>操作审计</h2>
        <p class="page-sub">
          展示当前账号有权查看的登录、用户管理、规则变更、Agent 调用和项目变更记录；模型请求日志在管理员「运行与审计」中查看。
        </p>
      </div>
    </div>

    <el-card shadow="hover">
      <div class="filter-bar">
        <el-input
          v-model="filters.keyword"
          aria-label="搜索操作描述或操作者"
          placeholder="搜索操作描述或操作者"
          clearable
          style="width: 240px"
          @change="reload"
        />
        <el-button aria-label="筛选操作审计" aria-haspopup="dialog" @click="openFilters">筛选</el-button>
        <span v-if="filterSummary" class="filter-summary">{{ filterSummary }}</span>
      </div>
      <PrismOptionsDialog v-model="filtersVisible" title="筛选操作审计">
        <div class="dialog-filter-fields">
          <label class="dialog-filter-field">
            <span>操作类型</span>
            <el-select v-model="draft.action" aria-label="操作类型" placeholder="全部操作类型" clearable>
              <el-option label="登录" value="login" />
              <el-option label="用户管理" value="user" />
              <el-option label="规则变更" value="rule" />
              <el-option label="Agent 调用" value="ai" />
              <el-option label="项目变更" value="project" />
            </el-select>
          </label>
          <el-checkbox v-model="draft.heartbeat">显示系统心跳</el-checkbox>
          <PrismDateRangeFields v-model:start="draft.start" v-model:end="draft.end" />
          <p v-if="!dateRangeValid" class="filter-error" role="status">请填写完整且有效的日期范围</p>
        </div>
        <template #footer>
          <el-button @click="filtersVisible = false">取消</el-button>
          <el-button type="primary" :disabled="!dateRangeValid" @click="applyFilters">应用</el-button>
        </template>
      </PrismOptionsDialog>

      <div v-loading="loading" class="audit-cards" role="list" data-testid="audit-cards">
        <EmptyState v-if="!loading && !loadError && !rows.length" description="暂无审计记录" />
        <article
          v-for="row in rows"
          :key="row.id"
          class="audit-card"
          :class="{ 'is-open': expandedId === row.id }"
          :data-status="row.status"
          role="listitem"
          tabindex="0"
          :aria-expanded="expandedId === row.id ? 'true' : 'false'"
          @click="toggleExpand(row.id)"
          @keydown.enter.self.prevent="toggleExpand(row.id)"
          @keydown.space.self.prevent="toggleExpand(row.id)"
        >
          <span class="ac-band" :data-status="row.status" aria-hidden="true"></span>
          <div class="ac-main">
            <div class="ac-line1">
              <el-tag size="small" :type="actionTagType(row.action)">{{ actionLabel(row.action) }}</el-tag>
              <b class="ac-actor">{{ row.actor_name || '系统' }}</b>
              <el-tag class="ac-status" size="small" :type="row.status === 'success' ? 'success' : 'danger'">
                {{ row.status === 'success' ? '成功' : '失败' }}
              </el-tag>
            </div>
            <div class="ac-line2 font-mono">
              <span>{{ formatDateTime(row.create_time) }}</span>
              <span>#{{ row.id }}</span>
              <span>{{ row.actor_id ? `用户 #${row.actor_id}` : 'system' }}</span>
            </div>
          </div>
          <el-icon class="ac-chevron" :class="{ 'is-open': expandedId === row.id }" aria-hidden="true">
            <ArrowDown />
          </el-icon>
          <div v-if="expandedId === row.id" class="ac-detail" @click.stop>
            <div class="ac-row">
              <span class="ac-label">对象</span>
              <span v-if="row.target_type" class="font-mono">{{ row.target_type }} · {{ row.target_id }}</span>
              <span v-else class="text-muted">-</span>
            </div>
            <div class="ac-row">
              <span class="ac-label">说明</span>
              <span v-if="row.content_redacted" class="ac-text" role="status">原文按账号隔离</span>
              <span v-else class="ac-text" :title="row.detail || ''">{{ row.detail || '-' }}</span>
            </div>
            <div class="ac-row">
              <span class="ac-label">来源</span>
              <span class="font-mono">{{ row.ip || '-' }}</span>
            </div>
            <div class="ac-row">
              <span class="ac-label">追溯</span>
              <el-button v-if="traceRoute(row)" link type="primary" size="small" @click="goTrace(row)">查看</el-button>
              <span v-else class="text-muted">已记录</span>
            </div>
          </div>
        </article>
      </div>

      <div v-if="loadError" class="audit-load-error" role="alert">
        <span>{{ loadError }}</span>
        <el-button :disabled="loading" @click="loadLogs">重试加载</el-button>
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
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useUserStore } from '@/stores/user'
import { useAgentChatScope } from '@/composables/useAgentChatScope'
import { useRouter } from 'vue-router'
import { ArrowDown } from '@element-plus/icons-vue'
import EmptyState from '@/components/common/EmptyState.vue'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import PrismDateRangeFields from '@/components/common/PrismDateRangeFields.vue'
import { formatDateTime } from '@/utils/format'
import { listAuditLogs } from '@/api/audit'
import type { AuditLogOut } from '@/types/audit'

const router = useRouter()
const userStore = useUserStore()
const auditScope = useAgentChatScope(() => userStore.profile?.id, () => userStore.token, () => '')
const loading = ref(false)
const rows = ref<AuditLogOut[]>([])
const total = ref(0)
const loadError = ref('')
const page = ref(1)
const pageSize = ref(20)
let auditRequestVersion = 0

const filters = reactive({
  action: '',
  keyword: '',
})
const dateRange = ref<[string, string] | null>(null)
const includeSystemHeartbeat = ref(false)

const filtersVisible = ref(false)
const draft = reactive({ action: '', heartbeat: false, start: '', end: '' })
const dateRangeValid = computed(() => (!draft.start && !draft.end)
  || Boolean(draft.start && draft.end && draft.start <= draft.end))
const filterSummary = computed(() => [
  filters.action && actionLabel(filters.action),
  includeSystemHeartbeat.value && '系统心跳',
  dateRange.value?.join(' 至 '),
].filter(Boolean).join(' · '))

function openFilters(): void {
  draft.action = filters.action
  draft.heartbeat = includeSystemHeartbeat.value
  draft.start = dateRange.value?.[0] ?? ''
  draft.end = dateRange.value?.[1] ?? ''
  filtersVisible.value = true
}

function applyFilters(): void {
  if (!filtersVisible.value || !dateRangeValid.value) return
  filtersVisible.value = false
  const nextRange: [string, string] | null = draft.start && draft.end ? [draft.start, draft.end] : null
  if (draft.action === filters.action && draft.heartbeat === includeSystemHeartbeat.value
    && nextRange?.[0] === dateRange.value?.[0] && nextRange?.[1] === dateRange.value?.[1]) return
  filters.action = draft.action
  includeSystemHeartbeat.value = draft.heartbeat
  dateRange.value = nextRange
  reload()
}

function changePage(value: number): void {
  if (page.value === value) return
  page.value = value
  void loadLogs()
}

function changePageSize(value: number): void {
  if (pageSize.value === value) return
  pageSize.value = value
  page.value = Math.min(page.value, Math.max(1, Math.ceil(total.value / value)))
  void loadLogs()
}

/** 当前展开详情的日志 ID(null = 全部收起)。 */
const expandedId = ref<number | null>(null)

function toggleExpand(id: number): void {
  expandedId.value = expandedId.value === id ? null : id
}

function actionLabel(action: string): string {
  const map: Record<string, string> = {
    login: '登录',
    user: '用户管理',
    rule: '规则变更',
    ai: 'Agent 调用',
    project: '项目变更',
    agent: 'Agent 配置',
  }
  return map[action] ?? action
}

function actionTagType(action: string): 'success' | 'warning' | 'danger' | 'info' | '' {
  const map: Record<string, 'success' | 'warning' | 'danger' | 'info' | ''> = {
    login: '',
    user: 'warning',
    rule: 'info',
    ai: 'success',
    project: 'info',
    agent: 'warning',
  }
  return map[action] ?? ''
}

async function loadLogs(): Promise<void> {
  // 退出时旧页面尚可能挂载；只有账号与 token 都有效才允许重新查询。
  if (!userStore.token || !userStore.profile) return
  const scopeCurrent = auditScope.captureAccount()
  const requestVersion = ++auditRequestVersion
  loading.value = true
  loadError.value = ''
  try {
    const data = await listAuditLogs({
      action: filters.action || undefined,
      keyword: filters.keyword || undefined,
      start: dateRange.value?.[0],
      end: dateRange.value?.[1],
      include_system_heartbeat: includeSystemHeartbeat.value,
      page: page.value,
      page_size: pageSize.value,
    })
    if (!scopeCurrent() || requestVersion !== auditRequestVersion) return
    rows.value = data.items
    total.value = data.total
  } catch (error) {
    if (!scopeCurrent() || requestVersion !== auditRequestVersion) return
    rows.value = []
    total.value = 0
    const message = error instanceof Error ? error.message
      : error && typeof error === 'object' ? (error as { message?: unknown }).message : undefined
    loadError.value = (typeof message === 'string' && message.trim()) || '审计记录加载失败，请重试。'
  } finally {
    if (scopeCurrent() && requestVersion === auditRequestVersion) loading.value = false
  }
}

function reload(): void {
  page.value = 1
  loadLogs()
}

/**
 * 根据审计对象类型计算可追溯页面。
 * @param row - 审计日志行
 * @returns 可跳转路由;无法定位单页时返回空字符串
 */
function traceRoute(row: AuditLogOut): string {
  const id = row.target_id
  if (row.target_type === 'project' && id) return `/projects/${id}`
  if (row.target_type === 'user') return '/admin/access?section=users'
  if (row.target_type === 'rule') return '/security?section=rules'
  if (row.target_type === 'proposal' || row.target_type === 'evolution') return '/admin/governance?section=evolution'
  return ''
}

/**
 * 跳转到审计对象对应页面。
 * @param row - 审计日志行
 * @returns void
 */
function goTrace(row: AuditLogOut): void {
  const target = traceRoute(row)
  if (target) router.push(target)
}


watch([() => userStore.profile?.id, () => userStore.token], () => {
  rows.value = []
  total.value = 0
  loadError.value = ''
  expandedId.value = null
  page.value = 1
  loading.value = false
  filters.action = ''
  filters.keyword = ''
  dateRange.value = null
  includeSystemHeartbeat.value = false
  filtersVisible.value = false
  Object.assign(draft, { action: '', heartbeat: false, start: '', end: '' })
  if (userStore.token && userStore.profile) void loadLogs()
}, { flush: 'sync' })
onMounted(loadLogs)

useAgentPageRefresh({ pages: ['/admin/operations', '/admin/access', '/admin/governance', '/audit'], refresh: loadLogs })
</script>

<style scoped lang="scss">
.system-audit-page {
  padding: var(--spacing-lg);
}

.page-header {
  margin-bottom: var(--spacing-lg);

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

.filter-bar {
  display: flex;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 16px;
  align-items: center;
}

.filter-summary {
  color: var(--color-text-secondary, #909399);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.dialog-filter-fields {
  display: grid;
  gap: 16px;
}

.dialog-filter-field {
  display: grid;
  gap: 6px;
}

.filter-error {
  margin: 0;
  color: var(--color-danger, #d9304f);
  font-size: 13px;
}

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

.audit-load-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 120px;
  color: var(--color-danger, #d9304f);
}

.text-muted {
  color: var(--color-text-secondary, #909399);
}

/* ── 审计卡片列表(替代表格:摘要行点击展开详情,说明全文不再截断) ── */
.audit-cards {
  display: grid;
  gap: 10px;
  min-height: 120px;
}
.audit-card {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  gap: 4px 14px;
  align-items: center;
  padding: 12px 16px 12px 12px;
  border-radius: 12px;
  background: #fff;
  border: 1px solid var(--gray-100, #eef0f4);
  cursor: pointer;
  transition: transform .16s ease, box-shadow .16s ease, border-color .16s ease;
}
.audit-card:hover {
  transform: translateY(-1.5px);
  box-shadow: 0 10px 24px rgba(23, 34, 62, .07);
  border-color: var(--brand-300, #a8c4fa);
}
.audit-card.is-open {
  border-color: var(--brand-300, #a8c4fa);
  box-shadow: 0 6px 16px rgba(23, 34, 62, .06);
}
.audit-card:focus-visible {
  outline: 2px solid var(--brand-400, #6f9df7);
  outline-offset: 2px;
}
.ac-band {
  width: 4px;
  height: 38px;
  border-radius: 999px;
  background: var(--sev-severe, #dc4961);
}
.ac-band[data-status='success'] {
  background: #40a35f;
}
.ac-main {
  display: grid;
  gap: 5px;
  min-width: 0;
}
.ac-line1 {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ac-actor {
  font-size: 13.5px;
  font-weight: 600;
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ac-status {
  margin-left: auto;
}
.ac-line2 {
  display: flex;
  gap: 14px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--color-text-secondary, #909399);
}
.ac-chevron {
  color: var(--color-text-secondary, #909399);
  font-size: 13px;
  transition: transform .18s ease, color .18s ease;
}
.ac-chevron.is-open {
  transform: rotate(180deg);
  color: var(--brand-500, #4078f4);
}
.ac-detail {
  grid-column: 1 / -1;
  display: grid;
  gap: 8px;
  margin-top: 6px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--el-fill-color-light, #f5f7fa);
}
.ac-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 12.5px;
}
.ac-label {
  flex: none;
  width: 32px;
  color: var(--color-text-secondary, #909399);
  font-size: 11.5px;
}
.ac-text {
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 200px;
  overflow: auto;
}

@media (prefers-reduced-motion: reduce) {
  .audit-card,
  .ac-chevron {
    transition: none;
  }
  .audit-card:hover {
    transform: none;
  }
}
@media (max-width: 760px) {
  .audit-card {
    padding: 10px 12px 10px 10px;
    gap: 4px 10px;
  }
  .ac-actor {
    max-width: 46vw;
  }
  .ac-status {
    margin-left: 0;
  }
  .ac-line2 {
    gap: 10px;
  }
}
</style>
