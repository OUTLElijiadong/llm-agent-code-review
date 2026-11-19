<template>
  <section class="community-card">
    <div class="head">
      <h2>{{ title() }}</h2>
      <div class="head-actions">
        <button
          v-if="kind === 'announcement' && canManage && !blocked"
          type="button"
          data-action="open-announcement-editor"
          aria-haspopup="dialog"
          :disabled="busy"
          @click="openAnnouncementCreate"
        >发布公告</button>
        <button type="button" :disabled="busy" @click="load">刷新</button>
      </div>
    </div>
    <p v-if="error && !announcementDialogOpen" class="error" role="alert">{{ error }}</p>
    <p v-if="notice" class="muted" role="status">{{ notice }}</p>
    <p v-if="loading" class="muted" role="status">正在加载…</p>
    <template v-else-if="!blocked">
      <article v-if="selected && kind === 'forum'" class="detail">
        <button type="button" @click="closePost">返回帖子列表</button>
        <h3>{{ selected.post.title }}</h3><p class="meta">{{ author(selected.post.author_id) }}</p>
        <p class="body">{{ selected.post.content }}</p>
        <div v-if="canModify(selected.post.author_id)" class="actions">
          <button type="button" @click="edit(selected.post)">编辑</button>
          <button type="button" @click="remove(selected.post)">删除</button>
        </div>
        <h3>回复</h3><p v-if="!selected.replies.length" class="muted">暂无回复。</p>
        <article v-for="reply in selected.replies" :key="reply.id" class="reply">
          <span class="meta">{{ author(reply.author_id) }}</span><p class="body">{{ reply.content }}</p>
          <button v-if="canModify(reply.author_id)" type="button" @click="removeReply(reply)">删除回复</button>
        </article>
        <button v-if="hasMoreReplies" type="button" :disabled="replyLoading" @click="loadMoreReplies">
          {{ replyLoading ? '加载中…' : '加载更多回复' }}
        </button>
        <form @submit.prevent="submitReply"><label for="reply-content">回复内容</label>
          <textarea id="reply-content" v-model="replyText" maxlength="20000" rows="3" />
          <button type="submit" :disabled="busy || !replyText.trim()">发表回复</button>
        </form>
      </article>
      <template v-else>
        <p v-if="!items.length" class="muted">{{ kind === 'forum' ? '暂无帖子。' : '暂无公告。' }}</p>
        <article v-for="item in items" :key="item.id" class="item">
          <button v-if="kind === 'forum'" type="button" class="item-title" @click="open(item.id)">{{ item.title }}</button>
          <h3 v-else>{{ item.title }}</h3>
          <span class="meta">{{ author(item.author_id) }}</span>
          <p class="body">{{ item.content }}</p>
          <div v-if="kind === 'forum' ? canModify(item.author_id) : canManage" class="actions">
            <button type="button" :disabled="busy" @click="edit(item)">编辑</button><button type="button" :disabled="busy" @click="remove(item)">删除</button>
          </div>
        </article>
        <button v-if="hasMoreItems" type="button" :disabled="pageLoading" @click="loadMoreItems">
          {{ pageLoading ? '加载中…' : `加载更多${kind === 'forum' ? '帖子' : '公告'}` }}
        </button>
      </template>
      <form v-if="!selected && kind === 'forum'" class="editor" @submit.prevent="submit">
        <h3>{{ editId ? '编辑' : '发布' }}帖子</h3>
        <label for="content-title">标题</label><input id="content-title" v-model.trim="formTitle" maxlength="200" />
        <label for="content-body">内容</label><textarea id="content-body" v-model="formContent" maxlength="20000" rows="4" />
        <div class="actions"><button type="submit" :disabled="busy || !formTitle || !formContent.trim()">{{ busy ? '保存中…' : '保存' }}</button>
          <button v-if="editId" type="button" @click="resetForm">取消编辑</button></div>
      </form>
    </template>
    <PrismOptionsDialog
      v-if="kind === 'announcement' && canManage && !blocked"
      :model-value="announcementDialogOpen"
      :title="editId ? '编辑公告' : '发布公告'"
      :busy="busy"
      @update:model-value="onAnnouncementDialogUpdate"
    >
      <form id="announcement-editor-form" class="dialog-editor" @submit.prevent="submit">
        <p v-if="error" class="error" role="alert">{{ error }}</p>
        <label for="content-title">标题</label>
        <input id="content-title" v-model.trim="formTitle" :disabled="busy" maxlength="200" />
        <label for="content-body">内容</label>
        <textarea id="content-body" v-model="formContent" :disabled="busy" maxlength="20000" rows="5" />
      </form>
      <template #footer>
        <ElButton :disabled="busy" @click="closeAnnouncementDialog">取消</ElButton>
        <ElButton type="primary" :disabled="busy || !formTitle || !formContent.trim()" @click="submit">
          {{ busy ? '保存中…' : '保存' }}
        </ElButton>
      </template>
    </PrismOptionsDialog>
    <ElDialog
      v-if="kind === 'announcement' && canManage && !blocked"
      :model-value="confirmingDiscard"
      title="放弃未保存的草稿？"
      width="min(420px, calc(100vw - 32px))"
      align-center
      append-to-body
      :show-close="false"
      :close-on-click-modal="false"
      @update:model-value="onDiscardVisibilityChange"
    >
      <p>这份公告草稿尚未保存。</p>
      <template #footer>
        <ElButton data-action="keep-announcement-draft" @click="finishDiscard(false)">继续编辑</ElButton>
        <ElButton type="danger" plain data-action="discard-announcement-draft" @click="finishDiscard(true)">放弃草稿</ElButton>
      </template>
    </ElDialog>
  </section>
