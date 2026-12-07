import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import ElementPlus from 'element-plus'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useUserStore } from '@/stores/user'

const projectApi = vi.hoisted(() => ({ getProjectDetail: vi.fn(), getAuditSourceArchiveResult: vi.fn(), deleteSourceRevision: vi.fn(), deleteProject: vi.fn(), downloadProjectSource: vi.fn(), uploadAuditSourceArchive: vi.fn() }))
const fileApi = vi.hoisted(() => ({ list: vi.fn(), getDetail: vi.fn(), update: vi.fn(), downloadBinary: vi.fn(), upload: vi.fn(), uploadFolder: vi.fn(), listVersions: vi.fn(), getVersion: vi.fn(), restoreVersion: vi.fn() }))
const membersApi = vi.hoisted(() => ({ listProjectMembers: vi.fn(), searchProjectMemberCandidates: vi.fn(), addProjectMember: vi.fn(), updateProjectMemberRole: vi.fn(), removeProjectMember: vi.fn() }))
const router = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn() }))
const routeData = vi.hoisted(() => ({ params: { id: '162', projectId: '999', fileId: '1892' } }))
const confirm = vi.hoisted(() => vi.fn().mockResolvedValue(true))
vi.mock('@/api/project', () => projectApi)
vi.mock('@/api/codeFile', () => fileApi)
vi.mock('@/api/projectMember', () => membersApi)
vi.mock('vue-router', async (importOriginal) => {
  const { reactive } = await import('vue')
  const route = reactive(routeData)
  return { ...await importOriginal<typeof import('vue-router')>(), useRoute: () => route, useRouter: () => router }
})
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), warning: vi.fn(), info: vi.fn() } }))
vi.mock('@/components/editor/MonacoEditor.vue', () => ({ default: { props: ['readonly'], template: '<textarea class="editor-probe" :readonly="readonly" />' } }))
import ProjectDetail from './ProjectDetail.vue'
import CodeEditor from '../code/CodeEditor.vue'
import VersionHistory from '../code/VersionHistory.vue'
import CodeFileList from '../code/CodeFileList.vue'

const fullPermissions = ['project:view', 'file:view', 'file:upload', 'file:edit', 'file:download', 'project:delete', 'project:member:manage']
const reviewer = { id: 2, user_id: 104, username: 'qa_reviewer', role_in_project: 'reviewer', create_time: '2026-09-07T00:00:00' }
const project = (write: boolean) => ({ id: 162, project_name: '权限挂载项目', language: 'python', file_count: 1, source_mode: 'files', can_update: write, can_delete: write, can_execute: true, recent_tasks: [], source_revisions: [], status: 'active', create_time: '2026-09-07T00:00:00', update_time: '2026-09-07T00:00:00' })
const file = { id: 1892, project_id: 162, file_name: 'qa.py', content: 'print(1)', language: 'python', version_no: 1, is_binary: 0, size_bytes: 8, update_time: '2026-09-07T00:00:00' }
let wrapper: VueWrapper
let pinia: ReturnType<typeof createPinia>
function render(component: object) {
  if (component === VersionHistory) {
    const user = useUserStore()
    if (!user.token) user.token = 'version-fixture'
    if (!user.profile) user.profile = { id: 11 } as never
    localStorage.setItem('review_token', user.token)
  }
  wrapper = mount(component, { attachTo: document.body, global: { plugins: [ElementPlus, pinia], stubs: {
    AiPromptModal: { props: ['modelValue'], template: '<div class="ai-modal" :data-visible="modelValue" />' },
    SecurityScanModal: {
      props: ['modelValue', 'initialResult'],
      template: '<div class="scan-modal" :data-visible="modelValue" :data-initial-summary="initialResult?.summary" :data-previous-run-retained="initialResult?.previous_run_retained" />',
    },
    MonacoEditor: { props: ['readonly'], template: '<textarea class="editor-probe" :readonly="readonly" />' },
  } } })
  return wrapper
}
function buttons(label: string) { return wrapper.findAll('button').filter(item => item.text() === label) }
function button(label: string) { const found = buttons(label)[0]; if (!found) throw Error(`缺少按钮 ${label}`); return found }
function uploadChoice(label: string) {
  const options = Array.from(document.body.querySelectorAll<HTMLButtonElement>('.project-upload-options button'))
  const found = options.find(item => item.textContent?.trim() === label)
  if (!found) throw Error('缺少上传方式 ' + label)
  return found
}
// 页面和 Element Plus 按钮/表格/对话框真实挂载；只隔离网络与 Monaco/模型模态框。
function handlers() { return wrapper.vm as unknown as Record<string, (...args: never[]) => Promise<void>> }
beforeEach(() => {
  routeData.params.fileId = '1892'; routeData.params.projectId = '999'
  confirm.mockReset().mockResolvedValue(true)
  pinia = createPinia(); setActivePinia(pinia)
  useUserStore().permissions = new Set(fullPermissions)
  projectApi.getProjectDetail.mockResolvedValue(project(true))
  membersApi.listProjectMembers.mockResolvedValue([reviewer])
  membersApi.searchProjectMemberCandidates.mockResolvedValue([{ id: 105, username: 'candidate105', nickname: '候选账号' }])
  fileApi.list.mockResolvedValue({ items: [file], total: 1 })
  fileApi.getDetail.mockResolvedValue({ ...file })
  fileApi.listVersions.mockResolvedValue({ items: [{ version_no: 1, create_time: file.update_time }], total: 1 })
  fileApi.getVersion.mockResolvedValue({ content: 'print(1)', version_no: 1 })
  fileApi.update.mockResolvedValue({ version_no: 2 })
  fileApi.upload.mockResolvedValue({ quarantined: false })
  fileApi.uploadFolder.mockResolvedValue({ success_count: 1, fail_count: 0 })
  projectApi.downloadProjectSource.mockResolvedValue(new Blob(['qa']))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  URL.createObjectURL = vi.fn(() => 'blob:qa'); URL.revokeObjectURL = vi.fn()
})
afterEach(() => { wrapper?.unmount(); document.body.innerHTML = ''; localStorage.removeItem('review_token') })

