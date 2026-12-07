<template>
  <main class="rate-catalog-page" :aria-busy="loading || busy">
    <header class="page-head">
      <div>
        <h1>计费费率目录</h1>
        <p>超级管理员可直接审核通过本人费率草稿；其他管理员草稿需由另一名获授权的管理员复核。</p>
      </div>
      <button type="button" :disabled="loading || busy" @click="load">刷新目录</button>
    </header>

    <BillingC4ReviewerManagement kind="rate" />

    <section class="boundary-note" aria-label="费率治理边界">
      <strong>{{ currentPricing ? (currentPricing.sales_enabled ? '开售已启用' : '开售锁仍关闭') : '开售状态读取中' }}</strong>
      <span>新费率在生效后用于报价和新预占。已有预占按原费率结算。</span>
      <span>30% 是模型和按次工具的直采最低毛利线。支付费率、税费、退款、服务器与滥用成本需另行核算。供应商价格和汇率由管理员核验官方来源后录入。</span>
    </section>

    <p v-if="error" class="message error" role="alert">{{ error }}</p>
    <p v-if="notice" class="message notice" role="status">{{ notice }}</p>

    <section class="panel current-panel" aria-labelledby="current-title">
      <div class="section-head">
        <h2 id="current-title">当前对外费率</h2>
        <span class="version-chip">{{ currentPricing?.pricing_version?.slice(0, 12) || '读取中' }}</span>
      </div>
      <div v-if="loading && !currentPricing" class="empty" role="status">正在读取生效目录…</div>
      <div v-else-if="currentPricing" class="current-grid">
        <div><span>生效时间</span><strong>{{ dateTime(currentPricing.pricing_effective_at) }}</strong></div>
        <div><span>积分包参考收入</span><strong>{{ money(currentPricing.credit_pack.price_fen) }} / {{ currentPricing.credit_pack.credits.toLocaleString() }} 积分</strong></div>
        <div><span>下一次计划切换</span><strong>{{ currentPricing.next_pricing_effective_at ? dateTime(currentPricing.next_pricing_effective_at) : '无' }}</strong></div>
        <p v-if="currentPricing.model_pricing_ready === false" role="status" class="alert">
          模型价格来源未完成核验或已过期，当前仅供查看；新模型计费预占已暂停，请创建并审批有效目录。
        </p>
        <div v-for="model in currentPricing.billable_models" :key="model" class="current-model">
          <span>{{ model }}</span><strong>输入 {{ currentPricing.model_milli_per_token[model]?.input }} · 输出 {{ currentPricing.model_milli_per_token[model]?.output }} 毫积分 / Token</strong>
        </div>
        <div v-for="tool in toolNames" :key="tool.key" class="current-model">
          <span>企业小菱 {{ tool.label }}</span>
          <strong>{{ currentPricing.tool_milli_credits_per_success?.[tool.key]
            ? `${currentPricing.tool_milli_credits_per_success[tool.key]} 毫积分 / 成功请求`
            : '未开通' }}</strong>
        </div>
      </div>
    </section>

    <section class="panel draft-panel" aria-labelledby="draft-title">
      <div class="section-head">
        <div><h2 id="draft-title">创建费率草稿</h2><p>草稿需覆盖当前全部可计费模型；来源摘要由服务器根据本次提交的价格事实生成。</p></div>
        <div class="form-quick-bar" aria-label="快捷录入辅助">
          <button
            type="button"
            class="quick-btn"
            :disabled="busy || !reusableCnyCatalog"
            :title="reusableCnyCatalog ? `复用版本 #${reusableCnyCatalog.id} 的核价参数（核验时间仍需按实际核验填写）` : '暂无已核验双币目录可复用'"
            @click="copyLatestVerifiedCatalog"
          >复用上次已核验参数</button>
          <button type="button" class="quick-btn" :disabled="busy" @click="fillCheckedTimesNow">核验时间设为当前</button>
        </div>
      </div>
      <form class="catalog-form" @submit.prevent="createDraft(false)">
        <div class="form-grid">
          <label class="field">
            <span>计划生效时间（本地时区）</span>
            <input v-model="form.effectiveLocal" type="datetime-local" required :disabled="busy" />
            <div class="preset-chips">
              <button type="button" class="chip-btn" :disabled="busy" @click="setEffectiveOffsetMinutes(65)">+65 分钟（最快可批）</button>
              <button type="button" class="chip-btn" :disabled="busy" @click="setEffectiveTomorrowMidnight">明天 00:00</button>
            </div>
          </label>
          <label class="field"><span>模型美元官方价格页面</span><input v-model.trim="form.sourceUrl" type="url" maxlength="512" required placeholder="https://api-docs.deepseek.com/quick_start/pricing/" :disabled="busy" /></label>
          <label class="field"><span>模型美元价格核验时间（本地时区）</span><input v-model="form.checkedLocal" type="datetime-local" required :disabled="busy" /></label>
          <label class="field"><span>模型人民币官方价格页面</span><input v-model.trim="form.modelCnySourceUrl" type="url" maxlength="512" required aria-label="模型人民币价格来源" placeholder="https://api-docs.deepseek.com/zh-cn/quick_start/pricing/" :disabled="busy" /></label>
          <label class="field"><span>模型人民币价格核验时间（本地时区）</span><input v-model="form.modelCnyCheckedLocal" type="datetime-local" required aria-label="模型人民币价格核验时间" :disabled="busy" /><small>请在核验官方人民币价目后填写实际核验时间。</small></label>
          <label class="field"><span>人民币 / 美元参考汇率</span><input v-model.number="form.fxCnyPerUsd" type="number" min="0.0001" max="100000" step="0.0001" required :disabled="busy" /><small>使用已核验的中行折算参考价，按 4 位小数存档。</small></label>
          <label class="field"><span>中国银行外汇牌价页面</span><input v-model.trim="form.fxSourceUrl" type="url" maxlength="512" required placeholder="https://www.boc.cn/sourcedb/whpj/index.html" :disabled="busy" /></label>
          <label class="field"><span>汇率核验时间（本地时区）</span><input v-model="form.fxCheckedLocal" type="datetime-local" required :disabled="busy" /></label>
        </div>
        <p class="form-help financial-basis">毛利计算按当前标准积分商品固定基准：¥4.00 / 1000 积分，与下单价格和到账数量一致。本阶段此项只读。</p>

        <label class="field change-note"><span>变更说明</span><textarea v-model.trim="form.changeNote" maxlength="500" rows="2" required placeholder="例如：供应商峰值价格调整，按官方价目更新成本并同步调高积分费率。" :disabled="busy" /></label>

        <div class="table-wrap rate-items">
          <table>
            <thead><tr><th>可计费模型</th><th>用户输入费率<br /><small>毫积分 / Token</small></th><th>用户输出费率<br /><small>毫积分 / Token</small></th><th>供应商输入价<br /><small>美元 / 百万 Token</small></th><th>供应商输出价<br /><small>美元 / 百万 Token</small></th><th>供应商输入价<br /><small>人民币微元 / 百万 Token</small></th><th>供应商输出价<br /><small>人民币微元 / 百万 Token</small></th><th>实时毛利预估<br /><small>需 ≥ 30%</small></th></tr></thead>
            <tbody>
              <tr v-for="item in form.items" :key="item.model_name">
                <th scope="row">{{ item.model_name }}</th>
                <td><div class="fraction"><input v-model.number="item.input_rate_numerator" type="number" min="1" step="1" :aria-label="`${item.model_name} 用户输入费率分子`" :disabled="busy" /><span>/</span><input v-model.number="item.input_rate_denominator" type="number" min="1" step="1" :aria-label="`${item.model_name} 用户输入费率分母`" :disabled="busy" /></div></td>
                <td><div class="fraction"><input v-model.number="item.output_rate_numerator" type="number" min="1" step="1" :aria-label="`${item.model_name} 用户输出费率分子`" :disabled="busy" /><span>/</span><input v-model.number="item.output_rate_denominator" type="number" min="1" step="1" :aria-label="`${item.model_name} 用户输出费率分母`" :disabled="busy" /></div></td>
                <td>
                  <label class="money-input"><span>$</span><input v-model.number="item.provider_input_usd_micros_per_million" type="number" min="0" step="1" :aria-label="`${item.model_name} 供应商输入价格，微美元每百万 Token`" :disabled="busy" /></label>
                  <small class="unit-preview">{{ formatMicroCurrency(item.provider_input_usd_micros_per_million, '$', '/ 百万') }}</small>
                </td>
                <td>
                  <label class="money-input"><span>$</span><input v-model.number="item.provider_output_usd_micros_per_million" type="number" min="0" step="1" :aria-label="`${item.model_name} 供应商输出价格，微美元每百万 Token`" :disabled="busy" /></label>
                  <small class="unit-preview">{{ formatMicroCurrency(item.provider_output_usd_micros_per_million, '$', '/ 百万') }}</small>
                </td>
                <td>
                  <label class="money-input"><span>¥</span><input v-model.number="item.provider_input_cny_micros_per_million" type="number" min="1" step="1" required :aria-label="`${item.model_name} 供应商输入价格，人民币微元每百万 Token`" :disabled="busy" /></label>
                  <small class="unit-preview">{{ formatMicroCurrency(item.provider_input_cny_micros_per_million, '¥', '/ 百万') }}</small>
                </td>
                <td>
                  <label class="money-input"><span>¥</span><input v-model.number="item.provider_output_cny_micros_per_million" type="number" min="1" step="1" required :aria-label="`${item.model_name} 供应商输出价格，人民币微元每百万 Token`" :disabled="busy" /></label>
                  <small class="unit-preview">{{ formatMicroCurrency(item.provider_output_cny_micros_per_million, '¥', '/ 百万') }}</small>
                </td>
                <td class="margin-preview-cell">
                  <div class="margin-preview-badges">
                    <span :class="['margin-badge', marginClass(estimateItemMarginPct(item, 'input'))]">
                      入 {{ formatEstimatedMargin(estimateItemMarginPct(item, 'input')) }}
                    </span>
                    <span :class="['margin-badge', marginClass(estimateItemMarginPct(item, 'output'))]">
                      出 {{ formatEstimatedMargin(estimateItemMarginPct(item, 'output')) }}
                    </span>
                  </div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="form-help">供应商美元价格以微美元计：300000 表示每百万 Token 0.30 美元；人民币价格以微元计：2000000 表示 2 元。请按实际核验的高峰、缓存未命中价填写。</p>
        <section class="tool-rate-editor" aria-labelledby="tool-rate-title">
          <div class="tool-rate-heading"><div><h3 id="tool-rate-title">企业小菱 Search / Fetch 按次费率</h3><p>费用按成功请求次数结算。成本或售价保持 0 时该工具关闭；启用时两者都必须大于 0。</p></div><span :class="['status-pill', toolRatesEnabled ? 'active' : 'canceled']">{{ toolRatesEnabled ? '草稿将启用' : '保持关闭' }}</span></div>
          <div class="form-grid">
            <label class="field"><span>Search / Fetch 中文人民币价目来源</span><input v-model.trim="form.toolCnySourceUrl" type="url" maxlength="512" aria-label="Search/Fetch 中文人民币价格来源" placeholder="https://api-docs.deepseek.com/zh-cn/guides/search/" :required="toolRatesEnabled" :disabled="busy" /></label>
            <label class="field"><span>中文价格核验时间（本地时区）</span><input v-model="form.toolCnyCheckedLocal" type="datetime-local" aria-label="Search/Fetch 人民币价格核验时间" :required="toolRatesEnabled" :disabled="busy" /></label>
            <label class="field"><span>Search / Fetch 英文美元价目来源</span><input v-model.trim="form.toolUsdSourceUrl" type="url" maxlength="512" aria-label="Search/Fetch 英文美元价格来源" placeholder="https://api-docs.deepseek.com/quick_start/pricing/" :required="toolRatesEnabled" :disabled="busy" /></label>
            <label class="field"><span>英文价格核验时间（本地时区）</span><input v-model="form.toolUsdCheckedLocal" type="datetime-local" aria-label="Search/Fetch 美元价格核验时间" :required="toolRatesEnabled" :disabled="busy" /></label>
          </div>
          <div class="tool-rate-grid">
            <fieldset v-for="tool in toolNames" :key="tool.key" class="tool-rate-card">
              <legend>{{ tool.label }} <span v-if="form[tool.costField] > 0 || form[tool.priceField] > 0" :class="['margin-badge', marginClass(estimateToolMarginPct(form[tool.costField], form[tool.priceField]))]">预估毛利 {{ formatEstimatedMargin(estimateToolMarginPct(form[tool.costField], form[tool.priceField])) }}</span></legend>
              <label class="field"><span>供应商成本（折算后人民币微元 / 成功请求）</span><input v-model.number="form[tool.costField]" type="number" min="0" step="1" :aria-label="`${tool.label} 供应商成本，人民币微元每成功请求`" :disabled="busy" /><small>{{ formatMicroCurrency(form[tool.costField], '¥', '/ 次') || '0 表示暂不启用。' }} 按已核验汇率折算外币报价并向上取整；低于当前官方双币报价的输入会被拒绝。</small></label>
              <label class="field"><span>用户收费（毫积分 / 成功请求）</span><input v-model.number="form[tool.priceField]" type="number" min="0" step="1" :aria-label="`${tool.label} 用户费率，毫积分每成功请求`" :disabled="busy" /><small>按上方积分包收入基准核算至少 30% 直采毛利。</small></label>
            </fieldset>
          </div>
        </section>
        <div class="form-actions">
          <button v-if="isUniqueSuperAdmin" type="submit" :disabled="busy || loading || form.items.length === 0">{{ busy ? '正在提交…' : '仅存为草稿' }}</button>
          <button v-if="isUniqueSuperAdmin" class="primary" type="button" :disabled="busy || loading || form.items.length === 0" @click="createDraft(true)">{{ busy ? '正在处理…' : '创建并直接审核通过' }}</button>
          <button v-else class="primary" type="submit" :disabled="busy || loading || form.items.length === 0">{{ busy ? '正在提交…' : '创建待审批草稿' }}</button>
        </div>
      </form>
    </section>

    <section class="catalog-section" aria-labelledby="history-title">
      <div class="section-head"><div><h2 id="history-title">版本与审批记录</h2><p>当前生效、已批待生效与待审核版本置顶展示；已拒绝/已取消历史记录自动收纳。</p></div><span class="count">{{ catalogs.length }} 个版本</span></div>
      <p v-if="loading && catalogs.length === 0" class="panel empty" role="status">正在读取费率版本…</p>
      <p v-else-if="catalogs.length === 0" class="panel empty">尚无费率目录。</p>
      <BillingRateCatalogCard
        v-for="catalog in activeAndPendingCatalogs"
        :key="catalog.id"
        :catalog="catalog"
        :status-label="statusLabel(catalog)"
        :status-class="statusClass(catalog)"
        :countdown-text="catalog.status === 'approved' && isFuture(catalog) ? effectiveCountdownText(catalog.effective_at) : ''"
        :approval-deadline="billingRateApprovalDeadline(catalog.effective_at)"
        :can-approve-effective="canApprove(catalog.effective_at)"
        :can-decide="canDecideDraft(catalog)"
        :future-effective="isFuture(catalog)"
        :busy="busy"
        :decision-note="decisionNotes[catalog.id] ?? ''"
        :tool-names="toolNames"
        @update:decision-note="decisionNotes[catalog.id] = $event"
        @decide="decide(catalog, $event)"
      />
      <details v-if="archivedCatalogs.length" class="catalog-history-group">
        <summary>已拒绝 / 已取消的历史记录（{{ archivedCatalogs.length }} 个版本）</summary>
        <div class="catalog-history-list">
          <BillingRateCatalogCard
            v-for="catalog in archivedCatalogs"
            :key="catalog.id"
            :catalog="catalog"
            :status-label="statusLabel(catalog)"
            :status-class="statusClass(catalog)"
            :approval-deadline="billingRateApprovalDeadline(catalog.effective_at)"
            :can-approve-effective="canApprove(catalog.effective_at)"
            :can-decide="canDecideDraft(catalog)"
            :future-effective="isFuture(catalog)"
            :busy="busy"
            :decision-note="decisionNotes[catalog.id] ?? ''"
            :tool-names="toolNames"
            @update:decision-note="decisionNotes[catalog.id] = $event"
            @decide="decide(catalog, $event)"
          />
        </div>
      </details>
    </section>
  </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useUserStore } from '@/stores/user'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'
