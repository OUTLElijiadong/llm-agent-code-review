<script setup lang="ts">
import { ref } from 'vue'

defineProps<{
  title: string
  empty: string
  hasItems: boolean
  loading: boolean
  busy: boolean
  error: string
  message: string
}>()

defineEmits<{ refresh: [] }>()

const queue = ref<HTMLElement | null>(null)

function focusQueue(): void {
  queue.value?.focus({ preventScroll: true })
}

defineExpose({ focusQueue })
</script>

<template>
  <main ref="queue" class="review-queue" :aria-label="title" :aria-busy="loading || busy" tabindex="-1">
    <header class="review-toolbar">
      <h1>{{ title }}</h1>
      <button type="button" data-action="refresh" :disabled="loading || busy" @click="$emit('refresh')">
        刷新
      </button>
    </header>
    <p v-if="message" class="review-message" role="status">{{ message }}</p>
    <p v-if="error" class="review-message review-error" role="alert">{{ error }}</p>
    <p v-else-if="!hasItems" class="review-empty" role="status">{{ loading ? '正在加载…' : empty }}</p>
    <slot />
  </main>
</template>

<style scoped>
.review-queue {
  max-width: 1100px;
  margin-inline: auto;
  padding: 24px;
}

.review-toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-block-end: 12px;
}

.review-toolbar h1 { margin: 0; }
.review-toolbar button { margin-inline-start: auto; }

.review-message,
.review-empty {
  margin: 0 0 12px;
  border: 1px solid var(--surface-border, var(--el-border-color));
  border-radius: var(--r-md, 8px);
  color: var(--el-text-color-secondary);
  background: var(--surface-1, var(--el-bg-color));
}

.review-message { padding: 12px 14px; }
.review-error { color: var(--el-color-danger); }

.review-empty {
  display: grid;
  place-items: center;
  min-height: 112px;
  padding: 16px;
  text-align: center;
}

.review-queue :deep(.review-layout) {
  display: grid;
  align-items: start;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
}

.review-queue :deep(.review-layout.has-detail) {
  grid-template-columns: minmax(180px, 260px) minmax(0, 1fr);
}

.review-queue :deep(.review-layout > section) {
  box-sizing: border-box;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--surface-border, var(--el-border-color));
  border-radius: var(--r-md, 8px);
  background: var(--surface-1, var(--el-bg-color));
}

.review-queue :deep(h2) { margin-block-start: 0; }

.review-queue :deep(.review-row) {
  display: block;
  width: 100%;
  margin-bottom: 6px;
  text-align: start;
}

.review-queue :deep(.review-row[aria-pressed='true']) {
  border-color: var(--el-color-primary);
}

.review-queue :deep(.review-row small) {
  display: block;
  margin-top: 4px;
  color: var(--el-text-color-secondary);
  overflow-wrap: anywhere;
}

.review-queue :deep(dl) {
  display: grid;
  grid-template-columns: 110px minmax(0, 1fr);
  gap: 10px;
}

.review-queue :deep(dd) { margin: 0; overflow-wrap: anywhere; }

.review-queue :deep(.actions) {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.review-queue :deep(button),
.review-queue :deep(textarea) {
  padding: 8px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  font: inherit;
}

.review-queue :deep(textarea) {
  display: block;
  box-sizing: border-box;
  width: 100%;
  margin: 8px 0;
}

.review-queue :deep(button:focus-visible),
.review-queue :deep(textarea:focus-visible) {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}

.review-queue :deep(button:disabled) { opacity: .5; }

@media (max-width: 760px) {
  .review-queue { padding: 14px; }
  .review-queue :deep(.review-layout.has-detail) { grid-template-columns: minmax(0, 1fr); }
  .review-queue :deep(button) { min-height: 44px; }
}

@media (max-width: 440px) {
  .review-queue :deep(dl) { grid-template-columns: 84px minmax(0, 1fr); }
}
</style>
