<template>
  <div class="review-start-page">
    <div class="page-header">
      <h2>发起审查</h2>
    </div>

    <el-card shadow="hover" class="form-card">
      <PrismLoading v-if="loadingProjects" compact label="正在加载项目范围" :sublabel="projectsProgress" />
      <el-alert v-if="projectsError" type="error" :closable="false" show-icon :title="projectsError">
        <el-button :disabled="loadingProjects || submitting" @click="loadProjects">重试项目加载</el-button>
      </el-alert>
      <el-form ref="formRef" :model="form" :rules="formRules" :disabled="submitting" label-width="100px" size="default">
        <el-form-item label="审查名称">
          <el-input v-model="form.task_name" placeholder="可选，输入任务名称" :maxlength="100" show-word-limit />
        </el-form-item>

        <el-form-item label="审查范围与方式">
          <div class="inline-review-config">
            <div class="review-options-summary">
              <div class="inline-scope-switch" role="group" aria-label="快捷切换审查范围">
                <button
                  v-for="opt in scopeOptions"
                  :key="opt.value"
                  type="button"
                  class="inline-scope-btn"
                  :class="{ active: form.scope === opt.value }"
                  :aria-pressed="form.scope === opt.value"
                  :disabled="!canStartReview || (opt.value !== 'files' && form.review_type === 'discuss')"
                  :data-testid="`review-inline-scope-${opt.value}`"
                  @click="selectInlineScope(opt.value)"
                >{{ opt.label }}</button>
              </div>
              <el-button aria-label="审查选项" aria-haspopup="dialog" :disabled="!canStartReview" @click="openOptions">审查选项</el-button>
            </div>
            <div class="inline-preset-grid" role="group" aria-label="快捷选择审查方式">
              <button
                v-for="mode in inlineReviewModes"
                :key="mode.value"
                type="button"
                class="inline-preset-card"
                :class="{ active: form.review_type === mode.value }"
                :aria-pressed="form.review_type === mode.value"
                :disabled="!canStartReview || (mode.value === 'discuss' && form.scope === 'all')"
                :data-testid="`review-inline-type-${mode.value}`"
                @click="selectInlineReviewType(mode.value)"
              >
                <strong>{{ mode.title }}</strong>
                <small>{{ mode.desc }}</small>
              </button>
            </div>
          </div>
        </el-form-item>

        <el-form-item v-if="form.scope !== 'all'" label="选择项目" prop="project_id">
          <el-select
            v-model="form.project_id"
            placeholder="请选择审查项目"
            style="width: 100%"
            filterable
            @change="onProjectChange"
            :loading="loadingProjects"
            :disabled="loadingProjects || Boolean(projectsError)"
          >
            <el-option
              v-for="p in projects"
              :key="p.id"
              :label="p.can_execute === true ? p.project_name : `${p.project_name}（${p.can_execute === false ? '仅可查看' : '未确认执行权限'}）`"
              :value="p.id"
              :disabled="p.can_execute !== true"
            />
          </el-select>
        </el-form-item>

        <el-alert v-if="form.scope !== 'all' && filesError" type="error" :closable="false" show-icon :title="filesError">
          <el-button :disabled="loadingFiles || submitting" @click="onProjectChange(form.project_id)">重试文件加载</el-button>
        </el-alert>

        <el-form-item v-if="form.scope === 'all'" label="项目范围">
          <div class="all-projects-summary">
            将审查全部 <b>{{ executableProjects.length }}</b> 个可执行的活跃项目
            <span v-if="excludedProjectsCount" class="form-hint">；已排除 {{ excludedProjectsCount }} 个仅可查看或未确认执行权限的项目</span>
            <span v-if="executableProjects.length === 0" class="form-hint">（暂无可执行项目）</span>
          </div>
        </el-form-item>

        <!-- 指定文件：手动勾选 -->
        <el-form-item v-if="form.scope === 'files'" label="选择文件" prop="file_ids">
          <div v-if="!form.project_id" class="form-hint">请先选择项目</div>
          <PrismLoading
            v-else-if="loadingFiles"
            compact
            label="正在加载代码文件"
            :sublabel="filesProgress"
          />
          <template v-else-if="!filesError">
            <div v-if="form.review_type !== 'discuss'" class="file-toolbar">
              <el-checkbox
                :model-value="isAllSelected"
                :indeterminate="isIndeterminate"
                :disabled="reviewableFiles.length === 0 || reviewableFiles.length > MAX_FILES"
                class="select-all-checkbox"
                @change="toggleSelectAll"
              >
                全选
              </el-checkbox>
              <span class="file-count-text">已选 {{ form.file_ids.length }} / {{ reviewableFiles.length }} 个有效文件；共 {{ files.length }} 个文本文件，排除 {{ excludedFiles.length }} 个</span>
              <div class="file-filter-controls">
                <el-input
                  v-model="fileKeyword"
                  data-testid="review-file-search"
                  size="small"
                  clearable
                  placeholder="按文件名过滤…"
                  aria-label="按文件名过滤"
                  class="file-search-input"
                />
                <el-checkbox v-model="hideExcludedFiles" size="small">仅显示有效文件</el-checkbox>
              </div>
            </div>
            <el-radio-group v-if="form.review_type === 'discuss'" v-model="singleFileId" class="file-list">
              <div v-for="file in displayedFiles" :key="file.id" class="file-item">
                <el-radio :value="file.id" :disabled="!isReviewable(file)">
                  {{ file.file_name }} · {{ formatSize(file.size_bytes) }}
                  <span v-if="!isReviewable(file)">（{{ fileExclusionReason(file) }}）</span>
                </el-radio>
              </div>
              <EmptyState v-if="displayedFiles.length === 0" :description="files.length === 0 ? '该项目暂无代码文件' : '没有匹配过滤条件的文件'" :image-size="80" />
            </el-radio-group>
            <el-checkbox-group v-else v-model="form.file_ids" :max="MAX_FILES">
              <div class="file-list">
                <div
                  v-for="f in displayedFiles"
                  :key="f.id"
                  class="file-item"
                >
                  <el-checkbox :value="f.id" :disabled="!isReviewable(f)">
                    <span class="file-name">{{ f.file_name }}</span>
                    <el-tag size="small" type="info" class="file-lang">{{ f.language }}</el-tag>
                    <span class="file-size">{{ formatSize(f.size_bytes) }}</span>
                    <span v-if="!isReviewable(f)">（{{ fileExclusionReason(f) }}）</span>
                  </el-checkbox>
                </div>
                <EmptyState v-if="displayedFiles.length === 0" :description="files.length === 0 ? '该项目暂无代码文件' : '没有匹配过滤条件的文件'" :image-size="80" />
              </div>
            </el-checkbox-group>
          </template>
        </el-form-item>

        <!-- 整个项目：只显示统计，不逐个勾选 -->
        <el-form-item v-else-if="form.scope === 'whole'" label="文件范围">
          <div v-if="!form.project_id" class="form-hint">请先选择项目</div>
          <PrismLoading
            v-else-if="loadingFiles"
            compact
            label="正在加载代码文件"
            :sublabel="filesProgress"
          />
          <EmptyState
            v-else-if="!filesError && files.length === 0"
            compact
            description="该项目还没有可审查的代码文件"
            action-text="去项目上传文件"
            :action-to="form.project_id ? `/projects/${form.project_id}` : '/projects'"
          />
          <div v-else-if="!filesError" class="whole-summary">
            完整读取 <b>{{ files.length }}</b> 个文本文件，其中有效非空 <b>{{ reviewableFiles.length }}</b> 个，排除 <b>{{ excludedFiles.length }}</b> 个。
            <ul v-if="excludedFiles.length">
              <li v-for="file in excludedFiles" :key="file.id">{{ file.file_name }}：{{ fileExclusionReason(file) }}</li>
            </ul>
          </div>
        </el-form-item>

        <el-alert v-if="selectionIssue" type="warning" :closable="false" show-icon :title="selectionIssue" />
        <el-alert v-if="submissionError" type="error" :closable="false" show-icon :title="submissionError" />

        <el-form-item>
          <el-button type="primary" :loading="submitting" @click="onSubmit" :disabled="submitDisabled">
            {{ submitLabel }}
          </el-button>
          <el-button :disabled="submitting" @click="onReset">重置</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <PrismOptionsDialog v-model="optionsVisible" title="审查选项">
        <section class="review-options-group" aria-label="审查范围">
          <h3>审查范围</h3>
          <el-radio-group v-model="optionsDraft.scope" class="review-scope-options" @change="onDraftScopeChange">
            <el-radio-button value="whole" :disabled="optionsDraft.review_type === 'discuss'"><el-icon><Box /></el-icon> 整个项目</el-radio-button>
            <el-radio-button value="files"><el-icon><FolderOpened /></el-icon> 指定文件</el-radio-button>
            <el-radio-button value="all" :disabled="optionsDraft.review_type === 'discuss'"><el-icon><Connection /></el-icon> 全部项目</el-radio-button>
          </el-radio-group>
          <div class="scope-hint">
            <template v-if="optionsDraft.scope === 'whole'">读取完整文件范围，审查全部有效非空文本文件；空标记文件保留，不参与扫描。</template>
            <template v-else-if="optionsDraft.scope === 'files'">手动选择有效非空文件；二进制文件不参与文本扫描。</template>
            <template v-else>为有执行权限的活跃项目创建后台任务，排除仅可查看的项目；逐项校验完整范围，超限或失败不截断、不冒充无文件。</template>
          </div>
        </section>

        <section class="review-options-group" aria-label="审查类型">
          <h3>审查类型</h3>
          <el-radio-group v-model="optionsDraft.review_type" class="review-type-options" @change="onDraftReviewTypeChange">
            <el-radio value="standard">
              <span class="review-mode"><span class="review-mode-title"><el-icon><DocumentChecked /></el-icon> 代码质量审查</span><span class="review-mode-desc">单 Agent 通用审查，覆盖可读性、规范、异常处理和常见缺陷。</span></span>
            </el-radio>
            <el-radio value="security">
              <span class="review-mode"><span class="review-mode-title"><el-icon><Aim /></el-icon> 安全审查</span><span class="review-mode-desc">聚焦漏洞与安全风险，调用安全审查链路。</span></span>
            </el-radio>
            <el-radio value="performance">
              <span class="review-mode"><span class="review-mode-title"><el-icon><Odometer /></el-icon> 性能审查</span><span class="review-mode-desc">聚焦性能瓶颈、资源使用和可扩展性。</span></span>
            </el-radio>
            <el-radio value="full">
              <span class="review-mode"><span class="review-mode-title"><el-icon><Lightning /></el-icon> 多 Agent 全面审查</span><span class="review-mode-desc">多个审查 Agent 并行覆盖代码质量、安全与性能，再汇总结论。</span></span>
            </el-radio>
            <el-radio v-if="optionsDraft.scope !== 'all'" value="discuss">
              <span class="review-mode"><span class="review-mode-title"><el-icon><ChatDotRound /></el-icon> 多 Agent 圆桌讨论</span><span class="review-mode-desc">交给小菱组织圆桌，围绕选定的单个文件交流，在小菱面板查看进度。</span></span>
            </el-radio>
          </el-radio-group>
          <div v-if="optionsDraft.scope === 'all'" class="scope-hint">
            全部项目模式为批量后台审查，暂不支持实时圆桌讨论。
          </div>
          <div v-if="optionsDraft.review_type === 'discuss'" class="scope-hint">圆桌讨论仅支持单文件，请明确选择一个有效非空文件；不会自动取第一项。</div>
        </section>

      <template #footer>
        <el-button @click="optionsVisible = false">取消</el-button>
        <el-button type="primary" @click="applyOptions">应用</el-button>
      </template>
    </PrismOptionsDialog>

    <el-card v-if="batchResults.length" shadow="never" class="form-card batch-results">
      <div role="status" aria-live="polite">已处理 {{ batchCompleted }} / {{ batchResults.length }} · 成功 {{ batchCreated }} · 失败 {{ batchFailed }} · 跳过 {{ batchSkipped }}</div>
      <PrismLoading v-if="batchProcessing" compact :label="submissionStage" :sublabel="reviewingSublabel" />
      <p v-if="batchProcessing">离开本页会停止尚未发出的创建请求；已发出请求以任务列表为准。</p>
      <ul>
        <li v-for="result in batchResults" :key="result.project.id">
          <b>{{ result.project.project_name }}</b>：{{ batchStatusLabel[result.status] }} · {{ result.message }}
          <el-button v-if="result.taskId" link @click="router.push(`/reviews/${result.taskId}`)">查看任务 #{{ result.taskId }}</el-button>
        </li>
      </ul>
      <el-button :disabled="submitting || !batchResults.some(result => result.retryable)" @click="retryBatchFailures">仅重试读取失败的项目</el-button>
      <el-button @click="router.push('/reviews')">查看任务列表</el-button>
    </el-card>

    <el-dialog
      v-model="reviewingVisible"
      :close-on-click-modal="false"
      :close-on-press-escape="false"
      :show-close="false"
      width="420px" top="30vh" destroy-on-close
    >
      <template #header>
        <div class="reviewing-header">
          <span class="reviewing-icon">🔍</span>
          <span>{{ submissionStage }}</span>
        </div>
      </template>
      <PrismLoading :label="submissionStage" :sublabel="reviewingSublabel" compact />
      <div class="reviewing-hint">提交阶段不代表扫描完成；任务创建后前往详情查看真实状态。</div>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { useRouter } from 'vue-router'