import BillingC4ReviewerManagement from './BillingC4ReviewerManagement.vue'
import BillingRateCatalogCard from './BillingRateCatalogCard.vue'
import { getToken } from '@/utils/token'
import { formatServerTime, serverTimeMs } from '@/utils/serverTime'
import { billingRateApprovalDeadline, useBillingRateApprovalWindow } from '@/composables/useBillingRateApprovalWindow'
import {
  approveBillingRateCatalog, createBillingRateCatalog,
  getBillingPricing, listBillingRateCatalogs, rejectBillingRateCatalog,
  type BillingPricing, type BillingRateCatalog, type BillingRateCatalogItem,
} from '@/api/billing'

const user = useUserStore()
const currentUserId = computed(() => Number(user.profile?.id ?? 0))
const isUniqueSuperAdmin = computed(() => user.profile?.role === 'super_admin' && user.profile?.username === 'admin')
const canDecideDraft = (catalog: BillingRateCatalog) => isUniqueSuperAdmin.value || catalog.created_by !== currentUserId.value
const currentPricing = ref<BillingPricing | null>(null)
const catalogs = ref<BillingRateCatalog[]>([])
const { canApprove, recheckApproval } = useBillingRateApprovalWindow(
  () => catalogs.value.filter(catalog => catalog.status === 'draft').map(catalog => catalog.effective_at),
)
const loading = ref(false)
const busy = ref(false)
const error = ref('')
const notice = ref('')
const decisionNotes = reactive<Record<number, string>>({})
let generation = 0
let alive = true

