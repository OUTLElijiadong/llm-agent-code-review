<template>
  <div class="billing-page" :aria-busy="loading">
    <header class="page-head">
      <h1 v-if="!user.isAdmin()">充值与订阅</h1>
      <button type="button" :disabled="loading || creating" @click="() => load()">刷新</button>
    </header>

    <p v-if="pricing && !pricing.sales_enabled" class="gate-note" role="status">
      线上收款暂未开放。
    </p>
    <p v-else-if="pricing && !availablePaymentChannelCount" class="gate-note" role="status">当前没有可用的支付渠道。</p>
    <p v-if="pageError" class="error-note" role="alert">{{ pageError }}</p>
    <p v-if="orderError && !paymentDialogVisible" class="error-note" role="alert">{{ orderError }}</p>
    <p v-if="loading && !pricing" class="notice" role="status">正在加载账户与商品信息…</p>
    <p v-else-if="pageError && !pricing" class="notice" role="alert">
      计费信息加载失败。<button type="button" @click="() => load()">重新加载</button>
    </p>

    <template v-if="pricing">
      <section class="summary-grid" aria-label="账户余额与权益">
        <article class="summary-card">
          <span>个人积分余额</span>
          <strong>{{ number((wallet?.available_milli ?? 0) / 1000) }}</strong>
          <small>积分</small>
        </article>
        <article class="summary-card">
          <span>个人审查员</span>
          <strong>{{ entitlement?.reviewer ? '已开通' : '未开通' }}</strong>
        </article>
        <article v-if="selectedEnterprise" class="summary-card">
          <span>{{ selectedEnterprise.name }} 企业积分</span>
          <strong>{{ enterpriseWallet ? number(enterpriseWallet.available_milli / 1000) : '—' }}</strong>
        </article>
      </section>

      <section class="purchase card">
        <div class="tabs" role="tablist" aria-label="购买范围">
          <button type="button" role="tab" :aria-selected="purchaseScope === 'personal'" @click="purchaseScope = 'personal'">个人账户</button>
          <button type="button" role="tab" :aria-selected="purchaseScope === 'enterprise'" @click="purchaseScope = 'enterprise'">企业账户</button>
        </div>

        <template v-if="purchaseScope === 'personal'">
          <label class="field"><span>购买内容</span>
            <select v-model="personalProduct">
              <option value="personal_credits">积分充值包 · {{ number(pricing.credit_pack.credits) }} 积分 / {{ money(pricing.credit_pack.price_fen) }}</option>
              <option value="reviewer_month">审查员月度会员 · {{ number(pricing.reviewer_month.credits) }} 积分 / {{ money(pricing.reviewer_month.price_fen) }}</option>
            </select>
          </label>
          <label v-if="personalProduct === 'personal_credits'" class="field"><span>充值包数量</span>
            <input v-model.number="quantity" type="number" min="1" max="100" step="1" inputmode="numeric" />
          </label>
          <p v-else class="muted">会员权益按自然月周期发放。已有永久审查员权益不会因购买订单而重复升级。</p>
          <p class="price">应付金额 <strong>{{ money(personalTotalFen) }}</strong></p>
          <button class="primary" type="button" :disabled="!canCreatePersonal" @click="createPersonalOrder">
            选择支付方式
          </button>
        </template>

        <template v-else>
          <label v-if="managedEnterprises.length" class="field"><span>管理企业</span>
            <select v-model.number="selectedEnterpriseId">
              <option v-for="company in managedEnterprises" :key="company.id" :value="company.id">{{ company.name }}</option>
            </select>
          </label>
          <template v-if="selectedEnterprise">
            <label class="field"><span>购买内容</span>
              <select v-model="enterpriseProduct">
                <option value="enterprise_renew">续费企业席位（按下一周期总席位计价）</option>
                <option value="enterprise_credits">企业积分充值包</option>
              </select>
            </label>
            <label v-if="enterpriseProduct === 'enterprise_renew'" class="field"><span>下一周期席位总数</span>
              <input v-model.number="quantity" type="number" min="1" max="10000" step="1" inputmode="numeric" />
              <small>缩减席位不会删除现有成员；席位数仅在续费周期开始时生效。</small>
            </label>
            <label v-else class="field"><span>积分充值包数量</span>
              <input v-model.number="quantity" type="number" min="1" max="100" step="1" inputmode="numeric" />
            </label>
            <p class="price">应付金额 <strong>{{ money(enterpriseTotalFen) }}</strong></p>
            <button class="primary" type="button" :disabled="!canCreateEnterprise" @click="createEnterpriseOrder">
              选择支付方式
            </button>
          </template>
          <template v-else>
            <p class="muted">当前账号没有可管理的企业。购买企业席位包后，支付确认时会创建企业并将你设为所有者。</p>
            <label class="field"><span>公司名称</span>
              <input v-model.trim="enterpriseName" maxlength="120" autocomplete="organization" placeholder="输入公司名称" />
            </label>
            <label class="field"><span>首期席位数</span>
              <input v-model.number="quantity" type="number" min="1" max="10000" step="1" inputmode="numeric" />
              <small>{{ number(pricing.enterprise_seat_month.credits) }} 积分/席位/周期，价格 {{ money(pricing.enterprise_seat_month.price_fen) }}/席位。</small>
            </label>
            <p class="price">应付金额 <strong>{{ money(enterpriseCreateTotalFen) }}</strong></p>
            <button class="primary" type="button" :disabled="!canCreateEnterprise" @click="createEnterpriseOrder">
              选择支付方式
            </button>
          </template>
        </template>
      </section>

      <section v-if="purchaseScope === 'enterprise' && selectedEnterprise" class="card orders-panel">
        <div class="section-head">
          <h2>{{ selectedEnterprise.name }} 企业订单</h2>
          <button type="button" :disabled="loadingEnterpriseOrders" @click="refreshEnterpriseOrders">
            {{ loadingEnterpriseOrders ? '正在刷新…' : '刷新企业订单' }}
          </button>
        </div>
        <p v-if="enterpriseOrderError" class="error-note" role="alert">{{ enterpriseOrderError }}</p>
        <p v-if="loadingEnterpriseOrders" role="status">正在加载企业账单…</p>
        <p v-else-if="enterpriseOrders.length === 0" class="muted">该企业暂无已记录订单。</p>
        <div v-else class="table-wrap">
          <table>
            <thead><tr><th>订单号</th><th>商品</th><th>金额</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead>
            <tbody><tr v-for="order in enterpriseOrders" :key="order.order_no">
              <td>{{ order.order_no }}</td><td>{{ productName(order.product) }}</td><td>{{ money(order.amount_fen) }}</td>
              <td>{{ orderStatus(order) }}</td><td>{{ dateTime(order.created_at) }}</td>
              <td><button type="button" @click="selectOrder(order)">查看</button></td>
            </tr></tbody>
          </table>
        </div>
      </section>

      <section v-if="activeOrder" class="card order-resume" aria-label="当前订单">
        <div>
          <span class="muted">当前订单</span>
          <p>{{ productName(activeOrder.product) }} · {{ orderStatus(activeOrder) }}</p>
        </div>
        <button type="button" @click="selectOrder(activeOrder)">
          {{ canCancelOrder(activeOrder) ? '继续支付' : '查看订单' }}
        </button>
      </section>

      <section class="card orders-panel">
        <div class="section-head"><h2>我的订单</h2><button type="button" :disabled="loadingOrders" @click="() => loadOrders()">刷新订单</button></div>
        <p v-if="loadingOrders" role="status">正在加载订单…</p>
        <p v-else-if="orders.length === 0" class="muted">暂无由当前账号创建的订单。</p>
        <div v-else class="table-wrap">
          <table>
            <thead><tr><th>订单号</th><th>商品</th><th>金额</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead>
            <tbody><tr v-for="order in orders" :key="order.order_no">
              <td>{{ order.order_no }}</td><td>{{ productName(order.product) }}</td><td>{{ money(order.amount_fen) }}</td>
              <td>{{ orderStatus(order) }}</td><td>{{ dateTime(order.created_at) }}</td>
              <td><button type="button" @click="selectOrder(order)">查看</button></td>
            </tr></tbody>
          </table>
        </div>
      </section>
    </template>

    <el-dialog
      v-model="paymentDialogVisible"
      :title="checkoutIntent ? '选择支付方式' : '订单详情'"
      width="440px"
      align-center
      append-to-body
      class="billing-payment-dialog"
      :close-on-click-modal="!creating"
      :close-on-press-escape="!creating"
      :show-close="!creating"
    >
      <template v-if="checkoutIntent">
        <dl class="checkout-summary">
          <div><dt>商品</dt><dd>{{ productName(checkoutIntent.product) }}</dd></div>
          <div v-if="checkoutIntent.product !== 'reviewer_month'"><dt>数量</dt><dd>{{ checkoutIntent.quantity }}</dd></div>
          <div v-if="checkoutEnterpriseName"><dt>企业</dt><dd>{{ checkoutEnterpriseName }}</dd></div>
          <div class="checkout-total"><dt>应付金额</dt><dd>{{ money(checkoutAmountFen) }}</dd></div>
        </dl>
        <div class="payment-options" role="radiogroup" aria-label="支付方式">
          <label
            v-for="option in paymentOptions.filter(item => pricing?.channels[item.value])"
            :key="option.value"
            class="payment-choice"
            :class="{ 'is-selected': paymentChannel === option.value }"
          >
            <input v-model="paymentChannel" type="radio" name="payment-channel" :value="option.value" />
            <span>{{ option.label }}</span>
          </label>
        </div>
        <p v-if="!availablePaymentChannelCount" class="error-note" role="status">当前没有可用的支付渠道。</p>
      </template>

      <section v-else-if="shownOrder" class="order-panel" aria-label="订单详情">
        <dl class="order-meta" aria-live="polite">
          <div><dt>状态</dt><dd>{{ orderStatus(shownOrder) }}</dd></div>
          <div><dt>商品</dt><dd>{{ productName(shownOrder.product) }}</dd></div>
          <div><dt>金额</dt><dd>{{ money(shownOrder.amount_fen) }}</dd></div>
          <div><dt>订单号</dt><dd>{{ shownOrder.order_no }}</dd></div>
          <div v-if="canCancelOrder(shownOrder) && shownOrder.payment_expires_at">
            <dt>付款有效期</dt><dd>{{ dateTime(shownOrder.payment_expires_at) }}</dd>
          </div>
        </dl>
        <div v-if="canCancelOrder(shownOrder) && shownOrder.payment_code_url" class="qr-area">
          <img v-if="qrDataUrl" :src="qrDataUrl" alt="支付二维码，请使用对应支付应用扫码" />
          <p v-if="qrError" class="error-note" role="alert">二维码生成失败，请打开支付链接。</p>
          <p v-else class="muted">请使用{{ shownOrder.channel === 'alipay' ? '支付宝' : '微信' }}扫码付款。</p>
          <div class="order-actions">
            <a :href="shownOrder.payment_code_url">打开支付链接</a>
            <button type="button" @click="copyPaymentCode">复制链接</button>
          </div>
        </div>

        <div v-if="canCancelOrder(shownOrder)" class="order-actions">
          <template v-if="confirmingCancellation">
            <button type="button" :disabled="orderLoading" @click="confirmingCancellation = false">保留订单</button>
            <button type="button" :disabled="orderLoading" @click="cancelActiveOrder">确认关闭订单</button>
          </template>
          <button v-else type="button" :disabled="orderLoading" @click="confirmingCancellation = true">
            关闭未支付订单
          </button>
        </div>
        <form v-if="shownOrder.status === 'paid' && !activeRefund" class="refund-form" @submit.prevent="submitRefund">
          <label class="field"><span>申请退款原因</span><textarea v-model.trim="refundReason" maxlength="500" rows="2" /></label>
          <p class="muted">退款由平台审核。已使用或预占的积分及订阅、席位订单需按退款规则处理。</p>
          <button type="submit" :disabled="orderLoading || !refundReason.trim()">提交退款申请</button>
        </form>
        <div v-if="activeRefund" class="refund-status">
          <strong>退款状态 {{ refundStatus(activeRefund.status) }}</strong>
          <p>{{ activeRefund.review_note || activeRefund.reason }}</p>
          <button
            v-if="activeRefund.status === 'succeeded' || activeRefund.status === 'rejected'"
            type="button"
            @click="activeRefund = null"
          >收起退款信息</button>
        </div>
      </section>
      <p v-else-if="orderLoading" class="muted" role="status">正在加载订单…</p>
      <p v-if="orderError" class="error-note" role="alert">{{ orderError }}</p>

      <template #footer>
        <div class="checkout-actions">
          <template v-if="checkoutIntent">
            <button type="button" :disabled="creating" @click="closePaymentDialog">返回</button>
            <button class="primary" type="button" :disabled="!canConfirmCheckout" @click="confirmCheckout">
              {{ checkingPrice ? '正在核对价格…' : creating ? '正在创建订单…' : '确认并创建订单' }}
            </button>
          </template>
          <template v-else>
            <button type="button" @click="closePaymentDialog">关闭</button>
            <button
              v-if="shownOrder"
              class="primary"
              type="button"
              :disabled="orderLoading"
              @click="refreshActiveOrder"
            >查询支付状态</button>
          </template>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import QRCode from 'qrcode'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useUserStore } from '@/stores/user'
