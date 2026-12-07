<template>
  <div class="project-detail" v-loading="loading">
    <div class="page-header">
      <el-page-header @back="goBack(router, '/projects')">
        <template #content>
          <span class="header-title">{{ project?.project_name || '项目详情' }}</span>
        </template>
        <template #extra>
          <el-button
            v-if="canStartReview && project && project.can_execute === true && (project.file_count ?? 0) > 0"
            data-testid="project-start-review"
            type="primary"
            @click="goStartReview"
          >
            发起审查
          </el-button>
          <el-button
            v-if="canScan && project && (project.file_count ?? 0) > 0"
            type="danger"
            plain
            :icon="Lock"
            @click="openSecurityScan"
          >
            🛡 安全审计
          </el-button>
          <el-button
            v-if="canDownloadSource && project && (project.file_count ?? 0) > 0"
            plain
            :icon="Download"
            :loading="downloadingSource"
            @click="handleDownloadSource"
          >
            下载源码
          </el-button>
          <el-button
            v-if="canViewProject && project && (project.file_count ?? 0) > 0"
            type="primary"
            plain
            :icon="MagicStick"
            @click="openAiPrompt"
          >
            AI 修复手册
          </el-button>
        </template>
      </el-page-header>
    </div>

    <AiPromptModal
      v-model="aiPromptVisible"
      source="project"
      :ref-id="projectId"
      :can-polish="resourceReady && project?.can_execute === true"
    />

    <SecurityScanModal
      v-model="securityScanVisible"
      source="project"
      :ref-id="projectId"
      :ref-name="project?.project_name || ''"
      :initial-result="persistedAuditResult"
      @completed="fetchDetail"
    />

    <el-alert v-if="loadError" data-testid="detail-load-error" type="warning" :closable="false" show-icon :title="loadError">
      <el-button :loading="loading" @click="fetchDetail">重试读取</el-button>
    </el-alert>
    <el-alert
      v-if="uploadSuccessReady && canStartReview && project?.can_execute === true"
      data-testid="upload-ready-banner"
      type="success"
      show-icon
      title="代码已上传就绪，可直接发起 AI 代码审查"
      @close="uploadSuccessReady = false"
    >
      <el-button type="primary" size="small" @click="goStartReview">立即发起审查 →</el-button>
    </el-alert>
    <template v-if="project">
      <el-tabs v-model="activeTab" class="detail-tabs">
        <!-- Tab 1: 项目信息 -->
        <el-tab-pane label="项目信息" name="info">
          <div class="project-summary-cards">
            <article class="summary-tile"><span>代码库文件</span><strong>{{ project.active_file_count ?? '—' }}</strong><small>已入库且有效的代码文件</small></article>
            <article class="summary-tile"><span>整包归档文件</span><strong>{{ project.archive_file_count ?? '—' }}</strong><small>归档成员数量，独立于代码库</small></article>
            <article class="summary-tile"><span>AI 审查记录</span><strong>{{ project.agent_run_count ?? 0 }} 次</strong><small>统计此项目关联的 AI 审查记录 · 最近 {{ project.last_agent_run_at ? formatDate(project.last_agent_run_at) : '暂无记录' }}</small></article>
          </div>
          <p class="project-description">{{ project.description || '暂无项目介绍' }}</p>
          <details class="project-metadata">
            <summary>项目属性与时间</summary>
            <dl>
              <div><dt>项目名称</dt><dd>{{ project.project_name }}</dd></div>
              <div><dt>编程语言</dt><dd>{{ project.language || '未设置' }}</dd></div>
              <div><dt>状态</dt><dd>{{ project.status === 'active' ? '活跃' : '归档' }}</dd></div>
              <div><dt>创建时间</dt><dd>{{ formatDate(project.create_time) }}</dd></div>
              <div><dt>更新时间</dt><dd>{{ formatDate(project.update_time) }}</dd></div>
            </dl>
          </details>
          <section v-if="canDeleteRevision" class="danger-zone-card" aria-label="危险操作区">
            <div class="danger-zone-copy">
              <strong>危险操作区</strong>
              <small>删除后该项目及关联记录将从当前列表移除，不可撤销。</small>
            </div>
            <el-button type="danger" plain :loading="deletingProject" @click="handleDeleteProject">删除项目</el-button>
          </section>
        </el-tab-pane>

        <!-- Tab 2: 代码文件 -->
        <el-tab-pane label="代码文件" name="files">
          <div class="section">
            <div class="section-header">
              <h3>代码文件</h3>
              <div class="section-actions">
                <el-button
                  v-if="canChooseUpload"
                  type="primary"
                  size="small"
                  :loading="uploading || uploadingAudit"
                  aria-haspopup="dialog"
                  @click="uploadDialogVisible = true"
                >上传</el-button>
              </div>
            </div>
            <div v-if="project.source_archive" class="source-archive-band">
              <el-alert
                :title="archiveStatusTitle(project.source_archive.malware_status)"
                :type="project.source_archive.malware_status === 'clean' ? 'success' : 'warning'"
                :closable="false"
                show-icon
              />
              <el-descriptions :column="2" border size="small">
                <el-descriptions-item label="归档">{{ project.source_archive.original_filename }}</el-descriptions-item>
                <el-descriptions-item label="文件">{{ project.source_archive.file_count }}</el-descriptions-item>
                <el-descriptions-item label="威胁命中">
                  {{ project.source_archive.threat_count }}
                </el-descriptions-item>
                <el-descriptions-item label="审计状态">
                  {{ archiveAuditLabel(project.source_archive.audit_status) }}
                </el-descriptions-item>
              </el-descriptions>
              <details class="archive-tech-details">
                <summary>归档校验明细（压缩比 / SHA-256）</summary>
                <el-descriptions :column="2" border size="small">
                  <el-descriptions-item label="压缩 / 解压">
                    {{ formatBytes(project.source_archive.compressed_size) }} /
                    {{ formatBytes(project.source_archive.expanded_size) }}
                  </el-descriptions-item>
                  <el-descriptions-item label="最大压缩比">
                    {{ project.source_archive.max_compression_ratio.toFixed(1) }}x
                  </el-descriptions-item>
                  <el-descriptions-item label="SHA-256" :span="2">
                    <span class="font-mono archive-sha">{{ project.source_archive.archive_sha256 }}</span>
                  </el-descriptions-item>
                </el-descriptions>
              </details>
            </div>
            <CodeFileList
              v-if="canViewFiles && (project.source_mode !== 'audit_archive' || (project.active_file_count ?? 0) > 0)"
              :project-id="projectId"
              :key="fileListKey"
              @uploaded="onFileUploaded"
            />
            <div v-if="project.source_revisions?.length" class="source-archive-band">
              <h4>源码修复副本</h4>
              <el-table :data="project.source_revisions" size="small" border>
                <el-table-column label="修订" width="80">
                  <template #default="{ row }">rev#{{ row.revision_no }}</template>
                </el-table-column>
                <el-table-column label="修复文件" min-width="220">
                  <template #default="{ row }">
                    <span class="font-mono">{{ (row.repaired_files || []).join(', ').slice(0, 80) }}</span>
                  </template>
                </el-table-column>
                <el-table-column label="文件数" width="70">
                  <template #default="{ row }">{{ (row.repaired_files || []).length }}</template>
                </el-table-column>
                <el-table-column label="生成时间" width="150">
                  <template #default="{ row }">{{ row.create_time ? formatDate(row.create_time) : '-' }}</template>
                </el-table-column>
                <el-table-column label="操作" width="90">
                  <template #default="{ row }">
                    <el-button v-if="canDeleteRevision" size="small" type="danger" plain :disabled="deletingRevisionId === row.id" @click="removeRevision(row)">
                      {{ deletingRevisionId === row.id ? '删除中' : '删除' }}
                    </el-button>
                  </template>
                </el-table-column>
              </el-table>
            </div>
          </div>
        </el-tab-pane>

        <!-- Tab 3: 审查任务 -->
        <el-tab-pane label="审查任务" name="tasks">
          <div class="section">
            <div class="section-header">
              <h3>最近审查任务</h3>
            </div>
            <div v-if="project.recent_tasks.length > 0" class="recent-task-cards">
              <article v-for="task in project.recent_tasks" :key="task.id" class="recent-task-card">
                <div><strong>审查 #{{ task.id }}</strong><el-tag :type="getStatusType(task.status)" size="small">{{ statusLabels[task.status] ?? task.status }}</el-tag></div>
                <p><span>{{ scoreKindOf(task).label }} <b>{{ task.status === 'success' && task.score != null ? task.score : '—' }}</b><el-tag v-if="scoreKindOf(task).key === 'sandbox_partial'" size="small" type="warning" effect="plain">{{ task.coverage?.verification_status === 'partial' ? '范围不完整' : task.coverage?.verification_status === 'failed' ? '验证未通过' : '范围未知' }}</el-tag></span><span>报告问题 <b>{{ task.total_issues ?? '—' }}</b></span></p>
                <footer><time>{{ formatDate(task.create_time) }}</time><el-button v-if="userStore.hasPermission('review:view')" text type="primary" @click="router.push(`/reviews/${task.id}`)">查看任务</el-button></footer>
              </article>
            </div>
            <EmptyState v-else description="暂无审查记录" />
          </div>
        </el-tab-pane>

        <!-- Tab 4: 成员管理 -->
        <el-tab-pane label="成员管理" name="members">
          <div class="section">
            <div class="section-header">
              <h3>项目成员</h3>
              <div class="section-actions">
                <el-button
                  v-if="canManageMembers"
                  type="primary"
                  size="small"
                  :icon="Plus"
                  @click="openAddMemberDialog"
                >
                  添加成员
                </el-button>
              </div>
            </div>
            <div v-if="memberReadFailed" class="member-read-status">
              <span role="status">成员读取失败</span>
              <el-button size="small" :loading="memberLoading" @click="fetchMembers">重试成员</el-button>
            </div>
            <el-table
              v-if="!memberReadFailed || members.length > 0"
              v-loading="memberLoading"
              :data="members"
              border
              stripe
              :empty-text="memberLoading ? '正在读取成员…' : '暂无成员'"
            >
              <el-table-column label="用户名" min-width="140">
                <template #default="{ row }">
                  {{ row.username }}
                </template>
              </el-table-column>
              <el-table-column label="昵称" min-width="140">
                <template #default="{ row }">
                  {{ row.nickname || '—' }}
                </template>
              </el-table-column>
              <el-table-column label="项目角色" width="140" align="center">
                <template #default="{ row }">
                  <el-tag :type="row.role_in_project === 'owner' ? 'warning' : 'info'" size="small">
                    {{ memberRoleLabel(row.role_in_project) }}
                  </el-tag>
                </template>
              </el-table-column>
              <el-table-column label="加入时间" width="180" align="center">
                <template #default="{ row }">
                  {{ formatDate(row.create_time) }}
                </template>
              </el-table-column>
              <el-table-column label="操作" width="200" align="center">
                <template #default="{ row }">
                  <el-select
                    v-if="canManageMembers && row.role_in_project !== 'owner'"
                    :model-value="row.role_in_project"
                    size="small"
                    style="width: 100px; margin-right: 8px"
                    @change="(val: ProjectRole) => handleChangeRole(row.user_id, val)"
                  >
                    <el-option label="审查员" value="reviewer" />
                    <el-option label="负责人" value="owner" />
                    <el-option label="只读成员" value="viewer" />
                  </el-select>
                  <el-button
                    v-if="canManageMembers && row.role_in_project !== 'owner'"
                    type="danger"
                    size="small"
                    link
                    @click="handleRemoveMember(row)"
                  >
                    移除
                  </el-button>
                  <span v-else class="text-muted">—</span>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </el-tab-pane>
      </el-tabs>
    </template>

    <EmptyState v-else-if="!loading && !loadError" description="尚未加载项目详情" />

    <input
      ref="fileInputRef"
      type="file"
      :accept="acceptFileTypes"
      style="display: none"
      @change="onFileSelected"
    />
    <input
      ref="folderInputRef"
      type="file"
      webkitdirectory
      directory
      multiple
      style="display: none"
      @change="onFolderSelected"
    />
    <input
      ref="auditArchiveInputRef"
      type="file"
      :accept="archiveAcceptTypes"
      style="display: none"
      @change="onAuditArchiveSelected"
    />

    <PrismOptionsDialog v-model="uploadDialogVisible" title="上传源码">
      <div class="project-upload-options">
        <el-button :disabled="!canChooseUpload" @click="openUploadPicker('file')">上传文件</el-button>
        <el-button :disabled="!canChooseUpload" @click="openUploadPicker('folder')">上传文件夹</el-button>
        <el-button v-if="canUploadArchive" @click="openUploadPicker('archive')">上传审计包</el-button>
      </div>
    </PrismOptionsDialog>

    <!-- 添加成员对话框 -->
    <el-dialog
      v-model="addMemberVisible"
      title="添加项目成员"
      width="440px"
      @closed="resetAddForm"
    >
      <el-form :model="addForm" label-width="90px">
        <el-form-item label="查找用户">
          <el-select
            v-model="addForm.user_id"
            filterable
            remote
            clearable
            reserve-keyword
            :remote-method="searchMemberCandidates"
            :loading="memberCandidateLoading"
            style="width: 100%"
            placeholder="输入至少 2 个字符，搜索用户名或邮箱"
            @change="selectMemberCandidate"
          >
            <el-option
              v-for="candidate in memberCandidateOptions"
              :key="candidate.id"
              :label="candidate.nickname ? `${candidate.nickname}（${candidate.username}）` : candidate.username"
              :value="candidate.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="项目角色">
          <el-select v-model="addForm.role_in_project" style="width: 100%">
            <el-option label="审查员" value="reviewer" />
            <el-option label="负责人" value="owner" />
            <el-option label="只读成员" value="viewer" />
          </el-select>
          <p class="form-hint">只读成员可按账号权限查看和下载，不能发起任务、修改源码或管理成员。</p>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addMemberVisible = false">取消</el-button>
        <el-button type="primary" :loading="addSubmitting" @click="submitAddMember">
          确认添加
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, watch, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { goBack } from '@/utils/navigation'
import { scoreKindOf } from '@/constants/scoreKind'
import { useUserStore } from '@/stores/user'
import { getToken } from '@/utils/token'