const toolNames = [
  { key: 'search', label: 'Search', costField: 'toolSearchCost', priceField: 'toolSearchPrice',
    catalogCostField: 'tool_search_cost_cny_micros_per_success',
    catalogPriceField: 'tool_search_price_milli_per_success' },
  { key: 'fetch', label: 'Fetch', costField: 'toolFetchCost', priceField: 'toolFetchPrice',
    catalogCostField: 'tool_fetch_cost_cny_micros_per_success',
    catalogPriceField: 'tool_fetch_price_milli_per_success' },
] as const

function localInput(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return local.toISOString().slice(0, 16)
}
const form = reactive({
  effectiveLocal: localInput(new Date(Date.now() + 24 * 60 * 60_000)),
  checkedLocal: '',
  modelCnyCheckedLocal: '',
  fxCheckedLocal: '',
  sourceUrl: 'https://api-docs.deepseek.com/quick_start/pricing/',
  modelCnySourceUrl: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
  fxSourceUrl: 'https://www.boc.cn/sourcedb/whpj/index.html',
  fxCnyPerUsd: 6.7168,
  changeNote: '',
  toolCnySourceUrl: '',
  toolCnyCheckedLocal: '',
  toolUsdSourceUrl: '',
  toolUsdCheckedLocal: '',
  toolSearchCost: 0,
  toolSearchPrice: 0,
  toolFetchCost: 0,
  toolFetchPrice: 0,
  items: [] as BillingRateCatalogItem[],
})
const toolRatesEnabled = computed(() => toolNames.some(tool => form[tool.costField] > 0 || form[tool.priceField] > 0))
const rateFormDirty = computed(() => !busy.value && Boolean(form.changeNote.trim() || form.checkedLocal || form.modelCnyCheckedLocal || form.fxCheckedLocal))
useUnsavedGuard(rateFormDirty, '费率草稿有尚未提交的更改，离开后当前填写的核价参数将丢失，确定离开吗？')
const archivedStatuses = new Set(['rejected', 'canceled'])
const activeAndPendingCatalogs = computed(() => catalogs.value.filter(catalog => !archivedStatuses.has(catalog.status)))
const archivedCatalogs = computed(() => catalogs.value.filter(catalog => archivedStatuses.has(catalog.status)))