import EmptyState from '@/components/common/EmptyState.vue'
import { confirmDanger } from '@/composables/useDangerConfirm'

import type { FormInstance, FormRules } from 'element-plus'
import { Aim, Box, ChatDotRound, Connection, DocumentChecked, FolderOpened, Lightning, Odometer } from '@element-plus/icons-vue'
import PrismLoading from '@/components/common/PrismLoading.vue'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { getProjects } from '@/api/project'
import { list as getCodeFiles } from '@/api/codeFile'
import { startReview } from '@/api/review'
import type { ProjectOut, CodeFileOut } from '@/types/project'
import type { Page } from '@/types/common'
import { ElMessage } from 'element-plus/es/components/message/index'
import { useUserStore } from '@/stores/user'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'

const MAX_FILES = 500

const router = useRouter()
const userStore = useUserStore()
const formRef = ref<FormInstance>()
const submitting = ref(false)
const reviewingVisible = ref(false)
const reviewingSublabel = ref('')
const submissionStage = ref('')
const submissionError = ref('')
const loadingProjects = ref(false)
const loadingFiles = ref(false)
const projectsError = ref('')
const filesError = ref('')
const projectsProgress = ref('等待读取项目总数')
const filesProgress = ref('等待读取文件总数')
const projects = ref<ProjectOut[]>([])
const files = ref<CodeFileOut[]>([])
const filesProjectId = ref<number | null>(null)
let projectsRequest = 0
let filesRequest = 0
let disposed = false
let accountGeneration = 0
let executionGeneration = 0
const canStartReview = computed(() => Boolean(userStore.token && userStore.profile) && userStore.hasPermission('review:start'))
const executableProjects = computed(() => projects.value.filter(project => project.can_execute === true))
const excludedProjectsCount = computed(() => projects.value.length - executableProjects.value.length)