import { listMyEnterprises, type Enterprise } from '@/api/enterprise'
import {
  cancelBillingOrder, createBillingOrder, getBillingEntitlement, getBillingOrder, getBillingOrders,
  getBillingPricing, getBillingRefund, getBillingWallet, getEnterpriseBillingOrders,
  getEnterpriseBillingWallet, refreshBillingOrder, requestBillingRefund,
  type BillingOrder, type BillingPricing, type BillingRefund,
} from '@/api/billing'
import { getToken } from '@/utils/token'

const route = useRoute()
const user = useUserStore()
const currentUserId = computed(() => Number(user.profile?.id ?? 0))
const pricing = ref<BillingPricing | null>(null)
const wallet = ref<{ available_milli: number } | null>(null)
const entitlement = ref<{ reviewer: boolean; enforcement_enabled: boolean } | null>(null)
const enterprises = ref<Enterprise[]>([])
const enterpriseWallet = ref<{ available_milli: number } | null>(null)
const orders = ref<BillingOrder[]>([])
const enterpriseOrders = ref<BillingOrder[]>([])
const loadingEnterpriseOrders = ref(false)
const enterpriseOrderError = ref('')
const activeOrder = ref<BillingOrder | null>(null)
const activeRefund = ref<BillingRefund | null>(null)
const qrDataUrl = ref('')
const qrError = ref(false)
const loading = ref(false)
const loadingOrders = ref(false)
const creating = ref(false)
const orderLoading = ref(false)
const pageError = ref('')
const orderError = ref('')
const purchaseScope = ref<'personal' | 'enterprise'>('personal')
const personalProduct = ref<'personal_credits' | 'reviewer_month'>('personal_credits')
const enterpriseProduct = ref<'enterprise_renew' | 'enterprise_credits'>('enterprise_renew')
const selectedEnterpriseId = ref<number | null>(null)
const enterpriseName = ref('')
const quantity = ref(1)
type CheckoutIntent = Omit<Parameters<typeof createBillingOrder>[0],
  'client_request_id' | 'channel' | 'expected_pricing_version' | 'expected_amount_fen'>