function isVerifiedCnyCatalog(catalog: BillingRateCatalog): boolean {
  return Boolean(
    catalog.model_cny_source_url
    && catalog.model_cny_source_checked_at
    && catalog.items.length > 0
    && catalog.items.every(
      item => (item.provider_input_cny_micros_per_million ?? 0) > 0 && (item.provider_output_cny_micros_per_million ?? 0) > 0,
    ),
  )
}
const reusableCnyCatalog = computed(() => (
  catalogs.value.find(item => item.status === 'approved' && isVerifiedCnyCatalog(item))
  ?? catalogs.value.find(isVerifiedCnyCatalog)
  ?? null
))

function fillCheckedTimesNow(): void {
  const nowValue = localInput(new Date())
  form.checkedLocal = nowValue
  form.modelCnyCheckedLocal = nowValue
  form.fxCheckedLocal = nowValue
  if (toolRatesEnabled.value) {
    form.toolCnyCheckedLocal = nowValue
    form.toolUsdCheckedLocal = nowValue
  }
}

function setEffectiveOffsetMinutes(minutes: number): void {
  form.effectiveLocal = localInput(new Date(Date.now() + minutes * 60_000))
}

function setEffectiveTomorrowMidnight(): void {
  const target = new Date()
  target.setDate(target.getDate() + 1)
  target.setHours(0, 0, 0, 0)
  form.effectiveLocal = localInput(target)
}

