<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { getUsers } from '@/api/user'
import type { UserListItem } from '@/types/user'
import { getToken } from '@/utils/token'
import { useUserStore } from '@/stores/user'
import {
  createAdminEntitlementGrant,
  listAdminEntitlementGrants,
  listGrantTargetEnterprises,
  revokeAdminEntitlementGrant,
  type BillingAdminEntitlementGrant,
} from '@/api/billing'

const userStore = useUserStore()
const accountId = computed(() => Number(userStore.profile?.id || 0))
const keyword = ref('')
const candidates = ref<UserListItem[]>([])
const selected = ref<UserListItem | null>(null)
const owned = ref<Array<{ id: number; name: string; seat_limit: number }>>([])
const product = ref<'reviewer' | 'enterprise'>('reviewer')
const enterpriseChoice = ref('new')
const enterpriseName = ref('')
const durationDays = ref(30)
const monthlyTokens = ref(10000)
const seats = ref(5)
const reason = ref('')
const grants = ref<BillingAdminEntitlementGrant[]>([])
const loading = ref(false)
const searching = ref(false)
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
  keyword.value = ''; candidates.value = []; selected.value = null; owned.value = []
  enterpriseChoice.value = 'new'; enterpriseName.value = ''; durationDays.value = 30
  monthlyTokens.value = 10000; seats.value = 5; reason.value = ''
  grants.value = []; error.value = ''; notice.value = ''; loading.value = false
  searching.value = false; busy.value = false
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
async function searchUsers(): Promise<void> {
  const term = keyword.value.trim(), scope = generation, token = getToken()
  if (!term || !token) { candidates.value = []; error.value = '输入账号或用户名后搜索。'; return }
  searching.value = true; error.value = ''; notice.value = ''
  try {
    const result = await getUsers({ keyword: term, status: '1', page: 1, page_size: 20 }, token)
    if (current(scope, token)) candidates.value = result.items
  } catch (cause) {
    if (current(scope, token)) error.value = messageFrom(cause, '账号搜索失败。')
  } finally {
    if (current(scope, token)) searching.value = false
  }
}
async function selectUser(item: UserListItem): Promise<void> {
  selected.value = item; owned.value = []; enterpriseChoice.value = 'new'; error.value = ''
  if (product.value !== 'enterprise') return
  const scope = generation, token = getToken()
  try {
    const result = await listGrantTargetEnterprises(item.id, token)
    if (current(scope, token) && selected.value?.id === item.id) owned.value = result.items
  } catch (cause) {
    if (current(scope, token)) error.value = messageFrom(cause, '企业列表加载失败。')
  }
}
watch(product, async (value) => {
  if (value === 'enterprise' && selected.value) await selectUser(selected.value)
  if (value === 'reviewer') { owned.value = []; enterpriseChoice.value = 'new' }
})
async function submitGrant(): Promise<void> {
  const token = getToken()
  if (!token || !selected.value || busy.value) return
  if (!reason.value.trim()) { error.value = '填写开通原因。'; return }
  if (product.value === 'enterprise' && enterpriseChoice.value === 'new' && !enterpriseName.value.trim()) {
    error.value = '填写新企业名称。'; return
  }
  const scope = generation
  busy.value = true; error.value = ''; notice.value = ''
  try {
    const existingEnterpriseId = enterpriseChoice.value === 'new' ? null : Number(enterpriseChoice.value)
    await createAdminEntitlementGrant({
      target_user_id: selected.value.id,
      product: product.value,
      duration_days: durationDays.value,
      monthly_token_cap: monthlyTokens.value,
      reason: reason.value.trim(),
      ...(product.value === 'enterprise' ? {
        seats: seats.value,
        enterprise_id: existingEnterpriseId,
        enterprise_name: existingEnterpriseId
          ? owned.value.find((row) => row.id === existingEnterpriseId)?.name
          : enterpriseName.value.trim(),
      } : {}),
    }, token)
    if (!current(scope, token)) return
    notice.value = product.value === 'reviewer' ? '审查员会员已开通。' : '企业套餐已开通。'
    reason.value = ''
    await loadGrants()
    if (!owned.value.some((row) => row.name === enterpriseName.value.trim()) && product.value === 'enterprise') {
      enterpriseName.value = ''
    }
  } catch (cause) {
    if (current(scope, token)) error.value = messageFrom(cause, '开通失败，请检查账号和额度。')
  } finally {
    if (current(scope, token)) busy.value = false
  }
}
async function revoke(row: BillingAdminEntitlementGrant): Promise<void> {
  const token = getToken()
  if (!token || busy.value || row.status !== 'active') return
  try {
    const result = await ElMessageBox.prompt('填写撤销原因', '撤销赠予权益', {
      inputPlaceholder: '撤销原因', inputValidator: (value) => Boolean(value?.trim()) || '必须填写原因',
      confirmButtonText: '撤销', cancelButtonText: '取消',
    })
    const scope = generation
    busy.value = true; error.value = ''; notice.value = ''
    await revokeAdminEntitlementGrant(row.id, result.value.trim(), token)
    if (!current(scope, token)) return
    notice.value = '赠予权益已撤销。'
    await loadGrants()
  } catch (cause) {
    if (cause === 'cancel' || cause === 'close') return
    error.value = messageFrom(cause, '撤销失败。')
  } finally {
    busy.value = false
  }
}
function dateTime(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value.endsWith('Z') ? value : `${value}Z`)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}
function productName(value: string): string { return value === 'enterprise' ? '企业套餐' : '审查员会员' }

