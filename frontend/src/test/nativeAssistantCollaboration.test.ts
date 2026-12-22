import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const nativeWorkspace = resolve(__dirname, '../../../clients/tauri/workspace')
const workspaceHtml = readFileSync(resolve(nativeWorkspace, 'index.html'), 'utf8')
const assistantScript = readFileSync(resolve(nativeWorkspace, 'prism-assistant-rich.js'), 'utf8')

type Turn = { id: string; [field: string]: unknown }
type Panel = { mode: string; engine: string; sessionId: string; turns: Turn[] }
type Request = { action: string; [field: string]: unknown }
type Rich = {
  onInitialize(panel: Panel, callbacks: object): void
  onTurnsPainted(panel: Panel, list: Element, paint: () => void): void
  interceptSend(panel: Panel, text: string): Promise<boolean>
}

function setup(admin = false) {
  const frame = document.createElement('iframe')
  document.body.append(frame)
  const win = frame.contentWindow! as Window & typeof globalThis & { prismAssistantRich: Rich }
  const doc = win.document
  doc.body.innerHTML = workspaceHtml
  const bridge = vi.fn(async (_cmd: string, { request }: { request: Request }): Promise<unknown> => {
    if (request.action === 'knowledge_context') return { kind: 'knowledge_context', data: { scopes: { system: { allowed: true } }, can_admin_mode: admin } }
    if (request.action === 'create_team') throw new Error('必须经小菱创建团队')
    if (request.action === 'approve_action') return { status: 'completed', answer: '已处理' }
    if (request.action === 'update_job') return { id: 42 }
    if (request.action === 'list' && request.section === 'projects') {
      return { items: [{ id: '17', title: '示例项目' }], pages: 1 }
    }
    if (request.action === 'source') {
      return { items: [{ id: '9007199254740993', label: 'sample.py', binary: false },
        { id: '99', label: 'image.png', binary: true }], pages: 1 }
    }
    return null
  })
  Object.assign(win, { prismAccount: { scope: () => 'test-scope' }, __TAURI__: { core: { invoke: bridge } } })
  win.eval(assistantScript)
  const panel: Panel = { mode: 'main', engine: 'agent_runtime', sessionId: 'desktop_fixture', turns: [] }
  const submitTeamPlan = vi.fn(async (_plan: { text: string }) => ({ accepted: false, message: '未收到回执' }))
  const reloadSession = vi.fn()
  const rich = win.prismAssistantRich
  rich.onInitialize(panel, { submitTeamPlan, reloadSession })
  const list = doc.querySelector('#assistant-chat-turns')!
  function paint() {
    list.innerHTML = panel.turns.map(() => '<li><p class="assistant-chat-answer"></p></li>').join('')
    rich.onTurnsPainted(panel, list, paint)
  }
  paint()
  return { doc, list, bridge, panel, rich, submitTeamPlan, reloadSession, paint }
}

afterEach(() => document.body.replaceChildren())

