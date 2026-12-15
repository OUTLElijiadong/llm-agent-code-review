<script setup lang="ts">
import { useAgentPageRefresh } from '@/composables/useAgentPageRefresh'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { ArrowRight, Lock, TrendCharts } from '@element-plus/icons-vue'
import {
  getSecurityChecklist,
  getSecurityDashboard,
  getVulnerabilityRecords,
  type VulnerabilityRecordOut,
  type VulnerabilitySourceCode,
  type VulnerabilitySourceQueryOut,
  type VulnerabilitySourceStatusOut,
} from '@/api/security'
import type {
  SecurityChecklistItem,
  SecurityChecklistOut,
  SecurityDashboardSummaryOut,
} from '@/types/security'
import SecurityScanModal from '@/components/security/SecurityScanModal.vue'
import { OWASP_TOP10, SECURITY_CATALOG_METADATA, type OwaspDoc } from './owasp-knowledge'
import { CN_VULN_PORTALS, CN_SECURITY_STANDARDS } from './cnnvd-knowledge'
import { useUserStore } from '@/stores/user'
import { formatServerTime } from '@/utils/serverTime'
import { actionableError, mustDiscardReadSnapshot } from '@/composables/withFeedback'

withDefaults(defineProps<{ embedded?: boolean }>(), {
  embedded: false,
})

const router = useRouter()
const userStore = useUserStore()

const loading = ref(false)
const checklist = ref<SecurityChecklistOut | null>(null)
const dashboardData = ref<SecurityDashboardSummaryOut | null>(null)
const dashboardLoading = ref(false)
const dashboardError = ref('')
const checklistError = ref('')
const vulnerabilityQuery = ref('')
const vulnerabilityData = ref<VulnerabilitySourceQueryOut | null>(null)
const vulnerabilityLoading = ref(false)
const vulnerabilityError = ref('')
let disposed = false
let mounted = false
let vulnerabilityRequestVersion = 0
const selectedOwasp = ref<OwaspDoc | null>(null)
const detailVisible = ref(false)
const securityScanVisible = ref(false)

const vulnerabilitySources = computed(() => {
  const sources = vulnerabilityData.value?.sources ?? []
  return (['cnvd', 'cnnvd'] as const).map(code => sources.find(source => source.code === code) ?? null)
})

const visibleVulnerabilityRecords = computed(() => {
  const connected = new Set(
    (vulnerabilityData.value?.sources ?? [])
      .filter(source => source.status === 'available' && source.connected === true)
      .map(source => source.code),
  )
  return (vulnerabilityData.value?.records ?? []).filter(record => (
    connected.has(record.source) && isOfficialVulnerabilityRecord(record)
  ))
})

const hiddenVulnerabilityRecordCount = computed(() => (
  (vulnerabilityData.value?.records.length ?? 0) - visibleVulnerabilityRecords.value.length
))

const vulnerabilityEmptyMessage = computed(() => {
  if (!vulnerabilityData.value || visibleVulnerabilityRecords.value.length > 0) return ''
  const sources = vulnerabilityData.value.sources
  const emptySources = sources.filter(source => source.status === 'empty')
  if (emptySources.length > 0) {
    const scopes = [...new Set(emptySources.map(source => source.query_scope).filter(Boolean))].join('、')
    const emptyNames = emptySources.map(source => source.name).join('、')
    const allSourcesReturnedNoRecords = sources.every(source => (
      source.status === 'empty' || (source.status === 'available' && source.connected === true)
    ))
    const noRecordsMessage = `${emptyNames} 未返回匹配记录（范围：${scopes || '后端未提供'}），不代表官方库全库无匹配。`
    return allSourcesReturnedNoRecords
      ? noRecordsMessage
      : `${noRecordsMessage}至少一个官方来源本次查询未成功；当前空列表不能判定无匹配。`
  }
  const allSourcesSucceeded = sources.length > 0 && sources.every(source => (
    source.status === 'available' && source.connected === true
  ))
  if (!allSourcesSucceeded) return '至少一个官方来源本次查询未成功；当前空列表不能判定无匹配。'
  const scopes = [...new Set(sources.map(source => source.query_scope).filter(Boolean))].join('、')
  return `本次查询未返回记录（范围：${scopes || '后端未提供'}），不代表官方库全库无匹配。`
})

const owaspHotspotSourceResolution = computed(() => ({
  displayLabel: 'OWASP 分类参考',
  message: `${vulnerabilitySources.value.map(source => (
    `${source?.name ?? sourceName(source?.code)}：${source ? vulnerabilityStatusLabel(source) : '尚未取得状态'}`
  )).join('；')}。OWASP 仅作风险分类参考，不代表 CNVD/CNNVD 命中。`,
}))

const secretCount = computed(() => checklist.value?.secret_patterns.length ?? '—')
const staticCount = computed(() => checklist.value?.static_rules.length ?? '—')
const canScan = computed(() => userStore.hasPermission('security:scan'))
const canViewProjects = computed(() => userStore.hasPermission('project:view'))
const canCreateProject = computed(() => userStore.hasPermission('project:create'))

const scoreColor = computed(() => {
  const s = dashboardData.value?.avg_risk_score
  if (s === null || s === undefined) return 'var(--gray-400)'
  if (s >= 80) return '#4FB87A'
  if (s >= 50) return '#D9A857'
  return '#DC4961'
})

const hasProjectData = computed(() => {
  return dashboardData.value && dashboardData.value.project_count > 0
})

