<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue'

const props = defineProps<{
  stepLabel?: string
  canStop?: boolean
}>()

const emit = defineEmits<{
  (e: 'stop'): void
}>()

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape' && props.canStop) {
    emit('stop')
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div class="xiaoling-action-overlay" role="status" aria-label="小菱正在操作页面">
    <div class="xiaoling-action-frame" aria-hidden="true"></div>
    <div class="xiaoling-action-pill">
      <span class="xiaoling-action-mouse" aria-hidden="true">🖱️</span>
      <span class="xiaoling-action-text">{{ stepLabel || '小菱正在操作页面…' }}</span>
      <button v-if="canStop" type="button" class="xiaoling-action-stop" @click="emit('stop')">
        停止 (Esc)
      </button>
    </div>
  </div>
</template>

<style scoped>
.xiaoling-action-overlay {
  position: fixed;
  inset: 0;
  z-index: var(--layer-agent-status);
  pointer-events: none;
}
.xiaoling-action-frame {
  position: absolute;
  inset: 0;
  border: 4px solid transparent;
  border-image: conic-gradient(
    from 0deg,
    #ff6b6b,
    #ffd166,
    #4cd97b,
    #4da3ff,
    #9b6bff,
    #ff6b6b
  ) 1;
  animation: xiaoling-frame-hue 4s linear infinite;
}
.xiaoling-action-pill {
  position: absolute;
  top: calc(var(--header-height) + 12px);
  right: 28px;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 9px 16px;
  border: 1px solid rgba(31, 35, 41, 0.08);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.94);
  box-shadow: 0 8px 24px rgba(31, 35, 41, 0.14);
  color: #1f2329;
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  white-space: nowrap;
}
.xiaoling-action-mouse {
  font-size: 18px;
  line-height: 1;
  animation: xiaoling-mouse-float 1.5s ease-in-out infinite;
}
.xiaoling-action-stop {
  margin-left: 4px;
  padding: 4px 10px;
  border: 1px solid rgba(213, 73, 65, 0.28);
  border-radius: 999px;
  background: rgba(213, 73, 65, 0.1);
  color: #c5342d;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.xiaoling-action-stop:hover {
  background: rgba(213, 73, 65, 0.18);
}
@keyframes xiaoling-frame-hue {
  to { filter: hue-rotate(360deg); }
}
@keyframes xiaoling-mouse-float {
  0%, 100% { transform: translateY(0); }
  50% { transform: translateY(-5px); }
}
@media (prefers-reduced-motion: reduce) {
  .xiaoling-action-frame,
  .xiaoling-action-mouse { animation: none; }
}
</style>

<style>
html.dark .xiaoling-action-pill {
  background: rgba(28, 30, 38, 0.95);
  border-color: rgba(255, 255, 255, 0.12);
  color: #f3f4f6;
}
html.dark .xiaoling-action-stop {
  background: rgba(239, 68, 68, 0.18);
  border-color: rgba(239, 68, 68, 0.35);
  color: #fca5a5;
}
</style>
