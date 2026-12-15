<template>
  <div v-if="offline" class="network-status-banner" role="status" aria-live="polite">
    <span>网络连接已断开，正在等待网络恢复…（恢复后将自动同步最新状态）</span>
    <button type="button" class="network-retry-btn" :disabled="probing" @click="probeConnection">
      {{ probing ? '正在检测…' : '立即重试' }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'

const offline = ref(typeof navigator !== 'undefined' ? navigator.onLine === false : false)
const probing = ref(false)

function handleOffline(): void {
  offline.value = true
}

function handleOnline(): void {
  if (offline.value) {
    offline.value = false
    ElMessage.success('网络已恢复连接')
    window.dispatchEvent(new Event('prism:network-reconnected'))
  }
}

async function probeConnection(): Promise<void> {
  if (probing.value) return
  probing.value = true
  try {
    const res = await fetch('/healthz', { cache: 'no-store' })
    if (res.ok) {
      handleOnline()
      return
    }
    ElMessage.warning('服务暂不可达，请稍后再试')
  } catch {
    ElMessage.warning('仍未检测到可用网络连接')
  } finally {
    probing.value = false
  }
}

onMounted(() => {
  window.addEventListener('offline', handleOffline)
  window.addEventListener('online', handleOnline)
})

onBeforeUnmount(() => {
  window.removeEventListener('offline', handleOffline)
  window.removeEventListener('online', handleOnline)
})
</script>

<style scoped lang="scss">
.network-status-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 7px 16px;
  background: rgba(245, 158, 11, 0.14);
  border-bottom: 1px solid rgba(245, 158, 11, 0.34);
  color: var(--el-color-warning-dark-2, #92400e);
  font-size: 12.5px;
  font-weight: 500;
  text-align: center;
}

.network-retry-btn {
  padding: 3px 10px;
  border-radius: 999px;
  border: 1px solid currentColor;
  background: transparent;
  color: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.network-retry-btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
</style>

<style>
html.dark .network-status-banner {
  color: #fcd34d;
  background: rgba(245, 158, 11, 0.16);
}
</style>