watch([accountId, () => userStore.token], () => { ++generation; clear(); void loadGrants() }, { flush: 'sync' })
onMounted(() => { void loadGrants() })
onBeforeUnmount(() => { ++generation })
</script>

<template>
  <main class="grant-page" :aria-busy="loading || busy">
    <header class="page-head">
      <div><p class="eyebrow">计费</p><h1>会员与企业赠予</h1></div>
      <button type="button" :disabled="loading || busy" @click="loadGrants">刷新</button>
    </header>

    <p v-if="error" class="message error" role="alert">{{ error }}</p>
    <p v-if="notice" class="message notice" role="status">{{ notice }}</p>

    <section class="panel" aria-labelledby="grant-title">
      <div class="section-head"><h2 id="grant-title">免费开通</h2></div>
      <div class="search-row">
        <input v-model.trim="keyword" aria-label="搜索目标账号" placeholder="账号或用户名" :disabled="busy || searching" @keydown.enter.prevent="searchUsers" />
        <button type="button" :disabled="busy || searching || !keyword.trim()" @click="searchUsers">{{ searching ? '搜索中…' : '搜索' }}</button>
      </div>
      <div v-if="candidates.length" class="candidate-list" aria-label="账号搜索结果">
        <button v-for="item in candidates" :key="item.id" type="button" :aria-pressed="selected?.id === item.id" :disabled="busy" @click="selectUser(item)">
          {{ item.nickname && item.nickname !== item.username ? `${item.nickname}（${item.username}）` : item.username }}
        </button>
      </div>
      <p v-if="selected" class="selected-account">{{ selected.nickname || selected.username }} · {{ selected.username }}</p>
      <form class="grant-form" @submit.prevent="submitGrant">
        <label class="field"><span>权益</span><select v-model="product" :disabled="busy"><option value="reviewer">审查员会员</option><option value="enterprise">企业套餐</option></select></label>
        <label class="field"><span>有效天数</span><input v-model.number="durationDays" type="number" min="1" max="3650" required :disabled="busy" /></label>
        <label class="field"><span>每月 Token 上限</span><input v-model.number="monthlyTokens" type="number" min="1" required :disabled="busy" /></label>
        <template v-if="product === 'enterprise'">
          <label class="field"><span>企业</span><select v-model="enterpriseChoice" :disabled="busy || !selected"><option value="new">新建企业</option><option v-for="company in owned" :key="company.id" :value="String(company.id)">{{ company.name }} · {{ company.seat_limit }} 席</option></select></label>
          <label v-if="enterpriseChoice === 'new'" class="field"><span>企业名称</span><input v-model.trim="enterpriseName" maxlength="120" required :disabled="busy" /></label>
          <label class="field"><span>企业席位上限</span><input v-model.number="seats" type="number" min="1" max="10000" required :disabled="busy" /></label>
        </template>
        <label class="field reason"><span>开通原因</span><input v-model.trim="reason" maxlength="500" required :disabled="busy" /></label>
        <div class="form-actions"><button class="primary" type="submit" :disabled="busy || !selected">{{ busy ? '正在开通…' : '立即开通' }}</button></div>
      </form>
    </section>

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
.eyebrow { margin: 0 0 6px; color: var(--el-text-color-secondary); font-size: 13px; }
.panel { padding: 20px; border: 1px solid var(--el-border-color); border-radius: 12px; background: var(--el-bg-color); box-shadow: 0 4px 16px rgb(16 24 40 / 4%); }
.search-row { display: flex; gap: 8px; max-width: 520px; margin: 18px 0 12px; }
input, select, button { min-height: 40px; box-sizing: border-box; padding: 8px 12px; border: 1px solid var(--el-border-color); border-radius: 8px; background: var(--el-bg-color); color: inherit; font: inherit; }
.search-row input { flex: 1; }.candidate-list { display: flex; flex-wrap: wrap; gap: 8px; }.candidate-list button[aria-pressed="true"] { border-color: var(--el-color-primary); color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.selected-account { margin: 18px 0 0; font-weight: 600; }.grant-form { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; margin-top: 20px; }.field { display: grid; gap: 6px; color: var(--el-text-color-secondary); font-size: 13px; }.field input, .field select { width: 100%; color: var(--el-text-color-primary); }.reason { grid-column: span 2; }.form-actions { display: flex; align-items: end; justify-content: end; }.primary { border-color: var(--el-color-primary); background: var(--el-color-primary); color: white; }.danger { color: var(--el-color-danger); border-color: var(--el-color-danger-light-5); }.records { margin-top: 28px; }.records .section-head { margin-bottom: 12px; }.grant-row { margin-bottom: 10px; flex-wrap: wrap; }.grant-main { display: grid; gap: 5px; min-width: 150px; }.grant-main span, .grant-facts, .grant-reason { color: var(--el-text-color-secondary); font-size: 13px; }.grant-facts { display: flex; flex-wrap: wrap; gap: 8px 18px; }.grant-reason { flex: 1 1 100%; margin: 0; }.empty { color: var(--el-text-color-secondary); }.message { margin: 12px 0; }.error { color: var(--el-color-danger); }.notice { color: var(--el-color-success); }
button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--el-color-primary); outline-offset: 2px; }
button:disabled, input:disabled, select:disabled { opacity: .55; }
@media (max-width: 760px) { .grant-page { padding: 16px; }.grant-form { grid-template-columns: 1fr; }.reason { grid-column: auto; }.form-actions { justify-content: stretch; }.form-actions button { width: 100%; }.grant-row { align-items: flex-start; }.grant-facts { flex-direction: column; gap: 6px; } }
</style>