const hasScannedData = computed(() => {
  return dashboardData.value && dashboardData.value.scanned_project_count > 0
})

const owaspColors: Record<string, string> = {
  A01: '#C92A6E',
  A02: '#D93B3B',
  A03: '#E25C73',
  A04: '#E27C4A',
  A05: '#D9A857',
  A06: '#9F7AEA',
  A07: '#5B58E8',
  A08: '#4B9BFF',
  A09: '#3DBCD9',
  A10: '#2A9D8F',
}

async function loadChecklist(): Promise<void> {
  if (loading.value || disposed) return
  loading.value = true
  try {
    const result = await getSecurityChecklist()
    if (disposed) return
    checklist.value = result
    checklistError.value = ''
  } catch (error) {
    if (disposed) return
    if (mustDiscardReadSnapshot(error)) checklist.value = null
    checklistError.value = readFailure(error, '安全规则清单', Boolean(checklist.value))
  } finally {
    if (!disposed) loading.value = false
  }
}

function readFailure(error: unknown, subject: string, hasSnapshot: boolean): string {
  const detail = actionableError(error, '服务暂不可用')
  return `${subject}读取失败：${detail.message}。${hasSnapshot ? '保留上次成功结果，当前数据尚未更新。' : '尚未取得结果。'}${detail.nextAction || '请重试读取。'}${detail.requestId ? ` 请求编号：${detail.requestId}` : ''}`
}

function openOwaspDetail(owasp: OwaspDoc): void {
  selectedOwasp.value = owasp
  detailVisible.value = true
}

async function loadDashboardSummary(): Promise<void> {
  if (dashboardLoading.value || disposed) return
  dashboardLoading.value = true
  try {
    const result = await getSecurityDashboard(30)
    if (disposed) return
    dashboardData.value = result
    dashboardError.value = ''
  } catch (error) {
    if (disposed) return
    if (mustDiscardReadSnapshot(error)) dashboardData.value = null
    dashboardError.value = readFailure(error, '安全概览', Boolean(dashboardData.value))
  } finally {
    if (!disposed) dashboardLoading.value = false
  }
}

function sourceName(code: VulnerabilitySourceCode | undefined): string {
  if (code === 'cnvd') return 'CNVD'
  if (code === 'cnnvd') return 'CNNVD'
  return '未知来源'
}

function vulnerabilityStatusLabel(source: VulnerabilitySourceStatusOut): string {
  if (source.status === 'available' && source.connected === true) return '已连接'
  if (source.status === 'available') return '未确认连接'
  const labels: Record<NonNullable<VulnerabilitySourceStatusOut['status']>, string> = {
    not_checked: '尚未核验',
    available: '未确认连接',
    empty: '未返回匹配记录',
    blocked: '访问受阻',
    rate_limited: '请求限流',
    timeout: '查询超时',
    unavailable: '当前不可用',
    invalid_response: '响应无效',
    stale: '状态待重核验',
  }
  return source.status ? labels[source.status] : '尚未核验'
}

function sourceStateLabel(status: string | null): string {
  if (status === 'blocked') return '访问受阻'
  if (status === 'rate_limited') return '请求限流'
  if (status === 'timeout') return '查询超时'
  if (status === 'unavailable') return '当前不可用'
  if (status === 'available') return '已连接'
  return status || '未知'
}

function recordCoverageLabel(scope: VulnerabilityRecordOut['coverage_scope']): string {
  return scope === 'ai_sector' ? '人工智能行业子库（非CNVD全库）' : ''
}

function isOfficialVulnerabilityRecord(record: VulnerabilityRecordOut): boolean {
  if (record.source !== 'cnvd' && record.source !== 'cnnvd') return false
  const recordHosts = record.source === 'cnvd'
    ? new Set(['www.cnvd.org.cn', 'cnvd.org.cn'])
    : new Set(['www.cnnvd.org.cn', 'cnnvd.org.cn'])
  const evidenceHosts = new Set(recordHosts)
  if (record.source === 'cnvd' && record.coverage_scope === 'ai_sector') {
    evidenceHosts.add('ai.cnvd.org.cn')
  }
  try {
    const url = new URL(record.url)
    const evidenceUrl = new URL(record.evidence_url)
    return url.protocol === 'https:'
      && recordHosts.has(url.hostname.toLowerCase())
      && !url.port
      && url.pathname !== '/'
      && evidenceUrl.protocol === 'https:'
      && evidenceHosts.has(evidenceUrl.hostname.toLowerCase())
      && !evidenceUrl.port
      && /^[a-f\d]{64}$/i.test(record.evidence_sha256)
      && Boolean(record.record_id.trim() && record.title.trim())
  } catch {
    return false
  }
}

async function loadVulnerabilityRecords(): Promise<void> {
  if (vulnerabilityLoading.value || disposed) return
  const version = ++vulnerabilityRequestVersion
  const accountScope = JSON.stringify([userStore.token, userStore.profile?.id])
  const requestIsCurrent = () => !disposed
    && version === vulnerabilityRequestVersion
    && accountScope === JSON.stringify([userStore.token, userStore.profile?.id])
  vulnerabilityLoading.value = true
  vulnerabilityError.value = ''
  vulnerabilityData.value = null
  try {
    const result = await getVulnerabilityRecords({
      q: vulnerabilityQuery.value.trim(),
      source: 'all',
      limit: 10,
    })
    if (!requestIsCurrent()) return
    vulnerabilityData.value = result
  } catch (error) {
    if (!requestIsCurrent()) return
    vulnerabilityError.value = readFailure(error, 'CNVD/CNNVD 查询', false)
  } finally {
    if (requestIsCurrent()) vulnerabilityLoading.value = false
  }
}

