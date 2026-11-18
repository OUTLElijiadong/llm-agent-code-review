<script setup lang="ts">
import { computed, ref, shallowRef, watch, type Component } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useUserStore } from '@/stores/user'
import { isKnownAdminSection, resolveAdminSection, sectionQuery, type AdminCenterDomain } from '@/utils/adminUnifiedNavigation'

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()

const domain = computed<AdminCenterDomain>(() => {
  const value = String(route.meta.unifiedDomain || route.path.split('/').filter(Boolean).pop() || 'agents')
  return ['agents', 'operations', 'access', 'platform'].includes(value) ? value as AdminCenterDomain : 'agents'
})

interface Tab {
  name: string
  label: string
  load: () => Promise<{ default: Component }>
  superAdmin?: boolean
}

type LoadState = 'loading' | 'ready' | 'timeout' | 'error'
const TAB_TIMEOUT_MS = 12_000
const tabs: Record<AdminCenterDomain, Tab[]> = {
  agents: [
    { name: 'agents', label: 'Agent目录', load: () => import('./AgentGovernance.vue') },
    { name: 'studio', label: '创建与测试', load: () => import('@/views/agent/AgentStudio.vue') },
    { name: 'approvals', label: '审批中心', load: () => import('./ApprovalHub.vue') },
    { name: 'evolution', label: '自进化', load: () => import('./EvolutionCenter.vue') },
    { name: 'knowledge', label: '知识与记忆', load: () => import('./KnowledgeGovernance.vue') },
    { name: 'skills', label: 'Skill', load: () => import('./SkillManager.vue') },
  ],
  operations: [
    { name: 'overview', label: '运行总览', load: () => import('./AdminOverview.vue') },
    { name: 'policies', label: '策略', load: () => import('./PolicyCenter.vue') },
    { name: 'copilot-security', label: '小菱安全', load: () => import('./CopilotSecurityCenter.vue') },
    { name: 'tools', label: '工具权限', load: () => import('./ToolGovernance.vue') },
    { name: 'jobs', label: '任务调度', load: () => import('./JobCenter.vue') },
    { name: 'observability', label: '监控告警', load: () => import('./ObservabilityCenter.vue') },
    { name: 'logs', label: '日志与审计', load: () => import('./ActivityLogHub.vue') },
    { name: 'pentest-evidence', label: '渗透执行核查', load: () => import('./PentestEvidence.vue'), superAdmin: true },
    { name: 'rewards', label: '奖惩趋势', load: () => import('./RewardCenter.vue') },
    { name: 'rollback', label: '版本回退', load: () => import('./RollbackCenter.vue') },
  ],
  access: [
    { name: 'users', label: '用户管理', load: () => import('./UserManage.vue') },
    { name: 'roles', label: '角色管理', load: () => import('./RoleManage.vue') },
    { name: 'permissions', label: '权限点', load: () => import('./PermissionList.vue') },
  ],
  platform: [
    { name: 'beta-codes', label: '内测码', load: () => import('./BetaCodeAdmin.vue') },
    { name: 'report-templates', label: '报告模板', load: () => import('@/views/report/ReportTemplateManage.vue') },
    { name: 'llm', label: '大模型', load: () => import('./LlmConfig.vue'), superAdmin: true },
    { name: 'embedding', label: 'RAG嵌入', load: () => import('./EmbeddingConfig.vue'), superAdmin: true },
    { name: 'mcp-workers', label: 'MCP与沙箱节点', load: () => import('./McpWorkerGovernance.vue'), superAdmin: true },
  ],
}

