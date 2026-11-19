<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import BillingReviewQueue from '@/components/usage/BillingReviewQueue.vue'
import { useUserStore } from '@/stores/user'
import { getToken } from '@/utils/token'
import { decideBillingReservationReconciliation, getBillingC4Review, listBillingC4Reviews,
  type BillingC4Review } from '@/api/billing'

const user = useUserStore()
const userId = computed(() => Number(user.profile?.id || 0))
const rows = ref<BillingC4Review[]>([])
const selected = ref<BillingC4Review | null>(null)
const note = ref('')
const loading = ref(false)
const busy = ref(false)
const denied = ref(false)
const error = ref('')
const message = ref('')
const offset = ref(0)
const hasMore = ref(false)
const PAGE_SIZE = 50
let scope = 0
let requestId = 0

function current(sequence: number, account: number, token: string | null): boolean {
  return sequence === scope && account === userId.value && token === getToken()
}
function isForbidden(cause: unknown): boolean {
  const code = cause && typeof cause === 'object' && 'code' in cause ? Number(cause.code) : 0
  return code === 403 || (code >= 40300 && code < 40400)
}
function clear(): void {
  rows.value = []; selected.value = null; note.value = ''; offset.value = 0; hasMore.value = false
  loading.value = false; busy.value = false; denied.value = false; error.value = ''; message.value = ''
}
function fail(cause: unknown, fallback: string): void {
  if (isForbidden(cause)) {
    rows.value = []; selected.value = null; note.value = ''; denied.value = true; hasMore.value = false
    offset.value = 0; message.value = ''
    error.value = '当前账号尚无复核权限，请联系平台最高管理员。'
  } else error.value = fallback
}
async function load(pageOffset = offset.value): Promise<void> {
  const sequence = scope, account = userId.value, token = getToken()
  if (!account || !token) return
  const request = ++requestId
  const isCurrent = () => current(sequence, account, token) && request === requestId
  loading.value = true; error.value = ''; denied.value = false
  try {
    const page = await listBillingC4Reviews(PAGE_SIZE + 1, pageOffset, token)
    if (!isCurrent()) return
    rows.value = page.items.slice(0, PAGE_SIZE)
    hasMore.value = page.items.length > PAGE_SIZE
    offset.value = pageOffset
    selected.value = null; note.value = ''
  } catch (cause) {
    if (isCurrent()) fail(cause, '待复核列表加载失败，请重试。')
  } finally { if (isCurrent()) loading.value = false }
}
async function open(id: number): Promise<void> {
  const sequence = scope, account = userId.value, token = getToken()
  if (!account || !token || loading.value || busy.value) return
  const request = ++requestId
  const isCurrent = () => current(sequence, account, token) && request === requestId
  selected.value = null; note.value = ''; error.value = ''; message.value = ''; loading.value = true
  try {
    const result = await getBillingC4Review(id, token)
    if (isCurrent()) selected.value = result
  } catch (cause) {
    if (isCurrent()) fail(cause, '该提案已处理或无法读取，请刷新列表。')
  } finally { if (isCurrent()) loading.value = false }
}
async function decide(decision: 'approve' | 'reject'): Promise<void> {
  const row = selected.value, reason = note.value.trim(), account = userId.value, token = getToken()
  if (!row || !reason || !account || !token || loading.value || busy.value || row.proposal.actor_id === account) return
  if (decision === 'approve' && !window.confirm('批准后将按提案执行账本变更，确定继续吗？')) return
  const sequence = scope
  busy.value = true; error.value = ''; message.value = ''
  try {
    await decideBillingReservationReconciliation(row.reservation.id, {
      expected_proposal_id: row.proposal.id, decision, note: reason,
    }, token)
    if (!current(sequence, account, token)) return
    rows.value = rows.value.filter(item => item.reservation.id !== row.reservation.id)
    selected.value = null; note.value = ''
    message.value = decision === 'approve' ? '复核已批准。' : '提案已拒绝。'
    await load()
  } catch (cause) {
    if (!current(sequence, account, token)) return
    const code = cause && typeof cause === 'object' && 'code' in cause ? Number(cause.code) : 0
    if (code === 409 || (code >= 40900 && code < 41000)) {
      selected.value = null
      note.value = ''
      await load()
      if (current(sequence, account, token) && !denied.value && !error.value) {
        error.value = '复核未完成。请重新打开当前提案并重新核对证据。'
      }
    } else fail(cause, '复核未完成，请刷新并核对当前状态。')
  } finally { if (current(sequence, account, token)) busy.value = false }
}
function refresh(): void {
  if (!loading.value && !busy.value) void load()
}
function page(step: -1 | 1): void {
  if (!loading.value && !busy.value) void load(Math.max(0, offset.value + step * PAGE_SIZE))
}
onMounted(() => { void load() })
watch([userId, () => user.token], () => {
  const sequence = ++scope
  clear()
  void nextTick(() => {
    if (sequence === scope && userId.value && user.token && getToken() === user.token) void load()
  })
}, { flush: 'sync' })
onBeforeUnmount(() => { ++scope })
</script>