watch(() => [userStore.token, userStore.profile?.id], () => {
  vulnerabilityRequestVersion += 1
  vulnerabilityLoading.value = false
  vulnerabilityData.value = null
  vulnerabilityError.value = ''
  if (mounted && !disposed) void loadVulnerabilityRecords()
})

function gotoProjects(): void {
  if (!canViewProjects.value) return
  router.push('/projects')
}

function openAllProjectScan(): void {
  if (!canScan.value) return
  securityScanVisible.value = true
}

function jumpAndCloseDetail(): void {
  if (!canScan.value || !canViewProjects.value) return
  detailVisible.value = false
  router.push('/projects')
}

onMounted(() => {
  mounted = true
  loadChecklist()
  loadDashboardSummary()
  loadVulnerabilityRecords()
})
onBeforeUnmount(() => {
  disposed = true
  mounted = false
  vulnerabilityRequestVersion += 1
})

useAgentPageRefresh({ pages: ['/security', '/reviews'], refresh: () => Promise.all([loadChecklist(), loadDashboardSummary()]) })
</script>

<template>
  <div class="security-center-page">
    <header class="page-head">
      <div>
        <h2 class="page-title font-display">
          <el-icon><Lock /></el-icon>
          {{ embedded ? '安全态势与标准' : '安全中心' }}
        </h2>
        <p class="page-sub">
          OWASP Top 10 知识库 ·
          <b class="hl">{{ secretCount }}</b> 类敏感信息规则 ·
          <b class="hl">{{ staticCount }}</b> 条静态语义规则 ·
          覆盖代码审查中的网络安全维度
        </p>
      </div>
      <div v-if="canScan" class="page-actions">
        <el-button type="primary" :icon="Lock" @click="openAllProjectScan">
          全量扫描
        </el-button>
        <el-button v-if="canViewProjects" :icon="ArrowRight" @click="gotoProjects">
          单项目扫描
        </el-button>
      </div>
    </header>

    <SecurityScanModal
      v-model="securityScanVisible"
      source="all-projects"
      :ref-id="null"
      ref-name="全部可见项目"
    />

    <!-- ========== 我的项目安全概览 (v2.1.1) ========== -->
    <section class="block overview" v-loading="dashboardLoading">
      <header class="block-head">
        <h3 class="block-title">
          <el-icon><TrendCharts /></el-icon>
          我的项目安全概览
        </h3>
        <p class="block-sub">近 30 天安全态势</p>
        <el-button data-testid="refresh-dashboard" :disabled="dashboardLoading" @click="loadDashboardSummary">
          {{ dashboardLoading ? '正在读取概览…' : dashboardError ? '重试读取概览' : '刷新概览' }}
        </el-button>
      </header>

      <p v-if="dashboardError" data-testid="dashboard-error" class="read-error" role="alert">{{ dashboardError }}</p>

      <div v-if="dashboardData" class="overview-body">
        <!-- 有项目但未扫描 -->
        <div v-if="hasProjectData && !hasScannedData" class="overview-hint">
          <div class="hint-icon">🛡</div>
          <div class="hint-text">
            你有 <b>{{ dashboardData.project_count }}</b> 个项目还未进行安全审计。
            <template v-if="canScan">点击「全量扫描」开始分析。</template>
          </div>
          <div v-if="canScan" class="hint-actions">
            <el-button size="small" type="primary" :icon="Lock" @click="openAllProjectScan">
              全量扫描
            </el-button>
            <el-button v-if="canViewProjects" size="small" :icon="ArrowRight" @click="gotoProjects">
              单项目扫描
            </el-button>
          </div>
        </div>

        <!-- 无项目 -->
        <div v-else-if="!hasProjectData" class="overview-hint">
          <div class="hint-icon">📁</div>
          <div class="hint-text">还没有项目可分析。</div>
          <div v-if="canCreateProject && canViewProjects" class="hint-actions">
            <el-button size="small" type="primary" @click="gotoProjects">
              创建项目
            </el-button>
          </div>
        </div>

        <!-- 完整数据 -->
        <div v-else class="overview-stats">
          <div class="ov-stat-cards">
            <div class="ov-card">
              <div class="ov-num font-display" :style="{ color: scoreColor }">
                {{ dashboardData.avg_risk_score === null ? '—' : dashboardData.avg_risk_score }}
              </div>
              <div class="ov-label">平均风险评分</div>
            </div>
            <div class="ov-card">
              <div class="ov-num font-display sev-severe">{{ dashboardData.severe_issues_total }}</div>
              <div class="ov-label">严重问题</div>
            </div>
            <div class="ov-card">
              <div class="ov-num font-display sev-high">{{ dashboardData.high_issues_total }}</div>
              <div class="ov-label">高危问题</div>
            </div>
            <div class="ov-card">
              <div class="ov-num font-display sev-medium">{{ dashboardData.medium_issues_total }}</div>
              <div class="ov-label">中危问题</div>
            </div>
            <div class="ov-card">
              <div class="ov-num font-display sev-low">{{ dashboardData.low_issues_total }}</div>
              <div class="ov-label">低危问题</div>
            </div>
            <div class="ov-card">
              <div class="ov-num font-display">{{ dashboardData.scanned_project_count }}<span class="ov-unit">/{{ dashboardData.project_count }}</span></div>
              <div class="ov-label">已扫描项目</div>
            </div>
          </div>

          <div v-if="dashboardData.owasp_hotspots.length" class="ov-hotspots">
            <span class="ov-hot-title">{{ owaspHotspotSourceResolution.displayLabel }} · {{ owaspHotspotSourceResolution.message }}</span>
            <div class="ov-hot-list">
              <span
                v-for="(h, i) in dashboardData.owasp_hotspots.slice(0, 5)"
                :key="h.owasp"
                class="ov-hot-item"
              >
                <span class="ov-hot-rank font-mono">#{{ i + 1 }}</span>
                <span class="ov-hot-name">{{ h.owasp }}</span>
                <span class="ov-hot-count font-mono">{{ h.count }}</span>
              </span>
            </div>
          </div>
        </div>
      </div>
    </section>

    <!-- ========== 中国漏洞库来源与匹配状态 ========== -->
    <section class="block">
      <header class="block-head">
        <h3 class="block-title">中国漏洞库来源与匹配状态</h3>
        <p class="block-sub">分别展示 CNVD 与 CNNVD 官方查询结果；OWASP 仅用于风险分类参考，不代表漏洞库命中。</p>
      </header>
      <div class="cn-source-status" data-testid="cn-source-status" role="status">
        <div v-for="(source, index) in vulnerabilitySources" :key="index" class="cn-source-row">
          <template v-if="source">
            <b>{{ source.name }}：{{ vulnerabilityStatusLabel(source) }}</b>
            <span>{{ source.status_message || '后端未提供来源状态说明。' }}</span>
            <span v-if="source.checked_at">核验：{{ formatServerTime(source.checked_at, 'datetime-label') }}</span>
            <span v-if="source.http_status !== null">HTTP {{ source.http_status }}</span>
            <span v-if="source.upstream_code">上游码 {{ source.upstream_code }}</span>
            <span v-if="source.cached">当前为缓存/退避观察，非本次新网络核验</span>
            <span v-if="typeof source.retry_after_seconds === 'number'">建议等待 {{ source.retry_after_seconds }} 秒后再试</span>
            <span v-if="source.coverage_label">覆盖范围：{{ source.coverage_label }}（{{ source.coverage_scope }}）</span>
            <span v-if="source.primary_status || source.primary_http_status !== null">
              主库：{{ sourceStateLabel(source.primary_status) }}<template v-if="source.primary_http_status !== null">，HTTP {{ source.primary_http_status }}</template>
            </span>
            <span v-if="source.query_scope">查询范围：{{ source.query_scope }}</span>
            <span v-for="(evidence, evidenceIndex) in source.evidence" :key="`${evidence.url}:${evidence.checked_at}`">
              证据{{ evidenceIndex + 1 }} HTTP {{ evidence.http_status ?? '未知' }}{{ evidence.cached ? '（缓存证据）' : '（本次请求证据）' }}
            </span>
            <a v-if="source.evidence[0]?.url" :href="source.evidence[0].url" target="_blank" rel="noopener noreferrer">
              查看官方查询端点
            </a>
          </template>
          <template v-else>{{ sourceName(undefined) }}：尚未取得状态</template>
        </div>
        <p class="cn-owasp-note">OWASP 分类参考仅用于风险归类，不代表 CNVD/CNNVD 命中。</p>
      </div>
      <form class="cn-query-controls" @submit.prevent="loadVulnerabilityRecords">
        <el-input
          v-model="vulnerabilityQuery"
          data-testid="vulnerability-query"
          maxlength="200"
          clearable
          placeholder="漏洞编号或关键词"
          aria-label="漏洞编号或关键词"
        />
        <el-button data-testid="search-vulnerabilities" native-type="submit" :disabled="vulnerabilityLoading" @click="loadVulnerabilityRecords">
          {{ vulnerabilityLoading ? '查询中…' : '查询官方来源' }}
        </el-button>
        <el-button data-testid="refresh-cn-sources" :disabled="vulnerabilityLoading" @click="loadVulnerabilityRecords">
          刷新来源状态
        </el-button>
      </form>
      <p v-if="vulnerabilityError" data-testid="cn-query-error" class="read-error" role="alert">{{ vulnerabilityError }}</p>
      <div v-if="vulnerabilityLoading && !vulnerabilityData" class="cn-record-state" role="status">正在读取后端来源状态与查询结果…</div>
      <div v-else-if="!vulnerabilityData" data-testid="cn-vulnerability-records" class="cn-record-state">
        尚未取得本次查询结果。
      </div>
      <div v-else data-testid="cn-vulnerability-records" class="cn-records">
        <p class="cn-record-state">检索词：{{ vulnerabilityData.query || '最新公开记录' }} · 当前展示 {{ visibleVulnerabilityRecords.length }} 条可核验记录</p>
        <p v-if="vulnerabilityEmptyMessage" class="cn-record-state">{{ vulnerabilityEmptyMessage }}</p>
        <p v-if="hiddenVulnerabilityRecordCount" class="cn-record-state" role="alert">
          {{ hiddenVulnerabilityRecordCount }} 条记录因来源状态或官方链接证据不完整而隐藏。
        </p>
        <article v-for="record in visibleVulnerabilityRecords" :key="`${record.source}:${record.record_id}`" class="cn-record">
          <div class="cn-record-head">
            <span class="cn-record-source">{{ sourceName(record.source) }}</span>
            <a :href="record.url" target="_blank" rel="noopener noreferrer">{{ record.record_id }} · {{ record.title }}</a>
          </div>
          <p v-if="record.description">{{ record.description }}</p>
          <p class="cn-record-meta">
            <span v-if="record.severity">级别：{{ record.severity }}</span>
            <span v-if="recordCoverageLabel(record.coverage_scope)">覆盖范围：{{ recordCoverageLabel(record.coverage_scope) }}</span>
            <span v-if="record.source_date">来源日期：{{ record.source_date }}</span>
            <span v-if="record.cve_ids.length">CVE：{{ record.cve_ids.join('、') }}</span>
            <span v-if="record.cwe_ids.length">CWE：{{ record.cwe_ids.join('、') }}</span>
            <span>查询时间：{{ formatServerTime(record.checked_at, 'datetime-label') }}</span>
            <span>匹配类型：{{ record.match_type }}</span>
            <a :href="record.evidence_url" target="_blank" rel="noopener noreferrer">查看响应来源</a>
          </p>
        </article>
      </div>
      <div class="cn-portal-grid">
        <a
          v-for="portal in CN_VULN_PORTALS"
          :key="portal.name"
          class="cn-portal-card"
          :href="portal.url"
          target="_blank"
          rel="noopener noreferrer"
        >
          <div class="cn-portal-head">
            <b>{{ portal.name }}</b>
            <span class="cn-portal-full">{{ portal.fullName }}</span>
          </div>
          <div class="cn-portal-operator">{{ portal.operator }}</div>
          <p class="cn-portal-note">{{ portal.note }}</p>
        </a>
      </div>
      <div class="cn-standard-list">
        <p class="cn-standard-heading">国家标准参考（独立于漏洞库记录匹配，不代表扫描认证）</p>
        <span
          v-for="std in CN_SECURITY_STANDARDS"
          :key="std.code"
          class="cn-standard-chip"
          :title="std.note"
        >
          <b class="font-mono">{{ std.code }}</b> {{ std.name }}
        </span>
      </div>
    </section>

    <!-- ========== OWASP Top 10 参考分类 ========== -->
    <section class="block">
      <header class="block-head">
        <h3 class="block-title">OWASP Top 10 · {{ SECURITY_CATALOG_METADATA.owasp_version }}</h3>
        <p class="block-sub">
          风险分类参考，不代表 CNVD/CNNVD 命中。
          CWE {{ SECURITY_CATALOG_METADATA.cwe_version }} · 官方弱点 {{ SECURITY_CATALOG_METADATA.cwe_weakness_count }} 项 ·
          核验于 {{ SECURITY_CATALOG_METADATA.verified_at }}。
          <a :href="SECURITY_CATALOG_METADATA.owasp_source_url" target="_blank" rel="noopener noreferrer">OWASP 官方来源</a>
          · <a href="https://cwe.mitre.org/data/index.html" target="_blank" rel="noopener noreferrer">CWE 官方来源</a>
        </p>
        <p class="block-sub">
          {{ SECURITY_CATALOG_METADATA.mapping_note }}
          历史报告保留生成时的版本标签。
        </p>
        <p class="block-sub">
          {{ SECURITY_CATALOG_METADATA.cve_scope }}
          点击任一项目可查看中文详解 + 防范代码示例。
        </p>
      </header>

      <div class="owasp-grid">
        <article
          v-for="owasp in OWASP_TOP10"
          :key="owasp.code"
          class="owasp-card"
          :style="{
            '--card-color': owaspColors[owasp.code] || '#5B58E8',
          }"
          tabindex="0"
          role="button"
          @click="openOwaspDetail(owasp)"
          @keyup.enter="openOwaspDetail(owasp)"
          @keydown.space.prevent="openOwaspDetail(owasp)"
        >
          <div class="owasp-code">{{ owasp.code }}</div>
          <div class="owasp-name-zh">{{ owasp.name_zh }}</div>
          <div class="owasp-name-en">{{ owasp.name_en }}</div>
          <div class="owasp-cwe-chips">
            <span
              v-for="cwe in owasp.cwe_refs.slice(0, 3)"
              :key="cwe"
              class="cwe-chip font-mono"
            >
              {{ cwe }}
            </span>
            <span
              v-if="owasp.cwe_refs.length > 3"
              class="cwe-chip cwe-chip-more font-mono"
            >
              +{{ owasp.cwe_refs.length - 3 }}
            </span>
          </div>
        </article>
      </div>
    </section>

    <!-- ========== 敏感信息正则规则 ========== -->
    <section class="block">
      <header class="block-head">
        <h3 class="block-title">敏感信息识别规则</h3>
        <p class="block-sub">
          确定性正则匹配,扫描文件中的硬编码 API Key、Token、密码、私钥等。
          命中后默认 <code>severity = 严重</code>,无 LLM 调用成本。
        </p>
        <el-button data-testid="refresh-checklist" :disabled="loading" @click="loadChecklist">
          {{ loading ? '正在读取规则…' : checklistError ? '重试读取规则清单' : '刷新规则清单' }}
        </el-button>
      </header>

      <p v-if="checklistError" data-testid="checklist-error" class="read-error" role="alert">{{ checklistError }}</p>

      <div class="rule-table-wrap" v-loading="loading">
        <el-table
          v-if="checklist?.secret_patterns.length"
          :data="checklist.secret_patterns"
          border
          stripe
          size="small"
          empty-text="加载中..."
        >
          <el-table-column label="名称" min-width="180">
            <template #default="{ row }: { row: SecurityChecklistItem }">
              <span class="rule-name">{{ row.name }}</span>
            </template>
          </el-table-column>
          <el-table-column label="CWE" width="120">
            <template #default="{ row }: { row: SecurityChecklistItem }">
              <el-tag size="small" type="info" class="font-mono">{{ row.cwe }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="OWASP" min-width="240">
            <template #default="{ row }: { row: SecurityChecklistItem }">
              <span class="font-mono small-mono">{{ row.owasp }}</span>
            </template>
          </el-table-column>
          <el-table-column label="说明" min-width="220">
            <template #default="{ row }: { row: SecurityChecklistItem }">
              {{ row.description }}
            </template>
          </el-table-column>
        </el-table>
        <p v-else-if="checklist && !loading" class="block-sub">未配置敏感信息规则。</p>
      </div>
    </section>

    <!-- ========== 静态语义规则 ========== -->
    <section class="block">
      <header class="block-head">
        <h3 class="block-title">静态语义规则</h3>
        <p class="block-sub">
          形态识别:弱加密算法 (MD5/SHA1/DES/ECB)、危险 API (eval/pickle.loads)、
          HTTP 响应头缺失。也无 LLM 成本,确定性命中。
        </p>
      </header>

      <div class="rule-table-wrap" v-loading="loading">
        <el-table
          v-if="checklist?.static_rules.length"
          :data="checklist.static_rules"
          border
          stripe
          size="small"
          empty-text="加载中..."
        >
          <el-table-column label="代号" width="200">
            <template #default="{ row }: { row: SecurityChecklistItem }">
              <span class="font-mono small-mono">{{ row.code }}</span>
            </template>
          </el-table-column>
          <el-table-column label="规则名" min-width="180">
            <template #default="{ row }: { row: SecurityChecklistItem }">
              <span class="rule-name">{{ row.name }}</span>
            </template>
          </el-table-column>
          <el-table-column label="CWE" width="120">
            <template #default="{ row }: { row: SecurityChecklistItem }">
              <el-tag size="small" type="info" class="font-mono">{{ row.cwe }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="说明" min-width="220">
            <template #default="{ row }: { row: SecurityChecklistItem }">
              {{ row.description }}
            </template>
          </el-table-column>
        </el-table>
        <p v-else-if="checklist && !loading" class="block-sub">未配置静态语义规则。</p>
      </div>
    </section>

    <!-- ========== 用法指引 ========== -->
    <section v-if="canScan" class="block usage">
      <h3 class="block-title">我能帮你做什么</h3>
      <ul class="usage-list">
        <li>
          <span class="usage-glyph">🛡</span>
          <div>
            <b>全量项目安全扫描</b>
            <span>
              在本页点击 <kbd>全量扫描</kbd>,
              对当前账号可见的所有活跃项目统一执行安全审计并聚合风险。
            </span>
          </div>
        </li>
        <li>
          <span class="usage-glyph">◎</span>
          <div>
            <b>单项目威胁建模</b>
            <span>
              在「项目详情」点 <kbd>🛡 安全审计</kbd>,
              获得跨文件数据流追踪 + OWASP/CWE 标签 + 风险评分。
            </span>
          </div>
        </li>
        <li>
          <span class="usage-glyph">🔁</span>
          <div>
            <b>任务级安全复审</b>
            <span>
              在「审查详情」点 <kbd>🛡 安全复审</kbd>,
              给已检出的安全 issue 自动打 OWASP / CWE 标签。
            </span>
          </div>
        </li>
        <li>
          <span class="usage-glyph">💬</span>
          <div>
            <b>自然语言入口</b>
            <span>
              在 Agent 助手中说 <kbd>"对项目 12 做安全审计"</kbd>,
              <code>security_sentinel</code> Agent 会自动完成扫描。
            </span>
          </div>
        </li>
      </ul>
    </section>

    <!-- ========== OWASP 详细页 Dialog ========== -->
    <el-dialog
      v-model="detailVisible"
      width="780px"
      top="5vh"
      :close-on-click-modal="false"
      :title="selectedOwasp ? `${selectedOwasp.code} · ${selectedOwasp.name_zh}` : ''"
    >
      <div v-if="selectedOwasp" class="owasp-detail">
        <div class="detail-subtitle">{{ selectedOwasp.name_en }}</div>
        <a :href="selectedOwasp.source_url" target="_blank" rel="noopener noreferrer">查看 {{ selectedOwasp.owasp }} 官方原文</a>

        <section class="detail-section">
          <h4>定义</h4>
          <p>{{ selectedOwasp.definition }}</p>
        </section>

        <section class="detail-section">
          <h4>危害</h4>
          <p>{{ selectedOwasp.harm }}</p>
        </section>

        <section class="detail-section">
          <h4>❌ 反面示例</h4>
          <pre class="code-block bad">{{ selectedOwasp.bad_example.code }}</pre>
        </section>

        <section class="detail-section">
          <h4>✅ 正确做法</h4>
          <pre class="code-block good">{{ selectedOwasp.good_example.code }}</pre>
        </section>

        <section class="detail-section">
          <h4>防范要点</h4>
          <ul class="prev-list">
            <li v-for="(p, i) in selectedOwasp.prevention" :key="i">{{ p }}</li>
          </ul>
        </section>

        <section class="detail-section">
          <h4>关联 CWE</h4>
          <div class="cwe-bar">
            <el-tag
              v-for="cwe in selectedOwasp.cwe_refs"
              :key="cwe"
              size="small"
              type="info"
              class="font-mono"
              effect="plain"
            >
              {{ cwe }}
            </el-tag>
          </div>
        </section>

        <section class="detail-section coverage">
          <h4>棱镜如何检测</h4>
          <p>{{ selectedOwasp.prism_coverage }}</p>
        </section>
      </div>

      <template #footer>
        <el-button @click="detailVisible = false">关闭</el-button>
        <el-button v-if="canScan && canViewProjects" type="primary" :icon="Lock" @click="jumpAndCloseDetail">
          🛡 扫描我的项目
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.security-center-page {
  padding: 16px 0 32px;
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.page-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 12px;
}

.page-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 22px;
  font-weight: 600;
  color: var(--gray-900);
  margin: 0;
}

.page-sub {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--gray-600);

  .hl {
    color: #D93B3B;
    font-weight: 600;
  }
}

