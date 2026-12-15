<template>
  <article class="panel catalog-card">
    <header class="catalog-head">
      <div>
        <div class="catalog-title">
          <span :class="['status-pill', statusClass]">{{ statusLabel }}</span>
          <span v-if="countdownText" class="countdown-chip">{{ countdownText }}</span>
          <code>{{ catalog.version_key }}</code>
        </div>
        <h3>{{ dateTime(catalog.effective_at) }}</h3>
        <p>{{ catalog.change_note }}</p>
      </div>
      <span class="source-age">来源核验 {{ dateTime(catalog.source_checked_at) }}</span>
    </header>
    <dl class="catalog-facts">
      <div><dt>模型美元价格来源</dt><dd><a :href="catalog.source_url" target="_blank" rel="noopener noreferrer">{{ catalog.source_url }}</a><small>核验 {{ dateTime(catalog.source_checked_at) }}</small></dd></div>
      <div><dt>模型人民币价格来源</dt><dd><template v-if="catalog.model_cny_source_url && catalog.model_cny_source_checked_at"><a :href="catalog.model_cny_source_url" target="_blank" rel="noopener noreferrer">{{ catalog.model_cny_source_url }}</a><small>核验 {{ dateTime(catalog.model_cny_source_checked_at) }}</small></template><span v-else>未核验</span></dd></div>
      <div><dt>工具人民币价格来源</dt><dd><template v-if="catalog.tool_cny_source_url && catalog.tool_cny_source_checked_at"><a :href="catalog.tool_cny_source_url" target="_blank" rel="noopener noreferrer">{{ catalog.tool_cny_source_url }}</a><small>核验 {{ dateTime(catalog.tool_cny_source_checked_at) }}</small></template><span v-else>未启用</span></dd></div>
      <div><dt>工具美元价格来源</dt><dd><template v-if="catalog.tool_usd_source_url && catalog.tool_usd_source_checked_at"><a :href="catalog.tool_usd_source_url" target="_blank" rel="noopener noreferrer">{{ catalog.tool_usd_source_url }}</a><small>核验 {{ dateTime(catalog.tool_usd_source_checked_at) }}</small></template><span v-else>未启用</span></dd></div>
      <div><dt>汇率来源</dt><dd><a :href="catalog.fx_source_url" target="_blank" rel="noopener noreferrer">{{ catalog.fx_source_url }}</a><small>核验 {{ dateTime(catalog.fx_source_checked_at) }}</small></dd></div>
      <div><dt>价格事实摘要</dt><dd><code>{{ catalog.source_sha256 }}</code></dd></div>
      <div><dt>汇率快照</dt><dd>¥{{ catalog.fx_cny_per_usd.toFixed(4) }} / USD</dd></div>
      <div><dt>积分收入基准</dt><dd>{{ money(catalog.credit_pack_price_fen) }} / {{ catalog.credit_pack_credits.toLocaleString() }} 积分</dd></div>
      <div><dt>创建 / 审批</dt><dd>#{{ catalog.created_by ?? '迁移基线' }} / {{ catalog.approved_by ?? '—' }}</dd></div>
    </dl>
    <div class="margin-grid" aria-label="Token 直采毛利估算">
      <div v-for="item in catalog.items" :key="item.model_name" class="margin-item">
        <strong>{{ item.model_name }}</strong>
        <span v-if="catalog.model_cny_source_url && catalog.model_cny_source_checked_at && item.provider_input_cny_micros_per_million != null && item.provider_output_cny_micros_per_million != null">输入 {{ margin(catalog.margin_bps[item.model_name]?.input_bps) }} · 输出 {{ margin(catalog.margin_bps[item.model_name]?.output_bps) }}<br />人民币输入 ¥{{ (item.provider_input_cny_micros_per_million / 1_000_000).toFixed(2) }} · 输出 ¥{{ (item.provider_output_cny_micros_per_million / 1_000_000).toFixed(2) }} / 百万 Token</span>
        <span v-else>人民币价格未核验，无法确认双币毛利</span>
      </div>
    </div>
    <div class="tool-margin-grid" aria-label="Search 与 Fetch 直采毛利估算">
      <div v-for="tool in toolNames" :key="tool.key" class="margin-item"><strong>{{ tool.label }}</strong><span v-if="catalog.tool_margin_bps[tool.key] !== null">成本 ¥{{ (catalog[tool.catalogCostField] / 1_000_000).toFixed(6) }} · 用户价 {{ catalog[tool.catalogPriceField] }} 毫积分 · 毛利 {{ margin(catalog.tool_margin_bps[tool.key]) }}</span><span v-else>未启用</span></div>
    </div>
    <p v-if="catalog.supplier_price_diff.increases.length" class="alert cost-alert" role="status">相对前一批准版本，检测到 {{ catalog.supplier_price_diff.increases.length }} 项供应商价格上涨；请核对调价是否同步保障 30% 毛利线。</p>
    <p v-if="catalog.tool_supplier_price_diff.increases.length" class="alert cost-alert" role="status">相对前一批准版本，检测到 {{ catalog.tool_supplier_price_diff.increases.length }} 项 Search/Fetch 供应商成本上涨；请核对工具单价是否仍保障 30% 毛利线。</p>
    <p v-else-if="catalog.supplier_price_diff.decreases.length" class="alert">相对前一批准版本，检测到 {{ catalog.supplier_price_diff.decreases.length }} 项供应商价格下降。</p>
    <p v-else class="muted">该版本没有高于或低于前一批准版本的供应商成本。</p>
    <div v-if="catalog.status === 'draft'" class="decision-box">
      <p v-if="approvalDeadline === null" class="hint" role="status">生效时间无效，无法批准。</p>
      <p v-else-if="!canApproveEffective" class="hint" role="status">审批已截止。请创建新的费率草稿。</p>
      <p v-else-if="!canDecide" class="hint warning">你是草稿创建人，不能审批本人版本；请另一位获授权的费率复核人审批。</p>
      <p v-else class="hint">审批截止 {{ dateTime(approvalDeadline) }}（北京时间）</p>
      <label v-if="canDecide" class="field decision-note">
        <span>拒绝原因（仅拒绝时使用）</span>
        <input
          :value="decisionNote"
          maxlength="500"
          placeholder="说明价格事实或毛利校验问题"
          :disabled="busy"
          @input="emit('update:decisionNote', ($event.target as HTMLInputElement).value.trim())"
        />
      </label>
      <div class="actions">
        <button v-if="canDecide" type="button" class="danger" :disabled="busy || !decisionNote.trim()" @click="emit('decide', 'reject')">拒绝草稿</button>
        <button v-if="canDecide" type="button" class="primary" :disabled="busy || !canApproveEffective" @click="emit('decide', 'approve')">批准计划费率</button>
      </div>
    </div>
    <div v-else-if="catalog.status === 'approved' && futureEffective" class="decision-box">
      <RouterLink to="/admin/billing-rate-reviews">前往费率复核</RouterLink>
    </div>
    <section class="events" :aria-label="`版本 ${catalog.id} 的审批事件`">
      <h4>审计事件</h4>
      <ol>
        <li v-for="(event, index) in catalog.events" :key="`${catalog.id}-${index}`">
          <strong>{{ eventLabel(event.action) }}</strong>
          <time>{{ dateTime(event.created_at) }}</time>
          <span>管理员 #{{ event.actor_id ?? '迁移' }} · {{ event.note }}</span>
        </li>
      </ol>
    </section>
  </article>
