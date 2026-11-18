<template>
  <div class="billing-page" :aria-busy="loading">
    <header class="page-head">
      <h1 v-if="!user.isAdmin()">我的钱包</h1>
      <button type="button" :disabled="loading || creating" @click="() => load()">刷新</button>
    </header>

    <p v-if="pricing && !pricing.sales_enabled" class="gate-note" role="status">
      线上收款暂未开放。
    </p>
    <p v-else-if="pricing && !onlinePaymentOptions.length" class="gate-note" role="status">线上支付渠道暂不可用。</p>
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
          <strong>{{ wallet ? number(wallet.available_milli / 1000) : '—' }}</strong>
          <small>积分</small>
        </article>
        <article class="summary-card">
          <span>个人审查员</span>
          <strong>{{ entitlement?.reviewer ? '已开通' : '未开通' }}</strong>
        </article>
        <article v-if="purchaseScope === 'enterprise' && selectedEnterprise" class="summary-card">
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
          <p v-if="onlinePaymentOptions.length" class="price">应付金额 <strong>{{ money(personalTotalFen) }}</strong></p>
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
            <p v-if="onlinePaymentOptions.length" class="price">应付金额 <strong>{{ money(enterpriseTotalFen) }}</strong></p>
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
              <small>每席位每周期含 {{ number(pricing.enterprise_seat_month.credits) }} 积分<span v-if="onlinePaymentOptions.length">，价格 {{ money(pricing.enterprise_seat_month.price_fen) }}/席位</span></small>
            </label>
            <p v-if="onlinePaymentOptions.length" class="price">应付金额 <strong>{{ money(enterpriseCreateTotalFen) }}</strong></p>
            <button class="primary" type="button" :disabled="!canCreateEnterprise" @click="createEnterpriseOrder">
              选择支付方式
            </button>
          </template>
        </template>
        <button
          v-if="purchaseScope === 'personal' || selectedEnterprise"
          class="renewal-settings"
          type="button"
          @click="openAutoRenewal"
        >自动续费设置</button>
      </section>

      <section v-if="purchaseScope === 'enterprise' && selectedEnterprise" class="card orders-panel" :aria-busy="loadingEnterpriseOrders">
        <div class="section-head">
          <h2>{{ selectedEnterprise.name }} 企业订单</h2>
          <button type="button" :disabled="loadingEnterpriseOrders" @click="refreshEnterpriseOrders">
            {{ loadingEnterpriseOrders ? '正在刷新…' : '刷新企业订单' }}
          </button>
        </div>
        <p v-if="enterpriseOrderError" class="error-note" role="alert">{{ enterpriseOrderError }}</p>
        <p v-if="loadingEnterpriseOrders && !enterpriseOrders.length" role="status">正在加载企业账单…</p>
        <p v-else-if="enterpriseOrders.length === 0" class="muted">该企业暂无已记录订单。</p>
        <div v-else class="table-wrap">
          <table>
            <thead><tr><th>订单号</th><th>商品</th><th>金额</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead>
            <tbody><tr v-for="order in enterpriseOrders" :key="order.order_no">
              <td>{{ order.order_no }}</td><td>{{ productName(order.product) }}</td><td>{{ orderAmount(order) }}</td>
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

      <section class="card orders-panel" :aria-busy="loadingOrders">
        <div class="section-head"><h2>我的订单</h2><button type="button" :disabled="loadingOrders" @click="() => loadOrders()">刷新订单</button></div>
        <p v-if="loadingOrders && !orders.length" role="status">正在加载订单…</p>
        <p v-else-if="orders.length === 0" class="muted">暂无由当前账号创建的订单。</p>
        <div v-else class="table-wrap">
          <table>
            <thead><tr><th>订单号</th><th>商品</th><th>金额</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead>
            <tbody><tr v-for="order in orders" :key="order.order_no">
              <td>{{ order.order_no }}</td><td>{{ productName(order.product) }}</td><td>{{ orderAmount(order) }}</td>
              <td>{{ orderStatus(order) }}</td><td>{{ dateTime(order.created_at) }}</td>
              <td><button type="button" @click="selectOrder(order)">查看</button></td>
            </tr></tbody>
          </table>
        </div>
      </section>
    </template>

    <el-dialog
      v-model="paymentDialogVisible"
      :title="checkoutIntent ? '选择支付方式' : renewalDialog ? '自动续费' : '订单详情'"
      width="440px"
      align-center
      append-to-body
      class="billing-payment-dialog"
      modal-class="billing-payment-overlay"
      transition="billing-payment-fade"
      :close-on-click-modal="!creating && !savingRenewal"
      :close-on-press-escape="!creating && !savingRenewal"
      :show-close="!creating && !savingRenewal"
    >
      <template v-if="checkoutIntent">
        <dl class="checkout-summary">
          <div><dt>商品</dt><dd>{{ productName(checkoutIntent.product) }}</dd></div>
          <div v-if="checkoutIntent.product !== 'reviewer_month'"><dt>数量</dt><dd>{{ checkoutIntent.quantity }}</dd></div>
          <div v-if="checkoutEnterpriseName"><dt>企业</dt><dd>{{ checkoutEnterpriseName }}</dd></div>
          <div class="checkout-total">
            <dt>{{ paymentChannel === 'wallet' ? '应付积分' : '应付金额' }}</dt>
            <dd>{{ paymentChannel === 'wallet' ? (walletQuote ? points(walletQuote.amount_milli) : '—') : money(checkoutAmountFen) }}</dd>
          </div>
          <div v-if="paymentChannel === 'wallet' && walletQuote"><dt>可用余额</dt><dd>{{ points(walletQuote.available_milli) }}</dd></div>
        </dl>
        <div class="payment-options" role="radiogroup" aria-label="支付方式">
          <label
            v-for="option in checkoutPaymentOptions"
            :key="option.value"
            class="payment-choice"
            :class="{ 'is-selected': paymentChannel === option.value }"
          >
            <input v-model="paymentChannel" type="radio" name="payment-channel" :value="option.value" :disabled="creating" />
            <span>{{ option.label }}</span>
          </label>
        </div>
        <p v-if="!checkoutPaymentOptions.length" class="error-note" role="status">当前没有可用的支付渠道。</p>
        <div v-if="paymentChannel === 'wallet'" class="wallet-feedback">
          <p v-if="walletQuoting" class="muted" role="status">正在核对积分报价…</p>
          <p v-if="walletError" class="error-note" role="alert">{{ walletError }}</p>
          <p v-else-if="walletQuote && walletQuote.available_milli < walletQuote.amount_milli" class="error-note" role="status">积分余额不足。</p>
          <button v-if="walletError && !walletQuote" type="button" :disabled="walletQuoting || creating" @click="loadWalletQuote()">重新报价</button>
        </div>
      </template>

      <section v-else-if="renewalDialog" class="renewal-panel" aria-label="自动续费设置" :aria-busy="loadingRenewal || savingRenewal">
        <p class="muted">{{ renewalDialog.enterpriseId ? checkoutRenewalEnterpriseName : '个人审查员月度会员' }}</p>
        <p v-if="loadingRenewal" class="muted" role="status">正在读取授权…</p>
        <p v-else-if="renewalSaved" role="status">{{ renewalSettings?.enabled ? '已授权自动续费。' : '已关闭自动续费。' }}</p>
        <template v-else-if="renewalSettings">
          <label class="payment-choice">
            <input v-model="renewalEnabled" type="checkbox" :disabled="savingRenewal" />
            <span>启用自动续费</span>
          </label>
          <template v-if="renewalEnabled">
            <label v-if="renewalDialog.enterpriseId" class="field"><span>下期席位数</span>
              <input v-model.number="renewalQuantity" type="number" min="1" max="10000" step="1" :disabled="savingRenewal" />
            </label>
            <label class="field"><span>每期扣款上限（积分）</span>
              <input v-model.trim="renewalLimit" type="text" inputmode="decimal" :disabled="savingRenewal" />
            </label>
            <p class="muted">已授权的续费从当前账户的积分余额扣除，超过上限或余额不足时跳过。可随时关闭。</p>
          </template>
        </template>
        <p v-if="renewalError" class="error-note" role="alert">{{ renewalError }}</p>
        <button v-if="renewalError && !renewalSettings" type="button" :disabled="loadingRenewal" @click="loadAutoRenewal">重新读取</button>
      </section>

      <section v-else-if="shownOrder" class="order-panel" aria-label="订单详情">
        <dl class="order-meta" aria-live="polite">
          <div><dt>状态</dt><dd>{{ orderStatus(shownOrder) }}</dd></div>
          <div><dt>商品</dt><dd>{{ productName(shownOrder.product) }}</dd></div>
          <div><dt>{{ shownOrder.channel === 'wallet' ? '积分扣款' : '金额' }}</dt><dd>{{ orderAmount(shownOrder) }}</dd></div>
          <div v-if="shownOrder.channel === 'wallet' && shownOrder.starts_at && shownOrder.ends_at">
            <dt>订阅周期</dt><dd>{{ dateTime(shownOrder.starts_at) }} 至 {{ dateTime(shownOrder.ends_at) }}</dd>
          </div>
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
        <form v-if="shownOrder.status === 'paid' && !activeRefund && !orderLoading" class="refund-form" @submit.prevent="submitRefund">
          <label class="field"><span>申请退款原因</span><textarea v-model.trim="refundReason" maxlength="500" rows="2" /></label>
          <p v-if="shownOrder.channel === 'wallet'" class="muted">审核通过后，原扣款积分退回付款钱包。已使用或预占的权益会影响退款。</p>
          <p v-else class="muted">退款由平台审核。已使用或预占的积分及订阅、席位订单需按退款规则处理。</p>
          <button type="submit" :disabled="orderLoading || !refundReason.trim()">提交退款申请</button>
        </form>
        <div v-if="activeRefund" class="refund-status">
          <strong>退款状态 {{ refundStatus(activeRefund.status) }}</strong>
          <p>{{ activeRefund.review_note || activeRefund.reason }}</p>
        </div>
      </section>
      <p v-else-if="orderLoading" class="muted" role="status">正在加载订单…</p>
      <p v-if="orderError" class="error-note" role="alert">{{ orderError }}</p>

      <template #footer>
        <div class="checkout-actions">
          <template v-if="checkoutIntent">
            <button type="button" :disabled="creating" @click="closePaymentDialog">返回</button>
            <button class="primary" type="button" :disabled="!canConfirmCheckout" @click="confirmCheckout">
              {{ paymentChannel === 'wallet' ? (creating ? '正在扣款…' : '确认扣除积分') : (checkingPrice ? '正在核对价格…' : creating ? '正在创建订单…' : '确认并创建订单') }}
            </button>
          </template>
          <template v-else-if="renewalDialog">
            <button type="button" :disabled="savingRenewal" @click="closePaymentDialog">{{ renewalSaved ? '关闭' : '返回' }}</button>
            <button v-if="!renewalSaved" class="primary" type="button" :disabled="!canSaveRenewal" @click="saveAutoRenewal">
              {{ savingRenewal ? '正在保存…' : renewalEnabled ? '确认授权' : '确认关闭续费' }}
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
            >{{ shownOrder.channel === 'wallet' ? '刷新订单状态' : '查询支付状态' }}</button>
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
import {
  buyWalletSubscription, getWalletAutoRenewal, quoteWalletSubscription, updateWalletAutoRenewal,
  type WalletAutoRenewal, type WalletAutoRenewalUpdate, type WalletSubscription, type WalletSubscriptionQuote,
} from '@/api/billingWallet'
import { getToken } from '@/utils/token'

