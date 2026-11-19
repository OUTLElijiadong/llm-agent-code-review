<template>
  <div class="role-manage-page" :aria-busy="loading">
    <div class="page-header">
      <h2>角色管理</h2>
      <el-button :loading="loading" aria-label="刷新角色列表" @click="loadRoles">刷新</el-button>
    </div>

    <el-alert
      v-if="roleLoadFailed"
      class="role-list-error"
      type="error"
      :closable="false"
      show-icon
      title="角色列表加载失败"
    />
    <el-card v-show="!roleLoadFailed || roles.length > 0" shadow="hover">
      <el-table :data="roles" v-loading="loading" style="width: 100%">
        <el-table-column prop="code" label="角色编码" width="160" show-overflow-tooltip />
        <el-table-column label="角色名称" width="160" show-overflow-tooltip>
          <template #default="{ row }">{{ roleNameText(row) }}</template>
        </el-table-column>
        <el-table-column prop="description" label="描述" min-width="220" show-overflow-tooltip>
          <template #default="{ row }">{{ row.description || '-' }}</template>
        </el-table-column>
        <el-table-column prop="is_builtin" label="内置" width="90">
          <template #default="{ row }">
            <el-tag :type="row.is_builtin ? 'warning' : 'info'" size="small">
              {{ row.is_builtin ? '内置' : '自定义' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="260" fixed="right">
          <template #default="{ row }">
            <span v-if="row.code === 'super_admin'" class="protected-role">固定最高权限</span>
            <template v-else>
            <el-button link type="primary" size="small" @click="onEdit(row)">编辑</el-button>
            <el-button link type="success" size="small" @click="onAssignPermissions(row)">分配权限</el-button>
            <el-button link type="warning" size="small" @click="onSetDataScope(row)">数据范围</el-button>
            </template>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <!-- 固定角色编辑对话框 -->
    <el-dialog
      v-model="formDialogVisible"
      title="编辑角色"
      width="460px"
    >
      <el-form ref="formRef" :model="formData" :rules="formRules" label-width="90px">
        <el-form-item label="角色编码" prop="code">
          <el-input
            v-model="formData.code"
            disabled
          />
        </el-form-item>
        <el-form-item label="角色名称" prop="name">
          <el-input v-model="formData.name" placeholder="角色显示名称" />
        </el-form-item>
        <el-form-item label="描述" prop="description">
          <el-input v-model="formData.description" type="textarea" :rows="3" placeholder="可选" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="formDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="onConfirmForm">确定</el-button>
      </template>
    </el-dialog>

    <!-- 分配权限抽屉 -->
    <el-drawer
      v-model="permDrawerVisible"
      :title="`分配权限 - ${roleNameText(currentRole)}`"
      size="min(420px, calc(100vw - 16px))"
      direction="rtl"
    >
      <div v-loading="permLoading" class="perm-drawer-body">
        <el-alert
          v-if="permissionLoadError"
          type="error"
          :closable="false"
          show-icon
          :title="permissionLoadError"
        >
          <el-button link type="primary" @click="retryPermissionLoad">重试加载</el-button>
        </el-alert>
        <el-tree
          v-else-if="permissionDataReady"
          ref="permTreeRef"
          :data="permTreeData"
          :props="{ label: 'label', children: 'children' }"
          node-key="id"
          show-checkbox
          default-expand-all
          :check-strictly="false"
        />
      </div>
      <template #footer>
        <el-button @click="permDrawerVisible = false">取消</el-button>
        <el-button
          type="primary"
          :loading="submitting"
          :disabled="!permissionDataReady || permLoading"
          @click="onConfirmPermissions"
        >保存</el-button>
      </template>
    </el-drawer>

    <!-- 数据范围设置对话框 -->
    <el-dialog v-model="scopeDialogVisible" title="设置数据范围" width="480px">
      <el-alert
        type="info"
        :closable="false"
        show-icon
        class="scope-enforcement-note"
        title="数据范围当前仅作记录，尚未参与鉴权"
        description="实际可访问的数据以项目成员关系为准：删除项目/文件、审批渗透授权都还要求对该项目有写权限或是他人提交的待授权任务，不会因为勾选了权限点就越过项目边界。"
      />
      <el-form label-width="100px" v-loading="scopeLoading">
        <el-form-item label="角色">{{ roleNameText(currentRole) }}</el-form-item>
        <el-form-item label="范围类型">
          <el-radio-group v-model="scopeForm.scope_type">
            <el-radio value="all">全部数据</el-radio>
            <el-radio value="project_member">参与的项目</el-radio>
            <el-radio value="custom">指定项目</el-radio>
            <el-radio value="project_own">仅本人</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="scopeForm.scope_type === 'custom'" label="项目列表">
          <el-select
            v-model="scopeForm.project_ids"
            multiple
            filterable
            placeholder="选择可访问的项目"
            style="width: 100%"
          >
            <el-option
              v-for="p in projectOptions"
              :key="p.id"
              :label="p.project_name"
              :value="p.id"
            />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="scopeDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="onConfirmScope">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { useAgentPageRefresh } from '@/composables/useAgentPageRefresh'
import { ref, reactive, computed, onMounted } from 'vue'

import type { FormInstance, FormRules } from 'element-plus'
import {
  listRoles,
  updateRole,
  listPermissions,
  fetchRolePermissions,
  assignRolePermissions,
  fetchRoleDataScope,
  updateRoleDataScope,
} from '@/api/rbac'
import { getProjects } from '@/api/project'
import type { Role, Permission, DataScopeType, DataScopeUpdateIn } from '@/types/rbac'
import type { ProjectOut } from '@/types/project'
import type { Page } from '@/types/common'
import { ElMessage } from 'element-plus/es/components/message/index'

/** 权限树节点 */
interface PermTreeNode {
  /** 节点 ID:模块节点为字符串,权限点节点为数字 ID */
  id: string | number
  /** 节点显示文本 */
  label: string
  /** 子节点 */
  children?: PermTreeNode[]
}

/** el-tree 实例需要用到的方法子集(避免引入复杂组件实例类型) */
interface ElTreeInstance {
  setCheckedKeys: (keys: (string | number)[], leafOnly?: boolean) => void
  getCheckedKeys: (leafOnly: boolean) => unknown
  getHalfCheckedKeys: () => unknown
}

/** 模块中文标签映射 */
const MODULE_LABELS: Record<string, string> = {
  project: '项目管理',
  file: '文件管理',
  review: '代码审查',
  issue: '问题追踪',
  agent: 'Agent 中心',
  report: '审查报告',
  audit: '系统审计',
  user: '用户管理',
  role: '角色管理',
  menu: '菜单管理',
}

const loading = ref(false)
const roleLoadFailed = ref(false)
let latestRoleRead = 0
const submitting = ref(false)
const roles = ref<Role[]>([])

/** 将固定 reviewer 角色统一显示为产品术语“审查员”，兼容历史角色名称。 */
function roleNameText(value: Role | null | undefined): string {
  if (!value) return ''
  return value.code === 'reviewer' ? '审查员' : value.name
}

/** 未改动展示名时保留服务端原值，避免只编辑说明就顺带改写角色名称。 */
function roleNameForSave(value: Role, editedName: string): string {
  return value.code === 'reviewer' && editedName === roleNameText(value) ? value.name : editedName
}

const formDialogVisible = ref(false)
const formRef = ref<FormInstance>()
const editingRole = ref<Role | null>(null)
const formData = reactive<{ code: string; name: string; description: string }>({
  code: '',
  name: '',
  description: '',
})
const formRules: FormRules = {
  code: [{ required: true, message: '请输入角色编码', trigger: 'blur' }],
  name: [{ required: true, message: '请输入角色名称', trigger: 'blur' }],
}

const permDrawerVisible = ref(false)
const permLoading = ref(false)
const permTreeRef = ref<ElTreeInstance>()
const currentRole = ref<Role | null>(null)
const permTreeData = ref<PermTreeNode[]>([])
const allPermissions = ref<Permission[]>([])
const permissionCatalogReady = ref(false)
const rolePermissionsReady = ref(false)
const permissionLoadError = ref('')
const permissionDataReady = computed(() => (
  permissionCatalogReady.value
  && rolePermissionsReady.value
  && allPermissions.value.length > 0
  && !permissionLoadError.value
))

const scopeDialogVisible = ref(false)
const scopeLoading = ref(false)
const scopeForm = reactive<{ scope_type: DataScopeType; project_ids: number[] }>({
  scope_type: 'project_own',
  project_ids: [],
})
const projectOptions = ref<ProjectOut[]>([])

/**
 * 加载角色数据范围所需的完整项目选项集。
 * 项目接口每页最多返回 100 条，必须读取所有页，避免只显示前 100 个项目。
 */
async function loadAllProjectOptions(): Promise<ProjectOut[]> {
  const pageSize = 100
  const firstPage = await getProjects({ page: 1, page_size: pageSize })
  const expectedTotal = firstPage.total
  const expectedPages = Math.ceil(expectedTotal / pageSize)
  if (!isValidProjectPage(firstPage, 1, expectedTotal, expectedPages, pageSize)) {
    throw new Error('项目列表分页信息无效')
  }

  const items: ProjectOut[] = [...firstPage.items]
  const ids = new Set(items.map((project) => project.id))
  if (items.some((project) => !Number.isSafeInteger(project.id) || project.id < 1)
    || ids.size !== items.length
    || items.length > expectedTotal) {
    throw new Error('项目列表包含重复或超出总数的数据')
  }

  for (let page = 2; page <= expectedPages; page += 1) {
    const result = await getProjects({ page, page_size: pageSize })
    if (!isValidProjectPage(result, page, expectedTotal, expectedPages, pageSize)) {
      throw new Error('项目列表分页期间发生变化')
    }
    for (const project of result.items) {
      if (!Number.isSafeInteger(project.id) || project.id < 1 || ids.has(project.id)) {
        throw new Error('项目列表分页包含重复或无效记录')
      }
      ids.add(project.id)
      items.push(project)
    }
    if (items.length > expectedTotal) throw new Error('项目列表超过声明的总数')
  }

  if (items.length !== expectedTotal) throw new Error('项目列表未完整加载')
  return items
}

function isValidProjectPage(
  page: Page<ProjectOut>,
  requestedPage: number,
  expectedTotal: number,
  expectedPages: number,
  expectedPageSize: number,
): boolean {
  return Array.isArray(page.items)
    && Number.isSafeInteger(page.total)
    && page.total === expectedTotal
    && page.page === requestedPage
    && page.page_size === expectedPageSize
    && page.pages === expectedPages
    && page.items.length === Math.min(
      expectedPageSize,
      Math.max(0, expectedTotal - (requestedPage - 1) * expectedPageSize),
    )
}

/**
 * 加载角色列表
 * @returns void
 */
async function loadRoles(): Promise<void> {
  const request = ++latestRoleRead
  loading.value = true
  try {
    const rolesResult = await listRoles()
    if (request !== latestRoleRead) return
    roles.value = rolesResult
    roleLoadFailed.value = false
  } catch {
    if (request === latestRoleRead) roleLoadFailed.value = true
  } finally {
    if (request === latestRoleRead) loading.value = false
  }
}

/**
 * 加载全部权限点并构建按模块分组的权限树
 * @returns void
 */
async function loadPermissions(): Promise<void> {
  if (allPermissions.value.length > 0) {
    permTreeData.value = buildPermTree(allPermissions.value)
    permissionCatalogReady.value = true
    return
  }
  const list = await listPermissions()
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('权限目录为空')
  }
  allPermissions.value = list
  permTreeData.value = buildPermTree(list)
  permissionCatalogReady.value = true
}

/**
 * 将扁平权限点列表构建为按模块分组的树形结构
 * @param list - 权限点列表
 * @returns 权限树
 */
function buildPermTree(list: Permission[]): PermTreeNode[] {
  const moduleMap = new Map<string, Permission[]>()
  for (const p of list) {
    const arr = moduleMap.get(p.module) || []
    arr.push(p)
    moduleMap.set(p.module, arr)
  }
  const tree: PermTreeNode[] = []
  for (const [module, perms] of moduleMap.entries()) {
    tree.push({
      id: `module-${module}`,
      label: MODULE_LABELS[module] || module,
      children: perms.map((p) => ({ id: p.id, label: `${p.code} · ${p.name}` })),
    })
  }
  return tree
}

/**
 * 打开编辑角色对话框
 * @param row - 角色行数据
 * @returns void
 */
function onEdit(row: Role): void {
  editingRole.value = row
  formData.code = row.code
  formData.name = roleNameText(row)
  formData.description = row.description || ''
  formDialogVisible.value = true
}

/**
 * 提交固定角色编辑表单
 * @returns void
 */
async function onConfirmForm(): Promise<void> {
  if (!formRef.value || !editingRole.value) return
  const valid = await formRef.value.validate().catch(() => false)
  if (!valid) return
  submitting.value = true
  try {
    await updateRole(editingRole.value.id, {
      name: roleNameForSave(editingRole.value, formData.name),
      description: formData.description,
    })
    ElMessage.success('角色更新成功')
    formDialogVisible.value = false
    void loadRoles()
  } finally {
    submitting.value = false
  }
}

/**
 * 打开分配权限抽屉,加载当前角色已有权限并勾选
 * @param row - 角色行数据
 * @returns void
 */
async function onAssignPermissions(row: Role): Promise<void> {
  currentRole.value = row
  permDrawerVisible.value = true
  permLoading.value = true
  permissionLoadError.value = ''
  permissionCatalogReady.value = false
  rolePermissionsReady.value = false
  permTreeData.value = []
  try {
    await loadPermissions()
    const owned = await fetchRolePermissions(row.id)
    const ownedIds = owned.map((p) => p.id)
    rolePermissionsReady.value = true
    // 等待树渲染后设置勾选
    await nextFrame()
    permTreeRef.value?.setCheckedKeys(ownedIds, false)
  } catch {
    permissionCatalogReady.value = false
    rolePermissionsReady.value = false
    permissionLoadError.value = '权限信息加载失败，角色权限未修改。请重试后再保存。'
    ElMessage.error('权限信息加载失败，角色权限未修改')
  } finally {
    permLoading.value = false
  }
}

function retryPermissionLoad(): void {
  if (currentRole.value && !permLoading.value) {
    void onAssignPermissions(currentRole.value)
  }
}

/**
 * 等待下一帧,确保 el-tree 已渲染
 * @returns Promise
 */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()))
}

