<template>
  <section class="enterprise-projects" aria-labelledby="enterprise-projects-title">
    <header class="section-heading">
      <h2 id="enterprise-projects-title">企业项目</h2>
      <div class="actions">
        <button type="button" data-action="project-refresh" :disabled="catalogLoading || scopeBlocked" @click="loadCatalog">刷新</button>
        <button v-if="eligibleGroups.length && !scopeBlocked" type="button" class="primary" data-action="project-bind"
          @click="openDialog({ kind: 'bind' })">纳入项目</button>
      </div>
    </header>
    <p v-if="catalogError" class="error" role="alert">{{ catalogError }}</p>
    <div class="project-list" :aria-busy="catalogLoading">
      <table v-if="projects.length">
        <thead><tr><th scope="col">项目</th><th scope="col">小组</th><th scope="col">我的权限</th><th scope="col"><span class="sr-only">操作</span></th></tr></thead>
        <tbody>
          <tr v-for="project in projects" :key="project.project_id">
            <th scope="row">
              <RouterLink v-if="canOpenProject" class="project-link"
                :to="{ name: 'ProjectDetail', params: { id: String(project.project_id) } }">{{ project.project_name }}</RouterLink>
              <span v-else>{{ project.project_name }}</span>
            </th>
            <td>{{ project.group_name }}</td>
            <td>{{ roleLabels[project.role] }}</td>
            <td class="row-actions">
              <button v-if="project.can_manage === true" type="button" data-action="project-grants"
                :aria-label="`${project.project_name}成员权限`" @click="openDialog({ kind: 'grants', projectId: project.project_id })">成员权限</button>
            </td>
          </tr>
        </tbody>
      </table>
      <p v-else-if="catalogLoading" class="empty" role="status">正在读取企业项目…</p>
      <p v-else-if="!catalogError" class="empty">暂无可访问的企业项目。</p>
    </div>

    <el-dialog
      :model-value="Boolean(dialog)" :title="dialog?.kind === 'bind' ? '纳入项目' : '成员权限'"
      width="min(620px, calc(100vw - 32px))" align-center append-to-body destroy-on-close
      :close-on-click-modal="!saving" :close-on-press-escape="!saving" :show-close="!saving"
      @update:model-value="updateDialogVisibility"
    >
      <template v-if="dialog">
        <p v-if="dialog.kind === 'grants' && grantProject" class="dialog-project">{{ grantProject.project_name }}</p>
        <form class="search" @submit.prevent="searchPanel">
          <label class="field"><span>{{ dialog.kind === 'bind' ? '搜索项目' : '搜索成员' }}</span>
            <input v-model="filterText" type="search" maxlength="120" :disabled="saving" />
          </label>
          <button type="submit" :disabled="saving">搜索</button>
        </form>
        <p v-if="panelError" class="error" role="alert">
          {{ panelError }} <button v-if="!panelReady" type="button" :disabled="panelLoading || saving" @click="loadPanel()">刷新</button>
        </p>
        <p v-if="panelLoading" class="muted" role="status">正在加载…</p>

        <form v-if="dialog.kind === 'bind'" id="enterprise-project-bind" class="bind-form" @submit.prevent="bindProject">
          <label class="field" for="project-bind-project">本人项目
            <select id="project-bind-project" v-model.number="projectId" :disabled="panelDisabled">
              <option :value="0">选择项目</option>
              <option v-for="item in candidates" :key="item.project_id" :value="item.project_id">{{ item.project_name }}</option>
            </select>
          </label>
          <label class="field" for="project-bind-group">所属小组
            <select id="project-bind-group" v-model.number="groupId" :disabled="saving">
              <option :value="0">选择小组</option>
              <option v-for="group in eligibleGroups" :key="group.id" :value="group.id">{{ group.name }}</option>
            </select>
          </label>
          <p class="muted">{{ panelReady && !candidates.length ? '没有符合条件的未纳入项目。' : '纳入后，其他同组成员有默认审查权限。' }}</p>
        </form>

        <template v-else>
          <p v-if="panelReady && !members.length" class="empty">没有符合条件的成员。</p>
          <div v-if="members.length" class="member-list">
            <table>
              <thead><tr><th scope="col">成员</th><th scope="col">当前权限</th><th scope="col">调整权限</th></tr></thead>
              <tbody>
                <tr v-for="member in members" :key="member.user_id">
                  <th scope="row">{{ member.display_name }}</th>
                  <td :data-grant-current="member.user_id">{{ member.role ? roleLabels[member.role] : member.is_group_member ? '组内默认审查' : '未授予项目权限' }}</td>
                  <td>
                    <div class="member-actions">
                      <select v-model="draftRoles[member.user_id]" :data-grant-role="member.user_id"
                        :aria-label="`${member.display_name}的项目权限`" :disabled="panelDisabled">
                        <option value="">选择权限</option>
                        <option value="viewer">查看</option>
                        <option value="reviewer">查看、发起审查</option>
                        <option value="editor">编辑、发起审查</option>
                      </select>
                      <button type="button" :data-grant-save="member.user_id"
                        :disabled="panelDisabled || !draftRoles[member.user_id] || draftRoles[member.user_id] === member.role"
                        @click="saveGrant(member)">保存</button>
                      <button v-if="member.role" type="button" :data-grant-revoke="member.user_id" :disabled="panelDisabled"
                        @click="revokeGrant(member)">撤销显式权限</button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </template>

        <nav v-if="panelTotal > pageSize" class="pagination" aria-label="选择列表分页">
          <button type="button" :disabled="panelDisabled || offset === 0" @click="loadPanel(offset - pageSize)">上一页</button>
          <button type="button" :disabled="panelDisabled || offset + pageSize >= panelTotal" @click="loadPanel(offset + pageSize)">下一页</button>
        </nav>
      </template>
      <template #footer>
        <div class="actions dialog-actions">
          <button type="button" :disabled="saving" @click="closeDialog">{{ dialog?.kind === 'bind' ? '取消' : '关闭' }}</button>
          <button v-if="dialog?.kind === 'bind'" type="submit" form="enterprise-project-bind" class="primary" :disabled="!canBind">
            {{ saving ? '正在纳入…' : '确认纳入' }}
          </button>
        </div>
      </template>
    </el-dialog>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import {
  bindEnterpriseProject, listEnterpriseOwnedProjectCandidates, listEnterpriseProjectGrants,
  listEnterpriseProjects, revokeEnterpriseProjectGrant, setEnterpriseProjectGrant,
  type EnterpriseGroup, type EnterpriseOwnedProjectCandidate, type EnterpriseProjectGrantCandidate,
  type EnterpriseProjectGrantRole, type EnterpriseProjectSummary,
} from '@/api/enterprise'
import { getToken } from '@/utils/token'