describe('原生小菱协作回执', () => {
  it('从有权读取的项目选文本文件，以精确编号提交并在失败后保留', async () => {
    const { doc, bridge, submitTeamPlan } = setup()
    await vi.waitFor(() => expect(doc.querySelector('#assistant-team-launch-toggle')).toBeTruthy())
    doc.querySelector<HTMLButtonElement>('#assistant-team-launch-toggle')!.click()
    doc.querySelector<HTMLButtonElement>('#assistant-team-source-open')!.click()
    const choose = async (id: string) => {
      await vi.waitFor(() => expect(doc.querySelector(`#assistant-team-source-choice option[value="${id}"]`)).toBeTruthy())
      const select = doc.querySelector<HTMLSelectElement>('#assistant-team-source-choice')!
      select.value = id
      select.dispatchEvent(new Event('change'))
    }
    await choose('17')
    await vi.waitFor(() => expect(doc.querySelector('#assistant-team-source-choice option[value="9007199254740993"]')).toBeTruthy())
    expect(doc.querySelector('#assistant-team-source-choice option[value="99"]')).toBeNull()
    await choose('9007199254740993')
    const goal = doc.querySelector<HTMLInputElement>('#assistant-team-objective')!
    goal.value = '检查命名和注释'
    goal.dispatchEvent(new Event('input'))
    doc.querySelector<HTMLButtonElement>('#assistant-team-dispatch-btn')!.click()
    await vi.waitFor(() => expect(submitTeamPlan).toHaveBeenCalledOnce())
    expect(submitTeamPlan.mock.calls[0][0]).toMatchObject({
      source: { project_id: '17', file_id: '9007199254740993' },
      text: expect.stringContaining('sample.py'),
    })
    expect(doc.querySelector('#assistant-team-composer')?.textContent).toContain('sample.py')
    expect(bridge).toHaveBeenCalledWith('workspace_library', {
      scope: 'test-scope', request: { action: 'source', query: { kind: 'files', project: '17', page: 1 } },
    })
  })
  it('从主会话提交只读阵容，失败后保留草稿并允许重新提交', async () => {
    const { doc, panel, bridge, submitTeamPlan } = setup()
    await vi.waitFor(() => expect(doc.querySelector('#assistant-team-launch-toggle')).toBeTruthy())
    panel.sessionId = ''
    doc.querySelector<HTMLButtonElement>('#assistant-team-launch-toggle')!.click()
    const goal = doc.querySelector<HTMLInputElement>('#assistant-team-objective')!
    expect(doc.querySelector('#assistant-team-goal-help')?.textContent).toContain('选好源码后，填写要检查的内容')
    expect(doc.querySelector('#assistant-team-goal-help')?.textContent).toContain('每次模型回复最多 1024 token')
    const customGoal = '检查 UserService.ts 处理空列表时返回值是否统一'
    goal.value = customGoal
    submitTeamPlan.mockImplementationOnce(async () => {
      panel.sessionId = 'desktop_new'
      return { accepted: false, message: '未收到回执' }
    })
    goal.dispatchEvent(new Event('input', { bubbles: true }))
    doc.querySelector<HTMLButtonElement>('#assistant-team-dispatch-btn')!.click()
    await vi.waitFor(() => expect(submitTeamPlan).toHaveBeenCalledOnce())
    expect(submitTeamPlan.mock.calls[0][0].text).toContain(customGoal)
    expect(bridge.mock.calls.some(([, { request }]) => request.action === 'create_team')).toBe(false)
    expect(panel.turns).toEqual([])
    expect(doc.querySelector<HTMLInputElement>('#assistant-team-objective')!.value).toBe(customGoal)
    await vi.waitFor(() => expect(doc.querySelector('#assistant-team-composer')!.textContent).toContain('未收到回执'))
    submitTeamPlan.mockResolvedValueOnce({ accepted: true, message: '' })
    doc.querySelector<HTMLButtonElement>('#assistant-team-dispatch-btn')!.click()
    await vi.waitFor(() => expect(doc.querySelector('#assistant-team-composer')).toBeNull())
    expect(panel.turns).toEqual([])
  })

  it('非源码目标保留在草稿，提交前给出说明', async () => {
    const { doc, submitTeamPlan } = setup()
    await vi.waitFor(() => expect(doc.querySelector('#assistant-team-launch-toggle')).toBeTruthy())
    doc.querySelector<HTMLButtonElement>('#assistant-team-launch-toggle')!.click()
    const goal = doc.querySelector<HTMLInputElement>('#assistant-team-objective')!
    goal.value = '打开外部站点 https://example.invalid'
    doc.querySelector<HTMLButtonElement>('#assistant-team-dispatch-btn')!.click()
    expect(submitTeamPlan).not.toHaveBeenCalled()
    expect(doc.querySelector('#assistant-team-composer [role="status"]')?.textContent).toContain('静态')
    expect(goal.value).toContain('example.invalid')
  })

  it('恢复审批时展示服务端动作、影响和预览，在确认后重读会话', async () => {
    const { list, panel, paint, reloadSession } = setup()
    panel.turns = [{ id: 'example', approvals: [{ run_id: 'run_example', call_id: 'call_example', tool_name: 'rename',
      operation: '更改项目名称', impact: '更新项目列表的标题', preview: { 新名称: '项目甲' }, danger: true }] }]
    paint()
    const card = list.querySelector('.prism-approval-card')!
    expect(card.textContent).toContain('更改项目名称')
    expect(card.textContent).toContain('更新项目列表的标题')
    expect(card.textContent).toContain('项目甲')
    card.querySelector<HTMLButtonElement>('button')!.click()
    await vi.waitFor(() => expect(reloadSession).toHaveBeenCalledOnce())
  })

  it('使用真实的取消和回收状态，并区分尚无任务明细', () => {
    const { list, panel, paint } = setup()
    panel.turns = [{ id: 'readback', team: { team_id: 7, status: 'cancelled', members: [{ member_key: 'reader', status: 'reclaimed' }], tasks: [] } }]
    paint()
    expect(list.querySelector('.prism-team-card-head .prism-live-badge')?.textContent).toContain('取消')
    expect(list.querySelector('.prism-team-member-top .prism-live-badge')?.textContent).toContain('回收')
    expect(list.querySelector('.prism-team-tabs')?.textContent).toContain('任务 (0)')
  })

  it('在任务页显示所属成员和服务端回传的逐项结论', () => {
    const { list, panel, paint } = setup()
    panel.turns = [{ id: 'finished', team: {
      team_id: 10, status: 'completed',
      members: [{ member_key: 'reader', display_name: '静态复核员', kind: 'custom', status: 'completed' }],
      tasks: [{ task_key: 'naming', member_key: 'reader', title: '检查命名', status: 'completed',
        result: { summary: 'OrderService 的两个方法使用了不一致的动词。' } }],
    } }]
    paint()
    expect(list.querySelector('.prism-kind-tag')?.textContent).toContain('自定义')
    list.querySelectorAll<HTMLButtonElement>('.prism-team-tabs button')[1].click()
    const task = list.querySelector('.prism-team-pane')!
    expect(task.textContent).toContain('静态复核员')
    expect(task.textContent).toContain('OrderService 的两个方法使用了不一致的动词。')
  })

  it('普通与协作回复仅在底部展示一次正文，展开进度也没有推理与工具原文', () => {
    const { list, panel, paint } = setup()
    const answer = '把变量名改为 totalCount。'
    const secret = 'PRIVATE_MODEL_DRAFT'
    panel.turns = [{ id: 'finished', status: 'completed', answer, reasoning: [secret], thinking_log: [secret],
      tool_calls: [{ name: 'list_agents', status: 'success', summary: secret }],
      team: { team_id: 7, title: '命名审查', status: 'completed', members: [], tasks: [] } },
      { id: 'ordinary', status: 'completed', answer: '命名清晰。', reasoning: [secret] }]
    paint()
    const turn = list.children[0]
    const progress = turn.querySelector('details')!
    expect(progress.open).toBe(false)
    progress.open = true
    expect(turn.textContent).not.toMatch(/PRIVATE_MODEL_DRAFT|思维链|Thinking|Thought/)
    expect(turn.querySelector('.prism-tool-trace')).toBeNull()
    expect(turn.lastElementChild?.textContent).toContain(answer)
    expect(turn.textContent!.split(answer)).toHaveLength(2)
    expect(list.children[1].textContent).not.toContain(secret)
    expect(list.children[1].lastElementChild?.textContent).toContain('命名清晰')
  })

  it('设备登记失败可回到原阵容，不显示服务端运行恢复', async () => {
    const { doc, list, panel, paint } = setup()
    await vi.waitFor(() => expect(doc.querySelector('#assistant-team-launch-toggle')).toBeTruthy())
    panel.turns = [{id:'local-only',status:'not_submitted',team_plan_draft:true,
      error:'设备登记未完成，本次审查尚未提交。当前账户没有此操作的权限。'}]
    paint()
    const last = list.children[0].lastElementChild!
    expect(last.textContent).toContain('设备登记未完成')
    expect(last.textContent).not.toMatch(/重新读取|执行失败/)
    const retry = last.querySelector('button')!
    expect(retry.textContent).toBe('查看阵容并重试')
    retry.click()
    expect(doc.querySelector('#assistant-team-composer')).toBeTruthy()
  })

  it.each(['completed', 'failed', 'cancelled'])('重开 %s 团队可按成员或任务读到实际发现，当前结论仍在底部', state => {
    const { list, panel, paint } = setup()
    const team = {
      team_id:3,parent_run_id:'original',status:state,counts:{total:2,completed:1,failed:state === 'failed' ? 1 : 0},
      members:[{member_key:'reader',member_id:6,display_name:'命名复核员',status:'completed'},
        {member_key:'other',member_id:7,display_name:'注释复核员',status:state}],
      tasks:[{member_key:'reader',member_id:6,task_key:'naming',title:'变量命名',status:'completed',result:{
        status:'completed',execution_mode:'analysis_only',summary:'发现一个缩写',
        evidence:[{source:'temporary_agent_analysis',data:{sources:[{id:'file:23',type:'source_file',project_id:17,file_id:23,file_name:'sample.py'}]}}],
        findings:[{title:'名称不清楚',description:'建议将 n 重命名为 count。',kind:'fact',severity:'低',
          project_id:17,file_id:23,line_number:7,evidence_refs:['file:23'],evidence_quote:'n = 0',reasoning:'PRIVATE'}],
        limitations:['只检查命名。'],reasoning:'PRIVATE',debug:'PRIVATE'}},
        {member_key:'other',member_id:7,task_key:'comments',title:'注释',status:'failed',
         result:{status:'failed',summary:'未能完成',findings:[{title:'不应交付的草稿',description:'PRIVATE'}]}}],
      summary:{partial:state==='failed',final_result:{summary:'团队核验结论'}}}
    panel.turns = [{id:'original',run_id:'original',status:state,answer:'团队核验结论',team}]
    paint()
    const row = list.children[0]
    const teamCard = row.querySelector<HTMLDetailsElement>('.prism-team-card')!
    expect(teamCard.open).toBe(false)
    teamCard.open = true
    const members = teamCard.querySelectorAll('.prism-team-member-row')
    const details = members[0].querySelector('details')!
    expect(details).toBeTruthy()
    expect(details.open).toBe(false)
    details.open = true
    expect(details.textContent).toContain('发现一个缩写')
    expect(details.textContent).toContain('建议将 n 重命名为 count。')
    expect(details.textContent).toContain('sample.py')
    expect(details.textContent).toContain('第 7 行')
    expect(details.textContent).toContain('只检查命名。')
    expect(members[1].textContent).not.toContain('名称不清楚')
    const tasks = Array.from(teamCard.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(x=>x.textContent?.includes('任务'))!
    tasks.click()
    expect(teamCard.querySelector('details')!.textContent).toContain('名称不清楚')
    expect(row.textContent).not.toMatch(/PRIVATE|不应交付的草稿/)
    expect(row.lastElementChild?.textContent).toContain(state === 'cancelled' ? '已停止' : '团队核验结论')
  })

  it('运行过程默认收起，部分失败保留已核验结论和恢复操作', () => {
    const { list, panel, paint } = setup()
    panel.turns = [{id: 'live', status: 'running', team_pending_synthesis: true,
      tool_calls: [{name: 'create_agent_team', status: 'running'}],
      team: {team_id: 13, status: 'running', tasks: [], members: []}},
      {id: 'part', status: 'completed', answer: '已核验命名。', team: {team_id:14, status:'completed',
        summary:{partial:true}, counts:{total:3,completed:2,failed:1}, members:[], tasks:[]}}]
    paint()
    const live = list.children[0]
    expect(live.querySelector('details')?.open).toBe(false)
    expect(live.lastElementChild?.textContent).toContain('进行中')
    const partial = list.children[1]
    expect(partial.lastElementChild?.textContent).toContain('部分完成')
    expect(partial.lastElementChild?.textContent).toContain('已核验命名')
    expect(partial.querySelector('button[data-review-recovery]')).toBeTruthy()
  })
  it('正常停止与供应商失败分别显示，失败可从原会话重新读取', async () => {
    const { list, panel, paint, reloadSession } = setup()
    panel.turns = [{id:'stopped', status:'cancelled', team:{team_id:7,status:'cancelled', members:[],tasks:[]}},
      {id:'err',status:'failed',error:'模型供应商暂时不可用，本次回答未完成。'}]
    paint()
    expect(list.children[0].lastElementChild?.textContent).toContain('已停止')
    expect(list.children[0].lastElementChild?.textContent).not.toContain('失败')
    const last = list.children[1].lastElementChild!
    expect(last.textContent).toContain('模型供应商暂时不可用')
    last.querySelector<HTMLButtonElement>('[data-review-recovery]')!.click()
    expect(reloadSession).toHaveBeenCalledOnce()
  })
  it('新建意图只读取现有调度任务，旧服务按服务端时区展示', async () => {
    const { list, panel, bridge, rich } = setup(true)
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, { request }]) => request.action === 'running_tasks')).toBe(true))
    const original = bridge.getMockImplementation()!
    bridge.mockImplementation((command, data) => data.request.action === 'list_jobs'
      ? Promise.resolve({ jobs: [{ id: 42, job_code: 'review', status: 'enabled', schedule: 'daily@09:00' }] })
      : original(command, data))
    expect(await rich.interceptSend(panel, '创建定时任务 每天09:00检查命名')).toBe(true)
    expect(bridge.mock.calls.some(([, { request }]) => request.action === 'list_jobs')).toBe(true)
    expect(list.querySelector('form')).toBeNull()
    const answer = String(panel.turns.at(-1)?.answer)
    expect(answer).toContain('暂不支持新建')
    expect(answer).toContain('review')
    expect(answer).toContain('daily@09:00')
    expect(answer).toContain('服务端时区')
    expect(answer).not.toMatch(/本地时间|台北时间|Asia\/Taipei/)
  })

  it('更新成功后读回失败只重读，显示实际任务的状态和周期', async () => {
    const { list, panel, bridge, rich } = setup(true)
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, { request }]) => request.action === 'running_tasks')).toBe(true))
    let reads = 0
    const original = bridge.getMockImplementation()!
    bridge.mockImplementation((command, data) => {
      if (data.request.action === 'list_jobs') {
        if (!reads++) return Promise.reject(new Error('读取失败'))
        return Promise.resolve({ jobs: [{id: 7, status: 'disabled', schedule: 'manual'},
          {id: 42, job_code: 'review', status: 'enabled', schedule: 'daily@09:00'}] })
      }
      return original(command, data)
    })
    expect(await rich.interceptSend(panel, '暂停任务 42')).toBe(true)
    const form = list.querySelector('form')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.waitFor(() => expect(form.textContent).toContain('重新读取'))
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.waitFor(() => expect(form.textContent).toContain('daily@09:00'))
    expect(form.textContent).toContain('已启用')
    expect(form.textContent).toContain('服务端时区')
    expect(bridge.mock.calls.filter(([, { request }]) => request.action === 'update_job').map(([, {request}]) => request))
      .toEqual([{ action: 'update_job', job_id: '42', status: 'disabled' }])
    expect(bridge.mock.calls.filter(([, { request }]) => request.action === 'list_jobs')).toHaveLength(2)
  })

  it.each<[string, Record<string, string>]>([['暂停任务 42', { status: 'disabled' }], ['恢复任务 42', { status: 'enabled' }], ['修改任务 42 每30分钟', { schedule: 'interval@30m' }]])('只提交 %s 明确的字段', async (text, expected) => {
    const { list, panel, bridge, rich } = setup(true)
    await vi.waitFor(() => expect(bridge.mock.calls.some(([, { request }]) => request.action === 'running_tasks')).toBe(true))
    expect(await rich.interceptSend(panel, String(text))).toBe(true)
    const form = list.querySelector('form')!
    form.dispatchEvent(new Event('submit', { cancelable: true }))
    await vi.waitFor(() => expect(bridge.mock.calls.find(([, { request }]) => request.action === 'update_job')?.[1].request)
      .toEqual({ action: 'update_job', job_id: '42', ...expected }))
  })

  it('已自动修正的失败步骤不计入未完成，处理记录默认收起且结论在最底部', () => {
    const { list, panel, paint } = setup()
    panel.turns = [{
      id: 'recovered-turn',
      status: 'completed',
      answer: '结论',
      tool_calls: [
        { name: 'get_agent_team', status: 'failed' },
        { name: 'get_agent_team', status: 'completed' },
        { name: 'list_agents', status: 'failed' },
      ],
    }]
    paint()
    const row = list.children[0]
    const details = row.querySelector<HTMLDetailsElement>('.prism-thinking-box')!
    expect(details.open).toBe(false)
    expect(details.classList.contains('has-problem')).toBe(false)
    expect(details.classList.contains('has-note')).toBe(true)
    const summaryText = details.querySelector('summary')?.textContent || ''
    expect(summaryText).toContain('1 项未成功')
    expect(summaryText).toContain('查看可用成员')
    expect(details.textContent).toContain('已自动修正')
    expect(row.lastElementChild?.textContent).toContain('结论')
  })

  it('已结束失败轮次中未结束的工具调用显示未返回结果而非等待确认，失败标识与修复入口在底部', () => {
    const { list, panel, paint } = setup()
    panel.turns = [{
      id: 'failed-turn',
      status: 'failed',
      error: '模型请求失败',
      tool_calls: [{ name: 'create_agent_team', status: 'running' }],
    }]
    paint()
    const row = list.children[0]
    const details = row.querySelector<HTMLDetailsElement>('.prism-thinking-box')!
    expect(details.open).toBe(false)
    expect(details.textContent).toContain('未返回结果')
    expect(details.textContent).not.toContain('等待确认')
    expect(row.lastElementChild?.textContent).toContain('未完成')
    expect(row.lastElementChild?.textContent).toContain('模型请求失败')
  })
})
