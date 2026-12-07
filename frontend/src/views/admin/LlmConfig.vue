<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { useAgentPageRefresh } from '@/composables/useAgentPageRefresh'
import { useAgentChatScope } from '@/composables/useAgentChatScope'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { useUserStore } from '@/stores/user'
import { getToken } from '@/utils/token'
import { Check, Connection, Download, Refresh } from '@element-plus/icons-vue'

import {
  fetchLlmModels,
  getModelRegistry,
  getLlmConfig,
  saveModelAssignments,
  saveModelRegistry,
  syncModelRegistry,
  testLlmConfig,
  updateLlmConfig,
  type LlmConfig,
  type LlmDraft,
  type ModelRegistryItem,
  type ModelRegistryView,
} from '@/api/llmConfig'
import { ElMessage } from 'element-plus/es/components/message/index'

type AlertType = 'success' | 'warning' | 'error' | 'info'

const PROVIDER_PRESETS: Record<string, { base_url: string; model: string }> = {
  deepseek: { base_url: 'https://api.deepseek.com', model: 'deepseek-flash' },
  openai: { base_url: 'https://api.openai.com/v1', model: 'gpt-4o' },
  custom: { base_url: '', model: '' },
}

const cfg = ref<LlmConfig | null>(null)
const loading = ref(false)
const saving = ref(false)
const testing = ref(false)
const fetchingModels = ref(false)
const restoring = ref(false)
const restoreDialogVisible = ref(false)
const restoreError = ref('')
const endpointConflict = ref(false)
const accessDenied = ref(false)
let scopeRevision = 0

const userStore = useUserStore()
const canManage = computed(() => {
  const profile = userStore.profile
  return profile?.status === 1 && profile.username === 'admin' && profile.role === 'super_admin'
    && userStore.roles.includes('super_admin')
})
const accountScope = useAgentChatScope(
  () => userStore.profile?.id,
  () => userStore.token,
  () => canManage.value ? 'llm' : '',
)

function captureScope() {
  const token = getToken()
  if (!token || token !== userStore.token || !canManage.value || accessDenied.value) return
  const isSameScope = accountScope.capture()
  const revision = scopeRevision
  return {
    options: { authTokenSnapshot: token, silentErrorToast: true },
    isCurrent: () => isSameScope() && revision === scopeRevision && getToken() === token,
  }
}

function rejectOutOfScope(error: unknown): boolean {
  const rejected = error as { code?: number; response?: { status?: number } } | null
  const code = Number(rejected?.code)
  if (rejected?.response?.status !== 403 && code !== 403 && !(code >= 40300 && code < 40400)) return false
  accessDenied.value = true
  resetScope()
  return true
}
const loadError = ref('')
const modelOptions = ref<string[]>([])
const operation = ref<{
  type: AlertType
  title: string
  description: string
} | null>(null)

const defaultForm = {
  provider: 'deepseek',
  base_url: 'https://api.deepseek.com',
  api_key: '',
  model: 'deepseek-flash',
  timeout_seconds: 60,
  max_retries: 2,
  temperature: 0.2,
  active: false,
}
const form = reactive({ ...defaultForm })
const configUpdating = computed(() => saving.value || testing.value || fetchingModels.value || restoring.value)
const configBusy = computed(() => loading.value || configUpdating.value || registrySyncing.value)
type ConfigForm = typeof defaultForm
const connectionFields = ['provider', 'base_url', 'api_key', 'model'] as const
const runtimeFields = ['timeout_seconds', 'max_retries', 'temperature'] as const
let savedForm: ConfigForm | undefined

const statusLabel = computed(() => {
  if (cfg.value?.source === 'global') return `已启用全局配置 · ${cfg.value.model}`
  if (cfg.value?.is_set) return `已配置 · 系统默认 · ${cfg.value.model}`
  return '系统默认配置未就绪'
})

const statusType = computed<AlertType>(() => (
  cfg.value?.is_set ? 'success' : 'warning'
))

const canRestoreDefault = computed(() => (
  cfg.value?.source === 'global'
  || ['credential_unavailable', 'inactive', 'incomplete_config', 'invalid_config']
    .includes(cfg.value?.fallback_reason || '')
))

