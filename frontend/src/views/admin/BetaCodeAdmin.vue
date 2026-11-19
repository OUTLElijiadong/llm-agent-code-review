<script setup lang="ts">
import { useAgentPageRefresh } from '@/composables/useAgentPageRefresh'
import { useAgentChatScope } from '@/composables/useAgentChatScope'
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import { formatServerTime } from '@/utils/serverTime'
import { CopyDocument, Delete, Plus, Refresh, Remove } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import { deleteBetaCode, generateBetaCodes, listBetaCodes, revokeBetaCode } from '@/api/betaCode'
import type { BetaCodeStatus, BetaInviteCode } from '@/types/betaCode'

import EmptyState from '@/components/common/EmptyState.vue'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { useUserStore } from '@/stores/user'
import { getToken } from '@/utils/token'

const userStore = useUserStore()
const accountScope = useAgentChatScope(() => userStore.profile?.id, () => userStore.token, () => '')
function captureOperation(): { token: string; isCurrent: () => boolean } | null {
  const token = getToken()
  if (!token || token !== userStore.token || !userStore.profile) return null
  const sameAccount = accountScope.captureAccount()
  return { token, isCurrent: () => sameAccount() && userStore.token === token && getToken() === token }
}

const canDelete = computed(() => {
  const profile = userStore.profile
  return profile?.username === 'admin' && profile.status === 1
    && profile.role === 'super_admin' && userStore.roles.includes('super_admin')
})