function captureAccount() {
  const generation = accountGeneration
  return () => !disposed && generation === accountGeneration && Boolean(userStore.token && userStore.profile)
}

function canExecuteProject(projectId: number): boolean {
  return canStartReview.value && executableProjects.value.some(project => project.id === projectId)
}
function captureSubmission() {
  const accountCurrent = captureAccount()
  const generation = executionGeneration
  return () => accountCurrent() && generation === executionGeneration && canStartReview.value
}
watch([canStartReview, () => projects.value.map(project => `${project.id}:${project.can_execute}`).join('|')], () => {
  executionGeneration++
  if (!canStartReview.value) optionsVisible.value = false
  if (submitting.value) {
    submitting.value = false
    reviewingVisible.value = false
    batchProcessing.value = false
    submissionError.value = '账号权限或项目执行能力已变化，未发出的任务已取消；已发出的请求请在任务列表核对。'
  }
}, { flush: 'sync' })

const form = reactive({
  task_name: '',
  scope: 'whole' as 'whole' | 'files' | 'all',
  project_id: null as number | null,
  file_ids: [] as number[],
  review_type: 'standard',
})

const optionsVisible = ref(false)
const optionsDraft = reactive({ scope: form.scope, review_type: form.review_type })
const scopeLabels: Record<typeof form.scope, string> = { whole: '整个项目', files: '指定文件', all: '全部项目' }
const typeLabels: Record<string, string> = {
  standard: '代码质量审查', security: '安全审查', performance: '性能审查',
  full: '多 Agent 全面审查', discuss: '多 Agent 圆桌讨论',
}
const scopeOptions: Array<{ value: typeof form.scope; label: string }> = [
  { value: 'whole', label: '整个项目' },
  { value: 'files', label: '指定文件' },
  { value: 'all', label: '全部项目' },
]
const inlineReviewModes = [
  { value: 'standard', title: '代码质量审查', desc: '单 Agent 快速通用体检' },
  { value: 'security', title: '安全审查', desc: '聚焦漏洞与高危安全风险' },
  { value: 'performance', title: '性能审查', desc: '聚焦性能瓶颈与资源消耗' },
  { value: 'full', title: '多 Agent 全面审查', desc: '多智能体并行后汇总报告' },
  { value: 'discuss', title: '多 Agent 圆桌讨论', desc: '针对单文件实时交流探讨' },
] as const
const REVIEW_PREFS_KEY = 'prism.reviewStart.prefs'
function saveReviewPrefs(): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(REVIEW_PREFS_KEY, JSON.stringify({ scope: form.scope, review_type: form.review_type }))
    }
  } catch { /* ignore storage restrictions */ }
}
function loadReviewPrefs(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    const raw = window.localStorage.getItem(REVIEW_PREFS_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as { scope?: string; review_type?: string }
    if (parsed.scope && parsed.scope in scopeLabels) {
      form.scope = parsed.scope as typeof form.scope
    }
    if (parsed.review_type && parsed.review_type in typeLabels) {
      if (parsed.review_type === 'discuss' && form.scope !== 'files') {
        form.scope = 'files'
      }
      form.review_type = parsed.review_type
    }
  } catch { /* ignore malformed storage */ }
}
function selectInlineScope(nextScope: typeof form.scope): void {
  if (disposed || submitting.value || !canStartReview.value || form.scope === nextScope) return
  if (form.review_type === 'discuss' && nextScope === 'all') return
  form.scope = nextScope
  submissionError.value = ''
  formRef.value?.clearValidate()
  saveReviewPrefs()
}
function selectInlineReviewType(nextType: string): void {
  if (disposed || submitting.value || !canStartReview.value || form.review_type === nextType) return
  if (nextType === 'discuss' && form.scope === 'all') return
  form.review_type = nextType
  if (nextType === 'discuss') {
    form.scope = 'files'
    form.file_ids = []
  }
  submissionError.value = ''
  formRef.value?.clearValidate()
  saveReviewPrefs()
}

