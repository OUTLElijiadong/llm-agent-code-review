<template>
  <section class="platform-cost-panel" aria-labelledby="platform-cost-title">
    <header class="panel-head">
      <div>
        <h3 id="platform-cost-title">平台承担</h3>
        <p>不扣个人或企业额度</p>
      </div>
      <span class="period">{{ usage.start_date }} 至 {{ usage.end_date }} · UTC</span>
    </header>

    <div v-if="usage.calls === 0" class="empty-state" role="status">统计周期内暂无平台调用</div>
    <template v-else>
      <div class="metrics">
        <section><span>已确认 Token</span><strong>{{ count(usage.total_tokens) }}</strong></section>
        <section><span>已结算成本</span><strong>¥{{ yuan(usage.actual_cost_cny_micros) }}</strong></section>
        <section><span>用量未知</span><strong>{{ count(usage.unknown_calls) }}</strong></section>
        <section><span>待核对</span><strong>{{ count(usage.pending_calls) }}</strong></section>
      </div>
      <div ref="chartElement" class="chart" role="img" aria-label="平台承担调用的每日 Token 趋势；未结算日期会标为未知" />
      <details class="details">
        <summary>每日明细</summary>
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th scope="col">日期（UTC）</th><th scope="col">Token</th><th scope="col">调用</th><th scope="col">未知</th><th scope="col">待核对</th><th scope="col">已结算成本</th></tr>
            </thead>
            <tbody>
              <tr v-for="day in [...usage.daily].reverse()" :key="day.date">
                <th scope="row">{{ day.date }}</th>
                <td>{{ count(day.tokens) }}</td>
                <td>{{ count(day.calls) }}</td>
                <td>{{ count(day.unknown_calls) }}</td>
                <td>{{ count(day.pending_calls) }}</td>
                <td>¥{{ yuan(day.actual_cost_cny_micros) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </details>
    </template>
  </section>
</template>

<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import type { PlatformCostUsageTrend } from '@/api/adminOverview'

echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer])

const props = defineProps<{ usage: PlatformCostUsageTrend }>()
const chartElement = ref<HTMLElement | null>(null)
let chart: echarts.EChartsType | null = null
let observer: ResizeObserver | null = null
const count = (value: number | null) => value == null ? '未知' : value.toLocaleString('zh-CN')
const yuan = (micros: number) => (micros / 1_000_000).toLocaleString('zh-CN', {
  minimumFractionDigits: 0,
  maximumFractionDigits: 6,
})

function renderChart(): void {
  if (!chartElement.value || props.usage.calls === 0) return
  chart ??= echarts.init(chartElement.value)
  chart.setOption({
    grid: { left: 58, right: 20, top: 24, bottom: 42 },
    tooltip: {
      trigger: 'axis',
      formatter: (items: unknown) => {
        const item = Array.isArray(items) ? items[0] as { dataIndex?: number } | undefined : undefined
        const day = item?.dataIndex == null ? undefined : props.usage.daily[item.dataIndex]
        if (!day) return ''
        return `${day.date}<br/>Token：${count(day.tokens)}<br/>调用：${count(day.calls)}<br/>未知：${count(day.unknown_calls)} · 待核对：${count(day.pending_calls)}`
      },
    },
    xAxis: { type: 'category', data: props.usage.daily.map((day) => day.date.slice(5)), boundaryGap: false },
    yAxis: { type: 'value', minInterval: 1 },
    series: [{
      type: 'line',
      smooth: true,
      connectNulls: false,
      data: props.usage.daily.map((day) => day.tokens),
      lineStyle: { color: '#625bf6', width: 2.5 },
      itemStyle: { color: '#625bf6' },
      areaStyle: { color: 'rgba(98,91,246,.10)' },
    }],
  })
}

watch(() => props.usage, async () => {
  await nextTick()
  renderChart()
}, { deep: true })
onMounted(async () => {
  await nextTick()
  renderChart()
  if (chartElement.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => chart?.resize())
    observer.observe(chartElement.value)
  }
})
onBeforeUnmount(() => {
  observer?.disconnect()
  chart?.dispose()
  chart = null
})
</script>

<style scoped>
.platform-cost-panel { margin-top: 16px; padding: 20px; background: #fff; border: 1px solid #e9eaf3; border-radius: 14px; }
.panel-head { display:flex; align-items:center; justify-content:space-between; gap:16px; }
.panel-head h3 { margin:0; color:#20243a; font-size:17px; }
.panel-head p, .period { margin:5px 0 0; color:#69718a; font-size:13px; }
.period { white-space:nowrap; }
.metrics { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:16px; margin:20px 0 8px; }
.metrics section { min-width:0; padding:10px 0; border-bottom:1px solid #e9eaf3; }
.metrics span { display:block; color:#69718a; font-size:13px; }
.metrics strong { display:block; margin-top:7px; color:#20243a; font-size:21px; overflow-wrap:anywhere; }
.chart { width:100%; height:230px; }
.details { border-top:1px solid #e9eaf3; padding-top:12px; }
.details summary { cursor:pointer; color:#414765; font-size:13px; font-weight:600; }
.table-wrap { margin-top:10px; max-height:320px; overflow:auto; }
table { width:100%; border-collapse:collapse; text-align:left; font-size:13px; }
th, td { padding:9px 11px; border-bottom:1px solid #eef0f5; white-space:nowrap; }
thead th { color:#69718a; font-weight:500; }
.empty-state { margin-top:16px; padding:20px 0; color:#69718a; font-size:14px; }
@media (max-width:700px) {
  .platform-cost-panel { padding:16px; }
  .metrics { grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px 16px; }
  .panel-head { align-items:flex-start; flex-direction:column; gap:4px; }
  .period { white-space:normal; }
}
</style>