type ProjectDialog = { kind: 'bind' } | { kind: 'grants'; projectId: number }

const props = defineProps<{
  enterpriseId: number
  currentUserId: number
  groups: EnterpriseGroup[]
  canOpenProject?: boolean
}>()
const emit = defineEmits<{ 'access-lost': [] }>()

const roleLabels: Record<EnterpriseProjectSummary['role'], string> = {
  admin: '企业管理员', leader: '小组长', editor: '编辑', reviewer: '审查', viewer: '查看',
}
const projects = ref<EnterpriseProjectSummary[]>([])
const catalogLoading = ref(false)
const catalogError = ref('')
const scopeBlocked = ref(false)
const dialog = ref<ProjectDialog | null>(null)
const candidates = ref<EnterpriseOwnedProjectCandidate[]>([])
const members = ref<EnterpriseProjectGrantCandidate[]>([])
const draftRoles = ref<Record<number, EnterpriseProjectGrantRole | ''>>({})
const projectId = ref(0)
const groupId = ref(0)
const filterText = ref('')
const keyword = ref('')
const pageSize = 25
const offset = ref(0)
const panelTotal = ref(0)
const panelLoading = ref(false)
const panelReady = ref(false)
const panelError = ref('')
const saving = ref(false)
let scopeToken = getToken()
let generation = 0
let catalogRequest = 0
let panelRequest = 0

const eligibleGroups = computed(() => props.groups.filter(group => group.enterprise_id === props.enterpriseId
  && group.status === 'active' && (group.my_role === 'member' || group.my_role === 'leader')))
const grantProject = computed(() => {
  const active = dialog.value
  return active?.kind === 'grants' ? projects.value.find(project => project.project_id === active.projectId) : undefined
})
const panelDisabled = computed(() => !panelReady.value || panelLoading.value || saving.value)
const canBind = computed(() => dialog.value?.kind === 'bind' && !panelDisabled.value
  && candidates.value.some(item => item.project_id === projectId.value)
  && eligibleGroups.value.some(item => item.id === groupId.value))

function closeDialog() {
  ++panelRequest
  dialog.value = null
  candidates.value = []
  members.value = []
  draftRoles.value = {}
  projectId.value = 0
  groupId.value = 0
  filterText.value = ''
  keyword.value = ''
  offset.value = 0
  panelTotal.value = 0
  panelLoading.value = false
  panelReady.value = false
  panelError.value = ''
  saving.value = false
}

