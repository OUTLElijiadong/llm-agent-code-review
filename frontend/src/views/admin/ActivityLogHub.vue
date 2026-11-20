<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { useRoute } from 'vue-router'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'

type ActivityLogType = 'ai' | 'operations'

const AiLogList = defineAsyncComponent(() => import('./AiLogList.vue'))
const SystemAudit = defineAsyncComponent(() => import('./SystemAudit.vue'))
const route = useRoute()
const dialogVisible = ref(false)
const logTypes: { value: ActivityLogType; label: string }[] = [
  { value: 'operations', label: '操作审计' },
  { value: 'ai', label: 'AI 调用日志' },
]

const activeType = computed<ActivityLogType>(() =>
  route.query.logType === 'ai' || (route.query.logType !== 'operations' && route.query.section === 'ai-logs')
    ? 'ai'
    : 'operations',
)
const activeLabel = computed(() => logTypes.find(option => option.value === activeType.value)?.label)
const activeComponent = computed(() => activeType.value === 'ai' ? AiLogList : SystemAudit)

function logLocation(logType: ActivityLogType) {
  return { path: route.path, query: { ...route.query, section: 'logs', logType }, hash: route.hash }
}
</script>

<template>
  <section class="activity-log-hub" :aria-label="activeLabel">
    <button
      type="button"
      class="log-type-trigger"
      :aria-label="`切换日志类型，当前：${activeLabel}`"
      aria-haspopup="dialog"
      :aria-expanded="dialogVisible"
      @click="dialogVisible = true"
    >
      {{ activeLabel }}
      <span class="log-type-chevron" aria-hidden="true" />
    </button>
    <PrismOptionsDialog v-model="dialogVisible" title="切换日志类型">
      <nav class="log-type-links" aria-label="日志类型">
        <RouterLink
          v-for="option in logTypes"
          :key="option.value"
          :to="logLocation(option.value)"
          :aria-current-value="option.value === activeType ? 'page' : 'false'"
          @click="dialogVisible = false"
        >{{ option.label }}</RouterLink>
      </nav>
    </PrismOptionsDialog>
    <component :is="activeComponent" embedded />
  </section>
</template>

<style scoped>
.activity-log-hub { min-width: 0; }

.log-type-trigger, .log-type-links a {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
  padding: 8px 12px;
  font: inherit;
  color: var(--el-text-color-primary);
  background: var(--el-fill-color-blank);
  border: 1px solid var(--el-border-color);
  border-radius: 8px;
  text-decoration: none;
}

.log-type-trigger { cursor: pointer; margin-bottom: 12px; }
.log-type-trigger:hover, .log-type-links a:hover { background: var(--el-fill-color-light); }
.log-type-chevron {
  width: 7px;
  height: 7px;
  margin-bottom: 4px;
  border: solid currentColor;
  border-width: 0 1px 1px 0;
  transform: rotate(45deg);
}
.log-type-links { display: grid; gap: 8px; }
.log-type-links a[aria-current="page"] {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary-light-5);
  background: var(--el-color-primary-light-9);
}
</style>
