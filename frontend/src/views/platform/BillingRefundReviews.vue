<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import BillingReviewQueue from '@/components/usage/BillingReviewQueue.vue'
import { useUserStore } from '@/stores/user'
import { getToken } from '@/utils/token'
import { decideBillingRefund, listBillingRefundReviews, type BillingRefund } from '@/api/billing'

const user = useUserStore()
const userId = computed(() => Number(user.profile?.id || 0))
const rows = ref<BillingRefund[]>([])
const selected = ref<BillingRefund | null>(null)
const reason = ref('')
const loading = ref(false)
const busy = ref(false)
const denied = ref(false)
const error = ref('')
const message = ref('')
const nextBeforeId = ref<number | null>(null)
let scope = 0
let listRequest = 0

function current(sequence: number, account: number, token: string | null): boolean {
  return sequence === scope && account === userId.value && token === getToken()
}
function clear(): void {
  rows.value = []; selected.value = null; reason.value = ''; loading.value = false
  busy.value = false; denied.value = false; error.value = ''; message.value = ''; nextBeforeId.value = null
}
function fail(cause: unknown, fallback: string): void {
  const code = cause && typeof cause === 'object' && 'code' in cause ? Number(cause.code) : 0
  if (code === 403 || (code >= 40300 && code < 40400)) {
    rows.value = []; selected.value = null; reason.value = ''; denied.value = true; nextBeforeId.value = null
    error.value = '当前账号无退款审核权限。'
    return
  }
  const response = cause as { detail?: unknown; response?: { status?: number; data?: { detail?: unknown } } } | undefined
  const detail = response?.response?.data?.detail ?? response?.detail
  const conflict = response?.response?.status === 409 || code === 409 || (code >= 40900 && code < 41000)
  error.value = conflict && typeof detail === 'string' && detail.length <= 160 ? detail : fallback
}
async function load(more = false): Promise<void> {
  const sequence = scope, request = ++listRequest, account = userId.value, token = getToken()
  const cursor = more ? nextBeforeId.value : null
  if (!account || !token || (more && cursor === null)) return
  loading.value = true; error.value = ''; denied.value = false
  try {
    const page = more && cursor !== null ? await listBillingRefundReviews(token, cursor) : await listBillingRefundReviews(token)
    if (!current(sequence, account, token) || request !== listRequest) return
    rows.value = more ? [...rows.value, ...page.items] : page.items
    nextBeforeId.value = page.next_before_id ?? null
    if (!more) { selected.value = null; reason.value = '' }
  } catch (cause) {
    if (current(sequence, account, token) && request === listRequest) fail(cause, '待审核列表加载失败，请重试。')
  } finally { if (current(sequence, account, token) && request === listRequest) loading.value = false }
}
function select(row: BillingRefund): void {
  selected.value = row; reason.value = ''; error.value = ''; message.value = ''
}
async function decide(decision: 'approve' | 'reject'): Promise<void> {
  const row = selected.value, note = reason.value.trim(), sequence = scope, account = userId.value, token = getToken()
  if (!row || !note || !account || !token || loading.value || busy.value) return
  busy.value = true; error.value = ''; message.value = ''
  try {
    const wallet = row.channel === 'wallet'
    if (wallet) {
      const confirmText = decision === 'approve' ? '确认退回' : '确认驳回'
      const question = decision === 'approve'
        ? `将 ${refundAmount(row)} 退回原付款钱包？`
        : '驳回该积分退款申请？'
      const confirmed = await ElMessageBox.confirm(question, '积分退款审核', {
        confirmButtonText: confirmText, cancelButtonText: '返回', type: 'warning',
      }).then(() => true, () => false)
      if (!confirmed || !current(sequence, account, token) || selected.value?.refund_no !== row.refund_no) return
    }
    const result = wallet ? await decideBillingRefund(row.refund_no, decision, note, token, true)
      : await decideBillingRefund(row.refund_no, decision, note, token)
    if (!current(sequence, account, token)) return
    rows.value = rows.value.filter(item => item.refund_no !== row.refund_no)
    selected.value = null
    reason.value = ''
    await load()
    if (current(sequence, account, token) && !denied.value) {
      message.value = decision === 'reject' ? '退款已拒绝。'
        : result?.channel === 'wallet' && result.status === 'succeeded' ? '退款已批准，积分已退回原钱包。'
        : '审核已批准。'
    }
  } catch (cause) {
    if (current(sequence, account, token)) fail(cause, '审核未完成，请刷新并核对当前状态。')
  } finally { if (current(sequence, account, token)) busy.value = false }
}
const credits = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
const refundAmount = (refund: BillingRefund) => refund.channel === 'wallet'
  ? (refund.amount_milli == null ? '—' : `${credits.format(refund.amount_milli / 1000)} 积分`)
  : `¥${(refund.amount_fen / 100).toFixed(2)}`
