<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import AppSidebar from './AppSidebar.vue'
import AppHeader from './AppHeader.vue'
import NetworkStatusBanner from '@/components/common/NetworkStatusBanner.vue'
import TopProgressBar from '@/components/common/TopProgressBar.vue'
import ShortcutsModal from '@/components/common/ShortcutsModal.vue'
import ProactivePageGuide from '@/components/ai/ProactivePageGuide.vue'
import XiaolingGreeter from '@/components/ai/XiaolingGreeter.vue'
import { useUserStore } from '@/stores/user'

const userStore = useUserStore()
const sidebarVisible = ref(false)
const mainRef = ref<HTMLElement | null>(null)
const showBackToTop = ref(false)
const guideSurface = computed<'admin' | 'user'>(() => (userStore.isAdmin() ? 'admin' : 'user'))

function onMainScroll(): void {
  const el = mainRef.value
  showBackToTop.value = Boolean(el && el.scrollTop > 480)
}

function scrollMainToTop(): void {
  mainRef.value?.scrollTo({ top: 0, behavior: 'smooth' })
}

/**
 * 打开或关闭移动端侧边导航
 * @returns void
 */
function toggleSidebar(): void {
  sidebarVisible.value = !sidebarVisible.value
}

/**
 * 关闭移动端侧边导航
 * @returns void
 */
function closeSidebar(): void {
  sidebarVisible.value = false
}

function closeSidebarOnEscape(event: KeyboardEvent): void {
  if (event.key === 'Escape' && sidebarVisible.value) closeSidebar()
}

onMounted(() => window.addEventListener('keydown', closeSidebarOnEscape))
onBeforeUnmount(() => window.removeEventListener('keydown', closeSidebarOnEscape))

</script>

<template>
  <div class="app-layout">
    <a href="#main-content" class="skip-to-main">跳到主内容</a>
    <AppSidebar :mobile-open="sidebarVisible" @close="closeSidebar" />
    <transition name="sidebar-mask-fade">
      <button v-if="sidebarVisible" type="button" class="sidebar-mask" aria-label="关闭导航菜单" @click="closeSidebar"></button>
    </transition>
    <div class="app-layout-right">
      <TopProgressBar />
      <AppHeader @toggle-sidebar="toggleSidebar" />
      <NetworkStatusBanner />
      <main id="main-content" ref="mainRef" class="app-layout-main" tabindex="-1" @scroll.passive="onMainScroll">
        <ProactivePageGuide :surface="guideSurface" />
        <router-view v-slot="{ Component, route }">
          <transition name="content-route" mode="out-in">
            <component :is="Component" :key="route.path" />
          </transition>
        </router-view>
        <button
          v-if="showBackToTop"
          type="button"
          class="back-to-top-pill"
          aria-label="返回页面顶部"
          @click="scrollMainToTop"
        >
          ↑ 返回顶部
        </button>
      </main>
    </div>
    <XiaolingGreeter />
    <ShortcutsModal />
  </div>
</template>

<style scoped lang="scss">
.app-layout {
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 100dvh;
  overflow: hidden;
  background: var(--workspace-backdrop);
}

.app-layout-right {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background:
    linear-gradient(180deg, rgba(255, 255, 255, 0.58), rgba(255, 255, 255, 0) 240px);
}

.app-layout-main {
  // 60px 悬浮入口 + 24px 底距 + 16px 间隔，确保页尾分页能滚动到入口上方。
  --assistant-action-clearance: calc(100px + env(safe-area-inset-bottom, 0px));
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  // Keep wide tables and dense desktop views reachable instead of clipping their right edge.
  overflow-x: auto;
  padding: var(--layout-main-padding);
  padding-bottom: max(var(--layout-main-padding), var(--assistant-action-clearance));
  background: transparent;
  scroll-padding-top: var(--layout-main-padding);
  scroll-padding-bottom: var(--assistant-action-clearance);
}

.app-layout-main {
  scrollbar-gutter: stable;
}

.sidebar-mask {
  display: none;
  border: 0;
  appearance: none;
  cursor: pointer;
}

.content-route-enter-active,
.content-route-leave-active {
  transition: opacity 0.18s ease, transform 0.18s ease;
}

.content-route-enter-from {
  opacity: 0;
  transform: translateY(6px);
}

.content-route-leave-to {
  opacity: 0;
  transform: translateY(-2px);
}

.sidebar-mask-fade-enter-active,
.sidebar-mask-fade-leave-active {
  transition: opacity 0.18s ease;
}

.sidebar-mask-fade-enter-from,
.sidebar-mask-fade-leave-to {
  opacity: 0;
}

@media (max-width: 768px) {
  .app-layout {
    overflow-x: hidden;
    height: 100dvh;
  }

  .app-layout-main {
    padding-inline: 12px;
  }

  .sidebar-mask {
    display: block;
    position: fixed;
    inset: 0;
    z-index: var(--layer-sidebar-backdrop);
    background: rgba(13, 18, 32, 0.42);
  }
}

@media (max-width: 420px) {
  .app-layout-main {
    padding-inline: 10px;
  }
}

@media print {
  /* 仅报告页展开滚动容器，避免浏览器只打印可视区域。 */
  .app-layout:has(.report-detail-page) {
    display: block;
    height: auto;
    min-height: 0;
    overflow: visible;
    background: #fff;

    > :not(.app-layout-right) { display: none !important; }

    .app-layout-right {
      display: block;
      height: auto;
      min-height: 0;
      background: #fff;

      > :not(.app-layout-main) { display: none !important; }
    }

    .app-layout-main {
      display: block;
      height: auto;
      min-height: 0;
      overflow: visible;
      padding: 0;
    }
  }
}

@media (prefers-reduced-motion: reduce) {
  .content-route-enter-active,
  .content-route-leave-active {
    transition: none;
  }

  .content-route-enter-from,
  .content-route-leave-to {
    transform: none;
  }
}

.back-to-top-pill {
  position: fixed;
  right: 24px;
  bottom: calc(96px + env(safe-area-inset-bottom, 0px));
  z-index: 90;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid var(--color-border-base, rgba(148, 163, 184, 0.35));
  background: var(--color-bg-overlay, rgba(255, 255, 255, 0.92));
  color: var(--color-text-primary, #0f172a);
  font-size: 12px;
  font-weight: 600;
  box-shadow: 0 8px 20px rgba(15, 23, 42, 0.12);
  backdrop-filter: blur(10px);
  cursor: pointer;
}
</style>

<style>
html.dark .app-layout-right {
  background:
    linear-gradient(180deg, rgba(26, 30, 43, 0.56), rgba(15, 18, 25, 0) 240px);
}
</style>
