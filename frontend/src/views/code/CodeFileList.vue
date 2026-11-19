<template>
  <div class="code-file-list">
    <div class="toolbar">
      <el-button v-if="canView" aria-haspopup="dialog" @click="openFilters">筛选代码文件</el-button>
      <span v-if="languageFilter">{{ filterLanguageLabel }}</span>
    </div>

    <PrismOptionsDialog v-model="filterVisible" title="筛选代码文件">
      <label class="language-field">
        语言
        <select v-model="draftLanguage">
          <option value="">全部语言</option>
          <option v-for="[code, label] in languages" :key="code" :value="code">{{ label }}</option>
        </select>
      </label>
      <template #footer>
        <el-button @click="filterVisible = false">取消</el-button>
        <el-button type="primary" :disabled="draftLanguage === languageFilter" @click="applyFilters">应用</el-button>
      </template>
    </PrismOptionsDialog>

    <el-alert v-if="loadError" data-testid="file-load-error" type="warning" :closable="false" show-icon :title="loadError">
      <el-button :loading="loading" @click="fetchFiles">重试读取</el-button>
    </el-alert>
    <el-alert v-if="downloadError" data-testid="file-download-error" :title="downloadError" type="error" :closable="false" show-icon />
    <el-table
      v-loading="loading"
      class="desktop-file-table"
      :data="files"
      border
      stripe
      :empty-text="loadError ? '文件列表未读取成功' : '暂无代码文件'"
    >
      <el-table-column prop="file_name" label="文件名" min-width="220" show-overflow-tooltip>
        <template #default="{ row }">
          <el-icon class="file-icon" :class="`file-icon-${fileCategory(row).key}`">
            <component :is="fileCategory(row).icon" />
          </el-icon>
          <span class="file-name-text">{{ row.file_name }}</span>
        </template>
      </el-table-column>
      <el-table-column prop="language" label="语言" width="120" align="center">
        <template #default="{ row }">
          <el-tag v-if="row.language" size="small" type="info">{{ row.language }}</el-tag>
          <span v-else class="text-muted">-</span>
        </template>
      </el-table-column>
      <el-table-column label="类型" width="110" align="center">
        <template #default="{ row }">
          <el-tag
            size="small"
            :type="fileCategory(row).tagType"
            effect="light"
          >
            {{ fileCategory(row).label }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="size_bytes" label="大小" width="110" align="center">
        <template #default="{ row }">
          <span :class="{ 'text-muted': row.size_bytes === 0 }">{{ formatFileSize(row.size_bytes) }}</span>
        </template>
      </el-table-column>
      <el-table-column prop="line_count" label="行数" width="100" align="center">
        <template #default="{ row }">
          <span v-if="row.is_binary === 1" class="text-muted">-</span>
          <span v-else>{{ row.line_count }}</span>
        </template>
      </el-table-column>
      <el-table-column prop="version_no" label="版本" width="80" align="center">
        <template #default="{ row }">
          v{{ row.version_no }}
        </template>
      </el-table-column>
      <el-table-column prop="update_time" label="更新时间" width="180" align="center">
        <template #default="{ row }">
          {{ formatDate(row.update_time) }}
        </template>
      </el-table-column>
      <el-table-column label="操作" width="220" align="center" fixed="right">
        <template #default="{ row }">
          <template v-if="row.is_binary === 1">
            <el-button v-if="canDownload" link type="primary" :loading="downloadingId === row.id" @click="handleDownload(row)">
              <el-icon><Download /></el-icon>下载
            </el-button>
            <el-button v-if="canView" link type="info" @click="handleView(row)">查看元信息</el-button>
          </template>
          <template v-else>
            <el-button v-if="canView" link type="primary" @click="handleView(row)">查看代码</el-button>
            <el-dropdown v-if="canView" trigger="click" @command="handleHistory(row)">
              <el-button link aria-haspopup="menu" :aria-label="'更多操作：' + row.file_name">更多</el-button>
              <template #dropdown>
                <el-dropdown-menu><el-dropdown-item command="history">版本历史</el-dropdown-item></el-dropdown-menu>
              </template>
            </el-dropdown>
          </template>
        </template>
      </el-table-column>
    </el-table>

    <section v-loading="loading" class="mobile-file-list" aria-label="代码文件">
      <article v-for="row in files" :key="row.id" class="mobile-file-card" :aria-label="row.file_name">
        <header class="mobile-file-head">
          <el-icon class="file-icon" :class="`file-icon-${fileCategory(row).key}`">
            <component :is="fileCategory(row).icon" />
          </el-icon>
          <h3 class="mobile-file-name">{{ row.file_name }}</h3>
        </header>
        <dl class="mobile-file-meta">
          <div><dt>语言</dt><dd><el-tag v-if="row.language" size="small" type="info">{{ row.language }}</el-tag><span v-else class="text-muted">-</span></dd></div>
          <div><dt>类型</dt><dd><el-tag size="small" :type="fileCategory(row).tagType" effect="light">{{ fileCategory(row).label }}</el-tag></dd></div>
          <div><dt>大小</dt><dd>{{ formatFileSize(row.size_bytes) }}</dd></div>
          <div><dt>行数</dt><dd>{{ row.is_binary === 1 ? '-' : row.line_count }}</dd></div>
          <div><dt>版本</dt><dd>v{{ row.version_no }}</dd></div>
          <div><dt>更新时间</dt><dd>{{ formatDate(row.update_time) }}</dd></div>
        </dl>
        <div class="mobile-file-actions">
          <template v-if="row.is_binary === 1">
            <el-button v-if="canDownload" type="primary" plain :loading="downloadingId === row.id" @click="handleDownload(row)">
              <el-icon><Download /></el-icon>下载
            </el-button>
            <el-button v-if="canView" plain @click="handleView(row)">查看元信息</el-button>
          </template>
          <template v-else>
            <el-button v-if="canView" type="primary" plain @click="handleView(row)">查看代码</el-button>
            <el-dropdown v-if="canView" trigger="click" @command="handleHistory(row)">
              <el-button plain aria-haspopup="menu" :aria-label="'更多操作：' + row.file_name">更多</el-button>
              <template #dropdown>
                <el-dropdown-menu><el-dropdown-item command="history">版本历史</el-dropdown-item></el-dropdown-menu>
              </template>
            </el-dropdown>
          </template>
        </div>
      </article>
      <p v-if="!files.length && !loading" class="mobile-file-empty" role="status">
        {{ loadError ? '文件列表未读取成功' : '暂无代码文件' }}
      </p>
    </section>

    <div v-if="total > 0" class="pagination-wrap">
      <el-pagination
        :current-page="page"
        :page-size="pageSize"
        :total="total"
        :page-sizes="[10, 20, 50]"
        :pager-count="isMobile ? 5 : 7"
        :layout="isMobile ? 'prev, pager, next' : 'total, sizes, prev, pager, next'"
        @update:page-size="changePageSize"
        @update:current-page="changePage"
      />
      <span v-if="isMobile" class="mobile-page-total">共 {{ total }} 个文件</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useAgentPageRefresh } from '@/composables/useAgentPageRefresh'