describe('项目详情资源角色与 RBAC 求交', () => {
  it.each([false, undefined])('R3 可读但不可执行项目隐藏安全审计，直接打开无效 %s', async (canExecute) => {
    useUserStore().permissions.add('security:scan')
    projectApi.getProjectDetail.mockResolvedValue({ ...project(false), can_execute: canExecute })
    render(ProjectDetail); await flushPromises()
    expect(buttons('🛡 安全审计')).toHaveLength(0)
    await handlers().openSecurityScan()
    expect(wrapper.get('.scan-modal').attributes('data-visible')).toBe('false')
    expect(buttons('下载源码').length).toBeGreaterThan(0)
  })

  it('R3 添加与更改成员角色提供只读成员并用中文显示', async () => {
    membersApi.listProjectMembers.mockResolvedValue([{ ...reviewer, role_in_project: 'viewer' }])
    render(ProjectDetail); await flushPromises()
    await wrapper.get('#tab-members').trigger('click')
    expect(wrapper.text()).toContain('只读成员')
    await button('添加成员').trigger('click'); await flushPromises()
    const options = wrapper.findAllComponents({ name: 'ElOption' })
    expect(options.filter(option => option.props('value') === 'viewer')).toHaveLength(2)
  })

  it('R3 负责人可通过现有成员接口添加和设置 viewer，发送原角色字段', async () => {
    render(ProjectDetail); await flushPromises()
    await wrapper.get('#tab-members').trigger('click')
    await button('添加成员').trigger('click'); await flushPromises()
    const vm = wrapper.vm as any
    await vm.searchMemberCandidates('candidate')
    vm.addForm.user_id = 105
    vm.addForm.role_in_project = 'viewer'
    await vm.submitAddMember()
    expect(membersApi.addProjectMember).toHaveBeenCalledWith(162, { user_id: 105, role_in_project: 'viewer' })
    await vm.handleChangeRole(104, 'viewer')
    expect(membersApi.updateProjectMemberRole).toHaveBeenCalledWith(162, 104, { role_in_project: 'viewer' })
  })

  it('R3 viewer 即使全局 file:edit 存在仍以项目写能力保持编辑器只读', async () => {
    projectApi.getProjectDetail.mockResolvedValue({ ...project(false), can_execute: false })
    render(CodeEditor); await flushPromises()
    expect((wrapper.vm as any).canEdit).toBe(false)
    expect(wrapper.get('.editor-probe').attributes('readonly')).toBeDefined()
    await handlers().handleSave()
    expect(fileApi.update).not.toHaveBeenCalled()
  })

  it('项目负责人可在详情确认删除，成功后返回项目列表', async () => {
    const user = useUserStore()
    user.token = 'owner-session'
    user.profile = { id: 103, username: 'owner103', roles: [], permissions: fullPermissions, is_first_login: false } as never
    render(ProjectDetail); await flushPromises()
    await button('删除项目').trigger('click'); await flushPromises()
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('权限挂载项目'), '删除项目', expect.any(Object))
    expect(projectApi.deleteProject).toHaveBeenCalledExactlyOnceWith(162)
    expect(router.push).toHaveBeenCalledWith('/projects')
  })

  it.each(['取消', '撤权', '换账号'] as const)('删除确认后%s不提交项目删除', async (scenario) => {
    const user = useUserStore()
    user.token = 'owner-session'
    user.profile = { id: 103, username: 'owner103', roles: [], permissions: fullPermissions, is_first_login: false } as never
    let resolve!: (value: boolean) => void
    let reject!: (reason: unknown) => void
    confirm.mockReturnValueOnce(new Promise((ok, no) => { resolve = ok; reject = no }))
    render(ProjectDetail); await flushPromises()
    await button('删除项目').trigger('click')
    if (scenario === '取消') reject('cancel')
    else {
      if (scenario === '撤权') user.permissions = new Set(['project:view'])
      else user.token = 'different-session'
      resolve(true)
    }
    await flushPromises()
    expect(projectApi.deleteProject).not.toHaveBeenCalled()
  })

  it('确认内容对应的项目发生变化时不删除另一个目标', async () => {
    const user = useUserStore()
    user.token = 'owner-session'
    user.profile = { id: 103 } as never
    let resolve!: (value: boolean) => void
    confirm.mockReturnValueOnce(new Promise(ok => { resolve = ok }))
    render(ProjectDetail); await flushPromises()
    await button('删除项目').trigger('click')
    const state = wrapper.vm as unknown as { project: ReturnType<typeof project> }
    state.project.id = 999
    state.project.project_name = '另一个项目'
    resolve(true); await flushPromises()
    expect(projectApi.deleteProject).not.toHaveBeenCalled()
  })

  it('删除完成前换账号，旧成功回执不导航新账号', async () => {
    const user = useUserStore()
    user.token = 'owner-session'
    user.profile = { id: 103 } as never
    let resolve!: () => void
    projectApi.deleteProject.mockReturnValueOnce(new Promise<void>(ok => { resolve = ok }))
    render(ProjectDetail); await flushPromises()
    await button('删除项目').trigger('click'); await flushPromises()
    expect(projectApi.deleteProject).toHaveBeenCalledExactlyOnceWith(162)
    user.token = 'new-account-session'
    resolve(); await flushPromises()
    expect(router.push).not.toHaveBeenCalled()
  })
  it('reviewer 隐藏全部写入口，保留合法下载和 AI 修复手册，直接调用写 handler 无效', async () => {
    projectApi.getProjectDetail.mockResolvedValue(project(false))
    render(ProjectDetail); await flushPromises()
    for (const label of ['上传', '上传文件', '上传文件夹', '上传审计包', '添加成员', '移除', '🛡 安全审计']) expect(buttons(label)).toHaveLength(0)
    expect(wrapper.find('#pane-members .el-select').exists()).toBe(false)
    await button('下载源码').trigger('click'); await flushPromises()
    expect(projectApi.downloadProjectSource).toHaveBeenCalledExactlyOnceWith(162)
    await button('AI 修复手册').trigger('click'); await flushPromises()
    expect(wrapper.get('.ai-modal').attributes('data-visible')).toBe('true')
    await handlers().submitAddMember()
    await handlers().handleChangeRole(104 as never, 'owner' as never)
    await handlers().handleRemoveMember(reviewer as never)
    await handlers().removeRevision({ id: 1, revision_no: 1 } as never)
    for (const input of wrapper.findAll('input[type=file]')) {
      Object.defineProperty(input.element, 'files', { configurable: true, value: [new File(['print(1)'], 'qa.py')] })
      await input.trigger('change')
    }
    await flushPromises()
    for (const request of [fileApi.upload, fileApi.uploadFolder, projectApi.uploadAuditSourceArchive, projectApi.deleteSourceRevision, membersApi.addProjectMember, membersApi.updateProjectMemberRole, membersApi.removeProjectMember]) expect(request).not.toHaveBeenCalled()
    expect(confirm).not.toHaveBeenCalled()
  })

  it('owner 具备对应权限时真实按钮能上传、添加成员、修改角色和移除', async () => {
    render(ProjectDetail); await flushPromises()
    expect(buttons('上传')).toHaveLength(1)
    expect(buttons('上传文件')).toHaveLength(0)
    await wrapper.get('#tab-members').trigger('click')
    await button('添加成员').trigger('click'); await flushPromises()
    await handlers().searchMemberCandidates('candidate' as never)
    await flushPromises()
    expect(membersApi.searchProjectMemberCandidates).toHaveBeenCalledExactlyOnceWith(162, 'candidate')
    const memberSelect = wrapper.findAllComponents({ name: 'ElSelect' }).find((item) => item.props('remote') === true)
    expect(memberSelect).toBeDefined()
    if (!memberSelect) throw new Error('缺少远程成员搜索框')
    memberSelect.vm.$emit('update:modelValue', 105)
    memberSelect.vm.$emit('change', 105)
    await flushPromises()
    await button('确认添加').trigger('click'); await flushPromises()
    expect(membersApi.addProjectMember).toHaveBeenCalledExactlyOnceWith(162, { user_id: 105, role_in_project: 'reviewer' })
    const select = wrapper.find('#pane-members').findComponent({ name: 'ElSelect' })
    select.vm.$emit('change', 'owner'); await flushPromises()
    expect(membersApi.updateProjectMemberRole).toHaveBeenCalledExactlyOnceWith(162, 104, { role_in_project: 'owner' })
    await button('移除').trigger('click'); await flushPromises()
    expect(membersApi.removeProjectMember).toHaveBeenCalledExactlyOnceWith(162, 104)
    await wrapper.get('#tab-files').trigger('click')
    const input = wrapper.findAll('input[type=file]')[0]
    const picker = vi.spyOn(input.element as HTMLInputElement, 'click').mockImplementation(() => {})
    await button('上传').trigger('click')
    expect(document.body.querySelector('.project-upload-options')?.textContent).not.toContain('上传审计包')
    uploadChoice('上传文件').click()
    expect(picker).toHaveBeenCalledOnce()
    expect(fileApi.upload).not.toHaveBeenCalled()
    Object.defineProperty(input.element, 'files', { configurable: true, value: [new File(['print(1)'], 'qa.py')] })
    await input.trigger('change'); await flushPromises()
    expect(fileApi.upload).toHaveBeenCalledOnce()
  })

  it.each([
    ['files', 1, true],
    ['audit_archive', 1, true],
    ['audit_archive', 0, false],
  ] as const)('源码副本与代码文件分别显示，保留唯一下载入口（%s，%i 个入库文件）', async (sourceMode, fileCount, showFiles) => {
    fileApi.list.mockClear()
    projectApi.getProjectDetail.mockResolvedValue({
      ...project(true),
      source_mode: sourceMode,
      active_file_count: fileCount,
      source_archive: sourceMode === 'audit_archive'
        ? { original_filename: 'fixture.zip', max_compression_ratio: 1, malware_status: 'clean' }
        : null,
      source_revisions: [{ id: 7, revision_no: 1, repaired_files: ['src/repaired.py'] }],
    })

    render(ProjectDetail); await flushPromises()
    await wrapper.get('#tab-files').trigger('click'); await flushPromises()

    expect(wrapper.text()).toContain('src/repaired.py')
    expect(wrapper.findComponent(CodeFileList).exists()).toBe(showFiles)
    expect(fileApi.list).toHaveBeenCalledTimes(showFiles ? 1 : 0)
    expect(buttons('下载源码')).toHaveLength(1)
  })

  it('owner 被撤回动作权限也不可管理成员、上传、下载或删除副本', async () => {
    useUserStore().permissions = new Set(['project:view', 'file:view'])
    projectApi.getProjectDetail.mockResolvedValue({ ...project(true), source_revisions: [{ id: 7, revision_no: 1, repaired_files: ['qa.py'] }] })
    render(ProjectDetail); await flushPromises()
    for (const label of ['上传', '上传文件', '上传文件夹', '添加成员', '移除', '下载源码', '删除']) expect(buttons(label)).toHaveLength(0)
    await handlers().handleDownloadSource(); await handlers().removeRevision({ id: 7, revision_no: 1 } as never)
    expect(projectApi.downloadProjectSource).not.toHaveBeenCalled(); expect(confirm).not.toHaveBeenCalled()
  })

  it('owner 可以上传文件夹、空项目审计包，以及确认删除自己的源码修复副本', async () => {
    projectApi.getProjectDetail.mockResolvedValue({ ...project(true), file_count: 0, source_revisions: [{ id: 7, revision_no: 1, repaired_files: ['qa.py'] }] })
    projectApi.uploadAuditSourceArchive.mockResolvedValue({ malware_status: 'clean', file_count: 1 })
    render(ProjectDetail); await flushPromises()
    await wrapper.get('#tab-files').trigger('click')
    const inputs = wrapper.findAll('input[type=file]')
    for (const [index, label, filename] of [[1, '上传文件夹', 'qa.py'], [2, '上传审计包', 'qa.zip']] as const) {
      const picker = vi.spyOn(inputs[index].element as HTMLInputElement, 'click').mockImplementation(() => {})
      await button('上传').trigger('click')
      uploadChoice(label).click()
      expect(picker).toHaveBeenCalledOnce()
      Object.defineProperty(inputs[index].element, 'files', { configurable: true, value: [new File(['qa'], filename)] })
      await inputs[index].trigger('change'); await flushPromises()
    }
    expect(fileApi.uploadFolder).toHaveBeenCalledExactlyOnceWith(162, expect.any(Array))
    expect(projectApi.uploadAuditSourceArchive).toHaveBeenCalledExactlyOnceWith(162, expect.any(File))
    await button('删除').trigger('click'); await flushPromises()
    expect(projectApi.deleteSourceRevision).toHaveBeenCalledExactlyOnceWith(162, 7)
  })

  it('项目成员首次读取失败显示重试，仅空响应显示暂无成员', async () => {
    membersApi.listProjectMembers.mockRejectedValueOnce(new Error('暂时不可用')).mockResolvedValue([])
    render(ProjectDetail); await flushPromises()
    await wrapper.get('#tab-members').trigger('click')
    expect(wrapper.text()).toContain('成员读取失败')
    expect(wrapper.text()).not.toContain('暂无成员')
    await button('重试成员').trigger('click'); await flushPromises()
    expect(membersApi.listProjectMembers.mock.calls).toEqual([[162], [162]])
    expect(wrapper.text()).toContain('暂无成员')
    expect(buttons('重试成员')).toHaveLength(0)
  })

  it('详情权限重新验证成功后重读失效的成员列表', async () => {
    let resolveFirstMembers!: (value: typeof reviewer[]) => void
    projectApi.getProjectDetail.mockRejectedValueOnce({ response: { status: 403 } })
    membersApi.listProjectMembers
      .mockReturnValueOnce(new Promise(resolve => { resolveFirstMembers = resolve }))
      .mockResolvedValue([{ ...reviewer, username: '重新验证后的项目成员' }])
    render(ProjectDetail); await flushPromises()
    resolveFirstMembers([{ ...reviewer, username: '已失效的旧成员' }]); await flushPromises()
    await button('重试读取').trigger('click'); await flushPromises()
    await wrapper.get('#tab-members').trigger('click')
    expect(membersApi.listProjectMembers.mock.calls).toEqual([[162], [162]])
    expect(wrapper.text()).toContain('重新验证后的项目成员')
    expect(wrapper.text()).not.toContain('已失效的旧成员')
  })

  it('成员列表拒绝迟到的旧账号快照', async () => {
    const user = useUserStore()
    user.token = 'owner-session'
    user.profile = { id: 103 } as never
    let resolveOldMembers!: (value: typeof reviewer[]) => void
    membersApi.listProjectMembers
      .mockReturnValueOnce(new Promise(resolve => { resolveOldMembers = resolve }))
      .mockResolvedValue([{ ...reviewer, username: '当前账号成员' }])
    render(ProjectDetail); await flushPromises()
    await wrapper.get('#tab-members').trigger('click')
    user.token = 'new-account-session'
    user.profile = { id: 106 } as never
    await flushPromises()
    expect(wrapper.text()).toContain('当前账号成员')
    resolveOldMembers([{ ...reviewer, username: '旧账号成员' }])
    await flushPromises()
    expect(wrapper.text()).not.toContain('旧账号成员')
  })

  it('打开上传选择器后切换账号不提交旧选择', async () => {
    const user = useUserStore()
    user.token = 'owner-session'
    user.profile = { id: 103 } as never
    render(ProjectDetail); await flushPromises()
    await wrapper.get('#tab-files').trigger('click')
    const input = wrapper.get<HTMLInputElement>('input[type=file]')
    const picker = vi.spyOn(input.element, 'click').mockImplementation(() => {})
    await button('上传').trigger('click')
    uploadChoice('上传文件').click(); await flushPromises()
    expect(picker).toHaveBeenCalledOnce()
    user.token = 'new-account-session'
    user.profile = { id: 106 } as never
    await flushPromises()
    Object.defineProperty(input.element, 'files', { configurable: true, value: [new File(['print(1)'], 'qa.py')] })
    await input.trigger('change'); await flushPromises()
    expect(fileApi.upload).not.toHaveBeenCalled()
  })

  it('上传浮层在写权限撤销时失效', async () => {
    render(ProjectDetail); await flushPromises()
    await wrapper.get('#tab-files').trigger('click')
    const picker = vi.spyOn(wrapper.get<HTMLInputElement>('input[type=file]').element, 'click').mockImplementation(() => {})
    await button('上传').trigger('click')
    const choice = uploadChoice('上传文件')
    useUserStore().permissions.delete('file:upload')
    choice.click(); await flushPromises()
    expect(wrapper.findComponent({ name: 'PrismOptionsDialog' }).props('modelValue')).toBe(false)
    expect(picker).not.toHaveBeenCalled()
  })

  it('确认框打开期间撤销成员权限，确认后不再发送删除请求', async () => {
    let resolve!: (value: boolean) => void
    confirm.mockReturnValueOnce(new Promise(resolvePromise => { resolve = resolvePromise }))
    render(ProjectDetail); await flushPromises()
    await wrapper.get('#tab-members').trigger('click')
    await button('移除').trigger('click')
    useUserStore().permissions = new Set(['project:view'])
    resolve(true); await flushPromises()
    expect(membersApi.removeProjectMember).not.toHaveBeenCalled()
  })

  it('无权限账号不主动读取项目、文件或成员', async () => {
    useUserStore().permissions = new Set()
    render(ProjectDetail); await flushPromises()
    for (const request of [projectApi.getProjectDetail, fileApi.list, membersApi.listProjectMembers]) expect(request).not.toHaveBeenCalled()
  })

  it('有 scan 权限的 reviewer 可以打开扫描，不因没有 security:view 调取保存结果', async () => {
    useUserStore().permissions = new Set([...fullPermissions, 'security:scan'])
    projectApi.getProjectDetail.mockResolvedValue({ ...project(false), source_archive: { audit_status: 'succeeded', max_compression_ratio: 1 } })
    render(ProjectDetail); await flushPromises()
    await button('🛡 安全审计').trigger('click'); await flushPromises()
    expect(wrapper.get('.scan-modal').attributes('data-visible')).toBe('true')
    expect(projectApi.getAuditSourceArchiveResult).not.toHaveBeenCalled()
  })

  it('有 security:view 权限时，失败/重跑中的隔离审计仍显示最近已保存报告', async () => {
    useUserStore().permissions = new Set([...fullPermissions, 'security:scan', 'security:view'])
    projectApi.getProjectDetail.mockResolvedValue({
      ...project(false), source_archive: { audit_status: 'running', max_compression_ratio: 1 },
    })
    projectApi.getAuditSourceArchiveResult.mockResolvedValue({
      status: 'running', result_status: 'failed',
      result: { findings: [], summary: '上次失败原因已保存', file_count: 0, risk_score: null },
    })
    render(ProjectDetail); await flushPromises()
    await button('🛡 安全审计').trigger('click'); await flushPromises()
    expect(projectApi.getAuditSourceArchiveResult).toHaveBeenCalledExactlyOnceWith(162)
    expect(wrapper.get('.scan-modal').attributes('data-initial-summary')).toBe('上次失败原因已保存')
    expect(wrapper.get('.scan-modal').attributes('data-previous-run-retained')).toBe('true')
  })
})