.page-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.block {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.block-head {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.block-head > .el-button {
  align-self: flex-start;
}

.read-error {
  margin: 0;
  padding: 12px;
  color: var(--el-color-warning-dark-2);
  background: var(--el-color-warning-light-9);
  border-radius: 8px;
  overflow-wrap: anywhere;
}

.block-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--gray-900);
  margin: 0;
}

.block-sub {
  font-size: 12.5px;
  color: var(--gray-600);
  margin: 0;

  code {
    background: var(--gray-100);
    padding: 1px 6px;
    border-radius: 3px;
    font-size: 11.5px;
  }
}

/* ===== 概览 ===== */
.overview {
  background: #fff;
}

.overview-body {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.overview-hint {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 20px 24px;
  background: linear-gradient(135deg, rgba(91, 88, 232, 0.04), rgba(217, 59, 59, 0.04));
  border: 1px solid var(--gray-100);
  border-radius: 10px;
}

.hint-icon {
  flex-shrink: 0;
  font-size: 32px;
  line-height: 1;
}

.hint-text {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--gray-800);
  line-height: 1.6;
}

.hint-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.hint-actions > .el-button {
  margin-left: 0;
}

@media (max-width: 640px) {
  .overview-hint {
    flex-direction: column;
    align-items: flex-start;
    padding: 16px;
  }

  .hint-text,
  .hint-actions {
    width: 100%;
  }

  .hint-text {
    flex: none;
  }

  .hint-actions > .el-button {
    max-width: 100%;
    min-height: 36px;
  }
}