import { Download, Lock, MagicStick, Plus } from '@element-plus/icons-vue'
import { formatServerTime } from '@/utils/serverTime'
import {
  getAuditSourceArchiveResult,
  getProjectDetail,
  deleteSourceRevision,
  deleteProject,
  downloadProjectSource,
  uploadAuditSourceArchive,
} from '@/api/project'
import { upload, uploadFolder } from '@/api/codeFile'
import {
  listProjectMembers,
  searchProjectMemberCandidates,
  addProjectMember,
  updateProjectMemberRole,
  removeProjectMember,
} from '@/api/projectMember'
import type { ProjectDetailOut } from '@/types/project'
import type { SecurityScanOut } from '@/types/security'
import type {
  ProjectMemberOut,
  ProjectMemberCandidate,
  ProjectRole,
} from '@/types/projectMember'
import CodeFileList from '@/views/code/CodeFileList.vue'
import EmptyState from '@/components/common/EmptyState.vue'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import AiPromptModal from '@/components/issue/AiPromptModal.vue'
import SecurityScanModal from '@/components/security/SecurityScanModal.vue'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { ElMessage } from 'element-plus/es/components/message/index'
import { mustDiscardReadSnapshot, readableError } from '@/composables/withFeedback'

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()
const canViewProject = computed(() => userStore.hasPermission('project:view'))
const canViewFiles = computed(() => canViewProject.value && userStore.hasPermission('file:view'))
// can_update/can_delete 来自服务端项目角色校验；动作权限与资源权限必须同时满足。
const resourceReady = computed(() => !!project.value && !loading.value && !loadError.value)
const canUpload = computed(() => canViewProject.value && resourceReady.value && !!project.value?.can_update && userStore.hasPermission('file:upload'))
const canChooseUpload = computed(() => canUpload.value && project.value?.source_mode !== 'audit_archive')
const canUploadArchive = computed(() => canChooseUpload.value && project.value?.file_count === 0)
const canManageMembers = computed(() => !memberReadFailed.value && canViewProject.value && resourceReady.value && !!project.value?.can_update && userStore.hasPermission('project:member:manage'))
const canDeleteRevision = computed(() => canViewProject.value && resourceReady.value && !!project.value?.can_delete && userStore.hasPermission('project:delete'))
const canDownloadSource = computed(() => canViewProject.value && !!project.value && userStore.hasPermission('file:download'))
const canScan = computed(() => canViewProject.value && resourceReady.value && project.value?.can_execute === true && userStore.hasPermission('security:scan'))
const canStartReview = computed(() => canViewProject.value && userStore.hasPermission('review:start'))
const uploadSuccessReady = ref(false)
function goStartReview(): void {
  if (!canStartReview.value) return
  void router.push(`/reviews/start?projectId=${projectId}`)
}
function memberRoleLabel(role: string): string {
  return ({ owner: '负责人', reviewer: '审查员', viewer: '只读成员' } as Record<string, string>)[role] || '未知角色'
}

