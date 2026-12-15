<template>
  <PrismOptionsDialog v-model="visible" title="快捷键速查">
    <div class="shortcuts-grid">
      <section class="shortcut-group">
        <h4>全局与导航</h4>
        <dl>
          <div><dt><kbd>⌘ / Ctrl + K</kbd></dt><dd>功能导航、直达任务/报告与快捷动作</dd></div>
          <div><dt><kbd>⌘ / Ctrl + J</kbd></dt><dd>唤醒 / 收起专属小菱管家</dd></div>
          <div><dt><kbd>⌘ / Ctrl + \</kbd></dt><dd>展开或收起主导航侧栏</dd></div>
          <div><dt><kbd>?</kbd> 或 <kbd>⌘ / Ctrl + /</kbd></dt><dd>打开本快捷键速查面板</dd></div>
          <div><dt><kbd>Esc</kbd></dt><dd>关闭弹窗或停止小菱回答</dd></div>
        </dl>
      </section>
      <section v-if="isAdmin" class="shortcut-group">
        <h4>管理协同与运维操作</h4>
        <dl>
          <div><dt><kbd>⌘ / Ctrl + K</kbd></dt><dd>直达小菱协同群、平台配置、审计或运维中心</dd></div>
          <div><dt><kbd>Esc</kbd></dt><dd>中断当前页面自动演示并关闭弹窗/浮层</dd></div>
          <div><dt><kbd>/</kbd></dt><dd>在管理副驾驶面板内快速聚焦输入框</dd></div>
          <div><dt><kbd>↑</kbd></dt><dd>空输入时快速回填上一条管理或运维提问</dd></div>
        </dl>
      </section>
      <section v-else class="shortcut-group">
        <h4>代码审查与问题处理</h4>
        <dl>
          <div><dt><kbd>J</kbd> / <kbd>K</kbd></dt><dd>切换下一条 / 上一条问题</dd></div>
          <div><dt><kbd>[</kbd> / <kbd>]</kbd></dt><dd>在任务详情切换上 / 下一个文件</dd></div>
          <div><dt><kbd>F</kbd></dt><dd>标为已修复（支持 5 秒撤销）</dd></div>
          <div><dt><kbd>I</kbd></dt><dd>标为已忽略（支持 5 秒撤销）</dd></div>
          <div><dt><kbd>⌘ / Ctrl + S</kbd></dt><dd>在源码编辑器中保存修改</dd></div>
        </dl>
      </section>
    </div>
    <template #footer>
      <el-button type="primary" @click="visible = false">知道了</el-button>
    </template>
  </PrismOptionsDialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { getActivePinia } from 'pinia'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { useUserStore } from '@/stores/user'

const userStore = getActivePinia() ? useUserStore() : null
const isAdmin = computed(() => Boolean(userStore?.isAdmin?.()))
const visible = ref(false)

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

function handleKeydown(event: KeyboardEvent): void {
  if (event.isComposing || event.altKey) return
  if (document.querySelector('[role="dialog"]')) return
  const mod = event.metaKey || event.ctrlKey
  if (mod && !event.shiftKey && event.key === '/') {
    event.preventDefault()
    visible.value = !visible.value
    return
  }
  if (!mod && (event.key === '?' || (event.key === '/' && event.shiftKey)) && !isEditableTarget(event.target)) {
    event.preventDefault()
    visible.value = true
  }
}

function openModal(): void {
  visible.value = true
}

onMounted(() => {
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('prism:open-shortcuts', openModal)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('prism:open-shortcuts', openModal)
})
</script>

<style scoped lang="scss">
.shortcuts-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}

@media (max-width: 640px) {
  .shortcuts-grid {
    grid-template-columns: 1fr;
  }
}

.shortcut-group h4 {
  margin: 0 0 8px;
  font-size: 13px;
  color: var(--gray-600);
}

.shortcut-group dl {
  margin: 0;
  display: grid;
  gap: 8px;
}

.shortcut-group dl > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border-subtle);
}

.shortcut-group dt kbd {
  padding: 2px 6px;
  border-radius: 5px;
  border: 1px solid var(--border-subtle);
  background: var(--gray-100);
  font-family: var(--font-mono);
  font-size: 11px;
  white-space: nowrap;
}

.shortcut-group dd {
  margin: 0;
  font-size: 12.5px;
  color: var(--gray-700);
  text-align: right;
}

@media (max-width: 640px) {
  .shortcuts-grid {
    grid-template-columns: 1fr;
  }
}
</style>