type PaymentDialog =
  | { kind: 'checkout'; intent: CheckoutIntent }
  | { kind: 'order'; orderNo: string; enterpriseId: number | null; loaded: boolean }

const paymentDialog = ref<PaymentDialog | null>(null)
const paymentDialogVisible = computed({
  get: () => paymentDialog.value !== null,
  set: (visible: boolean) => { if (!visible) closePaymentDialog() },
})
const checkoutIntent = computed(() => paymentDialog.value?.kind === 'checkout' ? paymentDialog.value.intent : null)
const shownOrder = computed(() => {
  const dialog = paymentDialog.value
  const order = activeOrder.value
  return dialog?.kind === 'order' && dialog.loaded && order?.order_no === dialog.orderNo ? order : null
})
const confirmingCancellation = ref(false)
const paymentChannel = ref<'alipay' | 'wechat'>('alipay')
const checkoutPricingVersion = ref<string | null>(null)
const checkingPrice = ref(false)
const refundReason = ref('')
let generation = 0
let orderGeneration = 0
let ordersGeneration = 0
let checkoutGeneration = 0
let enterpriseWalletGeneration = 0
let enterpriseOrderGeneration = 0
const pendingOrderKeys = new Map<string, string>()
let pendingOrderStorageUnavailable = false

const managedEnterprises = computed(() => enterprises.value.filter(item => item.role === 'owner' || item.role === 'admin'))
const selectedEnterprise = computed(() => managedEnterprises.value.find(item => item.id === selectedEnterpriseId.value) ?? null)
const checkoutEnterpriseName = computed(() => {
  const intent = checkoutIntent.value
  if (intent?.enterprise_name) return intent.enterprise_name
  if (intent?.enterprise_id) {
    return managedEnterprises.value.find(item => item.id === intent.enterprise_id)?.name ?? ''
  }
  return ''
})
const quantityMaximum = computed(() => {
  if (purchaseScope.value === 'personal') return 100
  if (!selectedEnterprise.value || enterpriseProduct.value === 'enterprise_renew') return 10000
  return 100
})
const validQuantity = computed(() => Number.isSafeInteger(quantity.value) && quantity.value >= 1
  && quantity.value <= quantityMaximum.value)