describe('文件编辑与版本恢复真实项目授权', () => {
  it.each([CodeEditor, VersionHistory])('资源元信息返回之前及失败时保持只读', async (component) => {
    let reject!: (reason: unknown) => void
    projectApi.getProjectDetail.mockReturnValue(new Promise((_, rejectPromise) => { reject = rejectPromise }))
    render(component); await flushPromises()
    expect(projectApi.getProjectDetail).toHaveBeenCalledWith(162) // 取文件的真实 project_id，不信路由999。
    expect(buttons('保存 (Ctrl+S)')).toHaveLength(0); expect(buttons('恢复')).toHaveLength(0)
    reject(new Error('metadata failed')); await flushPromises()
    expect(buttons('保存 (Ctrl+S)')).toHaveLength(0); expect(buttons('恢复')).toHaveLength(0)
  })

  it('reviewer 即使有 file:edit，编辑器只读且 Ctrl+S/处理函数不保存', async () => {
    projectApi.getProjectDetail.mockResolvedValue(project(false))
    render(CodeEditor); await flushPromises()
    expect(wrapper.get('.editor-probe').attributes('readonly')).toBeDefined()
    expect(buttons('保存 (Ctrl+S)')).toHaveLength(0)
    window.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 's' }))
    await handlers().handleSave()
    expect(fileApi.update).not.toHaveBeenCalled()
  })

  it('owner 授权后保存真实内容并更新版本', async () => {
    render(CodeEditor); await flushPromises()
    expect(wrapper.get('.editor-probe').attributes('readonly')).toBeUndefined()
    await button('保存 (Ctrl+S)').trigger('click'); await flushPromises()
    expect(fileApi.update).toHaveBeenCalledExactlyOnceWith(1892, { content: 'print(1)', expected_version: 1 })
    expect(wrapper.text()).toContain('v2')
  })

  it('文件版本已变化时用当前版本号提交，并保留用户草稿供合并', async () => {
    render(CodeEditor); await flushPromises()
    const draft = 'print("local draft")'
    ;(wrapper.vm as unknown as { codeContent: string }).codeContent = draft
    fileApi.update.mockRejectedValueOnce({ code: 40904, message: '文件已更新' })
    await button('保存 (Ctrl+S)').trigger('click'); await flushPromises()
    expect(fileApi.update).toHaveBeenCalledExactlyOnceWith(1892, {
      content: draft,
      expected_version: 1,
    })
    expect((wrapper.vm as unknown as { codeContent: string }).codeContent).toBe(draft)
    expect(wrapper.text()).toContain('当前编辑草稿仍保留')
  })

  it('reviewer 能查看历史，但恢复按钮和处理函数均拒绝', async () => {
    projectApi.getProjectDetail.mockResolvedValue(project(false))
    render(VersionHistory); await flushPromises()
    expect(buttons('恢复')).toHaveLength(0)
    await button('查看').trigger('click'); await flushPromises()
    expect(fileApi.getVersion).toHaveBeenCalledExactlyOnceWith(1892, 1)
    await handlers().handleRestore(1 as never)
    expect(fileApi.restoreVersion).not.toHaveBeenCalled()
  })

  it('owner 可以确认恢复历史版本', async () => {
    render(VersionHistory); await flushPromises()
    await button('恢复').trigger('click'); await flushPromises()
    wrapper.findComponent({ name: 'ElPopconfirm' }).vm.$emit('confirm')
    await flushPromises()
    expect(fileApi.restoreVersion).toHaveBeenCalledExactlyOnceWith(1892, 1)
  })

  it.each([CodeEditor, VersionHistory])('owner 没有 file:edit 时不可保存或恢复', async (component) => {
    useUserStore().permissions = new Set(['project:view', 'file:view'])
    render(component); await flushPromises()
    expect(buttons('保存 (Ctrl+S)')).toHaveLength(0); expect(buttons('恢复')).toHaveLength(0)
    expect(projectApi.getProjectDetail).not.toHaveBeenCalled()
    expect(fileApi.update).not.toHaveBeenCalled(); expect(fileApi.restoreVersion).not.toHaveBeenCalled()
  })

  it('二进制编辑器无下载权限时按钮和处理函数均拒绝', async () => {
    useUserStore().permissions = new Set(['project:view', 'file:view'])
    fileApi.getDetail.mockResolvedValue({ ...file, is_binary: 1 })
    render(CodeEditor); await flushPromises()
    expect(buttons('下载文件')).toHaveLength(0)
    await handlers().handleDownload()
    expect(fileApi.downloadBinary).not.toHaveBeenCalled()
  })

  it('文件列表无下载权限不提供二进制下载', async () => {
    useUserStore().permissions = new Set(['file:view'])
    fileApi.list.mockResolvedValue({ items: [{ ...file, is_binary: 1 }], total: 1 })
    wrapper = mount(CodeFileList, { props: { projectId: 162 }, global: { plugins: [ElementPlus, pinia] } })
    await flushPromises()
    expect(buttons('下载')).toHaveLength(0)
    await handlers().handleDownload(file as never)
    expect(fileApi.downloadBinary).not.toHaveBeenCalled()
    await button('查看元信息').trigger('click')
    expect(router.push).toHaveBeenCalledWith('/code/162/file/1892')
  })
})

