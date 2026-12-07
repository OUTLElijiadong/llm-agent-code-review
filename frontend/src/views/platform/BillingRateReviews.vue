<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import BillingReviewQueue from '@/components/usage/BillingReviewQueue.vue'
import { useUserStore } from '@/stores/user'
import { getToken } from '@/utils/token'
import { formatServerTime } from '@/utils/serverTime'
import { billingRateApprovalDeadline, useBillingRateApprovalWindow } from '@/composables/useBillingRateApprovalWindow'
import {
  decideBillingRateReview, getBillingRateReview, listBillingRateReviews, listBillingRateCancellations,
  decideBillingRateCancellation, proposeBillingRateCancellation,
  type BillingFutureRate, type BillingRateCatalog, type BillingRateCancellationReview,
} from '@/api/billing'
const user = useUserStore()
const userId = computed(() => Number(user.profile?.id || 0))
const isUniqueSuperAdmin = computed(() => user.profile?.role === 'super_admin' && user.profile?.username === 'admin')
const rows = ref<BillingRateCatalog[]>([])
const selected = ref<BillingRateCatalog | null>(null)
const { canApprove, recheckApproval } = useBillingRateApprovalWindow(
  () => [...rows.value.map(row => row.effective_at), ...(selected.value ? [selected.value.effective_at] : [])],
)
const selectedDeadline = computed(() => billingRateApprovalDeadline(selected.value?.effective_at))
const futureRates = ref<BillingFutureRate[]>([])
const selectedFuture = ref<BillingFutureRate | null>(null)
const cancellations = ref<BillingRateCancellationReview[]>([])
const selectedCancel = ref<BillingRateCancellationReview | null>(null)
const hasItems = computed(() => Boolean(rows.value.length || cancellations.value.length || futureRates.value.length))
const note = ref(''), error = ref(''), message = ref('')
const denied = ref(false), loading = ref(false), busy = ref(false)
let accountScope = 0
let readRequest = 0
function current(scope: number, id: number, token: string | null) {
  return accountScope === scope && id === userId.value && token === getToken()
}
function clearSelection() {
  selected.value = null
  selectedCancel.value = null
  selectedFuture.value = null
  note.value = ''
}
function isForbidden(cause: unknown): boolean {
  const code = cause && typeof cause === 'object' && 'code' in cause ? Number(cause.code) : 0
  return code === 403 || (code >= 40300 && code < 40400)
}
function fail(cause: unknown, fallback: string) {
  if (isForbidden(cause)) {
    rows.value = []
    cancellations.value = []
    futureRates.value = []
    clearSelection()
    message.value = ''
    denied.value = true
    error.value = '当前账号无费率复核权限，请联系平台最高管理员。'
  } else error.value = fallback
}
async function load() {
  const scope = accountScope, id = userId.value, token = getToken()
  if (!id || !token) return
  const request = ++readRequest
  const isCurrent = () => current(scope, id, token) && request === readRequest
  loading.value = true; error.value = ''
  try {
    const [drafts, requests] = await Promise.allSettled([
      listBillingRateReviews(token), listBillingRateCancellations(token),
    ])
    if (!isCurrent()) return
    // 两个接口都校验同一委任。任一个确认撤权时，清除全部费率复核内容。
    const rejected = [drafts, requests].filter(result => result.status === 'rejected')
    const forbidden = rejected.find(result => isForbidden(result.reason))
    if (drafts.status !== 'fulfilled' || requests.status !== 'fulfilled') {
      fail(forbidden?.reason ?? rejected[0]?.reason, '待审费率加载失败，请重试。')
      return
    }
    rows.value = drafts.value.items
    cancellations.value = requests.value.items
    const pendingCatalogs = new Set(cancellations.value.map(item => item.catalog_id))
    futureRates.value = (drafts.value.future_items ?? []).filter(item => !pendingCatalogs.has(item.id))
    denied.value = false
    clearSelection()
  } catch (cause) {
    if (isCurrent()) fail(cause, '待审费率加载失败，请重试。')
  } finally { if (isCurrent()) loading.value = false }
}
async function open(id: number) {
  const scope = accountScope, account = userId.value, token = getToken()
  if (!account || !token || busy.value || loading.value) return
  const request = ++readRequest
  const isCurrent = () => current(scope, account, token) && request === readRequest
  clearSelection(); error.value = ''; message.value = ''; loading.value = true
  try { const data = await getBillingRateReview(id, token); if (isCurrent()) selected.value = data }
  catch (cause) { if (isCurrent()) fail(cause, '草稿已处理或无法读取，请刷新列表。') }
  finally { if (isCurrent()) loading.value = false }
}
async function decide(decision: 'approve' | 'reject') {
  const row = selected.value, id = userId.value, token = getToken(), reason = note.value.trim(), scope = accountScope
  if (!row || !id || !token || busy.value || loading.value || (row.created_by === id && !isUniqueSuperAdmin.value) || (decision === 'reject' && !reason)) return
  if (decision === 'approve' && !recheckApproval(row.effective_at)) return
  busy.value = true; error.value = ''; message.value = ''
  try {
    await decideBillingRateReview(row.id, decision, reason, token)
    if (!current(scope, id, token)) return
    rows.value = rows.value.filter(item => item.id !== row.id)
    clearSelection()
    message.value = decision === 'approve' ? '费率已批准，将按计划生效。' : '草稿已拒绝。'
    await load()
  } catch (cause) { if (current(scope, id, token)) fail(cause, '操作未完成，请刷新核对状态。') }
  finally { if (current(scope, id, token)) busy.value = false }
}
function openCancellation(item: BillingRateCancellationReview) {
  if (busy.value || loading.value) return
  clearSelection()
  selectedCancel.value = item
  error.value = ''; message.value = ''
}
async function decideCancellation(decision: 'approve' | 'reject') {
  const row = selectedCancel.value, id = userId.value, token = getToken(), reason = note.value.trim(), scope = accountScope
  if (!row || !id || !token || !reason || busy.value || loading.value || row.proposed_by === id) return
  busy.value = true; error.value = ''; message.value = ''
  try {
    const result = await decideBillingRateCancellation(row.id, decision, reason, token)
    if (!current(scope, id, token)) return
    cancellations.value = cancellations.value.filter(item => item.id !== row.id)
    clearSelection()
    message.value = result.status === 'expired' ? '申请已过期，费率未取消。'
      : result.status === 'approved' ? '取消申请已批准。' : '取消申请已拒绝。'
    await load()
  } catch (cause) { if (current(scope, id, token)) fail(cause, '操作未完成，请刷新核对状态。') }
  finally { if (current(scope, id, token)) busy.value = false }
}
function openFutureRate(row: BillingFutureRate) {
  if (busy.value || loading.value) return
  clearSelection()
  selectedFuture.value = row
  error.value = ''; message.value = ''
}
async function proposeCancellation() {
  const row = selectedFuture.value, id = userId.value, token = getToken(), reason = note.value.trim(), scope = accountScope
  if (!row || !id || !token || !reason || busy.value || loading.value) return
  busy.value = true; error.value = ''; message.value = ''
  try {
    const request = await proposeBillingRateCancellation(row.id, reason, token)
    if (!current(scope, id, token)) return
    futureRates.value = futureRates.value.filter(item => item.id !== row.id)
    clearSelection()
    message.value = `申请 #${request.id} 已提交，等待另一位费率复核人决定。`
    await load()
  } catch (cause) {
    if (current(scope, id, token)) fail(cause, '申请未确认，请刷新核对待生效费率及取消申请。')
  } finally { if (current(scope, id, token)) busy.value = false }
}
function date(value: string | number | null) { return formatServerTime(value, 'datetime', { fallback: '未核验' }) }
function approvalStatus(effectiveAt: string) {
  const deadline = billingRateApprovalDeadline(effectiveAt)
  if (deadline === null) return '生效时间无效'
  return canApprove(effectiveAt) ? `审批截止 ${date(deadline)}` : '审批已截止'
}
function margin(value: number | null | undefined) { return value == null ? '未核验' : `${(value / 100).toFixed(2)}%` }
function marginTone(value: number | null | undefined) {
  if (value == null) return 'is-pending'
  return value >= 3000 ? 'is-ok' : 'is-warn'
}
function formatMicroMoney(value: number | null | undefined, symbol: '$' | '¥') {
  if (value == null || !Number.isFinite(value)) return '未核验'
  const major = value / 1_000_000
  const formatted = major >= 0.01 ? major.toFixed(2) : major.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
  return `${symbol}${formatted}（${value} ${symbol === '$' ? '微美元' : '微元'}）`
}
function effectiveCountdown(effectiveAt: string) {
  const targetMs = Date.parse(effectiveAt)
  if (!Number.isFinite(targetMs)) return ''
  const diffMin = Math.max(0, Math.ceil((targetMs - Date.now()) / 60_000))
  if (diffMin < 60) return ` · 约 ${diffMin} 分钟后`
  const hours = Math.floor(diffMin / 60)
  if (hours < 24) return ` · 约 ${hours} 小时后`
  return ` · 约 ${Math.floor(hours / 24)} 天后`
}
onMounted(() => { void load() })
watch([userId, () => user.token], () => {
  ++accountScope
  rows.value = []
  cancellations.value = []
  futureRates.value = []
  clearSelection()
  error.value = ''; message.value = ''; loading.value = false; busy.value = false; denied.value = false
  if (userId.value && user.token) void load()
}, { flush: 'sync' })
onBeforeUnmount(() => { ++accountScope })
</script>
<template>
  <BillingReviewQueue
    title="费率待复核" empty="暂无待审草稿、待生效费率或取消申请。" :has-items="hasItems"
    :loading="loading" :busy="busy" :message="message" :error="error" @refresh="load"
  >
    <div v-if="!denied && hasItems" class="review-layout" :class="{ 'has-detail': selected || selectedCancel || selectedFuture }">
      <section aria-label="费率队列">
        <h3 v-if="rows.length && (futureRates.length || cancellations.length)">待审草稿</h3>
        <button v-for="row in rows" :key="row.id" type="button" class="review-row"
                :data-review="row.id" :aria-pressed="selected?.id === row.id" :disabled="loading || busy" @click="open(row.id)">
          <span>费率 #{{ row.id }}</span>
          <small>{{ approvalStatus(row.effective_at) }}</small>
        </button>
        <h3 v-if="futureRates.length">待生效费率</h3>
        <button v-for="row in futureRates" :key="row.id" type="button" class="review-row"
                :data-future-rate="row.id" :aria-pressed="selectedFuture?.id === row.id" :disabled="loading || busy"
                @click="openFutureRate(row)">
          <span>费率 #{{ row.id }}</span>
          <small>计划生效 {{ date(row.effective_at) }}{{ effectiveCountdown(row.effective_at) }}</small>
        </button>
        <h3 v-if="cancellations.length">取消申请</h3>
        <button v-for="item in cancellations" :key="item.id" type="button" class="review-row"
                :data-cancellation="item.id" :aria-pressed="selectedCancel?.id === item.id" :disabled="loading || busy"
                @click="openCancellation(item)">
          申请 #{{ item.id }} · 费率 #{{ item.catalog_id }}
        </button>
      </section>
      <section v-if="selected" aria-label="费率详情">
        <h2>费率 #{{ selected.id }}</h2>
        <dl>
          <dt>变更说明</dt><dd>{{ selected.change_note }}</dd><dt>计划生效</dt><dd>{{ date(selected.effective_at) }}（北京时间）</dd>
          <template v-if="selectedDeadline !== null"><dt>审批截止</dt><dd>{{ date(selectedDeadline) }}（北京时间）</dd></template>
          <dt>创建人</dt><dd>#{{ selected.created_by }}</dd><dt>版本摘要</dt><dd>{{ selected.version_key }}</dd>
          <dt>价格事实摘要</dt><dd>{{ selected.source_sha256 }}</dd><dt>积分收入基准</dt><dd>¥{{ (selected.credit_pack_price_fen / 100).toFixed(2) }} / {{ selected.credit_pack_credits }} 积分</dd>
          <dt>汇率</dt><dd>¥{{ selected.fx_cny_per_usd }} / USD</dd>
          <dt>美元来源</dt><dd>{{ selected.source_url }} · {{ date(selected.source_checked_at) }}</dd>
          <dt>人民币来源</dt><dd>{{ selected.model_cny_source_url || '未核验' }} · {{ date(selected.model_cny_source_checked_at) }}</dd>
          <dt>汇率来源</dt><dd>{{ selected.fx_source_url }} · {{ date(selected.fx_source_checked_at) }}</dd>
          <dt>工具人民币来源</dt><dd>{{ selected.tool_cny_source_url || '未启用' }} · {{ date(selected.tool_cny_source_checked_at) }}</dd>
          <dt>工具美元来源</dt><dd>{{ selected.tool_usd_source_url || '未启用' }} · {{ date(selected.tool_usd_source_checked_at) }}</dd>
        </dl>
        <h3>模型价格</h3>
        <div v-for="item in selected.items" :key="item.model_name" class="model">
          <strong>{{ item.model_name }}</strong>
          <p>用户费率（毫积分 / Token）：输入 {{ item.input_rate_numerator }}/{{ item.input_rate_denominator }}；输出 {{ item.output_rate_numerator }}/{{ item.output_rate_denominator }}</p>
          <p>供应商价格（每百万 Token）：输入 {{ formatMicroMoney(item.provider_input_usd_micros_per_million, '$') }}；输出 {{ formatMicroMoney(item.provider_output_usd_micros_per_million, '$') }}</p>
          <p>供应商人民币价（每百万 Token）：输入 {{ formatMicroMoney(item.provider_input_cny_micros_per_million, '¥') }}；输出 {{ formatMicroMoney(item.provider_output_cny_micros_per_million, '¥') }}</p>
          <p>
            直采毛利：
            <span :class="['margin-pill', marginTone(selected.margin_bps[item.model_name]?.input_bps)]">输入 {{ margin(selected.margin_bps[item.model_name]?.input_bps) }}</span>
            <span :class="['margin-pill', marginTone(selected.margin_bps[item.model_name]?.output_bps)]">输出 {{ margin(selected.margin_bps[item.model_name]?.output_bps) }}</span>
          </p>
        </div>
        <h3>工具价格</h3>
        <p>
          Search：成本 {{ formatMicroMoney(selected.tool_search_cost_cny_micros_per_success, '¥') }} / 次；用户价 {{ selected.tool_search_price_milli_per_success }} 毫积分 / 次；
          <span :class="['margin-pill', marginTone(selected.tool_margin_bps.search)]">毛利 {{ margin(selected.tool_margin_bps.search) }}</span>
        </p>
        <p>
          Fetch：成本 {{ formatMicroMoney(selected.tool_fetch_cost_cny_micros_per_success, '¥') }} / 次；用户价 {{ selected.tool_fetch_price_milli_per_success }} 毫积分 / 次；
          <span :class="['margin-pill', marginTone(selected.tool_margin_bps.fetch)]">毛利 {{ margin(selected.tool_margin_bps.fetch) }}</span>
        </p>
        <p>供应商模型成本上涨 {{ selected.supplier_price_diff.increases.length }} 项，下降 {{ selected.supplier_price_diff.decreases.length }} 项；工具成本上涨 {{ selected.tool_supplier_price_diff.increases.length }} 项，下降 {{ selected.tool_supplier_price_diff.decreases.length }} 项。</p>
        <p v-if="selectedDeadline === null" role="status">生效时间无效，无法批准。</p>
        <p v-else-if="!canApprove(selected.effective_at)" role="status">审批已截止。</p>
        <p v-if="selected.created_by === userId && !isUniqueSuperAdmin" role="status">不能复核自己的草稿。</p>
        <template v-else><label for="rate-review-note">拒绝原因</label><textarea id="rate-review-note" v-model="note" maxlength="500" rows="3" :disabled="busy" />
          <div class="actions"><button type="button" :disabled="busy || !note.trim()" @click="decide('reject')">拒绝</button><button type="button" data-action="approve" :disabled="busy || !canApprove(selected.effective_at)" @click="decide('approve')">批准</button></div>
        </template>
      </section>
      <section v-if="selectedFuture" aria-label="待生效费率详情">
        <h2>费率 #{{ selectedFuture.id }}</h2>
        <dl>
          <dt>计划生效</dt><dd>{{ date(selectedFuture.effective_at) }}（北京时间）</dd>
          <dt>版本摘要</dt><dd>{{ selectedFuture.version_key }}</dd>
        </dl>
        <form @submit.prevent="proposeCancellation">
          <label for="rate-proposal-note">取消原因</label>
          <textarea id="rate-proposal-note" v-model="note" maxlength="500" rows="3" :disabled="busy" />
          <div class="actions">
            <button type="submit" data-action="request-cancellation" :disabled="busy || loading || !note.trim()">申请取消</button>
          </div>
        </form>
      </section>
      <section v-if="selectedCancel" aria-label="取消申请详情">
        <h2>取消申请 #{{ selectedCancel.id }}</h2>
        <dl>
          <dt>申请人</dt><dd>#{{ selectedCancel.proposed_by }}</dd><dt>取消原因</dt><dd>{{ selectedCancel.proposal_note }}</dd>
          <dt>版本</dt><dd>{{ selectedCancel.catalog.version_key }}</dd><dt>计划生效</dt><dd>{{ date(selectedCancel.catalog.effective_at) }}（北京时间）</dd>
          <dt>版本说明</dt><dd>{{ selectedCancel.catalog.change_note }}</dd><dt>价格事实摘要</dt><dd>{{ selectedCancel.catalog.source_sha256 }}</dd>
          <dt>积分收入基准</dt><dd>¥{{ (selectedCancel.catalog.credit_pack_price_fen / 100).toFixed(2) }} / {{ selectedCancel.catalog.credit_pack_credits }} 积分</dd>
          <dt>汇率</dt><dd>¥{{ selectedCancel.catalog.fx_cny_per_usd }} / USD</dd>
          <dt>美元来源</dt><dd>{{ selectedCancel.catalog.source_url }} · {{ date(selectedCancel.catalog.source_checked_at) }}</dd>
          <dt>人民币来源</dt><dd>{{ selectedCancel.catalog.model_cny_source_url || '未核验' }} · {{ date(selectedCancel.catalog.model_cny_source_checked_at) }}</dd>
          <dt>汇率来源</dt><dd>{{ selectedCancel.catalog.fx_source_url }} · {{ date(selectedCancel.catalog.fx_source_checked_at) }}</dd>
          <dt>工具人民币来源</dt><dd>{{ selectedCancel.catalog.tool_cny_source_url || '未启用' }} · {{ date(selectedCancel.catalog.tool_cny_source_checked_at) }}</dd>
          <dt>工具美元来源</dt><dd>{{ selectedCancel.catalog.tool_usd_source_url || '未启用' }} · {{ date(selectedCancel.catalog.tool_usd_source_checked_at) }}</dd>
        </dl>
        <h3>模型价格</h3><div v-for="item in selectedCancel.catalog.items" :key="item.model_name" class="model">
          <strong>{{ item.model_name }}</strong>
          <p>用户费率（毫积分 / Token）：输入 {{ item.input_rate_numerator }}/{{ item.input_rate_denominator }}；输出 {{ item.output_rate_numerator }}/{{ item.output_rate_denominator }}</p>
          <p>供应商价格（每百万 Token）：输入 {{ formatMicroMoney(item.provider_input_usd_micros_per_million, '$') }}；输出 {{ formatMicroMoney(item.provider_output_usd_micros_per_million, '$') }}</p>
          <p>供应商人民币价（每百万 Token）：输入 {{ formatMicroMoney(item.provider_input_cny_micros_per_million, '¥') }}；输出 {{ formatMicroMoney(item.provider_output_cny_micros_per_million, '¥') }}</p>
        </div>
        <h3>工具价格</h3><p>Search：成本 {{ formatMicroMoney(selectedCancel.catalog.tool_search_cost_cny_micros_per_success, '¥') }} / 次；用户价 {{ selectedCancel.catalog.tool_search_price_milli_per_success }} 毫积分 / 次</p>
        <p>Fetch：成本 {{ formatMicroMoney(selectedCancel.catalog.tool_fetch_cost_cny_micros_per_success, '¥') }} / 次；用户价 {{ selectedCancel.catalog.tool_fetch_price_milli_per_success }} 毫积分 / 次</p>
        <p v-if="selectedCancel.proposed_by === userId" role="status">不能复核自己的取消申请。</p>
        <template v-else><label for="rate-cancel-note">复核说明</label><textarea id="rate-cancel-note" v-model="note" maxlength="500" rows="3" :disabled="busy" />
          <div class="actions"><button type="button" :disabled="busy || !note.trim()" @click="decideCancellation('reject')">拒绝取消</button><button type="button" data-action="approve-cancel" :disabled="busy || !note.trim()" @click="decideCancellation('approve')">批准取消</button></div>
        </template>
      </section>
    </div>
  </BillingReviewQueue>
</template>

<style scoped>
.model { border-bottom: 1px solid var(--el-border-color); padding: 8px 0; }
.margin-pill { display: inline-flex; align-items: center; margin-right: 6px; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; }
.margin-pill.is-ok { background: #e9f7ef; color: #227347; }
.margin-pill.is-warn { background: #fdecee; color: #a92d3a; }
.margin-pill.is-pending { background: #f2f4f8; color: #6c748a; }
</style>