/**
 * 代码文件列表组件
 * 展示项目下的代码文件,支持语言筛选、查看代码和版本历史
 * v3 增强:
 *  - 文件列表中二进制文件显示专用图标(Picture/Archive/Document)
 *  - 二进制文件不能点击编辑,改为下载或查看元信息
 *  - 显示文件大小(使用 formatFileSize 函数格式化)
 *  - 添加文件类型徽章(文本/图片/压缩包/二进制)
 *  - 修复:确保压缩包上传后内部文件正常显示,不显示 base64 内容
 */
import { ref, computed, onMounted, onBeforeUnmount, nextTick, watch, type Component } from 'vue'
import { useRouter } from 'vue-router'
import { useUserStore } from '@/stores/user'
import { useMediaQuery } from '@vueuse/core'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { getToken } from '@/utils/token'

import { Picture, Files, Document, Download } from '@element-plus/icons-vue'
import { formatServerTime } from '@/utils/serverTime'
import { list, downloadBinary } from '@/api/codeFile'
import type { CodeFileOut } from '@/types/project'
import { ElMessage } from 'element-plus/es/components/message/index'
import { mustDiscardReadSnapshot, readableError } from '@/composables/withFeedback'

/** 文件分类信息 */
interface FileCategory {
  /** 分类 key,用于 CSS class */
  key: 'text' | 'image' | 'archive' | 'binary'
  /** 中文标签 */
  label: string
  /** Element Plus 图标组件 */
  icon: Component
  /** Element Plus Tag type */
  tagType: 'info' | 'success' | 'warning' | 'danger'
}

const props = defineProps<{
  projectId: number
}>()

const router = useRouter()
const userStore = useUserStore()
const canView = computed(() => userStore.hasPermission('file:view'))
const canDownload = computed(() => userStore.hasPermission('file:download'))
const isMobile = useMediaQuery('(max-width: 768px)')

