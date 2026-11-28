<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ArrowDown, SwitchButton, Search, Menu } from '@element-plus/icons-vue'

import { useUserStore } from '@/stores/user'
import { useWorkspaceStore } from '@/stores/workspace'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import type { UserRole } from '@/utils/roleHome'
import { isNavigationPathAllowed } from '@/utils/agentNavigation'
import UserAvatar from '@/components/common/UserAvatar.vue'
import PrismMascot from '@/components/ai/PrismMascot.vue'
import { adminAssistantUnreadKey } from '@/utils/assistantSurface'

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()
const workspaceStore = useWorkspaceStore()
const emit = defineEmits<{
  (e: 'toggle-sidebar'): void
}>()

interface SearchItem {
  title: string
  description: string
  path?: string
  action?: 'agent'
  admin?: boolean
  roles?: UserRole[]
  topNav?: boolean
}

const searchVisible = ref(false)
const searchKeyword = ref('')
const openAgentChat = inject<() => void>('openAgentChat', () => {})
const adminUnread = inject(adminAssistantUnreadKey, ref(0))

const crumbs = computed(() => {
  const titles: string[] = []
  for (const match of route.matched) {
    const t = match.meta?.title as string | undefined
    if (t && !titles.includes(t)) titles.push(t)
  }
  if (titles.length === 0 && route.meta?.title) {
    titles.push(route.meta.title as string)
  }
  return titles
})

const roleLabel = computed(() => {
  const role = userStore.profile?.role
  if (role === 'super_admin') return '超级管理员'
  if (role === 'admin') return '管理员'
  if (role === 'reviewer') return '审查员'
  return '普通用户'
})

const isAdmin = computed(() => userStore.isAdmin())
const canUseAgent = computed(() => userStore.hasPermission('agent:chat'))

const searchItems = computed<SearchItem[]>(() => {
  const items: SearchItem[] = [
    { title: '工作台', description: '查看审查任务、风险分布和最近活动', path: '/dashboard', roles: ['admin', 'user', 'reviewer'], topNav: true },
    { title: '项目管理', description: '管理项目、上传代码文件和编辑项目信息', path: '/projects', roles: ['user'], topNav: true },
    { title: '代码中心', description: '按项目浏览、编辑和管理代码文件', path: '/code', roles: ['user'] },
    { title: '发起审查', description: '选择项目文件并启动 Agent 代码审查', path: '/reviews/start', roles: ['user', 'reviewer'] },
    { title: '审查任务', description: '查看历史审查任务和处理状态', path: '/reviews', roles: ['user', 'reviewer'], topNav: true },
    { title: '渗透测试', description: '发起授权渗透测试、审批授权并查看阶段与发现', path: '/pentests', roles: ['user', 'reviewer'] },
    { title: '远程网站评估', description: '申请并批准远程目标授权，对已授权网站做受限只读评估', path: '/remote-pentests', roles: ['admin', 'user', 'reviewer'] },
    { title: '问题追踪', description: '查看并跟进未修复、待复查和已处理的问题', path: '/issues', roles: ['user', 'reviewer'] },
    { title: '代码沙箱', description: '创建隔离环境并运行代码验证', path: '/sandboxes', roles: ['user', 'reviewer', 'admin'] },
    { title: '安全与审查规则', description: '统一查看安全态势并配置审查维度', path: '/security', roles: ['user', 'reviewer'] },
    { title: '审查报告', description: '查看和导出审查报告', path: '/reports', roles: ['user', 'reviewer'], topNav: true },
    { title: '操作审计', description: '查看审查员可见范围内的操作审计记录', path: '/audit', roles: ['reviewer'] },
    { title: 'Agent 工作台', description: '查看 Agent 并创建和测试个人草稿', path: '/agents', roles: ['user', 'reviewer'] },
    { title: '开发者论坛', description: '提问、分享经验和交流审查实践', path: '/forum', roles: ['admin', 'user', 'reviewer'] },
    { title: '个人知识库', description: '管理个人 RAG 文档、同步与检索', path: '/knowledge', roles: ['user', 'reviewer'] },
    { title: '我的钱包', description: '查看个人积分余额、充值、会员和订单', path: '/billing' },
    { title: '支持中心', description: '提交支持工单和意见反馈并跟踪处理进度', path: '/support', roles: ['admin', 'user', 'reviewer'] },
    { title: '修改密码', description: '更新当前账号登录密码', path: '/profile/password', roles: ['admin', 'user', 'reviewer'] },
    { title: '个人中心', description: '维护个人资料和账号设置', path: '/profile', roles: ['admin', 'user', 'reviewer'] },
    { title: '小菱助手', description: '打开小菱，咨询代码审查问题或安排 Agent 任务', action: 'agent' },
    { title: '用户与权限', description: '统一管理用户、角色和权限点', path: '/admin/access', admin: true },
    { title: '运行与审计', description: '查看运行总览、调用日志和系统审计', path: '/admin/operations', admin: true },
    { title: 'Agent 治理', description: '管理 Agent、知识、技能和发布审批', path: '/admin/governance', admin: true },
    { title: '平台配置', description: '管理模型、RAG、内测码和运行节点', path: '/admin/platform', admin: true },
  ]
  return items.filter((item) => {
    if (item.admin && !isAdmin.value) return false
    if (item.action === 'agent' && !canUseAgent.value) return false
    if (item.path && !isNavigationPathAllowed(router, item.path, userStore)) return false
    if (item.path === '/forum' && workspaceStore.hasEnterpriseMembership !== false) return false
    if (item.path && router.resolve({ path: item.path }).meta.workspace === 'personal'
      && workspaceStore.activeSpace === 'enterprise') return false
    return true
  })
})