function copyLatestVerifiedCatalog(): void {
  const prior = reusableCnyCatalog.value
  if (!prior) return
  form.sourceUrl = prior.source_url
  form.modelCnySourceUrl = prior.model_cny_source_url || form.modelCnySourceUrl
  form.fxSourceUrl = prior.fx_source_url
  form.fxCnyPerUsd = prior.fx_cny_per_usd
  form.toolCnySourceUrl = prior.tool_cny_source_url ?? ''
  form.toolUsdSourceUrl = prior.tool_usd_source_url ?? ''
  form.toolSearchCost = prior.tool_search_cost_cny_micros_per_success
  form.toolSearchPrice = prior.tool_search_price_milli_per_success
  form.toolFetchCost = prior.tool_fetch_cost_cny_micros_per_success
  form.toolFetchPrice = prior.tool_fetch_price_milli_per_success
  const models = currentPricing.value?.billable_models ?? form.items.map(item => item.model_name)
  form.items = models.map(model => {
    const matched = prior.items.find(item => item.model_name === model)
    return matched ? { ...matched } : {
      model_name: model, input_rate_numerator: 1, input_rate_denominator: 1,
      output_rate_numerator: 4, output_rate_denominator: 1,
      provider_input_usd_micros_per_million: 300000,
      provider_output_usd_micros_per_million: 1200000,
      provider_input_cny_micros_per_million: null,
      provider_output_cny_micros_per_million: null,
    }
  })
  notice.value = `已复用版本 #${prior.id} 的价格与汇率参数，请在核对官方页面后填写当前核验时间。`
}

function microsPerMilliCredit(): number {
  const priceFen = currentPricing.value?.credit_pack.price_fen ?? 400
  const credits = currentPricing.value?.credit_pack.credits ?? 1000
  return credits > 0 ? (priceFen * 10) / credits : 4
}

function formatMicroCurrency(micros: number | null | undefined, symbol: string, suffix: string): string {
  if (micros === null || micros === undefined || !Number.isFinite(micros) || micros < 0) return ''
  const value = micros / 1_000_000
  const text = value >= 0.01 ? value.toFixed(2) : value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
  return `≈ ${symbol}${text} ${suffix}`
}

function estimateItemMarginPct(item: BillingRateCatalogItem, channel: 'input' | 'output'): number | null {
  const num = channel === 'input' ? item.input_rate_numerator : item.output_rate_numerator
  const den = channel === 'input' ? item.input_rate_denominator : item.output_rate_denominator
  const cny = channel === 'input' ? item.provider_input_cny_micros_per_million : item.provider_output_cny_micros_per_million
  const usd = channel === 'input' ? item.provider_input_usd_micros_per_million : item.provider_output_usd_micros_per_million
  if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0 || !cny || !Number.isFinite(cny) || cny <= 0) {
    return null
  }
  const revenueMicros = (num / den) * 1_000_000 * microsPerMilliCredit()
  if (revenueMicros <= 0) return null
  const fx = Number.isFinite(form.fxCnyPerUsd) && form.fxCnyPerUsd > 0 ? form.fxCnyPerUsd : 0
  const usdMicros = Number.isFinite(usd) && usd > 0 && fx > 0 ? usd * fx : 0
  const costMicros = Math.max(cny, usdMicros)
  return ((revenueMicros - costMicros) / revenueMicros) * 100
}

function estimateToolMarginPct(costMicros: number, priceMilli: number): number | null {
  if (!Number.isFinite(costMicros) || !Number.isFinite(priceMilli) || costMicros <= 0 || priceMilli <= 0) return null
  const revenueMicros = priceMilli * microsPerMilliCredit()
  if (revenueMicros <= 0) return null
  return ((revenueMicros - costMicros) / revenueMicros) * 100
}

function formatEstimatedMargin(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return '待核验'
  return `${pct.toFixed(2)}% ${pct >= 30 ? '达标' : '低于 30% 红线'}`
}

function marginClass(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return 'is-pending'
  return pct >= 30 ? 'is-ok' : 'is-warn'
}

function effectiveCountdownText(effectiveAt: string): string {
  const targetMs = serverTimeMs(effectiveAt)
  if (!Number.isFinite(targetMs)) return ''
  const diffMin = Math.max(0, Math.ceil((targetMs - Date.now()) / 60_000))
  if (diffMin < 60) return `距离自动生效约 ${diffMin} 分钟`
  const hours = Math.floor(diffMin / 60)
  const mins = diffMin % 60
  return mins > 0 ? `距离自动生效约 ${hours} 小时 ${mins} 分钟` : `距离自动生效约 ${hours} 小时`
}

function sessionCurrent(request: number, token: string, userId: number) {
  return alive && request === generation && token === getToken() && userId === currentUserId.value
}
function dateTime(value: string | number | null) {
  return formatServerTime(value, 'datetime', { fallback: '—' })
}
function money(fen: number) { return `¥${(fen / 100).toFixed(2)}` }
function isFuture(catalog: BillingRateCatalog) { return serverTimeMs(catalog.effective_at) > Date.now() }
function statusLabel(catalog: BillingRateCatalog) {
  if (catalog.status === 'approved' && !isFuture(catalog)) return '已生效'
  if (catalog.status === 'draft') {
    if (billingRateApprovalDeadline(catalog.effective_at) === null) return '生效时间无效'
    if (!canApprove(catalog.effective_at)) return '审批已截止'
  }
  return ({ draft: isUniqueSuperAdmin.value ? '待审核' : '待另一人审批', approved: '已批准待生效', rejected: '已拒绝', canceled: '已取消' } as Record<string, string>)[catalog.status] || catalog.status
}
function statusClass(catalog: BillingRateCatalog) {
  return catalog.status === 'approved' && !isFuture(catalog) ? 'active' : catalog.status
}
function errorMessage(value: unknown) {
  if (value instanceof Error && value.message) return value.message
  if (typeof value === 'string') return value
  return '请求失败，请刷新后重试。'
}
function defaultItems(): BillingRateCatalogItem[] {
  const models = currentPricing.value?.billable_models ?? [
    'deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp',
  ]
  const prior = catalogs.value.find(item => item.status === 'approved')
  return models.map(model => {
    const old = prior?.items.find(item => item.model_name === model)
    return old ? { ...old } : {
      model_name: model, input_rate_numerator: 1, input_rate_denominator: 1,
      output_rate_numerator: 4, output_rate_denominator: 1,
      provider_input_usd_micros_per_million: 300000,
      provider_output_usd_micros_per_million: 1200000,
      provider_input_cny_micros_per_million: null,
      provider_output_cny_micros_per_million: null,
    }
  })
}