const loading = ref(false)
const loadError = ref('')
let requestVersion = 0
let successfulQuery = ''
let disposed = false
const files = ref<CodeFileOut[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(10)
const languages = [
  ['python', 'Python'], ['javascript', 'JavaScript'], ['typescript', 'TypeScript'],
  ['java', 'Java'], ['go', 'Go'], ['cpp', 'C++'], ['vue', 'Vue'], ['css', 'CSS'], ['json', 'JSON'],
] as const
const languageFilter = ref('')
const draftLanguage = ref('')
const filterVisible = ref(false)
const filterLanguageLabel = computed(() => languages.find(([code]) => code === languageFilter.value)?.[1] ?? languageFilter.value)
let scopeVersion = 0
/** v2: 当前正在下载的二进制文件 ID,用于按钮 loading 状态 */
const downloadingId = ref<number | null>(null)
const downloadError = ref('')

/**
 * 格式化日期
 * @param dateStr - 日期字符串
 * @returns 格式化后的日期字符串
 */
function formatDate(dateStr: string): string {
  return formatServerTime(dateStr, 'minute')
}

/**
 * 格式化文件大小为人类可读字符串
 * v3:对齐 T13 规范命名(formatFileSize)
 * @param bytes - 文件字节数
 * @returns 可读的文件大小字符串
 */
function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

/**
 * 根据文件信息推断文件分类(文本/图片/压缩包/二进制)
 * v3 新增:用于在列表中显示专用图标和类型徽章
 * @param row - 文件项
 * @returns 文件分类信息
 */
function fileCategory(row: CodeFileOut): FileCategory {
  // 二进制文件:进一步区分图片/压缩包/其他二进制
  if (row.is_binary === 1) {
    const mime = row.mime_type || ''
    const ext = row.file_name.split('.').pop()?.toLowerCase() || ''
    // 图片
    if (mime.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'ico'].includes(ext)) {
      return { key: 'image', label: '图片', icon: Picture, tagType: 'success' }
    }
    // 压缩包
    if (
      mime === 'application/zip' ||
      mime === 'application/x-zip-compressed' ||
      mime === 'application/gzip' ||
      mime === 'application/x-gzip' ||
      mime === 'application/x-tar' ||
      mime === 'application/x-rar-compressed' ||
      ['zip', 'gz', 'tgz', 'tar', 'rar', '7z', 'bz2'].includes(ext)
    ) {
      return { key: 'archive', label: '压缩包', icon: Files, tagType: 'warning' }
    }
    // 其他二进制
    return { key: 'binary', label: '二进制', icon: Document, tagType: 'danger' }
  }
  // 文本文件
  return { key: 'text', label: '文本', icon: Document, tagType: 'info' }
}

/**
 * 获取文件列表
 */
async function fetchFiles(): Promise<void> {
  if (!canView.value) return
  const version = ++requestVersion
  const token = getToken()
  const isCurrent = () => version === requestVersion && !disposed && canView.value && getToken() === token
  loading.value = true
  const params: Record<string, unknown> = {
    project_id: props.projectId,
    page: page.value,
    page_size: pageSize.value,
  }
  if (languageFilter.value) params.language = languageFilter.value
  const query = JSON.stringify(params)
  loadError.value = successfulQuery && successfulQuery !== query ? '正在读取新筛选条件；下方暂为旧筛选的上次成功结果。' : ''
  try {
    const res = await list(params)
    if (!isCurrent()) return
    files.value = res.items
    total.value = res.total
    successfulQuery = query
    loadError.value = ''
  } catch (error: unknown) {
    if (!isCurrent()) return
    if (mustDiscardReadSnapshot(error)) {
      files.value = []
      total.value = 0
      successfulQuery = ''
    }
    loadError.value = successfulQuery
      ? `文件读取失败（${readableError(error)}）；下方保留${successfulQuery === query ? '' : '旧筛选的'}上次成功结果，当前数据尚未更新。`
      : `文件读取失败（${readableError(error)}），尚未取得结果，请重试读取。`
  } finally {
    if (isCurrent()) loading.value = false
  }
}

function openFilters(): void {
  draftLanguage.value = languageFilter.value
  filterVisible.value = true
}

function applyFilters(): void {
  filterVisible.value = false
  if (draftLanguage.value === languageFilter.value) return
  languageFilter.value = draftLanguage.value
  page.value = 1
  void fetchFiles()
}

function changePage(value: number): void {
  if (page.value === value) return
  page.value = value
  void fetchFiles()
}

function changePageSize(value: number): void {
  if (pageSize.value === value) return
  pageSize.value = value
  page.value = Math.min(page.value, Math.max(1, Math.ceil(total.value / value)))
  void fetchFiles()
}

/**
 * 查看代码/查看元信息
 * v3:二进制文件同样跳转到 CodeEditor 页,由 CodeEditor 自行渲染元信息卡片
 * @param row - 文件项
 */
function handleView(row: CodeFileOut): void {
  if (!canView.value) return
  router.push(`/code/${props.projectId}/file/${row.id}`)
}

/**
 * 查看版本历史
 * @param row - 文件项
 */
function handleHistory(row: CodeFileOut): void {
  if (!canView.value) return
  router.push(`/code/${props.projectId}/file/${row.id}/versions`)
}

