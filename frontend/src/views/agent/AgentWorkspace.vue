<script setup lang="ts">
import { computed, defineAsyncComponent } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useUserStore } from '@/stores/user'

const AgentCenter = defineAsyncComponent(() => import('./AgentCenter.vue'))
const AgentStudio = defineAsyncComponent(() => import('./AgentStudio.vue'))

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()

type Section = 'directory' | 'studio'

const canDirectory = computed(() => userStore.hasPermission('agent:view') || userStore.isAdmin())
const canStudio = computed(() => {
  const role = userStore.profile?.role
  const rolesMatch = userStore.roles.length === 0 || (userStore.roles.length === 1 && userStore.hasRole(role || ''))
  if (!rolesMatch) return false
  if (userStore.isAdmin()) return true
  return role === 'reviewer' && userStore.hasPermission('agent_asset:create')
})
const section = computed<Section>(() => {
  if (route.query.section === 'studio' && canStudio.value) return 'studio'
  if (canDirectory.value) return 'directory'
  return 'studio'
})

function selectSection(value: string | number): void {
  const nextSection: Section = value === 'studio' ? 'studio' : 'directory'
  void router.replace({ path: '/agents', query: nextSection === 'directory' ? {} : { section: nextSection } })
}
</script>

<template>
  <div class="workspace-page" data-xiaoling-page="/agents" :data-xiaoling-section="section === 'directory' && canDirectory ? 'directory' : canStudio ? 'studio' : ''">
    <header class="workspace-head">
      <div>
        <h2>Agent 工作台</h2>
      </div>
      <el-tabs :model-value="section" @tab-change="selectSection">
        <el-tab-pane v-if="canDirectory" label="Agent 目录" name="directory" />
        <el-tab-pane v-if="canStudio" label="创建与测试" name="studio" />
      </el-tabs>
    </header>

    <AgentCenter v-if="section === 'directory' && canDirectory" />
    <AgentStudio v-else-if="canStudio" />
    <el-empty v-else description="当前账号没有可访问的 Agent 功能" />
  </div>
</template>

<style scoped>
.workspace-page { min-width: 0; }
.workspace-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; margin-bottom: 16px; }
.workspace-head h2 { margin: 0; }
@media (max-width: 760px) {
  .workspace-head { align-items: stretch; flex-direction: column; gap: 8px; }
}
</style>