async function load() {
  const request = ++generation
  const token = getToken(), userId = currentUserId.value
  if (!token || !userId) return
  loading.value = true; error.value = ''; notice.value = ''
  try {
    const [pricing, result] = await Promise.all([getBillingPricing(), listBillingRateCatalogs(token)])
    if (!sessionCurrent(request, token, userId)) return
    currentPricing.value = pricing
    catalogs.value = result.items
    if (!form.changeNote) {
      const prior = result.items.find(item => item.status === 'approved')
      form.sourceUrl = prior?.source_url || 'https://api-docs.deepseek.com/quick_start/pricing/'
      form.checkedLocal = prior?.source_checked_at ? localInput(new Date(prior.source_checked_at)) : ''
      form.fxSourceUrl = prior?.fx_source_url || 'https://www.boc.cn/sourcedb/whpj/index.html'
      form.fxCheckedLocal = prior?.fx_source_checked_at ? localInput(new Date(prior.fx_source_checked_at)) : ''
      form.modelCnySourceUrl = prior?.model_cny_source_url || 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/'
      form.modelCnyCheckedLocal = prior?.model_cny_source_checked_at
        ? localInput(new Date(prior.model_cny_source_checked_at)) : ''
      form.fxCnyPerUsd = prior?.fx_cny_per_usd ?? form.fxCnyPerUsd
      form.toolCnySourceUrl = prior?.tool_cny_source_url ?? ''
      form.toolCnyCheckedLocal = prior?.tool_cny_source_checked_at
        ? localInput(new Date(prior.tool_cny_source_checked_at)) : ''
      form.toolUsdSourceUrl = prior?.tool_usd_source_url ?? ''
      form.toolUsdCheckedLocal = prior?.tool_usd_source_checked_at
        ? localInput(new Date(prior.tool_usd_source_checked_at)) : ''
      form.toolSearchCost = prior?.tool_search_cost_cny_micros_per_success ?? 0
      form.toolSearchPrice = prior?.tool_search_price_milli_per_success ?? 0
      form.toolFetchCost = prior?.tool_fetch_cost_cny_micros_per_success ?? 0
      form.toolFetchPrice = prior?.tool_fetch_price_milli_per_success ?? 0
      form.items = defaultItems()
    }
  } catch (cause) {
    if (sessionCurrent(request, token, userId)) error.value = errorMessage(cause)
  } finally {
    if (sessionCurrent(request, token, userId)) loading.value = false
  }
}

async function createDraft(autoApprove = false) {
  const token = getToken(), userId = currentUserId.value
  if (!token || !userId) return
  busy.value = true; error.value = ''; notice.value = ''
  try {
    const effective = new Date(form.effectiveLocal), checked = new Date(form.checkedLocal)
    const modelCnyChecked = new Date(form.modelCnyCheckedLocal)
    const fxChecked = new Date(form.fxCheckedLocal)
    const toolCnyChecked = new Date(form.toolCnyCheckedLocal)
    const toolUsdChecked = new Date(form.toolUsdCheckedLocal)
    if (!Number.isFinite(effective.getTime()) || !Number.isFinite(checked.getTime())
      || !Number.isFinite(fxChecked.getTime()) || !Number.isFinite(modelCnyChecked.getTime())) {
      throw new Error('请填写有效的生效时间、模型人民币与美元价格核验时间和汇率核验时间。')
    }
    if (toolRatesEnabled.value && (!Number.isFinite(toolCnyChecked.getTime())
      || !Number.isFinite(toolUsdChecked.getTime()))) {
      throw new Error('启用 Search/Fetch 费率时，请分别填写有效的人民币和美元价格核验时间。')
    }
    if (form.items.some(item => !Number.isSafeInteger(item.provider_input_cny_micros_per_million)
      || !Number.isSafeInteger(item.provider_output_cny_micros_per_million)
      || !item.provider_input_cny_micros_per_million || !item.provider_output_cny_micros_per_million
      || item.provider_input_cny_micros_per_million < 1 || item.provider_output_cny_micros_per_million < 1)) {
      throw new Error('请填写每个模型已核验的人民币输入和输出价格。')
    }
    const created = await createBillingRateCatalog({
      effective_at: effective.toISOString(), source_url: form.sourceUrl,
      source_checked_at: checked.toISOString(),
      model_cny_source_url: form.modelCnySourceUrl,
      model_cny_source_checked_at: modelCnyChecked.toISOString(),
      fx_source_url: form.fxSourceUrl, fx_source_checked_at: fxChecked.toISOString(),
      fx_cny_per_usd_scaled: Math.round(form.fxCnyPerUsd * 10_000),
      change_note: form.changeNote,
      tool_cny_source_url: toolRatesEnabled.value ? form.toolCnySourceUrl.trim() || null : null,
      tool_cny_source_checked_at: toolRatesEnabled.value ? toolCnyChecked.toISOString() : null,
      tool_usd_source_url: toolRatesEnabled.value ? form.toolUsdSourceUrl.trim() || null : null,
      tool_usd_source_checked_at: toolRatesEnabled.value ? toolUsdChecked.toISOString() : null,
      tool_search_cost_cny_micros_per_success: form.toolSearchCost,
      tool_search_price_milli_per_success: form.toolSearchPrice,
      tool_fetch_cost_cny_micros_per_success: form.toolFetchCost,
      tool_fetch_price_milli_per_success: form.toolFetchPrice,
      items: form.items.map(item => ({ ...item,
        provider_input_cny_micros_per_million: item.provider_input_cny_micros_per_million!,
        provider_output_cny_micros_per_million: item.provider_output_cny_micros_per_million!,
      })),
    }, token)
    if (token !== getToken() || userId !== currentUserId.value) return
    form.changeNote = ''
    catalogs.value = [created, ...catalogs.value.filter(item => item.id !== created.id)]
    if (autoApprove && isUniqueSuperAdmin.value) {
      if (!recheckApproval(created.effective_at)) {
        await load()
        if (token === getToken() && userId === currentUserId.value) {
          error.value = `草稿 #${created.id} 已创建，但距离生效不足 60 分钟，未能自动批准；请在下方核对后处理。`
        }
        return
      }
      try {
        const approved = await approveBillingRateCatalog(created.id, token)
        if (token !== getToken() || userId !== currentUserId.value) return
        catalogs.value = [approved, ...catalogs.value.filter(item => item.id !== approved.id)]
        await load()
        if (token === getToken() && userId === currentUserId.value) {
          notice.value = `费率版本 #${approved.id} 已创建并直接审核通过，届时将按计划自动切换。`
        }
        return
      } catch (approveErr) {
        await load()
        if (token === getToken() && userId === currentUserId.value) {
          error.value = `草稿 #${created.id} 已创建，但自动审批未完成：${errorMessage(approveErr)}。可在下方列表继续审批。`
        }
        return
      }
    }
    await load()
    if (token === getToken() && userId === currentUserId.value) {
      notice.value = isUniqueSuperAdmin.value
        ? `草稿已创建，版本 ${created.version_key.slice(0, 12)}；超管可直接审核批准。`
        : `草稿已创建，版本 ${created.version_key.slice(0, 12)}；需要另一位获授权的费率复核人审批。`
    }
  } catch (cause) {
    if (token === getToken() && userId === currentUserId.value) error.value = errorMessage(cause)
  } finally {
    if (token === getToken() && userId === currentUserId.value) busy.value = false
  }
}