</template>
<script setup lang="ts">
import { computed, inject, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { matchedRouteKey, onBeforeRouteLeave } from 'vue-router'
import { ElButton } from 'element-plus/es/components/button/index'
import { ElDialog } from 'element-plus/es/components/dialog/index'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import { getToken } from '@/utils/token'
import {
  createEnterpriseAnnouncement, createEnterprisePost, deleteEnterpriseAnnouncement, deleteEnterprisePost,
  deleteEnterpriseReply, getEnterprisePost, listEnterpriseAnnouncements, listEnterprisePosts, replyEnterprisePost,
  updateEnterpriseAnnouncement, updateEnterprisePost, type EnterpriseContent, type EnterpriseDirectoryMember,
  type EnterpriseReply,
} from '@/api/enterprise'

const props = defineProps<{ enterpriseId: number; kind: 'forum' | 'announcement'; canManage: boolean;
  currentUserId: number; directory: EnterpriseDirectoryMember[] }>()
const emit = defineEmits<{ (event: 'access-lost'): void }>()
const items = ref<EnterpriseContent[]>([])
const selected = ref<{ post: EnterpriseContent; replies: EnterpriseReply[] } | null>(null)
const loading = ref(false), busy = ref(false), blocked = ref(false), error = ref('')
const pageLoading = ref(false), replyLoading = ref(false), hasMoreItems = ref(false), hasMoreReplies = ref(false)
const notice = ref('')
const editId = ref<number | null>(null), formTitle = ref(''), formContent = ref(''), replyText = ref('')
const announcementDialogOpen = ref(false)
const savedEditor = ref<{ editId: number | null; title: string; content: string }>({ editId: null, title: '', content: '' })
const announcementDirty = computed(() =>
  props.kind === 'announcement'
  && props.canManage
  && !blocked.value
  && (formTitle.value !== savedEditor.value.title || formContent.value !== savedEditor.value.content),
)
const confirmingDiscard = ref(false)
let resolveDiscard: ((discard: boolean) => void) | null = null
let scopeToken: string | null = null
let generation = 0
let detailGeneration = 0
let announcementAuthority = 0
const pendingKeys = new Map<string, string>()
async function pendingKey(userId: number, companyId: number, action: string, content: string[]) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(content)))
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
  const storageKey = `prism:pending-community:${userId}:${companyId}:${action}:${hash}`
  let id = pendingKeys.get(storageKey)
  try { id ||= sessionStorage.getItem(storageKey) || undefined } catch { /* 降级为本页内重试。 */ }
  if (!id) {
    id = crypto.randomUUID()
    try { sessionStorage.setItem(storageKey, id) } catch { /* 浏览器禁用存储时无法跨刷新重试。 */ }
  }
  pendingKeys.set(storageKey, id)
  return { storageKey, id }
}
function clearPendingKey(storageKey: string) {
  pendingKeys.delete(storageKey)
  try { sessionStorage.removeItem(storageKey) } catch { /* 不影响已确认的写入。 */ }
}
const title = () => props.kind === 'forum' ? '企业论坛' : '企业公告'
const author = (id: number) => props.directory.find(item => item.user_id === id)?.display_name || `成员 ${id}`
const canModify = (id: number) => props.canManage || id === props.currentUserId
function resetForm() {
  editId.value = null
  formTitle.value = ''
  formContent.value = ''
  savedEditor.value = { editId: null, title: '', content: '' }
}
function finishDiscard(discard: boolean) {
  const resolve = resolveDiscard
  resolveDiscard = null
  confirmingDiscard.value = false
  resolve?.(discard)
}
function onDiscardVisibilityChange(visible: boolean) {
  if (!visible) finishDiscard(false)
}
function mayLeave(): boolean | Promise<boolean> {
  if (props.kind !== 'announcement') return true
  if (scopeToken !== getToken()) return true
  if (busy.value) return false
  if (!announcementDirty.value) return true
  if (resolveDiscard) return false
  return new Promise<boolean>(resolve => {
    resolveDiscard = resolve
    confirmingDiscard.value = true
  })
}
defineExpose({ mayLeave })
function closeAnnouncementDialog() {
  if (busy.value) return
  announcementDialogOpen.value = false
  if (!blocked.value) error.value = ''
}
function onAnnouncementDialogUpdate(visible: boolean) {
  if (visible) announcementDialogOpen.value = true
  else closeAnnouncementDialog()
}
function closePost() { ++detailGeneration; selected.value = null; replyText.value = ''; replyLoading.value = false; notice.value = '' }
function failed(cause: unknown, message: string) {
  const code = typeof cause === 'object' && cause !== null && 'code' in cause ? Number(cause.code) : 0
  if ((code >= 40300 && code < 40500) || code === 403 || code === 404) {
    ++generation; ++detailGeneration
    announcementDialogOpen.value = false; finishDiscard(false); pendingKeys.clear()
    items.value = []; selected.value = null; replyText.value = ''; notice.value = ''; resetForm()
    hasMoreItems.value = false; hasMoreReplies.value = false; pageLoading.value = false; replyLoading.value = false
    blocked.value = true; loading.value = false; error.value = '企业内容权限已变化，请刷新企业列表。'
    emit('access-lost')
  } else error.value = message
}
async function load() {
  const current = ++generation, id = props.enterpriseId, kind = props.kind, userId = props.currentUserId, token = getToken()
  const isCurrent = () => current === generation && props.enterpriseId === id && props.currentUserId === userId
    && props.kind === kind && token === getToken()
  loading.value = true; pageLoading.value = false; error.value = ''; notice.value = ''
  try {
    const result = kind === 'forum' ? await listEnterprisePosts(id) : await listEnterpriseAnnouncements(id)
    if (isCurrent()) { items.value = result.items; hasMoreItems.value = result.items.length === 50 }
  } catch (cause) { if (isCurrent()) failed(cause, '内容加载失败，请重试。') }
  finally { if (current === generation) loading.value = false }
}
async function loadMoreItems() {
  const lastId = items.value.at(-1)?.id, current = generation, id = props.enterpriseId, kind = props.kind
  const userId = props.currentUserId, token = getToken()
  const isCurrent = () => current === generation && props.enterpriseId === id && props.currentUserId === userId
    && props.kind === kind && token === getToken()
  if (!lastId || pageLoading.value || !hasMoreItems.value) return
  pageLoading.value = true
  try {
    const result = kind === 'forum' ? await listEnterprisePosts(id, lastId) : await listEnterpriseAnnouncements(id, lastId)
    if (isCurrent()) {
      const existing = new Set(items.value.map(item => item.id))
      items.value.push(...result.items.filter(item => !existing.has(item.id)))
      hasMoreItems.value = result.items.length === 50
    }
  } catch (cause) { if (isCurrent()) failed(cause, '加载更多内容失败，请重试。') }
  finally { if (current === generation) pageLoading.value = false }
}
async function open(id: number) {
  const current = generation, detail = ++detailGeneration, company = props.enterpriseId
  replyLoading.value = false; notice.value = ''
  try {
    const result = await getEnterprisePost(company, id)
    if (current === generation && detail === detailGeneration) {
      selected.value = result; hasMoreReplies.value = result.replies.length === 100; error.value = ''
    }
  } catch (cause) { if (current === generation && detail === detailGeneration) failed(cause, '帖子加载失败，请重试。') }
}
async function loadMoreReplies() {
  const postId = selected.value?.post.id, after = selected.value?.replies.at(-1)?.id
  const current = generation, detail = detailGeneration, company = props.enterpriseId
  if (!postId || !after || replyLoading.value || !hasMoreReplies.value) return
  replyLoading.value = true
  try {
    const result = await getEnterprisePost(company, postId, after)
    if (current === generation && detail === detailGeneration && selected.value?.post.id === postId) {
      const existing = new Set(selected.value.replies.map(reply => reply.id))
      selected.value.replies.push(...result.replies.filter(reply => !existing.has(reply.id)))
      hasMoreReplies.value = result.replies.length === 100
    }
  } catch (cause) { if (current === generation && detail === detailGeneration) failed(cause, '加载更多回复失败，请重试。') }
  finally { if (current === generation && detail === detailGeneration) replyLoading.value = false }
}
async function openAnnouncementCreate() {
  if (props.kind !== 'announcement' || !props.canManage || blocked.value || busy.value) return
  if (editId.value !== null) {
    if (announcementDirty.value) {
      const current = generation, company = props.enterpriseId, userId = props.currentUserId, token = getToken()
      if (!await mayLeave()) return
      if (current !== generation || props.enterpriseId !== company || props.currentUserId !== userId
        || props.kind !== 'announcement' || !props.canManage || blocked.value || busy.value || token !== getToken()) return
    }
    resetForm()
  }
  error.value = ''
  announcementDialogOpen.value = true
}
async function edit(item: EnterpriseContent) {
  if (props.kind === 'forum') {
    ++detailGeneration; selected.value = null; editId.value = item.id; formTitle.value = item.title; formContent.value = item.content
    return
  }
  if (!props.canManage || blocked.value || busy.value) return
  if (editId.value === item.id) {
    if (!announcementDirty.value) {
      formTitle.value = item.title
      formContent.value = item.content
      savedEditor.value = { editId: item.id, title: item.title, content: item.content }
    }
    error.value = ''
    announcementDialogOpen.value = true
    return
  }
  if (announcementDirty.value) {
    const current = generation, company = props.enterpriseId, userId = props.currentUserId, token = getToken()
    if (!await mayLeave()) return
    if (current !== generation || props.enterpriseId !== company || props.currentUserId !== userId
      || props.kind !== 'announcement' || !props.canManage || blocked.value || busy.value || token !== getToken()) return
  }
  editId.value = item.id
  formTitle.value = item.title
  formContent.value = item.content
  savedEditor.value = { editId: item.id, title: item.title, content: item.content }
  error.value = ''
  announcementDialogOpen.value = true
}
async function submit() {
  const current = generation, id = props.enterpriseId, kind = props.kind
  const userId = props.currentUserId, editing = editId.value
  const authority = announcementAuthority
  const token = getToken()
  const titleValue = formTitle.value.trim(), content = formContent.value.trim()
  if (!titleValue || !content || busy.value || blocked.value) return
  if (kind === 'announcement' && !props.canManage) return
  const isSameScope = () => current === generation
    && props.enterpriseId === id
    && props.currentUserId === userId
    && props.kind === kind
    && token === getToken()
    && !blocked.value
  const hasSameAuthority = () => kind !== 'announcement' || authority === announcementAuthority
  const canSubmitScope = () => isSameScope() && hasSameAuthority() && (kind !== 'announcement' || props.canManage)
  busy.value = true; error.value = ''
  try {
    if (editing) {
      if (kind === 'forum') await updateEnterprisePost(id, editing, titleValue, content, token)
      else await updateEnterpriseAnnouncement(id, editing, titleValue, content, token)
    } else {
      const request = await pendingKey(userId, id, kind, [titleValue, content])
      if (!canSubmitScope()) return
      if (kind === 'forum') await createEnterprisePost(id, titleValue, content, request.id, token)
      else await createEnterpriseAnnouncement(id, titleValue, content, request.id, token)
      if (canSubmitScope()) clearPendingKey(request.storageKey)
    }
    if (canSubmitScope()) {
      if (editId.value === editing && formTitle.value.trim() === titleValue && formContent.value.trim() === content) resetForm()
      busy.value = false
      if (kind === 'announcement') announcementDialogOpen.value = false
      await load()
    }
  } catch (cause) { if (canSubmitScope()) failed(cause, '保存失败，请检查权限后重试。') }
  finally {
    if (current === generation && props.enterpriseId === id && props.currentUserId === userId && props.kind === kind && hasSameAuthority()) {
      busy.value = false
    }
  }
}
async function remove(item: EnterpriseContent) {
  const isAnnouncement = props.kind === 'announcement'
  const confirmDeletion = () => window.confirm(`确定删除“${item.title}”吗？`)
  if (!isAnnouncement && !confirmDeletion()) return
  const current = generation, id = props.enterpriseId, kind = props.kind, userId = props.currentUserId
  const authority = announcementAuthority, token = getToken(), itemId = item.id
  const isCurrent = () => current === generation && props.enterpriseId === id
    && props.currentUserId === userId && props.kind === kind && token === getToken()
    && (!isAnnouncement || (Boolean(token) && token === scopeToken && props.canManage
      && !blocked.value && authority === announcementAuthority))
  if (isAnnouncement) {
    if (!isCurrent() || busy.value || !confirmDeletion()) return
    if (!isCurrent() || busy.value) return
    busy.value = true
  }
  try {
    if (kind === 'forum') await deleteEnterprisePost(id, itemId, token)
    else await deleteEnterpriseAnnouncement(id, itemId, token)
    if (!isCurrent()) return
    selected.value = null
    if (isAnnouncement) {
      busy.value = false
      if (editId.value === itemId) {
        announcementDialogOpen.value = false
        resetForm()
      }
    }
    await load()
  } catch (cause) {
    if (!isCurrent()) return
    if (isAnnouncement) busy.value = false
    failed(cause, '删除失败，请检查权限后重试。')
  }
}
async function submitReply() {
  const postId = selected.value?.post.id, content = replyText.value.trim(), current = generation, id = props.enterpriseId
  const userId = props.currentUserId
  const token = getToken()
  const detail = detailGeneration
  if (!postId || !content || busy.value) return
  busy.value = true
  try {
    const request = await pendingKey(userId, id, `reply:${postId}`, [content])
    if (current !== generation || detail !== detailGeneration || token !== getToken()) return
    const created = await replyEnterprisePost(id, postId, content, request.id, token)
    clearPendingKey(request.storageKey)
    if (current === generation && detail === detailGeneration && token === getToken() && selected.value?.post.id === postId) {
      if (replyText.value.trim() === content) replyText.value = ''
      if (hasMoreReplies.value) notice.value = '回复已发表，继续加载回复可查看。'
      else if (!selected.value.replies.some(item => item.id === created.id)) selected.value.replies.push(created)
    }
  } catch (cause) { if (current === generation && token === getToken()) failed(cause, '回复失败，请重试。') }
  finally { if (current === generation) busy.value = false }
}
async function removeReply(reply: EnterpriseReply) {
  if (!window.confirm('确定删除这条回复吗？')) return
  const current = generation, detail = detailGeneration, id = props.enterpriseId
  const token = getToken()
  try {
    await deleteEnterpriseReply(id, reply.post_id, reply.id, token)
    if (current === generation && detail === detailGeneration && token === getToken() && selected.value?.post.id === reply.post_id) {
      await open(reply.post_id)
    }
  } catch (cause) { if (current === generation && token === getToken()) failed(cause, '删除回复失败，请重试。') }
}
watch(() => [props.enterpriseId, props.kind, props.currentUserId] as const, () => {
  ++generation; ++detailGeneration; blocked.value = false
  scopeToken = getToken()
  announcementDialogOpen.value = false; finishDiscard(false)
  busy.value = false; pendingKeys.clear()
  items.value = []; selected.value = null; replyText.value = ''; notice.value = ''; resetForm()
  hasMoreItems.value = false; hasMoreReplies.value = false; pageLoading.value = false; replyLoading.value = false; void load()
}, { immediate: true, flush: 'sync' })
watch(() => props.canManage, (allowed) => {
  if (props.kind === 'announcement' && !allowed) {
    ++announcementAuthority
    busy.value = false
    announcementDialogOpen.value = false
    finishDiscard(false)
    resetForm()
    pendingKeys.clear()
  }
}, { flush: 'sync' })
function beforeUnload(event: BeforeUnloadEvent) {
  if (props.kind !== 'announcement' || scopeToken !== getToken() || !announcementDirty.value) return
  event.preventDefault()
  event.returnValue = ''
}
function clearExpiredSession() {
  if (props.kind !== 'announcement') return
  scopeToken = null
  ++generation; ++detailGeneration
  announcementDialogOpen.value = false; finishDiscard(false)
  busy.value = false; pendingKeys.clear()
  items.value = []; selected.value = null; replyText.value = ''; notice.value = ''; resetForm()
  hasMoreItems.value = false; hasMoreReplies.value = false; pageLoading.value = false; replyLoading.value = false
  blocked.value = true
}
if (inject(matchedRouteKey, null)) onBeforeRouteLeave(mayLeave)
onMounted(() => {
  window.addEventListener('beforeunload', beforeUnload)
  window.addEventListener('prism:auth-expired', clearExpiredSession)
})
onBeforeUnmount(() => {
  ++generation; ++detailGeneration
  finishDiscard(false)
  window.removeEventListener('beforeunload', beforeUnload)
  window.removeEventListener('prism:auth-expired', clearExpiredSession)
})
</script>
<style scoped>
.community-card { background: #fff; border: 1px solid #e9eaf3; border-radius: 14px; padding: 20px; }
.head, .head-actions, .actions { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
h2 { font-size: 17px; margin: 0; } h3 { font-size: 15px; margin: 14px 0 8px; }
button, input, textarea { font: inherit; border: 1px solid #d9ddeb; background: #fff; border-radius: 8px; padding: 8px 10px; color: inherit; }
button { cursor: pointer; } button:disabled { opacity: .5; cursor: default; }.item { padding: 16px 0; border-bottom: 1px solid #edf0f6; }
.item-title { border: 0; padding: 0; font-size: 15px; font-weight: 600; color: #424cc5; text-align: left; }.meta, .muted { color: #69718a; font-size: 13px; }
.body { white-space: pre-wrap; word-break: break-word; line-height: 1.6; }.reply { border-top: 1px solid #edf0f6; padding: 10px 0; }
.editor, form { display: flex; flex-direction: column; gap: 8px; margin-top: 20px; }
.dialog-editor { margin-top: 0; min-width: 0; }
.dialog-editor input, .dialog-editor textarea { width: 100%; box-sizing: border-box; }
label { font-size: 13px; } textarea { resize: vertical; }
.actions { justify-content: flex-start; }.error { color: #a23434; }.detail > button { margin-bottom: 6px; }
</style>
