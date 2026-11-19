<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { getUsers } from '@/api/user'
import { listGrantTargetEnterprises } from '@/api/billing'
import {
  createBillingAdminWalletTopup, getBillingAdminOverview,
  type BillingAdminOverview, type BillingAdminWalletTopup,
} from '@/api/billingAdminOverview'
import { useUserStore } from '@/stores/user'
import type { UserListItem } from '@/types/user'
import { formatServerTime } from '@/utils/serverTime'
import { getToken } from '@/utils/token'

const props = defineProps<{ dashboard?: boolean }>()

const DAYS = 30
const REFRESH_MS = 60_000
const user = useUserStore()
const accountId = computed(() => Number(user.profile?.id || 0))
const snapshot = ref<BillingAdminOverview | null>(null)
const overviewError = ref('')
const denied = ref(false)
const canRead = computed(() => Boolean(accountId.value && user.token && user.isSuperAdmin()) && !denied.value)
const dialogOpen = ref(false)
const busy = ref(false)
const issueError = ref('')
const notice = ref('')
const ownerType = ref<BillingAdminWalletTopup['owner_type']>('user')
const keyword = ref('')
const users = ref<UserListItem[]>([])
const selectedUserId = ref<number | null>(null)
const companies = ref<Array<{ id: number; name: string }>>([])
const selectedCompanyId = ref<number | null>(null)
const searching = ref(false)
const loadingCompanies = ref(false)
const amount = ref('')
const reason = ref('')
let identity = 0
let searchSequence = 0
let companiesSequence = 0
const activeLoad = shallowRef<AbortController | null>(null)
let refreshTimer: ReturnType<typeof setInterval> | undefined
const pendingKeys = new Map<string, string>()

const selectedOwnerId = computed(() => ownerType.value === 'user' ? selectedUserId.value : selectedCompanyId.value)
const selectedOwnerName = computed(() => {
  if (ownerType.value === 'enterprise') return companies.value.find(item => item.id === selectedCompanyId.value)?.name
  return users.value.find(item => item.id === selectedUserId.value)?.username
})
const amountMilli = computed(() => {
  const value = amount.value.trim()
  if (!/^\d{1,13}(\.\d{1,3})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  const milli = Number(whole) * 1000 + Number(fraction.padEnd(3, '0'))
  return Number.isSafeInteger(milli) && milli > 0 ? milli : null
})
const canIssue = computed(() => !busy.value && selectedOwnerId.value !== null && amountMilli.value !== null
  && Boolean(reason.value.trim()))

const amountFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })
const costCurrency = new Intl.NumberFormat('zh-CN', {
  style: 'currency', currency: 'CNY', maximumFractionDigits: 6,
})
const money = (fen: number | undefined) => fen === undefined ? '—' : currency.format(fen / 100)
const modelMoney = (micros: number | undefined) => micros === undefined ? '—' : costCurrency.format(micros / 1_000_000)
const credits = (milli: number) => amountFormat.format(milli / 1000) + ' 积分'
const differenceLabel = computed(() => {
  const cost = snapshot.value?.cost
  if (!cost) return '—'
  if (cost.documented_difference_cny_micros === null || cost.platform_pending_count || cost.unpriced_member_requests) {
    return '待核算'
  }
  return modelMoney(cost.documented_difference_cny_micros)
})

function sessionToken() {
  if (!accountId.value || !user.isSuperAdmin() || !user.token || user.token !== getToken()) return null
  return user.token
}

function isCurrent(scope: number, token: string) {
  return scope === identity && token === sessionToken() && !denied.value
}

function httpStatus(cause: unknown): number | undefined {
  const fault = cause as { response?: { status?: number }; status?: number; code?: number } | undefined
  const code = fault?.code
  const status = fault?.response?.status ?? fault?.status
  if (status !== undefined || typeof code !== 'number') return status
  return code >= 10_000 ? Math.floor(code / 100) : code
}

function resetForm() {
  searchSequence++
  companiesSequence++
  ownerType.value = 'user'
  keyword.value = ''
  users.value = []
  selectedUserId.value = null
  companies.value = []
  selectedCompanyId.value = null
  searching.value = false
  loadingCompanies.value = false
  amount.value = ''
  reason.value = ''
  issueError.value = ''
}

function clearSession() {
  identity++
  activeLoad.value?.abort()
  activeLoad.value = null
  snapshot.value = null
  dialogOpen.value = false
  busy.value = false
  notice.value = ''
  overviewError.value = ''
  pendingKeys.clear()
  resetForm()
}

