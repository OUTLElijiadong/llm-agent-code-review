const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.resolve(__dirname, '../../clients/tauri/workspace');
const read = file => readFileSync(path.join(root, file), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

async function openClient(t, handler) {
  const dom = new JSDOM(read('index.html'), { url:'https://native.invalid', runScripts:'outside-only', pretendToBeVisual:true });
  t.after(() => dom.window.close());
  const w = dom.window;
  const id = w.byId = name => w.document.getElementById(name);
  w.TextEncoder = TextEncoder;
  w.scope = null;
  w.activeFile = null;
  w.activeEditable = false;
  w.focusWorkspaceControl = () => {};
  w.checkpointConversation = id('startup-view-conversation');
  w.openChat = id('open-chat');
  w.prismAccount = { scope: () => 'acct', current: async () => ({ id:1, scope:'acct' }) };
  const calls = [];
  w.prismAssistantRich = {
    onTurnsPainted: panel => { w.observedTurns = panel.turns; },
    onInitialize: (_panel, callbacks) => { w.assistantActions = callbacks; },
  };
  w.invoke = async (_command, { request, onEvent }) => {
    calls.push(request);
    if (request.action === 'list_conversations') return {items:[{session_id:'history-1',title:'旧会话'}]};
    return handler(request, onEvent);
  };
  w.__TAURI__ = {core:{invoke:w.invoke, Channel:class {}}};
  for (const file of ['turn-state.js','desktop-assistant.js','stream-errors.js']) w.eval(read(file));
  id('workspace-chat').click();
  await tick();
  const submit = text => {
    id('assistant-chat-input').value = text;
    id('assistant-chat-compose').dispatchEvent(new w.Event('submit', {bubbles:true,cancelable:true}));
  };
  const select = async key => {
    id('assistant-chat-sessions').value = key;
    id('assistant-chat-sessions').dispatchEvent(new w.Event('change'));
    await tick();
  };
  return {id,w,submit,select,calls,transcript:()=>id('assistant-chat-turns').textContent};
}

test('停止早于运行编号时等待服务端，并阻止迟到的完成回执', async t => {
  const stream = deferred(), stop = deferred();
  let channel;
  const api = await openClient(t, (req,ch) => {
    if (req.action === 'stream_run') { channel=ch; return stream.promise; }
    if (req.action === 'cancel_run') return stop.promise;
    return {};
  });
  api.submit('检查命名'); await tick();
  api.id('assistant-chat-stop').click(); await tick();
  assert.doesNotMatch(api.transcript(), /已停止/);
  channel.onmessage({phase:'created',run_id:'run-1'});
  await tick();
  assert.equal(api.calls.filter(x=>x.action==='cancel_run').length, 1);
  stop.resolve({status:'cancelled',run_id:'run-1'}); await tick();
  stream.resolve({run_id:'run-1',status:'completed',answer:'迟到结果'}); await tick();
  assert.match(api.transcript(), /已停止/);
  assert.doesNotMatch(api.transcript(), /迟到结果/);
});

test('离开会话后原请求失败不写入新会话', async t => {
  const stream = deferred();
  const api = await openClient(t, r => r.action==='stream_run' ? stream.promise : {});
  api.submit('只属于会话 A'); await tick();
  await api.select('');
  stream.reject('network|连接中断'); await tick();
  assert.doesNotMatch(api.transcript(), /会话 A/);
  assert.equal(api.id('assistant-chat-input').disabled, false);
});

test('待补答按原运行提交', async t => {
  const history = {run:{run_id:'r2',status:'waiting_input'},messages:[
    {role:'user',content:'旧问题',run_id:'r1'}, {role:'assistant',content:'先前结果',run_id:'r1'},
    {role:'user',content:'检查命名',run_id:'r2'}],
    pending:{type:'response.input.required',run_id:'r2',call_id:'c2',question:'选择模块？',allow_free_text:false,options:[{label:'文件模块',value:'files'}]}};
  const api = await openClient(t, req => {
    if (req.action==='get_session') return history;
    if (req.action==='list_teams') return {items:[{team_id:42,parent_run_id:'r1',status:'cancelled'}]};
    if (req.action==='answer_run') { history.run.status='completed'; history.pending=null; return {status:'completed',run_id:'r2',answer:'已答复'}; }
    return {};
  });
  await api.select('history-1');
  assert.match(api.transcript(), /选择模块/);
  assert.equal(api.w.observedTurns[0].team.team_id, 42);
  assert.equal(api.w.observedTurns[1].team, undefined);
  const choice=[...api.id('assistant-chat-turns').querySelectorAll('button')].find(b=>b.textContent==='文件模块');
  assert.ok(choice);
  choice.click(); await tick();
  assert.deepEqual(api.calls.filter(r=>r.action==='answer_run').map(r=>[r.run_id,r.call_id,r.answer]),[['r2','c2','files']]);
  assert.equal(api.calls.filter(r=>r.action==='stream_run').length,0);
  assert.ok(api.calls.every(r=>!Object.hasOwn(r, 'static_review_plan')));
});

test('取消回执失败会保留原状态并允许重试', async t => {
  const stream = deferred();
  let ch, accepted = false;
  const api = await openClient(t, (r, channel) => {
    if (r.action === 'stream_run') { ch = channel; return stream.promise; }
    if (r.action === 'cancel_run') {
      if (!accepted) throw Error('断线');
      return {run_id:r.run_id,status:'cancelled'};
    }
    return {};
  });
  api.submit('审查变量命名'); await tick();
  ch.onmessage({phase:'created',run_id:'run-2'});
  api.id('assistant-chat-stop').click(); await tick();
  assert.doesNotMatch(api.transcript(), /已停止/);
  assert.equal(api.id('assistant-chat-stop').disabled, false);
  accepted = true;
  api.id('assistant-chat-stop').click(); await tick();
  assert.match(api.transcript(), /已停止/);
  stream.resolve({run_id:'run-2',status:'cancelled'}); await tick();
});

test('插话保留失败草稿、重用请求号，停止原团队有确认回执', async t => {
  const history = {run:{run_id:'r1',status:'completed'},messages:[
    {role:'user',content:'普通审查',run_id:'r1'}, {role:'assistant',content:'已派发',run_id:'r1'}]};
  let first = true;
  const api = await openClient(t, r => {
    if (r.action==='get_session') return history;
    if (r.action==='list_teams') return {items:[{team_id:'42',parent_run_id:'r1',status:'running'}]};
    if (r.action==='get_team') return {team_id:'42',parent_run_id:'r1',status:'running',events:[]};
    if (r.action==='steer_team') {
      if (first) { first=false; throw '连接中断'; }
      return {status:'recorded',team_id:'42',request_id:r.request_id,text:r.text,affected_tasks:0};
    }
    if (r.action==='cancel_run') return {run_id:r.run_id,status:'completed'};
    if (r.action==='cancel_team') return {team_id:r.team_id,status:'cancelled'};
    return {};
  });
  await api.select('history-1');
  api.submit('关注重复代码'); await tick();
  assert.equal(api.id('assistant-chat-input').value,'关注重复代码');
  api.submit('关注重复代码'); await tick();
  const notes=api.calls.filter(r=>r.action==='steer_team');
  assert.equal(notes.length,2);
  assert.equal(notes[0].request_id,notes[1].request_id);
  assert.match(api.w.observedTurns[0].steering_notes[0].ack,/没有未开始/);
  api.submit('也核对文件名'); await tick();
  const second = api.calls.filter(r=>r.action==='steer_team').at(-1);
  assert.equal(second.team_id, '42');
  assert.notEqual(second.request_id, notes[0].request_id);
  assert.deepEqual(Array.from(api.w.observedTurns[0].steering_notes, note=>note.text), ['关注重复代码','也核对文件名']);
  assert.equal(api.calls.filter(r=>r.action==='stream_run').length,0);
  assert.equal(api.id('assistant-chat-stop').hidden,false);
  api.id('assistant-chat-stop').click(); await tick();
  assert.deepEqual(api.calls.filter(r=>r.action.startsWith('cancel')).map(r=>[r.action,r.run_id || r.team_id]),[['cancel_run','r1'],['cancel_team','42']]);
  assert.match(api.transcript(), /已停止/);
});

test('重新打开团队时从原团队的持久化事件恢复补充说明', async t => {
  const hist = {run:{run_id:'r2',status:'completed'},messages:[
    {role:'user',content:'命名检查',run_id:'r1'},{role:'assistant',content:'旧结论',run_id:'r1'},
    {role:'user',content:'另一项',run_id:'r2'},{role:'assistant',content:'新结论',run_id:'r2'}]};
  const team = {team_id:'10',parent_run_id:'r1',status:'completed'};
  const api = await openClient(t, r => {
    if(r.action==='get_session') return hist;
    if(r.action==='list_teams') return {items:[team]};
    if(r.action==='get_team') return {...team,events:[
      {event_type:'team.steering', detail:{text:'聚焦命名',request_id:'saved-note',affected_tasks:2}}]};
    return {};
  });
  await api.select('history-1');
  assert.equal(api.w.observedTurns[0].steering_notes[0].text,'聚焦命名');
  assert.match(api.w.observedTurns[0].steering_notes[0].ack,/2/);
  assert.equal(api.w.observedTurns[1].steering_notes,undefined);
});

test('报告提问追加至输入草稿且不发送', async t => {
  const api=await openClient(t,()=>({}));
  const input=api.id('assistant-chat-input');
  input.value='原有草稿';
  input.dispatchEvent(new api.w.Event('input'));
  api.w.dispatchEvent(new api.w.CustomEvent('prism:open-report-question',{detail:{text:'demo.js 第 2 行'}}));
  assert.equal(input.value,'原有草稿\n\ndemo.js 第 2 行');
  assert.equal(api.calls.filter(r=>r.action==='stream_run').length,0);
});

test('团队完成后读取原团队已核验的结论，不再发送补汇总请求', async t => {
  let completed = false;
  const team = {team_id:'42', parent_run_id:'r1', status:'queued'};
  const api = await openClient(t, r => {
    if (r.action === 'get_session') return {run:{run_id:'r1',status:'completed'}, messages:[
      {role:'user', content:'检查命名', run_id:'r1'}, {role:'assistant',content:'任务已派发给团队成员执行',run_id:'r1'}]};
    if (r.action === 'list_teams') return {items:[team]};
    if (r.action === 'get_team') return completed ? {...team, status:'completed',summary:{final_result:{summary:'原团队已验证命名一致'}}} : team;
    return {};
  });
  await api.select('history-1');
  completed=true;
  await new Promise(resolve=>setTimeout(resolve,1100));
  assert.match(api.transcript(), /原团队已验证命名一致/);
  assert.equal(api.calls.filter(r=>r.action==='stream_run').length,0);
});

test('丢失首个流事件时只按本次预留的运行号核对停止', async t => {
  const stream=deferred();
  let sent;
  const api=await openClient(t,r=>{
    if (r.action==='stream_run') { sent=r; return stream.promise; }
    if (r.action==='get_session') return {run:{run_id:sent.run_id,status:'running'},messages:[]};
    if (r.action==='cancel_run') return {run_id:r.run_id,status:'cancelled'};
    return {};
  });
  api.submit('检查当前文件的命名'); await tick();
  assert.match(sent.run_id,/^run_[a-f0-9]{32}$/);
  api.id('assistant-chat-stop').click(); await tick();
  await new Promise(resolve=>setTimeout(resolve,1100));
  assert.deepEqual(api.calls.filter(r=>r.action==='cancel_run').map(r=>r.run_id),[sent.run_id]);
  stream.resolve({run_id:sent.run_id,status:'completed',answer:'迟到完成'}); await tick();
  assert.match(api.transcript(),/已停止/);
  assert.doesNotMatch(api.transcript(),/迟到完成/);
});

test('重复打开进行中的会话不重复发起任务，外部团队号不挂到本轮', async t => {
  const stream=deferred();
  let req;
  const api=await openClient(t,r=>{
    if(r.action==='stream_run'){ req=r;return stream.promise; }
    if(r.action==='get_session') return {run:null,messages:[]};
    if(r.action==='list_teams') return {items:[]};
    if(r.action==='get_team') return {team_id:'17',parent_run_id:'another-run',status:'running'};
    return {};
  });
  api.submit('检查命名'); await tick();
  await api.select('');
  await api.select(req.session_id);
  assert.match(api.transcript(),/检查命名/);
  assert.equal(api.id('assistant-chat-stop').hidden,false);
  stream.resolve({run_id:req.run_id,status:'completed',answer:'该问题与旧团队有关',team_ids:['17'],
    primary_team:{team_id:'17',parent_run_id:'another-run',status:'running'}});
  await tick();
  assert.equal(api.w.observedTurns.at(-1).team,undefined);
  assert.equal(api.calls.filter(r=>r.action==='stream_run').length,1);
  assert.ok(api.calls.every(r=>!Object.hasOwn(r, 'static_review_plan')));
});

test('手工组队显示服务端失败原因，保留草稿，回读同一错误', async t => {
  const message = '平台模型调用未进入可信计费作用域，未计量兼容调用默认关闭';
  const advice = '主站尚未为当前账号启用平台模型计费。请联系管理员确认模型服务。';
  const api = await openClient(t, req => {
    if (req.action === 'stream_run') return {run_id:'r1667',status:'failed',answer:'此前的输出',error:message};
    if (req.action === 'get_session') return {run:{run_id:'r1667',status:'failed',error:message},
      messages:[{role:'user',run_id:'r1667',content:'检查文件命名'}]};
    return {};
  });
  const result = await api.w.assistantActions.submitTeamPlan({text:'检查文件命名'});
  assert.equal(api.calls.find(r=>r.action==='stream_run').static_review_plan, true);
  assert.equal(result.accepted, false);
  assert.equal(result.message, advice);
  assert.match(api.transcript(), /主站尚未为当前账号启用平台模型计费/);
  await api.select('history-1');
  assert.match(api.transcript(), /请联系管理员确认模型服务/);
});

test('回读会话隐藏内部诊断和凭据，保留面向用户的错误', async t => {
  let problem = {message:'服务暂时繁忙，请稍后重试。',debug:'private diagnostic'};
  const api = await openClient(t, req => req.action==='get_session'
    ? {run:{run_id:'r',status:'failed',error:problem},messages:[{role:'user',run_id:'r',content:'示例'}]} : {});
  await api.select('history-1');
  assert.match(api.transcript(), /服务暂时繁忙，请稍后重试。/);
  problem = {message:'Traceback: invalid Bearer synthetic-secret',debug:'private diagnostic'};
  await api.w.assistantActions.reloadSession();
  assert.doesNotMatch(api.transcript(), /Traceback|Bearer|synthetic-secret|private diagnostic|object Object/);
  assert.match(api.transcript(), /重新读取会话/);
});

test('普通运行中的回执不会标失败，历史与实时进度不传递模型私有过程', async t => {
  const marker = 'PRIVATE_STREAM_DRAFT';
  const events = [];
  const api = await openClient(t, (r, ch) => {
    if (r.action === 'stream_run') {
      ch.onmessage({phase:'reasoning', text:marker});
      return {run_id:'state-1', status:'in_progress', reasoning:[marker],
        tool_calls:[{name:'list_agents', status:'success', summary:marker}]};
    }
    if (r.action === 'get_session') return {run:{run_id:'historical',status:'completed'},
      messages:[{role:'user',run_id:'historical',content:'历史提问',reasoning:[marker]},
        {role:'assistant',run_id:'historical',content:'公开结论',reasoning:[marker],
         tool_calls:[{name:'list_agents',status:'success',summary:marker}]}]};
    return {};
  });
  api.w.prismAssistantRich.setRuntimeState = value => events.push(value);
  api.submit('测试进行中'); await tick(); await tick();
  assert.equal(api.w.observedTurns.at(-1).status, 'running');
  assert.ok(!JSON.stringify([api.w.observedTurns, events]).includes(marker));
  await api.select('history-1'); await tick();
  assert.ok(!JSON.stringify(api.w.observedTurns).includes(marker));
  assert.match(api.transcript(), /公开结论/);
});

test('设备登记失败属于尚未提交，保留阵容并可用原文件重试', async t => {
  const sent = [];
  const api = await openClient(t, req => {
    if (req.action === 'stream_run') {
      sent.push(req);
      if (sent.length === 1) throw 'not_submitted|设备登记未完成，本次审查尚未提交。当前账户没有此操作的权限。';
      return {run_id:req.run_id,status:'completed',answer:'已收到',primary_team:{team_id:'8',parent_run_id:req.run_id,status:'completed'}};
    }
    return {};
  });
  const plan = {text:'查看源码命名',source:{project_id:7,file_id:18}};
  const first = await api.w.assistantActions.submitTeamPlan(plan);
  assert.equal(first.accepted, false);
  assert.equal(api.w.observedTurns.at(-1).status, 'not_submitted');
  assert.match(first.message, /尚未提交。当前账户没有此操作的权限/);
  assert.doesNotMatch(api.transcript(), /运行未完成|执行失败|重新读取/);
  const second = await api.w.assistantActions.submitTeamPlan(plan);
  assert.equal(second.accepted, true);
  assert.deepEqual(sent.map(r => [r.static_review_plan,r.session_id,r.static_review_source]), [
    [true,sent[0].session_id,plan.source],[true,sent[0].session_id,plan.source]]);
});

test('已确认的供应商定价拒绝从实时与历史回执给出安全原因', async t => {
  const refusal = 'Responses transport 调用失败: 该模型的供应商路由或结算价格尚未确认，禁止平台计费';
  const advice = '所选模型尚未启用积分计费，本次模型调用未发送。';
  const api = await openClient(t, req => {
    if (req.action === 'stream_run') return {run_id:req.run_id,status:'failed',error:refusal};
    if (req.action === 'get_session') return {run:{run_id:'old',status:'failed',error:refusal.replace(': ', '：')},
      messages:[{role:'user',run_id:'old',content:'检查注释'}]};
    return {};
  });
  const outcome = await api.w.assistantActions.submitTeamPlan({text:'检查注释'});
  assert.equal(outcome.accepted, false);
  assert.equal(outcome.message, advice);
  assert.equal(api.w.observedTurns.at(-1).status,'failed');
  await api.select('history-1');
  assert.ok(api.transcript().includes(advice));
  const generic = api.w.PrismStreamErrors.runtimeFailure(refusal + ' token=private');
  assert.doesNotMatch(generic, /积分计费|token|private/);
});