.hint-text b {
  color: var(--gray-900);
  font-weight: 600;
}

.overview-stats {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ov-stat-cards {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 12px;
}

.ov-card {
  background: #fff;
  border: 1px solid var(--gray-100);
  border-radius: 8px;
  padding: 16px;
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.ov-num {
  font-size: 24px;
  font-weight: 700;
  color: var(--gray-900);
}

.ov-unit {
  font-size: 14px;
  color: var(--gray-400);
  font-weight: 400;
}

.ov-label {
  font-size: 12px;
  color: var(--gray-600);
}

.sev-severe { color: #DC4961 !important; }
.sev-high { color: #E27C4A !important; }
.sev-medium { color: #D9A857 !important; }
.sev-low { color: #4FB87A !important; }

/* ---- OWASP 热点 ---- */
.ov-hotspots {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.ov-hot-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--gray-700);
}

.ov-hot-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ov-hot-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  background: rgba(217, 59, 59, 0.06);
  border-radius: 16px;
  font-size: 12px;
}

.ov-hot-rank {
  font-size: 10px;
  color: var(--gray-500);
}

.ov-hot-name {
  color: var(--gray-800);
  font-size: 11.5px;
}

.ov-hot-count {
  color: #D93B3B;
  font-weight: 600;
}

/* ===== OWASP 卡片 ===== */
.owasp-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: 12px;
}

.owasp-card {
  position: relative;
  background: #fff;
  border: 1px solid var(--gray-100);
  border-radius: 10px;
  padding: 16px 14px;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 6px;
  transition: all 0.15s ease;
  outline: none;
  overflow: hidden;

  &::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    width: 4px;
    height: 100%;
    background: var(--card-color);
  }

  &:hover,
  &:focus {
    transform: translateY(-2px);
    border-color: var(--card-color);
    box-shadow: 0 4px 14px rgba(217, 59, 59, 0.12);
  }
}

.owasp-code {
  font-family: 'JetBrains Mono', monospace;
  font-size: 11px;
  color: var(--card-color);
  font-weight: 700;
  letter-spacing: 0.6px;
  text-transform: uppercase;
}

.owasp-name-zh {
  font-size: 14px;
  font-weight: 600;
  color: var(--gray-900);
  line-height: 1.25;
}

.owasp-name-en {
  font-size: 11px;
  color: var(--gray-500);
  font-family: 'JetBrains Mono', monospace;
}

.owasp-cwe-chips {
  margin-top: 4px;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.cwe-chip {
  background: var(--gray-100);
  color: var(--gray-700);
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 10px;
}

.cwe-chip-more {
  background: transparent;
  color: var(--gray-400);
}

/* ===== 表格 ===== */
.rule-table-wrap {
  background: #fff;
  border-radius: 8px;
  overflow: hidden;
  border: 1px solid var(--gray-100);
}

.rule-name {
  font-weight: 500;
  color: var(--gray-900);
}

.small-mono {
  font-size: 11px;
  color: var(--gray-600);
}

/* ===== 用法 ===== */
.usage {
  background: linear-gradient(135deg, rgba(217, 59, 59, 0.05), rgba(91, 88, 232, 0.05));
  border: 1px solid var(--gray-100);
  border-radius: 12px;
  padding: 20px 24px;
}

.usage-list {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.usage-list li {
  display: grid;
  grid-template-columns: 36px 1fr;
  gap: 12px;
  align-items: flex-start;
}

.usage-glyph {
  font-size: 22px;
  line-height: 1;
}

.usage-list b {
  display: block;
  font-size: 13.5px;
  color: var(--gray-900);
  margin-bottom: 2px;
}

.usage-list span {
  font-size: 12.5px;
  color: var(--gray-700);
  line-height: 1.6;
}

.usage-list kbd {
  background: #fff;
  border: 1px solid var(--gray-200);
  border-radius: 4px;
  padding: 1px 6px;
  font-family: 'JetBrains Mono', monospace;
  font-size: 11.5px;
  color: var(--gray-800);
  box-shadow: 0 1px 0 var(--gray-200);
}

.usage-list code {
  background: var(--gray-100);
  padding: 1px 6px;
  border-radius: 3px;
  font-size: 11px;
}

/* ===== Dialog 详细页 ===== */
.detail-subtitle {
  font-family: 'JetBrains Mono', monospace;
  font-size: 12px;
  color: var(--gray-500);
  margin-bottom: 16px;
}

.detail-section {
  margin-bottom: 16px;
}

.detail-section h4 {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--gray-900);
}

.detail-section p {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--gray-800);
}

.prev-list {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  line-height: 1.8;
  color: var(--gray-800);
}

.code-block {
  margin: 0;
  padding: 12px 14px;
  background: var(--gray-50);
  border-radius: 6px;
  font-family: 'JetBrains Mono', monospace;
  font-size: 12px;
  line-height: 1.6;
  color: var(--gray-800);
  white-space: pre-wrap;
  word-break: break-word;
  overflow-x: auto;
}

.code-block.bad {
  border-left: 3px solid #DC4961;
}

.code-block.good {
  border-left: 3px solid #4FB87A;
}

.cwe-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.detail-section.coverage {
  background: rgba(217, 59, 59, 0.06);
  border-left: 3px solid #D93B3B;
  border-radius: 4px;
  padding: 10px 14px;
}

.detail-section.coverage h4,
.detail-section.coverage p {
  color: var(--gray-900);
}

/* ── 中国漏洞库来源与匹配状态 ── */
.cn-source-status {
  margin-bottom: 14px;
  padding: 14px 16px;
  border: 1px solid rgba(217, 168, 87, 0.32);
  border-left: 4px solid #D9A857;
  border-radius: 10px;
  background: rgba(217, 168, 87, 0.08);
  color: var(--gray-800, #323746);
  font-size: 13px;
  line-height: 1.65;
}

.cn-source-row {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 12px;
  padding: 5px 0;
}

.cn-source-row + .cn-source-row {
  border-top: 1px solid rgba(50, 55, 70, 0.12);
}

.cn-owasp-note,
.cn-record-state {
  margin: 8px 0 0;
  color: var(--gray-600, #5e6575);
  line-height: 1.6;
}

.cn-query-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}

.cn-query-controls :deep(.el-input) {
  flex: 1 1 260px;
  max-width: 520px;
}

.cn-records {
  display: grid;
  gap: 8px;
}

.cn-record {
  min-width: 0;
  padding: 12px 14px;
  border: 1px solid var(--gray-100, #eef0f4);
  border-radius: 6px;
  background: #fff;
}

.cn-record-head,
.cn-record-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 6px 12px;
}

.cn-record-head a {
  overflow-wrap: anywhere;
  color: var(--brand-700, #2848ad);
}

.cn-record-source {
  flex: 0 0 auto;
  color: var(--gray-700, #454c5c);
  font-size: 12px;
  font-weight: 700;
}

.cn-record > p {
  margin: 8px 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.cn-record .cn-record-meta {
  margin-bottom: 0;
  color: var(--gray-600, #5e6575);
  font-size: 12px;
}


.cn-portal-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
}

.cn-portal-card {
  display: block;
  padding: 14px 16px;
  border: 1px solid var(--gray-100, #eef0f4);
  border-radius: 12px;
  background: #fff;
  text-decoration: none;
  color: inherit;
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.cn-portal-card:hover {
  border-color: var(--brand-300, #a8c4fa);
  box-shadow: 0 8px 20px rgba(23, 34, 62, 0.07);
}

.cn-portal-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.cn-portal-head b {
  font-size: 15px;
}

.cn-portal-full {
  font-size: 12px;
  color: var(--gray-500, #6e7689);
}

.cn-portal-operator {
  margin-top: 4px;
  font-size: 12px;
  color: var(--brand-600, #2f5ce0);
}

.cn-portal-note {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--gray-500, #6e7689);
}

.cn-standard-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;
}

.cn-standard-heading {
  flex-basis: 100%;
  margin: 0;
  color: var(--gray-600, #5b6270);
  font-size: 12px;
}

.cn-standard-chip {
  padding: 5px 12px;
  border-radius: 999px;
  border: 1px solid var(--gray-100, #eef0f4);
  background: rgba(91, 88, 232, 0.05);
  font-size: 12px;
}
</style>

<style>
html.dark .security-center-page :is(.summary-card, .panel-card, .rule-card, .filter-bar) {
  background: var(--color-bg-card);
  border-color: var(--color-border-light);
  color: var(--color-text-primary);
}
</style>