function denyAccess() {
  clearSession()
  denied.value = true
}

async function loadOverview() {
  const token = sessionToken()
  if (!token || activeLoad.value || denied.value) return
  const scope = identity
  const controller = new AbortController()
  activeLoad.value = controller
  try {
    const result = await getBillingAdminOverview(DAYS, token, controller.signal)
    if (activeLoad.value !== controller || !isCurrent(scope, token)) return
    if (!result) throw new Error('未收到计费总览')
    snapshot.value = result
    overviewError.value = ''
  } catch (cause) {
    if (activeLoad.value !== controller || !isCurrent(scope, token)) return
    if ([401, 403].includes(httpStatus(cause) ?? 0)) {
      denyAccess()
      return
    }
    overviewError.value = snapshot.value ? '更新失败，保留上次数据。' : '计费总览暂不可用。'
  } finally {
    if (activeLoad.value === controller) activeLoad.value = null
  }
}

function refreshWhileVisible() {
  if (document.visibilityState === 'visible') void loadOverview()
}

function syncSession() {
  clearSession()
  denied.value = false
  if (sessionToken()) void loadOverview()
}

function watchStorage(event: StorageEvent) {
  if ((event.key === 'review_token' || event.key === null) && user.token !== getToken()) clearSession()
}

watch([accountId, () => user.token, () => user.isSuperAdmin()], syncSession, { immediate: true, flush: 'sync' })
onMounted(() => {
  refreshTimer = setInterval(refreshWhileVisible, REFRESH_MS)
  document.addEventListener('visibilitychange', refreshWhileVisible)
  window.addEventListener('storage', watchStorage)
  window.addEventListener('prism:auth-expired', clearSession)
})
onBeforeUnmount(() => {
  clearInterval(refreshTimer)
  document.removeEventListener('visibilitychange', refreshWhileVisible)
  window.removeEventListener('storage', watchStorage)
  window.removeEventListener('prism:auth-expired', clearSession)
  clearSession()
})

function openDialog() {
  if (!sessionToken() || denied.value) return
  resetForm()
  notice.value = ''
  dialogOpen.value = true
}

function clearSelection() {
  companiesSequence++
  users.value = []
  selectedUserId.value = null
  companies.value = []
  selectedCompanyId.value = null
  loadingCompanies.value = false
  issueError.value = ''
}

async function searchAccounts() {
  const token = sessionToken()
  const term = keyword.value.trim()
  if (!token || !term || searching.value) return
  const scope = identity
  const request = ++searchSequence
  clearSelection()
  searching.value = true
  try {
    const result = await getUsers({ keyword: term, status: '1', page: 1, page_size: 20 }, token)
    if (!isCurrent(scope, token) || request !== searchSequence) return
    users.value = result.items
    if (!users.value.length) issueError.value = '未找到可用账号。'
  } catch (cause) {
    if (!isCurrent(scope, token) || request !== searchSequence) return
    if ([401, 403].includes(httpStatus(cause) ?? 0)) denyAccess()
    else issueError.value = '账号搜索失败，请重试。'
  } finally {
    if (isCurrent(scope, token) && request === searchSequence) searching.value = false
  }
}

async function loadOwnedCompanies() {
  const token = sessionToken(), userId = selectedUserId.value
  const request = ++companiesSequence, scope = identity
  companies.value = []
  selectedCompanyId.value = null
  loadingCompanies.value = false
  issueError.value = ''
  if (!token || ownerType.value !== 'enterprise' || userId === null) return
  loadingCompanies.value = true
  try {
    const result = await listGrantTargetEnterprises(userId, token)
    if (!isCurrent(scope, token) || request !== companiesSequence) return
    companies.value = result.items
    if (!companies.value.length) issueError.value = '该账号没有可选企业。'
  } catch (cause) {
    if (!isCurrent(scope, token) || request !== companiesSequence) return
    if ([401, 403].includes(httpStatus(cause) ?? 0)) denyAccess()
    else issueError.value = '企业列表加载失败，请重新选择所有者。'
  } finally {
    if (isCurrent(scope, token) && request === companiesSequence) loadingCompanies.value = false
  }
}

function editKeyword() {
  searchSequence++
  searching.value = false
  clearSelection()
}

function requestId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
}

async function retryStorageKey(payload: string, owner: number) {
  if (!crypto.subtle) return ''
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload))
  const hex = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
  return 'prism:admin-wallet-topup:' + owner + ':' + hex
}