const visibleTabs = computed(() => tabs[domain.value].filter((tab) => !tab.superAdmin || userStore.isSuperAdmin()))
const activeName = computed(() => {
  const requested = String(route.query.section || '')
  const alias = resolveAdminSection(domain.value, requested)
  return isKnownAdminSection(domain.value, requested) && visibleTabs.value.some((tab) => tab.name === alias)
    ? alias : visibleTabs.value[0]?.name || ''
})
const activeTab = computed(() => visibleTabs.value.find((tab) => tab.name === activeName.value))
const defaultTab = computed(() => visibleTabs.value[0])
const canReturn = computed(() => Boolean(defaultTab.value && activeTab.value !== defaultTab.value))
const view = shallowRef<Component>()
const loadState = ref<LoadState>('loading')
const retries = ref(0)
const showReload = computed(() => retries.value > 0 && ['error', 'timeout'].includes(loadState.value))

watch(activeTab, () => { retries.value = 0 }, { flush: 'sync' })
watch([activeTab, retries], ([tab], _previous, onCleanup) => {
  view.value = undefined
  loadState.value = 'loading'
  if (!tab) return

  let pending = true
  function finish(result: LoadState, component?: Component): void {
    if (!pending) return
    pending = false
    clearTimeout(timer)
    loadState.value = result
    view.value = component
  }
  const timer = setTimeout(() => finish('timeout'), TAB_TIMEOUT_MS)
  onCleanup(() => {
    pending = false
    clearTimeout(timer)
  })
  void tab.load().then(
    ({ default: component }) => finish(component ? 'ready' : 'error', component),
    () => finish('error'),
  )
}, { immediate: true })

function selectTab(value: string | number): void {
  const section = String(value)
  if (!visibleTabs.value.some(tab => tab.name === resolveAdminSection(domain.value, section))) return
  if (route.query.section === section) return
  void router.push({ path: route.path, query: sectionQuery(route.query, section) })
}

function returnToDefault(): void {
  if (defaultTab.value) selectTab(defaultTab.value.name)
}

function reloadPage(): void {
  window.location.reload()
}
</script>

<template>
  <div class="unified-center" :data-xiaoling-page="route.path" :data-xiaoling-section="activeName">
    <header class="unified-head">
      <el-tabs :model-value="activeName" @tab-change="selectTab">
        <el-tab-pane v-for="tab in visibleTabs" :key="tab.name" :label="tab.label" :name="tab.name" />
      </el-tabs>
    </header>
    <div v-if="activeTab" class="unified-content">
      <button v-if="canReturn" type="button" class="return-link" @click="returnToDefault">
        <span aria-hidden="true">←</span> {{ defaultTab?.label }}
      </button>
      <component :is="view" v-if="view" />
      <section v-else class="unified-state" :data-state="loadState">
        <p v-if="loadState === 'loading'" role="status">正在加载…</p>
        <template v-else>
          <p role="alert">{{ loadState === 'timeout' ? '页面加载超时' : '页面加载失败' }}</p>
          <div class="state-actions">
            <button type="button" @click="retries++">重试</button>
            <button v-if="showReload" type="button" @click="reloadPage">重新载入</button>
          </div>
        </template>
      </section>
    </div>
    <el-empty v-else description="当前账号没有可访问的管理功能" />
  </div>
</template>

<style scoped>
.unified-center { min-width: 0; }
.unified-head { margin-bottom: 16px; }
.unified-content { min-height: 16rem; }
.return-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin: 0 0 12px;
  padding: 4px 0;
  border: 0;
  background: transparent;
  color: var(--el-text-color-secondary);
  font: inherit;
  cursor: pointer;
}
.return-link:hover { color: var(--el-color-primary); }
.unified-state {
  display: grid;
  min-height: 16rem;
  place-content: center;
  justify-items: center;
  gap: 12px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 12px;
  background: var(--el-bg-color);
  color: var(--el-text-color-secondary);
}
.unified-state p { margin: 0; }
.state-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
.state-actions button {
  padding: 6px 12px;
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  font: inherit;
  cursor: pointer;
}
.state-actions button:hover { color: var(--el-color-primary); }
.return-link:focus-visible, .state-actions button:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
@media (max-width: 860px) {
  .unified-head :deep(.el-tabs__nav-wrap) { overflow-x: auto; }
}
</style>