function openOptions(): void {
  if (disposed || submitting.value || !canStartReview.value) return
  optionsDraft.scope = form.scope
  optionsDraft.review_type = form.review_type
  optionsVisible.value = true
}
function onDraftReviewTypeChange(): void {
  if (optionsDraft.review_type === 'discuss') optionsDraft.scope = 'files'
}
function onDraftScopeChange(): void {
  if (optionsDraft.scope === 'all' && optionsDraft.review_type === 'discuss') optionsDraft.review_type = 'standard'
}
function applyOptions(): void {
  if (!optionsVisible.value || disposed || submitting.value || !canStartReview.value) return
  if (!(optionsDraft.scope in scopeLabels) || !(optionsDraft.review_type in typeLabels)
    || (optionsDraft.review_type === 'discuss' && optionsDraft.scope !== 'files')) return
  const changedType = form.review_type !== optionsDraft.review_type
  const changedScope = form.scope !== optionsDraft.scope
  optionsVisible.value = false
  form.scope = optionsDraft.scope
  form.review_type = optionsDraft.review_type
  if (changedType && form.review_type === 'discuss') form.file_ids = []
  if (changedType) submissionError.value = ''
  if (changedType || changedScope) {
    formRef.value?.clearValidate()
    saveReviewPrefs()
  }
}
watch(() => [form.scope, form.review_type], () => { optionsVisible.value = false }, { flush: 'sync' })

/**
 * 表单必填校验:项目与文件按审查范围动态校验(scope=all 时跳过)。
 * 提交按钮本身有 submitDisabled 兜底,rules 用于给出字段级红字反馈。
 */
const formRules: FormRules = {
  project_id: [
    {
      validator: (_rule, value, callback) => {
        if (form.scope !== 'all' && (value === null || value === undefined || value === '')) {
          callback(new Error('请选择审查项目'))
          return
        }
        callback()
      },
      trigger: 'change',
    },
  ],
  file_ids: [
    {
      validator: (_rule, value: number[], callback) => {
        if (form.scope === 'files' && (!value || value.length === 0)) {
          callback(new Error('请至少选择一个文件'))
          return
        }
        callback()
      },
      trigger: 'change',
    },
  ],
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function errorMessage(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    return error.message || fallback
  }
  return fallback
}

function isReviewable(file: CodeFileOut): boolean {
  return file.is_reviewable === true && file.size_bytes > 0 && !file.is_binary
}

function fileExclusionReason(file: CodeFileOut): string {
  if (file.is_binary) return '二进制文件不参与文本扫描'
  if (file.size_bytes === 0) return '空文件，保留存储但不参与扫描'
  if (file.is_reviewable === false) return '空白或无有效审查内容，保留存储但不参与扫描'
  return '接口未确认可审查状态，请刷新或检查后端字段'
}

const reviewableFiles = computed(() => files.value.filter(isReviewable))
const excludedFiles = computed(() => files.value.filter(file => !isReviewable(file)))
const fileKeyword = ref('')
const hideExcludedFiles = ref(false)
const displayedFiles = computed(() => {
  const kw = fileKeyword.value.trim().toLowerCase()
  return files.value.filter((file) => {
    if (hideExcludedFiles.value && !isReviewable(file)) return false
    if (kw && !file.file_name.toLowerCase().includes(kw)) return false
    return true
  })
})
const reviewFormDirty = computed(() => !submitting.value && !reviewingVisible.value && (Boolean(form.task_name.trim()) || form.file_ids.length > 0))
useUnsavedGuard(reviewFormDirty, '当前审查任务配置尚未提交，离开后已选文件与任务名将会丢失，确定离开吗？')
const isAllSelected = computed(() => reviewableFiles.value.length > 0
  && form.file_ids.length === reviewableFiles.value.length
  && reviewableFiles.value.every(file => form.file_ids.includes(file.id)))