const personalTotalFen = computed(() => personalProduct.value === 'reviewer_month'
  ? pricing.value?.reviewer_month.price_fen ?? 0
  : (pricing.value?.credit_pack.price_fen ?? 0) * (validQuantity.value ? quantity.value : 0))
const enterpriseTotalFen = computed(() => (selectedEnterprise.value && enterpriseProduct.value === 'enterprise_renew'
  ? pricing.value?.enterprise_seat_month.price_fen ?? 0
  : pricing.value?.credit_pack.price_fen ?? 0) * (validQuantity.value ? quantity.value : 0))
const enterpriseCreateTotalFen = computed(() => (pricing.value?.enterprise_seat_month.price_fen ?? 0)
  * (validQuantity.value ? quantity.value : 0))
const canCreatePersonal = computed(() => Boolean(pricing.value?.sales_enabled && availablePaymentChannelCount.value > 0 && !creating.value
  && (personalProduct.value === 'reviewer_month' || validQuantity.value)))
const canCreateEnterprise = computed(() => Boolean(pricing.value?.sales_enabled && availablePaymentChannelCount.value > 0
  && !creating.value && validQuantity.value
  && (selectedEnterprise.value || enterpriseName.value.trim())))
const paymentOptions = [
  { value: 'alipay' as const, label: '支付宝' },
  { value: 'wechat' as const, label: '微信支付' },
]
const availablePaymentChannelCount = computed(() => paymentOptions.filter(option => pricing.value?.channels[option.value]).length)
const canConfirmCheckout = computed(() => Boolean(paymentDialogVisible.value && checkoutIntent.value && pricing.value?.sales_enabled
  && pricing.value.pricing_version && pricing.value.channels[paymentChannel.value]
  && !creating.value && !checkingPrice.value))
function amountForPricing(intent: CheckoutIntent, catalog: BillingPricing): number {
  if (intent.product === 'personal_credits' || intent.product === 'enterprise_credits') {
    return catalog.credit_pack.price_fen * intent.quantity
  }
  if (intent.product === 'reviewer_month') return catalog.reviewer_month.price_fen
  return catalog.enterprise_seat_month.price_fen * intent.quantity
}
const checkoutAmountFen = computed(() => (
  checkoutIntent.value && pricing.value ? amountForPricing(checkoutIntent.value, pricing.value) : 0
))
function canCancelOrder(order: BillingOrder) {
  return !['paid', 'refunded', 'cancelled'].includes(order.status)
}

const number = (value: number) => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 }).format(value)
const money = (fen: number) => `¥${(fen / 100).toFixed(2)}`
const dateTime = (value: string) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
const productName = (product: BillingOrder['product']) => ({
  personal_credits: '个人积分充值', reviewer_month: '个人审查员月度会员', enterprise_credits: '企业积分充值',
  enterprise_create: '创建企业并购买席位', enterprise_renew: '企业席位续费',
}[product] || product)
const orderStatus = (order: BillingOrder) => {
  if (order.status === 'paid') return '已支付'
  if (order.status === 'refunded') return '已退款'
  if (order.status === 'cancelled') return '已关闭'
  if (order.payment_status === 'unknown') return '支付结果待确认'
  if (order.payment_status === 'ready') return '等待支付'
  return '处理中'
}
const refundStatus = (status: string) => ({ requested: '待审核', manual_review: '人工审核中', approved: '已批准待渠道处理',
  processing: '渠道处理中', unknown: '退款结果待确认', failed: '退款失败', succeeded: '已退款', rejected: '已拒绝' }[status] || status)

function freshRequestId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, item => item.toString(16).padStart(2, '0')).join('')
}
function requestIdFor(input: Record<string, unknown>) {
  const key = `prism:billing-order-request:${currentUserId.value}`
  const fingerprint = JSON.stringify(input)
  const memoryKey = `${currentUserId.value}:${fingerprint}`
  const remembered = pendingOrderKeys.get(memoryKey)
  if (remembered) return remembered
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null') as { id?: string; fingerprint?: string } | null
    if (saved?.id && saved.fingerprint === fingerprint) {
      pendingOrderKeys.set(memoryKey, saved.id)
      return saved.id
    }
    const id = freshRequestId()
    pendingOrderKeys.set(memoryKey, id)
    try { sessionStorage.setItem(key, JSON.stringify({ id, fingerprint })) }
    catch { pendingOrderStorageUnavailable = true }
    return id
  } catch {
    pendingOrderStorageUnavailable = true
    const id = freshRequestId()
    pendingOrderKeys.set(memoryKey, id)
    return id
  }
}
function clearRequestId(input: Record<string, unknown>) {
  pendingOrderKeys.delete(`${currentUserId.value}:${JSON.stringify(input)}`)
  try { sessionStorage.removeItem(`prism:billing-order-request:${currentUserId.value}`) } catch { /* 当前页面仍可继续 */ }
}

