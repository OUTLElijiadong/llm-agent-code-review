<template>
  <div v-if="offline" class="network-status-banner" role="status" aria-live="polite">
    网络连接已断开，正在等待网络恢复…（网络恢复后页面将自动同步最新状态）
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'

const offline = ref(typeof navigator !== 'undefined' ? navigator.onLine === false : false)

function handleOffline(): void {
  offline.value = true
}

function handleOnline(): void {
  if (offline.value) {
    offline.value = false
    ElMessage.success('网络已恢复连接')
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
  padding: 7px 16px;
  background: rgba(245, 158, 11, 0.14);
  border-bottom: 1px solid rgba(245, 158, 11, 0.34);
  color: var(--el-color-warning-dark-2, #92400e);
  font-size: 12.5px;
  font-weight: 500;
  text-align: center;
}

:global(html.dark) .network-status-banner {
  color: #fcd34d;
  background: rgba(245, 158, 11, 0.16);
}
</style>
