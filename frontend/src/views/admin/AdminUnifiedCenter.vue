<script setup lang="ts">
import { computed, ref, shallowRef, watch, type Component } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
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
const sectionDialogVisible = ref(false)
const showReload = computed(() => retries.value > 0 && ['error', 'timeout'].includes(loadState.value))

watch(activeTab, () => {
  retries.value = 0
  sectionDialogVisible.value = false
}, { flush: 'sync' })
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

function sectionLocation(section: string) {
  const requested = String(route.query.section || '')
  if (section === activeName.value && isKnownAdminSection(domain.value, requested)) {
    return { path: route.path, query: route.query, hash: route.hash }
  }
  return { path: route.path, query: sectionQuery(route.query, section) }
}

function closeCurrentSection(section: string): void {
  if (section === activeName.value) sectionDialogVisible.value = false
}

function returnToDefault(): void {
  if (defaultTab.value) void router.push(sectionLocation(defaultTab.value.name))
}

function reloadPage(): void {
  window.location.reload()
}
</script>

<template>
  <div class="unified-center" :data-xiaoling-page="route.path" :data-xiaoling-section="activeName">
    <header v-if="activeTab" class="unified-head">
      <button
        type="button"
        class="section-trigger"
        :aria-label="`切换管理分区，当前：${activeTab.label}`"
        aria-haspopup="dialog"
        :aria-expanded="sectionDialogVisible"
        @click="sectionDialogVisible = true"
      >
        {{ activeTab.label }}
        <span aria-hidden="true" class="section-chevron" />
      </button>
      <nav class="unified-quick-tabs" aria-label="快捷分区">
        <button
          v-for="tab in visibleTabs"
          :key="`quick-${tab.name}`"
          type="button"
          class="quick-tab"
          :aria-pressed="tab.name === activeName"
          @click="router.push(sectionLocation(tab.name))"
        >{{ tab.label }}</button>
      </nav>
    </header>
    <PrismOptionsDialog v-model="sectionDialogVisible" title="切换管理分区">
      <nav class="section-links" aria-label="管理分区">
        <RouterLink
          v-for="tab in visibleTabs"
          :key="tab.name"
          class="section-link"
          :to="sectionLocation(tab.name)"
          :aria-current-value="tab.name === activeName ? 'page' : 'false'"
          @click="closeCurrentSection(tab.name)"
        >{{ tab.label }}</RouterLink>
      </nav>
    </PrismOptionsDialog>
    <div v-if="activeTab" class="unified-content">
      <component :is="view" v-if="view" />
      <section v-else class="unified-state" :data-state="loadState">
        <p v-if="loadState === 'loading'" role="status">正在加载…</p>
        <template v-else>
          <p role="alert">{{ loadState === 'timeout' ? '页面加载超时' : '页面加载失败' }}</p>
          <div class="state-actions">
            <button type="button" @click="retries++">重试</button>
            <button v-if="showReload" type="button" @click="reloadPage">重新载入</button>
            <button v-if="canReturn" type="button" class="return-link" @click="returnToDefault">
              返回{{ defaultTab?.label }}
            </button>
          </div>
        </template>
      </section>
    </div>
    <el-empty v-else description="当前账号没有可访问的管理功能" />
  </div>
</template>

<style scoped>
.unified-center { min-width: 0; }
.unified-head {
  margin-bottom: 16px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}
.unified-quick-tabs {
  display: flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  max-width: 100%;
  padding-bottom: 2px;
}
.quick-tab {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  min-height: 32px;
  padding: 4px 10px;
  border-radius: 7px;
  border: 1px solid var(--el-border-color-lighter);
  background: var(--el-bg-color);
  color: var(--el-text-color-secondary);
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
  white-space: nowrap;
}
.quick-tab:hover { color: var(--el-color-primary); border-color: var(--el-color-primary-light-5); }
.quick-tab[aria-pressed='true'] {
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary-light-5);
  color: var(--el-color-primary-dark-2);
  font-weight: 600;
}
@media (max-width: 640px) {
  .unified-quick-tabs { display: none; }
}
.unified-content { min-height: 16rem; }
.section-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  max-inline-size: 100%;
  min-height: 38px;
  padding: 7px 12px;
  border: 1px solid var(--el-border-color);
  border-radius: 8px;
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.section-chevron {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  margin: -3px 2px 0;
  border: solid currentColor;
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(45deg);
}
.section-links {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
  gap: 4px;
}
.section-link {
  display: flex;
  align-items: center;
  min-height: 40px;
  padding: 6px 10px;
  border-radius: 8px;
  color: var(--el-text-color-primary);
  text-decoration: none;
}
.section-link:hover, .section-trigger:hover { background: var(--el-fill-color-light); }
.section-link[aria-current='page'] {
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary-dark-2);
  font-weight: 600;
}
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
.section-trigger:focus-visible, .section-link:focus-visible, .state-actions button:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
</style>