const isIndeterminate = computed(() => form.file_ids.length > 0 && !isAllSelected.value)
const singleFileId = computed({
  get: () => form.file_ids.length === 1 ? form.file_ids[0] : undefined,
  set: (fileId: number | undefined) => { form.file_ids = fileId === undefined ? [] : [fileId] },
})

function toggleSelectAll(selected: boolean | string | number) {
  if (submitting.value || form.review_type === 'discuss') return
  if (selected && reviewableFiles.value.length > MAX_FILES) return
  form.file_ids = selected ? reviewableFiles.value.map(file => file.id) : []
}

const submitLabel = computed(() => {
  if (form.scope === 'all') return '启动全部项目审查'
  return form.review_type === 'discuss' ? '交给小菱发起圆桌' : '启动审查'
})

const selectionIssue = computed(() => {
  if (!canStartReview.value) return '当前账号无发起审查权限'
  if (loadingProjects.value) return '项目范围尚未读取完成，请稍候'
  if (projectsError.value) return '项目范围读取失败，请重试，不会使用不完整范围'
  if (form.scope === 'all') {
    if (form.review_type === 'discuss') return '圆桌讨论仅支持单文件'
    return executableProjects.value.length ? '' : '暂无可执行的活跃项目'
  }
  if (!form.project_id) return '请选择项目'
  if (!canExecuteProject(form.project_id)) return '该项目仅可查看或未确认执行权限，不能发起审查'
  if (loadingFiles.value) return '文件范围尚未读取完成，请稍候'
  if (filesError.value || filesProjectId.value !== form.project_id) return '请重新加载所选项目的完整文件范围'
  if (form.review_type === 'discuss' && (form.scope !== 'files' || form.file_ids.length !== 1)) {
    return '圆桌讨论仅支持单文件，请明确选择一个有效非空文件'
  }
  if (form.scope === 'whole' && files.value.some(file => file.size_bytes > 0 && !file.is_binary && typeof file.is_reviewable !== 'boolean')) {
    return '部分文件缺少可审查状态，无法确认完整扫描范围，请刷新或检查后端字段'
  }
  const selectedIds = form.scope === 'whole' ? reviewableFiles.value.map(file => file.id) : form.file_ids
  if (!selectedIds.length) return form.scope === 'whole' ? '该项目无有效非空文件可供审查' : '请选择有效非空文件'
  if (selectedIds.length > MAX_FILES) return `有效文件 ${selectedIds.length} 个，超过单任务上限 ${MAX_FILES}；请改为指定文件并明确选择范围，不会自动截断`
  if (new Set(selectedIds).size !== selectedIds.length
    || selectedIds.some(fileId => !reviewableFiles.value.some(file => file.id === fileId && file.project_id === form.project_id))) {
    return '所选文件不属于当前项目或没有有效内容，请重新选择'
  }
  return ''
})

const submitDisabled = computed(() => submitting.value || optionsVisible.value || Boolean(selectionIssue.value))

async function readCompletePages<Item extends { id: number }>(
  fetchPage: (page: number) => Promise<Page<Item>>,
  progress: (loaded: number, total: number) => void,
  current: () => boolean = () => !disposed,
): Promise<Item[]> {
  const items: Item[] = []
  const ids = new Set<number>()
  let expectedTotal: number | undefined
  for (let page = 1; current(); page++) {
    const data = await fetchPage(page)
    if (!current()) return []
    if (!Array.isArray(data.items) || !Number.isSafeInteger(data.total) || data.total < 0
      || (expectedTotal !== undefined && expectedTotal !== data.total)
      || (data.page !== undefined && data.page !== page)) {
      throw new Error('分页范围发生变化或响应不完整，请重新加载；未使用部分结果')
    }
    expectedTotal = data.total
    for (const item of data.items) {
      if (!Number.isSafeInteger(item.id) || ids.has(item.id)) {
        throw new Error('分页包含重复或无效记录，请重新加载；未使用部分结果')
      }
      ids.add(item.id)
      items.push(item)
    }
    if (items.length > expectedTotal || (!data.items.length && items.length < expectedTotal)) {
      throw new Error('分页提前结束或总数不一致，请重新加载；未使用部分结果')
    }
    progress(items.length, expectedTotal)
    if (items.length === expectedTotal) return items
  }
  return []
}

function requestedProjectId(): number | null {
  const routerQuery = (router as unknown as { currentRoute?: { value?: { query?: Record<string, unknown> } } })?.currentRoute?.value?.query?.projectId
  const raw = typeof routerQuery === 'string'
    ? routerQuery
    : (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('projectId') : null)
  if (!raw || !/^\d+$/.test(raw.trim())) return null
  const num = Number(raw.trim())
  return Number.isSafeInteger(num) && num > 0 ? num : null
}

async function loadProjects() {
  if (submitting.value) return
  const request = ++projectsRequest
  const accountCurrent = captureAccount()
  const current = () => accountCurrent() && request === projectsRequest
  if (!current() || !userStore.hasPermission('project:view')) return
  loadingProjects.value = true
  projectsError.value = ''
  projects.value = []
  projectsProgress.value = '等待读取项目总数'
  try {
    const items = await readCompletePages(
      page => getProjects({ page, page_size: 100, status: 'active' }),
      (loaded, total) => { projectsProgress.value = `已读取 ${loaded} / ${total} 个项目` },
      current,
    )
    if (current()) {
      projects.value = items.filter(project => project.status === 'active')
      const targetId = requestedProjectId()
      if (targetId && !form.project_id && canExecuteProject(targetId)) {
        if (form.scope === 'all') form.scope = 'whole'
        form.project_id = targetId
        void onProjectChange(targetId)
      }
    }
  } catch (error) {
    if (current()) projectsError.value = errorMessage(error, '项目范围读取失败，请重试')
  } finally {
    if (current()) loadingProjects.value = false
  }
}