/**
 * 保存权限分配
 * @returns void
 */
async function onConfirmPermissions(): Promise<void> {
  if (!currentRole.value) return
  if (!permissionDataReady.value || !permTreeRef.value) {
    ElMessage.warning('权限信息未完整加载，无法保存')
    return
  }
  submitting.value = true
  try {
    const checked = permTreeRef.value.getCheckedKeys(false) as (string | number)[]
    const halfChecked = permTreeRef.value.getHalfCheckedKeys() as (string | number)[]
    // 仅保留数字 ID(权限点),过滤掉模块节点
    const permissionIds = [...checked, ...halfChecked].filter(
      (k): k is number => typeof k === 'number',
    )
    await assignRolePermissions(currentRole.value.id, { permission_ids: permissionIds })
    ElMessage.success('权限分配成功')
    permDrawerVisible.value = false
  } finally {
    submitting.value = false
  }
}

/**
 * 打开数据范围设置对话框,并同时加载当前值和项目选项。
 * @param row - 角色行数据
 * @returns void
 */
async function onSetDataScope(row: Role): Promise<void> {
  currentRole.value = row
  scopeDialogVisible.value = true
  scopeLoading.value = true
  try {
    const [scope, options] = await Promise.all([
      fetchRoleDataScope(row.id),
      projectOptions.value.length === 0
        ? loadAllProjectOptions()
        : Promise.resolve(null),
    ])
    scopeForm.scope_type = scope?.scope_type ?? 'project_own'
    scopeForm.project_ids = [...(scope?.project_ids ?? [])]
    if (options) projectOptions.value = options
  } catch {
    scopeDialogVisible.value = false
    ElMessage.error('数据范围加载失败')
  } finally {
    scopeLoading.value = false
  }
}

