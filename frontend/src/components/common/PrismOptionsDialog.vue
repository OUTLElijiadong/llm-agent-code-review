<script setup lang="ts">
import { ElDialog } from 'element-plus/es/components/dialog/index'

const props = defineProps<{
  modelValue: boolean
  title: string
  busy?: boolean
}>()

const emit = defineEmits<{ 'update:modelValue': [visible: boolean] }>()

function closeFromCollapsedChoice(event: KeyboardEvent) {
  if (props.busy || event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
  const input = event.target
  if (!(input instanceof HTMLElement)
    || input.getAttribute('role') !== 'combobox'
    || input.getAttribute('aria-expanded') !== 'false') return
  // Select 会拦截 Escape。其选项展开时仍由 Select 处理。
  event.preventDefault()
  event.stopPropagation()
  emit('update:modelValue', false)
}
</script>

<template>
  <ElDialog
    :model-value="modelValue"
    :title="title"
    :close-on-click-modal="false"
    :close-on-press-escape="!busy"
    :show-close="!busy"
    width="min(440px, calc(100vw - 24px))"
    align-center
    append-to-body
    class="prism-options-dialog"
    @update:model-value="$emit('update:modelValue', $event)"
  >
    <div :aria-busy="busy || undefined" @keydown.capture="closeFromCollapsedChoice">
      <slot />
    </div>
    <template v-if="$slots.footer" #footer>
      <div class="prism-options-actions">
        <slot name="footer" />
      </div>
    </template>
  </ElDialog>
</template>

<style>
.prism-options-dialog.el-dialog {
  --prism-options-padding: clamp(16px, 3vw, 24px);
  display: flex;
  flex-direction: column;
  max-height: calc(100vh - 24px);
  max-height: calc(100dvh - 24px);
  padding: 0;
  overflow: hidden;
  border: 1px solid var(--surface-border, var(--el-border-color-lighter));
  border-radius: 16px;
}

.prism-options-dialog .el-dialog__header,
.prism-options-dialog .el-dialog__footer {
  flex: none;
  padding: 14px var(--prism-options-padding);
}

.prism-options-dialog .el-dialog__header {
  padding-inline-end: calc(var(--prism-options-padding) + 28px);
  border-bottom: 1px solid var(--surface-border, var(--el-border-color-lighter));
}

.prism-options-dialog .el-dialog__title {
  overflow-wrap: anywhere;
  font-size: 1rem;
  font-weight: 600;
}

.prism-options-dialog .el-dialog__body {
  min-width: 0;
  min-height: 0;
  padding: var(--prism-options-padding);
  overflow: auto;
  overflow-wrap: anywhere;
  overscroll-behavior: contain;
}

.prism-options-dialog .el-dialog__footer {
  border-top: 1px solid var(--surface-border, var(--el-border-color-lighter));
}

.prism-options-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.prism-options-actions > .el-button + .el-button {
  margin-inline-start: 0;
}
</style>