type DisplayOrder = Omit<BillingOrder, 'channel'> & {
  channel: BillingOrder['channel'] | 'wallet'
  amount_milli?: number | null
  starts_at?: string | null
  ends_at?: string | null
}

const route = useRoute()
const user = useUserStore()
const currentUserId = computed(() => Number(user.profile?.id ?? 0))
const pricing = ref<BillingPricing | null>(null)
const wallet = ref<{ available_milli: number } | null>(null)
const entitlement = ref<{ reviewer: boolean; enforcement_enabled: boolean } | null>(null)
const enterprises = ref<Enterprise[]>([])
const enterpriseWallet = ref<{ available_milli: number } | null>(null)
const orders = ref<DisplayOrder[]>([])
const enterpriseOrders = ref<DisplayOrder[]>([])
const loadingEnterpriseOrders = ref(false)
const enterpriseOrderError = ref('')
const activeOrder = ref<DisplayOrder | null>(null)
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
  | { kind: 'renewal'; enterpriseId: number | null }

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
const paymentChannel = ref<DisplayOrder['channel']>('alipay')
const checkoutPricingVersion = ref<string | null>(null)
const checkingPrice = ref(false)
const refundReason = ref('')
const walletQuote = ref<WalletSubscriptionQuote | null>(null)
const walletQuoting = ref(false)
const walletError = ref('')
const renewalDialog = computed(() => paymentDialog.value?.kind === 'renewal' ? paymentDialog.value : null)
const renewalSettings = ref<WalletAutoRenewal | null>(null)
const renewalEnabled = ref(false)
const renewalQuantity = ref(1)
const renewalLimit = ref('')
const loadingRenewal = ref(false)
const savingRenewal = ref(false)
const renewalSaved = ref(false)
const renewalError = ref('')
let generation = 0
let pageGeneration = 0
let walletQuoteGeneration = 0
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
const canCreatePersonal = computed(() => Boolean(pricing.value && !creating.value
  && (personalProduct.value === 'reviewer_month' || (onlinePaymentOptions.value.length && validQuantity.value))))