async function loadOrders(current = generation) {
  const request = ++ordersGeneration
  const isCurrent = () => request === ordersGeneration && current === generation
  loadingOrders.value = true
  try {
    const result = await getBillingOrders()
    if (isCurrent()) orders.value = result
  } catch {
    if (isCurrent()) pageError.value = '订单列表加载失败，请稍后重试。'
  } finally { if (isCurrent()) loadingOrders.value = false }
}
async function loadEnterpriseOrders(id: number, current = generation) {
  const request = ++enterpriseOrderGeneration, account = currentUserId.value, token = getToken()
  loadingEnterpriseOrders.value = true; enterpriseOrderError.value = ''
  try {
    const result = await getEnterpriseBillingOrders(id)
    if (request === enterpriseOrderGeneration && current === generation && id === selectedEnterpriseId.value
      && account === currentUserId.value && token === getToken()) enterpriseOrders.value = result
  } catch {
    if (request === enterpriseOrderGeneration && current === generation && id === selectedEnterpriseId.value
      && account === currentUserId.value && token === getToken()) {
      enterpriseOrders.value = []; enterpriseOrderError.value = '企业订单加载失败，请检查企业权限后重试。'
    }
  } finally {
    if (request === enterpriseOrderGeneration && current === generation) loadingEnterpriseOrders.value = false
  }
}
function refreshEnterpriseOrders() {
  if (selectedEnterpriseId.value) void loadEnterpriseOrders(selectedEnterpriseId.value)
}
async function load() {
  const current = ++generation, account = currentUserId.value, token = getToken()
  if (!account) return
  loading.value = true; loadingOrders.value = false; pageError.value = ''; orderError.value = ''
  try {
    const [priceData, walletData, entitlementData, companyData, orderData] = await Promise.all([
      getBillingPricing(), getBillingWallet(), getBillingEntitlement(), listMyEnterprises(), getBillingOrders(),
    ])
    if (current !== generation || account !== currentUserId.value || token !== getToken()) return
    pricing.value = priceData; wallet.value = walletData; entitlement.value = entitlementData
    enterprises.value = companyData; orders.value = orderData
    const requestedId = Number(route.query.enterprise_id)
    const nextEnterpriseId = managedEnterprises.value.some(item => item.id === selectedEnterpriseId.value)
      ? selectedEnterpriseId.value
      : managedEnterprises.value.some(item => item.id === requestedId)
        ? requestedId : managedEnterprises.value[0]?.id ?? null
    if (selectedEnterpriseId.value !== nextEnterpriseId) selectedEnterpriseId.value = nextEnterpriseId
  } catch {
    if (current === generation && account === currentUserId.value && token === getToken()) {
      pageError.value = '计费信息加载失败，请检查网络后重试。'
    }
  } finally { if (current === generation) loading.value = false }
}
function isPricingChangedError(error: unknown): boolean {
  const detail = (error as { response?: { data?: { detail?: { code?: unknown } } } })
    ?.response?.data?.detail
  return detail?.code === 'PRICING_CHANGED'
}

async function createOrder(input: Omit<Parameters<typeof createBillingOrder>[0], 'client_request_id'>) {
  if (!pricing.value?.sales_enabled || !pricing.value.channels[input.channel] || creating.value) return
  const orderRequest = ++orderGeneration
  creating.value = true; orderError.value = ''; activeRefund.value = null
  const account = currentUserId.value, token = getToken(), current = generation
  const checkout = checkoutGeneration
  const fingerprint = { ...input }
  const isCurrent = () => current === generation && account === currentUserId.value && token === getToken()
    && orderRequest === orderGeneration && checkout === checkoutGeneration
  try {
    const order = await createBillingOrder({ ...input, client_request_id: requestIdFor(fingerprint) })
    if (!isCurrent()) return
    clearRequestId(fingerprint)
    await setActiveOrder(order, orderRequest)
    if (!isCurrent()) return
    creating.value = false
    paymentDialog.value = { kind: 'order', orderNo: order.order_no, enterpriseId: order.enterprise_id ?? null, loaded: true }
    await loadOrders(current)
    if (input.enterprise_id) await loadEnterpriseOrders(input.enterprise_id, current)
  } catch (error) {
    if (isCurrent()) {
      if (isPricingChangedError(error)) {
        try {
          const latest = await getBillingPricing()
          if (!isCurrent() || !checkoutIntent.value) return
          pricing.value = latest
          checkoutPricingVersion.value = latest.pricing_version
          orderError.value = '价格已更新，已刷新金额，请核对后再次确认。'
        } catch {
          if (isCurrent()) orderError.value = '无法刷新当前价格，请刷新计费页后重试。'
        }
        return
      }
      orderError.value = pendingOrderStorageUnavailable
        ? '订单结果暂未确认。本页面相同购买会复用请求标识；刷新页面后请先查询订单，避免重复购买。'
        : '订单结果暂未确认。刷新订单列表并查询原请求，不要为同一购买重复新建订单。'
      await loadOrders(current)
    }
  } finally {
    if (current === generation && orderRequest === orderGeneration) creating.value = false
  }
}
function createPersonalOrder() {
  if (personalProduct.value === 'reviewer_month') {
    return void openCheckout({ product: 'reviewer_month', quantity: 1 })
  }
  if (!validQuantity.value) return
  return void openCheckout({ product: 'personal_credits', quantity: quantity.value })
}
function createEnterpriseOrder() {
  if (!validQuantity.value) return
  if (selectedEnterprise.value) {
    return void openCheckout({ product: enterpriseProduct.value, quantity: quantity.value,
      enterprise_id: selectedEnterprise.value.id })
  }
  if (!enterpriseName.value.trim()) return
  return void openCheckout({ product: 'enterprise_create', quantity: quantity.value,
    enterprise_name: enterpriseName.value.trim() })
}
function resetCheckout() {
  checkoutGeneration++
  checkoutPricingVersion.value = null
  checkingPrice.value = false
  confirmingCancellation.value = false
}