const topNavItems = computed(() => searchItems.value.filter((item) => item.topNav && item.path))

const filteredSearchItems = computed(() => {
  const keyword = searchKeyword.value.trim().toLowerCase()
  if (!keyword) return searchItems.value
  return searchItems.value.filter((item) => {
    const haystack = `${item.title} ${item.description} ${item.path ?? ''}`.toLowerCase()
    return haystack.includes(keyword)
  })
})

/**
 * 切换移动端侧边栏显示状态
 * @returns void
 */
function toggleSidebar(): void {
  emit('toggle-sidebar')
}

/**
 * 打开功能导航面板
 * @returns void
 */
function openSearch(): void {
  searchKeyword.value = ''
  searchVisible.value = true
}

/**
 * 关闭功能导航面板
 * @returns void
 */
function closeSearch(): void {
  searchVisible.value = false
}

/**
 * 执行功能导航结果对应的导航或动作
 * @param item - 用户选择的搜索结果
 * @returns void
 */
function runSearchItem(item: SearchItem): void {
  closeSearch()
  if (item.action === 'agent') {
    openAgent()
    return
  }
  if (item.path && item.path !== route.path) {
    router.push(item.path)
  }
}

function isTopNavActive(path: string): boolean {
  return route.path === path || route.path.startsWith(`${path}/`)
}

function goTopNav(path: string): void {
  if (route.path !== path) void router.push(path)
}

/**
 * 监听 Cmd/Ctrl + K 快捷键并打开功能导航
 * @param event - 键盘事件
 * @returns void
 */
function handleGlobalShortcut(event: KeyboardEvent): void {
  const isSearchShortcut = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k'
  if (!isSearchShortcut) return
  event.preventDefault()
  openSearch()
}

/**
 * 确认并执行退出登录
 * @returns Promise<void>
 */
async function handleLogout(): Promise<void> {
  try {
    await ElMessageBox.confirm('确定要退出登录吗？', '提示', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning',
    })
    await userStore.logout()
    // 用 replace 避免历史残留,防止后退键回到内页触发异常/数据泄露
    router.replace('/login')
  } catch {
    /* 用户取消 */
  }
}

/**
 * 跳转到修改密码页面
 * @returns void
 */