const fallbackLabel = computed(() => {
  switch (cfg.value?.fallback_reason) {
    case 'credential_unavailable': return '已保存配置的凭据不可用，运行时已回退系统默认'
    case 'inactive': return '全局覆盖已停用，当前使用系统默认配置'
    case 'incomplete_config': return '已保存配置不完整，运行时已回退系统默认'
    case 'invalid_config': return '历史配置无法解析，运行时已回退系统默认'
    default: return ''
  }
})

function errorText(error: unknown, fallback: string): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const message = String((error as { message?: unknown }).message || '').trim()
    if (message) return message
  }
  return fallback
}

function endpointIdentity(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  try {
    const parsed = new URL(trimmed)
    parsed.pathname = parsed.pathname.replace(
      /\/(?:chat\/completions|models|responses)\/?$/i,
      '',
    ) || '/'
    parsed.hash = ''
    return parsed.toString().replace(/\/+$/, '')
  } catch {
    return trimmed
  }
}

function applyConfig(value: LlmConfig, preserveDraft = false): void {
  const previous = savedForm
  const saved: ConfigForm = {
    provider: value.provider || 'deepseek',
    base_url: value.base_url || PROVIDER_PRESETS.deepseek.base_url,
    api_key: '',
    model: value.model || PROVIDER_PRESETS.deepseek.model,
    timeout_seconds: value.timeout_seconds,
    max_retries: value.max_retries,
    temperature: value.temperature,
    active: value.source === 'global',
  }
  cfg.value = value
  savedForm = saved
  if (!previous || !preserveDraft) {
    Object.assign(form, saved)
    endpointConflict.value = false
    modelOptions.value = [saved.model]
    return
  }

  // 端点、模型与凭据草稿作为一组保留。
  const localConnection = connectionFields.some(field => form[field] !== previous[field])
  const savedEndpointChanged = saved.provider !== previous.provider || saved.base_url !== previous.base_url
  if (!localConnection) {
    applySavedConnection()
  } else if (savedEndpointChanged) {
    endpointConflict.value = form.provider !== saved.provider || form.base_url !== saved.base_url
  } else if (form.model === previous.model && form.api_key === '' && form.provider === saved.provider && form.base_url === saved.base_url) {
    form.model = saved.model
    modelOptions.value = Array.from(new Set([saved.model, ...modelOptions.value]))
  }
  if (form.active === previous.active) form.active = saved.active
  for (const field of runtimeFields) {
    if (form[field] === previous[field]) form[field] = saved[field]
  }
}

function applySavedConnection(): void {
  if (!savedForm || !captureScope()) return
  for (const field of connectionFields) form[field] = savedForm[field]
  modelOptions.value = [savedForm.model]
  endpointConflict.value = false
}

function keepDraftConnection(): void {
  if (captureScope()) endpointConflict.value = false
}

async function load(): Promise<void> {
  const scope = captureScope()
  if (!scope || configBusy.value || restoreDialogVisible.value) return
  loading.value = true
  try {
    const config = await getLlmConfig({ ...scope.options, timeout: 15_000 })
    if (!scope.isCurrent()) return
    applyConfig(config, true)
    loadError.value = ''
  } catch (error) {
    if (scope.isCurrent() && !rejectOutOfScope(error)) {
      loadError.value = errorText(error, '配置加载失败，请重试')
    }
  } finally {
    if (scope.isCurrent()) loading.value = false
  }
}

function captureConfigAction() {
  if (!cfg.value || configBusy.value || restoreDialogVisible.value || endpointConflict.value) return
  return captureScope()
}

function draftPayload(): LlmDraft {
  return {
    provider: form.provider,
    base_url: form.base_url.trim(),
    model: form.model.trim(),
    api_key: form.api_key.trim() || undefined,
    timeout_seconds: form.timeout_seconds,
    max_retries: form.max_retries,
    temperature: form.temperature,
  }
}

function validateBaseAndModel(requireModel = true): boolean {
  if (!form.base_url.trim()) {
    ElMessage.warning('请填写 Base URL')
    return false
  }
  if (requireModel && !form.model.trim()) {
    ElMessage.warning('请选择或填写当前模型')
    return false
  }
  return true
}