const canCreateEnterprise = computed(() => Boolean(pricing.value && !creating.value && validQuantity.value
  && (selectedEnterprise.value
    ? enterpriseProduct.value === 'enterprise_renew' || onlinePaymentOptions.value.length
    : enterpriseName.value.trim())))
const paymentOptions = [
  { value: 'alipay' as const, label: '支付宝' },
  { value: 'wechat' as const, label: '微信支付' },
]
const onlinePaymentOptions = computed(() => pricing.value?.sales_enabled
  ? paymentOptions.filter(option => pricing.value?.channels[option.value])
  : [])
function walletSubscriptionFor(intent: CheckoutIntent | null): WalletSubscription | null {
  if (intent?.product === 'reviewer_month') return { product: 'reviewer_month', quantity: 1 }
  if (intent?.product === 'enterprise_create' && intent.enterprise_name) {
    return { product: 'enterprise_create', quantity: intent.quantity, enterprise_name: intent.enterprise_name }
  }
  if (intent?.product === 'enterprise_renew' && intent.enterprise_id) {
    return { product: 'enterprise_renew', quantity: intent.quantity, enterprise_id: intent.enterprise_id }
  }
  return null
}
const checkoutWalletSubscription = computed(() => walletSubscriptionFor(checkoutIntent.value))
const checkoutPaymentOptions = computed(() => checkoutWalletSubscription.value
  ? [...onlinePaymentOptions.value, { value: 'wallet' as const, label: '积分余额' }]
  : onlinePaymentOptions.value)