async function decide(catalog: BillingRateCatalog, action: 'approve' | 'reject') {
  const token = getToken(), userId = currentUserId.value
  if (!token || !userId || busy.value || catalog.status !== 'draft' || !canDecideDraft(catalog)) return
  const note = decisionNotes[catalog.id]?.trim() || ''
  if (action === 'reject' && !note) return
  if (action === 'approve' && !recheckApproval(catalog.effective_at)) return
  busy.value = true; error.value = ''; notice.value = ''
  try {
    const changed = action === 'approve'
      ? await approveBillingRateCatalog(catalog.id, token)
      : await rejectBillingRateCatalog(catalog.id, note, token)
    if (token !== getToken() || userId !== currentUserId.value) return
    catalogs.value = catalogs.value.map(item => item.id === changed.id ? changed : item)
    decisionNotes[catalog.id] = ''
    await load()
    if (token === getToken() && userId === currentUserId.value) {
      notice.value = action === 'approve' ? '费率版本已批准，届时会按计划自动切换。'
        : '草稿已拒绝并记录审计事件。'
    }
  } catch (cause) {
    if (token === getToken() && userId === currentUserId.value) error.value = errorMessage(cause)
  } finally {
    if (token === getToken() && userId === currentUserId.value) busy.value = false
  }
}

watch([() => user.profile?.id, () => user.token], () => {
  generation++
  catalogs.value = []; currentPricing.value = null; error.value = ''; notice.value = ''
  form.changeNote = ''; form.items = []
  Object.keys(decisionNotes).forEach(key => { delete decisionNotes[Number(key)] })
  if (user.profile && user.token) void load()
})
onMounted(() => { alive = true; void load() })
onBeforeUnmount(() => { alive = false; generation++ })
</script>