async function pullModels(): Promise<void> {
  const scope = captureConfigAction()
  if (!scope || !validateBaseAndModel(false)) return
  fetchingModels.value = true
  operation.value = null
  try {
    const result = await fetchLlmModels(draftPayload(), scope.options)
    if (!scope.isCurrent()) return
    modelOptions.value = Array.from(new Set([
      ...result.models,
      form.model.trim(),
    ].filter(Boolean)))
    if (result.selected_model) form.model = result.selected_model
    operation.value = {
      type: result.success ? (result.fallback ? 'warning' : 'success') : 'error',
      title: result.message,
      description: result.next_action || `耗时 ${result.duration_ms}ms，尝试 ${result.attempts} 次`,
    }
  } catch (error) {
    if (!scope.isCurrent() || rejectOutOfScope(error)) return
    operation.value = {
      type: 'error',
      title: errorText(error, '模型列表拉取失败'),
      description: '已保留当前模型和全部输入，可以修改配置后重试或继续手工填写模型。',
    }
  } finally {
    if (scope.isCurrent()) fetchingModels.value = false
  }
}

async function test(): Promise<void> {
  const scope = captureConfigAction()
  if (!scope || !validateBaseAndModel()) return
  testing.value = true
  operation.value = null
  try {
    const result = await testLlmConfig(draftPayload(), scope.options)
    if (!scope.isCurrent()) return
    operation.value = {
      type: result.success ? 'success' : 'error',
      title: result.message,
      description: result.success
        ? `模型 ${result.model || form.model} · ${result.duration_ms}ms · ${result.attempts} 次尝试`
        : result.next_action || '请修改配置后重试。',
    }
  } catch (error) {
    if (!scope.isCurrent() || rejectOutOfScope(error)) return
    operation.value = {
      type: 'error',
      title: errorText(error, '连接测试失败'),
      description: '输入未丢失，可以检查配置后再次测试。',
    }
  } finally {
    if (scope.isCurrent()) testing.value = false
  }
}

function canReuseStoredKey(): boolean {
  // 系统默认 DeepSeek 端点的凭据由服务端环境安全持有；管理员只切换
  // 同一端点的模型时可以复用该凭据，避免要求把密钥再次粘贴到页面。
  if (!cfg.value?.is_set || !['global', 'default'].includes(cfg.value.source)) return false
  return endpointIdentity(form.base_url) === endpointIdentity(cfg.value.base_url)
}

async function save(): Promise<void> {
  const scope = captureConfigAction()
  if (!scope || !validateBaseAndModel()) return
  if (form.active && !form.api_key.trim() && !canReuseStoredKey()) {
    ElMessage.warning('启用新的全局端点前，请填写该端点的 API Key')
    return
  }
  saving.value = true
  operation.value = null
  try {
    const payload = { ...draftPayload(), active: form.active }
    const saved = await updateLlmConfig(payload, scope.options)
    if (!scope.isCurrent()) return
    applyConfig(saved)
    loadError.value = ''
    operation.value = {
      type: saved.source === 'global' ? 'success' : 'info',
      title: saved.source === 'global' ? '配置已保存并全局生效' : '配置已保存，继续使用系统默认',
      description: 'API Key 已安全处理，不会在页面回显。',
    }
    ElMessage.success('配置保存成功')
  } catch (error) {
    if (!scope.isCurrent() || rejectOutOfScope(error)) return
    operation.value = {
      type: 'error',
      title: errorText(error, '配置保存失败'),
      description: '表单内容已保留，数据库未确认提交，可以修正后重试。',
    }
  } finally {
    if (scope.isCurrent()) saving.value = false
  }
}

function openRestoreDefault(): void {
  if (!captureScope() || configBusy.value || !canRestoreDefault.value) return
  restoreError.value = ''
  restoreDialogVisible.value = true
}

async function restoreDefault(): Promise<void> {
  const scope = captureScope()
  if (!scope || !restoreDialogVisible.value || configBusy.value || !canRestoreDefault.value) return
  restoring.value = true
  restoreError.value = ''
  operation.value = null
  try {
    const saved = await updateLlmConfig({ active: false, api_key: '' }, scope.options)
    if (!scope.isCurrent()) return
    applyConfig(saved)
    loadError.value = ''
    restoreDialogVisible.value = false
    operation.value = { type: 'info', title: '已恢复系统默认配置', description: '原全局 API Key 已清除。' }
  } catch (error) {
    if (scope.isCurrent() && !rejectOutOfScope(error)) {
      restoreError.value = errorText(error, '恢复默认失败，当前配置未确认变更')
    }
  } finally {
    if (scope.isCurrent()) restoring.value = false
  }
}