const canConfirmCheckout = computed(() => {
  if (!checkoutIntent.value || creating.value || checkingPrice.value) return false
  if (paymentChannel.value === 'wallet') {
    const quote = walletQuote.value
    return Boolean(checkoutWalletSubscription.value && !walletQuoting.value
      && quote && quote.available_milli >= quote.amount_milli)
  }
  return Boolean(pricing.value?.pricing_version && onlinePaymentOptions.value.some(option => option.value === paymentChannel.value))
})
const checkoutRenewalEnterpriseName = computed(() => managedEnterprises.value
  .find(item => item.id === renewalDialog.value?.enterpriseId)?.name ?? '')
const renewalMaxMilli = computed(() => {
  if (!/^\d+(?:\.\d{1,3})?$/.test(renewalLimit.value)) return null
  const amount = Math.round(Number(renewalLimit.value) * 1000)
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null
})
const canSaveRenewal = computed(() => Boolean(renewalSettings.value && !loadingRenewal.value && !savingRenewal.value
  && (renewalEnabled.value
    ? (Number.isSafeInteger(renewalQuantity.value) && renewalQuantity.value >= 1
      && renewalQuantity.value <= 10_000 && renewalMaxMilli.value !== null)
    : renewalSettings.value.enabled)))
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
function canCancelOrder(order: DisplayOrder) {
  return order.channel !== 'wallet' && !['paid', 'refunded', 'cancelled'].includes(order.status)
}

const number = (value: number) => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 }).format(value)
const money = (fen: number) => `¥${(fen / 100).toFixed(2)}`
const points = (milli: number) => `${number(milli / 1000)} 积分`
const orderAmount = (order: DisplayOrder) => order.channel === 'wallet'
  ? (order.amount_milli == null ? '积分余额' : points(order.amount_milli))
  : money(order.amount_fen)
