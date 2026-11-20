<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import type { InputInstance } from 'element-plus'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { useAgentChatScope } from '@/composables/useAgentChatScope'
import { useAgentPageRefresh } from '@/composables/useAgentPageRefresh'
import { useUserStore } from '@/stores/user'
import { getToken } from '@/utils/token'
import {
  getEmbeddingConfig, reembedAll, updateEmbeddingConfig,
  type EmbeddingConfig, type EmbeddingConfigPatch, type EmbeddingRebuildResult,
} from '@/api/knowledge'

const userStore = useUserStore()
const canManage = computed(() => {
  const profile = userStore.profile
  return profile?.status === 1 && profile.username === 'admin' && profile.role === 'super_admin'
    && userStore.roles.includes('super_admin')
})
const denied = ref(false)
const hasAccess = computed(() => canManage.value && !denied.value)
const accountScope = useAgentChatScope(
  () => userStore.profile?.id, () => userStore.token,
  () => hasAccess.value ? 'embedding' : '',
)

const applied = ref<EmbeddingConfig | null>(null)
const emptyDraft = { base_url: '', model: '', api_key: '', enabled: false }
const form = reactive({ ...emptyDraft })
const loading = ref(false)
const saving = ref(false)
const rebuilding = ref(false)
const busy = computed(() => loading.value || saving.value || rebuilding.value)
const rebuildVisible = ref(false)
const loadError = ref(false)
const saveError = ref('')
const saveNotice = ref('')
const rebuildError = ref('')
const rebuildResult = ref<EmbeddingRebuildResult | null>(null)
const heading = ref<HTMLElement>()
const keyInput = ref<InputInstance>()
const keyConflict = ref(false)

const changes = computed<EmbeddingConfigPatch>(() => {
  const config = applied.value
  if (!config) return {}
  const patch: EmbeddingConfigPatch = {}
  if (form.base_url !== config.base_url) patch.base_url = form.base_url
  if (form.model !== config.model) patch.model = form.model
  if (form.enabled !== config.enabled) patch.enabled = form.enabled
  if (form.api_key.trim()) patch.api_key = form.api_key.trim()
  return patch
})
const dirty = computed(() => Object.keys(changes.value).length > 0)
const canSave = computed(() => hasAccess.value && dirty.value && !keyConflict.value
  && !busy.value && !rebuildVisible.value)
const canRebuild = computed(() => hasAccess.value && applied.value?.enabled === true
  && !loadError.value && !dirty.value && !busy.value)

function captureOperation() {
  const token = getToken()
  if (!hasAccess.value || !token || token !== userStore.token) return
  const current = accountScope.capture()
  return {
    options: { authTokenSnapshot: token, silentErrorToast: true },
    isCurrent: () => current() && token === getToken(),
  }
}

function isForbidden(error: unknown): boolean {
  const result = error as { code?: number; response?: { status?: number } } | null
  const code = Number(result?.code)
  return result?.response?.status === 403 || code === 403 || (code >= 40300 && code < 40400)
}

function clearScope(): void {
  applied.value = null
  Object.assign(form, emptyDraft)
  loading.value = false
  saving.value = false
  rebuilding.value = false
  rebuildVisible.value = false
  loadError.value = false
  saveError.value = ''
  saveNotice.value = ''
  keyConflict.value = false
  rebuildError.value = ''
  rebuildResult.value = null
}

function denyAccess(): void {
  denied.value = true
  clearScope()
}

function applyConfig(config: EmbeddingConfig, preserveDraft: boolean): void {
  if (!config || typeof config.base_url !== 'string' || typeof config.model !== 'string'
    || typeof config.enabled !== 'boolean' || typeof config.api_key_set !== 'boolean') {
    throw new Error('嵌入配置返回格式错误')
  }
  const previous = preserveDraft ? applied.value : null
  if (!previous || form.base_url === previous.base_url) {
    if (previous && previous.base_url !== config.base_url && form.api_key.trim()) {
      keyConflict.value = true
    }
    form.base_url = config.base_url
  }
  if (!previous || form.model === previous.model) form.model = config.model
  if (!previous || form.enabled === previous.enabled) form.enabled = config.enabled
  if (!preserveDraft) {
    form.api_key = ''
    keyConflict.value = false
  }
  applied.value = config
}