/* ── 模型注册表与角色分配 ── */
const registry = ref<ModelRegistryItem[]>([])
const roleLabels = ref<Record<string, string>>({})
const assignments = ref<Record<string, string>>({})
let savedRegistry: ModelRegistryItem[] = []
let savedAssignments: Record<string, string> = {}
const registryLoading = ref(false)
const registryReady = ref(false)
const registryReadError = ref('')
const registryError = ref('')
const registryWarnings = ref<string[]>([])
const primaryRoleLabels = computed(() => Object.fromEntries(Object.entries(roleLabels.value).filter(([role]) => !role.startsWith('agent:'))))
const childRoleLabels = computed(() => Object.fromEntries(Object.entries(roleLabels.value).filter(([role]) => role.startsWith('agent:'))))
const childOverrideCount = computed(() => Object.keys(childRoleLabels.value).filter((role) => assignments.value[role]).length)
const registrySyncing = ref(false)
const registrySaving = ref(false)
const newModelId = ref('')
const registryUpdating = computed(() => registrySyncing.value || registrySaving.value)
const registryBusy = computed(() => registryLoading.value || registryUpdating.value)

// 注册表保存是整表替换。回读保留本地增删和能力修改，同时接纳服务端新增。
function applyModels(models: ModelRegistryItem[], preserveDraft: boolean): void {
  if (preserveDraft) {
    const savedById = new Map(savedRegistry.map(model => [model.id, model]))
    const draftById = new Map(registry.value.map(model => [model.id, model]))
    const changed = (model: ModelRegistryItem) => savedById.get(model.id)?.vision !== model.vision
    const currentIds = new Set(models.map(model => model.id))
    registry.value = [
      ...models.filter(model => !savedById.has(model.id) || draftById.has(model.id)).map(model => {
        const draft = draftById.get(model.id)
        return { ...model, vision: draft && changed(draft) ? draft.vision : model.vision }
      }),
      ...registry.value.filter(model => !currentIds.has(model.id) && changed(model)),
    ]
  } else {
    registry.value = models.map(model => ({ ...model }))
  }
  savedRegistry = models.map(model => ({ ...model }))
}

function applyRegistry(view: ModelRegistryView, savedArea?: 'models' | 'assignments'): void {
  applyModels(view.models, registryReady.value && savedArea !== 'models')
  const entries = Object.keys(view.roles).map(role => [role, view.assignments[role] ?? ''] as const)
  assignments.value = Object.fromEntries(entries.map(([role, model]) => [
    role,
    registryReady.value && savedArea !== 'assignments' && Object.prototype.hasOwnProperty.call(assignments.value, role)
      && assignments.value[role] !== savedAssignments[role]
      ? assignments.value[role] : model,
  ]))
  savedAssignments = Object.fromEntries(entries)
  roleLabels.value = view.roles
  registryWarnings.value = view.warnings ?? []
  registryReady.value = true
}

async function loadRegistry(): Promise<void> {
  const scope = captureScope()
  if (!scope || registryBusy.value) return
  registryLoading.value = true
  try {
    const view = await getModelRegistry({ ...scope.options, timeout: 15_000 })
    if (!scope.isCurrent()) return
    applyRegistry(view)
    registryReadError.value = ''
  } catch (error) {
    if (scope.isCurrent() && !rejectOutOfScope(error)) {
      registryReadError.value = errorText(error, '模型注册表加载失败，请重试')
    }
  } finally {
    if (scope.isCurrent()) registryLoading.value = false
  }
}

function captureRegistryAction() {
  if (!registryReady.value || registryBusy.value || registryReadError.value) return
  return captureScope()
}

async function syncRegistry(): Promise<void> {
  const scope = captureRegistryAction()
  if (!scope || !captureConfigAction()) return
  registrySyncing.value = true
  registryError.value = ''
  try {
    const result = await syncModelRegistry(draftPayload(), scope.options)
    if (!scope.isCurrent()) return
    if (result.success) applyModels(result.models, true)
    else registryError.value = result.message
    ElMessage[result.success ? 'success' : 'warning'](result.message)
  } catch (error) {
    if (scope.isCurrent() && !rejectOutOfScope(error)) {
      registryError.value = errorText(error, '模型注册表同步失败，当前编辑已保留')
    }
  } finally {
    if (scope.isCurrent()) registrySyncing.value = false
  }
}

