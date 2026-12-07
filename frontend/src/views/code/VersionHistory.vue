<template>
  <div class="version-history-page">
    <div class="page-header">
      <el-page-header @back="goBack(router, '/code')">
        <template #content>
          <span class="header-title">版本历史</span>
        </template>
      </el-page-header>
    </div>

    <div v-if="listError" class="version-list-error" role="alert">
      <span>{{ listError }}</span>
      <el-button @click="fetchVersions">重试加载</el-button>
    </div>
    <el-table
      v-else
      v-loading="loading"
      :data="versions"
      border
      stripe
      :empty-text="loading ? '正在加载…' : '暂无版本记录'"
    >
      <el-table-column label="版本号" width="100" align="center">
        <template #default="{ row }">
          <el-tag size="small" type="primary">v{{ row.version_no }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="change_desc" label="变更描述" min-width="240">
        <template #default="{ row }">
          <span v-if="row.change_desc">{{ row.change_desc }}</span>
          <span v-else class="text-muted">无描述</span>
        </template>
      </el-table-column>
      <el-table-column prop="create_time" label="创建时间" width="200" align="center">
        <template #default="{ row }">
          {{ formatDate(row.create_time) }}
        </template>
      </el-table-column>
      <el-table-column label="操作" width="180" align="center" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click="handleView(row.version_no)">查看</el-button>
          <el-popconfirm
            v-if="canRestore"
            title="确定恢复到此版本吗？当前内容将被覆盖"
            confirm-button-text="确定"
            cancel-button-text="取消"
            @confirm="handleRestore(row.version_no)"
          >
            <template #reference>
              <el-button link type="warning" :loading="restoring">恢复</el-button>
            </template>
          </el-popconfirm>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog
      v-model="contentDialogVisible"
      :title="selectedVersion === null ? '版本内容' : `版本 v${selectedVersion}`"
      width="min(900px, calc(100vw - 24px))"
      :close-on-click-modal="false"
      destroy-on-close
    >
      <div v-loading="contentLoading" class="version-content-wrap">
        <template v-if="versionDetail && !contentLoading">
          <div class="version-view-switch" role="group" aria-label="版本查看方式">
            <el-button size="small" :type="viewMode === 'raw' ? 'primary' : 'default'" @click="viewMode = 'raw'">查看原文</el-button>
            <el-button size="small" :type="viewMode === 'diff' ? 'primary' : 'default'" @click="switchToDiff">对比当前版本</el-button>
          </div>
          <el-alert
            v-if="versionDetail?.change_desc"
            :title="`变更描述: ${versionDetail.change_desc}`"
            type="info"
            :closable="false"
            class="version-alert"
          />
          <MonacoDiffViewer
            v-if="viewMode === 'diff'"
            :original="versionContent"
            :modified="currentFileContent"
            :original-label="selectedVersion === null ? '历史版本' : `版本 v${selectedVersion}`"
            modified-label="当前最新版本"
            height="460px"
          />
          <template v-else>
            <p v-if="versionContent === ''" class="empty-content">此版本内容为空。</p>
            <el-input
              :model-value="versionContent"
              type="textarea"
              :rows="20"
              readonly
              class="content-textarea"
            />
          </template>
        </template>
        <div v-else-if="!contentLoading && contentError" class="version-content-error" role="alert">
          <span>{{ contentError }}</span>
          <el-button @click="retryVersion">重试加载</el-button>
        </div>
      </div>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { useAgentPageRefresh } from '@/composables/useAgentPageRefresh'
/**
 * 版本历史页�?
 * 展示文件版本历史列表，支持查看和恢复版本
 */
import { ref, computed, nextTick, onBeforeUnmount, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { goBack } from '@/utils/navigation'

import { formatServerTime } from '@/utils/serverTime'
import { useUserStore } from '@/stores/user'
import { getToken } from '@/utils/token'
import { getProjectDetail } from '@/api/project'
import { getDetail, listVersions, getVersion, restoreVersion } from '@/api/codeFile'
import type { VersionOut, VersionDetailOut } from '@/types/project'
import { ElMessage } from 'element-plus/es/components/message/index'
import MonacoDiffViewer from '@/components/editor/MonacoDiffViewer.vue'

const viewMode = ref<'raw' | 'diff'>('raw')
const currentFileContent = ref('')
async function switchToDiff(): Promise<void> {
  viewMode.value = 'diff'
  if (currentFileContent.value || !Number.isFinite(fileId.value)) return
  try {
    const file = await getDetail(fileId.value)
    currentFileContent.value = file?.content || ''
  } catch { /* 保持空白对比基准 */ }
}

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()
const projectWritable = ref(false)
const canView = computed(() => userStore.hasPermission('file:view'))
const canRestore = computed(() => projectWritable.value && userStore.hasPermission('file:edit'))
const restoring = ref(false)

const fileId = computed(() => Number(route.params.fileId))
let contextGeneration = 0
let listGeneration = 0
let previewGeneration = 0
let permissionGeneration = 0
let disposed = false

const loading = ref(false)
const versions = ref<VersionOut[]>([])
const listError = ref('')

const contentDialogVisible = ref(false)
const contentLoading = ref(false)
const versionContent = ref('')
const versionDetail = ref<VersionDetailOut | null>(null)
const selectedVersion = ref<number | null>(null)
const contentError = ref('')

function activeToken(): string | null {
  const token = getToken()
  return token && token === userStore.token && userStore.profile?.id ? token : null
}

function isCurrentContext(context: number, token: string): boolean {
  return !disposed && context === contextGeneration && activeToken() === token && canView.value
}

/**
 * 格式化日期
 * @param dateStr - 日期字符串
 * @returns 格式化后的日期字符�?
 */
function formatDate(dateStr: string): string {
  return formatServerTime(dateStr, 'datetime')
}

/**
 * 获取版本列表
 */
async function fetchVersions(): Promise<void> {
  const token = activeToken()
  if (!token || !canView.value || !Number.isFinite(fileId.value) || fileId.value <= 0) return
  const context = contextGeneration, request = ++listGeneration, requestedFile = fileId.value
  loading.value = true
  listError.value = ''
  try {
    const res = await listVersions(requestedFile)
    if (!isCurrentContext(context, token) || request !== listGeneration) return
    versions.value = res.items
  } catch {
    if (!isCurrentContext(context, token) || request !== listGeneration) return
    versions.value = []
    listError.value = '版本列表加载失败，请重试。'
  } finally {
    if (isCurrentContext(context, token) && request === listGeneration) loading.value = false
  }
}

/** 查看指定版本，迟到响应不能覆盖新的选择。 */
async function handleView(versionNo: number): Promise<void> {
  const token = activeToken()
  if (!token || !canView.value || !Number.isFinite(fileId.value) || fileId.value <= 0) return
  const context = contextGeneration, request = ++previewGeneration, requestedFile = fileId.value
  viewMode.value = 'raw'
  selectedVersion.value = versionNo
  contentDialogVisible.value = true
  contentLoading.value = true
  contentError.value = ''
  versionContent.value = ''
  versionDetail.value = null
  try {
    const detail = await getVersion(requestedFile, versionNo)
    if (!isCurrentContext(context, token) || request !== previewGeneration) return
    versionDetail.value = detail
    versionContent.value = detail.content
  } catch {
    if (!isCurrentContext(context, token) || request !== previewGeneration) return
    contentError.value = '版本内容加载失败，请重试。'
  } finally {
    if (isCurrentContext(context, token) && request === previewGeneration) contentLoading.value = false
  }
}

function retryVersion(): void {
  if (selectedVersion.value !== null) void handleView(selectedVersion.value)
}

/** 恢复仍使用原确认入口和接口。 */
async function handleRestore(versionNo: number): Promise<void> {
  const token = activeToken()
  if (!token || !canRestore.value || restoring.value) return
  const context = contextGeneration, requestedFile = fileId.value
  restoring.value = true
  try {
    await restoreVersion(requestedFile, versionNo)
    if (!isCurrentContext(context, token)) return
    ElMessage.success('版本恢复成功')
    await fetchVersions()
  } catch {
    // 错误已在拦截器处理
  } finally {
    if (isCurrentContext(context, token)) restoring.value = false
  }
}

async function fetchProjectPermission(): Promise<void> {
  projectWritable.value = false
  const token = activeToken()
  if (!token || !canView.value || !userStore.hasPermission('file:edit') || !userStore.hasPermission('project:view')) return
  const context = contextGeneration, request = ++permissionGeneration, requestedFile = fileId.value
  try {
    const file = await getDetail(requestedFile)
    if (!isCurrentContext(context, token) || request !== permissionGeneration) return
    const project = await getProjectDetail(file.project_id)
    if (!isCurrentContext(context, token) || request !== permissionGeneration) return
    projectWritable.value = project.id === file.project_id && project.can_update
  } catch { /* 资源授权未确认时不提供恢复操作。 */ }
}

watch(contentDialogVisible, (visible) => {
  if (visible) return
  previewGeneration++
  contentLoading.value = false
  contentError.value = ''
  selectedVersion.value = null
  versionDetail.value = null
  versionContent.value = ''
}, { flush: 'sync' })

watch([() => route.params.projectId, () => route.params.fileId, () => userStore.profile?.id,
  () => userStore.token, canView], () => {
  contextGeneration++
  listGeneration++
  previewGeneration++
  permissionGeneration++
  versions.value = []
  listError.value = ''
  loading.value = false
  projectWritable.value = false
  restoring.value = false
  contentDialogVisible.value = false
  contentLoading.value = false
  contentError.value = ''
  selectedVersion.value = null
  versionDetail.value = null
  versionContent.value = ''
  const context = contextGeneration
  const requestedFile = fileId.value
  void nextTick(() => {
    if (!activeToken() || !isCurrentContext(context, userStore.token) || requestedFile !== fileId.value) return
    void fetchVersions()
    void fetchProjectPermission()
  })
}, { immediate: true, flush: 'sync' })

onBeforeUnmount(() => { disposed = true; contextGeneration++ })

useAgentPageRefresh({ pages: ['/code'], refresh: fetchVersions, canRefresh: () => !contentDialogVisible.value })
</script>

<style scoped lang="scss">
.version-history-page {
  padding: 24px;
}

.page-header {
  margin-bottom: 20px;
}

.header-title {
  font-size: 16px;
  font-weight: 600;
}

.text-muted {
  color: var(--el-text-color-placeholder);
}

.version-content-wrap {
  min-height: 200px;
}

.version-list-error,
.version-content-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  color: var(--el-color-danger);
}

.empty-content { color: var(--el-text-color-secondary); font-size: 13px; }

@media (max-width: 640px) {
  .version-history-page { padding: 12px; }
}

.version-alert {
  margin-bottom: 12px;
}

.content-textarea {
  :deep(.el-textarea__inner) {
    font-family: 'Monaco', 'Menlo', 'Ubuntu Mono', monospace;
    font-size: 13px;
    line-height: 1.5;
  }
}
</style>
