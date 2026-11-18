<script setup lang="ts">
import { useAgentPageRefresh } from '@/composables/useAgentPageRefresh'
import { onMounted, reactive, ref } from 'vue'
import { formatServerTime } from '@/utils/serverTime'
import { CopyDocument, Delete, Plus, Refresh, Remove } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'

import { deleteBetaCode, generateBetaCodes, listBetaCodes, revokeBetaCode } from '@/api/betaCode'
import type { BetaCodeStatus, BetaInviteCode } from '@/types/betaCode'

import EmptyState from '@/components/common/EmptyState.vue'

const loading = ref(false)
const generating = ref(false)
const rows = ref<BetaInviteCode[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(20)
const status = ref<BetaCodeStatus | ''>('')
const generatedCodes = ref<string[]>([])
const codesDialogVisible = ref(false)

const generateForm = reactive({ count: 1, expiry_days: 7, label: '' })

const statusMeta: Record<BetaCodeStatus, { label: string; type: 'success' | 'info' | 'danger' | 'warning' }> = {
  active: { label: '可使用', type: 'success' },
  used: { label: '已使用', type: 'info' },
  revoked: { label: '已撤销', type: 'danger' },
  expired: { label: '已过期', type: 'warning' },
}

async function loadCodes(): Promise<void> {
  loading.value = true
  try {
    const data = await listBetaCodes({ status: status.value, page: page.value, page_size: pageSize.value })
    rows.value = data.items
    total.value = data.total
  } finally {
    loading.value = false
  }
}

async function handleGenerate(): Promise<void> {
  generating.value = true
  try {
    const result = await generateBetaCodes({
      count: generateForm.count,
      expiry_days: generateForm.expiry_days,
      label: generateForm.label.trim() || undefined,
    })
    generatedCodes.value = result.codes
    codesDialogVisible.value = true
    page.value = 1
    await loadCodes()
  } finally {
    generating.value = false
  }
}

async function copyText(value: string, successMessage = '已复制'): Promise<void> {
  await navigator.clipboard.writeText(value)
  ElMessage.success(successMessage)
}

async function handleRevoke(row: BetaInviteCode): Promise<void> {
  await ElMessageBox.confirm(`确认撤销 ${row.display_prefix}？撤销后无法恢复。`, '撤销内测码', {
    type: 'warning',
    confirmButtonText: '撤销',
    cancelButtonText: '取消',
  })
  await revokeBetaCode(row.id)
  ElMessage.success('内测码已撤销')
  await loadCodes()
}

async function handleDelete(row: BetaInviteCode): Promise<void> {
  await ElMessageBox.confirm(
    `确认删除内测码记录 ${row.display_prefix}？该操作从数据库物理移除记录，不可恢复。`,
    '删除内测码',
    {
      type: 'warning',
      confirmButtonText: '删除',
      cancelButtonText: '取消',
    },
  )
  await deleteBetaCode(row.id)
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

onMounted(loadCodes)

useAgentPageRefresh({ pages: ['/admin/platform'], refresh: loadCodes, canRefresh: () => !generating.value && !codesDialogVisible.value })
</script>

<template>
  <div class="beta-code-page">
    <section class="generator" aria-labelledby="beta-generator-title">
      <h2 id="beta-generator-title" class="generator-title">生成内测码</h2>
      <el-form :model="generateForm" class="generate-form" label-position="top">
        <el-form-item label="数量">
          <el-input-number v-model="generateForm.count" :min="1" :max="100" controls-position="right" />
        </el-form-item>
        <el-form-item label="有效期（天）">
          <el-input-number v-model="generateForm.expiry_days" :min="1" :max="90" controls-position="right" />
        </el-form-item>
        <el-form-item label="备注" class="label-field">
          <el-input v-model="generateForm.label" maxlength="100" clearable />
        </el-form-item>
        <el-button class="generate-button" type="primary" :icon="Plus" :loading="generating" @click="handleGenerate">
          生成
        </el-button>
      </el-form>
    </section>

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

    <el-dialog v-model="codesDialogVisible" title="内测码已生成" width="min(640px, 92vw)" :close-on-click-modal="false" destroy-on-close>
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
  grid-template-columns: repeat(2, minmax(0, 140px)) minmax(0, 1fr) auto;
  align-items: end;
  gap: 12px;
}
.generate-form :deep(.el-form-item) { margin: 0; }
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
  .generate-form { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .label-field { grid-column: 1 / -1; }
  .generate-button { justify-self: start; }
  .code-card { grid-template-columns: minmax(0, 1fr); }
  .bc-actions { justify-self: end; }
  .bc-remark { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
  .pagination { justify-content: flex-start; overflow-x: auto; }
}
</style>