</template>

<script setup lang="ts">
import type { BillingRateCatalog } from '@/api/billing'
import { formatServerTime } from '@/utils/serverTime'

defineProps<{
  catalog: BillingRateCatalog
  statusLabel: string
  statusClass: string
  countdownText?: string
  approvalDeadline: number | null
  canApproveEffective: boolean
  canDecide: boolean
  futureEffective: boolean
  busy: boolean
  decisionNote: string
  toolNames: ReadonlyArray<{
    key: 'search' | 'fetch'
    label: string
    catalogCostField: 'tool_search_cost_cny_micros_per_success' | 'tool_fetch_cost_cny_micros_per_success'
    catalogPriceField: 'tool_search_price_milli_per_success' | 'tool_fetch_price_milli_per_success'
  }>
}>()

const emit = defineEmits<{
  'update:decisionNote': [value: string]
  decide: [action: 'approve' | 'reject']
}>()

function dateTime(value: string | number | null) {
  return formatServerTime(value, 'datetime', { fallback: '—' })
}
function money(fen: number) { return `¥${(fen / 100).toFixed(2)}` }
function margin(value?: number | null) { return typeof value === 'number' ? `${(value / 100).toFixed(2)}%` : '—' }
function eventLabel(action: string) {
  return ({ created: '草稿创建', approved: '版本批准', rejected: '草稿拒绝', canceled: '计划取消' } as Record<string, string>)[action] || action
}
</script>