async function onProjectChange(projectId: number | null) {
  if (submitting.value) return
  const request = ++filesRequest
  const accountCurrent = captureAccount()
  const current = () => accountCurrent() && request === filesRequest && form.project_id === projectId && Boolean(projectId && canExecuteProject(projectId))
  form.file_ids = []
  files.value = []
  filesProjectId.value = null
  filesError.value = ''
  submissionError.value = ''
  loadingFiles.value = false
  if (!projectId || !current()) return
  loadingFiles.value = true
  filesProgress.value = '等待读取文件总数'
  try {
    const items = await readCompletePages(
      page => getCodeFiles({ project_id: projectId, page, page_size: 500, exclude_binary: true }),
      (loaded, total) => { filesProgress.value = `已读取 ${loaded} / ${total} 个文本文件` },
      current,
    )
    if (!current()) return
    if (items.some(file => file.project_id !== projectId)) throw new Error('文件与所选项目不匹配，请重新加载')
    files.value = items
    filesProjectId.value = projectId
  } catch (error) {
    if (current()) filesError.value = errorMessage(error, '文件范围读取失败，请重试')
  } finally {
    if (current()) loadingFiles.value = false
  }
}

async function submitSingleProject(): Promise<void> {
  const current = captureSubmission()
  if (selectionIssue.value) throw new Error(selectionIssue.value)
  const fileIds = form.scope === 'whole' ? reviewableFiles.value.map(file => file.id) : [...form.file_ids]
  submissionStage.value = form.review_type === 'discuss' ? '正在交给小菱发起圆桌' : '正在提交审查任务'
  reviewingSublabel.value = `提交 ${fileIds.length} 个有效非空文件，等待服务器确认`
  reviewingVisible.value = true

  if (form.review_type === 'discuss') {
    // 4.1.20：圆桌只能经小菱编排，交给小菱派发 review_orchestrator 成员
    const project = projects.value.find(p => p.id === form.project_id)
    const file = files.value.find(f => f.id === fileIds[0])
    const prefill = `请组织多 Agent 圆桌讨论审查：项目「${project?.project_name ?? form.project_id}」(project_id=${form.project_id})，文件「${file?.file_name ?? fileIds[0]}」(file_id=${fileIds[0]})`
    if (!current() || !canStartReview.value) return
    window.dispatchEvent(new CustomEvent('prism:open-agent-chat', { detail: { prefill, autoSend: true } }))
    reviewingVisible.value = false
    ElMessage.success('已交给小菱发起圆桌，请在小菱面板查看进度')
    return
  }

  const res = await startReview({
    project_id: form.project_id!,
    file_ids: fileIds,
    review_type: form.review_type,
    task_name: form.task_name || undefined,
  })
  if (!current() || !canStartReview.value) return
  submissionStage.value = res?.status === 'pending' ? '任务已排队' : '任务已创建'
  reviewingSublabel.value = '前往任务详情查看后台实际执行状态'
  await router.push(res?.task_id ? `/reviews/${res.task_id}` : '/reviews')
}

interface BatchResult {
  project: ProjectOut
  status: 'pending' | 'loading' | 'submitting' | 'created' | 'skipped' | 'failed'
  message: string
  taskId?: number
  retryable: boolean
}

const batchResults = ref<BatchResult[]>([])
const batchProcessing = ref(false)
const batchCreated = computed(() => batchResults.value.filter(result => result.status === 'created').length)
const batchFailed = computed(() => batchResults.value.filter(result => result.status === 'failed').length)
const batchSkipped = computed(() => batchResults.value.filter(result => result.status === 'skipped').length)
const batchCompleted = computed(() => batchCreated.value + batchFailed.value + batchSkipped.value)
const batchStatusLabel: Record<BatchResult['status'], string> = {
  pending: '待处理', loading: '读取完整范围', submitting: '等待创建确认',
  created: '任务已创建', skipped: '已跳过', failed: '失败',
}
let batchInput = { review_type: 'standard', task_name: '' }