describe('版本历史读取状态与隔离', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void
    const promise = new Promise<T>(done => { resolve = done })
    return { promise, resolve }
  }
  it('列表读取失败显示明确错误与重试，不显示暂无版本', async () => {
    fileApi.listVersions.mockRejectedValueOnce(new Error('连接失败'))
    render(VersionHistory); await flushPromises()
    expect(wrapper.get('.version-list-error[role="alert"]').text()).toContain('版本列表加载失败')
    expect(wrapper.text()).not.toContain('暂无版本记录')
    await button('重试加载').trigger('click'); await flushPromises()
    expect(wrapper.find('.version-list-error').exists()).toBe(false)
    expect(wrapper.text()).toContain('v1')
  })
  it('空字符串是有效版本内容，不应显示加载失败', async () => {
    fileApi.getVersion.mockResolvedValueOnce({ content: '', version_no: 1 })
    render(VersionHistory); await flushPromises()
    await button('查看').trigger('click'); await flushPromises()
    expect(document.body.textContent).not.toContain('无法加载版本内容')
    expect(document.body.querySelector('.content-textarea textarea')).not.toBeNull()
  })
  it('旧版本请求迟到不能覆盖正在查看的新版本', async () => {
    const first = deferred<{ content: string; version_no: number }>()
    const second = deferred<{ content: string; version_no: number }>()
    fileApi.getVersion.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    render(VersionHistory); await flushPromises()
    const vm = wrapper.vm as unknown as { handleView: (n: number) => Promise<void>; versionDetail: { content: string } | null }
    const old = vm.handleView(1), latest = vm.handleView(2)
    second.resolve({ content: 'new-version', version_no: 2 }); await latest
    first.resolve({ content: 'old-version', version_no: 1 }); await old; await flushPromises()
    expect(vm.versionDetail?.content).toBe('new-version')
  })
  it('账号或文件变化时关闭旧预览并丢弃迟到内容', async () => {
    const pending = deferred<{ content: string; version_no: number }>()
    fileApi.getVersion.mockReturnValueOnce(pending.promise)
    const user = useUserStore(); user.token = 'version-session-a'; user.profile = { id: 11 } as never
    render(VersionHistory); await flushPromises()
    const vm = wrapper.vm as unknown as { handleView: (n: number) => Promise<void>; contentDialogVisible: boolean; versionDetail: { content: string } | null; route: { params: { fileId: string } } }
    const old = vm.handleView(1)
    user.token = 'version-session-b'; localStorage.setItem('review_token', 'version-session-b'); await flushPromises()
    expect(vm.contentDialogVisible).toBe(false)
    pending.resolve({ content: 'old-private-content', version_no: 1 }); await old; await flushPromises()
    expect(vm.versionDetail).toBeNull()
    vm.route.params.fileId = '1893'; await flushPromises()
    expect(fileApi.listVersions).toHaveBeenLastCalledWith(1893)
  })
})