async function clearKeyDraft(): Promise<void> {
  const operation = captureOperation()
  if (!keyConflict.value || !operation) return
  form.api_key = ''
  keyConflict.value = false
  await nextTick()
  if (operation.isCurrent()) keyInput.value?.focus()
}

async function load(): Promise<boolean> {
  if (busy.value || rebuildVisible.value) return false
  const operation = captureOperation()
  if (!operation) return false

  loading.value = true
  try {
    const config = await getEmbeddingConfig({ ...operation.options, timeout: 15_000 })
    if (!operation.isCurrent()) return false
    applyConfig(config, true)
    loadError.value = false
    return true
  } catch (error) {
    if (operation.isCurrent()) {
      if (isForbidden(error)) denyAccess()
      else loadError.value = true
    }
    return false
  } finally {
    if (operation.isCurrent()) loading.value = false
  }
}

async function retryLoad(event: MouseEvent): Promise<void> {
  const trigger = event.currentTarget
  const wasFocused = document.activeElement === trigger
  const operation = captureOperation()
  if (!operation || !await load() || !wasFocused) return
  await nextTick()
  if (operation.isCurrent() && [trigger, document.body].includes(document.activeElement)) {
    heading.value?.focus()
  }
}

async function save(): Promise<void> {
  if (!canSave.value) return
  const operation = captureOperation()
  if (!operation) return

  saving.value = true
  saveError.value = ''
  saveNotice.value = ''
  const previous = applied.value
  const requestedRemote = form.enabled
  try {
    const config = await updateEmbeddingConfig(changes.value, operation.options)
    if (!operation.isCurrent()) return
    applyConfig(config, false)
    loadError.value = false
    saveNotice.value = '配置已保存。'
    if (requestedRemote && !config.enabled) {
      saveNotice.value = '配置已保存。远端嵌入尚未生效，请检查端点、模型和 API Key。'
    } else if (config.enabled && (previous?.model !== config.model || previous?.base_url !== config.base_url)) {
      saveNotice.value = '配置已保存。重建存量向量可恢复历史内容检索。'
    }
  } catch (error) {
    if (operation.isCurrent()) {
      if (isForbidden(error)) denyAccess()
      else saveError.value = '嵌入配置保存失败，请核对配置后重试。'
    }
  } finally {
    if (operation.isCurrent()) saving.value = false
  }
}

function openRebuild(): void {
  if (!canRebuild.value || !captureOperation()) return
  rebuildError.value = ''
  rebuildVisible.value = true
}

async function confirmRebuild(): Promise<void> {
  if (!rebuildVisible.value || !canRebuild.value) return
  const operation = captureOperation()
  if (!operation) return

  rebuilding.value = true
  rebuildResult.value = null
  rebuildError.value = ''
  try {
    const result = await reembedAll(operation.options)
    if (!operation.isCurrent()) return
    if (!result || ![result.kb_chunks, result.agent_chunks, result.failed_batches]
      .every(count => Number.isSafeInteger(count) && count >= 0)) {
      throw new Error('向量重建结果格式错误')
    }
    rebuildResult.value = result
    rebuildVisible.value = false
  } catch (error) {
    if (operation.isCurrent()) {
      if (isForbidden(error)) denyAccess()
      else rebuildError.value = '重建结果未确认，请核对后再重试。'
    }
  } finally {
    if (operation.isCurrent()) rebuilding.value = false
  }
}

watch([() => userStore.token, () => userStore.profile?.id, canManage], () => {
  denied.value = false
  clearScope()
  void nextTick(load)
}, { flush: 'sync' })

onMounted(() => {
  window.addEventListener('prism:auth-expired', denyAccess)
  void load()
})
onBeforeUnmount(() => {
  window.removeEventListener('prism:auth-expired', denyAccess)
  clearScope()
})
useAgentPageRefresh({
  pages: ['/admin/platform'],
  refresh: load,
  canRefresh: () => hasAccess.value && !busy.value && !dirty.value && !rebuildVisible.value,
})
</script>

