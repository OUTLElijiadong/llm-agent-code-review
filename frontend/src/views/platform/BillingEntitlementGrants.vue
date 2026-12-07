<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { getToken } from '@/utils/token'
import { useUserStore } from '@/stores/user'
import {
  listAdminEntitlementGrants,
  revokeAdminEntitlementGrant,
  type BillingAdminEntitlementGrant,
} from '@/api/billing'

const userStore = useUserStore()
const accountId = computed(() => Number(userStore.profile?.id || 0))
const grants = ref<BillingAdminEntitlementGrant[]>([])
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
let generation = 0

function current(scope: number, token: string | null): boolean {
  return scope === generation && accountId.value > 0 && token === getToken()
}
function messageFrom(cause: unknown, fallback: string): string {
  if (cause && typeof cause === 'object' && 'message' in cause && typeof cause.message === 'string') {
    return cause.message
  }
  return fallback
}
function clear(): void {
  grants.value = []
  error.value = ''
  notice.value = ''
  loading.value = false
  busy.value = false
}
async function loadGrants(): Promise<void> {
  const scope = generation, token = getToken()
  if (!token) return
  loading.value = true; error.value = ''
  try {
    const result = await listAdminEntitlementGrants(200, token)
    if (current(scope, token)) grants.value = result.items
  } catch (cause) {
    if (current(scope, token)) error.value = messageFrom(cause, '赠予记录加载失败。')
  } finally {
    if (current(scope, token)) loading.value = false
  }
}
async function revoke(row: BillingAdminEntitlementGrant): Promise<void> {
  const scope = generation, token = getToken()
  if (!token || busy.value || row.status !== 'active') return
  busy.value = true
  try {
    const result = await ElMessageBox.prompt('填写撤销原因', '撤销赠予权益', {
      inputPlaceholder: '撤销原因', inputValidator: (value) => Boolean(value?.trim()) || '必须填写原因',
      confirmButtonText: '撤销', cancelButtonText: '取消',
    })
    if (!current(scope, token)) return
    error.value = ''
    notice.value = ''
    await revokeAdminEntitlementGrant(row.id, result.value.trim(), token)
    if (!current(scope, token)) return
    notice.value = '赠予权益已撤销。'
    await loadGrants()
  } catch (cause) {
    if (current(scope, token) && cause !== 'cancel' && cause !== 'close') {
      error.value = messageFrom(cause, '撤销失败。')
    }
  } finally {
    if (current(scope, token)) busy.value = false
  }
}
function dateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value.endsWith('Z') ? value : `${value}Z`)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}
function productName(value: string): string { return value === 'enterprise' ? '企业套餐' : '审查员会员' }

watch([accountId, () => userStore.token], () => { ++generation; clear(); if (accountId.value && userStore.token) void loadGrants() }, { flush: 'sync' })
onMounted(() => { void loadGrants() })
onBeforeUnmount(() => { ++generation })
</script>

<template>
  <main class="grant-page" :aria-busy="loading || busy">
    <header class="page-head">
      <h1>历史会员赠予</h1>
      <button type="button" :disabled="loading || busy" @click="loadGrants">刷新</button>
    </header>

    <p v-if="error" class="message error" role="alert">{{ error }}</p>
    <p v-if="notice" class="message notice" role="status">{{ notice }}</p>

    <section class="records" aria-labelledby="records-title">
      <div class="section-head"><h2 id="records-title">赠予记录</h2><span>{{ grants.length }}</span></div>
      <p v-if="loading && !grants.length" class="panel empty" role="status">正在加载…</p>
      <p v-else-if="!grants.length" class="panel empty">暂无记录</p>
      <article v-for="row in grants" :key="row.id" class="panel grant-row">
        <div class="grant-main">
          <strong>{{ row.target_username || `账号 #${row.target_user_id}` }}</strong>
          <span>{{ productName(row.product) }}<template v-if="row.enterprise_name"> · {{ row.enterprise_name }}</template></span>
        </div>
        <div class="grant-facts">
          <span>{{ row.monthly_token_cap.toLocaleString() }} Token / 月</span>
          <span v-if="row.seats">{{ row.seats }} 席</span>
          <span>{{ dateTime(row.starts_at) }} — {{ dateTime(row.ends_at) }}</span>
          <span>{{ row.effective ? '生效中' : row.status === 'revoked' ? '已撤销' : '未生效或已过期' }}</span>
        </div>
        <p class="grant-reason">{{ row.reason }}</p>
        <button v-if="row.status === 'active'" type="button" class="danger" :disabled="busy" @click="revoke(row)">撤销</button>
      </article>
    </section>
  </main>
</template>

<style scoped>
.grant-page { max-width: 1120px; margin: 0 auto; padding: 28px; color: var(--el-text-color-primary); }
.page-head, .section-head, .grant-row { display: flex; align-items: center; justify-content: space-between; gap: 20px; }
.page-head { margin-bottom: 20px; } h1 { margin: 0; font-size: 28px; } h2 { margin: 0; font-size: 18px; }
.panel { padding: 20px; border: 1px solid var(--el-border-color); border-radius: 12px; background: var(--el-bg-color); box-shadow: 0 4px 16px rgb(16 24 40 / 4%); }
button { min-height: 40px; box-sizing: border-box; padding: 8px 12px; border: 1px solid var(--el-border-color); border-radius: 8px; background: var(--el-bg-color); color: inherit; font: inherit; }
button:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
button:disabled { opacity: .55; }
.danger { color: var(--el-color-danger); border-color: var(--el-color-danger-light-5); }
.records .section-head { margin-bottom: 12px; }
.grant-row { margin-bottom: 10px; flex-wrap: wrap; }
.grant-main { display: grid; gap: 5px; min-width: 150px; }
.grant-main span, .grant-facts, .grant-reason { color: var(--el-text-color-secondary); font-size: 13px; }
.grant-facts { display: flex; flex-wrap: wrap; gap: 8px 18px; }
.grant-reason { flex: 1 1 100%; margin: 0; }
.empty { color: var(--el-text-color-secondary); }
.message { margin: 12px 0; }
.error { color: var(--el-color-danger); }
.notice { color: var(--el-color-success); }

@media (max-width: 760px) {
  .grant-page { padding: 16px; }
  .grant-row { align-items: flex-start; }
  .grant-facts { flex-direction: column; gap: 6px; }
}
</style>
