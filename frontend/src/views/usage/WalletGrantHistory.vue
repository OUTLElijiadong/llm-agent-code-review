<template>
  <section class="grant-history" :aria-label="accountName" :aria-busy="state === 'loading'">
    <p class="account">{{ accountName }}</p>
    <table v-if="items.length" aria-label="赠送到账明细">
      <thead><tr><th scope="col">到账时间</th><th scope="col">积分</th></tr></thead>
      <tbody>
        <tr v-for="item in items" :key="item.id">
          <td><time :datetime="item.created_at">{{ formatServerTime(item.created_at, 'datetime') }}</time></td>
          <td>{{ formatPoints(item.amount_milli) }}</td>
        </tr>
      </tbody>
    </table>
    <p v-if="state === 'loading' && !items.length" class="account" role="status">正在加载到账记录…</p>
    <p v-else-if="state === 'ready' && !items.length" class="account" role="status">暂无赠送积分记录。</p>
    <p v-else-if="state === 'denied'" class="error" role="alert">当前账户无权查看到账记录。</p>
    <div v-else-if="state === 'failed'" class="page-action">
      <p class="error" role="alert">到账记录加载失败。</p>
      <button type="button" @click="load(cursor)">重试</button>
    </div>
    <button v-if="cursor && state !== 'failed'" class="older" type="button"
      :disabled="state === 'loading'" @click="load(cursor)">加载更早记录</button>
  </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { getWalletGrantHistory, type WalletGrantRecord } from '@/api/billingWallet'
import { billingErrorCode } from '@/utils/billingErrorCode'
import { formatServerTime } from '@/utils/serverTime'

const props = defineProps<{
  enterpriseId: number | null
  accountName: string
  scope: { token: string | null; isCurrent: () => boolean }
}>()

const items = ref<WalletGrantRecord[]>([])
const cursor = ref<string | null>(null)
const state = ref<'loading' | 'ready' | 'failed' | 'denied'>('loading')
let pending: AbortController | null = null
const wholeCredits = new Intl.NumberFormat('zh-CN')

function formatPoints(raw: string): string {
  const value = BigInt(raw)
  const fraction = (value % 1000n).toString().padStart(3, '0').replace(/0+$/, '')
  const whole = wholeCredits.format(value / 1000n)
  return fraction ? whole + '.' + fraction : whole
}

async function load(beforeId: string | null) {
  if (pending || !props.scope.isCurrent() || state.value === 'denied') return
  const request = new AbortController()
  pending = request
  state.value = 'loading'
  try {
    const page = await getWalletGrantHistory(props.enterpriseId, beforeId, props.scope.token, request.signal)
    if (pending !== request || !props.scope.isCurrent()) return
    items.value = beforeId === null ? page.items : [...items.value, ...page.items]
    cursor.value = page.next_before_id
    state.value = 'ready'
  } catch (error) {
    if (pending !== request || !props.scope.isCurrent()) return
    const code = billingErrorCode(error)
    if (code === 401 || code === 403 || code === 404) {
      items.value = []
      cursor.value = null
      state.value = 'denied'
    } else {
      state.value = 'failed'
    }
  } finally {
    if (pending === request) pending = null
  }
}

onMounted(() => { void load(null) })
onBeforeUnmount(() => {
  pending?.abort()
  pending = null
})
</script>

<style scoped>
.grant-history { display: grid; gap: 12px; }
.account, .error { margin: 0; }
.account, th { color: var(--el-text-color-secondary); }
.error { color: var(--el-color-danger); }
table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
th, td { text-align: start; padding: 9px 0; border-block-end: 1px solid var(--surface-border); }
th { font-weight: 500; }
th:last-child, td:last-child { text-align: end; padding-inline-start: 12px; overflow-wrap: anywhere; }
.older { justify-self: start; }
.page-action { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
</style>