async function processBatch(results: BatchResult[], accountCurrent: () => boolean): Promise<void> {
  for (const result of results) {
    const current = () => accountCurrent() && canExecuteProject(result.project.id)
    if (!current()) break
    result.status = 'loading'
    result.retryable = false
    result.message = '等待读取文件总数'
    submissionStage.value = '正在读取完整项目范围'
    reviewingSublabel.value = result.project.project_name
    let creating = false
    try {
      const items = await readCompletePages(
        page => getCodeFiles({ project_id: result.project.id, page, page_size: 500, exclude_binary: true }),
        (loaded, total) => { result.message = `已读取 ${loaded} / ${total} 个文本文件` },
        current,
      )
      if (!current()) break
      if (items.some(file => file.project_id !== result.project.id)) throw new Error('文件与项目不匹配，未创建任务')
      if (items.some(file => file.size_bytes > 0 && !file.is_binary && typeof file.is_reviewable !== 'boolean')) {
        throw new Error('部分文件缺少可审查状态，未创建任务')
      }
      const validFiles = items.filter(isReviewable)
      const excluded = items.filter(file => !isReviewable(file))
      const coverage = `有效 ${validFiles.length} / ${items.length} 个文本文件` + (excluded.length
        ? `；排除 ${excluded.length} 个：${excluded.map(file => `${file.file_name}（${fileExclusionReason(file)}）`).join('、')}` : '')
      if (!validFiles.length) {
        result.status = 'skipped'
        result.message = `无有效非空文件；${coverage}`
        continue
      }
      if (validFiles.length > MAX_FILES) {
        result.status = 'failed'
        result.message = `${coverage}；超过单任务上限 ${MAX_FILES}，未创建任务；请明确选择文件范围`
        continue
      }
      result.status = 'submitting'
      result.message = coverage
      submissionStage.value = '正在提交审查任务'
      creating = true
      const response = await startReview({
        project_id: result.project.id,
        file_ids: validFiles.map(file => file.id),
        review_type: batchInput.review_type,
        task_name: batchInput.task_name || undefined,
      })
      if (!current()) break
      result.status = 'created'
      result.taskId = response?.task_id
      result.message = `${coverage}；${response?.status === 'pending' ? '已排队' : '已创建，请查看任务状态'}`
    } catch (error) {
      if (!current()) break
      result.status = 'failed'
      result.retryable = !creating
      result.message = `${result.message}；${errorMessage(error, creating ? '创建请求失败' : '文件范围读取失败')}`
        + (creating ? '；请先在任务列表核对创建结果，再决定是否重新提交，避免重复任务' : '；未创建任务，可重试读取')
    }
  }
  if (accountCurrent()) submissionStage.value = '批量提交处理结束'
}

async function submitAllProjects(): Promise<void> {
  const current = captureSubmission()
  const selectedProjects = executableProjects.value.map(project => ({ ...project }))
  const ok = await confirmDanger({
    target: `为全部 ${selectedProjects.length} 个项目各创建一个审查任务`,
    consequence: '将串行校验完整范围并创建任务，消耗 AI 审查额度。空白文件排除并列明，超限不截断，失败保留原因。',
    confirmText: '确认批量创建',
  })
  if (!ok || !current() || !canStartReview.value) return
  batchInput = { review_type: form.review_type, task_name: form.task_name }
  batchResults.value = selectedProjects.map(project => ({ project, status: 'pending', message: '等待校验文件范围', retryable: false }))
  batchProcessing.value = true
  try {
    await processBatch(batchResults.value, current)
  } finally {
    if (current()) batchProcessing.value = false
  }
  if (!current()) return
  const summary = `成功 ${batchCreated.value}，失败 ${batchFailed.value}，跳过 ${batchSkipped.value}；详情保留在本页`
  if (batchFailed.value) ElMessage.warning(summary)
  else if (batchCreated.value) ElMessage.success(summary)
  else ElMessage.info(summary)
}

async function retryBatchFailures() {
  if (submitting.value || !canStartReview.value) return
  const current = captureSubmission()
  const retryable = batchResults.value.filter(result => result.retryable && canExecuteProject(result.project.id))
  if (!retryable.length) return
  submitting.value = true
  try {
    const ok = await confirmDanger({
      target: `重新读取 ${retryable.length} 个失败项目的完整文件范围并尝试创建任务`,
      consequence: '只重试未发出创建请求的项目；已创建及提交结果未确认的项目不会重复提交。',
      confirmText: '确认重试',
    })
    if (!ok || !current() || !canStartReview.value) return
    for (const result of retryable) result.status = 'pending'
    batchProcessing.value = true
    await processBatch(retryable, current)
  } finally {
    if (current()) {
      batchProcessing.value = false
      submitting.value = false
    }
  }
}

async function onSubmit() {
  if (submitting.value || optionsVisible.value) return
  if (selectionIssue.value) {
    ElMessage.warning(selectionIssue.value)
    return
  }
  submitting.value = true
  const current = captureSubmission()
  submissionError.value = ''
  try {
    if (formRef.value && !await formRef.value.validate().catch(() => false)) return
    if (!current()) return
    if (selectionIssue.value) throw new Error(selectionIssue.value)
    if (form.scope === 'all') {
      await submitAllProjects()
    } else {
      await submitSingleProject()
    }
  } catch (error) {
    if (!current()) return
    submissionError.value = `${errorMessage(error, '提交失败')}；输入已保留。请先核对任务列表或圆桌会话，再重试，避免重复提交。`
  } finally {
    if (current()) {
      reviewingVisible.value = false
      submitting.value = false
    }
  }
}

function onReset() {
  if (submitting.value) return
  optionsVisible.value = false
  filesRequest++
  files.value = []
  filesProjectId.value = null
  loadingFiles.value = false
  filesError.value = ''
  submissionError.value = ''
  batchResults.value = []
  form.task_name = ''
  form.scope = 'whole'
  form.project_id = null
  form.file_ids = []
  form.review_type = 'standard'
  fileKeyword.value = ''
  hideExcludedFiles.value = false
}

onMounted(() => {
  loadReviewPrefs()
  loadProjects()
})

watch(() => [userStore.token, userStore.profile?.id], () => {
  accountGeneration++
  submitting.value = false
  reviewingVisible.value = false
  batchProcessing.value = false
  projectsRequest++
  projects.value = []
  loadingProjects.value = false
  projectsError.value = ''
  onReset()
  if (userStore.profile && !(typeof window !== 'undefined' && window.__prismLogoutInProgress)) {
    void loadProjects()
  }
}, { flush: 'sync' })

onBeforeUnmount(() => {
  disposed = true
  filesRequest++
  projectsRequest++
})
</script>

