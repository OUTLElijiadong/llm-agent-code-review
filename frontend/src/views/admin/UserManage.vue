<template>
  <div class="user-manage-page">
    <div class="page-header">
      <h2>用户管理</h2>
    </div>

    <el-card shadow="hover">
      <div class="filter-bar">
        <el-input
          v-model="keyword"
          aria-label="搜索用户名或邮箱"
          placeholder="搜索用户名/邮箱"
          clearable
          class="user-search-input"
          @clear="applySearch"
          @keyup.enter="applySearch"
        />
        <el-button type="primary" @click="applySearch">查询</el-button>
        <el-button aria-label="筛选用户" aria-haspopup="dialog" @click="openFilters">筛选</el-button>
        <span v-if="filterSummary" class="filter-summary">{{ filterSummary }}</span>
      </div>

      <!-- 用户卡片列表:替代表格,头像+名称/徽章为主行,邮箱/登录/注册等元信息降级为次行 -->
      <div class="user-cards" v-loading="loading" :aria-busy="loading" role="list" data-testid="user-cards">
        <div v-if="loadError" class="user-load-error" role="alert" data-testid="users-error">
          <span>{{ loadError }}</span>
          <button type="button" data-testid="retry-users" :disabled="loading" @click="loadData">
            {{ loading ? '正在重试…' : '重试' }}
          </button>
        </div>
        <EmptyState v-else-if="!loading && !users.length" description="暂无用户" />
        <article
          v-for="row in users"
          :key="row.id"
          class="user-card"
          :class="{ 'is-disabled': !row.status }"
          :data-status="row.status ? 'active' : 'disabled'"
          role="listitem"
        >
          <span class="uc-band" :data-status="row.status ? 'active' : 'disabled'" aria-hidden="true"></span>
          <span
            class="uc-avatar"
            :data-status="row.status ? 'active' : 'disabled'"
            :aria-label="`用户 ${row.username} 头像`"
            :title="row.nickname ? `${row.nickname}(@${row.username})` : row.username"
          >{{ avatarInitial(row) }}</span>
          <div class="uc-main">
            <div class="uc-line1">
              <b class="uc-name" :title="row.nickname || row.username">{{ row.nickname || row.username }}</b>
              <span v-if="row.nickname" class="uc-username font-mono">@{{ row.username }}</span>
              <el-tag :type="roleType(row.role)" size="small">{{ roleLabel(row.role) }}</el-tag>
              <el-tag :type="row.status ? 'success' : 'danger'" size="small">
                {{ row.status ? '启用' : '禁用' }}
              </el-tag>
            </div>
            <div class="uc-line2 font-mono">
              <span class="uc-email" :title="row.email || '-'">{{ row.email || '-' }}</span>
              <span>最后登录 {{ formatDateTime(row.last_login) }}</span>
              <span :title="row.last_login_ip || '-'">IP {{ row.last_login_ip || '-' }}</span>
              <span>注册 {{ formatDateTime(row.create_time) }}</span>
            </div>
          </div>
          <div class="uc-actions">
            <span v-if="row.username === 'admin'" class="protected-admin">唯一超级管理员</span>
            <el-button
              v-else
              link
              type="primary"
              size="small"
              :aria-label="`管理用户 ${row.username}`"
              aria-haspopup="dialog"
              @click="openUserActions(row)"
            >管理</el-button>
          </div>
        </article>
      </div>

      <div class="pagination-wrapper">
        <el-pagination
          :current-page="page"
          :page-size="pageSize"
          :total="total"
          :page-sizes="[20, 50, 100]"
          :pager-count="5"
          layout="total, sizes, prev, pager, next"
          @update:current-page="changePage"
          @update:page-size="changePageSize"
        />
      </div>
    </el-card>

    <PrismOptionsDialog v-model="actionsVisible" title="管理用户">
      <div v-if="managedUser" class="user-action-menu">
        <strong>{{ managedUser.username }}</strong>
        <el-button @click="chooseUserAction(onSetRole)">编辑角色</el-button>
        <el-button @click="chooseUserAction(onToggleStatus)">{{ managedUser.status ? '禁用' : '启用' }}</el-button>
        <el-button @click="chooseUserAction(onResetPassword)">重置密码</el-button>
        <el-button type="danger" plain @click="chooseUserAction(onDelete)">删除</el-button>
      </div>
    </PrismOptionsDialog>

    <PrismOptionsDialog v-model="filtersVisible" title="筛选用户">
      <div class="user-filter-fields">
        <label>
          <span>角色</span>
          <el-select v-model="draftFilters.role" aria-label="用户角色">
            <el-option label="全部角色" value="all" />
            <el-option v-for="(label, role) in roleLabels" :key="role" :label="label" :value="role" />
          </el-select>
        </label>
        <label>
          <span>状态</span>
          <el-select v-model="draftFilters.status" aria-label="用户状态">
            <el-option label="全部状态" value="all" />
            <el-option :label="statusLabels[1]" :value="1" />
            <el-option :label="statusLabels[0]" :value="0" />
          </el-select>
        </label>
      </div>
      <template #footer>
        <el-button @click="filtersVisible = false">取消</el-button>
        <el-button type="primary" @click="applyFilters">应用</el-button>
      </template>
    </PrismOptionsDialog>

    <el-dialog
      v-model="roleDialogVisible"
      title="编辑角色"
      width="min(520px, calc(100vw - 24px))"
      :close-on-click-modal="!submitting"
      :close-on-press-escape="!submitting"
      :show-close="!submitting"
      append-to-body
    >
      <el-form label-width="90px">
        <el-form-item label="用户">{{ selectedUser?.username }}</el-form-item>
        <el-form-item label="基础角色">
          <el-radio-group v-model="selectedRole" class="role-options" :disabled="submitting">
            <el-radio value="user">普通用户(可管理自己的项目)</el-radio>
            <el-radio value="reviewer">审查员(可审查,项目操作受权限约束)</el-radio>
            <el-radio value="admin">管理员(程序内管理权限)</el-radio>
          </el-radio-group>
        </el-form-item>
        <!-- 项目影响说明:角色变更不影响已建项目归属,仅改变后续可见范围 -->
        <el-alert
          v-if="selectedRole === 'admin'"
          type="success"
          :closable="false"
          show-icon
          title="该用户创建的项目与代码会保留,且变为管理员后可查看/管理全部用户的项目"
        />
        <el-alert
          v-else-if="selectedRole === 'reviewer'"
          type="warning"
          :closable="false"
          show-icon
          title="该用户创建的项目会保留(仍归其所有);审查员侧重审查,项目入口和操作按实时权限点与项目成员范围显示"
        />
        <el-alert
          v-else
          type="info"
          :closable="false"
          show-icon
          title="该用户创建的项目会保留,仅可管理自己的项目"
        />
      </el-form>
      <template #footer>
        <el-button :disabled="submitting" @click="roleDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="onConfirmRole">确定</el-button>
      </template>
    </el-dialog>

    <el-dialog
      v-model="passwordDialogVisible"
      title="密码已重置"
      width="min(520px, 92vw)"
      destroy-on-close
      @closed="clearTemporaryPassword"
    >
      <el-alert
        type="warning"
        :closable="false"
        show-icon
        title="旧设备会话已强制下线。随机密码仅显示这一次，请立即通过安全渠道交给用户。"
      />
      <p class="password-owner">账号：{{ resetPasswordUsername }}</p>
      <el-input :model-value="temporaryPassword" readonly class="temporary-password">
        <template #append>
          <el-tooltip content="复制随机密码" placement="top">
            <el-button :icon="CopyDocument" aria-label="复制随机密码" @click="copyTemporaryPassword" />
          </el-tooltip>
        </template>
      </el-input>
      <template #footer>
        <el-button type="primary" @click="passwordDialogVisible = false">我已保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { useAgentPageRefresh } from '@/composables/useAgentPageRefresh'
