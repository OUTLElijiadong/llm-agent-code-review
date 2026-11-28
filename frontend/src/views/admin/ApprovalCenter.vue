<template>
  <div class="approval-center">
    <div v-if="userStore.isSuperAdmin()" class="bulk-bar">
      <span>最高管理员快捷操作：常规事项已由小菱自动审批，剩余为数据删除/修改类。</span>
      <el-button type="primary" :loading="submitting" @click="approveAll">一键通过全部待审批</el-button>
    </div>
    <GovernanceWorkstation mode="approvals" />
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { bulkApproveApprovals, listPendingApprovals } from '@/api/adminApproval'
import { useUserStore } from '@/stores/user'
import GovernanceWorkstation from './GovernanceWorkstation.vue'

const userStore = useUserStore()
const submitting = ref(false)

async function approveAll(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '将一次性通过当前全部待审批事项（仅数据删除/修改类需要人工确认）。确认继续？',
      '一键审批',
      { type: 'warning' },
    )
  } catch {
    return
  }
  submitting.value = true
  try {
    const rows = await listPendingApprovals(200)
    const itemIds = (rows || []).map((row) => row.id).filter((id) => Number.isInteger(id) && id > 0)
    if (!itemIds.length) {
      ElMessage.info('当前没有待审批事项')
      return
    }
    const result = await bulkApproveApprovals(itemIds, '最高管理员一键审批')
    const failed = result?.failed || []
    if (failed.length) {
      ElMessage.warning(`已通过 ${result?.succeeded?.length || 0} 项，${failed.length} 项失败：${failed[0].reason}`)
    } else {
      ElMessage.success(`已一键通过 ${result?.succeeded?.length || 0} 项`)
    }
    window.dispatchEvent(new Event('prism:refresh-approvals'))
  } catch (error) {
    ElMessage.error(error instanceof Error ? error.message : '一键审批失败')
  } finally {
    submitting.value = false
  }
}
</script>

<style scoped>
.approval-center { display: flex; flex-direction: column; gap: 12px; }
.bulk-bar {
  display: flex; align-items: center; justify-content: space-between; gap: 16px;
  padding: 12px 16px; border: 1px solid var(--el-border-color); border-radius: 8px;
  background: var(--el-fill-color-lighter); color: var(--el-text-color-regular); font-size: 13px;
}
</style>