<template>
  <div class="embedding-page">
    <h2 ref="heading" tabindex="-1">RAG 嵌入配置</h2>
    <el-card shadow="never" class="form-card">
      <p v-if="!hasAccess" role="alert" class="feedback-error">没有管理嵌入配置的权限。</p>
      <template v-else>
        <div v-if="loadError" class="load-feedback" role="alert">
          <span>嵌入配置加载失败，请重试。</span>
          <el-button link type="primary" :aria-disabled="loading" data-testid="retry-embedding" @click="retryLoad">
            重试
          </el-button>
        </div>
        <p v-if="loading" role="status" class="feedback">正在加载嵌入配置…</p>
        <template v-if="applied">
          <p class="current-mode" data-testid="embedding-mode">
            {{ loadError ? '上次读取' : '当前' }}使用{{ applied.enabled ? '远端嵌入' : '本地向量' }}
          </p>
          <el-form class="config-form" label-position="top" :disabled="saving || rebuilding" @submit.prevent>
            <el-form-item label="启用远端嵌入">
              <el-switch v-model="form.enabled" aria-label="启用远端嵌入" />
            </el-form-item>
            <el-form-item label="端点 Base URL">
              <el-input v-model="form.base_url" aria-label="端点 Base URL" :maxlength="512" />
            </el-form-item>
            <el-form-item label="模型名称">
              <el-input v-model="form.model" aria-label="模型名称" :maxlength="128" />
            </el-form-item>
            <el-form-item label="API Key">
              <el-input ref="keyInput" v-model="form.api_key" aria-label="API Key" type="password"
                :show-password="!keyConflict" :disabled="keyConflict" :maxlength="512"
                :placeholder="applied.api_key_set ? '已配置，留空保留' : '未配置'" />
              <div v-if="keyConflict" class="key-conflict" role="alert">
                <span>端点已更新。请清除旧密钥草稿，再为当前端点输入 API Key。</span>
                <el-button link type="primary" data-testid="clear-embedding-key-draft"
                  @click="clearKeyDraft">清除旧密钥草稿</el-button>
              </div>
            </el-form-item>
            <div class="form-actions">
              <el-button type="primary" native-type="button" :loading="saving" :disabled="!canSave"
                data-testid="save-embedding" @click="save">保存配置</el-button>
              <el-button :disabled="!canRebuild" aria-haspopup="dialog" :aria-expanded="rebuildVisible"
                data-testid="open-embedding-rebuild" @click="openRebuild">重建存量向量</el-button>
            </div>
          </el-form>
          <p v-if="saveError" role="alert" class="feedback-error">{{ saveError }}</p>
          <p v-else-if="saveNotice && !dirty" role="status" class="feedback">{{ saveNotice }}</p>
          <p v-if="rebuildResult" class="feedback" role="status" data-testid="embedding-rebuild-result">
            {{ rebuildResult.failed_batches ? '部分重建完成' : '重建完成' }}
            · 个人知识库 {{ rebuildResult.kb_chunks }} 条 · Agent 知识库 {{ rebuildResult.agent_chunks }} 条
            <template v-if="rebuildResult.failed_batches"> · {{ rebuildResult.failed_batches }} 个失败批次保留原向量</template>
          </p>
        </template>
      </template>
    </el-card>

    <PrismOptionsDialog v-model="rebuildVisible" title="重建存量向量" :busy="rebuilding">
      <p class="dialog-copy">将按当前生效的嵌入配置重建个人与 Agent 知识库的向量。更换嵌入模型后，重建可恢复旧内容的语义检索。</p>
      <p v-if="rebuilding" role="status" class="feedback">正在重建向量…</p>
      <p v-if="rebuildError" role="alert" class="feedback-error">{{ rebuildError }}</p>
      <template #footer>
        <el-button :disabled="rebuilding" data-testid="cancel-embedding-rebuild"
          @click="rebuildVisible = false">取消</el-button>
        <el-button type="primary" :loading="rebuilding" :disabled="!canRebuild"
          data-testid="confirm-embedding-rebuild" @click="confirmRebuild">开始重建</el-button>
      </template>
    </PrismOptionsDialog>
  </div>
</template>

<style scoped>
.embedding-page { padding: 4px; }
.embedding-page h2 { margin: 0 0 14px; }
.config-form { max-width: 640px; }
.current-mode { margin: 0 0 16px; font-weight: 600; }
.form-actions, .load-feedback { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.form-actions :deep(.el-button + .el-button) { margin-inline-start: 0; }
.load-feedback { margin-bottom: 12px; color: var(--el-color-danger); }
.key-conflict { width: 100%; margin-top: 8px; color: var(--el-color-danger); }
.feedback { color: var(--el-text-color-secondary); margin: 10px 0 0; }
.feedback-error { color: var(--el-color-danger); margin: 10px 0 0; }
.dialog-copy { margin: 0; }
</style>
