<template>
  <div class="profile-center-page">
    <div class="page-header">
      <h2>个人中心</h2>
      <p class="page-sub">查看账户资料、管理头像与密码</p>
    </div>

    <div class="profile-grid">
      <el-card shadow="hover" class="info-card">
        <h3 class="block-title">账户信息</h3>
        <el-descriptions :column="1" border size="default">
          <el-descriptions-item label="用户名">{{ profile?.username || '-' }}</el-descriptions-item>
          <el-descriptions-item label="昵称">{{ profile?.nickname || '-' }}</el-descriptions-item>
          <el-descriptions-item label="邮箱">{{ profile?.email || '-' }}</el-descriptions-item>
          <el-descriptions-item label="角色">
            <el-tag :type="roleTagType" size="small">{{ roleLabel }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="profile?.status === 1 ? 'success' : 'danger'" size="small">
              {{ profile?.status === 1 ? '正常' : '已禁用' }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="最近登录">
            {{ formatDate(profile?.last_login) }}
          </el-descriptions-item>
          <el-descriptions-item label="注册时间">
            {{ formatDate(profile?.create_time) }}
          </el-descriptions-item>
        </el-descriptions>
      </el-card>

      <el-card shadow="hover" class="avatar-card">
        <h3 class="block-title">我的头像</h3>
        <div class="avatar-current">
          <UserAvatar :avatar="currentAvatar" :name="userStore.displayName || ''" :user-id="profile?.id || 0" :size="72" />
          <div class="avatar-meta">
            <p class="avatar-tip">PNG、JPEG、WebP、GIF，最大 512 KB</p>
            <div class="avatar-buttons">
              <input ref="avatarInput" type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden @change="onUploadChange">
              <el-button :loading="avatarBusy" :disabled="avatarBusy" @click="avatarInput?.click()">上传图片</el-button>
              <el-button v-if="currentAvatar" :disabled="avatarBusy" size="small" text type="danger" @click="onClearAvatar">恢复默认</el-button>
            </div>
          </div>
        </div>
        <p v-if="avatarError && !avatarDialogOpen" role="alert" class="avatar-error">{{ avatarError }}</p>
        <button v-if="avatarError && pendingAvatarAction && !avatarDialogOpen" type="button" class="avatar-retry" :disabled="avatarBusy" @click="retryAvatar">重试</button>
        <el-button ref="avatarDialogButton" aria-haspopup="dialog" :disabled="avatarBusy" @click="openAvatarDialog">更换头像</el-button>
        <PrismOptionsDialog :model-value="avatarDialogOpen" title="更换头像" :busy="avatarBusy"
                            @update:model-value="onAvatarDialogUpdate" @closed="onAvatarDialogClosed">
          <p v-if="avatarError" role="alert" class="avatar-error">{{ avatarError }}</p>
          <div class="builtin-grid">
            <button
              v-for="item in BUILTIN_AVATARS"
              :key="item.key"
              :disabled="avatarBusy"
              type="button"
              class="builtin-item"
              :class="{ on: currentAvatar === `builtin:${item.key}` }"
              :aria-pressed="currentAvatar === `builtin:${item.key}`"
              :title="item.label"
              @click="onPickBuiltin(item.key)"
            >
              <UserAvatar :avatar="`builtin:${item.key}`" :size="44" />
              <span>{{ item.label }}</span>
            </button>
          </div>
          <template #footer>
            <button v-if="avatarError && pendingAvatarAction" type="button" class="avatar-retry" :disabled="avatarBusy" @click="retryAvatar">重试</button>
            <el-button :disabled="avatarBusy" @click="closeAvatarDialog">取消</el-button>
          </template>
        </PrismOptionsDialog>
      </el-card>

      <el-card shadow="hover" class="action-card">
        <h3 class="block-title">账户操作</h3>
        <div class="action-row">
          <div>
            <p class="action-title">界面外观</p>
            <p class="action-desc">在浅色、深色或跟随系统外观之间一键切换</p>
          </div>
          <div class="theme-switch-group" role="group" aria-label="界面外观">
            <el-button
              v-for="[val, label] in [['light', '浅色'], ['dark', '深色'], ['system', '跟随系统']] as const"
              :key="val"
              size="small"
              :type="themeMode === val ? 'primary' : 'default'"
              @click="setTheme(val)"
            >
              {{ label }}
            </el-button>
          </div>
        </div>
        <div class="action-row">
          <div>
            <p class="action-title">偏好设置(小菱)</p>
            <p class="action-desc">技术栈、关注方向与兴趣,小菱据此更懂你</p>
          </div>
          <el-button type="primary" plain @click="openPreferenceDialog">去设置</el-button>
        </div>
        <div class="action-row">
          <div>
            <p class="action-title">修改密码</p>
            <p class="action-desc">发现密码泄露或账户异常时及时修改，避免重复使用密码</p>
          </div>
          <el-button type="primary" @click="goChangePassword">前往修改</el-button>
        </div>
        <div class="action-row">
          <div>
            <p class="action-title">API 配置</p>
            <p class="action-desc">配置个人大模型 API Key 和端点</p>
          </div>
          <el-button type="primary" plain @click="goApiConfig">前往配置</el-button>
        </div>
        <div class="action-row">
          <div>
            <p class="action-title">退出登录</p>
            <p class="action-desc">结束当前登录并返回登录页</p>
          </div>
          <el-button @click="handleLogout">退出</el-button>
        </div>

      </el-card>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRouter } from 'vue-router'

import { formatServerTime } from '@/utils/serverTime'
import { useUserStore } from '@/stores/user'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { ElMessage } from 'element-plus/es/components/message/index'

import { clearAvatar, setBuiltinAvatar, uploadAvatarImage } from '@/api/avatar'
import UserAvatar from '@/components/common/UserAvatar.vue'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { getToken } from '@/utils/token'
import { BUILTIN_AVATARS, invalidateAvatarCache } from '@/constants/avatars'
import { useTheme } from '@/composables/useTheme'

const { themeMode, setTheme } = useTheme()

const router = useRouter()
const userStore = useUserStore()

const profile = computed(() => userStore.profile)
const currentAvatar = ref('')

const roleLabel = computed(() => {
  switch (profile.value?.role) {
    case 'super_admin':
      return '超级管理员'
    case 'admin':
      return '管理员'
    case 'reviewer':
      return '审查员'
    default:
      return '普通用户'
  }
})

const roleTagType = computed<'danger' | 'warning' | 'primary'>(() => {
  if (profile.value?.role === 'admin' || profile.value?.role === 'super_admin') return 'danger'
  if (profile.value?.role === 'reviewer') return 'warning'
  return 'primary'
})

const avatarInput = ref<HTMLInputElement | null>(null)
const avatarDialogButton = ref<{ $el?: HTMLElement } | null>(null)
const avatarDialogOpen = ref(false)
const avatarBusy = ref(false)
const avatarError = ref('')
const pendingAvatarAction = ref<((token: string) => Promise<{ avatar: string | null }>) | null>(null)
let avatarRequestGeneration = 0
let focusAfterAvatarSave = false
function formatDate(time?: string): string {
  return time ? formatServerTime(time, 'minute') : '-'
}

/* ── 头像 ── */
function syncAvatarFromProfile(): void {
  currentAvatar.value = profile.value?.avatar || ''
}
syncAvatarFromProfile()

function captureAvatarTarget() {
  const userId = profile.value?.id
  const token = userStore.token
  const generation = avatarRequestGeneration
  if (!userId || !token || getToken() !== token) return null
  return {
    token,
    isCurrent: () => generation === avatarRequestGeneration && profile.value?.id === userId && userStore.token === token && getToken() === token,
  }
}

function openAvatarDialog(): void {
  focusAfterAvatarSave = false
  pendingAvatarAction.value = null
  avatarError.value = ''
  avatarDialogOpen.value = true
}

function onAvatarDialogUpdate(open: boolean): void {
  if (!open && avatarDialogOpen.value) closeAvatarDialog()
}

function onAvatarDialogClosed(): void {
  if (!focusAfterAvatarSave || avatarDialogOpen.value) return
  focusAfterAvatarSave = false
  avatarDialogButton.value?.$el?.focus({ preventScroll: true })
}

async function changeAvatar(action: (token: string) => Promise<{ avatar: string | null }>): Promise<void> {
  if (avatarBusy.value) return
  const target = captureAvatarTarget()
  if (!target) return
  pendingAvatarAction.value = action
  avatarBusy.value = true
  avatarError.value = ''
  try {
    const result = await action(target.token)
    if (!target.isCurrent()) return
    const userId = profile.value?.id
    if (userId) invalidateAvatarCache(userId)
    currentAvatar.value = result.avatar || ''
    if (userStore.profile) userStore.profile.avatar = result.avatar
    pendingAvatarAction.value = null
    // 保存时入口暂时禁用了，关窗后再将焦点交回同一个入口。
    focusAfterAvatarSave = avatarDialogOpen.value
    avatarDialogOpen.value = false
    ElMessage.success('头像已更新')
  } catch {
    if (!target.isCurrent()) return
    avatarError.value = '头像更新失败，保留原有头像，请重新选择或上传。'
  } finally {
    if (target.isCurrent()) avatarBusy.value = false
  }
}
function onPickBuiltin(key: string) { return changeAvatar(token => setBuiltinAvatar(key, token)) }
async function onUploadChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  if (file.size > 512 * 1024) {
    pendingAvatarAction.value = null
    avatarError.value = '图片不能超过 512KB'
    return
  }
  await changeAvatar(token => uploadAvatarImage(file, token))
}
function onClearAvatar() { return changeAvatar(token => clearAvatar(token)) }
function closeAvatarDialog() {
  if (avatarBusy.value) return
  pendingAvatarAction.value = null
  avatarError.value = ''
  avatarDialogOpen.value = false
}
function retryAvatar() {
  const action = pendingAvatarAction.value
  if (action) return changeAvatar(action)
}
watch([() => profile.value?.id, () => userStore.token], () => {
  avatarRequestGeneration += 1
  focusAfterAvatarSave = false
  avatarBusy.value = false
  avatarDialogOpen.value = false
  pendingAvatarAction.value = null
  avatarError.value = ''
  syncAvatarFromProfile()
})
watch(() => profile.value?.avatar, syncAvatarFromProfile)