import { useAgentChatScope } from '@/composables/useAgentChatScope'
import { useUserStore } from '@/stores/user'
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { CopyDocument } from '@element-plus/icons-vue'

import EmptyState from '@/components/common/EmptyState.vue'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { getUsers, toggleUserStatus, resetPassword, deleteUser } from '@/api/user'
import { listRoles, assignUserRoles } from '@/api/rbac'
import type { Role } from '@/types/rbac'
import type { UserListItem } from '@/types/user'
import { formatDateTime } from '@/utils/format'
import { getToken } from '@/utils/token'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { ElMessage } from 'element-plus/es/components/message/index'

type UserRow = UserListItem

const userStore = useUserStore()
const canManageUsers = computed(() => Boolean(userStore.profile && userStore.token && userStore.isAdmin()))
const userScope = useAgentChatScope(
  () => userStore.profile?.id,
  () => userStore.token,
  () => canManageUsers.value ? 'manage' : '',
)
function captureUserRequest() {
  const token = userStore.token
  if (!canManageUsers.value || getToken() !== token) return null
  const scopeCurrent = userScope.capture()
  return { token, isCurrent: () => scopeCurrent() && getToken() === token }
}

const loading = ref(false)
const submitting = ref(false)
const users = ref<UserRow[]>([])
const loadError = ref('')
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const keyword = ref('')
const appliedKeyword = ref('')
const managedUserId = ref<number | null>(null)
const managedUser = computed(() => users.value.find(row => row.id === managedUserId.value && row.username !== 'admin'))
const actionsVisible = computed({
  get: () => Boolean(managedUser.value),
  set: (visible: boolean) => { if (!visible) managedUserId.value = null },
})
const filtersVisible = ref(false)
const filters = reactive<{ role: string; status: 'all' | 0 | 1 }>({ role: 'all', status: 'all' })
const draftFilters = reactive({ ...filters })

