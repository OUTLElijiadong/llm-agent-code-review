<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'

const visible = ref(false)
const finishing = ref(false)
let showDelayTimer: number | undefined
let hideTimer: number | undefined

function handleActivity(event: Event): void {
  const pending = Number((event as CustomEvent<{ pending?: number }>).detail?.pending ?? 0)
  if (pending > 0) {
    if (hideTimer !== undefined) {
      window.clearTimeout(hideTimer)
      hideTimer = undefined
    }
    finishing.value = false
    if (!visible.value && showDelayTimer === undefined) {
      showDelayTimer = window.setTimeout(() => {
        showDelayTimer = undefined
        visible.value = true
      }, 240)
    }
    return
  }

  if (showDelayTimer !== undefined) {
    window.clearTimeout(showDelayTimer)
    showDelayTimer = undefined
  }
  if (visible.value) {
    finishing.value = true
    hideTimer = window.setTimeout(() => {
      hideTimer = undefined
      visible.value = false
      finishing.value = false
    }, 260)
  }
}

onMounted(() => {
  window.addEventListener('prism:http-activity', handleActivity)
})

onBeforeUnmount(() => {
  window.removeEventListener('prism:http-activity', handleActivity)
  if (showDelayTimer !== undefined) window.clearTimeout(showDelayTimer)
  if (hideTimer !== undefined) window.clearTimeout(hideTimer)
})
</script>

<template>
  <div
    class="prism-top-progress"
    :class="{ 'is-active': visible, 'is-finishing': finishing }"
    role="progressbar"
    aria-label="页面请求进度"
    :aria-hidden="!visible"
  >
    <span class="prism-top-progress-bar"></span>
  </div>
</template>

<style scoped lang="scss">
.prism-top-progress {
  position: relative;
  height: 2px;
  width: 100%;
  overflow: hidden;
  pointer-events: none;
  opacity: 0;
  transition: opacity 0.16s ease;
  flex-shrink: 0;
}

.prism-top-progress.is-active {
  opacity: 1;
}

.prism-top-progress-bar {
  display: block;
  height: 100%;
  width: 38%;
  border-radius: 999px;
  background: linear-gradient(90deg, transparent, var(--el-color-primary, #2563eb), #38bdf8);
  animation: prism-progress-sweep 1.15s ease-in-out infinite;
}

.prism-top-progress.is-finishing .prism-top-progress-bar {
  width: 100%;
  animation: none;
  transition: width 0.2s ease;
}

@keyframes prism-progress-sweep {
  0% { transform: translateX(-110%); }
  100% { transform: translateX(310%); }
}

@media (prefers-reduced-motion: reduce) {
  .prism-top-progress-bar {
    width: 100%;
    animation: none;
    opacity: 0.72;
  }
}
</style>
