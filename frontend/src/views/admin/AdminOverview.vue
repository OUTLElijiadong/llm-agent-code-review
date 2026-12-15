<template>
  <div class="admin-overview">
    <!-- 顶部:标题 + 快捷入口 + 安全态势等级 -->
    <header class="ov-head">
      <div>
        <h2 class="ov-title font-display">总览大屏</h2>
      </div>
      <div class="ov-head-right">
        <span v-if="lastRefreshedAt" class="ov-updated font-mono" title="最近一次成功拉取指标时间">
          更新于 {{ lastRefreshedAt }}
        </span>
        <button
          type="button"
          class="ov-quick-btn"
          @click="router.push('/butler-council')"
        >小菱协同群</button>
        <button
          v-if="canViewServer"
          type="button"
          class="ov-quick-btn is-primary"
          @click="router.push({ path: '/butler-council', query: { tab: 'ops' } })"
        >动态运维</button>
        <button
          type="button"
          class="ov-quick-btn"
          :disabled="isAnySectionBusy"
          @click="refreshAll()"
        >{{ isAnySectionBusy ? '刷新中…' : '全部刷新' }}</button>
        <div class="posture-badge" :class="`lv-${postureLevel}`" role="status">
          <span class="pulse-dot"></span>
          {{ postureLabel }}
        </div>
      </div>
    </header>

    <BillingWalletOverview v-if="canViewServer" dashboard />

    <!-- 服务器状态 + 安全态势 -->
    <div class="row-2" :class="{ 'single-column': !canViewServer }">
      <!-- 服务器状态 -->
      <section v-if="canViewServer" class="card prism-glass-card" :data-state="systemState.status" :aria-busy="isSectionBusy(systemState)">
        <header class="card-head">
          <h3><el-icon><Monitor /></el-icon>服务器状态</h3>
          <span class="uptime font-mono" v-if="system?.uptime_seconds">运行 {{ formatUptime(system.uptime_seconds) }}</span>
          <button type="button" class="retry-button" :disabled="isSectionBusy(systemState)" @click="loadSystem()">{{ loadButtonText(systemState) }}</button>
        </header>
        <p v-if="systemState.status === 'loading'" class="section-state muted" role="status">正在加载服务器状态…</p>
        <p v-if="systemState.error" class="section-state error" role="alert">服务器状态加载失败：{{ systemState.error }}<span v-if="systemState.hasResult" class="stale-note">上次成功数据已过期</span></p>
        <div v-if="systemState.status === 'empty'" class="muted">{{ system?.available === false ? '服务器已返回：指标采集不可用' : '未取得服务器指标' }}</div>
        <div v-if="system?.available" class="metrics">
          <div class="metric">
            <div class="m-label">CPU</div>
            <div class="m-bar"><i v-if="Number.isFinite(system.cpu_percent)" :style="{ width: system.cpu_percent+'%' }" :class="barClass(system.cpu_percent)"></i></div>
            <div class="m-val font-mono">{{ formatMetric(system.cpu_percent, '%') }}</div>
          </div>
          <div class="metric">
            <div class="m-label">内存</div>
            <div class="m-bar"><i v-if="Number.isFinite(system.memory_percent)" :style="{ width: system.memory_percent+'%' }" :class="barClass(system.memory_percent)"></i></div>
            <div class="m-val font-mono">{{ formatMetric(system.memory_percent, '%') }}</div>
          </div>
          <div class="metric">
            <div class="m-label">磁盘</div>
            <div class="m-bar"><i v-if="Number.isFinite(system.disk_percent)" :style="{ width: system.disk_percent+'%' }" :class="barClass(system.disk_percent)"></i></div>
            <div class="m-val font-mono">{{ formatMetric(system.disk_used_gb) }}/{{ formatMetric(system.disk_total_gb, 'G') }}</div>
          </div>
          <div class="metric" v-if="system.load_avg">
            <div class="m-label">负载</div>
            <div class="m-val font-mono load">{{ system.load_avg.join(' · ') }}</div>
          </div>
        </div>
      </section>

      <!-- 安全态势 -->
      <section class="card prism-glass-card" :data-state="postureState.status" :aria-busy="isSectionBusy(postureState)">
        <header class="card-head">
          <h3><el-icon><Aim /></el-icon>安全态势</h3>
          <span class="muted sm">基于应用日志</span>
          <button type="button" class="retry-button" :disabled="isSectionBusy(postureState)" @click="loadPosture()">{{ loadButtonText(postureState) }}</button>
        </header>
        <p v-if="postureState.status === 'loading'" class="section-state muted" role="status">正在加载安全态势…</p>
        <p v-if="postureState.error" class="section-state error" role="alert">安全态势加载失败：{{ postureState.error }}<span v-if="postureState.hasResult" class="stale-note">上次成功数据已过期</span></p>
        <p v-if="postureState.status === 'empty'" class="muted">未取得安全态势，无法判断是否存在异常。</p>
        <div class="posture-grid">
          <div class="p-stat">
            <div class="p-num font-display" :class="{ danger: (posture?.login_failed_24h||0) > 10 }">{{ formatMetric(posture?.login_failed_24h) }}</div>
            <div class="p-label">24h 登录失败</div>
          </div>
          <div class="p-stat">
            <div class="p-num font-display">{{ formatMetric(posture?.login_success_24h) }}</div>
            <div class="p-label">24h 登录成功</div>
          </div>
          <div class="p-stat">
            <div class="p-num font-display" :class="{ danger: (posture?.malware_infected_24h||0) > 0 }">{{ formatMetric(posture?.malware_infected_24h) }}</div>
            <div class="p-label">24h 恶意文件</div>
          </div>
        </div>
        <ul v-if="posture?.signals?.length" class="signals">
          <li
            v-for="(s, i) in posture.signals"
            :key="i"
            :class="`sev-${s.severity}`"
            role="button"
            tabindex="0"
            :title="`去处理:${s.title}`"
            @click="goSignalDetail(s)"
            @keyup.enter="goSignalDetail(s)"
          >
            <span class="sig-icon"><el-icon><WarningFilled /></el-icon></span>
            <div class="sig-main">
              <b>{{ s.title }}</b>
              <p>{{ s.detail }}</p>
            </div>
            <span class="sig-go" aria-hidden="true">去处理 ›</span>
          </li>
        </ul>
        <div v-else-if="postureLevel === 'ok'" class="ok-line">✓ 当前应用日志未发现异常信号</div>
        <div v-else-if="postureState.status === 'success'" class="muted">{{ Array.isArray(posture?.signals) ? '安全态势数据待核验，请刷新后确认。' : '信号数据未取得，无法判断是否存在异常。' }}</div>
      </section>
    </div>

    <!-- 平台级模型 Token 用量趋势 -->
    <section v-if="canViewServer" class="card token-usage-card prism-glass-card" :data-state="tokenUsageState.status" :aria-busy="isSectionBusy(tokenUsageState)">
      <header class="card-head token-usage-head">
        <div class="token-heading">
          <h3><el-icon><TrendCharts /></el-icon>每日 Token 用量</h3>
          <span class="muted sm" title="按模型调用日志统计，自然日以 UTC 00:00 切分">按日汇总 · 模型调用</span>
        </div>
        <div class="token-controls" role="group" aria-label="Token 趋势时间范围">
          <button
            v-for="days in tokenUsageRanges"
            :key="days"
            type="button"
            class="range-button"
            :aria-pressed="tokenUsageDays === days"
            :disabled="isSectionBusy(tokenUsageState)"
            @click="selectTokenUsageRange(days)"
          >{{ days }} 天</button>
          <button type="button" class="retry-button" :disabled="isSectionBusy(tokenUsageState)" @click="loadTokenUsage()">{{ loadButtonText(tokenUsageState) }}</button>
        </div>
      </header>
      <p v-if="tokenUsageState.status === 'loading'" class="section-state muted" role="status">正在加载每日 Token 用量…</p>
      <p v-if="tokenUsageState.error" class="section-state error" role="alert">Token 用量加载失败：{{ tokenUsageState.error }}<span v-if="tokenUsageState.hasResult" class="stale-note">上次成功数据已过期</span></p>
      <p v-if="tokenUsageState.status === 'empty' && !tokenUsage" class="section-state muted" role="status">尚未取得 Token 用量数据。</p>
      <div v-if="tokenUsage" class="token-usage-content">
        <div class="token-kpis" :class="{ 'is-entering': playTokenEntrance }">
          <div class="token-kpi token-kpi-primary">
            <span class="token-kpi-label">已记录 Token</span>
            <strong>{{ tokenTotalUnknown ? '未知' : formatTokens(animatedTotalTokens) }}</strong>
            <span class="token-kpi-foot">近 {{ tokenUsage.days }} 天累计</span>
          </div>
          <div class="token-kpi">
            <span class="token-kpi-label">有用量记录日均</span>
            <strong>{{ averageKnownDayTokens === null ? '未知' : formatTokens(animatedAverageKnownDayTokens) }}</strong>
            <span class="token-kpi-foot">仅计算已知用量日期</span>
          </div>
          <div class="token-kpi">
            <span class="token-kpi-label">最高单日</span>
            <strong>{{ peakTokenDay ? formatTokens(animatedPeakTokenCount) : '未知' }}</strong>
            <span class="token-kpi-foot">{{ peakTokenDay?.date || '没有可确认的用量' }}</span>
          </div>
          <div class="token-kpi">
            <span class="token-kpi-label">最新一天</span>
            <strong>{{ latestTokenDay?.tokens == null ? '未知' : formatTokens(animatedLatestTokenCount) }}</strong>
            <span class="token-kpi-foot">{{ latestTokenDay?.date || tokenUsage.end_date }}</span>
          </div>
        </div>
        <div class="token-heatmap-panel" :class="`is-range-${tokenUsage.days}`">
          <div class="token-heatmap-shell">
            <div class="token-heatmap-weekdays" aria-hidden="true">
              <span v-for="weekday in tokenWeekdayLabels" :key="weekday">{{ weekday }}</span>
            </div>
            <div class="token-heatmap" role="group" aria-label="每日 Token 用量日历热力图" :style="{ '--heat-columns': tokenHeatmapColumnCount }">
            <template v-for="cell in tokenHeatmapCells" :key="cell.key">
              <span v-if="cell.kind === 'spacer'" class="token-heat-spacer" aria-hidden="true"></span>
              <button
                v-else
                type="button"
                class="token-heat-cell"
                :class="[`level-${cell.level}`, { 'is-entering': playTokenEntrance }]"
                :data-date="cell.day.date"
                :data-usage="cell.usage"
                :aria-label="tokenHeatCellLabel(cell.day)"
                :aria-pressed="selectedTokenDayDate === cell.day.date"
                :title="tokenHeatCellLabel(cell.day)"
                :style="{ '--heat-delay': `${Math.min(cell.dayIndex * 18, 540)}ms` }"
                @click="selectTokenDay(cell.day.date)"
              >
                <span>{{ cell.day.date.slice(8) }}</span>
              </button>
            </template>
            </div>
          </div>
          <div class="token-heat-legend" aria-label="热力颜色图例">
            <span><i class="is-zero"></i>真实 0</span>
            <span><i class="is-used"></i>有用量</span>
            <span><i class="is-unknown"></i>未知</span>
          </div>
          <p v-if="selectedTokenDay" class="token-heat-selection" role="status" aria-live="polite">
            {{ selectedTokenDay.date }} · {{ selectedTokenDay.tokens === null ? '用量未知' : `${formatTokens(selectedTokenDay.tokens)} Token` }} · 模型调用 {{ selectedTokenDay.calls }} 次 · 未知调用 {{ selectedTokenDay.unknown_calls }} 次
          </p>
        </div>
        <h4 class="token-chart-label">每日用量波形（辅助趋势）</h4>
        <div ref="tokenChartRef" class="token-chart" role="img" :aria-label="tokenChartSummary"></div>
        <p v-if="tokenUsage.unknown_calls" class="token-usage-note" role="note">
          有 {{ formatTokens(tokenUsage.unknown_calls) }} 次模型调用未返回 Token 用量；缺失日期按未知显示，累计数只包含已记录用量。
        </p>
        <p v-else-if="tokenUsageState.status === 'empty'" class="token-usage-note muted" role="status">这段时间没有模型调用记录，图表中的 0 表示真实空档。</p>
        <details class="token-detail-disclosure">
          <summary>查看每日明细</summary>
          <div class="token-table-wrap">
            <table class="token-table">
              <thead><tr><th scope="col">UTC 日期</th><th scope="col">Token</th><th scope="col">调用次数</th><th scope="col">缺失用量</th></tr></thead>
              <tbody>
                <tr v-for="day in tokenUsage.daily" :key="day.date">
                  <th scope="row">{{ day.date }}</th>
                  <td>{{ day.tokens == null ? '未知' : formatTokens(day.tokens) }}</td>
                  <td>{{ formatTokens(day.calls) }}</td>
                  <td>{{ formatTokens(day.unknown_calls) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </details>
        <PlatformCostUsagePanel :usage="tokenUsage.platform_cost" />
      </div>
      <div v-else-if="tokenUsageState.status === 'empty'" class="token-empty-state">{{ tokenUsageState.hasResult ? '当前时间范围没有已记录的模型用量' : '未取得 Token 用量数据' }}</div>
    </section>

    <!-- 登录来源地图 + Agent 活跃 -->
    <div class="row-2">
      <!-- 世界地图 -->
      <section class="card map-card prism-glass-card" :data-state="geoState.status" :aria-busy="isSectionBusy(geoState)">
        <header class="card-head">
          <h3><el-icon><MapLocation /></el-icon>登录来源分布</h3>
          <span class="muted sm">近30天成功登录 · <template v-if="geoState.hasResult">{{ geoState.error ? '上次结果：' : '' }}{{ geoPoints.length }} 个来源</template><template v-else>来源数未知</template></span>
          <button type="button" class="retry-button" :disabled="isSectionBusy(geoState)" @click="loadGeo()">{{ loadButtonText(geoState) }}</button>
        </header>
        <p v-if="geoState.status === 'loading'" class="section-state muted" role="status">正在加载登录来源…</p>
        <p v-if="geoState.error" class="section-state error" role="alert">登录来源数据加载失败：{{ geoState.error }}<span v-if="geoState.hasResult" class="stale-note">上次成功数据已过期</span></p>
        <div ref="mapRef" class="world-map"></div>
        <div v-if="geoState.status === 'empty'" class="map-state muted">{{ geoState.hasResult ? '暂无可定位的成功登录来源' : '未取得登录来源数据' }}</div>
      </section>

      <!-- Agent 活跃 -->
      <section class="card prism-glass-card" :data-state="agentsState.status" :aria-busy="isSectionBusy(agentsState)">
        <header class="card-head">
          <h3><el-icon><Cpu /></el-icon>Agent 活跃状态</h3>
          <div class="live-status" :class="`live-${eventStreamStatus}`">
            <span class="live-dot"></span>{{ liveStatusText }} · <template v-if="agentsState.hasResult && (agentsState.status === 'success' || agentsState.status === 'empty')">{{ workingCount }} 个运行中</template><template v-else>运行状态未知</template>
          </div>
          <button type="button" class="retry-button" :disabled="isSectionBusy(agentsState)" @click="loadAgents()">{{ loadButtonText(agentsState) }}</button>
        </header>
        <p v-if="agentsState.status === 'loading'" class="section-state muted" role="status">正在加载 Agent 活跃状态…</p>
        <p v-if="agentsState.error" class="section-state error" role="alert">Agent 数据加载失败：{{ agentsState.error }}<span v-if="agentsState.hasResult" class="stale-note">上次成功数据已过期</span></p>
        <ul class="agent-list">
          <li v-for="a in agents" :key="a.agent_code" class="agent-item" :class="a.status">
            <span class="a-avatar" :class="a.status">
              <span v-if="['working', 'thinking', 'blocked'].includes(a.status)" class="ring"></span>
              <span v-if="['working', 'thinking'].includes(a.status)" class="activity-bars" aria-hidden="true"><i></i><i></i><i></i></span>
              {{ agentEmoji(a) }}
            </span>
            <div class="a-info">
              <div class="a-name">{{ a.name }}</div>
              <div class="a-purpose">{{ a.purpose || '待命' }}</div>
            </div>
            <div class="a-meta">
              <span class="a-status" :class="a.status">{{ statusText(a.status) }}</span>
              <button
                type="button"
                class="a-calls font-mono"
                :title="formatAgentActivityUsage(a).title"
                :aria-label="formatAgentActivityUsage(a).title"
                :aria-expanded="expandedUsageCode === a.agent_code"
                @click="toggleAgentUsage(a.agent_code)"
              >
                {{ formatAgentActivityUsage(a).label }}
              </button>
              <span v-if="expandedUsageCode === a.agent_code" class="a-usage-detail">
                {{ formatAgentActivityUsage(a).title }}
              </span>
            </div>
          </li>
          <li v-if="agentsState.status === 'empty'" class="muted center">{{ agentsState.hasResult ? '暂无 Agent 数据' : '未取得 Agent 数据' }}</li>
        </ul>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useAgentPageRefresh } from '@/composables/useAgentPageRefresh'
import PlatformCostUsagePanel from '@/components/usage/PlatformCostUsagePanel.vue'
import BillingWalletOverview from '@/views/platform/BillingWalletOverview.vue'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import { Aim, Cpu, MapLocation, Monitor, TrendCharts, WarningFilled } from '@element-plus/icons-vue'
import * as echarts from 'echarts/core'
import { GeoComponent, GridComponent, TooltipComponent, VisualMapComponent } from 'echarts/components'
import { EffectScatterChart, LineChart, ScatterChart } from 'echarts/charts'
import { CanvasRenderer } from 'echarts/renderers'
import worldJson from '@/assets/maps/world.json'
import {
  getAgentsActivity,
  getLoginGeo,
  getSecurityPosture,
  getSystemStatus,
  getTokenUsageTrend,
  type AgentActivity,
  type GeoPoint,
  type SecurityPosture,
  type SystemStatus,
  type TokenUsageTrend,
} from '@/api/adminOverview'
import { subscribeAgentEvents } from '@/utils/agentEventStream'
import type { AgentEvent } from '@/types/agentEvent'
import { useUserStore } from '@/stores/user'
import { formatAgentActivityUsage } from '@/utils/agentActivityPresentation'
import { useCountUp } from '@/composables/useCountUp'
import { useTheme } from '@/composables/useTheme'

echarts.use([GeoComponent, GridComponent, TooltipComponent, VisualMapComponent, ScatterChart, EffectScatterChart, LineChart, CanvasRenderer])

const router = useRouter()
const { resolvedTheme } = useTheme()

/** 告警即入口:按信号语义跳到对应处置页(开放告警/审计检索)。 */
function goSignalDetail(signal: { title?: string; detail?: string; severity?: string }): void {
  const text = `${signal.title ?? ''}${signal.detail ?? ''}`
  if (/登录|爆破|暴力/.test(text)) {
    void router.push({ path: '/admin/operations', query: { section: 'audit', keyword: '登录' } })
    return
  }
  if (/文件|恶意|样本/.test(text)) {
    void router.push({ path: '/admin/operations', query: { section: 'observability' } })
    return
  }
  void router.push({ path: '/admin/operations', query: { section: 'observability' } })
}

const system = ref<SystemStatus | null>(null)
const userStore = useUserStore()
const canViewServer = computed(() => {
  const profile = userStore.profile
  return profile?.username === 'admin' && profile.status === 1 &&
    profile.role === 'super_admin' && userStore.roles.includes('super_admin')
})
const posture = ref<SecurityPosture | null>(null)
const geoPoints = ref<GeoPoint[]>([])
const agents = ref<AgentActivity[]>([])
const tokenUsage = ref<TokenUsageTrend | null>(null)
const tokenUsageDays = ref(30)
const playTokenEntrance = ref(false)
const selectedTokenDayDate = ref<string | null>(null)
const tokenUsageRanges = [7, 30, 90] as const
const tokenWeekdayLabels = ['日', '一', '二', '三', '四', '五', '六']
type TokenUsageDay = TokenUsageTrend['daily'][number]
type TokenHeatmapCell =
  | { kind: 'spacer'; key: string }
  | { kind: 'day'; key: string; day: TokenUsageDay; dayIndex: number; usage: 'unknown' | 'zero' | 'used'; level: number }
interface LoadState {
  status: 'loading' | 'error' | 'empty' | 'success'
  pending: 'manual' | 'background' | null
  error: string
  hasResult: boolean
  permissionDenied: boolean
}
function createLoadState(): LoadState {
  return reactive({ status: 'loading', pending: null, error: '', hasResult: false, permissionDenied: false })
}
const systemState = createLoadState()
const postureState = createLoadState()
const geoState = createLoadState()
const agentsState = createLoadState()
const tokenUsageState = createLoadState()
const pendingRequests = new Map<LoadState, symbol>()
const lastRefreshedAt = ref('')
const isAnySectionBusy = computed(() =>
  [systemState, postureState, geoState, agentsState, tokenUsageState].some(isSectionBusy),
)
let pendingAgentEvents: Map<string, { event: AgentEvent; status: AgentActivity['status'] }> | null = null
const expandedUsageCode = ref<string | null>(null)
const mapRef = ref<HTMLElement | null>(null)
const tokenChartRef = ref<HTMLElement | null>(null)
let mapChart: echarts.EChartsType | null = null
let tokenChart: echarts.EChartsType | null = null
let renderedMapData: string | null = null
let renderedTokenData: string | null = null
let tokenChartResizeObserver: ResizeObserver | null = null
let timer: ReturnType<typeof setInterval> | null = null
let tokenUsageTimer: ReturnType<typeof setInterval> | null = null
let eventStream: { close: () => void } | null = null
const ACTIVITY_REFRESH_INTERVAL_MS = 30_000
const eventStreamStatus = ref<'connecting' | 'connected' | 'reconnecting' | 'closed'>('connecting')
let disposed = false

const postureLevel = computed(() => {
  if (postureState.status !== 'success' || !posture.value) return 'unknown'
  const value = posture.value
  if (value.level === 'attack' || value.level === 'suspicious') return value.level
  if (value.level === 'ok' && Array.isArray(value.signals) && value.signals.length === 0 &&
    [value.login_failed_24h, value.login_success_24h, value.malware_infected_24h].every((count) => Number.isFinite(count))) return 'ok'
  return 'unknown'
})
const postureLabel = computed(() => {
  if (postureState.status === 'loading') return '安全态势：加载中'
  if (postureLevel.value === 'attack') return '安全态势：检测到攻击迹象'
  if (postureLevel.value === 'suspicious') return '安全态势：存在可疑活动'
  if (postureLevel.value === 'ok') return '安全态势：日志未见异常'
  return '安全态势：未知'
})
const workingCount = computed(() => agents.value.filter((a) => ['working', 'thinking', 'blocked'].includes(a.status)).length)
const knownTokenDays = computed(() => (tokenUsage.value?.daily || []).filter((item) => item.tokens !== null))
const averageKnownDayTokens = computed(() => {
  if (!knownTokenDays.value.length) return null
  return Math.round(knownTokenDays.value.reduce((sum, item) => sum + (item.tokens ?? 0), 0) / knownTokenDays.value.length)
})
const peakTokenDay = computed(() => knownTokenDays.value.reduce<TokenUsageTrend['daily'][number] | null>(
  (peak, item) => !peak || (item.tokens ?? 0) > (peak.tokens ?? 0) ? item : peak,
  null,
))
const latestTokenDay = computed(() => tokenUsage.value?.daily[tokenUsage.value.daily.length - 1] || null)
const selectedTokenDay = computed(() => tokenUsage.value?.daily.find((item) => item.date === selectedTokenDayDate.value) ?? null)
const tokenHeatmapCells = computed<TokenHeatmapCell[]>(() => {
  const daily = tokenUsage.value?.daily ?? []
  if (!daily.length) return []
  const firstDate = Date.parse(`${daily[0].date}T00:00:00Z`)
  const firstWeekday = Number.isFinite(firstDate) ? new Date(firstDate).getUTCDay() : 0
  const maximum = Math.max(0, ...daily.flatMap((item) => item.tokens == null ? [] : [item.tokens]))
  const spacers: TokenHeatmapCell[] = Array.from({ length: firstWeekday }, (_, index) => ({
    kind: 'spacer',
    key: `spacer-${index}`,
  }))
  const days: TokenHeatmapCell[] = daily.map((day, dayIndex) => {
    const usage: 'unknown' | 'zero' | 'used' = day.tokens == null ? 'unknown' : day.tokens === 0 ? 'zero' : 'used'
    const normalized = day.tokens && maximum > 0 ? Math.log1p(day.tokens) / Math.log1p(maximum) : 0
    return {
      kind: 'day',
      key: day.date,
      day,
      dayIndex,
      usage,
      level: usage === 'used' ? Math.max(1, Math.ceil(normalized * 4)) : 0,
    }
  })
  return [...spacers, ...days]
})
const tokenHeatmapColumnCount = computed(() => Math.max(1, Math.ceil(tokenHeatmapCells.value.length / 7)))
const totalTokenCount = computed(() => tokenUsage.value?.total_tokens ?? 0)
const tokenTotalUnknown = computed(() => tokenUsage.value?.known_calls === 0 && tokenUsage.value.unknown_calls > 0)
const averageTokenCount = computed(() => averageKnownDayTokens.value ?? 0)
const peakTokenCount = computed(() => peakTokenDay.value?.tokens ?? 0)
const latestTokenCount = computed(() => latestTokenDay.value?.tokens ?? 0)
const animatedTotalTokens = useCountUp(totalTokenCount, 650, true)
const animatedAverageKnownDayTokens = useCountUp(averageTokenCount, 650, true)
const animatedPeakTokenCount = useCountUp(peakTokenCount, 650, true)
const animatedLatestTokenCount = useCountUp(latestTokenCount, 650, true)
const tokenChartSummary = computed(() => {
  if (!tokenUsage.value) return '每日 Token 用量趋势，尚无数据'
  const totalLabel = tokenTotalUnknown.value
    ? '累计用量未知'
    : `已记录 ${formatTokens(tokenUsage.value.total_tokens)} 个 Token`
  const completeness = tokenUsage.value.unknown_calls
    ? `另有 ${tokenUsage.value.unknown_calls} 次调用用量未知`
    : '用量记录完整'
  return `近 ${tokenUsage.value.days} 天每日 Token 用量，${totalLabel}，${completeness}`
})
const liveStatusText = computed(() => ({
  connecting: '正在连接', connected: '实时连接', reconnecting: '重连中', closed: '已断开',
} as Record<string, string>)[eventStreamStatus.value])

function statusText(s: string): string {
  return { idle: '待命', thinking: '思考中', working: '执行中', blocked: '等待输入', error: '异常', disabled: '已停用' }[s] || s
}
function agentEmoji(a: AgentActivity): string {
  if (a.status === 'thinking') return '◌'
  if (a.status === 'working') return '⚙️'
  if (a.status === 'blocked') return '⏸️'
  if (a.status === 'error') return '🔴'
  if (a.is_enabled === 0) return '⏸️'
  return '🤖'
}
function toggleAgentUsage(agentCode: string): void {
  expandedUsageCode.value = expandedUsageCode.value === agentCode ? null : agentCode
}
function barClass(v?: number): string {
  const n = v || 0
  if (n >= 85) return 'danger'
  if (n >= 65) return 'warn'
  return 'ok'
}
function formatMetric(value: unknown, suffix = ''): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${value}${suffix}` : '未知'
}
function formatTokens(value: number): string {
  return new Intl.NumberFormat('zh-CN').format(Math.round(value))
}
function compactTokens(value: number): string {
  return new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format(value)
}
function tokenHeatCellLabel(day: TokenUsageDay): string {
  const usage = day.tokens == null ? '用量未知' : `${formatTokens(day.tokens)} Token`
  return `${day.date}，${usage}，模型调用 ${day.calls} 次，未知调用 ${day.unknown_calls} 次；选择查看当日详情`
}
function selectTokenDay(date: string): void {
  selectedTokenDayDate.value = selectedTokenDayDate.value === date ? null : date
}
function formatUptime(sec: number): string {
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  return d > 0 ? `${d}天${h}时` : `${h}时${Math.floor((sec % 3600) / 60)}分`
}

function renderMap(): void {
  if (disposed || !mapRef.value) return
  if (!mapChart) {
    echarts.registerMap('world', worldJson as never)
    mapChart = echarts.init(mapRef.value)
  }
  const snapshot = JSON.stringify(geoPoints.value)
  if (renderedMapData === snapshot) return
  const initialRender = renderedMapData === null
  const data = geoPoints.value.map((p) => ({
    name: `${p.city || p.country || p.ip}(${p.count})`,
    value: [p.longitude, p.latitude, p.count],
    ip: p.ip,
    label: `${p.country || ''} ${p.city || ''}`.trim() || p.ip,
  }))
  const max = Math.max(0, ...geoPoints.value.map((p) => p.count))
  const dark = resolvedTheme.value === 'dark'
  mapChart.setOption({
    animation: initialRender,
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'item',
      appendTo: 'body',
      backgroundColor: dark ? '#1F2330' : '#252A37',
      borderColor: dark ? '#2A2F3F' : '#252A37',
      textStyle: { color: '#EEF0F4', fontSize: 12 },
      formatter: (p: { data?: { label?: string; value?: number[]; ip?: string } }) => {
        const d = p.data
        if (!d?.value) return ''
        return `<b>${d.label || ''}</b><br/>IP:${d.ip || ''}<br/>登录 ${formatMetric(d.value[2])} 次`
      },
    },
    geo: {
      map: 'world',
      roam: true,
      zoom: 1.15,
      label: { show: false },
      itemStyle: { areaColor: dark ? '#1F2535' : '#EEF1F7', borderColor: dark ? '#323A50' : '#C9D2E3', borderWidth: 0.5 },
      emphasis: { itemStyle: { areaColor: dark ? '#2F3854' : '#C7CBE8' }, label: { show: false } },
    },
    visualMap: data.length ? {
      show: true,
      min: 0, max, left: 8, bottom: 8,
      text: ['多', '少'], calculable: true,
      inRange: { color: ['#8EA2F8', '#5B58E8', '#C92A6E'] },
      textStyle: { color: dark ? '#9BA3B0' : '#6B7280', fontSize: 11 },
    } : { show: false },
    series: [
      {
        type: 'effectScatter',
        coordinateSystem: 'geo',
        data,
        symbolSize: (v: number[]) => Math.max(5, Math.sqrt(v[2]) * 2.2),
        rippleEffect: { brushType: 'stroke', scale: 3 },
        itemStyle: { shadowBlur: 6, shadowColor: 'rgba(91,88,232,0.4)' },
        zlevel: 2,
      },
    ],
  })
  renderedMapData = snapshot
}

function renderTokenChart(animate: boolean): void {
  if (disposed || !tokenChartRef.value || !tokenUsage.value) return
  if (!tokenChart) tokenChart = echarts.init(tokenChartRef.value)
  const daily = tokenUsage.value.daily
  const snapshot = JSON.stringify([tokenUsage.value.days, daily])
  if (renderedTokenData === snapshot) return
  const finiteValues = daily.flatMap((item) => item.tokens === null ? [] : [item.tokens])
  const maximum = Math.max(1, ...finiteValues)
  const dark = resolvedTheme.value === 'dark'
  const motionEnabled = animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  tokenChart.setOption({
    animation: motionEnabled,
    animationDuration: motionEnabled ? 720 : 0,
    animationDurationUpdate: motionEnabled ? 520 : 0,
    backgroundColor: 'transparent',
    grid: { left: 58, right: 22, top: 18, bottom: 38 },
    tooltip: {
      trigger: 'axis',
      appendTo: 'body',
      backgroundColor: dark ? 'rgba(31, 35, 48, .96)' : 'rgba(20, 24, 39, .94)',
      borderColor: dark ? '#2A2F3F' : 'transparent',
      borderWidth: dark ? 1 : 0,
      textStyle: { color: '#fff', fontSize: 12 },
      formatter: (params: Array<{ dataIndex: number; value?: number | null }>) => {
        const index = params[0]?.dataIndex ?? -1
        const day = daily[index]
        if (!day) return ''
        const usage = day.tokens === null ? '用量未知' : `${formatTokens(day.tokens)} Token`
        const missing = day.unknown_calls ? `<br/>缺失用量：${day.unknown_calls} 次调用` : ''
        return `<b>${day.date}</b><br/>${usage}<br/>模型调用：${day.calls} 次${missing}`
      },
    },
    xAxis: {
      type: 'category',
      boundaryGap: false,
      data: daily.map((item) => item.date.slice(5)),
      axisLine: { lineStyle: { color: dark ? '#2A2F3F' : '#E4E7EF' } },
      axisTick: { show: false },
      axisLabel: { color: dark ? '#9BA3B0' : '#7D8498', fontSize: 11, hideOverlap: true },
    },
    yAxis: {
      type: 'value',
      min: 0,
      max: maximum,
      splitNumber: 4,
      axisLabel: { color: dark ? '#9BA3B0' : '#7D8498', fontSize: 11, formatter: (value: number) => compactTokens(value) },
      splitLine: { lineStyle: { color: dark ? '#202430' : '#EEF0F5', type: 'dashed' } },
    },
    series: [{
      name: 'Token',
      type: 'line',
      smooth: 0.62,
      connectNulls: false,
      showSymbol: tokenUsage.value.days <= 7,
      symbol: 'circle',
      symbolSize: 6,
      data: daily.map((item) => item.tokens),
      lineStyle: { color: dark ? '#8E88F5' : '#675BEE', width: 3, shadowColor: 'rgba(103,91,238,.34)', shadowBlur: 14 },
      itemStyle: { color: dark ? '#8E88F5' : '#675BEE', borderColor: dark ? '#1A1E2B' : '#fff', borderWidth: 2 },
      areaStyle: {
        color: {
          type: 'linear',
          x: 0,
          y: 0,
          x2: 0,
          y2: 1,
          colorStops: [
            { offset: 0, color: 'rgba(103,91,238,.34)' },
            { offset: .55, color: 'rgba(91,164,242,.12)' },
            { offset: 1, color: 'rgba(91,164,242,0)' },
          ],
        },
      },
      emphasis: { focus: 'series', scale: 1.35 },
    }],
  })
  renderedTokenData = snapshot
  observeTokenChartContainer()
}

function disposeMap(): void {
  mapChart?.dispose()
  mapChart = null
  renderedMapData = null
}

function disposeTokenChart(): void {
  tokenChartResizeObserver?.disconnect()
  tokenChartResizeObserver = null
  tokenChart?.dispose()
  tokenChart = null
  renderedTokenData = null
}

function clearTokenUsage(): void {
  tokenUsage.value = null
  selectedTokenDayDate.value = null
  playTokenEntrance.value = false
  disposeTokenChart()
}

function observeTokenChartContainer(): void {
  const container = tokenChartRef.value
  if (!container || tokenChartResizeObserver || typeof ResizeObserver === 'undefined') return
  tokenChartResizeObserver = new ResizeObserver(() => {
    if (disposed || !tokenChart) return
    window.requestAnimationFrame(() => {
      if (!disposed && tokenChartRef.value === container) tokenChart?.resize()
    })
  })
  tokenChartResizeObserver.observe(container)
}

function isSectionBusy(state: LoadState): boolean {
  return state.status === 'loading' || state.pending !== null
}

function loadButtonText(state: LoadState): string {
  if (state.status === 'loading' || state.pending === 'manual') return '加载中…'
  return state.status === 'error' ? '重试' : '刷新'
}

function loadErrorDetails(error: unknown): { message: string; permissionDenied: boolean } {
  const failure = error as {
    message?: string
    code?: number
    next_action?: string
    response?: { status?: number; data?: { message?: string; code?: number; next_action?: string } }
  } | null
  const detail = failure?.response?.data ?? failure
  const forbidden = failure?.response?.status === 403 || detail?.code === 403 || Math.floor((detail?.code ?? 0) / 100) === 403
  let message = detail?.message || (forbidden ? '读取权限不足（403），请确认当前账号权限' : '请求失败，请稍后重试')
  if (detail?.next_action) message += `；${detail.next_action}`
  if (forbidden) message += '；自动刷新已暂停，请确认权限后手动重试。'
  return { message, permissionDenied: forbidden }
}

async function loadSection<T>(
  state: LoadState,
  request: () => Promise<T>,
  accept: (value: T) => boolean,
  manual: boolean,
  clearRestrictedData: () => void,
): Promise<boolean> {
  if (disposed || pendingRequests.has(state) || (!manual && state.permissionDenied)) return false
  const requestId = Symbol()
  pendingRequests.set(state, requestId)
  state.pending = manual ? 'manual' : 'background'
  const isCurrent = () => !disposed && pendingRequests.get(state) === requestId
  try {
    const result = await request()
    if (!isCurrent()) return false
    state.status = accept(result) ? 'success' : 'empty'
    state.hasResult = result != null
    state.error = ''
    state.permissionDenied = false
    lastRefreshedAt.value = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    return true
  } catch (error) {
    if (isCurrent()) {
      state.status = 'error'
      const failure = loadErrorDetails(error)
      state.error = failure.message
      state.permissionDenied = failure.permissionDenied
      if (failure.permissionDenied) {
        clearRestrictedData()
        state.hasResult = false
      }
    }
    return false
  } finally {
    if (isCurrent()) {
      pendingRequests.delete(state)
      state.pending = null
    }
  }
}

async function loadSystem(manual = true): Promise<void> {
  if (!canViewServer.value) return
  await loadSection(systemState, getSystemStatus, (value) => {
    system.value = value ?? null
    return value?.available === true
  }, manual, () => { system.value = null })
}

async function loadPosture(manual = true): Promise<void> {
  await loadSection(postureState, getSecurityPosture, (value) => {
    posture.value = value ?? null
    return value != null
  }, manual, () => { posture.value = null })
}

async function loadGeo(manual = true): Promise<void> {
  await loadSection(geoState, () => {
    if (renderedMapData === null) renderMap()
    return getLoginGeo()
  }, (value) => {
    geoPoints.value = value ?? []
    renderMap()
    return geoPoints.value.length > 0
  }, manual, () => {
    geoPoints.value = []
    disposeMap()
  })
}

async function loadAgents(manual = true): Promise<void> {
  if (disposed || pendingRequests.has(agentsState) || (!manual && agentsState.permissionDenied)) return
  // 只记录本次请求在途时收到的事件；不跨请求保留过时的运行状态。
  const events = new Map<string, { event: AgentEvent; status: AgentActivity['status'] }>()
  pendingAgentEvents = events
  try {
    await loadSection(agentsState, getAgentsActivity, (value) => {
      agents.value = (value ?? []).map((agent) => {
        const newer = events.get(agent.agent_code)
        if (!newer) return agent
        const snapshotTime = Date.parse(agent.last_seen_at || '')
        const eventTime = Date.parse(newer.event.timestamp)
        if (!Number.isFinite(eventTime) || (Number.isFinite(snapshotTime) && snapshotTime >= eventTime)) return agent
        return { ...agent, status: newer.status, purpose: newer.event.message || agent.purpose,
          last_seen_at: newer.event.timestamp, activity_source: 'event_bus' }
      })
      return agents.value.length > 0
    }, manual, () => {
      agents.value = []
      expandedUsageCode.value = null
    })
  } finally {
    if (pendingAgentEvents === events) pendingAgentEvents = null
  }
}

function isValidTokenUsage(value: unknown): value is TokenUsageTrend {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const usage = value as TokenUsageTrend
  const count = (item: unknown): item is number => typeof item === 'number' && item >= 0 && Number.isInteger(item)
  const date = (item: unknown) => typeof item === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item)
  const nullable = (item: unknown) => item === null || count(item)
  if (!count(usage.days) || !count(usage.total_tokens) || !count(usage.known_calls) || !count(usage.unknown_calls)
    || !Array.isArray(usage.daily) || !usage.daily.every((day) => day && date(day.date)
      && nullable(day.tokens) && count(day.calls) && count(day.unknown_calls))) return false
  const cost = usage.platform_cost
  return Boolean(cost && typeof cost === 'object' && !Array.isArray(cost)
    && date(cost.start_date) && date(cost.end_date)
    && count(cost.calls) && nullable(cost.total_tokens) && count(cost.actual_cost_cny_micros)
    && count(cost.unknown_calls) && count(cost.pending_calls)
    && Array.isArray(cost.daily) && cost.daily.every((day) => day && date(day.date)
      && nullable(day.tokens) && count(day.calls) && count(day.unknown_calls)
      && count(day.pending_calls) && count(day.actual_cost_cny_micros)))
}

async function loadTokenUsage(manual = true): Promise<void> {
  if (!canViewServer.value) return
  const accepted = await loadSection(tokenUsageState, () => getTokenUsageTrend(tokenUsageDays.value), (value) => {
    if (!isValidTokenUsage(value)) throw new Error('用量数据格式异常，请重试')
    playTokenEntrance.value = !tokenUsage.value || (manual && tokenUsage.value.days !== value.days)
    tokenUsage.value = value
    if (selectedTokenDayDate.value && !value.daily.some((item) => item.date === selectedTokenDayDate.value)) {
      selectedTokenDayDate.value = null
    }
    return value.daily.some((item) => item.calls > 0)
  }, manual, clearTokenUsage)
  if (!accepted || !tokenUsage.value) return

  // 首次取得数据后，等图表容器挂载再初始化。
  await nextTick()
  if (!canViewServer.value || disposed) return
  try {
    renderTokenChart(playTokenEntrance.value)
  } catch (error) {
    tokenUsageState.status = 'error'
    tokenUsageState.error = error instanceof Error ? error.message : '图表渲染失败'
  }
}

function selectTokenUsageRange(days: number): void {
  if (!tokenUsageRanges.includes(days as (typeof tokenUsageRanges)[number]) || isSectionBusy(tokenUsageState)) return
  if (tokenUsageDays.value !== days) playTokenEntrance.value = false
  tokenUsageDays.value = days
  void loadTokenUsage()
}

function isLoggedOut(): boolean {
  return userStore.token === '' || (typeof window !== 'undefined' && Boolean(window.__prismLogoutInProgress))
}

async function loadAll(): Promise<void> {
  if (isLoggedOut()) return
  await Promise.all([loadSystem(false), loadPosture(false), loadGeo(false), loadAgents(false)])
}

async function refreshAll(): Promise<void> {
  if (isLoggedOut()) return
  await Promise.all([
    ...(canViewServer.value ? [loadSystem(true), loadTokenUsage(true)] : []),
    loadPosture(true),
    loadGeo(true),
    loadAgents(true),
  ])
}

function startEventStream(): void {
  if (disposed || eventStream || isLoggedOut()) return
  eventStreamStatus.value = 'connecting'
  eventStream = subscribeAgentEvents(applyAgentEvent, {
    replay: 10,
    onStatus: (status) => { eventStreamStatus.value = status },
  })
}

function startPolling(): void {
  if (timer || isLoggedOut()) return
  timer = setInterval(() => {
    if (document.visibilityState === 'visible' && !isLoggedOut()) void loadAll()
  }, ACTIVITY_REFRESH_INTERVAL_MS)
}

function startTokenUsagePolling(): void {
  if (!canViewServer.value || tokenUsageTimer || isLoggedOut()) return
  tokenUsageTimer = setInterval(() => {
    if (document.visibilityState === 'visible' && !isLoggedOut()) void loadTokenUsage(false)
  }, 60_000)
}

function onVisibilityChange(): void {
  if (document.visibilityState !== 'visible') {
    if (timer) clearInterval(timer)
    timer = null
    if (tokenUsageTimer) clearInterval(tokenUsageTimer)
    tokenUsageTimer = null
    eventStream?.close()
    eventStream = null
    eventStreamStatus.value = 'closed'
    return
  }
  if (isLoggedOut()) return
  void loadAll()
  if (canViewServer.value) void loadTokenUsage(false)
  startEventStream()
  startPolling()
  if (canViewServer.value) startTokenUsagePolling()
}

function applyAgentEvent(event: AgentEvent): void {
  const statusMap: Record<string, AgentActivity['status']> = {
    dispatch: 'thinking', thinking: 'thinking', progress: 'working',
    complete: 'idle', failed: 'error', clarify: 'blocked',
  }
  const status = statusMap[event.type]
  if (!status) return
  if (pendingAgentEvents && (pendingAgentEvents.has(event.agent) || pendingAgentEvents.size < 512)) {
    const previous = pendingAgentEvents.get(event.agent)
    const previousTime = Date.parse(previous?.event.timestamp || '')
    const eventTime = Date.parse(event.timestamp)
    if (Number.isFinite(eventTime) && (!Number.isFinite(previousTime) || eventTime >= previousTime)) {
      pendingAgentEvents.set(event.agent, { event, status })
    }
  }
  const agent = agents.value.find((item) => item.agent_code === event.agent)
  if (!agent) return
  agent.status = status
  agent.purpose = event.message || agent.purpose
  agent.last_seen_at = event.timestamp
  agent.activity_source = 'event_bus'
}

function onResize(): void { mapChart?.resize(); tokenChart?.resize() }

watch(canViewServer, (allowed) => {
  if (allowed) {
    if (document.visibilityState === 'visible') {
      void loadSystem(false)
      void loadTokenUsage(false)
      startTokenUsagePolling()
    }
    return
  }
  for (const state of [systemState, tokenUsageState]) {
    pendingRequests.delete(state)
    Object.assign(state, createLoadState())
  }
  if (tokenUsageTimer) clearInterval(tokenUsageTimer)
  tokenUsageTimer = null
  system.value = null
  clearTokenUsage()
}, { flush: 'sync' })

watch(() => userStore.token, (next) => {
  if (next !== '') return
  if (timer) {
    clearInterval(timer)
    timer = null
  }
  if (tokenUsageTimer) {
    clearInterval(tokenUsageTimer)
    tokenUsageTimer = null
  }
  if (eventStream) {
    eventStream.close()
    eventStream = null
    eventStreamStatus.value = 'closed'
  }
}, { flush: 'sync' })

watch(resolvedTheme, () => {
  if (disposed) return
  renderedMapData = null
  renderedTokenData = null
  if (mapRef.value && geoPoints.value.length) renderMap()
  if (tokenChartRef.value && tokenUsage.value) renderTokenChart(false)
})

onMounted(() => {
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('resize', onResize)
  if (document.visibilityState === 'visible' && !isLoggedOut()) {
    void loadAll()
    if (canViewServer.value) void loadTokenUsage(false)
    startEventStream()
    startPolling()
    if (canViewServer.value) startTokenUsagePolling()
  }
})
onBeforeUnmount(() => {
  disposed = true
  document.removeEventListener('visibilitychange', onVisibilityChange)
  window.removeEventListener('resize', onResize)
  if (timer) clearInterval(timer)
  if (tokenUsageTimer) clearInterval(tokenUsageTimer)
  eventStream?.close()
  disposeMap()
  disposeTokenChart()
})

useAgentPageRefresh({
  pages: ['/admin/operations', '/admin/governance', '/admin/access', '/admin/security-center'],
  refresh: async () => { await Promise.all([loadAll(), loadTokenUsage(false)]) },
})
</script>

<style scoped lang="scss">
.admin-overview { display: flex; flex-direction: column; gap: 16px; }

.ov-head { display: flex; flex-wrap: wrap; gap: 12px; justify-content: space-between; align-items: flex-end; }
.ov-title { margin: 0; font-size: 22px; font-weight: 600; color: var(--gray-900); }
.ov-head-right { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.ov-updated { font-size: 11.5px; color: var(--gray-500); white-space: nowrap; }
.ov-quick-btn {
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid var(--gray-200);
  background: var(--surface-glass);
  color: var(--gray-700);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
  &:hover:not(:disabled) { border-color: var(--brand-300); color: var(--brand-600); }
  &:disabled { opacity: 0.6; cursor: wait; }
  &.is-primary {
    border-color: rgba(91, 88, 232, 0.32);
    background: rgba(91, 88, 232, 0.09);
    color: var(--brand-600);
  }
}

.posture-badge {
  display: flex; align-items: center; gap: 8px;
  flex-shrink: 0; white-space: nowrap;
  padding: 8px 16px; border-radius: 999px;
  font-size: 13px; font-weight: 600;
  .pulse-dot { width: 9px; height: 9px; border-radius: 50%; animation: pulse 1.6s infinite; }
  &.lv-ok { background: rgba(79,184,122,.12); color: #2F8F5B; .pulse-dot { background: #4FB87A; } }
  &.lv-suspicious { background: rgba(217,168,87,.14); color: #B9832F; .pulse-dot { background: #D9A857; } }
  &.lv-attack { background: rgba(220,73,97,.12); color: #C92A4E; .pulse-dot { background: #DC4961; } }
  &.lv-unknown { background: var(--gray-100); color: var(--gray-600); .pulse-dot { background: currentColor; animation: none; } }
}
@keyframes pulse { 0%,100% { opacity: 1; transform: scale(1);} 50% { opacity: .4; transform: scale(.8);} }

.row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
.row-2.single-column { grid-template-columns: 1fr; }
@media (max-width: 1100px) { .row-2 { grid-template-columns: 1fr; } }

.card {
  position: relative;
  overflow: hidden;
  background: var(--surface-glass);
  border: 1px solid rgba(224, 227, 234, 0.9);
  border-radius: 10px;
  padding: 18px 20px;
  box-shadow: var(--panel-shadow);
  backdrop-filter: blur(14px) saturate(1.08);
  -webkit-backdrop-filter: blur(14px) saturate(1.08);
}
.card::before {
  content: '';
  position: absolute;
  inset: 0 0 auto;
  height: 2px;
  background: linear-gradient(90deg, var(--brand-300), var(--accent-400), transparent 82%);
  opacity: 0.72;
  pointer-events: none;
}
.card-head { display: flex; flex-wrap: wrap; gap: 8px; justify-content: space-between; align-items: center; margin-bottom: 14px;
  h3 { margin: 0; font-size: 15px; font-weight: 600; color: var(--gray-900); display: flex; align-items: center; gap: 7px; }
}
.live-status { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--gray-500); white-space: nowrap;
  &.live-connected { color: #2F8F5B; }
  &.live-reconnecting, &.live-connecting { color: #B9832F; }
  &.live-closed { color: #C92A4E; }
}
.live-dot { width: 7px; height: 7px; border-radius: 50%; background: currentColor; animation: pulse 1.2s infinite; }
.uptime { font-size: 11.5px; color: var(--gray-500); }
.muted { color: var(--gray-400); font-size: 12.5px; &.sm { font-size: 11.5px; } &.center { text-align: center; padding: 24px 0; } }
.section-state { margin: 0 0 12px; font-size: 12.5px; line-height: 1.6; overflow-wrap: anywhere; }
.section-state.error { color: #C92A4E; }
.stale-note { display: block; font-weight: 600; }
.retry-button {
  flex-shrink: 0; padding: 4px 10px; border: 1px solid var(--gray-300); border-radius: 6px;
  background: var(--gray-50); color: var(--brand-600); font: inherit; font-size: 12px; cursor: pointer;
  &:disabled { cursor: wait; color: var(--gray-500); }
  &:focus-visible { outline: 2px solid var(--brand-300); outline-offset: 2px; }
}

.metrics { display: flex; flex-direction: column; gap: 13px; }
.metric { display: flex; align-items: center; gap: 12px; }
.m-label { width: 38px; font-size: 12.5px; color: var(--gray-600); }
.m-bar { flex: 1; height: 8px; background: var(--gray-100, #F0F2F7); border-radius: 999px; overflow: hidden;
  i { display: block; height: 100%; border-radius: 999px; transition: width .6s;
    &.ok { background: linear-gradient(90deg,#5B58E8,#4FB87A); }
    &.warn { background: #D9A857; }
    &.danger { background: #DC4961; }
  }
}
.m-val { width: 92px; text-align: right; font-size: 12px; color: var(--gray-700); &.load { width: auto; } }

.posture-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin-bottom: 12px; }
.p-stat { text-align: center; padding: 10px; background: var(--gray-50, #F8F9FC); border-radius: 10px; }
.p-num { font-size: 24px; font-weight: 700; color: var(--gray-900); &.danger { color: #DC4961; } }
.p-label { font-size: 11px; color: var(--gray-500); margin-top: 2px; }

.signals li { cursor: pointer; transition: background 0.15s ease, transform 0.15s ease; }
.signals li:hover, .signals li:focus-visible { background: var(--gray-50); transform: translateX(2px); outline: none; }
.signals li:focus-visible { box-shadow: inset 0 0 0 2px var(--brand-300); }
.sig-main { min-width: 0; flex: 1; }
.sig-go { flex: none; align-self: center; color: var(--brand-600); font-size: 11px; opacity: 0; transition: opacity 0.15s ease; }
.signals li:hover .sig-go, .signals li:focus-visible .sig-go { opacity: 1; }
.signals { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; max-height: 150px; overflow: auto;
  li { display: flex; gap: 9px; padding: 8px 10px; border-radius: 8px; font-size: 12px;
    &.sev-high { background: rgba(220,73,97,.07); b { color: #C92A4E; } .sig-icon { color: #DC4961; } }
    &.sev-medium { background: rgba(217,168,87,.09); b { color: #B9832F; } .sig-icon { color: #D9A857; } }
    b { font-size: 12.5px; } p { margin: 2px 0 0; color: var(--gray-600); }
  }
}
.ok-line { color: #2F8F5B; font-size: 13px; padding: 8px 0; }

.token-usage-card { display: flex; flex-direction: column; }
.token-usage-head { align-items: center; }
.token-heading { display: flex; flex-wrap: wrap; align-items: baseline; gap: 7px 12px; min-width: 0; }
.token-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; }
.range-button {
  appearance: none;
  padding: 5px 10px;
  border: 1px solid var(--gray-200, #E7E9F0);
  border-radius: 7px;
  background: var(--gray-50, #F8F9FC);
  color: var(--gray-600);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  &[aria-pressed='true'] { border-color: rgba(103,91,238,.35); background: rgba(103,91,238,.1); color: #5146D9; font-weight: 650; }
  &:disabled { cursor: wait; opacity: .65; }
  &:focus-visible { outline: 2px solid var(--brand-300); outline-offset: 2px; }
}
.token-usage-content { display: flex; flex-direction: column; gap: 12px; }
.token-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.token-kpi {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
  padding: 12px 14px;
  border: 1px solid rgba(224, 227, 234, .8);
  border-radius: 10px;
  background: linear-gradient(145deg, rgba(248,249,252,.96), rgba(255,255,255,.76));
  .token-kpi-label { color: var(--gray-500); font-size: 11px; }
  strong { margin-top: 4px; color: var(--gray-900); font-size: clamp(17px, 2vw, 24px); line-height: 1.25; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
  .token-kpi-foot { margin-top: 3px; color: var(--gray-400); font-size: 10.5px; }
}
.token-kpis.is-entering .token-kpi {
  animation: token-kpi-return var(--motion-duration-emphasis, 520ms) cubic-bezier(.2,.82,.25,1.12) var(--kpi-delay, 0ms) both;
}
.token-kpi:nth-child(1) { --kpi-delay: 0ms; }
.token-kpi:nth-child(2) { --kpi-delay: 55ms; }
.token-kpi:nth-child(3) { --kpi-delay: 110ms; }
.token-kpi:nth-child(4) { --kpi-delay: 165ms; }
@keyframes token-kpi-return {
  0% { opacity: 0; transform: translateY(12px) scale(.94); }
  72% { opacity: 1; transform: translateY(-3px) scale(1.015); }
  100% { opacity: 1; transform: translateY(0) scale(1); }
}
.token-kpi-primary { border-color: rgba(103,91,238,.2); background: linear-gradient(135deg, rgba(103,91,238,.12), rgba(111,179,255,.07)); strong { color: #5146D9; } }
.token-heatmap-panel { display: flex; flex-direction: column; gap: 9px; }
.token-heatmap-shell { display: flex; align-items: flex-start; gap: 7px; max-width: 100%; overflow-x: auto; padding: 4px 2px 8px; }
.token-heatmap-weekdays { display: grid; grid-template-rows: repeat(7, var(--heat-cell-size, 20px)); gap: 4px; color: var(--gray-500); font-size: 9px; line-height: var(--heat-cell-size, 20px); text-align: center; }
.token-heatmap { display: grid; grid-auto-flow: column; grid-auto-columns: var(--heat-cell-size, 20px); grid-template-columns: repeat(var(--heat-columns), var(--heat-cell-size, 20px)); grid-template-rows: repeat(7, var(--heat-cell-size, 20px)); gap: 4px; min-width: max-content; }
.is-range-7 { --heat-cell-size: 28px; }
.is-range-30 { --heat-cell-size: 22px; }
.is-range-90 { --heat-cell-size: 18px; }
.token-heat-spacer { width: var(--heat-cell-size, 20px); height: var(--heat-cell-size, 20px); }
.token-heat-cell {
  position: relative;
  display: grid;
  width: var(--heat-cell-size, 20px);
  height: var(--heat-cell-size, 20px);
  place-items: center;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 5px;
  color: #45415D;
  font: inherit;
  font-size: 8px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  transition: filter var(--motion-duration-fast, 160ms) ease, outline-color var(--motion-duration-fast, 160ms) ease;
  &:focus-visible { z-index: 1; outline: 2px solid #5146D9; outline-offset: 2px; }
  &:hover { filter: brightness(.94) saturate(1.12); }
  &[data-usage='unknown'] { border-color: #C7CBD7; background: repeating-linear-gradient(135deg, #F2F3F7 0 3px, #DDE0E9 3px 5px); color: #52596D; }
  &[data-usage='zero'] { border-color: #DADDE8; background: #F6F7FB; color: #666D80; }
  &[data-usage='used'].level-1 { border-color: #D5D1FB; background: #E9E7FF; color: #49427F; }
  &[data-usage='used'].level-2 { border-color: #B9B2FA; background: #C8C2FF; color: #39327F; }
  &[data-usage='used'].level-3 { border-color: #8C82F0; background: #8479E6; color: #fff; }
  &[data-usage='used'].level-4 { border-color: #5549CB; background: linear-gradient(135deg, #766CEB, #5144C8); color: #fff; box-shadow: 0 2px 7px rgba(81,68,200,.24); }
  &[aria-pressed='true'] { outline: 2px solid #342B9A; outline-offset: 2px; }
}
.token-heat-cell.is-entering {
  animation: token-heat-wave var(--motion-duration-emphasis, 520ms) var(--motion-ease-standard, cubic-bezier(.2,.75,.25,1)) var(--heat-delay, 0ms) both;
}
@keyframes token-heat-wave {
  0% { opacity: .15; transform: scale(.62); filter: saturate(.6); }
  68% { opacity: 1; transform: scale(1.1); filter: saturate(1.18); }
  100% { opacity: 1; transform: scale(1); filter: saturate(1); }
}
.token-heat-legend { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 13px; color: var(--gray-500); font-size: 10px; }
.token-heat-legend span { display: inline-flex; align-items: center; gap: 5px; }
.token-heat-legend i { width: 12px; height: 12px; border: 1px solid #DADDE8; border-radius: 3px; }
.token-heat-legend i.is-zero { background: #F6F7FB; }
.token-heat-legend i.is-used { border-color: #8C82F0; background: linear-gradient(135deg, #C8C2FF, #5549CB); }
.token-heat-legend i.is-unknown { border-color: #C7CBD7; background: repeating-linear-gradient(135deg, #F2F3F7 0 3px, #DDE0E9 3px 5px); }
.token-heat-selection { margin: 0; padding: 8px 10px; border-radius: 7px; background: rgba(103,91,238,.07); color: var(--gray-700); font-size: 11px; font-variant-numeric: tabular-nums; }
.token-chart-label { margin: 0; color: var(--gray-500); font-size: 10.5px; font-weight: 600; }
.token-chart { width: 100%; height: 168px; min-height: 150px; }
.token-usage-note { margin: -2px 0 0; color: #9B6A28; font-size: 11.5px; line-height: 1.5; }
.token-detail-disclosure {
  border-top: 1px solid var(--gray-100, #EEF0F5);
  padding-top: 9px;
  summary { width: fit-content; color: var(--brand-600); font-size: 11.5px; cursor: pointer; }
  summary:focus-visible { outline: 2px solid var(--brand-300); outline-offset: 3px; border-radius: 3px; }
}
.token-table-wrap { margin-top: 8px; overflow-x: auto; }
.token-table { width: 100%; border-collapse: collapse; font-size: 11.5px; text-align: right;
  th, td { padding: 7px 9px; border-bottom: 1px solid var(--gray-100, #EEF0F5); white-space: nowrap; }
  thead th { color: var(--gray-500); font-weight: 600; }
  tbody th { color: var(--gray-600); font-weight: 500; text-align: left; }
  tbody td { color: var(--gray-700); font-variant-numeric: tabular-nums; }
}
.token-empty-state { padding: 26px 12px; color: var(--gray-500); font-size: 12.5px; text-align: center; }

.map-card { display: flex; flex-direction: column; }
.world-map { width: 100%; height: 320px; }
.map-state { margin-top: -24px; padding-bottom: 8px; text-align: center; font-size: 12.5px; }
.map-state.error { color: #C92A4E; }

.agent-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 4px; max-height: 320px; overflow: auto; }
.agent-item { display: flex; align-items: center; gap: 12px; padding: 9px 10px; border-radius: 10px; transition: background .15s;
  &:hover { background: var(--gray-50, #F8F9FC); }
}
.a-avatar { position: relative; width: 38px; height: 38px; border-radius: 10px; display: flex; align-items: center; justify-content: center;
  font-size: 18px; background: var(--gray-100, #EFF1F6); flex-shrink: 0;
  &.working, &.thinking { background: rgba(91,88,232,.12); }
  &.blocked { background: rgba(217,168,87,.14); }
  &.error { background: rgba(220,73,97,.12); }
  .ring { position: absolute; inset: -3px; border-radius: 12px; border: 2px solid #5B58E8; border-top-color: transparent; animation: spin 1.1s linear infinite; }
}
.agent-item.working, .agent-item.thinking { background: linear-gradient(90deg, rgba(91,88,232,.06), transparent 72%); }
.agent-item.blocked { background: linear-gradient(90deg, rgba(217,168,87,.08), transparent 72%); }
.activity-bars { position: absolute; right: 4px; bottom: 4px; display: flex; align-items: flex-end; gap: 2px; height: 9px;
  i { display: block; width: 2px; height: 4px; border-radius: 2px; background: #5B58E8; animation: activity-bar 1s ease-in-out infinite alternate; }
  i:nth-child(2) { height: 8px; animation-delay: .18s; }
  i:nth-child(3) { height: 6px; animation-delay: .36s; }
}
@keyframes activity-bar { from { transform: scaleY(.45); opacity: .45; } to { transform: scaleY(1); opacity: 1; } }
@keyframes spin { to { transform: rotate(360deg); } }
.a-info { flex: 1; min-width: 0; }
.a-name { font-size: 13.5px; font-weight: 600; color: var(--gray-900); }
.a-purpose { font-size: 11.5px; color: var(--gray-500); margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.a-meta {
  display: flex;
  flex: 0 1 min(44%, 220px);
  min-width: 0;
  flex-direction: column;
  align-items: flex-end;
  gap: 2px;
}
.a-status { font-size: 11px; padding: 1px 8px; border-radius: 999px; font-weight: 600;
  &.working, &.thinking { background: rgba(91,88,232,.12); color: #4B48D8; }
  &.blocked { background: rgba(217,168,87,.14); color: #B9832F; }
  &.idle { background: var(--gray-100, #EFF1F6); color: var(--gray-500); }
  &.error { background: rgba(220,73,97,.12); color: #C92A4E; }
  &.disabled { background: var(--gray-100); color: var(--gray-400); }
}
.a-calls {
  appearance: none;
  border: 0;
  padding: 0;
  background: transparent;
  max-width: 100%;
  min-width: 0;
  color: var(--gray-500);
  font-size: 10.5px;
  line-height: 1.35;
  text-align: right;
  overflow-wrap: anywhere;
  cursor: help;
}
.a-calls:hover,
.a-calls:focus-visible { color: var(--brand-600); }
.a-calls:focus-visible { outline: 2px solid var(--brand-300); outline-offset: 2px; border-radius: 3px; }
.a-usage-detail {
  max-width: 100%;
  color: var(--gray-600);
  font-size: 10.5px;
  line-height: 1.4;
  text-align: right;
  overflow-wrap: anywhere;
}

@media (max-width: 560px) {
  .card { padding: 16px 14px; }
  .card-head { align-items: flex-start; gap: 8px; }
  .card-head h3 { min-width: 0; }
  .token-usage-head { flex-direction: column; align-items: stretch; }
  .token-controls { justify-content: flex-start; }
  .token-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
  .token-kpi { padding: 10px; }
  .token-heatmap-shell { overflow-x: auto; }
  .token-chart { height: 150px; min-height: 136px; }
  .live-status { white-space: normal; text-align: right; }
  .agent-item { align-items: flex-start; flex-wrap: wrap; gap: 8px 10px; }
  .a-info { flex: 1 1 calc(100% - 50px); }
  .a-meta {
    flex: 1 1 100%;
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    align-items: center;
    gap: 6px;
    margin-left: 48px;
  }
  .a-calls { text-align: left; }
  .a-usage-detail { grid-column: 1 / -1; text-align: left; }
}
@media (prefers-reduced-motion: reduce) {
  .token-kpi, .token-heat-cell { animation: none !important; transform: none !important; }
  .token-heat-cell { transition: none !important; }
}

</style>
