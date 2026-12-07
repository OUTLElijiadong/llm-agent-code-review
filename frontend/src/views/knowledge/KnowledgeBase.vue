<script setup lang="ts">
import { useAgentPageRefresh } from '@/composables/useAgentPageRefresh'
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useUserStore } from '@/stores/user'
import { useAgentChatScope } from '@/composables/useAgentChatScope'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import EmptyState from '@/components/common/EmptyState.vue'

import { formatDate } from '@/utils/format'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { ElMessage } from 'element-plus/es/components/message/index'
import {
  getDocs, addDoc, deleteDoc, searchKnowledge, syncKnowledge, getKbStats,
  type KnowledgeDoc, type SearchHit, type KbStats,
} from '@/api/knowledge'

const SOURCE: Record<string, string> = {
  manual: '小菱笔记', preference: '小菱偏好（本地记录）', upload: '手动上传', code: '项目代码', issue: '审查问题',
  forum: '论坛', feedback: '反馈', ticket: '工单',
}
const SOURCE_TAG: Record<string, string> = {
  manual: 'primary', preference: 'info', upload: 'primary', code: 'success', issue: 'warning',
  forum: 'info', feedback: 'danger', ticket: '',
}

const userStore = useUserStore()
const knowledgeScope = useAgentChatScope(() => userStore.profile?.id, () => userStore.token, () => '')
const stats = ref<KbStats | null>(null)
const docs = ref<KnowledgeDoc[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(10)
const sourceFilter = ref('')
const titleKeyword = ref('')
const filteredDocs = computed(() => {
  const kw = titleKeyword.value.trim().toLowerCase()
  if (!kw) return docs.value
  return docs.value.filter(d => d.title.toLowerCase().includes(kw))
})
const loading = ref(false)
const syncing = ref(false)
const adding = ref(false)

const addVisible = ref(false)
const addForm = reactive({ title: '', content: '' })

const searchVisible = ref(false)
const query = ref('')
const searching = ref(false)
const searchCompleted = ref(false)
const hits = ref<SearchHit[]>([])
let deleteConfirming = false

function closeDeleteConfirmation(): void {
  if (deleteConfirming) ElMessageBox.close()
  deleteConfirming = false
}

async function loadStats() {
  const isCurrent = knowledgeScope.captureAccount()
  const data = await getKbStats()
  if (isCurrent()) stats.value = data
}

async function loadDocs() {
  const isCurrent = knowledgeScope.captureAccount()
  loading.value = true
  try {
    const res = await getDocs({
      page: page.value, page_size: pageSize.value, source_type: sourceFilter.value,
    })
    if (!isCurrent()) return
    docs.value = res.items
    total.value = res.total
  } finally {
    if (isCurrent()) loading.value = false
  }
}

async function submitAdd() {
  const isCurrent = knowledgeScope.captureAccount()
  if (!addForm.title.trim() || !addForm.content.trim()) {
    ElMessage.warning('请填写标题和内容')
    return
  }
  if (adding.value) return
  adding.value = true
  try {
    const res = await addDoc({ ...addForm })
    if (!isCurrent()) return
    ElMessage.success(`已入库,切片 ${res.chunk_count} 段`)
    addVisible.value = false
    Object.assign(addForm, { title: '', content: '' })
    page.value = 1
    await Promise.all([loadDocs(), loadStats()])
  } finally {
    if (isCurrent()) adding.value = false
  }
}

async function remove(d: KnowledgeDoc) {
  const isCurrent = knowledgeScope.captureAccount()
  if (deleteConfirming) return
  deleteConfirming = true
  try {
    await ElMessageBox.confirm(`确认从知识库删除「${d.title}」?`, '提示', { type: 'warning' })
  } catch {
    return
  } finally {
    if (isCurrent()) deleteConfirming = false
  }
  if (!isCurrent()) return
  await deleteDoc(d.id)
  if (!isCurrent()) return
  ElMessage.success('已删除')
  await Promise.all([loadDocs(), loadStats()])
}

async function sync() {
  const isCurrent = knowledgeScope.captureAccount()
  syncing.value = true
  try {
    const r = await syncKnowledge()
    if (!isCurrent()) return
    ElMessage.success(`同步完成:代码${r.code} / 问题${r.issue} / 论坛${r.forum} / 反馈${r.feedback} / 工单${r.ticket}`)
    page.value = 1
    await Promise.all([loadDocs(), loadStats()])
  } finally {
    if (isCurrent()) syncing.value = false
  }
}

async function doSearch() {
  if (!searchVisible.value || searching.value) return
  const isCurrent = knowledgeScope.captureAccount()
  if (!query.value.trim()) {
    ElMessage.warning('请输入检索内容')
    return
  }
  searching.value = true
  try {
    const data = await searchKnowledge({ query: query.value, top_k: 5 })
    if (!isCurrent()) return
    hits.value = data
    searchCompleted.value = true
  } finally {
    if (isCurrent()) searching.value = false
  }
}

function refreshKnowledge(): void {
  // 失败由 HTTP 拦截器统一提示，账号切换后的旧请求不能触发未处理拒绝。
  void loadStats().catch(() => undefined)
  void loadDocs().catch(() => undefined)
}

watch([() => userStore.profile?.id, () => userStore.token], () => {
  closeDeleteConfirmation()
  stats.value = null
  docs.value = []
  total.value = 0
  page.value = 1
  sourceFilter.value = ''
  searchVisible.value = false
  searchCompleted.value = false
  query.value = ''
  hits.value = []
  addVisible.value = false
  Object.assign(addForm, { title: '', content: '' })
  loading.value = false
  searching.value = false
  syncing.value = false
  adding.value = false
  if (userStore.profile) refreshKnowledge()
}, { flush: 'sync' })
onBeforeUnmount(closeDeleteConfirmation)
onMounted(refreshKnowledge)

useAgentPageRefresh({ pages: ['/knowledge'], refresh: refreshKnowledge, canRefresh: () => !addVisible.value && !adding.value && !syncing.value })
</script>

<template>
  <div class="kb-page">
    <div class="page-header">
      <div>
        <h2>个人知识库</h2>
        <p class="page-sub">专属于你的 RAG 知识库,聊天与审查会自动检索这里的内容(严格私密,他人不可见)</p>
      </div>
      <div class="page-actions">
        <el-button aria-haspopup="dialog" @click="searchVisible = true">检索测试</el-button>
        <el-button :loading="syncing" @click="sync">从平台同步</el-button>
        <el-button type="primary" @click="addVisible = true">添加文档</el-button>
      </div>
    </div>

    <div class="stat-row" v-if="stats">
      <el-card shadow="never" class="stat-card"><div class="stat-num">{{ stats.doc_total }}</div><div class="stat-label">文档数</div></el-card>
      <el-card shadow="never" class="stat-card"><div class="stat-num">{{ stats.chunk_total }}</div><div class="stat-label">切片数</div></el-card>
      <el-card shadow="never" class="stat-card">
        <div class="stat-num">
          <el-tag :type="stats.remote_embedding ? 'success' : 'info'" size="small">
            {{ stats.remote_embedding ? '语义向量' : '本地降级' }}
          </el-tag>
        </div>
        <div class="stat-label">嵌入模式</div>
      </el-card>
    </div>

    <el-card shadow="never">
      <div class="list-head">
        <h3 class="block-title">知识文档</h3>
        <div class="list-filters">
          <input
            v-model="titleKeyword"
            class="title-filter-input"
            type="search"
            aria-label="筛选文档标题"
            placeholder="筛选当前页文档标题…"
          />
          <el-select v-model="sourceFilter" placeholder="全部来源" clearable size="small" style="width: 140px"
            @change="() => { page = 1; loadDocs() }">
            <el-option v-for="(label, val) in SOURCE" :key="val" :label="label" :value="val" />
          </el-select>
        </div>
      </div>
      <div class="source-pills" role="group" aria-label="文档来源快捷筛选">
        <button
          type="button"
          class="source-pill"
          :class="{ active: sourceFilter === '' }"
          @click="() => { sourceFilter = ''; page = 1; loadDocs() }"
        >全部</button>
        <button
          v-for="(label, val) in SOURCE"
          :key="val"
          type="button"
          class="source-pill"
          :class="{ active: sourceFilter === val }"
          @click="() => { sourceFilter = val; page = 1; loadDocs() }"
        >{{ label }}</button>
      </div>
      <el-table v-if="filteredDocs.length || loading" v-loading="loading" :data="filteredDocs" style="width: 100%">
        <el-table-column prop="title" label="标题" min-width="220" show-overflow-tooltip />
        <el-table-column label="来源" width="110">
          <template #default="{ row }">
            <el-tag size="small" :type="SOURCE_TAG[row.source_type] as any">{{ SOURCE[row.source_type] || row.source_type }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="char_count" label="字符" width="90" />
        <el-table-column prop="chunk_count" label="切片" width="80" />
        <el-table-column label="入库时间" width="170">
          <template #default="{ row }">{{ formatDate(row.create_time) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="90" fixed="right">
          <template #default="{ row }">
            <el-button link type="danger" size="small" @click="remove(row)">删除</el-button>
          </template>
        </el-table-column>
      </el-table>
      <EmptyState
        v-else
        :description="titleKeyword ? '没有匹配的文档标题' : '暂无知识文档，可手动添加或从平台同步'"
        compact
      >
        <el-button type="primary" size="small" @click="addVisible = true">添加第一篇文档</el-button>
        <el-button size="small" :loading="syncing" @click="sync">从平台同步</el-button>
      </EmptyState>
      <div class="pager">
        <el-pagination layout="total, prev, pager, next" :total="total" :page-size="pageSize"
          :current-page="page" @current-change="(p: number) => { page = p; loadDocs() }" />
      </div>
    </el-card>

    <PrismOptionsDialog v-model="searchVisible" title="检索测试">
      <form class="search-row" :aria-busy="searching || undefined" @submit.prevent="doSearch">
        <el-input v-model="query" aria-label="检索问题" placeholder="输入检索问题" />
        <el-button type="primary" native-type="submit" :loading="searching">检索</el-button>
      </form>
      <div v-if="hits.length" class="hits">
        <div v-for="(h, i) in hits" :key="i" class="hit-item">
          <div class="hit-head">
            <el-tag size="small" :type="SOURCE_TAG[h.source_type] as any">{{ SOURCE[h.source_type] || h.source_type }}</el-tag>
            <span class="hit-title">{{ h.title }}</span>
            <span class="hit-score">相关度 {{ (h.score * 100).toFixed(0) }}%</span>
          </div>
          <div class="hit-content">{{ h.content }}</div>
        </div>
      </div>
      <p v-else-if="searchCompleted && !searching" class="search-empty" role="status">未找到相关片段</p>
    </PrismOptionsDialog>

    <el-dialog v-model="addVisible" title="添加知识文档" width="600px">
      <el-form label-width="60px">
        <el-form-item label="标题" required>
          <el-input v-model="addForm.title" maxlength="200" placeholder="如:我的 Python 性能优化清单" />
        </el-form-item>
        <el-form-item label="内容" required>
          <el-input v-model="addForm.content" type="textarea" :rows="10"
            placeholder="粘贴笔记、规范、文档片段…会自动切片并向量化" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addVisible = false">取消</el-button>
        <el-button type="primary" :loading="adding" @click="submitAdd">入库</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.kb-page { padding: 4px; }
.page-header { display: flex; justify-content: space-between; align-items: flex-end; flex-wrap: wrap; gap: 12px; margin-bottom: 16px; }
.page-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.page-actions .el-button + .el-button { margin-inline-start: 0; }
.page-header h2 { margin: 0; }
.page-sub { color: var(--el-text-color-secondary); margin: 4px 0 0; font-size: 13px; max-width: 640px; }
.stat-row { display: flex; gap: 12px; margin-bottom: 12px; }
.stat-card { flex: 1; text-align: center; }
.stat-num { font-size: 26px; font-weight: 700; }
.stat-label { color: var(--el-text-color-secondary); font-size: 13px; margin-top: 4px; }
.block-title { margin: 0 0 12px; font-size: 15px; }
.search-row { display: flex; gap: 10px; }
.search-row .el-input { min-width: 0; }
.search-empty { margin: 14px 0 0; color: var(--el-text-color-secondary); }
.hits { margin-top: 14px; }
.hit-item { padding: 10px 0; border-bottom: 1px dashed var(--el-border-color-lighter); }
.hit-head { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.hit-title { min-width: 0; overflow-wrap: anywhere; font-weight: 600; }
.hit-score { color: var(--el-text-color-secondary); font-size: 12px; margin-left: auto; }
.hit-content { color: var(--el-text-color-regular); font-size: 13px; margin-top: 6px; line-height: 1.6;
  white-space: pre-wrap; overflow-wrap: anywhere; }
.list-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap; }
.list-filters { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.title-filter-input {
  height: 28px; padding: 0 10px; font-size: 12.5px; border-radius: 6px;
  border: 1px solid var(--el-border-color); background: var(--el-bg-color); color: var(--el-text-color-primary);
}
.source-pills { display: flex; flex-wrap: wrap; gap: 6px; margin: 10px 0 12px; }
.source-pill {
  border: 1px solid var(--el-border-color); background: var(--el-fill-color-light);
  color: var(--el-text-color-regular); border-radius: 999px; padding: 3px 10px; font-size: 12px; cursor: pointer;
}
.source-pill.active {
  background: var(--el-color-primary-light-9); border-color: var(--el-color-primary);
  color: var(--el-color-primary); font-weight: 600;
}
.pager { display: flex; justify-content: flex-end; margin-top: 12px; }
</style>