function canEditRegistry(): boolean {
  return registryReady.value && !registryUpdating.value && Boolean(captureScope())
}

function removeRegistryRow(id?: string): void {
  if (!id || !canEditRegistry()) return
  registry.value = registry.value.filter((item) => item.id !== id)
}

function addManualModel(): void {
  const id = newModelId.value.trim()
  if (!id || !canEditRegistry()) return
  if (registry.value.some((item) => item.id === id)) {
    ElMessage.warning('该模型已在注册表中')
    return
  }
  registry.value = [...registry.value, {
    id, label: id, source: 'manual', added_at: '',
    vision: ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'].includes(id.toLowerCase()),
  }]
  newModelId.value = ''
}

async function persistRegistry(): Promise<void> {
  const scope = captureRegistryAction()
  if (!scope) return
  registrySaving.value = true
  registryError.value = ''
  try {
    const view = await saveModelRegistry(
      registry.value.map((item) => ({ id: item.id, label: item.label, vision: item.vision })),
      scope.options,
    )
    if (!scope.isCurrent()) return
    applyRegistry(view, 'models')
    ElMessage.success('注册表已保存')
  } catch (error) {
    if (scope.isCurrent() && !rejectOutOfScope(error)) {
      registryError.value = errorText(error, '注册表保存失败，编辑内容已保留')
    }
  } finally {
    if (scope.isCurrent()) registrySaving.value = false
  }
}

async function persistAssignments(): Promise<void> {
  const scope = captureRegistryAction()
  if (!scope) return
  registrySaving.value = true
  registryError.value = ''
  try {
    const view = await saveModelAssignments({ ...assignments.value }, scope.options)
    if (!scope.isCurrent()) return
    applyRegistry(view, 'assignments')
    ElMessage.success('模型分配已更新')
  } catch (error) {
    if (scope.isCurrent() && !rejectOutOfScope(error)) {
      registryError.value = errorText(error, '模型分配保存失败，编辑内容已保留')
    }
  } finally {
    if (scope.isCurrent()) registrySaving.value = false
  }
}

function resetScope(): void {
  scopeRevision += 1
  cfg.value = null
  Object.assign(form, defaultForm)
  savedForm = undefined
  endpointConflict.value = false
  loadError.value = ''
  modelOptions.value = []
  operation.value = null
  loading.value = false
  saving.value = false
  testing.value = false
  fetchingModels.value = false
  restoring.value = false
  restoreDialogVisible.value = false
  restoreError.value = ''
  registry.value = []
  assignments.value = {}
  roleLabels.value = {}
  savedRegistry = []
  savedAssignments = {}
  registryLoading.value = false
  registryReady.value = false
  registryReadError.value = ''
  registryError.value = ''
  registryWarnings.value = []
  registrySyncing.value = false
  registrySaving.value = false
  newModelId.value = ''
}

function changeProvider(provider: string): void {
  const previous = PROVIDER_PRESETS[form.provider]
  const next = PROVIDER_PRESETS[provider]
  form.provider = provider
  if (!next) return
  if (!form.base_url || (previous && form.base_url === previous.base_url)) {
    form.base_url = next.base_url
  }
  if (!form.model || (previous && form.model === previous.model)) {
    form.model = next.model
  }
}

function loadWorkspace(): Promise<void[]> {
  return Promise.all([load(), loadRegistry()])
}

watch([() => userStore.profile?.id, () => userStore.token, canManage], () => {
  accessDenied.value = false
  resetScope()
  const revision = scopeRevision
  void nextTick().then(() => {
    if (revision === scopeRevision && userStore.profile && canManage.value && !(typeof window !== 'undefined' && window.__prismLogoutInProgress)) {
      return loadWorkspace()
    }
  })
}, { flush: 'sync' })

onMounted(loadWorkspace)
useAgentPageRefresh({
  pages: ['/admin/platform'],
  refresh: loadWorkspace,
  canRefresh: () => !configBusy.value && !registryBusy.value && !restoreDialogVisible.value,
})
</script>