const roleDialogVisible = ref(false)
const selectedUser = ref<UserRow | null>(null)
const selectedRole = ref('user')
const allRoles = ref<Role[]>([])
const passwordDialogVisible = ref(false)
const resetPasswordUsername = ref('')
const temporaryPassword = ref('')
let listRequest = 0
let visibleQuery = ''
let rolesRequest: Promise<Role[]> | null = null

/** 基础角色(RBAC 内置编码,与 user.role 旧列一一对应) */
const BASE_ROLE_CODES = ['user', 'reviewer', 'admin'] as const
const roleLabels: Record<string, string> = {
  super_admin: '超级管理员',
  admin: '管理员',
  reviewer: '审查员',
  user: '普通用户',
}

const statusLabels = { 0: '禁用', 1: '启用' }
const filterSummary = computed(() => [
  filters.role === 'all' ? '' : roleLabel(filters.role),
  filters.status === 'all' ? '' : statusLabels[filters.status],
].filter(Boolean).join(' · '))

function roleLabel(role: string) {
  return roleLabels[role] ?? role
}

/** 角色目录只共享进行中的请求；它失败时用户列表仍可独立加载和展示。 */
function loadRoles(): Promise<Role[]> {
  if (allRoles.value.length) return Promise.resolve(allRoles.value)
  if (!rolesRequest) {
    const scope = captureUserRequest()
    if (!scope) return Promise.resolve([])
    const request = listRoles(scope.token)
      .then((roles) => {
        if (scope.isCurrent()) allRoles.value = roles
        return roles
      })
      .finally(() => {
        if (rolesRequest === request) rolesRequest = null
      })
    rolesRequest = request
  }
  return rolesRequest
}

function roleType(role: string) {
  const map: Record<string, string> = { super_admin: 'danger', admin: 'warning', reviewer: 'warning', user: 'info' }
  return map[role] ?? 'info'
}

/** 头像首字母占位:优先昵称首字,回退用户名首字(不引入新组件)。 */
function avatarInitial(row: UserListItem): string {
  const source = (row.nickname || '').trim() || row.username
  return source ? source.charAt(0).toUpperCase() : '?'
}