const loading = ref(false)
const generating = ref(false)
const rows = ref<BetaInviteCode[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const status = ref<BetaCodeStatus | ''>('')
const generatedCodes = ref<string[]>([])
const codesDialogVisible = ref(false)
const generateDialogVisible = ref(false)
const generateError = ref('')
let listRequest = 0

const generateForm = reactive({ count: 1, expiry_days: 7, label: '' })

const statusMeta: Record<BetaCodeStatus, { label: string; type: 'success' | 'info' | 'danger' | 'warning' }> = {
  active: { label: '可使用', type: 'success' },
  used: { label: '已使用', type: 'info' },
  revoked: { label: '已撤销', type: 'danger' },
  expired: { label: '已过期', type: 'warning' },
}

async function loadCodes(): Promise<void> {
  const operation = captureOperation()
  if (!operation) return
  const { token, isCurrent } = operation
  const request = ++listRequest
  loading.value = true
  try {
    const data = await listBetaCodes({ status: status.value, page: page.value, page_size: pageSize.value }, token)
    if (!isCurrent() || request !== listRequest) return
    rows.value = data.items
    total.value = data.total
  } catch (error) {
    if (isCurrent() && request === listRequest) throw error
  } finally {
    if (isCurrent() && request === listRequest) loading.value = false
  }
}

async function handleGenerate(): Promise<void> {
  if (generating.value || !generateDialogVisible.value) return
  const operation = captureOperation()
  if (!operation) return
  const { token, isCurrent } = operation
  generating.value = true
  generateError.value = ''
  try {
    const result = await generateBetaCodes({
      count: generateForm.count,
      expiry_days: generateForm.expiry_days,
      label: generateForm.label.trim() || undefined,
    }, token)
    if (!isCurrent()) return
    generatedCodes.value = result.codes
    generateDialogVisible.value = false
    codesDialogVisible.value = true
    page.value = 1
    try {
      await loadCodes()
    } catch {
      if (isCurrent()) ElMessage.error('内测码已生成，列表刷新失败，请稍后重试。')
    }
  } catch {
    if (isCurrent()) generateError.value = '生成结果未确认，请先查看列表后再决定是否重试。'
  } finally {
    if (isCurrent()) generating.value = false
  }
}

function clearClosedCodes(): void {
  if (!codesDialogVisible.value) generatedCodes.value = []
}

async function copyText(value: string, successMessage = '已复制'): Promise<void> {
  await navigator.clipboard.writeText(value)
  ElMessage.success(successMessage)
}

async function handleRevoke(row: BetaInviteCode): Promise<void> {
  const operation = captureOperation()
  if (!operation) return
  const { token, isCurrent } = operation
  await ElMessageBox.confirm(`确认撤销 ${row.display_prefix}？撤销后无法恢复。`, '撤销内测码', {
    type: 'warning',
    confirmButtonText: '撤销',
    cancelButtonText: '取消',
  })
  if (!isCurrent()) return
  await revokeBetaCode(row.id, token)
  if (!isCurrent()) return
  ElMessage.success('内测码已撤销')
  await loadCodes()
}

async function handleDelete(row: BetaInviteCode): Promise<void> {
  if (!canDelete.value) return
  const operation = captureOperation()
  if (!operation) return
  const { token, isCurrent } = operation
  await ElMessageBox.confirm(
    `确认删除内测码记录 ${row.display_prefix}？该操作从数据库物理移除记录，不可恢复。`,
    '删除内测码',
    {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    },
  )
  if (!isCurrent() || !canDelete.value) return
  await deleteBetaCode(row.id, token)
  if (!isCurrent()) return
  ElMessage.success('内测码记录已删除')
  await loadCodes()
}

function formatTime(value?: string): string {
  return value ? formatServerTime(value, 'minute') : '-'
}

function changeFilter(): void {
  page.value = 1
  loadCodes()
}

watch([() => userStore.profile?.id, () => userStore.token], () => {
  listRequest++
  rows.value = []
  total.value = 0
  page.value = 1
  status.value = ''
  loading.value = false
  generating.value = false
  generateDialogVisible.value = false
  codesDialogVisible.value = false
  generatedCodes.value = []
  generateError.value = ''
  Object.assign(generateForm, { count: 1, expiry_days: 7, label: '' })
  const identityRequest = listRequest
  void nextTick().then(() => {
    if (identityRequest === listRequest) return loadCodes()
  }).catch(() => undefined)
}, { flush: 'sync' })

onMounted(loadCodes)

useAgentPageRefresh({ pages: ['/admin/platform'], refresh: loadCodes, canRefresh: () => !generating.value && !codesDialogVisible.value })
</script>

<template>
  <div class="beta-code-page">
    <section class="generator" aria-labelledby="beta-generator-title">
      <h2 id="beta-generator-title" class="generator-title">生成内测码</h2>
      <el-button data-testid="open-beta-generator" type="primary" :icon="Plus" @click="generateDialogVisible = true">生成内测码</el-button>
    </section>

    <PrismOptionsDialog v-model="generateDialogVisible" title="生成内测码" :busy="generating">
      <el-form :model="generateForm" class="generate-form" label-position="top" @submit.prevent>
        <el-form-item label="数量">
          <el-input-number v-model="generateForm.count" :min="1" :max="100" :disabled="generating" controls-position="right" />
        </el-form-item>
        <el-form-item label="有效期（天）">
          <el-input-number v-model="generateForm.expiry_days" :min="1" :max="90" :disabled="generating" controls-position="right" />
        </el-form-item>
        <el-form-item label="备注" class="label-field">
          <el-input v-model="generateForm.label" maxlength="100" :disabled="generating" clearable />
        </el-form-item>
        <p v-if="generateError" class="generate-error" role="alert">{{ generateError }}</p>
      </el-form>
      <template #footer>
        <el-button data-testid="cancel-beta-generator" :disabled="generating" @click="generateDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="generating" @click="handleGenerate">生成</el-button>
      </template>
    </PrismOptionsDialog>

    <section class="code-list" aria-label="内测码列表">
      <div class="list-toolbar">
        <el-segmented
          v-model="status"
          aria-label="内测码状态"
          :options="[
            { label: '全部', value: '' },
            { label: '可使用', value: 'active' },
            { label: '已使用', value: 'used' },
            { label: '已过期', value: 'expired' },
            { label: '已撤销', value: 'revoked' },
          ]"
          @change="changeFilter"
        />
        <el-button :icon="Refresh" :loading="loading" @click="loadCodes">刷新</el-button>
      </div>

      <div class="code-cards" v-loading="loading" role="list" data-testid="code-cards">
        <EmptyState v-if="!rows.length" compact description="暂无内测码" />
        <article
          v-for="row in rows"
          :key="row.id"
          class="code-card"
          :data-status="row.status"
          role="listitem"
        >
          <div class="bc-main">
            <div class="bc-line1">
              <code class="bc-code" :title="row.display_prefix">{{ row.display_prefix }}</code>
              <el-tag :type="statusMeta[row.status as BetaCodeStatus].type" effect="plain" size="small">
                {{ statusMeta[row.status as BetaCodeStatus].label }}
              </el-tag>
            </div>
            <div class="bc-line2 font-mono">
              <span v-if="row.label" class="bc-remark" :title="row.label">备注 {{ row.label }}</span>
              <span>有效期至 {{ formatTime(row.expires_at) }}</span>
              <span v-if="row.used_by">使用用户 #{{ row.used_by }}</span>
              <span v-if="row.used_at">使用于 {{ formatTime(row.used_at) }}</span>
              <span>创建于 {{ formatTime(row.create_time) }}</span>
            </div>
          </div>
          <div class="bc-actions">
            <el-button
              v-if="row.status === 'active'"
              text
              type="danger"
              :icon="Remove"
              @click="handleRevoke(row)"
            >撤销</el-button>
            <el-button
              v-if="canDelete"
              data-testid="delete-beta-code"
              text
              type="danger"
              :icon="Delete"
              @click="handleDelete(row)"
            >删除</el-button>
          </div>
        </article>
      </div>

      <el-pagination
        v-if="total > pageSize"
        v-model:current-page="page"
        v-model:page-size="pageSize"
        class="pagination"
        layout="total, prev, pager, next"
        :total="total"
        @current-change="loadCodes"
      />
    </section>

    <el-dialog v-model="codesDialogVisible" title="内测码已生成" width="min(640px, 92vw)" :close-on-click-modal="false" destroy-on-close @closed="clearClosedCodes">
      <el-alert
        title="这些明文不会再次显示，请现在复制并通过安全渠道发送。"
        type="warning"
        :closable="false"
        show-icon
      />
      <div class="generated-list">
        <div v-for="code in generatedCodes" :key="code" class="generated-row">
          <code>{{ code }}</code>
          <el-button :icon="CopyDocument" circle aria-label="复制内测码" title="复制内测码" @click="copyText(code)" />
        </div>
      </div>
      <template #footer>
        <el-button
          :icon="CopyDocument"
          @click="copyText(generatedCodes.join('\n'), '全部内测码已复制')"
        >复制全部</el-button>
        <el-button type="primary" @click="codesDialogVisible = false">我已保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped lang="scss">