const projectId = Number(route.params.id)
const loading = ref(false)
const loadError = ref('')
let detailRequestVersion = 0
let projectScopeVersion = 0
let disposed = false

function captureProjectScope(): () => boolean {
  const version = projectScopeVersion
  const token = getToken()
  return () => !disposed && canViewProject.value && projectScopeVersion === version && getToken() === token
}
const project = ref<ProjectDetailOut | null>(null)
const fileListKey = ref(0)
const aiPromptVisible = ref(false)
const securityScanVisible = ref(false)
const persistedAuditResult = ref<SecurityScanOut | null>(null)
const fileInputRef = ref<HTMLInputElement>()
const folderInputRef = ref<HTMLInputElement>()
const auditArchiveInputRef = ref<HTMLInputElement>()
type UploadKind = 'file' | 'folder' | 'archive'
const uploadInputs = { file: fileInputRef, folder: folderInputRef, archive: auditArchiveInputRef }
const uploadDialogVisible = ref(false)
let pendingUploadPicker: { kind: UploadKind; isCurrent: () => boolean } | null = null
const uploading = ref(false)
const uploadingAudit = ref(false)
const downloadingSource = ref(false)
const deletingProject = ref(false)
const archiveExtensions = [
  '.zip', '.7z', '.rar', '.tar', '.gz', '.tgz', '.bz2', '.tbz2', '.xz', '.txz',
  '.zst', '.tzst', '.lz', '.lzma', '.lzip', '.z', '.cpio', '.cab', '.ar', '.xar',
  '.lha', '.lzh', '.iso',
]
const archiveAcceptTypes = archiveExtensions.join(',')
const acceptFileTypes = [
  '.py', '.js', '.ts', '.jsx', '.tsx', '.vue', '.java', '.go', '.c', '.cpp', '.h',
  '.hpp', '.css', '.html', '.json', '.yaml', '.yml', '.xml', ...archiveExtensions,
].join(',')

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`
  return `${(value / 1024 / 1024).toFixed(1)} MiB`
}

function archiveStatusTitle(status: string): string {
  const labels: Record<string, string> = {
    clean: '整包规则扫描未命中恶意特征',
    infected: '已命中恶意特征，源码包保持隔离',
    degraded: '扫描引擎降级，源码包保持隔离',
    error: '扫描引擎异常，源码包保持隔离',
  }
  return labels[status] || '源码包保持隔离'
}

function archiveAuditLabel(status: string): string {
  const labels: Record<string, string> = {
    not_started: '未开始',
    queued: '排队中',
    running: '审计中',
    succeeded: '已完成',
    failed: '失败',
    blocked: '已阻断',
    cancelled: '已取消',
  }
  return labels[status] || status
}

// ── Tab 切换 ──
const activeTab = ref<'info' | 'files' | 'tasks' | 'members'>('info')

// ── 成员管理状态 ──
const members = ref<ProjectMemberOut[]>([])
const memberLoading = ref(false)
const memberReadFailed = ref(false)
let membersRequestVersion = 0

function clearMembers(): void {
  membersRequestVersion++
  members.value = []
  memberLoading.value = false
  memberReadFailed.value = false
}
const addMemberVisible = ref(false)
const addSubmitting = ref(false)
const memberCandidateLoading = ref(false)
const memberCandidates = ref<ProjectMemberCandidate[]>([])
const selectedMemberCandidate = ref<ProjectMemberCandidate | null>(null)
const memberCandidateOptions = computed(() => {
  if (!selectedMemberCandidate.value || memberCandidates.value.some((item) => item.id === selectedMemberCandidate.value?.id)) {
    return memberCandidates.value
  }
  return [selectedMemberCandidate.value, ...memberCandidates.value]
})
let memberCandidateSearchVersion = 0
const addForm = ref<{ user_id: number | null; role_in_project: ProjectRole }>({
  user_id: null,
  role_in_project: 'reviewer',
})

const statusLabels: Record<string, string> = {
  pending: '待处理',
  running: '运行中',
  success: '成功',
  failed: '失败',
  cancelled: '已取消',
}

function formatDate(dateStr: string): string {
  return formatServerTime(dateStr, 'minute')
}

function getStatusType(status: string): 'success' | 'warning' | 'info' | 'danger' {
  const map: Record<string, 'success' | 'warning' | 'info' | 'danger'> = {
    success: 'success',
    running: 'warning',
    pending: 'info',
    failed: 'danger',
    cancelled: 'info',
  }
  return map[status] || 'info'
}

const deletingRevisionId = ref<number | null>(null)

async function removeRevision(row: { id: number; revision_no: number }): Promise<void> {
  if (!canDeleteRevision.value || !project.value) return
  try {
    await ElMessageBox.confirm(
      `确定删除源码修复副本 rev#${row.revision_no}？原始源码归档不受影响，删除后不可恢复。`,
      '删除修复副本',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' },
    )
  } catch { return }
  if (!canDeleteRevision.value || !project.value) return
  deletingRevisionId.value = row.id
  try {
    await deleteSourceRevision(project.value.id, row.id)
    ElMessage.success(`已删除修复副本 rev#${row.revision_no}`)
    await fetchDetail()
  } finally {
    deletingRevisionId.value = null
  }
}