async function loadData() {
  const scope = captureUserRequest()
  if (!scope) return
  const { token, isCurrent } = scope
  const request = ++listRequest
  const params: Record<string, unknown> = { page: page.value, page_size: pageSize.value }
  if (appliedKeyword.value) params.keyword = appliedKeyword.value
  if (filters.role !== 'all') params.role = filters.role
  if (filters.status !== 'all') params.status = filters.status
  const query = JSON.stringify(params)
  if (visibleQuery !== query) clearVisibleUsers()
  loading.value = true
  loadError.value = ''
  try {
    const data = await getUsers(params, token)
    if (!isCurrent() || request !== listRequest) return
    const lastPage = Math.max(1, Math.ceil(data.total / pageSize.value))
    total.value = data.total
    if (page.value > lastPage && !data.items.length) {
      page.value = lastPage
      if (total.value > 0) {
        await loadData()
        return
      }
    }
    users.value = data.items
    visibleQuery = query
    if (!managedUser.value) managedUserId.value = null
  } catch (error) {
    if (!isCurrent() || request !== listRequest) return
    clearVisibleUsers()
    const failure = error as { code?: number; response?: { status?: number }; message?: string } | null
    const code = Number(failure?.code)
    if (failure?.response?.status === 403 || code === 403 || (code >= 40300 && code < 40400)) {
      page.value = 1
      total.value = 0
    }
    loadError.value = (typeof failure?.message === 'string' && failure.message.trim()) || '用户列表加载失败，请重试。'
  } finally {
    if (isCurrent() && request === listRequest) loading.value = false
  }
}

function clearVisibleUsers(): void {
  users.value = []
  visibleQuery = ''
  managedUserId.value = null
}

function applySearch(): void {
  const query = keyword.value.trim()
  if (query !== appliedKeyword.value) {
    page.value = 1
    appliedKeyword.value = query
  }
  void loadData()
}

function openUserActions(row: UserRow): void {
  if (row.username === 'admin' || !captureUserRequest()) return
  managedUserId.value = row.id
}

async function chooseUserAction(action: (row: UserRow) => Promise<void>): Promise<void> {
  const row = managedUser.value
  const scope = captureUserRequest()
  if (!row || !scope) return
  managedUserId.value = null
  await nextTick()
  if (scope.isCurrent()) await action(row)
}

function openFilters() {
  if (!canManageUsers.value) return
  Object.assign(draftFilters, filters)
  filtersVisible.value = true
}

function applyFilters() {
  if (!canManageUsers.value || !filtersVisible.value) return
  filtersVisible.value = false
  if (filters.role === draftFilters.role && filters.status === draftFilters.status) return
  Object.assign(filters, draftFilters)
  page.value = 1
  void loadData()
}

function changePage(value: number) {
  if (page.value === value) return
  page.value = value
  void loadData()
}

function changePageSize(value: number) {
  if (pageSize.value === value) return
  pageSize.value = value
  page.value = Math.min(page.value, Math.max(1, Math.ceil(total.value / value)))
  void loadData()
}

async function onSetRole(row: UserRow) {
  const scope = captureUserRequest()
  if (!scope) return
  const { isCurrent } = scope
  try {
    const roles = await loadRoles()
    if (!roles.length) throw new Error('角色目录为空')
  } catch {
    if (isCurrent()) ElMessage.error('角色目录加载失败，请稍后重试。')
    return
  }
  if (!isCurrent()) return
  selectedUser.value = row
  selectedRole.value = BASE_ROLE_CODES.includes(row.role as never) ? row.role : 'user'
  roleDialogVisible.value = true
}

async function onConfirmRole() {
  const row = selectedUser.value
  const scope = captureUserRequest()
  if (!scope || !row || submitting.value) return
  const { token, isCurrent } = scope
  const role = selectedRole.value
  submitting.value = true
  try {
    // 统一走 RBAC 覆盖式分配：每个账号只能有一个基础角色。
    const baseRole = allRoles.value.find((r) => r.code === role)
    if (!baseRole) throw new Error('基础角色不存在')
    await assignUserRoles(row.id, {
      user_id: row.id,
      role_ids: [baseRole.id],
    }, token)
    if (!isCurrent()) return
    row.role = role
    ElMessage.success('角色已保存')
    roleDialogVisible.value = false
    void loadData()
  } catch (error) {
    if (isCurrent()) throw error
  } finally {
    if (isCurrent()) submitting.value = false
  }
}