const dateTime = (value: string) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
const productName = (product: BillingOrder['product']) => ({
  personal_credits: '个人积分充值', reviewer_month: '个人审查员月度会员', enterprise_credits: '企业积分充值',
  enterprise_create: '创建企业并购买席位', enterprise_renew: '企业席位续费',
}[product] || product)
const orderStatus = (order: DisplayOrder) => {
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
  } catch (error) {
    if (request === enterpriseOrderGeneration && current === generation && id === selectedEnterpriseId.value
      && account === currentUserId.value && token === getToken()) {
      if (billingErrorCode(error) === 403) enterpriseOrders.value = []
      enterpriseOrderError.value = '企业订单加载失败，请检查企业权限后重试。'
    }
  } finally {
    if (request === enterpriseOrderGeneration && current === generation) loadingEnterpriseOrders.value = false
  }
}
function refreshEnterpriseOrders() {
  if (selectedEnterpriseId.value) void loadEnterpriseOrders(selectedEnterpriseId.value)
}
async function load() {
  const current = generation, request = ++pageGeneration
  const account = currentUserId.value, token = getToken()
  if (!account) return
  const orderListRequest = ++ordersGeneration
  const isCurrent = () => request === pageGeneration && current === generation
    && account === currentUserId.value && token === getToken()
  loading.value = true; loadingOrders.value = false; pageError.value = ''; orderError.value = ''
  try {
    const [priceData, walletData, entitlementData, companyData, orderData] = await Promise.all([
      getBillingPricing(), getBillingWallet(), getBillingEntitlement(), listMyEnterprises(), getBillingOrders(),
    ])
    if (!isCurrent()) return
    pricing.value = priceData; wallet.value = walletData; entitlement.value = entitlementData
    enterprises.value = companyData
    if (orderListRequest === ordersGeneration) orders.value = orderData
    const requestedId = Number(route.query.enterprise_id)
    const nextEnterpriseId = managedEnterprises.value.some(item => item.id === selectedEnterpriseId.value)
      ? selectedEnterpriseId.value
      : managedEnterprises.value.some(item => item.id === requestedId)
        ? requestedId : managedEnterprises.value[0]?.id ?? null
    if (selectedEnterpriseId.value !== nextEnterpriseId) selectedEnterpriseId.value = nextEnterpriseId
  } catch {
    if (isCurrent()) pageError.value = '计费信息加载失败，请检查网络后重试。'
  } finally { if (isCurrent()) loading.value = false }
}
function billingErrorCode(error: unknown): unknown {
  type ErrorBody = { code?: unknown; detail?: { code?: unknown } }
  const failure = error as (ErrorBody & { response?: { data?: ErrorBody; status?: number } }) | null
  const body = failure?.response?.data ?? failure
  const code = body?.detail?.code ?? body?.code ?? failure?.response?.status
  return typeof code === 'number' && code >= 10_000 ? Math.floor(code / 100) : code
}

function capturePaymentScope() {
  const current = generation, dialog = checkoutGeneration, account = currentUserId.value, token = getToken()
  return {
    token,
    isCurrent: () => current === generation && dialog === checkoutGeneration
      && account === currentUserId.value && token === getToken(),
  }
}

function resetWalletQuote() {
  walletQuoteGeneration++
  walletQuote.value = null
  walletQuoting.value = false
  walletError.value = ''
}

async function loadWalletQuote() {
  const input = checkoutWalletSubscription.value
  if (!input || paymentChannel.value !== 'wallet') return
  const scope = capturePaymentScope()
  const request = ++walletQuoteGeneration
  const isCurrent = () => scope.isCurrent() && request === walletQuoteGeneration && paymentChannel.value === 'wallet'
  walletQuote.value = null
  walletError.value = ''
  walletQuoting.value = true
  try {
    const quote = await quoteWalletSubscription(input, scope.token)
    if (!isCurrent()) return
    if (!quote?.pricing_version || quote.product !== input.product || quote.quantity !== input.quantity
      || (quote.enterprise_id ?? null) !== (input.enterprise_id ?? null)
      || (quote.enterprise_name ?? null) !== (input.enterprise_name ?? null)
      || !Number.isSafeInteger(quote.amount_milli) || quote.amount_milli <= 0
      || !Number.isSafeInteger(quote.available_milli)) {
      walletError.value = '积分报价无法确认，请重新报价。'
      return
    }
    walletQuote.value = quote
  } catch (error) {
    if (!isCurrent()) return
    walletError.value = billingErrorCode(error) === 403
      ? '当前账户无权使用此积分余额。' : '积分报价获取失败，请重新报价。'
  } finally {
    if (isCurrent()) walletQuoting.value = false
  }
}