const products: Record<string, string> = { reviewer_month: '审查员会员', enterprise_create: '企业席位',
  enterprise_renew: '企业续费', personal_credits: '个人积分', enterprise_credits: '企业积分' }
const product = (value?: BillingRefund['product']) => products[value || ''] || '退款订单'

onMounted(() => { void load() })
watch([userId, () => user.token], () => { ++scope; ++listRequest; clear(); if (userId.value) void load() }, { flush: 'sync' })
onBeforeUnmount(() => { ++scope; ++listRequest })
</script>

<template>
  <BillingReviewQueue
    title="退款待审核" empty="暂无待审核退款。" :has-items="rows.length > 0"
    :loading="loading" :busy="busy" :message="message" :error="error" @refresh="load()"
  >
    <div v-if="!denied && rows.length" class="review-layout" :class="{ 'has-detail': selected }">
      <section aria-label="待审核退款">
        <button v-for="row in rows" :key="row.refund_no" type="button" class="review-row"
                :data-refund="row.refund_no" :disabled="loading || busy"
                :aria-pressed="selected?.refund_no === row.refund_no" @click="select(row)">
          <span>{{ product(row.product) }} · {{ refundAmount(row) }}</span><small>{{ row.refund_no }}<template v-if="row.status === 'approved'"> · 旧单重新审核</template></small>
        </button>
        <button v-if="nextBeforeId !== null" type="button" data-action="more" :disabled="loading || busy" @click="load(true)">加载更多</button>
      </section>
      <section v-if="selected" aria-label="退款详情">
        <h2>退款详情</h2>
        <p v-if="selected.status === 'approved'" role="status">旧单需重新独立审核，原冻结继续保留。</p>
        <dl>
          <dt>退款单号</dt><dd>{{ selected.refund_no }}</dd>
          <dt>原订单</dt><dd>{{ selected.order_no }}</dd>
          <dt>产品</dt><dd>{{ product(selected.product) }}</dd>
          <dt>{{ selected.channel === 'wallet' ? '应退积分' : '退款金额' }}</dt><dd>{{ refundAmount(selected) }}</dd>
          <dt>申请原因</dt><dd>{{ selected.reason }}</dd>
          <dt v-if="selected.review_note">处理记录</dt><dd v-if="selected.review_note">{{ selected.review_note }}</dd>
        </dl>
        <label for="refund-review-reason">审核说明</label>
        <textarea id="refund-review-reason" v-model.trim="reason" maxlength="500" rows="3" :disabled="loading || busy" />
        <div class="actions">
          <button type="button" :disabled="loading || busy || !reason" @click="decide('reject')">拒绝</button>
          <button type="button" data-action="approve" :disabled="loading || busy || !reason" @click="decide('approve')">
            {{ selected.channel === 'wallet' ? '批准并退回积分' : '批准并冻结权益' }}
          </button>
        </div>
      </section>
    </div>
  </BillingReviewQueue>
</template>