function updateDialogVisibility(visible: boolean) {
  if (!visible && !saving.value) closeDialog()
}

function resetScope() {
  ++generation
  projects.value = []
  catalogLoading.value = false
  closeDialog()
}

function isCurrent(current: number) {
  if (current !== generation || scopeBlocked.value) return false
  if (scopeToken === getToken()) return true
  resetScope()
  scopeBlocked.value = true
  catalogError.value = '登录状态已变化，请重新进入企业空间。'
  return false
}

function accessDenied(cause: unknown) {
  const error = cause as { code?: unknown; response?: { status?: number } } | null
  const code = Number(error?.code ?? error?.response?.status)
  return code === 403 || code === 404 || (code >= 40300 && code < 40500)
}

async function loadCatalog() {
  const current = generation, request = ++catalogRequest
  if (!isCurrent(current)) return
  catalogLoading.value = true
  catalogError.value = ''
  try {
    const result = await listEnterpriseProjects(props.enterpriseId, scopeToken)
    if (!isCurrent(current) || request !== catalogRequest) return
    projects.value = result
    if (dialog.value?.kind === 'grants' && grantProject.value?.can_manage !== true) {
      closeDialog()
      catalogError.value = '项目管理权限已变化。'
    }
  } catch (cause) {
    if (!isCurrent(current) || request !== catalogRequest) return
    if (accessDenied(cause)) {
      resetScope()
      scopeBlocked.value = true
      catalogError.value = '企业项目访问权限已变化。'
      emit('access-lost')
    } else catalogError.value = '项目目录加载失败，请刷新。'
  } finally {
    if (isCurrent(current) && request === catalogRequest) catalogLoading.value = false
  }
}

function openDialog(next: ProjectDialog) {
  if (!isCurrent(generation) || saving.value) return
  if (next.kind === 'bind' && !eligibleGroups.value.length) return
  if (next.kind === 'grants' && !projects.value.some(project => project.project_id === next.projectId && project.can_manage === true)) return
  closeDialog()
  dialog.value = next
  if (next.kind === 'bind' && eligibleGroups.value.length === 1) groupId.value = eligibleGroups.value[0]!.id
  void loadPanel()
}

function searchPanel() {
  keyword.value = filterText.value.trim()
  void loadPanel(0)
}

async function loadPanel(nextOffset = offset.value) {
  const active = dialog.value, current = generation, request = ++panelRequest
  if (!active || !isCurrent(current)) return
  const stillCurrent = () => isCurrent(current) && request === panelRequest && dialog.value === active
  panelLoading.value = true
  panelReady.value = false
  panelError.value = ''
  const parameters = { limit: pageSize, offset: nextOffset, ...(keyword.value ? { keyword: keyword.value } : {}) }
  try {
    if (active.kind === 'bind') {
      const result = await listEnterpriseOwnedProjectCandidates(props.enterpriseId, parameters, scopeToken)
      if (!stillCurrent()) return
      candidates.value = result.items
      if (!result.items.some(item => item.project_id === projectId.value)) projectId.value = 0
      panelTotal.value = result.total
    } else {
      const result = await listEnterpriseProjectGrants(props.enterpriseId, active.projectId, parameters, scopeToken)
      if (!stillCurrent()) return
      members.value = result.items
      draftRoles.value = Object.fromEntries(result.items.map(member => [member.user_id, member.role ?? '']))
      panelTotal.value = result.total
    }
    offset.value = nextOffset
    panelReady.value = true
  } catch (cause) {
    if (!stillCurrent()) return
    if (accessDenied(cause)) await refreshAfterDenial()
    else panelError.value = '列表加载失败，请刷新。'
  } finally {
    if (stillCurrent()) panelLoading.value = false
  }
}

async function refreshAfterDenial() {
  const current = generation
  closeDialog()
  await loadCatalog()
  if (isCurrent(current) && !catalogError.value) catalogError.value = '项目权限已变化，请重新选择。'
}

async function perform(action: () => Promise<unknown>) {
  const active = dialog.value, current = generation
  if (!active || !isCurrent(current) || panelDisabled.value) return
  const stillCurrent = () => isCurrent(current) && dialog.value === active
  saving.value = true
  panelError.value = ''
  try {
    await action()
    if (!stillCurrent()) return
    if (active.kind === 'bind') {
      closeDialog()
      await loadCatalog()
    } else {
      await loadCatalog()
      if (stillCurrent()) await loadPanel()
    }
  } catch (cause) {
    if (!stillCurrent()) return
    if (accessDenied(cause)) await refreshAfterDenial()
    else {
      await loadCatalog()
      if (!stillCurrent()) return
      await loadPanel()
      if (stillCurrent()) panelError.value = panelReady.value
        ? '操作结果未确认，请核对当前列表。' : '操作结果未确认，请先刷新列表。'
    }
  } finally {
    if (stillCurrent()) saving.value = false
  }
}