/**
 * 下载二进制文件(触发浏览器下载)
 * v2 新增:二进制文件不进入编辑器,直接下载原文件
 * v3:同时确保不会把 base64 内容塞入编辑器
 * @param row - 文件项
 */
async function handleDownload(row: CodeFileOut): Promise<void> {
  if (!canDownload.value || downloadingId.value !== null) return
  const scope = scopeVersion
  const token = getToken()
  const isCurrent = () => !disposed && scope === scopeVersion && getToken() === token
  downloadingId.value = row.id
  downloadError.value = ''
  let url: string | undefined
  let link: HTMLAnchorElement | undefined
  try {
    const blob = await downloadBinary(row.id)
    if (!isCurrent() || !canDownload.value) return
    url = URL.createObjectURL(blob)
    link = document.createElement('a')
    link.href = url
    link.download = row.file_name
    document.body.appendChild(link)
    link.click()
    ElMessage.success('文件下载已开始')
  } catch (error) {
    if (isCurrent()) downloadError.value = `下载未完成：${readableError(error)}。请核对浏览器下载记录后再手动重试。`
  } finally {
    link?.remove()
    if (url) URL.revokeObjectURL(url)
    if (isCurrent()) downloadingId.value = null
  }
}

watch([() => props.projectId, () => userStore.profile?.id, () => userStore.token, canView], () => {
  const scope = ++scopeVersion
  requestVersion++
  files.value = []
  total.value = 0
  page.value = 1
  successfulQuery = ''
  loadError.value = ''
  loading.value = false
  filterVisible.value = false
  draftLanguage.value = ''
  languageFilter.value = ''
  downloadingId.value = null
  downloadError.value = ''
  void nextTick(() => {
    if (!disposed && scope === scopeVersion && canView.value) void fetchFiles()
  })
}, { flush: 'sync' })

onMounted(fetchFiles)
onBeforeUnmount(() => { disposed = true; requestVersion++ })

useAgentPageRefresh({ pages: ['/code', '/projects'], refresh: fetchFiles })
</script>

<style scoped lang="scss">
.language-field {
  display: grid;
  gap: 6px;

  select {
    width: 100%;
    min-height: 36px;
    padding: 6px 10px;
    border: 1px solid var(--el-border-color);
    border-radius: 8px;
    color: var(--el-text-color-primary);
    background: var(--el-bg-color);
    font: inherit;
  }
}

.code-file-list {
  min-width: 0;

  .toolbar {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 12px;
  }


  .pagination-wrap {
    display: flex;
    justify-content: flex-end;
    margin-top: 16px;
  }

  .mobile-file-list {
    display: none;
  }

  .text-muted {
    color: var(--el-text-color-placeholder);
  }

  /* v3: 文件名单元格图标 + 文本对齐 */
  .file-icon {
    margin-right: 6px;
    vertical-align: middle;
    font-size: 16px;

    &.file-icon-text {
      color: var(--el-color-info);
    }

    &.file-icon-image {
      color: var(--el-color-success);
    }

    &.file-icon-archive {
      color: var(--el-color-warning);
    }

    &.file-icon-binary {
      color: var(--el-color-danger);
    }
  }

  .file-name-text {
    vertical-align: middle;
  }
}

@media (max-width: 768px) {
  .code-file-list {
    .toolbar { min-width: 0; }
    .desktop-file-table { display: none; }
    .mobile-file-list { display: grid; gap: 12px; min-height: 80px; }
    .mobile-file-card {
      min-width: 0;
      padding: 14px;
      border: 1px solid var(--el-border-color-lighter);
      border-radius: 12px;
      background: var(--el-bg-color);
    }
    .mobile-file-head { display: flex; align-items: flex-start; gap: 8px; min-width: 0; }
    .mobile-file-head .file-icon { flex: none; margin: 2px 0 0; }
    .mobile-file-name { min-width: 0; margin: 0; font-size: 14px; font-weight: 600; line-height: 1.5; overflow-wrap: anywhere; }
    .mobile-file-meta { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px 14px; margin: 12px 0 0; }
    .mobile-file-meta > div { min-width: 0; }
    .mobile-file-meta dt { color: var(--el-text-color-secondary); font-size: 12px; }
    .mobile-file-meta dd { min-width: 0; margin: 2px 0 0; font-size: 13px; overflow-wrap: anywhere; }
    .mobile-file-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
    .mobile-file-actions :deep(.el-button) { min-height: 40px; margin-left: 0; }
    .mobile-file-empty { margin: 0; padding: 24px 12px; border: 1px dashed var(--el-border-color); border-radius: 12px; color: var(--el-text-color-secondary); text-align: center; }
    .pagination-wrap { flex-direction: column; align-items: center; gap: 8px; }
    .mobile-page-total { color: var(--el-text-color-secondary); font-size: 12px; }
  }
}
</style>