describe('版本历史会话退出读取边界', () => {
  it('资源与令牌同步切换仅按最终已登录上下文读取一次', async () => {
    const user = useUserStore()
    user.token = 'old-session'; user.profile = { id: 11 } as never
    render(VersionHistory); await flushPromises()
    fileApi.listVersions.mockClear(); fileApi.getDetail.mockClear()
    const vm = wrapper.vm as unknown as { route: { params: { fileId: string } } }
    vm.route.params.fileId = '1893'
    user.token = 'new-session'; localStorage.setItem('review_token', 'new-session')
    await flushPromises()
    expect(fileApi.listVersions).toHaveBeenCalledExactlyOnceWith(1893)
    expect(fileApi.getDetail).toHaveBeenCalledExactlyOnceWith(1893)
  })
  it('具备 review:start 与可执行项目时展示一键发起审查并跳转携带 projectId', async () => {
    useUserStore().permissions = new Set([...fullPermissions, 'review:start'])
    render(ProjectDetail); await flushPromises()
    const startBtn = wrapper.find('[data-testid="project-start-review"]')
    expect(startBtn.exists()).toBe(true)
    await startBtn.trigger('click')
    expect(router.push).toHaveBeenCalledWith('/reviews/start?projectId=162')
  })

  it('缺少 review:start 或不可执行时隐藏一键发起审查按钮', async () => {
    render(ProjectDetail); await flushPromises()
    expect(wrapper.find('[data-testid="project-start-review"]').exists()).toBe(false)
  })

  it('退出登录同步清空令牌与权限时不再读取列表或资源授权', async () => {
    const user = useUserStore()
    user.token = 'version-logout-fixture'; user.profile = { id: 11 } as never
    localStorage.setItem('review_token', 'version-logout-fixture')
    render(VersionHistory); await flushPromises()
    fileApi.listVersions.mockClear(); fileApi.getDetail.mockClear(); projectApi.getProjectDetail.mockClear()
    user.clearSession(); await flushPromises()
    expect(fileApi.listVersions).not.toHaveBeenCalled()
    expect(fileApi.getDetail).not.toHaveBeenCalled()
    expect(projectApi.getProjectDetail).not.toHaveBeenCalled()
  })
})