function closePaymentDialog() {
  resetCheckout()
  paymentDialog.value = null
}

function openCheckout(intent: CheckoutIntent) {
  if (!pricing.value?.sales_enabled || creating.value) return
  resetCheckout()
  orderGeneration++
  orderLoading.value = false
  refundReason.value = ''
  checkoutPricingVersion.value = pricing.value.pricing_version
  paymentChannel.value = pricing.value.channels.alipay ? 'alipay' : 'wechat'
  orderError.value = ''
  paymentDialog.value = { kind: 'checkout', intent }
}

async function confirmCheckout() {
  const intent = checkoutIntent.value
  const previewVersion = checkoutPricingVersion.value
  const previewAmount = checkoutAmountFen.value
  if (!intent || !previewVersion || !canConfirmCheckout.value) return
  const account = currentUserId.value
  const token = getToken()
  const current = generation
  const checkout = checkoutGeneration
  checkingPrice.value = true
  orderError.value = ''
  try {
    const latest = await getBillingPricing()
    if (checkout !== checkoutGeneration || !paymentDialogVisible.value
      || current !== generation || account !== currentUserId.value || token !== getToken()
      || checkoutIntent.value !== intent) return
    const latestAmount = amountForPricing(intent, latest)
    pricing.value = latest
    if (!latest.sales_enabled || !latest.channels[paymentChannel.value]) {
      checkoutPricingVersion.value = latest.pricing_version
      orderError.value = '当前支付渠道已不可用，请重新选择后再确认。'
      return
    }
    if (latest.pricing_version !== previewVersion || latestAmount !== previewAmount) {
      checkoutPricingVersion.value = latest.pricing_version
      orderError.value = '价格已更新，已刷新金额，请核对后再次确认。'
      return
    }
    void createOrder({ ...intent, channel: paymentChannel.value,
      expected_pricing_version: latest.pricing_version, expected_amount_fen: latestAmount })
  } catch {
    if (checkout === checkoutGeneration && paymentDialogVisible.value
      && current === generation && account === currentUserId.value && token === getToken()
      && checkoutIntent.value === intent) {
      orderError.value = '无法核对最新价格和支付渠道，请稍后重试。'
    }
  } finally {
    if (checkout === checkoutGeneration) checkingPrice.value = false
  }
}
async function setActiveOrder(order: BillingOrder, orderRequest: number) {
  const current = generation, account = currentUserId.value, token = getToken()
  let nextQr = '', nextQrError = false
  if (order.payment_code_url && canCancelOrder(order)) {
    try { nextQr = await QRCode.toDataURL(order.payment_code_url, { width: 240, margin: 2, errorCorrectionLevel: 'M' }) }
    catch { nextQrError = true }
  }
  if (current !== generation || account !== currentUserId.value || token !== getToken()
    || orderRequest !== orderGeneration) return
  activeRefund.value = null
  activeOrder.value = order; qrDataUrl.value = nextQr; qrError.value = nextQrError; orderError.value = ''
  if (order.status === 'paid') {
    const refund = await getBillingRefund(order.order_no).catch(() => null)
    if (current === generation && account === currentUserId.value && token === getToken()
      && orderRequest === orderGeneration && activeOrder.value?.order_no === order.order_no) activeRefund.value = refund
  }
}
async function selectOrder(receipt: Pick<BillingOrder, 'order_no' | 'enterprise_id'>) {
  if (creating.value) return
  resetCheckout()
  const current = ++orderGeneration
  refundReason.value = ''
  orderLoading.value = true
  orderError.value = ''
  const selection: PaymentDialog = {
    kind: 'order', orderNo: receipt.order_no, enterpriseId: receipt.enterprise_id ?? null, loaded: false,
  }
  paymentDialog.value = selection
  const isOpen = () => current === orderGeneration && paymentDialog.value?.kind === 'order'
    && paymentDialog.value.orderNo === selection.orderNo
  try {
    const order = await getBillingOrder(receipt.order_no)
    if (!isOpen() || order.order_no !== receipt.order_no) return
    await setActiveOrder(order, current)
    if (isOpen()) paymentDialog.value = { ...selection, enterpriseId: order.enterprise_id ?? null, loaded: true }
  } catch { if (isOpen()) orderError.value = '订单详情加载失败。' }
  finally { if (current === orderGeneration) orderLoading.value = false }
}
async function refreshActiveOrder() {
  const old = shownOrder.value
  if (!old || orderLoading.value) return
  const current = ++orderGeneration
  const account = currentUserId.value, token = getToken(), accountGeneration = generation
  const isCurrent = () => current === orderGeneration && accountGeneration === generation
    && account === currentUserId.value && token === getToken()
  orderLoading.value = true; orderError.value = ''
  try {
    const order = await refreshBillingOrder(old.order_no)
    if (current !== orderGeneration) return
    await setActiveOrder(order, current)
    if (!isCurrent()) return
    if (order.status === 'paid' && (order.product === 'enterprise_create' || order.product === 'enterprise_renew')) {
      await load()
    } else if (order.status === 'paid' && order.product === 'enterprise_credits' && order.enterprise_id) {
      const nextWallet = await getEnterpriseBillingWallet(order.enterprise_id).catch(() => null)
      if (!isCurrent() || selectedEnterpriseId.value !== order.enterprise_id) return
      enterpriseWallet.value = nextWallet
      await loadEnterpriseOrders(order.enterprise_id)
    } else {
      await loadOrders(generation)
    }
    if (order.status === 'paid' && order.product !== 'enterprise_credits'
      && order.product !== 'enterprise_create' && order.product !== 'enterprise_renew') {
      const nextWallet = await getBillingWallet().catch(() => null)
      if (!isCurrent()) return
      if (nextWallet) wallet.value = nextWallet
      const nextEntitlement = await getBillingEntitlement().catch(() => null)
      if (!isCurrent()) return
      if (nextEntitlement) entitlement.value = nextEntitlement
    }
  } catch {
    if (current === orderGeneration) orderError.value = '支付结果暂时无法确认；权益不会提前发放，请稍后再查。'
  } finally { if (current === orderGeneration) orderLoading.value = false }
}
async function cancelActiveOrder() {
  const order = shownOrder.value
  if (!order || !canCancelOrder(order) || orderLoading.value || !confirmingCancellation.value) return
  confirmingCancellation.value = false
  const current = generation, account = currentUserId.value, token = getToken()
  const orderRequest = ++orderGeneration
  orderLoading.value = true; orderError.value = ''
  try {
    const result = await cancelBillingOrder(order.order_no)
    if (current !== generation || account !== currentUserId.value || token !== getToken()
      || orderRequest !== orderGeneration) return
    await setActiveOrder(result, orderRequest)
    await loadOrders(current)
    if (result.enterprise_id) await loadEnterpriseOrders(result.enterprise_id, current)
  } catch { if (current === generation && orderRequest === orderGeneration) orderError.value = '关闭结果尚未确认，请刷新订单状态。' }
  finally { if (current === generation && orderRequest === orderGeneration) orderLoading.value = false }
}
async function submitRefund() {
  const order = shownOrder.value, reason = refundReason.value.trim()
  if (!order || order.status !== 'paid' || !reason || orderLoading.value) return
  const current = generation, account = currentUserId.value, token = getToken()
  const orderRequest = ++orderGeneration
  orderLoading.value = true; orderError.value = ''
  try {
    const result = await requestBillingRefund(order.order_no, reason)
    if (current !== generation || account !== currentUserId.value || token !== getToken()
      || orderRequest !== orderGeneration || activeOrder.value?.order_no !== order.order_no) return
    activeRefund.value = result
    refundReason.value = ''
  } catch { if (current === generation && orderRequest === orderGeneration) orderError.value = '退款申请未确认，请重新查询订单退款状态。' }
  finally { if (current === generation && orderRequest === orderGeneration) orderLoading.value = false }
}
async function copyPaymentCode() {
  const value = shownOrder.value?.payment_code_url
  if (!value) return
  try { await navigator.clipboard.writeText(value); orderError.value = '支付链接已复制。' }
  catch { orderError.value = '无法访问剪贴板，请使用页面中的支付链接。' }
}
watch(selectedEnterpriseId, async id => {
  const request = ++enterpriseWalletGeneration, current = generation
  const account = currentUserId.value, token = getToken()
  enterpriseWallet.value = null
  enterpriseOrderGeneration++
  enterpriseOrders.value = []; enterpriseOrderError.value = ''; loadingEnterpriseOrders.value = false
  const dialog = paymentDialog.value
  const dialogEnterprise = dialog?.kind === 'checkout' ? dialog.intent.enterprise_id : dialog?.enterpriseId
  const staleDialog = Boolean(dialogEnterprise && dialogEnterprise !== id)
    || (dialog?.kind === 'order' && !dialog.loaded)
  const staleOrder = Boolean(activeOrder.value?.enterprise_id && activeOrder.value.enterprise_id !== id)
  if (staleDialog || (!dialog && staleOrder)) {
    orderGeneration++
    orderLoading.value = false
  }
  if (staleDialog) {
    creating.value = false
    closePaymentDialog()
  }
  if (staleOrder) {
    activeOrder.value = null
    activeRefund.value = null
    qrDataUrl.value = ''
    qrError.value = false
  }
  if (!id) { enterpriseWallet.value = null; return }
  const result = await getEnterpriseBillingWallet(id).catch(() => null)
  if (request === enterpriseWalletGeneration && current === generation && id === selectedEnterpriseId.value
    && account === currentUserId.value && token === getToken()) enterpriseWallet.value = result
  if (request === enterpriseWalletGeneration && current === generation && id === selectedEnterpriseId.value
    && account === currentUserId.value && token === getToken()) await loadEnterpriseOrders(id, current)
}, { flush: 'sync' })
watch([currentUserId, () => user.token], () => {
  generation++; orderGeneration++; enterpriseWalletGeneration++; enterpriseOrderGeneration++
  pricing.value = null; wallet.value = null; entitlement.value = null; enterprises.value = []; enterpriseWallet.value = null
  orders.value = []; enterpriseOrders.value = []; activeOrder.value = null; activeRefund.value = null; qrDataUrl.value = ''
  loadingEnterpriseOrders.value = false; enterpriseOrderError.value = ''
  pageError.value = ''; orderError.value = ''; loading.value = false; loadingOrders.value = false; creating.value = false
  orderLoading.value = false
  purchaseScope.value = 'personal'; personalProduct.value = 'personal_credits'; enterpriseProduct.value = 'enterprise_renew'
  closePaymentDialog()
  selectedEnterpriseId.value = null; enterpriseName.value = ''; quantity.value = 1
  paymentChannel.value = 'alipay'; refundReason.value = ''
  if (currentUserId.value) void load()
}, { flush: 'sync' })
onMounted(() => { if (currentUserId.value) void load() })
onBeforeUnmount(() => { generation++; orderGeneration++; enterpriseOrderGeneration++ })
</script>

