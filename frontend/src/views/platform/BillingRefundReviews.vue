<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElButton } from 'element-plus'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import BillingReviewQueue from '@/components/usage/BillingReviewQueue.vue'
import { useUserStore } from '@/stores/user'
import { getToken } from '@/utils/token'
import { decideBillingRefund, listBillingRefundReviews, type BillingRefund } from '@/api/billing'

type Decision = 'approve' | 'reject'

const user = useUserStore()
const userId = computed(() => Number(user.profile?.id || 0))
const queue = ref<InstanceType<typeof BillingReviewQueue> | null>(null)
const rows = ref<BillingRefund[]>([])
const selected = ref<BillingRefund | null>(null)
const reason = ref('')
const pendingDecision = ref<Decision | null>(null)
const confirmationText = ref<HTMLElement | null>(null)
const reasonField = ref<HTMLTextAreaElement | null>(null)
const loading = ref(false)
const busy = ref(false)
const denied = ref(false)
const error = ref('')
const message = ref('')
const nextBeforeId = ref<number | null>(null)
let scope = 0
let listRequest = 0
let restoreFocusOnClose = false

function current(sequence: number, account: number, token: string | null): boolean {
  return sequence === scope && account === userId.value && token === getToken()
}
function clearSelection(): void {
  selected.value = null
  reason.value = ''
  pendingDecision.value = null
}
function closeDetail(open: boolean): void {
  if (open || busy.value || !selected.value) return
  clearSelection()
  error.value = ''
}
function afterDetailClose(): void {
  if (!restoreFocusOnClose || selected.value) return
  restoreFocusOnClose = false
  queue.value?.focusQueue()
}
function clear(): void {
  restoreFocusOnClose = false
  rows.value = []; clearSelection(); loading.value = false
  busy.value = false; denied.value = false; error.value = ''; message.value = ''; nextBeforeId.value = null
}
function fail(cause: unknown, fallback: string): void {
  const code = cause && typeof cause === 'object' && 'code' in cause ? Number(cause.code) : 0
  if (code === 403 || (code >= 40300 && code < 40400)) {
    restoreFocusOnClose ||= Boolean(selected.value)
    rows.value = []; clearSelection(); denied.value = true; nextBeforeId.value = null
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
    if (!more) clearSelection()
  } catch (cause) {
    if (current(sequence, account, token) && request === listRequest) fail(cause, '待审核列表加载失败，请重试。')
  } finally { if (current(sequence, account, token) && request === listRequest) loading.value = false }
}
function select(row: BillingRefund): void {
  restoreFocusOnClose = false
  selected.value = row; reason.value = ''; error.value = ''; message.value = ''
}
async function prepareDecision(decision: Decision): Promise<void> {
  const row = selected.value
  if (!row || !reason.value.trim() || loading.value || busy.value) return
  if (row.channel !== 'wallet') return decide(decision)
  pendingDecision.value = decision
  error.value = ''
  await nextTick()
  if (selected.value === row && pendingDecision.value === decision) confirmationText.value?.focus()
}
async function reviewAgain(): Promise<void> {
  if (busy.value) return
  pendingDecision.value = null
  await nextTick()
  reasonField.value?.focus()
}
async function decide(decision: Decision): Promise<void> {
  const row = selected.value, note = reason.value.trim(), sequence = scope, account = userId.value, token = getToken()
  if (!row || !note || !account || !token || loading.value || busy.value) return
  const wallet = row.channel === 'wallet'
  if (wallet && pendingDecision.value !== decision) return
  busy.value = true; error.value = ''; message.value = ''
  try {
    const result = wallet ? await decideBillingRefund(row.refund_no, decision, note, token, true)
      : await decideBillingRefund(row.refund_no, decision, note, token)
    if (!current(sequence, account, token)) return
    // 审核成功后来源按钮会被移除，关窗时将焦点交回队列。
    restoreFocusOnClose = true
    rows.value = rows.value.filter(item => item.refund_no !== row.refund_no)
    clearSelection()
    await load()
    if (current(sequence, account, token) && !denied.value) {
      message.value = decision === 'reject' ? '退款已拒绝。'
        : result?.channel === 'wallet' && result.status === 'succeeded' ? '退款已批准，积分已退回原钱包。'
        : '审核已批准。'
    }
  } catch (cause) {
    if (current(sequence, account, token)) {
      pendingDecision.value = null
      fail(cause, '审核未完成，请刷新并核对当前状态。')
    }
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
watch([userId, () => user.token], () => { ++scope; ++listRequest; clear(); if (userId.value && user.token) void load() }, { flush: 'sync' })
onBeforeUnmount(() => { ++scope; ++listRequest })
</script>

<template>
  <BillingReviewQueue
    ref="queue" title="退款待审核" empty="暂无待审核退款。" :has-items="rows.length > 0"
    :loading="loading" :busy="busy" :message="message" :error="selected ? '' : error" @refresh="load()"
  >
    <div v-if="!denied && rows.length" class="review-layout">
      <section aria-label="待审核退款">
        <button v-for="row in rows" :key="row.refund_no" type="button" class="review-row"
                :data-refund="row.refund_no" :disabled="loading || busy"
                aria-haspopup="dialog" @click="select(row)">
          <span>{{ product(row.product) }} · {{ refundAmount(row) }}</span><small>{{ row.refund_no }}<template v-if="row.status === 'approved'"> · 旧单重新审核</template></small>
        </button>
        <button v-if="nextBeforeId !== null" type="button" data-action="more" :disabled="loading || busy" @click="load(true)">加载更多</button>
      </section>
    </div>
    <PrismOptionsDialog :model-value="Boolean(selected)" :title="pendingDecision ? '积分退款审核' : '退款详情'" :busy="busy"
                        @update:model-value="closeDetail" @closed="afterDetailClose">
      <div v-if="selected" class="refund-review-detail">
        <p v-if="error" class="detail-error" role="alert">{{ error }}</p>
        <p v-if="pendingDecision" ref="confirmationText" tabindex="-1" class="confirmation-text">
          {{ pendingDecision === 'approve' ? `将 ${refundAmount(selected)} 退回原付款钱包？` : '驳回该积分退款申请？' }}
        </p>
        <template v-else>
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
          <textarea id="refund-review-reason" ref="reasonField" v-model.trim="reason" maxlength="500" rows="3" :disabled="loading || busy" />
        </template>
      </div>
      <template v-if="selected" #footer>
        <template v-if="pendingDecision">
          <ElButton :disabled="busy" @click="reviewAgain">返回</ElButton>
          <ElButton type="primary" data-action="confirm-decision" :disabled="busy" @click="decide(pendingDecision)">
            {{ pendingDecision === 'approve' ? '确认退回' : '确认驳回' }}
          </ElButton>
        </template>
        <template v-else>
          <ElButton data-action="close-detail" :disabled="busy" @click="closeDetail(false)">取消</ElButton>
          <ElButton :disabled="loading || busy || !reason" @click="prepareDecision('reject')">拒绝</ElButton>
          <ElButton type="primary" data-action="approve" :disabled="loading || busy || !reason" @click="prepareDecision('approve')">
            {{ selected.channel === 'wallet' ? '批准并退回积分' : '批准并冻结权益' }}
          </ElButton>
        </template>
      </template>
    </PrismOptionsDialog>
  </BillingReviewQueue>
</template>

<style scoped>
.refund-review-detail dl {
  display: grid;
  grid-template-columns: minmax(75px, auto) minmax(0, 1fr);
  gap: 10px 14px;
  margin: 0 0 18px;
}
.refund-review-detail dt { color: var(--el-text-color-secondary); }
.refund-review-detail dd { margin: 0; }
.refund-review-detail textarea {
  display: block;
  box-sizing: border-box;
  width: 100%;
  margin-top: 6px;
  padding: 8px 10px;
  resize: vertical;
  border: 1px solid var(--el-border-color);
  border-radius: var(--r-md, 8px);
  background: var(--el-bg-color);
  color: inherit;
  font: inherit;
}
.refund-review-detail textarea:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
.confirmation-text { margin: 0; line-height: 1.6; }
.detail-error { margin: 0 0 12px; color: var(--el-color-danger); }
</style>
