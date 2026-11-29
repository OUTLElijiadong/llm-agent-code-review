<template>
  <div class="approval-center">
    <div class="bulk-bar">
      <span>
        待审批 {{ pending.length }} 项：可一键 {{ actionable.length }} 项，
        需回会话 {{ sessionBound.length }} 项，保护类 {{ protectedItems.length }} 项。
      </span>
      <div class="bulk-actions">
        <el-button
          type="primary"
          :loading="submitting"
          :disabled="!actionable.length"
          @click="approveGroup('actionable')"
        >
          一键通过可处理项
        </el-button>
        <el-button
          v-if="userStore.isSuperAdmin()"
          type="warning"
          :loading="submitting"
          :disabled="!protectedItems.length"
          @click="approveGroup('protected')"
        >
          整组确认保护类
        </el-button>
      </div>
    </div>
    <GovernanceWorkstation mode="approvals" />
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { bulkApproveApprovals, listPendingApprovals, type ApprovalListItem } from '@/api/adminApproval'
import { useUserStore } from '@/stores/user'
import GovernanceWorkstation from './GovernanceWorkstation.vue'

const userStore = useUserStore()
const pending = ref<ApprovalListItem[]>([])
const submitting = ref(false)

const actionable = computed(() => pending.value.filter((row) => (row.approval_group || 'actionable') === 'actionable'))
const sessionBound = computed(() => pending.value.filter((row) => row.approval_group === 'needs_session'))
const protectedItems = computed(() => pending.value.filter((row) => row.approval_group === 'protected'))

async function loadPending(): Promise<void> {
  try {
    pending.value = await listPendingApprovals(1000)
  } catch {
    pending.value = []
  }
}

async function approveGroup(scope: 'actionable' | 'protected'): Promise<void> {
  const rows = scope === 'actionable' ? actionable.value : protectedItems.value
  if (!rows.length) {
    ElMessage.info(scope === 'actionable' ? '当前没有可一键处理事项' : '当前没有保护类事项')
    return
  }
  const wording = scope === 'actionable' ? '可一键处理项' : '保护类事项（最高管理员整组确认）'
  try {
    await ElMessageBox.confirm(`将一次确认 ${rows.length} 项${wording}，每项仍会单独写审计。确认继续？`, '批量审批', {
      type: 'warning',
    })
  } catch {
    return
  }
  submitting.value = true
  let succeeded = 0
  const skipped: Array<{ group?: string }> = []
  const failed: Array<{ reason?: string }> = []
  try {
    for (let start = 0; start < rows.length; start += 200) {
      const chunk = rows.slice(start, start + 200)
      const result = await bulkApproveApprovals(
        chunk.map((row) => row.id),
        scope === 'protected' ? '最高管理员保护类整组确认' : '管理员一键审批',
        scope,
      )
      succeeded += result?.succeeded?.length || 0
      skipped.push(...(result?.skipped || []))
      failed.push(...(result?.failed || []))
    }
    if (failed.length) {
      ElMessage.warning(`已通过 ${succeeded} 项，${failed.length} 项失败：${failed[0]?.reason || '请重试'}`)
    } else if (skipped.length) {
      ElMessage.warning(`已通过 ${succeeded} 项，${skipped.length} 项需回原会话或无权处理`)
    } else {
      ElMessage.success(`已通过 ${succeeded} 项`)
    }
    await loadPending()
    window.dispatchEvent(new Event('prism:refresh-approvals'))
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '一键审批失败')
  } finally {
    submitting.value = false
  }
}

onMounted(loadPending)
</script>

<style scoped>
.approval-center { display: flex; flex-direction: column; gap: 12px; }
.bulk-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 12px 16px; border: 1px solid var(--el-border-color); border-radius: 8px;
  background: var(--el-fill-color-lighter); color: var(--el-text-color-regular); font-size: 13px;
}
.bulk-actions { display: flex; gap: 8px; flex-shrink: 0; }
</style>