<template>
  <div v-if="canManage && !accessDenied" class="llm-page">
    <section :aria-busy="loading || undefined" aria-label="模型配置">
      <header class="page-header">
        <h2>通用 AI 接口配置</h2>
        <div class="read-controls">
          <el-tag v-if="cfg" :type="statusType" effect="light" size="large">{{ statusLabel }}</el-tag>
          <el-button :icon="Refresh" :aria-disabled="configBusy || restoreDialogVisible" @click="load">重新加载</el-button>
        </div>
      </header>

      <el-alert
        v-if="loadError"
        type="error"
        :title="loadError"
        :description="cfg ? '显示上次读取结果，已保留当前编辑。' : undefined"
        show-icon
        :closable="false"
        class="page-alert"
      />
      <p v-if="loading && !cfg" class="registry-note" role="status">正在读取模型配置</p>
      <el-alert v-if="fallbackLabel" type="warning" :title="fallbackLabel" :closable="false" show-icon class="page-alert" />
      <el-alert v-if="endpointConflict" type="warning" title="服务器接口已更新，请确认保留哪组接口配置" :closable="false" show-icon class="page-alert">
        <template #default>
          <el-button size="small" @click="applySavedConnection">采用服务器接口</el-button>
          <el-button size="small" @click="keepDraftConnection">保留当前草稿</el-button>
        </template>
      </el-alert>

      <el-card v-if="cfg" shadow="never" class="config-card">
        <el-form label-position="top" class="config-form" :disabled="configUpdating || registrySyncing" @submit.prevent>
          <div class="form-grid">
            <el-form-item label="接口类型">
              <el-select :model-value="form.provider" aria-label="接口类型" @update:model-value="changeProvider">
                <el-option label="DeepSeek" value="deepseek" />
                <el-option label="OpenAI" value="openai" />
                <el-option label="OpenAI 兼容接口" value="custom" />
              </el-select>
            </el-form-item>

            <el-form-item label="应用状态">
              <el-switch
                v-model="form.active"
                active-text="启用全局覆盖"
                inactive-text="使用系统默认"
              />
            </el-form-item>

            <el-form-item label="Base URL" class="span-two" required>
              <el-input
                v-model="form.base_url"
                maxlength="512"
                placeholder="https://api.example.com/v1"
                clearable
              />
            </el-form-item>

            <el-form-item label="API Key" class="span-two">
              <el-input
                v-model="form.api_key"
                type="password"
                show-password
                maxlength="512"
                autocomplete="new-password"
                :placeholder="cfg?.source === 'global' && cfg?.is_set
                  ? `已配置 ${cfg.api_key_masked}，留空保持不变`
                  : cfg?.is_set
                    ? `系统默认已配置 ${cfg.api_key_masked}，测试时无需重复填写`
                    : '填写该端点的 API Key'"
              />
            </el-form-item>

            <el-form-item label="当前模型" class="span-two" required>
              <div class="model-control">
                <el-select
                  v-model="form.model"
                  filterable
                  allow-create
                  default-first-option
                  placeholder="拉取或手工输入模型名称"
                  aria-label="当前模型"
                >
                  <el-option
                    v-for="model in modelOptions"
                    :key="model"
                    :label="model"
                    :value="model"
                  />
                </el-select>
                <el-tooltip content="从当前接口拉取可用模型" placement="top">
                  <el-button
                    :icon="Download"
                    :loading="fetchingModels"
                    :disabled="configBusy || endpointConflict"
                    @click="pullModels"
                  >
                    拉取模型
                  </el-button>
                </el-tooltip>
              </div>
            </el-form-item>

            <el-form-item label="超时时间（秒）">
              <el-input-number
                v-model="form.timeout_seconds"
                :min="5"
                :max="600"
                :step="5"
                controls-position="right"
              />
            </el-form-item>

            <el-form-item label="最大重试次数">
              <el-input-number
                v-model="form.max_retries"
                :min="0"
                :max="5"
                :step="1"
                controls-position="right"
              />
            </el-form-item>

            <el-form-item label="温度系数">
              <el-input-number
                v-model="form.temperature"
                :min="0"
                :max="2"
                :step="0.1"
                :precision="1"
                controls-position="right"
              />
            </el-form-item>
          </div>

          <el-alert
            v-if="operation"
            :type="operation.type"
            :title="operation.title"
            :description="operation.description"
            show-icon
            closable
            class="operation-alert"
            @close="operation = null"
          />

          <div class="actions">
            <el-button
              type="primary"
              :icon="Check"
              :loading="saving"
              :disabled="configBusy || endpointConflict"
              @click="save"
            >
              保存配置
            </el-button>
            <el-button
              :icon="Connection"
              :loading="testing"
              :disabled="configBusy || endpointConflict"
              @click="test"
            >
              测试连接
            </el-button>
            <el-button
              v-if="canRestoreDefault"
              :icon="Refresh"
              :loading="restoring"
              :disabled="configBusy"
              @click="openRestoreDefault"
            >
              恢复系统默认
            </el-button>
          </div>
        </el-form>
      </el-card>
    </section>
    <PrismOptionsDialog v-model="restoreDialogVisible" title="恢复系统默认" :busy="restoring">
      <p class="restore-note">将停用全局覆盖并清除已保存的全局 API Key。未保存的配置也会清除。</p>
      <el-alert v-if="restoreError" type="error" :title="restoreError" :closable="false" show-icon />
      <template #footer>
        <el-button :disabled="restoring" @click="restoreDialogVisible = false">取消</el-button>
        <el-button type="danger" :loading="restoring" @click="restoreDefault">恢复默认</el-button>
      </template>
    </PrismOptionsDialog>

    <el-card shadow="never" class="config-card registry-card" :aria-busy="registryBusy || undefined">
      <template #header>
        <div class="registry-head">
          <h3>模型注册表与分配</h3>
          <div class="read-controls">
            <el-button :icon="Refresh" :aria-disabled="registryBusy" @click="loadRegistry">重新加载模型注册表</el-button>
            <el-button
              v-if="registryReady"
              :icon="Download"
              :loading="registrySyncing"
              :disabled="registryBusy || !cfg || configBusy || endpointConflict || Boolean(registryReadError)"
              @click="syncRegistry"
            >从接口同步最新模型</el-button>
          </div>
        </div>
      </template>

      <el-alert
        v-if="registryReadError"
        type="error"
        :title="registryReadError"
        :description="registryReady ? '显示上次读取结果。重新加载后可保存编辑。' : undefined"
        :closable="false"
        show-icon
        class="page-alert"
      />
      <p v-if="registryLoading && !registryReady" class="registry-note" role="status">正在读取模型注册表</p>
      <template v-if="registryReady">
        <el-alert v-for="warning in registryWarnings" :key="warning" type="warning" :closable="false" :title="warning" class="page-alert" />
        <el-alert v-if="registryError" type="error" :closable="false" :title="registryError" class="page-alert" />
        <div class="registry-tools">
          <el-input
            v-model="newModelId"
            placeholder="手工登记模型名"
            aria-label="手工登记模型名"
            :disabled="registryUpdating"
            clearable
            @keydown.enter.prevent="addManualModel"
          />
          <el-button :disabled="registryUpdating" @click="addManualModel">添加</el-button>
        </div>

        <div v-if="registry.length" class="model-cards" aria-label="可用模型注册表">
          <article v-for="item in registry" :key="item.id" class="model-card">
            <div class="model-card-title"><code>{{ item.id }}</code><el-tag size="small" effect="plain">{{ item.capability_source === 'official' ? '官方能力' : item.capability_source === 'unverified' ? '能力待确认' : '管理员确认' }}</el-tag></div>
            <div class="model-card-actions">
              <el-switch v-model="item.vision" active-text="支持视觉输入" :disabled="registryUpdating" :aria-label="`${item.id} 支持视觉输入`" />
              <el-button text type="danger" :disabled="registryUpdating" @click="removeRegistryRow(item.id)">移除</el-button>
            </div>
          </article>
        </div>
        <p v-else class="registry-note">尚未登记模型</p>
        <div class="registry-actions">
          <el-button type="primary" :loading="registrySaving" :disabled="registryBusy || Boolean(registryReadError)" @click="persistRegistry">保存注册表</el-button>
        </div>

        <el-divider />

        <h4 class="assign-title">角色分配</h4>
        <div class="assign-grid">
          <div v-for="(label, role) in primaryRoleLabels" :key="role" class="assign-item">
            <span class="assign-label">{{ label }}</span>
            <el-select v-model="assignments[role]" clearable :disabled="registryUpdating" :placeholder="role === 'chat_vision' ? '使用平台默认视觉模型' : '沿用全局默认'" :aria-label="label">
              <el-option
                v-for="item in registry.filter((model) => role !== 'chat_vision' || model.vision)"
                :key="item.id"
                :label="`${item.id}${item.vision ? ' (视觉)' : ''}`"
                :value="item.id"
              />
            </el-select>
          </div>
        </div>
        <details class="child-assignments">
          <summary>逐个子 Agent 分配 · {{ childOverrideCount }} 个覆盖 / {{ Object.keys(childRoleLabels).length }} 个可配置</summary>
          <div class="assign-grid">
            <div v-for="(label, role) in childRoleLabels" :key="role" class="assign-item">
              <span class="assign-label" :title="String(role)">{{ label }}</span>
              <el-select v-model="assignments[role]" clearable :disabled="registryUpdating" :placeholder="`继承子 Agent 默认：${assignments.subagent || '全局配置'}`" :aria-label="label">
                <el-option v-for="item in registry" :key="item.id" :label="item.id" :value="item.id" />
              </el-select>
              <small class="registry-note">{{ assignments[role] ? `独立覆盖：${assignments[role]}` : '继承默认' }}</small>
            </div>
          </div>
        </details>
        <div class="registry-actions">
          <el-button type="primary" :loading="registrySaving" :disabled="registryBusy || Boolean(registryReadError)" @click="persistAssignments">保存分配</el-button>
        </div>
      </template>
    </el-card>
  </div>
  <div v-else class="llm-page">
    <el-alert type="error" title="没有管理模型配置的权限" :closable="false" show-icon />
  </div>