async function fetchDetail(): Promise<void> {
  if (!canViewProject.value) return
  const version = ++detailRequestVersion
  const isSameScope = captureProjectScope()
  const isCurrent = () => version === detailRequestVersion && isSameScope()
  loading.value = true
  try {
    const result = await getProjectDetail(projectId)
    if (!isCurrent()) return
    const recovering = !project.value && !!loadError.value
    project.value = result
    loadError.value = ''
    if (recovering && !memberLoading.value) void fetchMembers()
  } catch (error: unknown) {
    if (!isCurrent()) return
    if (mustDiscardReadSnapshot(error)) {
      project.value = null
      clearMembers()
      aiPromptVisible.value = false
      securityScanVisible.value = false
      addMemberVisible.value = false
    }
    loadError.value = project.value
      ? `项目详情刷新失败（${readableError(error)}）；保留上次成功的只读快照，重新读取成功后恢复写操作。`
      : `项目详情读取失败（${readableError(error)}），请重试读取或返回项目列表核对。`
  } finally {
    if (isCurrent()) loading.value = false
  }
}

async function openSecurityScan(): Promise<void> {
  if (!canScan.value) return
  const isCurrent = captureProjectScope()
  persistedAuditResult.value = null
  if (userStore.hasPermission('security:view') && project.value?.source_archive) {
    try {
      const stored = await getAuditSourceArchiveResult(projectId)
      if (!isCurrent()) return
      persistedAuditResult.value = stored?.result
        ? {
            ...stored.result,
            execution_status: stored.result_status as SecurityScanOut['execution_status'],
            previous_run_retained: stored.status === 'running',
          }
        : null
    } catch {
      /* 权限或网络错误已由 http 拦截器提示；仍允许用户打开重新扫描。 */
    }
  }
  if (isCurrent() && canScan.value) securityScanVisible.value = true
}