function bindProject() {
  if (!canBind.value) return
  void perform(() => bindEnterpriseProject(props.enterpriseId, { project_id: projectId.value, group_id: groupId.value }, scopeToken))
}

function saveGrant(member: EnterpriseProjectGrantCandidate) {
  const active = dialog.value, role = draftRoles.value[member.user_id]
  if (active?.kind !== 'grants' || grantProject.value?.can_manage !== true || !role || role === member.role) return
  void perform(() => setEnterpriseProjectGrant(props.enterpriseId, active.projectId, member.user_id, role, scopeToken))
}

function revokeGrant(member: EnterpriseProjectGrantCandidate) {
  const active = dialog.value
  if (active?.kind !== 'grants' || grantProject.value?.can_manage !== true || !member.role) return
  void perform(() => revokeEnterpriseProjectGrant(props.enterpriseId, active.projectId, member.user_id, scopeToken))
}

const checkToken = () => isCurrent(generation)
watch(() => [props.enterpriseId, props.currentUserId] as const, () => {
  resetScope()
  scopeToken = getToken()
  scopeBlocked.value = false
  void loadCatalog()
}, { flush: 'sync' })
watch(eligibleGroups, groups => {
  if (dialog.value?.kind !== 'bind') return
  if (!groups.length) closeDialog()
  else if (!groups.some(group => group.id === groupId.value)) groupId.value = groups.length === 1 ? groups[0]!.id : 0
}, { flush: 'sync' })

// Lost group leadership invalidates the open member list. The catalog will
// decide whether the viewer still has another route to project management.
watch(() => props.groups.filter(group => group.status === 'active' && group.my_role === 'leader').map(group => group.id),
  (next, previous) => {
    const project = grantProject.value
    if (!project || !previous.includes(project.group_id) || next.includes(project.group_id)) return
    closeDialog()
    void loadCatalog()
  }, { flush: 'sync' })

onMounted(() => {
  window.addEventListener('storage', checkToken)
  window.addEventListener('focus', checkToken)
  window.addEventListener('prism:auth-expired', checkToken)
  void loadCatalog()
})
onBeforeUnmount(() => {
  ++generation
  window.removeEventListener('storage', checkToken)
  window.removeEventListener('focus', checkToken)
  window.removeEventListener('prism:auth-expired', checkToken)
})
</script>

<style scoped>
.section-heading, .actions, .search, .member-actions, .pagination {
  display: flex; align-items: center; gap: 8px;
}
.section-heading { justify-content: space-between; gap: 16px; margin-bottom: 12px; }
h2 { margin: 0; font-size: 18px; }
.project-list, .member-list { overflow-x: auto; }
.project-list { border: 1px solid var(--el-border-color-light); border-radius: 12px; background: var(--el-bg-color); }
table { width: 100%; border-collapse: collapse; text-align: start; }
th, td { padding: 10px 12px; text-align: start; border-bottom: 1px solid var(--el-border-color-lighter); }
thead th { color: var(--el-text-color-secondary); font-size: 13px; font-weight: 500; }
tbody tr:last-child > * { border-bottom: 0; }
.row-actions { text-align: end; white-space: nowrap; }
.project-link { color: var(--el-color-primary); }
.project-link:hover { text-decoration: underline; }
button, input, select {
  min-height: 34px; padding: 5px 9px; font: inherit; color: inherit;
  border: 1px solid var(--el-border-color); border-radius: 8px; background: var(--el-bg-color);
}
button:not(:disabled) { cursor: pointer; }
button:disabled, select:disabled, input:disabled { opacity: .58; }
.primary { color: #fff; border-color: var(--el-color-primary); background: var(--el-color-primary); }
.empty { margin: 14px; color: var(--el-text-color-secondary); }
.muted { color: var(--el-text-color-secondary); margin: 0; }
.error { color: var(--el-color-danger); }
.dialog-project { margin: 0 0 12px; font-weight: 600; }
.search { align-items: flex-end; margin-bottom: 12px; }
.search .field { flex: 1; }
.bind-form, .field { display: grid; gap: 6px; }
.bind-form { gap: 12px; }
.member-actions { flex-wrap: wrap; }
.pagination, .dialog-actions { justify-content: flex-end; margin-top: 12px; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
@media (max-width: 580px) {
  th, td { padding: 8px 6px; }
  .member-actions { min-width: 120px; }
}
</style>
