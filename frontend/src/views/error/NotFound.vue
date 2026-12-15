<script setup lang="ts">
import { RouterLink, useRouter } from 'vue-router'

const router = useRouter()

function goHome() {
  router.push('/')
}

function goBack() {
  router.back()
}
</script>

<template>
  <main class="not-found-page">
    <div class="not-found-content">
      <RouterLink to="/" class="not-found-brand">
        <span class="prism-mark" aria-hidden="true"></span>
        <span>Prism · 棱镜</span>
      </RouterLink>
      <h1 class="not-found-code">404</h1>
      <p class="not-found-title">页面未找到</p>
      <p class="not-found-desc">抱歉，您访问的页面不存在或已被移除</p>
      <div class="not-found-actions">
        <el-button type="primary" size="large" class="not-found-primary-btn" @click="goHome">返回首页</el-button>
        <el-button size="large" class="not-found-secondary-btn" @click="goBack">返回上一页</el-button>
      </div>
    </div>
  </main>
</template>

<style scoped lang="scss">
.not-found-page {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  min-height: 100vh;
  background: var(--color-bg-page);
}

.not-found-content {
  text-align: center;
  padding: 24px;
}

.not-found-brand {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  margin-bottom: 12px;
  color: var(--color-text-primary);
  text-decoration: none;
  font-weight: 600;
  font-size: 15px;
}

.not-found-brand:hover {
  text-decoration: underline;
}

.prism-mark {
  width: 24px;
  height: 24px;
  border-radius: 7px;
  background: conic-gradient(from 210deg, #5b58e8, #25a5c4, #4fb87a, #9f7aea, #5b58e8);
}

.not-found-code {
  font-size: 120px;
  font-weight: 700;
  color: var(--color-primary);
  line-height: 1;
  margin-bottom: var(--spacing-base);
}

.not-found-title {
  font-size: var(--font-size-xxl);
  font-weight: 600;
  color: var(--color-text-primary);
  margin-bottom: var(--spacing-md);
}

.not-found-desc {
  font-size: var(--font-size-base);
  color: var(--color-text-secondary);
  margin-bottom: var(--spacing-xl);
}

.not-found-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing-md);
  justify-content: center;
}

.not-found-actions :deep(.el-button) {
  min-height: 44px;
  min-width: 120px;
}

.not-found-primary-btn {
  --el-button-bg-color: #5b58e8;
  --el-button-border-color: #5b58e8;
  --el-button-text-color: #ffffff;
  --el-button-hover-bg-color: #4f46e5;
  --el-button-hover-border-color: #4f46e5;
  --el-button-hover-text-color: #ffffff;
}
</style>

<style lang="scss">
html.dark .not-found-page {
  background: #0f1219;
  color: #f1f5f9;

  .not-found-brand,
  .not-found-title {
    color: #f8fafc;
  }

  .not-found-desc {
    color: #cbd5e1;
  }

  .not-found-secondary-btn {
    background: #1e293b;
    border-color: rgba(148, 163, 184, 0.35);
    color: #e2e8f0;
  }

  .not-found-secondary-btn:hover {
    background: #334155;
    border-color: rgba(148, 163, 184, 0.55);
    color: #ffffff;
  }
}
</style>