async function handleDownloadSource(): Promise<void> {
  if (!canDownloadSource.value || downloadingSource.value) return
  downloadingSource.value = true
  try {
    const blob = await downloadProjectSource(projectId)
    const href = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = href
    link.download = `${project.value?.project_name || `project_${projectId}`}.zip`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(href)
    ElMessage.success('源码归档已开始下载')
  } catch {
    /* http 拦截器已提示错误 */
  } finally {
    downloadingSource.value = false
  }
}

function uploadAllowed(kind: UploadKind): boolean {
  return kind === 'archive' ? canUploadArchive.value : canChooseUpload.value
}

function openUploadPicker(kind: UploadKind): void {
  const input = uploadInputs[kind].value
  if (!uploadDialogVisible.value || !input || !uploadAllowed(kind) || uploading.value || uploadingAudit.value) return
  pendingUploadPicker = { kind, isCurrent: captureProjectScope() }
  uploadDialogVisible.value = false
  input.click()
}

function takeUploadPicker(kind: UploadKind, input: HTMLInputElement): (() => boolean) | undefined {
  const picker = pendingUploadPicker
  if (picker?.kind === kind && input === uploadInputs[kind].value) {
    pendingUploadPicker = null
    if (picker.isCurrent() && uploadAllowed(kind)) return picker.isCurrent
  }
  input.value = ''
}

function openAiPrompt(): void {
  if (!canViewProject.value || !project.value) return
  aiPromptVisible.value = true
}

function getExtDetail(filename: string): string {
  const m = filename.match(/\.([a-zA-Z0-9]+)$/)
  return m ? '.' + m[1].toLowerCase() : ''
}