function savedRequestId(payload: string, storageKey: string) {
  const pending = pendingKeys.get(payload)
  if (pending) return pending
  let key: string | null = null
  try { if (storageKey) key = sessionStorage.getItem(storageKey) } catch { /* Keep retry available on this page. */ }
  key ||= requestId()
  pendingKeys.set(payload, key)
  try { if (storageKey) sessionStorage.setItem(storageKey, key) } catch { /* Keep retry available on this page. */ }
  return key
}

async function issueCredits() {
  const token = sessionToken(), scope = identity, account = accountId.value
  const ownerId = selectedOwnerId.value, milli = amountMilli.value
  if (!token || denied.value || !canIssue.value || ownerId === null || milli === null) return
  const payload = { owner_type: ownerType.value, owner_id: ownerId, amount_milli: milli, reason: reason.value.trim() }
  const fingerprint = JSON.stringify(payload)
  const name = selectedOwnerName.value || String(ownerId)
  busy.value = true
  issueError.value = ''
  try {
    const storageKey = await retryStorageKey(fingerprint, account).catch(() => '')
    if (!isCurrent(scope, token)) return
    const receipt = await createBillingAdminWalletTopup({
      ...payload, client_request_id: savedRequestId(fingerprint, storageKey),
    }, token)
    if (!isCurrent(scope, token)) return
    if (receipt.source !== 'admin_topup' || receipt.owner_type !== payload.owner_type
      || receipt.owner_id !== ownerId || receipt.amount_milli !== milli) {
      throw new Error('积分发放回执与请求不一致')
    }
    pendingKeys.delete(fingerprint)
    try { if (storageKey) sessionStorage.removeItem(storageKey) } catch { /* The receipt is authoritative. */ }
    dialogOpen.value = false
    resetForm()
    notice.value = name + (receipt.replayed ? ' 已发放 ' : ' 获得 ') + credits(receipt.amount_milli)
    // Refresh only once after the write, even if a background read was in flight.
    activeLoad.value?.abort()
    activeLoad.value = null
    void loadOverview()
  } catch (cause) {
    if (!isCurrent(scope, token)) return
    const status = httpStatus(cause)
    if (status === 401 || status === 403) {
      denyAccess()
      return
    }
    const fault = cause as { message?: unknown; detail?: unknown } | undefined
    const message = [fault?.message, fault?.detail].find((value): value is string => typeof value === 'string' && Boolean(value))
    issueError.value = status === 400 || status === 409 || status === 422
      ? message || '发放未完成，请核对表单。'
      : '发放结果待确认。请以相同内容重试。'
  } finally {
    if (isCurrent(scope, token)) busy.value = false
  }
}
</script>