<style scoped>
.billing-page {
  max-width: 1180px;
  margin: 0 auto;
  padding: 26px;
  color: var(--el-text-color-primary);
}

.page-head, .section-head, .tabs, .checkout-actions, .order-resume, .order-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.page-head { margin-bottom: 18px; }
.page-head > button { margin-inline-start: auto; }
h1 { margin: 0; font-size: 24px; }
h2 { margin: 0; font-size: 17px; }
.muted, small { color: var(--el-text-color-secondary); font-size: 13px; line-height: 1.55; }
.gate-note, .error-note, .notice { padding: 12px 14px; border-radius: var(--r-md); line-height: 1.55; }
.gate-note, .notice { background: var(--surface-3); border: 1px solid var(--surface-border); }
.error-note { color: var(--el-color-danger); background: var(--el-color-danger-light-9); }

.summary-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin: 18px 0; }
.summary-card, .card { background: var(--surface-1); border: 1px solid var(--surface-border); border-radius: var(--r-lg); padding: 18px; }
.summary-card span, .summary-card small { display: block; }
.summary-card span { color: var(--el-text-color-secondary); font-size: 13px; }
.summary-card strong { display: block; margin: 8px 0; font-size: 24px; }
.summary-card small { font-size: 12px; }

.purchase { max-width: 760px; }
.tabs { justify-content: flex-start; margin-bottom: 16px; padding-bottom: 12px; border-bottom: 1px solid var(--surface-border); }
.tabs button[aria-selected='true'] { color: var(--el-color-primary); border-color: var(--el-color-primary); }
.field { display: grid; gap: 7px; margin: 14px 0; font-size: 13px; }
.field span { font-weight: 600; }
.field small { font-weight: 400; }