<template>
  <BillingReviewQueue
    title="账本待复核" empty="暂无待复核提案。" :has-items="rows.length > 0"
    :loading="loading" :busy="busy" :message="message" :error="error" @refresh="refresh"
  >
    <div v-if="!denied && (rows.length || offset)" class="review-layout" :class="{ 'has-detail': selected }">
      <section aria-label="待复核提案">
        <button v-for="row in rows" :key="row.reservation.id" type="button" class="review-row"
                :data-review="row.reservation.id" :disabled="loading || busy"
                :aria-pressed="selected?.reservation.id === row.reservation.id" @click="open(row.reservation.id)">
          #{{ row.reservation.id }} · {{ row.reservation.model_name }}
        </button>
        <div class="actions">
          <button v-if="offset" type="button" :disabled="loading || busy" @click="page(-1)">上一页</button>
          <button v-if="hasMore" type="button" :disabled="loading || busy" @click="page(1)">下一页</button>
        </div>
      </section>
      <section v-if="selected" aria-label="提案详情">
        <h2>提案 #{{ selected.reservation.id }}</h2>
        <dl>
          <dt>处理</dt><dd>{{ selected.proposal.resolution === 'settle' ? '按原快照结算' : '证明未发送，释放预占' }}</dd>
          <dt>提案人</dt><dd>#{{ selected.proposal.actor_id }}</dd>
          <dt>预占积分</dt><dd>{{ (selected.reservation.requested_milli / 1000).toLocaleString('zh-CN') }}</dd>
          <dt>拟结算积分</dt><dd>{{ selected.proposal.actual_milli === null ? '—' : (selected.proposal.actual_milli / 1000).toLocaleString('zh-CN') }}</dd>
          <dt>供应商请求 ID</dt><dd>{{ selected.proposal.provider_request_id || '—' }}</dd>
          <dt v-if="selected.reservation.billable_kind === 'model'">Token</dt>
          <dd v-if="selected.reservation.billable_kind === 'model'">输入 {{ selected.proposal.input_tokens ?? '—' }} · 输出 {{ selected.proposal.output_tokens ?? '—' }}</dd>
          <dt v-else>成功次数</dt><dd v-if="selected.reservation.billable_kind !== 'model'">{{ selected.proposal.tool_successful_calls ?? '—' }}</dd>
          <template v-if="selected.proposal.model_search_calls_evidence != null && selected.proposal.model_fetch_calls_evidence != null">
            <dt>外部证据计数</dt><dd>管理员提交：Search {{ selected.proposal.model_search_calls_evidence }} · Fetch {{ selected.proposal.model_fetch_calls_evidence }}</dd>
          </template>
          <dt>证据引用</dt><dd>{{ selected.proposal.evidence_reference || '—' }}</dd>
          <dt>证据摘要</dt><dd class="hash">{{ selected.proposal.evidence_sha256 || '—' }}</dd>
          <dt>提案说明</dt><dd>{{ selected.proposal.note }}</dd>
        </dl>
        <p>请独立核验管理员提交的外部证据后决定；系统不会自动验证证据真实性。</p>
        <p v-if="selected.proposal.actor_id === userId" role="status">不能复核自己的提案。</p>
        <template v-else>
          <label for="c4-review-note">复核说明</label>
          <textarea id="c4-review-note" v-model="note" maxlength="500" rows="3" :disabled="loading || busy" />
          <div class="actions">
            <button type="button" :disabled="loading || busy || !note.trim()" @click="decide('reject')">拒绝</button>
            <button type="button" data-action="approve" :disabled="loading || busy || !note.trim()" @click="decide('approve')">批准并执行</button>
          </div>
        </template>
      </section>
    </div>
  </BillingReviewQueue>
</template>