.beta-code-page { display: grid; grid-template-columns: minmax(0, 1fr); min-width: 0; gap: 20px; }
.generator,
.code-list {
  min-width: 0;
  border: 1px solid var(--surface-border);
  border-radius: 12px;
  background: var(--surface-1);
}
.generator { padding: 16px 20px; }
.generator-title { margin: 0 0 12px; font-size: 16px; font-weight: 650; }
.generate-form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-items: end;
  gap: 12px;
}
.generate-form :deep(.el-form-item) { margin: 0; }
.generate-error { margin: 0; color: var(--el-color-danger); font-size: 13px; }
.generate-form :deep(.el-input-number) { width: 100%; }
.list-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--surface-border);
}
.list-toolbar :deep(.el-segmented) { max-width: 100%; overflow-x: auto; }
.code-cards { min-height: 120px; }
.code-card {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 14px 16px;
}
.code-card + .code-card { border-top: 1px solid var(--surface-border); }
.code-card:hover { background: var(--surface-hover); }
@media (prefers-reduced-motion: no-preference) {
  .code-card { transition: background-color .16s ease; }
}
.bc-main { display: grid; gap: 6px; min-width: 0; }
.bc-line1, .bc-line2 { display: flex; gap: 8px 12px; flex-wrap: wrap; }
.bc-line1 { align-items: center; }
.bc-code { font-size: 14px; font-weight: 650; overflow-wrap: anywhere; }
.bc-line2 { font-size: 12px; color: var(--el-text-color-secondary); }
.bc-remark { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bc-actions { display: flex; gap: 4px; }
.bc-actions :deep(.el-button) { margin-left: 0; }
.pagination {
  justify-content: flex-end;
  padding: 12px 16px;
  border-top: 1px solid var(--surface-border);
}
.generated-list { display: grid; gap: 8px; max-height: 360px; overflow-y: auto; margin-top: 16px; }
.generated-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 46px;
  padding: 6px 8px 6px 14px;
  border: 1px solid var(--surface-border);
  border-radius: 6px;
  background: var(--surface-2);
}
.generated-row code { font-size: 14px; overflow-wrap: anywhere; }
@media (max-width: 760px) {
  .generator { padding: 14px; }
  .code-card { grid-template-columns: minmax(0, 1fr); }
  .bc-actions { justify-self: end; }
  .bc-remark { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
  .pagination { justify-content: flex-start; overflow-x: auto; }
}
</style>