input, select, textarea, button {
  font: inherit;
  border: 1px solid var(--surface-border-strong);
  background: var(--el-bg-color-overlay);
  border-radius: var(--r-md);
  padding: 9px 11px;
  color: var(--el-text-color-primary);
}

input, select, textarea { width: 100%; }
button { cursor: pointer; }
button:disabled { opacity: .55; cursor: not-allowed; }
button:focus-visible, a:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
.primary { min-width: 140px; border-color: var(--brand-600); background: var(--brand-600); color: white; }
.price { margin: 18px 0 12px; }
.price strong { font-size: 22px; font-variant-numeric: tabular-nums; }
.muted { margin: 10px 0; }

.checkout-summary, .order-meta { display: grid; gap: 10px; margin: 0; }
.checkout-summary > div, .order-meta > div { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 12px; }
dt { color: var(--el-text-color-secondary); }
dd { margin: 0; text-align: end; overflow-wrap: anywhere; color: var(--el-text-color-primary); }
.checkout-total { margin-top: 4px; padding-top: 12px; border-top: 1px solid var(--surface-border); align-items: baseline; }
.checkout-total dd { font-size: 24px; font-weight: 650; font-variant-numeric: tabular-nums; }
.payment-options { display: grid; gap: 8px; margin-top: 18px; }
.payment-choice { min-height: 44px; display: flex; align-items: center; gap: 10px; padding: 6px 12px; border: 1px solid var(--surface-border); border-radius: var(--r-md); cursor: pointer; }
.payment-choice.is-selected { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.payment-choice input { width: auto; margin: 0; accent-color: var(--el-color-primary); }

.checkout-actions { justify-content: flex-end; }
.order-actions { justify-content: flex-start; flex-wrap: wrap; }
.order-actions a { color: var(--el-color-primary); }
.order-resume, .orders-panel { margin-top: 16px; }
.order-resume .muted, .order-resume p { margin: 0; }
.order-resume p { margin-top: 4px; }
.qr-area { display: grid; justify-items: center; gap: 8px; margin: 16px 0; }
.qr-area img { width: 200px; max-width: 100%; height: auto; image-rendering: pixelated; }
.qr-area .muted { margin: 0; }
.refund-form { margin-top: 18px; padding-top: 12px; border-top: 1px solid var(--surface-border); }
.refund-status { margin-top: 15px; padding: 12px; background: var(--surface-3); border-radius: var(--r-md); }
.refund-status p { color: var(--el-text-color-secondary); font-size: 13px; }

.table-wrap { overflow-x: auto; margin-top: 12px; }
table { width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; }
th, td { padding: 10px 12px; border-bottom: 1px solid var(--surface-border); white-space: nowrap; }
th { color: var(--el-text-color-secondary); }

:global(.billing-payment-dialog.el-dialog) {
  display: flex;
  flex-direction: column;
  max-width: calc(100% - 32px);
  max-height: calc(100vh - 32px);
  max-height: calc(100dvh - 32px);
  padding: 0;
  border-radius: var(--r-xl);
  overflow: hidden;
}

:global(.billing-payment-dialog .el-dialog__header) { padding: 18px 24px 12px; }
:global(.billing-payment-dialog .el-dialog__body) { min-height: 0; overflow-y: auto; padding: 8px 24px 16px; }
:global(.billing-payment-dialog .el-dialog__footer) { padding: 12px 24px 16px; border-top: 1px solid var(--surface-border); }

@media (max-width: 680px) {
  .billing-page { padding: 16px; }
  .summary-grid { grid-template-columns: 1fr; }
  .purchase, .order-resume, .orders-panel { padding: 14px; }
  .tabs { flex-wrap: wrap; }
  .checkout-actions button { flex: 1; }

  :global(.billing-payment-dialog.el-dialog) {
    position: fixed;
    inset-inline: 0;
    bottom: 0;
    width: 100% !important;
    max-width: 100% !important;
    max-height: calc(100vh - 12px);
    max-height: calc(100dvh - max(12px, env(safe-area-inset-top)));
    margin: 0;
    border-radius: var(--r-xl) var(--r-xl) 0 0;
  }

  :global(.billing-payment-dialog .el-dialog__header),
  :global(.billing-payment-dialog .el-dialog__body),
  :global(.billing-payment-dialog .el-dialog__footer) { padding-inline: 16px; }
  :global(.billing-payment-dialog .el-dialog__footer) { padding-bottom: max(16px, env(safe-area-inset-bottom)); }
}
</style>