/** 打开小菱偏好设置弹窗(全局事件,XiaolingGreeter 接管) */
function openPreferenceDialog(): void {
  window.dispatchEvent(new Event('prism:open-preference-dialog'))
}

function restorePageGuide(): void {
  window.dispatchEvent(new Event('prism:restore-page-guide'))
}

function goChangePassword(): void {
  router.push('/profile/password')
}

/**
 * 打开 Agent 助手抽屉
 * @returns void
 */
function openAgent(): void {
  if (!canUseAgent.value) return
  openAgentChat()
}

onMounted(() => {
  window.addEventListener('keydown', handleGlobalShortcut)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleGlobalShortcut)
})
</script>

<template>
  <header class="app-header">
    <div class="header-left">
      <button class="menu-trigger" type="button" aria-label="打开导航菜单" @click="toggleSidebar">
        <el-icon><Menu /></el-icon>
      </button>
      <span class="crumb-home font-mono">PRISM</span>
      <span class="crumb-sep">/</span>
      <template v-for="(c, i) in crumbs" :key="c">
        <span class="crumb" :class="{ 'is-current': i === crumbs.length - 1 }">{{ c }}</span>
        <span v-if="i < crumbs.length - 1" class="crumb-sep">/</span>
      </template>
    </div>

    <nav class="header-nav" aria-label="快捷导航">
      <button
        v-for="item in topNavItems"
        :key="item.path"
        class="header-nav-item"
        :class="{ 'is-active': isTopNavActive(item.path || '') }"
        type="button"
        :data-route="item.path"
        :aria-current="isTopNavActive(item.path || '') ? 'page' : undefined"
        @click="goTopNav(item.path || '')"
      >
        {{ item.title }}
      </button>
    </nav>

    <div class="header-right">
      <button class="search-trigger" type="button" aria-label="打开功能导航" @click="openSearch">
        <el-icon><Search /></el-icon>
        <span class="search-label">功能导航</span>
        <span class="search-kbd font-mono">⌘K</span>
      </button>

      <button v-if="canUseAgent" class="agent-trigger" type="button" aria-label="打开小菱助手" title="打开小菱助手" @click="openAgent">
        <PrismMascot class="agent-mascot" :size="26" />
        <span>小菱助手</span>
        <i v-if="isAdmin && adminUnread" class="assistant-unread" aria-label="有未读异常"></i>
      </button>

      <el-dropdown trigger="click">
        <div class="user-info">
          <span class="user-avatar">
            <UserAvatar :avatar="userStore.profile?.avatar" :name="userStore.displayName" :user-id="userStore.profile?.id || 0" :size="34" />
          </span>
          <span class="user-meta">
            <span class="user-name">{{ userStore.displayName || '未登录' }}</span>
            <span class="user-role font-mono">{{ roleLabel }}</span>
          </span>
          <el-icon class="arrow-icon"><ArrowDown /></el-icon>
        </div>
        <template #dropdown>
          <el-dropdown-menu>
            <el-dropdown-item @click="openPreferenceDialog">偏好设置(小菱)</el-dropdown-item>
            <el-dropdown-item @click="restorePageGuide">重新显示页面引导</el-dropdown-item>
            <el-dropdown-item @click="goChangePassword">修改密码</el-dropdown-item>
            <el-dropdown-item @click="router.push('/download')">下载 macOS 客户端</el-dropdown-item>
            <el-dropdown-item divided @click="handleLogout">
              <span class="logout-item">
                <el-icon><SwitchButton /></el-icon>
                退出登录
              </span>
            </el-dropdown-item>
          </el-dropdown-menu>
        </template>
      </el-dropdown>
    </div>
  </header>

  <el-dialog
    v-model="searchVisible"
    title="功能导航"
    width="560px"
    class="command-dialog"
    append-to-body
  >
    <div class="command-panel">
      <el-input
        v-model="searchKeyword"
        placeholder="查找功能页面或小菱助手"
        aria-label="功能导航"
        clearable
        autofocus
        :prefix-icon="Search"
      />
      <div class="command-list">
        <button
          v-for="item in filteredSearchItems"
          :key="item.title"
          type="button"
          class="command-item"
          @click="runSearchItem(item)"
        >
          <span class="command-title">{{ item.title }}</span>
          <span class="command-desc">{{ item.description }}</span>
        </button>
        <div v-if="filteredSearchItems.length === 0" class="command-empty">
          没有匹配的功能页面；项目名称请在“项目管理”中搜索。
        </div>
      </div>
    </div>
  </el-dialog>