/** v2: 压缩包扩展名集合,后端将自动解压并批量创建文件 */
const ARCHIVE_EXTS = new Set(archiveExtensions)

/**
 * 判断文件是否为压缩包
 * @param filename - 文件名
 * @returns 是否压缩包
 */
function isArchiveFile(filename: string): boolean {
  return ARCHIVE_EXTS.has(getExtDetail(filename))
}

const VALID_EXTS_DETAIL = new Set([
  '.py', '.js', '.ts', '.jsx', '.tsx', '.mjs', '.cjs',
  '.vue', '.svelte', '.java', '.kt', '.go', '.rs', '.rb', '.php',
  '.c', '.cpp', '.cc', '.cxx', '.h', '.hpp', '.hxx',
  '.css', '.scss', '.less', '.sass',
  '.html', '.htm', '.json', '.yaml', '.yml', '.toml', '.xml',
  '.sql', '.sh', '.bash', '.md', '.txt', '.cfg', '.ini',
  // v2: 压缩包扩展名,后端自动解压
  ...archiveExtensions,
])

async function onFileSelected(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const isCurrent = takeUploadPicker('file', input)
  const fileList = input.files
  if (!isCurrent || !fileList?.length || uploading.value) return
  uploading.value = true

  const files: File[] = []
  for (let i = 0; i < fileList.length; i++) {
    const f = fileList[i]
    const ext = getExtDetail(f.name)
    if (ext && VALID_EXTS_DETAIL.has(ext)) files.push(f)
  }

  try {
    if (files.length === 1) {
      const formData = new FormData()
      formData.append('file', files[0])
      formData.append('project_id', String(projectId))
      const uploaded = await upload(formData)
      if (!isCurrent()) return
      if (uploaded.quarantined) {
        ElMessage.warning(`检测到恶意内容,源码包已隔离(仅限沙箱内审计/测试/部署)`)
      } else if (isArchiveFile(files[0].name)) {
        // v2: 压缩包上传后后端自动解压,提示用户解压结果
        ElMessage.success(`压缩包 ${files[0].name} 已上传并自动解压,请刷新文件列表查看`)
      } else {
        ElMessage.success('文件上传成功')
      }
    } else if (files.length > 1) {
      // v2: 多文件场景分离压缩包与普通文件
      const archiveFiles = files.filter(f => isArchiveFile(f.name))
      const normalFiles = files.filter(f => !isArchiveFile(f.name))
      let successCount = 0
      let failCount = 0
      // 普通文件走批量上传接口
      if (normalFiles.length > 0) {
        const result = await uploadFolder(projectId, normalFiles)
        successCount += result.success_count
        failCount += result.fail_count
      }
      // 压缩包逐个上传(后端自动解压)
      for (const af of archiveFiles) {
        if (!isCurrent() || !canChooseUpload.value) return
        try {
          const formData = new FormData()
          formData.append('file', af)
          formData.append('project_id', String(projectId))
          await upload(formData)
          successCount += 1
        } catch {
          failCount += 1
        }
      }
      if (!isCurrent()) return
      if (successCount > 0) {
        ElMessage.success(`成功上传 ${successCount} 个文件(含压缩包自动解压)`)
      }
      if (failCount > 0) {
        ElMessage.warning(`${failCount} 个文件上传失败`)
      }
    }
    fileListKey.value++
    uploadSuccessReady.value = true
    fetchDetail()
  } catch {
    /* handled by interceptor */
  } finally {
    input.value = ''
    if (isCurrent()) uploading.value = false
  }
}

async function onFolderSelected(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const isCurrent = takeUploadPicker('folder', input)
  const fileList = input.files
  if (!isCurrent || !fileList?.length || uploading.value) return
  uploading.value = true

  const files: File[] = []
  for (let i = 0; i < fileList.length; i++) {
    const f = fileList[i]
    const ext = getExtDetail(f.name)
    if (ext && VALID_EXTS_DETAIL.has(ext)) files.push(f)
  }

  try {
    if (files.length > 0) {
      ElMessage.info(`正在上传 ${files.length} 个文件...`)
      const result = await uploadFolder(projectId, files)
      if (!isCurrent()) return
      if (result.success_count > 0) {
        ElMessage.success(`成功上传 ${result.success_count} 个文件`)
      }
      if (result.fail_count > 0) {
        ElMessage.warning(`${result.fail_count} 个文件上传失败`)
      }
    } else {
      ElMessage.warning('未找到支持的代码文件')
    }
    fileListKey.value++
    uploadSuccessReady.value = true
    fetchDetail()
  } catch {
    /* handled by interceptor */
  } finally {
    input.value = ''
    if (isCurrent()) uploading.value = false
  }
}