<template>
  <section v-if="canRead" class="wallet-overview" :class="{ dashboard: props.dashboard }" aria-labelledby="wallet-overview-title">
    <header class="overview-head">
      <div>
        <h2 id="wallet-overview-title">计费总览</h2>
        <div class="snapshot-time">
          <span>近 {{ snapshot?.days ?? DAYS }} 天</span>
          <time v-if="snapshot" :datetime="snapshot.as_of">{{ formatServerTime(snapshot.as_of) }}</time>
        </div>
      </div>
      <el-button type="primary" @click="openDialog">发放积分</el-button>
    </header>
    <div class="overview-state overview-refresh" role="status">
      <template v-if="overviewError">
        {{ overviewError }}
        <button type="button" class="retry-link" :disabled="Boolean(activeLoad)" @click="loadOverview">重试</button>
      </template>
    </div>

    <dl class="summary-grid">
      <div>
        <dt>渠道净收</dt>
        <dd data-metric="net">{{ money(snapshot?.payments.net_fen) }}</dd>
      </div>
      <div>
        <dt>托管模型成本</dt>
        <dd data-metric="cost">{{ modelMoney(snapshot?.cost.platform_cny_micros) }}</dd>
      </div>
      <div>
        <dt>已记录收支差</dt>
        <dd data-metric="difference">{{ differenceLabel }}</dd>
      </div>
    </dl>

    <details class="overview-detail" :open="props.dashboard || undefined">
      <summary>收支、积分与费率明细</summary>
      <div v-if="snapshot" class="detail-grid">
        <dl aria-label="渠道收支">
          <div><dt>渠道收款</dt><dd>{{ money(snapshot.payments.gross_fen) }}</dd></div>
          <div><dt>渠道退款</dt><dd>{{ money(snapshot.payments.refunds_fen) }}</dd></div>
          <div><dt>渠道支付订单</dt><dd>{{ amountFormat.format(snapshot.payments.paid_count) }}</dd></div>
          <div><dt>待结算托管调用</dt><dd>{{ amountFormat.format(snapshot.cost.platform_pending_count) }}</dd></div>
          <div><dt>成本待计价会员请求</dt><dd>{{ amountFormat.format(snapshot.cost.unpriced_member_requests) }}</dd></div>
        </dl>
        <dl aria-label="积分账本">
          <div><dt>个人可用余额</dt><dd>{{ credits(snapshot.wallet.personal_available_milli) }}</dd></div>
          <div><dt>企业可用余额</dt><dd>{{ credits(snapshot.wallet.enterprise_available_milli) }}</dd></div>
          <div><dt>用量预占</dt><dd>{{ credits(snapshot.wallet.reserved_milli) }}</dd></div>
          <div><dt>退款冻结</dt><dd>{{ credits(snapshot.wallet.refund_reserved_milli) }}</dd></div>
          <div><dt>人工发放</dt><dd>{{ credits(snapshot.wallet.admin_issued_milli) }}</dd></div>
          <div><dt>余额购买扣款</dt><dd>{{ credits(snapshot.wallet.wallet_charge_milli) }}</dd></div>
          <div><dt>余额支付订单</dt><dd>{{ snapshot.wallet.paid_count == null ? '未知' : amountFormat.format(snapshot.wallet.paid_count) }}</dd></div>
        </dl>
        <dl v-if="snapshot.pricing" aria-label="现行费率">
          <div>
            <dt>充值包</dt>
            <dd>{{ money(snapshot.pricing.credit_pack_price_fen) }} / {{ amountFormat.format(snapshot.pricing.credit_pack_credits) }} 积分</dd>
          </div>
          <div><dt>审查员月费</dt><dd>{{ money(snapshot.pricing.reviewer_month_fen) }}</dd></div>
          <div><dt>企业席位月费</dt><dd>{{ money(snapshot.pricing.enterprise_seat_month_fen) }}</dd></div>
          <div><dt>费率版本</dt><dd class="pricing-version" :title="snapshot.pricing.version">{{ snapshot.pricing.version }}</dd></div>
        </dl>
        <p v-else class="muted">当前费率待核准。</p>
      </div>
    </details>

    <p v-if="notice" class="overview-state" role="status">{{ notice }}</p>

    <nav v-if="props.dashboard" class="overview-links" aria-label="计费明细">
      <RouterLink to="/admin/billing-refunds">退款记录</RouterLink>
      <RouterLink to="/admin/billing-refund-reviews">退款待审核</RouterLink>
      <RouterLink to="/admin/billing-statements">渠道对账</RouterLink>
      <RouterLink to="/admin/billing-reservations">模型账本</RouterLink>
      <RouterLink to="/admin/billing-pricing">费率目录</RouterLink>
    </nav>

    <el-dialog
      v-model="dialogOpen"
      title="发放积分"
      width="min(440px, calc(100% - 28px))"
      align-center
      append-to-body
      :close-on-click-modal="false"
      :close-on-press-escape="!busy"
      :show-close="!busy"
      @closed="resetForm"
    >
      <form id="billing-admin-topup" class="topup-form" novalidate @submit.prevent="issueCredits">
        <fieldset class="wallet-types" :disabled="busy">
          <legend>积分账户</legend>
          <label><input v-model="ownerType" type="radio" value="user" @change="loadOwnedCompanies" /> 个人</label>
          <label><input v-model="ownerType" type="radio" value="enterprise" @change="loadOwnedCompanies" /> 企业</label>
        </fieldset>
        <div class="search-row">
          <label class="field">
            <span>{{ ownerType === 'user' ? '账号或用户名' : '企业所有者账号或用户名' }}</span>
            <input v-model="keyword" maxlength="120" autocomplete="off" :disabled="busy"
              @input="editKeyword" @keydown.enter.prevent="searchAccounts" />
          </label>
          <el-button :disabled="busy || !keyword.trim()" :loading="searching" @click="searchAccounts">搜索</el-button>
        </div>
        <label v-if="users.length" class="field">
          <span>{{ ownerType === 'user' ? '选择账号' : '选择企业所有者' }}</span>
          <select v-model="selectedUserId" :disabled="busy" @change="loadOwnedCompanies">
            <option :value="null" disabled>请选择</option>
            <option v-for="account in users" :key="account.id" :value="account.id">
              {{ account.username }} · #{{ account.id }}
            </option>
          </select>
        </label>
        <label v-if="ownerType === 'enterprise' && (loadingCompanies || companies.length)" class="field">
          <span>选择企业</span>
          <select v-model="selectedCompanyId" :disabled="busy || loadingCompanies">
            <option :value="null" disabled>{{ loadingCompanies ? '加载中…' : '请选择' }}</option>
            <option v-for="company in companies" :key="company.id" :value="company.id">
              {{ company.name }} · #{{ company.id }}
            </option>
          </select>
        </label>
        <label class="field">
          <span>发放积分</span>
          <input v-model="amount" inputmode="decimal" maxlength="17" :disabled="busy" />
        </label>
        <p v-if="amount.trim() && amountMilli === null" class="form-error">输入大于 0 且最多三位小数的积分金额。</p>
        <label class="field">
          <span>发放原因</span>
          <textarea v-model="reason" rows="2" maxlength="500" :disabled="busy" />
        </label>
        <p v-if="issueError" class="form-error" role="alert">{{ issueError }}</p>
      </form>
      <template #footer>
        <el-button :disabled="busy" @click="dialogOpen = false">取消</el-button>
        <el-button type="primary" native-type="submit" form="billing-admin-topup" :disabled="!canIssue" :loading="busy">
          确认发放
        </el-button>
      </template>
    </el-dialog>
  </section>