</template>

<style scoped lang="scss">
.app-header {
  position: relative;
  z-index: var(--layer-header);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  height: var(--header-height);
  padding: 0 24px;
  background: var(--surface-glass);
  background: color-mix(in srgb, var(--surface-glass) 92%, transparent);
  border-bottom: var(--hairline);
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.72) inset;
  backdrop-filter: blur(18px) saturate(1.12);
  -webkit-backdrop-filter: blur(18px) saturate(1.12);
  flex-shrink: 0;
  min-width: 0;
}

.header-nav {
  display: flex;
  align-items: stretch;
  align-self: stretch;
  gap: 4px;
  flex-shrink: 0;
}

.header-nav-item {
  position: relative;
  min-width: 64px;
  padding: 0 10px;
  border: 0;
  background: transparent;
  color: var(--color-text-secondary);
  font-size: 12.5px;
  cursor: pointer;
  transition: color var(--transition-fast), background-color var(--transition-fast);
}

.header-nav-item::after {
  content: '';
  position: absolute;
  left: 50%;
  right: 50%;
  bottom: 0;
  height: 2px;
  border-radius: 2px 2px 0 0;
  background: linear-gradient(90deg, var(--brand-500), var(--accent-500));
  transition: left 0.2s ease, right 0.2s ease;
}

.header-nav-item:hover,
.header-nav-item:focus-visible,
.header-nav-item.is-active {
  color: var(--brand-600);
  background: rgba(91, 88, 232, 0.05);
  outline: none;
}

.header-nav-item:hover::after,
.header-nav-item:focus-visible::after,
.header-nav-item.is-active::after {
  left: 12px;
  right: 12px;
}

/* 面包屑 ------------------------------- */
.header-left {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  color: var(--color-text-regular);
  flex: 1;
  min-width: 0;
  overflow: hidden;
}

.menu-trigger {
  display: none;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border: var(--hairline);
  border-radius: 8px;
  background: var(--surface-1);
  color: var(--color-text-regular);
  cursor: pointer;
  transition: border-color var(--transition-fast), color var(--transition-fast), background var(--transition-fast);

  &:hover {
    border-color: var(--brand-200);
    color: var(--brand-600);
    background: var(--brand-50);
  }
}

.crumb-home {
  font-size: 11px;
  letter-spacing: 0.16em;
  color: var(--brand-600);
  font-weight: 600;
}

.crumb-sep {
  color: var(--color-border-base);
}

.crumb {
  color: var(--color-text-regular);
  white-space: nowrap;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;

  &.is-current {
    color: var(--color-text-primary);
    font-weight: 500;
  }
}

/* 右侧操作 ----------------------------- */
.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  flex-shrink: 0;
}

.search-trigger {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 40px;
  min-width: 238px;
  padding: 0 10px 0 12px;
  border: var(--hairline);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.72);
  color: var(--color-text-secondary);
  font-size: 12.5px;
  cursor: pointer;
  transition: all var(--transition-fast);

  &:hover {
    border-color: var(--brand-200);
    background: #fff;
    color: var(--color-text-primary);
    box-shadow: var(--shadow-1);
  }

  .el-icon {
    font-size: 14px;
  }
}

.search-label {
  flex: 1;
  min-width: 64px;
  text-align: left;
}

.search-kbd {
  padding: 1px 6px;
  border-radius: 4px;
  background: #fff;
  border: 1px solid var(--color-border-light);
  font-size: 10.5px;
  color: var(--color-text-secondary);
}

