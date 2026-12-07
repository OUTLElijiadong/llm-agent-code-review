<template>
  <div class="prism-list-skeleton" aria-busy="true" :aria-label="label">
    <div v-for="n in rows" :key="n" class="prism-sk-card">
      <div class="prism-sk-line prism-sk-title" />
      <div class="prism-sk-line prism-sk-sub" />
    </div>
  </div>
</template>

<script setup lang="ts">
withDefaults(defineProps<{
  rows?: number
  label?: string
}>(), {
  rows: 4,
  label: '正在加载列表内容',
})
</script>

<style scoped lang="scss">
.prism-list-skeleton {
  display: grid;
  gap: 10px;
  padding: 4px 0;
}

.prism-sk-card {
  display: grid;
  gap: 8px;
  padding: 14px 16px;
  border-radius: 10px;
  border: 1px solid var(--border-subtle, var(--el-border-color-lighter));
  background: var(--color-bg-card, var(--el-bg-color));
}

.prism-sk-line {
  height: 14px;
  border-radius: 6px;
  background: linear-gradient(90deg, var(--gray-100) 25%, var(--gray-200) 50%, var(--gray-100) 75%);
  background-size: 200% 100%;
  animation: prismSkShimmer 1.35s ease infinite;
}

.prism-sk-title {
  width: 48%;
  height: 16px;
}

.prism-sk-sub {
  width: 72%;
  height: 12px;
}

@keyframes prismSkShimmer {
  0% { background-position: 200% 0; }
  100% { background-position: -200% 0; }
}

@media (prefers-reduced-motion: reduce) {
  .prism-sk-line { animation: none; }
}
</style>