<style scoped>
.rate-catalog-page { max-width: 1240px; margin: 0 auto; padding: 26px; color: #20243a; }
.page-head, .section-head, .catalog-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; }
.page-head { margin-bottom: 20px; }
.page-head h1 { margin: 0 0 8px; font-size: 28px; }
.page-head p, .section-head p, .catalog-head p { margin: 0; color: #707891; line-height: 1.55; }
button { min-height: 38px; padding: 8px 13px; border: 1px solid #d9deea; border-radius: 9px; background: #fff; color: #30384d; font: inherit; font-weight: 650; cursor: pointer; }
button:hover:not(:disabled) { border-color: #7a8bd1; color: #3347a5; }
button:disabled { cursor: not-allowed; opacity: .55; }
.primary { border-color: #4258bc; background: #4258bc; color: #fff; }
.primary:hover:not(:disabled) { color: #fff; background: #3449a6; }
.danger { border-color: #f0c6ca; color: #a5323d; background: #fff8f8; }
.boundary-note { display: grid; gap: 6px; margin-bottom: 18px; padding: 14px 16px; border: 1px solid #ead9a8; border-radius: 12px; background: #fffaf0; color: #6c5929; line-height: 1.55; }
.panel { margin-bottom: 18px; padding: 18px; border: 1px solid #e5e8f0; border-radius: 14px; background: #fff; box-shadow: 0 5px 18px rgb(29 43 80 / 4%); }
.section-head { align-items: center; margin-bottom: 14px; }
.section-head h2 { margin: 0 0 4px; font-size: 18px; }
.section-head p { font-size: 13px; }
.version-chip, .count { padding: 6px 10px; border-radius: 999px; background: #f0f2fa; color: #54618f; font-size: 12px; white-space: nowrap; }
.current-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 11px; }
.current-grid > div { display: grid; gap: 5px; padding: 12px; border-radius: 10px; background: #f8f9fc; }
.current-grid span, .catalog-facts dt { color: #717991; font-size: 12px; }
.current-grid strong { font-size: 14px; overflow-wrap: anywhere; }
.current-model { grid-column: span 2; grid-template-columns: 1fr auto !important; align-items: center; }
.catalog-form { display: grid; gap: 16px; }
.form-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 13px; }
.field { display: grid; gap: 6px; color: #4d566e; font-size: 13px; font-weight: 650; }
.field input, .field textarea, .fraction input, .money-input input { width: 100%; min-width: 0; border: 1px solid #dce1ec; border-radius: 8px; padding: 9px 10px; color: #20243a; background: #fff; font: inherit; font-weight: 450; }
.field input:focus, .field textarea:focus, .fraction input:focus, .money-input input:focus { outline: 3px solid rgb(90 111 204 / 18%); border-color: #697bcc; }
.field small, .form-help { color: #7b8296; font-size: 11px; font-weight: 450; line-height: 1.45; }
.financial-basis { margin: -7px 0 0; padding: 9px 11px; border-radius: 8px; background: #f4f6fb; }
.change-note textarea { resize: vertical; }
.tool-rate-editor { display: grid; gap: 13px; padding: 14px; border: 1px solid #e2e6f0; border-radius: 11px; background: #fbfcff; }
.tool-rate-heading { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
.tool-rate-heading h3 { margin: 0 0 4px; color: #303a58; font-size: 14px; }
.tool-rate-heading p { margin: 0; color: #747d92; font-size: 12px; line-height: 1.5; }
.tool-rate-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.tool-rate-card { display: grid; gap: 10px; min-width: 0; margin: 0; padding: 12px; border: 1px solid #e7eaf2; border-radius: 9px; }
.tool-rate-card legend { padding: 0 5px; color: #3c4c87; font-size: 12px; font-weight: 700; }
.table-wrap { overflow-x: auto; }
.rate-items { border: 1px solid #e7eaf2; border-radius: 10px; }
table { width: 100%; border-collapse: collapse; min-width: 760px; }
th, td { padding: 10px; border-bottom: 1px solid #edf0f5; text-align: left; vertical-align: middle; }
thead th { color: #707891; background: #f8f9fc; font-size: 12px; font-weight: 700; }
thead small { font-weight: 450; }
tbody th { color: #303a58; font-size: 12px; }
.fraction, .money-input { display: flex; align-items: center; gap: 6px; }
.fraction input { width: 70px; padding-inline: 7px; text-align: center; }
.money-input { border: 1px solid #dce1ec; border-radius: 8px; padding-left: 8px; color: #777f93; }
.money-input input { border: 0; padding-left: 2px; }
.form-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 10px; }
.form-quick-bar, .preset-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.quick-btn, .chip-btn { min-height: 30px; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; background: #f5f7fd; border-color: #dce2f2; color: #3d4f99; }
.quick-btn:hover:not(:disabled), .chip-btn:hover:not(:disabled) { background: #e8edfc; border-color: #9eb0ea; }
.unit-preview { display: block; margin-top: 3px; color: #5b6682; font-size: 11px; font-weight: 500; }
.margin-preview-cell { min-width: 132px; }
.margin-preview-badges { display: grid; gap: 4px; }
.margin-badge { display: inline-flex; align-items: center; padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 650; white-space: nowrap; }
.margin-badge.is-ok { background: #e9f7ef; color: #227347; }
.margin-badge.is-warn { background: #fdecee; color: #a92d3a; }
.margin-badge.is-pending { background: #f2f4f8; color: #6c748a; }
.catalog-section { display: grid; gap: 2px; }
.catalog-history-group { margin-top: 8px; padding: 12px 14px; border: 1px dashed #d8deec; border-radius: 12px; background: #fafbfe; }
.catalog-history-group > summary { cursor: pointer; color: #4e5977; font-size: 13px; font-weight: 650; }
.catalog-history-list { margin-top: 12px; }
.status-pill { display: inline-flex; align-items: center; padding: 4px 8px; border-radius: 999px; background: #f2f3f7; color: #5f6678; font-size: 11px; font-weight: 700; white-space: nowrap; }
.status-pill.active { background: #e9f7ef; color: #23784a; }
.status-pill.canceled { background: #fbecee; color: #a33b48; }
.message { margin: 12px 0; padding: 10px 13px; border-radius: 9px; font-size: 13px; }
.message.error { color: #a52f3d; background: #fff0f1; }
.message.notice { color: #286b46; background: #eaf7ef; }
.empty { padding: 18px; color: #7c8498; text-align: center; font-size: 13px; }
@media (max-width: 820px) { .rate-catalog-page { padding: 18px; }.form-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 580px) { .rate-catalog-page { padding: 14px; }.page-head { display: grid; }.page-head h1 { font-size: 23px; }.form-grid, .current-grid, .tool-rate-grid { grid-template-columns: 1fr; }.current-model { grid-column: auto; grid-template-columns: 1fr !important; }.tool-rate-heading { align-items: flex-start; flex-direction: column; }.panel { padding: 14px; } }
:global(html.dark) .rate-catalog-page { color: var(--color-text-primary); }
:global(html.dark) .rate-catalog-page :is(.panel, button, .field input, .field textarea, .fraction input, .money-input, .money-input input, .tool-rate-editor) {
  background: var(--color-bg-card); border-color: var(--color-border-light); color: var(--color-text-primary);
}
:global(html.dark) .rate-catalog-page :is(.current-grid > div, .financial-basis, thead th, .catalog-history-group, .status-pill, .margin-badge.is-pending, .quick-btn, .chip-btn, .version-chip, .count) {
  background: var(--gray-100); border-color: var(--color-border-light); color: var(--color-text-regular);
}
</style>