async function confirmWalletCheckout() {
  const input = checkoutWalletSubscription.value, quote = walletQuote.value
  if (!input || !quote || paymentChannel.value !== 'wallet' || !canConfirmCheckout.value) return
  const scope = capturePaymentScope()
  const request = ++orderGeneration
  const isCurrent = () => scope.isCurrent() && request === orderGeneration
  const current = generation
  const fingerprint = { ...input, channel: 'wallet' }
  creating.value = true
  walletError.value = ''
  try {
    const receipt = await buyWalletSubscription({
      ...input,
      client_request_id: requestIdFor(fingerprint),
      expected_pricing_version: quote.pricing_version,
      expected_amount_milli: quote.amount_milli,
    }, scope.token)
    if (!isCurrent()) return
    clearRequestId(fingerprint)
    await setActiveOrder(receipt, request)
    if (!isCurrent()) return
    paymentDialog.value = { kind: 'order', orderNo: receipt.order_no, enterpriseId: receipt.enterprise_id ?? null, loaded: true }
    creating.value = false
    if (input.product === 'enterprise_create') {
      await load()
      return
    }
    void loadOrders(current)
    if (input.enterprise_id) {
      const nextWallet = await getEnterpriseBillingWallet(input.enterprise_id).catch(() => null)
      if (!isCurrent() || selectedEnterpriseId.value !== input.enterprise_id) return
      if (nextWallet) enterpriseWallet.value = nextWallet
      await loadEnterpriseOrders(input.enterprise_id, current)
    } else {
      const [nextWallet, nextEntitlement] = await Promise.all([
        getBillingWallet().catch(() => null), getBillingEntitlement().catch(() => null),
      ])
      if (!isCurrent()) return
      if (nextWallet) wallet.value = nextWallet
      if (nextEntitlement) entitlement.value = nextEntitlement
    }
  } catch (error) {
    if (!isCurrent()) return
    const code = billingErrorCode(error)
    if (code === 'PRICING_CHANGED' || code === 'INSUFFICIENT_BALANCE') {
      await loadWalletQuote()
      if (!isCurrent() || !walletQuote.value) return
      walletError.value = code === 'PRICING_CHANGED'
        ? '积分报价已更新，请核对后再次确认。' : '积分余额不足，请核对可用余额。'
    } else if (code === 403) {
      walletQuote.value = null
      walletError.value = '当前账户无权使用此积分余额。'
    } else {
      walletError.value = '扣款结果暂未确认。可刷新订单查看结果，再试会复用同一请求。'
      void loadOrders(current)
    }
  } finally {
    if (isCurrent()) creating.value = false
  }
}

function openAutoRenewal() {
  if (creating.value) return
  const enterpriseId = purchaseScope.value === 'enterprise' ? selectedEnterprise.value?.id : null
  if (enterpriseId === undefined) return
  resetCheckout()
  orderError.value = ''
  paymentDialog.value = { kind: 'renewal', enterpriseId }
  void loadAutoRenewal()
}

async function loadAutoRenewal() {
  const dialog = renewalDialog.value
  if (!dialog || loadingRenewal.value) return
  const scope = capturePaymentScope()
  loadingRenewal.value = true
  renewalError.value = ''
  try {
    const settings = await getWalletAutoRenewal(dialog.enterpriseId, scope.token)
    if (!scope.isCurrent()) return
    renewalSettings.value = settings
    renewalEnabled.value = settings.enabled
    renewalQuantity.value = dialog.enterpriseId ? settings.quantity ?? (validQuantity.value ? quantity.value : 1) : 1
    renewalLimit.value = settings.max_amount_milli == null ? '' : String(settings.max_amount_milli / 1000)
  } catch (error) {
    if (scope.isCurrent()) renewalError.value = billingErrorCode(error) === 403
      ? '当前账户无权管理此续费设置。' : '续费授权读取失败，请重试。'
  } finally {
    if (scope.isCurrent()) loadingRenewal.value = false
  }
}