</template>

<style scoped>
.wallet-overview {
  margin-bottom: 24px;
  padding: 16px 20px;
  border: 1px solid var(--surface-border);
  border-radius: var(--r-lg);
  background: var(--surface-1);
  color: var(--el-text-color-primary);
}
.wallet-overview.dashboard { margin-bottom: 0; }
.dashboard .summary-grid dd, .dashboard .detail-grid dd { font-variant-numeric: tabular-nums; }
.overview-links { display: flex; flex-wrap: wrap; gap: 8px 16px; padding-top: 10px; border-top: 1px solid var(--surface-border); }
.overview-links a { color: var(--el-color-primary); font-size: 13px; padding-block: 4px; }
.overview-head, .snapshot-time, .search-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.overview-head h2 { margin: 0; font-size: 17px; }
.snapshot-time { justify-content: flex-start; margin-top: 4px; }
.snapshot-time, .muted, dt, .overview-state { color: var(--el-text-color-secondary); font-size: 13px; }
.snapshot-time time, dd { font-variant-numeric: tabular-nums; }
.summary-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px 18px; margin: 0 0 18px; }
.summary-grid dd { margin: 4px 0 0; font-size: 22px; font-weight: 650; overflow-wrap: anywhere; }
.overview-detail { border-top: 1px solid var(--surface-border); padding-top: 10px; }
.overview-detail summary { width: fit-content; cursor: pointer; color: var(--el-text-color-secondary); }
.overview-detail summary:focus-visible, .retry-link:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 4px;
}
.detail-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr)); gap: 12px 24px; }
.detail-grid dl { display: grid; align-content: start; gap: 7px; min-width: 0; }
.detail-grid dl div { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 8px; }
.detail-grid dd { margin: 0; text-align: right; overflow-wrap: anywhere; font-size: 13px; }
.pricing-version { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.overview-state { margin: 10px 0 0; }
.overview-refresh { min-block-size: 22px; margin: 4px 0 0; }
.retry-link { padding: 0; border: 0; color: var(--el-color-primary); background: none; font: inherit; cursor: pointer; }
.retry-link:disabled { color: var(--el-text-color-secondary); cursor: default; }
.topup-form { display: grid; gap: 12px; }
.wallet-types { border: 0; padding: 0; margin: 0; }
.wallet-types legend { margin-bottom: 6px; }
.wallet-types label { display: inline-flex; align-items: center; margin-right: 18px; }
.wallet-types input { accent-color: var(--el-color-primary); }
.search-row { align-items: end; }
.search-row .field { flex: 1; }
.field { display: grid; gap: 6px; min-width: 0; }
.field input, .field select, .field textarea {
  box-sizing: border-box;
  width: 100%;
  min-height: 32px;
  padding: 5px 10px;
  border: 1px solid var(--el-border-color);
  border-radius: var(--el-border-radius-base);
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  font: inherit;
}
.field textarea { resize: vertical; }
.form-error { margin: 0; color: var(--el-color-danger); font-size: 13px; }
@media (max-width: 560px) {
  .wallet-overview { padding: 14px; }
  .overview-head { align-items: flex-start; }
  .snapshot-time { flex-wrap: wrap; gap: 4px 10px; }
  .summary-grid { grid-template-columns: 1fr; gap: 8px; }
  .summary-grid div { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 12px; }
  .summary-grid dd { margin: 0; font-size: 17px; }
}
</style>