<style scoped lang="scss">
.review-start-page { min-width: 0; .page-header { margin-bottom: 20px; h2 { margin: 0; font-size: 20px; font-weight: 600; } } }
.form-card { max-width: 800px; min-width: 0; }
.form-card :deep(.el-form-item__content) { min-width: 0; }
.review-options-summary { display: flex; align-items: center; flex-wrap: wrap; gap: 10px 12px; width: 100%; justify-content: space-between; }
.inline-review-config { display: grid; gap: 10px; width: 100%; }
.inline-scope-switch { display: inline-flex; padding: 3px; border-radius: 999px; background: var(--el-fill-color-light); border: 1px solid var(--el-border-color-lighter); }
.inline-scope-btn { border: 0; background: transparent; padding: 5px 14px; border-radius: 999px; font-size: 12.5px; color: var(--el-text-color-regular); cursor: pointer; transition: all .15s ease; }
.inline-scope-btn.active { background: #fff; color: var(--el-color-primary); font-weight: 600; box-shadow: 0 1px 3px rgba(15, 23, 42, .08); }
.inline-scope-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.inline-preset-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; width: 100%; }
.inline-preset-card { display: grid; gap: 2px; text-align: left; padding: 9px 11px; border-radius: 9px; border: 1px solid var(--el-border-color-light); background: #fff; cursor: pointer; transition: border-color .15s ease, background-color .15s ease; strong { font-size: 13px; font-weight: 600; color: var(--el-text-color-primary); } small { font-size: 11.5px; color: var(--el-text-color-secondary); line-height: 1.35; } }
.inline-preset-card:hover:not(:disabled) { border-color: var(--el-color-primary-light-5); }
.inline-preset-card.active { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.inline-preset-card:disabled { opacity: 0.45; cursor: not-allowed; }
.file-filter-controls { display: inline-flex; align-items: center; gap: 10px; margin-left: auto; flex-wrap: wrap; }
.file-search-input { width: 170px; }
.review-options-group + .review-options-group { margin-top: 18px; }
.review-options-group h3 { margin: 0 0 10px; font-size: 14px; }
.scope-hint { font-size: 12px; color: var(--el-text-color-secondary); margin-top: 6px; line-height: 1.5; }
.all-projects-summary, .whole-summary { font-size: 13px; color: var(--el-text-color-primary); b { color: var(--el-color-primary); font-weight: 600; } }
.file-list { box-sizing: border-box; max-height: 300px; overflow-y: auto; border: 1px solid var(--el-border-color-lighter); border-radius: 0 0 4px 4px; padding: 8px 12px; width: 100%; min-width: 0; }
.file-toolbar { box-sizing: border-box; display: flex; align-items: center; flex-wrap: wrap; gap: 8px 12px; width: 100%; min-width: 0; padding: 10px 14px; background: var(--el-fill-color-light); border: 1px solid var(--el-border-color-lighter); border-bottom: none; border-radius: 4px 4px 0 0; .select-all-checkbox { margin-right: 0; } .file-count-text { min-width: 0; font-size: 12px; color: var(--el-text-color-secondary); overflow-wrap: anywhere; } }
.file-item { min-width: 0; padding: 6px 0; overflow-wrap: anywhere; .file-name { font-weight: 500; margin-right: 8px; } .file-lang { margin-right: 8px; } .file-size { font-size: 12px; color: var(--el-text-color-secondary); } }
.file-item :deep(.el-checkbox), .file-item :deep(.el-radio) { display: flex; height: auto; min-width: 0; align-items: flex-start; white-space: normal; }
.file-item :deep(.el-checkbox__label), .file-item :deep(.el-radio__label) { min-width: 0; line-height: 1.5; white-space: normal; overflow-wrap: anywhere; }
.form-card :deep(.el-checkbox-group) { width: 100%; min-width: 0; }
.review-type-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; width: 100%; min-width: 0; }
.review-type-options :deep(.el-radio) { box-sizing: border-box; display: flex; align-items: flex-start; width: 100%; height: auto; min-height: 76px; margin: 0; padding: 10px 12px; border: 1px solid var(--el-border-color-light); border-radius: 9px; white-space: normal; }
.review-type-options :deep(.el-radio.is-checked) { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.review-type-options :deep(.el-radio__input) { margin-top: 3px; }
.review-type-options :deep(.el-radio__label) { display: block; min-width: 0; padding-left: 8px; line-height: 1.45; white-space: normal; }
.review-mode { display: grid; gap: 4px; min-width: 0; }
.review-mode-title { display: inline-flex; align-items: center; gap: 5px; color: var(--el-text-color-primary); font-weight: 600; }
.review-mode-desc { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.4; overflow-wrap: anywhere; }
.form-hint { color: var(--el-text-color-secondary); font-size: 13px; }
.reviewing-header { display: flex; align-items: center; gap: 8px; font-size: 16px; font-weight: 600; .reviewing-icon { font-size: 18px; } }
.reviewing-hint { text-align: center; font-size: 13px; color: var(--el-text-color-secondary); margin-top: 8px; }
.batch-results { margin-top: 16px; ul { max-height: 360px; overflow-y: auto; padding-left: 20px; overflow-wrap: anywhere; } li { margin: 8px 0; } }

@media (max-width: 768px) {
  .form-card { max-width: 100%; }
  .form-card :deep(.el-form-item) { flex-direction: column; align-items: stretch; }
  .form-card :deep(.el-form-item__label) { width: auto !important; height: auto; margin-bottom: 6px; justify-content: flex-start; line-height: 1.5; }
  .form-card :deep(.el-form-item__content) { width: 100%; margin-left: 0 !important; }
  .review-scope-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); width: 100%; }
  .review-scope-options :deep(.el-radio-button) { min-width: 0; }
  .review-scope-options :deep(.el-radio-button__inner) { box-sizing: border-box; width: 100%; padding: 8px 4px; font-size: 12px; }
  .review-type-options { grid-template-columns: 1fr; }
}

@media (max-width: 480px) {
  .form-card :deep(.el-card__body) { padding: 16px; }
}
</style>