async function onToggleStatus(row: UserListItem) {
  const scope = captureUserRequest()
  if (!scope) return
  const { token, isCurrent } = scope
  const newStatus = row.status ? 0 : 1
  try {
    await ElMessageBox.confirm(
      `确定要${newStatus ? '启用' : '禁用'}用户「${row.username}」吗？`,
      '确认操作',
      { type: 'warning' },
    )
    if (!isCurrent()) return
    await toggleUserStatus(row.id, newStatus, token)
    if (!isCurrent()) return
    ElMessage.success('操作成功')
    loadData()
  } catch {
    /* canceled */
  }
}

async function onResetPassword(row: UserListItem) {
  const scope = captureUserRequest()
  if (!scope) return
  const { token, isCurrent } = scope
  try {
    await ElMessageBox.confirm(`确定要重置用户「${row.username}」的密码并强制下线其旧会话吗？`, '确认重置密码', {
      type: 'warning',
    })
    if (!isCurrent()) return
    const data = await resetPassword(row.id, token)
    if (!isCurrent()) return
    resetPasswordUsername.value = row.username
    temporaryPassword.value = data.temporary_password
    passwordDialogVisible.value = true
  } catch {
    /* canceled */
  }
}

async function copyTemporaryPassword() {
  const scope = captureUserRequest()
  if (!scope || !passwordDialogVisible.value || !temporaryPassword.value) return
  const { isCurrent } = scope
  try {
    await navigator.clipboard.writeText(temporaryPassword.value)
    if (isCurrent()) ElMessage.success('随机密码已复制')
  } catch {
    if (isCurrent()) ElMessage.warning('浏览器未允许自动复制，请手动选择密码')
  }
}

function clearTemporaryPassword() {
  if (passwordDialogVisible.value) return
  temporaryPassword.value = ''
  resetPasswordUsername.value = ''
}