</template>

<style scoped lang="scss">
.llm-page {
  width: min(1120px, 100%);
  margin: 0 auto;
}

.page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  margin-bottom: 18px;

  h2 {
    margin: 0;
    font-size: 24px;
    line-height: 1.25;
    letter-spacing: 0;
  }

}

.read-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;

  :deep(.el-button + .el-button) {
    margin-left: 0;
  }

  :deep(.el-button[aria-disabled='true']) {
    color: var(--el-disabled-text-color);
    cursor: not-allowed;
  }
}

.restore-note {
  margin: 0;
  line-height: 1.65;
}

.page-alert {
  margin-bottom: 14px;
}

.config-card {
  border-radius: 8px;

  :deep(.el-card__body) {
    padding: 24px;
  }
}

.config-form {
  :deep(.el-form-item__label) {
    font-weight: 600;
  }
}

.form-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 2px 24px;
}

.span-two {
  grid-column: 1 / -1;
}

.model-control {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 10px;
  width: 100%;
}

:deep(.el-select),
:deep(.el-input-number) {
  width: 100%;
}

.operation-alert {
  margin-top: 4px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 22px;
}

.registry-card { margin-top: 18px; }
.registry-head {
  display: flex; justify-content: space-between; align-items: flex-start; gap: 16px;
  h3 { margin: 0; font-size: 16px; }
}
.registry-tools { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px; margin-bottom: 12px; }
.model-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr)); gap: 12px; }
.model-card { min-width: 0; border: 1px solid var(--el-border-color-lighter); border-radius: 12px; padding: 14px; background: var(--el-fill-color-extra-light); }
.model-card-title { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.model-card-title code { overflow-wrap: anywhere; font-size: 13px; }
.model-card-actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; }
.registry-note { font-size: 12px; line-height: 1.7; color: var(--el-text-color-secondary); margin: 0 0 14px; }
.registry-actions { display: flex; justify-content: flex-end; margin-top: 12px; }
.child-assignments { margin-top: 18px; summary { cursor: pointer; font-weight: 600; padding: 10px 0; } }
.assign-title { margin: 0 0 12px; font-size: 14px; }
.assign-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 24px; }
.assign-item { display: grid; gap: 6px; }
.assign-label { font-size: 12.5px; font-weight: 600; color: var(--el-text-color-regular); }

@media (max-width: 720px) {
  .page-header {
    align-items: stretch;
    flex-direction: column;
    gap: 12px;
  }

  .page-header :deep(.el-tag) {
    align-self: flex-start;
    max-width: 100%;
    height: auto;
    white-space: normal;
  }

  .config-card :deep(.el-card__body) {
    padding: 16px;
  }

  .form-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }

  .span-two {
    grid-column: auto;
  }

  .model-control {
    grid-template-columns: minmax(0, 1fr);
  }

  .registry-head { flex-direction: column; }
  .registry-tools { grid-template-columns: minmax(0, 1fr); }
  .assign-grid { grid-template-columns: minmax(0, 1fr); }

  .model-control .el-button,
  .actions .el-button {
    width: 100%;
    margin-left: 0;
  }
}
</style>