/**
 * 保存数据范围设置
 * @returns void
 */
async function onConfirmScope(): Promise<void> {
  if (!currentRole.value) return
  if (scopeForm.scope_type === 'custom' && scopeForm.project_ids.length === 0) {
    ElMessage.warning('请选择至少一个项目')
    return
  }
  submitting.value = true
  try {
    const payload: DataScopeUpdateIn = {
      scope_type: scopeForm.scope_type,
      project_ids: scopeForm.scope_type === 'custom' ? scopeForm.project_ids : undefined,
    }
    await updateRoleDataScope(currentRole.value.id, payload)
    ElMessage.success('数据范围已更新')
    scopeDialogVisible.value = false
  } finally {
    submitting.value = false
  }
}

onMounted(() => { void loadRoles() })

useAgentPageRefresh({ pages: ['/admin/access'], refresh: loadRoles, canRefresh: () => !formDialogVisible.value && !permDrawerVisible.value && !scopeDialogVisible.value })
</script>

<style scoped lang="scss">
.role-manage-page {
  .page-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 20px;

    h2 {
      margin: 0;
      font-size: 20px;
      font-weight: 600;
    }
  }
}

.role-list-error { margin-bottom: var(--sp-3); }

.perm-drawer-body {
  padding: 0 16px 16px;
  min-height: 200px;
}

.protected-role {
  color: var(--el-text-color-secondary);
  font-size: 13px;
}
.scope-enforcement-note { margin-bottom: 14px; }
</style>
