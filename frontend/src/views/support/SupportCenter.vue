<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useUserStore } from '@/stores/user'

import MaintenanceCenter from './MaintenanceCenter.vue'
import FeedbackCenter from './FeedbackCenter.vue'

type SupportSection = 'maintenance' | 'feedback'

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()

function sectionFromQuery(value: unknown): SupportSection {
  return value === 'feedback' ? 'feedback' : 'maintenance'
}

const activeSection = computed(() => sectionFromQuery(route.query.section))

function changeSection(value: string | number): void {
  const section = sectionFromQuery(value)
  void router.replace({ query: { ...route.query, section } })
}
</script>

<template>
  <div class="support-center" data-xiaoling-page="/support" :data-xiaoling-section="activeSection">
    <h1 v-if="!userStore.isAdmin()" class="support-title">支持中心</h1>

    <el-tabs :model-value="activeSection" class="support-tabs" @update:model-value="changeSection">
      <el-tab-pane name="maintenance" label="支持工单">
        <MaintenanceCenter :active="activeSection === 'maintenance'" />
      </el-tab-pane>
      <el-tab-pane name="feedback" label="意见反馈">
        <FeedbackCenter :active="activeSection === 'feedback'" />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<style scoped>
.support-center { min-width: 0; }
.support-title { margin: 0 0 12px; font-size: 28px; }
.support-tabs :deep(.el-tab-pane) { padding-top: 2px; }
@media (max-width: 680px) {
  .support-title { font-size: 24px; }
}
</style>