async function saveAutoRenewal() {
  const dialog = renewalDialog.value, cap = renewalMaxMilli.value
  if (!dialog || !canSaveRenewal.value) return
  const target = dialog.enterpriseId ? { enterprise_id: dialog.enterpriseId } : {}
  const input: WalletAutoRenewalUpdate = renewalEnabled.value && cap !== null
    ? { ...target, enabled: true, quantity: renewalQuantity.value, max_amount_milli: cap }
    : { ...target, enabled: false }
  const scope = capturePaymentScope()
  savingRenewal.value = true
  renewalError.value = ''
  try {
    const settings = await updateWalletAutoRenewal(input, scope.token)
    if (!scope.isCurrent()) return
    renewalSettings.value = settings
    renewalSaved.value = true
  } catch (error) {
    if (scope.isCurrent()) renewalError.value = billingErrorCode(error) === 403
      ? '当前账户无权修改此续费设置。' : '续费设置尚未确认，请重试。'
  } finally {
    if (scope.isCurrent()) savingRenewal.value = false
  }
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
      if (billingErrorCode(error) === 'PRICING_CHANGED') {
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
  resetWalletQuote()
  renewalSettings.value = null
  loadingRenewal.value = false
  savingRenewal.value = false
  renewalSaved.value = false
  renewalError.value = ''
}

function closePaymentDialog() {
  resetCheckout()
  paymentDialog.value = null
}

function openCheckout(intent: CheckoutIntent) {
  if (!pricing.value || creating.value || (!onlinePaymentOptions.value.length && !walletSubscriptionFor(intent))) return
  resetCheckout()
  orderGeneration++
  orderLoading.value = false
  refundReason.value = ''
  checkoutPricingVersion.value = pricing.value.pricing_version
  paymentChannel.value = onlinePaymentOptions.value[0]?.value ?? 'wallet'
  orderError.value = ''
  paymentDialog.value = { kind: 'checkout', intent }
}

async function confirmCheckout() {
  if (paymentChannel.value === 'wallet') {
    await confirmWalletCheckout()
    return
  }
  const channel = paymentChannel.value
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
      || checkoutIntent.value !== intent || paymentChannel.value !== channel) return
    const latestAmount = amountForPricing(intent, latest)
    pricing.value = latest
    if (!latest.sales_enabled || !latest.channels[channel]) {
      checkoutPricingVersion.value = latest.pricing_version
      orderError.value = '当前支付渠道已不可用，请重新选择后再确认。'
      return
    }
    if (latest.pricing_version !== previewVersion || latestAmount !== previewAmount) {
      checkoutPricingVersion.value = latest.pricing_version
      orderError.value = '价格已更新，已刷新金额，请核对后再次确认。'
      return
    }
    void createOrder({ ...intent, channel,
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
async function setActiveOrder(order: DisplayOrder, orderRequest: number) {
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
  if (order.status === 'paid' || order.status === 'refunded') {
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
  if (old.channel === 'wallet') {
    await selectOrder(old)
    await load()
    return
  }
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
  } catch (error) {
    if (current === generation && orderRequest === orderGeneration) {
      orderError.value = billingErrorCode(error) === 409
        ? '该订单当前不符合退款条件，请检查权益是否已使用或被预占。'
        : '退款申请未确认，请刷新订单状态。'
    }
  }
  finally { if (current === generation && orderRequest === orderGeneration) orderLoading.value = false }
}
async function copyPaymentCode() {
  const value = shownOrder.value?.payment_code_url
  if (!value) return
  try { await navigator.clipboard.writeText(value); orderError.value = '支付链接已复制。' }
  catch { orderError.value = '无法访问剪贴板，请使用页面中的支付链接。' }
}
watch([checkoutWalletSubscription, paymentChannel], ([input, channel]) => {
  resetWalletQuote()
  if (input && channel === 'wallet') void loadWalletQuote()
})
watch(purchaseScope, () => {
  if (paymentDialog.value?.kind === 'checkout' || renewalDialog.value) {
    orderGeneration++
    creating.value = false
    closePaymentDialog()
  }
}, { flush: 'sync' })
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
onBeforeUnmount(() => { generation++; orderGeneration++; enterpriseOrderGeneration++; resetCheckout() })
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
.summary-card strong { display: block; margin: 8px 0; font-size: 24px; font-variant-numeric: tabular-nums; }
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

.checkout-summary, .order-meta {
  display: grid;
  gap: 10px;
  margin: 0;
  padding: 16px;
  font-size: 14px;
  background: var(--surface-3);
  border-radius: 16px;
}
.checkout-summary > div, .order-meta > div { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 12px; }
dt { color: var(--el-text-color-secondary); }
dd { margin: 0; text-align: end; overflow-wrap: anywhere; color: var(--el-text-color-primary); }
.checkout-total { margin-top: 4px; padding-top: 12px; border-top: 1px solid var(--surface-border); align-items: baseline; }
.checkout-total dd { font-size: 26px; line-height: 1.2; font-weight: 650; font-variant-numeric: tabular-nums; }
.payment-options { display: grid; gap: 8px; margin-top: 16px; }
.renewal-settings { justify-self: start; }
.renewal-panel, .wallet-feedback { display: grid; gap: 10px; }
.renewal-panel p, .wallet-feedback p { margin: 0; }
.wallet-feedback { margin-top: 12px; }
.wallet-feedback button, .renewal-panel button { justify-self: start; }
.payment-choice {
  min-height: 48px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border: 1px solid var(--surface-border);
  border-radius: 14px;
  font-size: 14px;
  font-weight: 550;
  cursor: pointer;
  transition: background-color 160ms ease, border-color 160ms ease;
}
.payment-choice.is-selected { border-color: var(--el-color-primary-light-5); background: var(--el-color-primary-light-9); }
.payment-choice input { width: 16px; height: 16px; margin: 0; accent-color: var(--el-color-primary); }
.payment-choice:has(input:disabled) { cursor: not-allowed; }
@media (hover: hover) {
  .payment-choice:not(.is-selected):hover { background: var(--surface-3); }
}

.checkout-actions { justify-content: flex-end; gap: 8px; }
.checkout-actions button { min-height: 42px; padding-inline: 15px; border-radius: 12px; }
.order-actions { justify-content: flex-start; flex-wrap: wrap; }
.order-actions a { color: var(--el-color-primary); }
.order-resume, .orders-panel { margin-top: 16px; }
.order-resume .muted, .order-resume p { margin: 0; }
.order-resume p { margin-top: 4px; }
.qr-area { display: grid; justify-items: center; gap: 8px; margin: 16px 0; }
.qr-area img { box-sizing: border-box; width: 200px; max-width: 100%; height: auto; padding: 10px; background: white; border: 1px solid var(--surface-border); border-radius: 16px; image-rendering: pixelated; }
.qr-area .muted { margin: 0; }
.refund-form { margin-top: 18px; padding-top: 12px; border-top: 1px solid var(--surface-border); }
.refund-status { margin-top: 15px; padding: 12px; background: var(--surface-3); border-radius: var(--r-md); }
.refund-status p { color: var(--el-text-color-secondary); font-size: 13px; }

.table-wrap { overflow-x: auto; margin-top: 12px; }
table { width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; }
th, td { padding: 10px 12px; border-bottom: 1px solid var(--surface-border); white-space: nowrap; }
th { color: var(--el-text-color-secondary); }

:global(.billing-payment-overlay.el-overlay) {
  --payment-enter-offset: 8px;
  background-color: rgb(20 24 35 / 36%);
  backdrop-filter: blur(4px);
}

:global(.billing-payment-dialog.el-dialog) {
  display: flex;
  flex-direction: column;
  max-width: calc(100% - 32px);
  max-height: calc(100vh - 32px);
  max-height: calc(100dvh - 32px);
  padding: 0;
  border: 1px solid var(--surface-border);
  border-radius: 24px;
  box-shadow: 0 18px 72px rgb(14 16 30 / 18%);
  overflow: hidden;
}

:global(.billing-payment-dialog .el-dialog__header) { flex: none; padding: 21px 24px 12px; }
:global(.billing-payment-dialog .el-dialog__title) { font-size: 18px; font-weight: 650; }
:global(.billing-payment-dialog .el-dialog__headerbtn) { top: 9px; right: 10px; width: 42px; height: 42px; }
:global(.billing-payment-dialog .el-dialog__body) {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  padding: 6px 24px 18px;
}
:global(.billing-payment-dialog .el-dialog__footer) {
  flex: none;
  padding: 12px 24px 16px;
  border-top: 1px solid var(--surface-border);
}

@media (prefers-reduced-motion: no-preference) {
  :global(.billing-payment-fade-enter-active), :global(.billing-payment-fade-leave-active) {
    transition: opacity 180ms ease;
  }
  :global(.billing-payment-fade-enter-active .billing-payment-dialog),
  :global(.billing-payment-fade-leave-active .billing-payment-dialog) {
    transition: transform 180ms cubic-bezier(.2, .75, .3, 1);
  }
  :global(.billing-payment-fade-enter-from), :global(.billing-payment-fade-leave-to) { opacity: 0; }
  :global(.billing-payment-fade-enter-from .billing-payment-dialog),
  :global(.billing-payment-fade-leave-to .billing-payment-dialog) {
    transform: translateY(var(--payment-enter-offset));
  }
}
@media (prefers-reduced-motion: reduce) {
  .payment-choice { transition: none; }
}

@media (max-width: 680px) {
  .billing-page { padding: 16px; }
  .summary-grid { grid-template-columns: 1fr; }
  .purchase, .order-resume, .orders-panel { padding: 14px; }
  .tabs { flex-wrap: wrap; }
  .checkout-actions button { flex: 1; }

  :global(.billing-payment-overlay.el-overlay) { --payment-enter-offset: 14px; }
  :global(.billing-payment-dialog.el-dialog) {
    position: fixed;
    inset-inline: 0;
    bottom: 0;
    width: 100% !important;
    max-width: 100% !important;
    max-height: calc(100vh - 12px);
    max-height: calc(100dvh - max(12px, env(safe-area-inset-top)));
    margin: 0;
    border-radius: 24px 24px 0 0;
  }

  :global(.billing-payment-dialog .el-dialog__header),
  :global(.billing-payment-dialog .el-dialog__body),
  :global(.billing-payment-dialog .el-dialog__footer) { padding-inline: 16px; }
  :global(.billing-payment-dialog .el-dialog__footer) { padding-bottom: calc(16px + env(safe-area-inset-bottom)); }
}
</style>