<style scoped>
.panel { margin-bottom: 18px; padding: 18px; border: 1px solid #e5e8f0; border-radius: 14px; background: #fff; box-shadow: 0 5px 18px rgb(29 43 80 / 4%); }
.catalog-card { margin: 0 0 14px; }
.catalog-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; }
.catalog-head h3 { margin: 0 0 5px; font-size: 16px; }
.catalog-head p { margin: 0; max-width: 720px; color: #707891; font-size: 13px; line-height: 1.55; }
.catalog-title { display: flex; flex-wrap: wrap; align-items: center; gap: 9px; margin-bottom: 8px; }
.catalog-title code, .catalog-facts code { color: #626d8d; font-size: 11px; overflow-wrap: anywhere; }
.source-age { color: #7b8296; font-size: 11px; white-space: nowrap; }
.status-pill { display: inline-flex; align-items: center; padding: 4px 8px; border-radius: 999px; background: #f2f3f7; color: #5f6678; font-size: 11px; font-weight: 700; white-space: nowrap; }
.status-pill.active { background: #e9f7ef; color: #23784a; }
.status-pill.draft { background: #fff5dc; color: #8b6418; }
.status-pill.approved { background: #eaf0ff; color: #3c56a8; }
.status-pill.rejected, .status-pill.canceled { background: #fbecee; color: #a33b48; }
.countdown-chip { display: inline-flex; align-items: center; padding: 3px 8px; border-radius: 999px; background: #eef3ff; color: #3650a3; font-size: 11px; font-weight: 650; }
.catalog-facts { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 18px; margin: 16px 0; }
.catalog-facts > div { display: grid; gap: 4px; }
.catalog-facts dt { color: #717991; font-size: 12px; }
.catalog-facts dd { margin: 0; color: #404a62; font-size: 12px; overflow-wrap: anywhere; }
.catalog-facts a { color: #4057b2; }
.margin-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 9px; }
.tool-margin-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px; margin-top: 9px; }
.margin-item { display: grid; gap: 5px; padding: 10px; border-radius: 9px; background: #f7f8fc; }
.margin-item strong { font-size: 11px; overflow-wrap: anywhere; }
.margin-item span { color: #5f6c91; font-size: 12px; }
.alert, .muted, .hint { margin: 13px 0; color: #727b91; font-size: 12px; line-height: 1.5; }
.cost-alert { padding: 10px 12px; border-radius: 9px; background: #fff5df; color: #7a5a1e; }
.decision-box { display: grid; gap: 10px; margin-top: 14px; padding: 13px; border: 1px solid #e8eaf1; border-radius: 10px; background: #fafbfe; }
.field { display: grid; gap: 6px; color: #4d566e; font-size: 13px; font-weight: 650; }
.field input { width: 100%; min-width: 0; border: 1px solid #dce1ec; border-radius: 8px; padding: 9px 10px; color: #20243a; background: #fff; font: inherit; font-weight: 450; }
.decision-note { max-width: 680px; }
.actions { display: flex; flex-wrap: wrap; gap: 9px; }
button { min-height: 38px; padding: 8px 13px; border: 1px solid #d9deea; border-radius: 9px; background: #fff; color: #30384d; font: inherit; font-weight: 650; cursor: pointer; }
button:hover:not(:disabled) { border-color: #7a8bd1; color: #3347a5; }
button:disabled { cursor: not-allowed; opacity: .55; }
.primary { border-color: #4258bc; background: #4258bc; color: #fff; }
.primary:hover:not(:disabled) { color: #fff; background: #3449a6; }
.danger { border-color: #f0c6ca; color: #a5323d; background: #fff8f8; }
.events { margin-top: 17px; padding-top: 13px; border-top: 1px solid #edf0f5; }
.events h4 { margin: 0 0 9px; color: #59627a; font-size: 12px; }
.events ol { display: grid; gap: 8px; margin: 0; padding: 0; list-style: none; }
.events li { display: grid; grid-template-columns: auto auto 1fr; gap: 8px; color: #727b91; font-size: 11px; line-height: 1.45; }
.events li strong { color: #424d69; }
.events time { white-space: nowrap; }
.events span { overflow-wrap: anywhere; }
@media (max-width: 820px) { .margin-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }.catalog-head { display: grid; }.source-age { white-space: normal; } }
@media (max-width: 580px) { .catalog-facts, .tool-margin-grid { grid-template-columns: 1fr; }.margin-grid { grid-template-columns: 1fr; }.panel { padding: 14px; }.events li { grid-template-columns: auto 1fr; }.events span { grid-column: 1 / -1; } }
</style>

<style>
html.dark .catalog-card {
  background: var(--color-bg-card); border-color: var(--color-border-light); color: var(--color-text-primary);
}
html.dark .catalog-card :is(.panel, .field input, button) {
  background: var(--color-bg-card); border-color: var(--color-border-light); color: var(--color-text-primary);
}
html.dark .catalog-card :is(.margin-item, .decision-box, .status-pill) {
  background: var(--gray-100); border-color: var(--color-border-light); color: var(--color-text-regular);
}
html.dark .catalog-card :is(.catalog-facts dd, .events li strong) { color: var(--color-text-primary); }
</style>