async function onAuditArchiveSelected(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const isCurrent = takeUploadPicker('archive', input)
  const file = input.files?.[0]
  if (!isCurrent || !file || uploadingAudit.value) return
  if (!isArchiveFile(file.name)) {
    ElMessage.warning('请选择受支持的源码归档')
    input.value = ''
    return
  }
  uploadingAudit.value = true
  ElMessage.info('正在执行整包结构校验与全成员 YARA 扫描')
  try {
    const result = await uploadAuditSourceArchive(projectId, file)
    if (!isCurrent()) return
    if (result.malware_status === 'clean') {
      ElMessage.success(`审计包已接收，覆盖 ${result.file_count} 个文件`)
      uploadSuccessReady.value = true
    } else {
      ElMessage.warning(`审计包已隔离，命中 ${result.threat_count} 个威胁`)
    }
    await fetchDetail()
  } catch {
    /* http 拦截器已提示错误 */
  } finally {
    input.value = ''
    if (isCurrent()) uploadingAudit.value = false
  }
}

function onFileUploaded(): void {
  fileListKey.value++
  uploadSuccessReady.value = true
}

async function handleDeleteProject(): Promise<void> {
  const target = project.value
  const token = userStore.token
  const actorId = userStore.profile?.id
  if (disposed || deletingProject.value || !canDeleteRevision.value || !target || !token || actorId == null) return
  const targetId = target.id
  const targetName = target.project_name
  const version = detailRequestVersion
  const isCurrent = () => !disposed && canDeleteRevision.value && detailRequestVersion === version
    && project.value?.id === targetId && project.value?.project_name === targetName
    && userStore.token === token && userStore.profile?.id === actorId
  deletingProject.value = true
  try {
    await ElMessageBox.confirm(`确认删除项目“${targetName}”？该项目将从当前列表移除。`, '删除项目', {
      type: 'warning', confirmButtonText: '删除项目', cancelButtonText: '取消',
    })
    if (!isCurrent()) return
    await deleteProject(targetId)
    if (!isCurrent()) return
    ElMessage.success('项目已删除')
    await router.push('/projects')
  } catch {
    /* 取消不执行；请求错误由 HTTP 拦截器反馈。 */
  } finally {
    if (!disposed) deletingProject.value = false
  }
}

// ── 成员管理逻辑 ──

/**
 * 拉取项目成员列表
 */
async function fetchMembers(): Promise<void> {
  if (!canViewProject.value) return
  const version = ++membersRequestVersion
  const isSameScope = captureProjectScope()
  const isCurrent = () => version === membersRequestVersion && isSameScope()
  memberLoading.value = true
  try {
    const rows = await listProjectMembers(projectId)
    if (!isCurrent()) return
    members.value = rows
    memberReadFailed.value = false
  } catch (error) {
    if (!isCurrent()) return
    if (mustDiscardReadSnapshot(error)) members.value = []
    memberReadFailed.value = true
  } finally {
    if (isCurrent()) memberLoading.value = false
  }
}

/**
 * 打开添加成员对话框
 */
function openAddMemberDialog(): void {
  if (!canManageMembers.value) return
  memberCandidates.value = []
  selectedMemberCandidate.value = null
  addMemberVisible.value = true
}

async function searchMemberCandidates(value: string): Promise<void> {
  const query = value.trim()
  const version = ++memberCandidateSearchVersion
  if (query.length < 2 || !canManageMembers.value) {
    memberCandidates.value = []
    memberCandidateLoading.value = false
    return
  }
  memberCandidateLoading.value = true
  try {
    const candidates = await searchProjectMemberCandidates(projectId, query)
    if (version === memberCandidateSearchVersion) memberCandidates.value = candidates
  } catch {
    if (version === memberCandidateSearchVersion) memberCandidates.value = []
    /* 错误已由 HTTP 拦截器展示。 */
  } finally {
    if (version === memberCandidateSearchVersion) memberCandidateLoading.value = false
  }
}

function selectMemberCandidate(userId: number | null): void {
  selectedMemberCandidate.value = userId === null
    ? null
    : memberCandidates.value.find((item) => item.id === userId)
      ?? selectedMemberCandidate.value
}

/**
 * 重置添加表单（对话框关闭时调用）
 */
function resetAddForm(): void {
  memberCandidateSearchVersion++
  memberCandidates.value = []
  selectedMemberCandidate.value = null
  memberCandidateLoading.value = false
  addForm.value = { user_id: null, role_in_project: 'reviewer' }
}

/**
 * 提交添加成员
 */
async function submitAddMember(): Promise<void> {
  if (!canManageMembers.value || addSubmitting.value) return
  if (!addForm.value.user_id) {
    ElMessage.warning('请先搜索并选择一个用户')
    return
  }
  const isCurrent = captureProjectScope()
  addSubmitting.value = true
  try {
    await addProjectMember(projectId, {
      user_id: addForm.value.user_id,
      role_in_project: addForm.value.role_in_project,
    })
    if (!isCurrent()) return
    ElMessage.success('成员添加成功')
    addMemberVisible.value = false
    fetchMembers()
  } catch {
    /* 错误已由 http 拦截器提示 */
  } finally {
    if (isCurrent()) addSubmitting.value = false
  }
}

/**
 * 切换成员项目角色
 * @param userId - 被更新用户的 ID
 * @param newRole - 新角色
 */
async function handleChangeRole(userId: number, newRole: ProjectRole): Promise<void> {
  if (!canManageMembers.value) return
  const isCurrent = captureProjectScope()
  try {
    await updateProjectMemberRole(projectId, userId, { role_in_project: newRole })
    if (!isCurrent()) return
    ElMessage.success('角色已更新')
    fetchMembers()
  } catch {
    /* 错误已由 http 拦截器提示 */
  }
}