async function onDelete(row: UserListItem) {
  const scope = captureUserRequest()
  if (!scope) return
  const { token, isCurrent } = scope
  try {
    await ElMessageBox.confirm(
      `确定要删除用户「${row.username}」吗?\n删除为软删除:该账号将无法登录,但其项目与历史数据会保留。`,
      '确认删除用户',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
    if (!isCurrent()) return
    await deleteUser(row.id, token)
    if (!isCurrent()) return
    ElMessage.success(`用户「${row.username}」已删除`)
    loadData()
  } catch {
    /* canceled */
  }
}

function loadAccountData() {
  if (!canManageUsers.value) return
  void loadRoles().catch(() => {
    /* 用户列表与角色目录并行；目录失败时只影响角色编辑入口。 */
  })
  void loadData()
}

watch([() => userStore.profile?.id, () => userStore.token, canManageUsers], () => {
  clearVisibleUsers()
  total.value = 0
  loading.value = false
  loadError.value = ''
  page.value = 1
  keyword.value = ''
  appliedKeyword.value = ''
  pageSize.value = 20
  filtersVisible.value = false
  Object.assign(filters, { role: 'all', status: 'all' })
  Object.assign(draftFilters, filters)
  roleDialogVisible.value = false
  selectedUser.value = null
  selectedRole.value = 'user'
  submitting.value = false
  allRoles.value = []
  rolesRequest = null
  passwordDialogVisible.value = false
  clearTemporaryPassword()
  // 登录可能在同一轮依次写入 token 与账号，等会话确定后只重新读取一次。
  const isCurrent = userScope.capture()
  void nextTick(() => {
    if (isCurrent()) loadAccountData()
  })
}, { flush: 'sync' })

onMounted(loadAccountData)

useAgentPageRefresh({
  pages: ['/admin/access'],
  refresh: loadData,
  canRefresh: () => canManageUsers.value && !filtersVisible.value
    && !actionsVisible.value && !roleDialogVisible.value && !passwordDialogVisible.value && !submitting.value,
})
</script>

<style scoped lang="scss">
.user-manage-page {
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

.filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}

.filter-bar > .el-button + .el-button { margin-inline-start: 0; }
.user-search-input { width: min(100%, 220px); }
.filter-summary { color: var(--el-text-color-secondary); font-size: 0.875rem; }
.user-filter-fields { display: grid; gap: 12px; }
.user-filter-fields label { display: grid; gap: 6px; }
.user-action-menu { display: grid; gap: 8px; overflow-wrap: anywhere; }
.user-action-menu .el-button { justify-content: flex-start; margin-inline-start: 0; }
.role-options { display: grid; gap: 8px; }
.role-options :deep(.el-radio) { margin-inline-end: 0; height: auto; white-space: normal; }

/* ── 用户卡片列表(替代表格:头像+名称/徽章为主行,元信息降级为次行) ── */
.user-cards { display: grid; gap: 10px; min-height: 120px; }
.user-load-error {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid #f4c7c7;
  border-radius: 10px;
  background: #fff7f7;
  color: #9b2c2c;
  font-size: 13px;
}
.user-load-error button {
  flex: 0 0 auto;
  min-height: 36px;
  padding: 6px 12px;
  border: 1px solid currentColor;
  border-radius: 7px;
  background: #fff;
  color: #6a63e9;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
.user-load-error button:disabled { opacity: 0.6; cursor: wait; }
.user-load-error button:focus-visible { outline: 2px solid #5b58e8; outline-offset: 2px; }
.user-card {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto;
  gap: 14px; align-items: center;
  padding: 12px 16px 12px 12px; border-radius: 12px;
  background: #fff; border: 1px solid var(--gray-100, #eef0f4);
  transition: transform .16s ease, box-shadow .16s ease, border-color .16s ease;
}
.user-card:hover {
  transform: translateY(-1.5px);
  box-shadow: 0 10px 24px rgba(23, 34, 62, .07);
  border-color: var(--brand-300, #a8c4fa);
}
.user-card.is-disabled .uc-name { color: var(--gray-500, #6e7689); }
.uc-band { width: 4px; height: 40px; border-radius: 999px; }
.uc-band[data-status='active'] { background: #40a35f; }
.uc-band[data-status='disabled'] { background: var(--sev-severe, #dc4961); }
.uc-avatar {
  width: 40px; height: 40px; border-radius: 50%;
  display: grid; place-items: center;
  font-size: 16px; font-weight: 600; color: #fff;
  background: linear-gradient(135deg, var(--brand-400, #6f9df7), var(--brand-600, #2f5ce0));
  user-select: none;
}
.uc-avatar[data-status='disabled'] {
  background: var(--gray-300, #cfd4dc);
  color: var(--gray-500, #6e7689);
}
.uc-main { display: grid; gap: 5px; min-width: 0; }
.uc-line1 { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.uc-name { font-size: 13.5px; font-weight: 600; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.uc-username { font-size: 11.5px; color: var(--gray-500, #6e7689); max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.uc-line2 { display: flex; gap: 14px; flex-wrap: wrap; font-size: 11px; color: var(--gray-500, #6e7689); }
.uc-email { max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.uc-actions { display: flex; gap: 4px; align-items: center; justify-content: flex-end; flex-wrap: wrap; }

@media (prefers-reduced-motion: reduce) {
  .user-card { transition: none; }
  .user-card:hover { transform: none; box-shadow: none; }
}
@media (max-width: 760px) {
  .user-card { grid-template-columns: auto minmax(0, 1fr); }
  .uc-band { display: none; }
  .uc-actions { grid-column: 1 / -1; justify-content: flex-start; }
  .uc-line2 { gap: 8px; }
}

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

.pagination-wrapper :deep(.el-pagination) {
  flex-wrap: wrap;
  justify-content: flex-end;
  row-gap: 8px;
  max-width: 100%;
}

.protected-admin {
  color: var(--el-text-color-secondary);
  font-size: 13px;
}

.extra-role-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.extra-role-label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.extra-role-name {
  font-weight: 500;
}

.extra-role-code {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.password-owner {
  margin: 18px 0 8px;
  color: var(--el-text-color-regular);
}

.temporary-password {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
</style>