function openPreferenceDialog(): void {
  window.dispatchEvent(new Event('prism:open-preference-dialog'))
}

function goChangePassword(): void {
  router.push('/profile/password')
}

function goApiConfig(): void {
  router.push('/profile/api-config')
}

async function handleLogout(): Promise<void> {
  try {
    await ElMessageBox.confirm('确认退出登录?', '提示', { type: 'warning' })
    await userStore.logout()
    router.replace('/login')
  } catch {
    /* user cancelled */
  }
}


</script>

<style scoped lang="scss">
.profile-center-page {
  padding: var(--spacing-lg);
}

.page-header {
  margin-bottom: var(--spacing-lg);

  h2 {
    margin: 0 0 4px;
    font-size: 20px;
    font-weight: 600;
  }

  .page-sub {
    margin: 0;
    color: var(--color-text-secondary, #909399);
    font-size: 13px;
  }
}

.profile-grid {
  display: grid;
  grid-template-columns: 1fr 1.2fr;
  gap: var(--spacing-md);

  @media (max-width: 900px) {
    grid-template-columns: 1fr;
  }
}

.block-title {
  margin: 0 0 14px;
  font-size: 15px;
  font-weight: 600;
}

/* ── 头像卡 ── */
.avatar-current {
  display: flex; gap: 16px; align-items: center; padding-bottom: 14px;
  border-bottom: 1px dashed var(--color-border-light, #ebeef5); margin-bottom: 14px;
}
.avatar-meta { flex: 1; min-width: 0; }
.avatar-error, .avatar-retry { color: var(--el-color-danger); }
.avatar-retry { padding: 0; border: 0; background: none; font: inherit; cursor: pointer; }
.builtin-item:disabled { opacity: .6; cursor: wait; }
.avatar-tip { margin: 0 0 8px; font-size: 12px; color: var(--color-text-secondary, #909399); line-height: 1.6; }
.avatar-buttons { display: flex; gap: 10px; align-items: center; }
.upload-label { cursor: pointer; }
.upload-btn {
  display: inline-block; padding: 6px 14px; border-radius: 999px; font-size: 12.5px;
  background: linear-gradient(135deg, var(--brand-500, #4078f4), var(--brand-600, #2f5ce0));
  color: #fff; font-weight: 600;
}
.builtin-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(76px, 1fr)); gap: 10px;
}
.builtin-item {
  display: grid; justify-items: center; gap: 5px; padding: 10px 4px 8px;
  border: 1.5px solid var(--color-border-light, #ebeef5); border-radius: 10px;
  background: #fff; cursor: pointer; font-size: 11.5px; color: var(--color-text-secondary, #909399);
  transition: all .16s ease;
  &:hover { border-color: var(--brand-300, #a8c4fa); transform: translateY(-2px); }
  &.on { border-color: var(--brand-500, #4078f4); background: var(--brand-50, #eef4ff); color: var(--brand-600, #2f5ce0); box-shadow: 0 4px 12px rgba(64,120,244,.14); }
}
@media (prefers-reduced-motion: reduce) {
  .builtin-item { transition: none; &:hover { transform: none; } }
}

.action-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 0;
  border-bottom: 1px solid var(--color-border-light, #ebeef5);

  &:last-of-type {
    border-bottom: none;
  }

  .action-title {
    margin: 0 0 4px;
    font-size: 14px;
    font-weight: 500;
    color: var(--color-text-primary, #303133);
  }

  .action-desc {
    margin: 0;
    font-size: 12px;
    color: var(--color-text-secondary, #909399);
  }
}

.pref-form {
  margin-top: 8px;

  .pref-tip {
    margin-left: 12px;
    font-size: 12px;
    color: var(--color-text-secondary, #909399);
  }
}
</style>