.agent-trigger {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 40px;
  padding: 0 14px;
  border: 1px solid var(--brand-200);
  border-radius: 8px;
  background: linear-gradient(135deg, #fff, var(--brand-50));
  color: var(--brand-600);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: all var(--transition-fast);

  &:hover {
    border-color: var(--brand-400);
    background: #fff;
    box-shadow: 0 6px 16px -10px rgba(91, 88, 232, 0.52);
  }
}

.assistant-unread { position: absolute; top: 2px; right: 2px; width: 8px; height: 8px; border-radius: 50%; background: var(--agent-danger, #e64a62); }

/* 用户区 ------------------------------ */
.user-info {
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
  padding: 4px 10px 4px 4px;
  min-height: 40px;
  border-radius: 8px;
  transition: background var(--transition-fast), box-shadow var(--transition-fast);

  &:hover {
    background: rgba(255, 255, 255, 0.78);
    box-shadow: var(--shadow-1);
  }
}

.user-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--brand-500), var(--accent-400));
  color: #fff;
  font-size: 14px;
}

.user-meta {
  display: flex;
  flex-direction: column;
  gap: 1px;
  line-height: 1;
}

.user-name {
  font-size: 13px;
  color: var(--color-text-primary);
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.user-role {
  font-size: 10px;
  letter-spacing: 0.06em;
  color: var(--color-text-secondary);
}

.arrow-icon {
  font-size: 11px;
  color: var(--color-text-secondary);
}

.logout-item {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--color-danger);
}

.command-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.command-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: min(420px, 58vh);
  overflow-y: auto;
}

.command-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: 12px 14px;
  border: 1px solid var(--gray-100);
  border-radius: 8px;
  background: #fff;
  text-align: left;
  cursor: pointer;
  transition: border-color var(--transition-fast), background var(--transition-fast), transform var(--transition-fast);

  &:hover {
    border-color: var(--brand-200);
    background: var(--brand-50);
    transform: translateY(-1px);
  }
}

.command-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--gray-900);
}

.command-desc {
  font-size: 12px;
  color: var(--gray-500);
  line-height: 1.4;
}

.command-empty {
  padding: 28px 12px;
  text-align: center;
  color: var(--gray-500);
  font-size: 13px;
}

:deep(.command-dialog) {
  max-width: calc(100vw - 24px);
}

@media (max-width: 1280px) {
  .header-nav {
    display: none;
  }
}

@media (max-width: 1100px) {
  .app-header {
    gap: 16px;
    padding: 0 18px;
  }

  .search-trigger {
    min-width: 180px;
  }

  .user-name {
    max-width: 96px;
  }
}

@media (max-width: 920px) {
  .search-trigger {
    width: 44px;
    min-width: 44px;
    padding: 0;
    justify-content: center;
  }

  .search-label,
  .search-kbd {
    display: none;
  }
}

@media (max-width: 768px) {
  .app-header {
    gap: 12px;
    padding: 0 12px;
  }

  .menu-trigger {
    display: inline-flex;
  }

  .crumb-home,
  .crumb-sep,
  .crumb:not(.is-current) {
    display: none;
  }

  .header-right {
    gap: 8px;
  }

  .search-trigger {
    width: 40px;
    min-width: 40px;
    padding: 0;
    justify-content: center;
  }

  .search-label,
  .search-kbd,
  .agent-trigger span,
  .user-meta,
  .arrow-icon {
    display: none;
  }

  .agent-trigger {
    width: 40px;
    min-width: 40px;
    padding: 0;
    justify-content: center;
  }
}

@media (prefers-reduced-motion: reduce) {
  .header-nav-item,
  .header-nav-item::after {
    transition: none;
  }
}

@media (max-width: 420px) {
  .app-header {
    gap: 8px;
    padding: 0 10px;
  }

  .header-right {
    gap: 6px;
  }

  .user-info {
    padding: 0;
  }
}
</style>
