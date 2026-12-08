<template>
  <div class="error-recovery-card" role="alert">
    <div class="error-recovery-head">
      <el-icon class="error-recovery-icon"><WarningFilled /></el-icon>
      <div>
        <h3 class="error-recovery-title">{{ title }}</h3>
        <p class="error-recovery-detail">{{ detail || '请求暂时未能完成，请重试或让小菱协助排查。' }}</p>
      </div>
    </div>

    <details v-if="technicalDetail" class="error-recovery-tech">
      <summary>查看技术详情</summary>
      <pre>{{ technicalDetail }}</pre>
    </details>

    <div class="error-recovery-actions">
      <el-button type="primary" size="small" @click="emit('retry')">
        {{ retryLabel }}
      </el-button>
      <el-button v-if="showAskButler" size="small" @click="emit('ask-butler')">
        问小菱排查
      </el-button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { WarningFilled } from '@element-plus/icons-vue';

withDefaults(
  defineProps<{
    title?: string;
    detail?: string;
    technicalDetail?: string;
    retryLabel?: string;
    showAskButler?: boolean;
  }>(),
  {
    title: '加载未完成',
    detail: '',
    technicalDetail: '',
    retryLabel: '重试',
    showAskButler: true,
  },
);

const emit = defineEmits<{
  (e: 'retry'): void;
  (e: 'ask-butler'): void;
}>();
</script>

<style scoped lang="scss">
.error-recovery-card {
  border: 1px solid rgba(239, 68, 68, 0.28);
  border-radius: 12px;
  padding: 16px;
  background: rgba(254, 242, 242, 0.72);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.error-recovery-head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.error-recovery-icon {
  color: #dc2626;
  font-size: 20px;
  margin-top: 2px;
  flex-shrink: 0;
}

.error-recovery-title {
  margin: 0 0 4px;
  font-size: 14px;
  font-weight: 600;
  color: #991b1b;
}

.error-recovery-detail {
  margin: 0;
  font-size: 13px;
  color: #7f1d1d;
  line-height: 1.5;
}

.error-recovery-tech {
  font-size: 12px;
  color: #6b7280;

  summary {
    cursor: pointer;
    user-select: none;
  }

  pre {
    margin: 6px 0 0;
    padding: 8px 10px;
    border-radius: 8px;
    background: rgba(15, 23, 42, 0.05);
    white-space: pre-wrap;
    word-break: break-word;
    font-size: 12px;
  }
}

.error-recovery-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
</style>