/**
 * 移除项目成员（带二次确认）
 * @param row - 成员行数据
 */
async function handleRemoveMember(row: ProjectMemberOut): Promise<void> {
  if (!canManageMembers.value) return
  const isCurrent = captureProjectScope()
  try {
    await ElMessageBox.confirm(
      `确定要将用户「${row.username}」移出项目吗？`,
      '移除成员',
      { type: 'warning', confirmButtonText: '移除', cancelButtonText: '取消' },
    )
  } catch {
    return /* 用户取消 */
  }
  try {
    if (!isCurrent() || !canManageMembers.value) return
    await removeProjectMember(projectId, row.user_id)
    if (!isCurrent()) return
    ElMessage.success('成员已移除')
    fetchMembers()
  } catch {
    /* 错误已由 http 拦截器提示 */
  }
}

let taskRefreshTimer: ReturnType<typeof setTimeout> | undefined
function onAgentTaskComplete(): void {
  if (taskRefreshTimer) clearTimeout(taskRefreshTimer)
  taskRefreshTimer = setTimeout(() => {
    void fetchDetail()
    void fetchMembers()
  }, 600)
}

watch(canChooseUpload, (allowed) => {
  if (allowed) return
  uploadDialogVisible.value = false
  pendingUploadPicker = null
}, { flush: 'sync' })

watch([() => userStore.token, () => userStore.profile?.id, canViewProject], () => {
  projectScopeVersion++
  detailRequestVersion++
  project.value = null
  loading.value = false
  loadError.value = ''
  clearMembers()
  uploadDialogVisible.value = false
  pendingUploadPicker = null
  uploading.value = false
  uploadingAudit.value = false
  aiPromptVisible.value = false
  securityScanVisible.value = false
  persistedAuditResult.value = null
  addMemberVisible.value = false
  addSubmitting.value = false
  resetAddForm()
  const isCurrent = captureProjectScope()
  void nextTick(() => {
    if (!isCurrent() || !userStore.isLoggedIn) return
    void fetchDetail()
    void fetchMembers()
  })
}, { flush: 'sync' })

onMounted(() => {
  fetchDetail()
  fetchMembers()
  window.addEventListener('prism:agent-task-complete', onAgentTaskComplete)
})

onBeforeUnmount(() => {
  disposed = true
  detailRequestVersion++
  if (taskRefreshTimer) clearTimeout(taskRefreshTimer)
  window.removeEventListener('prism:agent-task-complete', onAgentTaskComplete)
})
</script>

<style scoped lang="scss">
.project-summary-cards, .recent-task-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 16px; }
.summary-tile, .recent-task-card { padding: 20px; border: 1px solid var(--el-border-color-light); border-radius: 16px; background: var(--el-bg-color); min-width: 0; }
.summary-tile { display: flex; flex-direction: column; gap: 10px; strong { font-size: 28px; } small { color: var(--el-text-color-secondary); } }
.project-description { line-height: 1.8; overflow-wrap: anywhere; }
.project-metadata { margin-top: 24px; padding: 18px; border-radius: 12px; background: var(--el-fill-color-light); summary { cursor: pointer; } dl { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr)); gap: 16px; } dt { color: var(--el-text-color-secondary); } dd { margin: 6px 0 0; overflow-wrap: anywhere; } }
.danger-zone-card { margin-top: 24px; padding: 14px 18px; border-radius: 12px; border: 1px solid rgba(220, 38, 38, 0.24); background: rgba(254, 242, 242, 0.6); display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.danger-zone-copy { display: grid; gap: 2px; strong { font-size: 13.5px; color: #b91c1c; } small { font-size: 12px; color: var(--el-text-color-secondary); } }
.archive-tech-details { margin-top: 4px; summary { cursor: pointer; font-size: 12.5px; color: var(--el-text-color-secondary); margin-bottom: 8px; } }
.recent-task-card { > div, p, footer { display: flex; justify-content: space-between; gap: 12px; flex-wrap: wrap; align-items: center; } footer { color: var(--el-text-color-secondary); font-size: 12px; } }

.project-upload-options {
  display: grid;
  gap: 8px;

  .el-button + .el-button { margin-inline-start: 0; }
}

.member-read-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 12px;
  color: var(--el-text-color-secondary);
}

.project-detail {
  padding: 24px;
}

.page-header {
  margin-bottom: 20px;
}

.header-title {
  font-size: 18px;
  font-weight: 600;
}

.info-card {
  margin-bottom: 24px;
}

.detail-tabs {
  margin-bottom: 24px;
}

.section {
  margin-bottom: 24px;
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;

  h3 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }
}

.section-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.source-archive-band {
  display: grid;
  gap: 12px;
  margin-block: 16px;

  h4 {
    margin: 0;
    font-size: 14px;
  }
}

.archive-sha {
  display: inline-block;
  max-width: 100%;
  overflow-wrap: anywhere;
}

@media (max-width: 720px) {
  .project-detail {
    padding: 16px;
  }

  .section-header {
    align-items: flex-start;
    flex-direction: column;
    gap: 12px;
  }
}

.text-muted {
  color: var(--el-text-color-placeholder);
}
</style>
