import { t } from '@volant/shared/language/serverTexts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionViewOf } from '@volant/domain/harnesses/harness';
import { AppServerError, CodexConversationAdapter, CodexRestarting, threadRecord } from '@volant/codex';
import type { AppServer, AppServerRunner, Json } from '@volant/codex';
import type { Reservation } from '@volant/domain/contract/conversation';
import { Activity } from '../../activity.js';
import { sessionView } from '../conversation.js';
import { BUILT_IN_HARNESSES } from '../../test/harnesses.js';
import { PageScopes } from '../../access/pageScopes.js';
import { item, session, snapshot } from '../../test/viewFixtures.js';
import { CONVERSATION_RETENTION } from '@volant/domain/conversation/conversation';
import { answerVia, commandsVia, declaredAnswers, permissionAnswerVia, scopedBy, sendVia } from './sessionRouteCalls.js';
import { PermissionAnswers } from '../permissions.js';
import { ChildResults } from '../childResults.js';
import { migrated } from '../../test/migrated.js';
import { claudeService, questionsOf } from '../../test/claudeService.js';
import { pageEventsOf } from './conversationFixtures.js';
import { limitAttempted } from '@volant/domain/transitions/observation';
import { LimitContinue } from '../../sessions/limitContinue.js';
import type { HarnessModels } from '@volant/shared/models';

const recorded = JSON.parse(readFileSync(new URL('../../../../codex/src/test/fixtures/app-server.json', import.meta.url), 'utf8')) as { user: Json; reply: Json; question: Json };
const closes: Array<() => void> = [];
afterEach(() => closes.splice(0).forEach(close => close()));

function setup(resume?: (sessionId: string) => Promise<string | null>, reserve: () => Promise<Reservation> = async () => ({ current: () => true, release: () => {} }), extra: Partial<Parameters<typeof claudeService>[0]> = {}) {
  const store = migrated.open(); let id=0; let keys=0; let now=1_000;
  const first = item(1,{sessions:[session({harness:'codex',harnessRecord:threadRecord(null),nativeSessionId:'thread-1',shortId:'thread-1',launchId:'launch-1'})]});
  const second = item(2,{sessions:[session({id:'s2',workItemId:2,harness:'codex',harnessRecord:threadRecord(null),nativeSessionId:'thread-2',shortId:'thread-2',launchId:'launch-2',cwd:'D:/other'})]});
  for (const one of [first,second]) {
    store.work.insertTicket(one.ticket as never); store.work.insertWorkItem({ticketId:one.ticketId,playbook:null,status:'running',createdAt:1_000} as never); store.sessions.insertSession(one.sessions[0]!);
  }
  const scopes=new PageScopes({store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId), worktreesFor: (ticketId) => store.work.worktreesFor(ticketId), worktreePick: (workItemId) => store.pageState.worktreeView(workItemId).pick },newKey:()=>`key-${++keys}`});
  scopes.update(snapshot([first,second]));
  const key=scopes.openPage();
  const other=scopes.openPage();
  scopes.select(key,1);
  scopes.select(other,2);
  let receive=(_event:Json):void=>{};
  const appServer={generation:1,connection:'1',restarting:false,listen:(listener:(event:Json)=>void)=>{receive=listener;return ()=>{};},listenLost:()=>()=>{},request:vi.fn(async()=>({data:[]})),respond:vi.fn(async()=>{})};
  let turns:Json[]=[];
  let start:Json|null={model:null,approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access',mode:'default'};
  const runner={startSettings:()=>start,subscription:()=>0,configure:vi.fn(async()=>{}),hasTurns:vi.fn(async(_id:string)=>true),restoreInstructions:vi.fn(async()=>{}),follow:vi.fn(async(_session:{id:string}):Promise<Json>=>({status:{type:'idle'}})),history:vi.fn(async(threadId:string)=>threadId==='thread-1'?turns:[]),send:vi.fn(async()=>{})};
  const frames:Json[]=[];const others:Json[]=[];let adapter:CodexConversationAdapter;
  const pageEvents=pageEventsOf(scopes,()=>now);
  const questions=questionsOf({store,pageScopes:scopes,pageEvents,harnessView:(session)=>sessionViewOf(BUILT_IN_HARNESSES,session),now:()=>now});
  const service=declaredAnswers(claudeService({ harnessView: (session) => sessionViewOf(BUILT_IN_HARNESSES, session),activity:new Activity(),store,pageScopes:scopes,pageEvents,questions,projectsDir:'/unused',claudeConfig:'/unused',screen:async()=>{throw new Error('Codex must not read a screen');},input:{reserve,write:async()=>{throw new Error('Codex must not type');},cannotType:()=> 'holder unavailable'},now:()=>now,newId:()=>String(++id),log:()=>{},...(resume===undefined?{}:{resume}),...extra,adapters:(_changed,sink)=>new Map([['codex',adapter=new CodexConversationAdapter({store,sessionByNativeId:(id)=>store.sessions.sessionByNativeId(id,'codex'),sink,appServer:appServer as unknown as AppServer,runner:runner as unknown as AppServerRunner,now:()=>now,log:()=>{},viewChanged:()=>service.sessionsChanged(),permissionEnded:(sessionId,request,end)=>service.permissionEnded(sessionId,request,end)})]])}));
  pageEvents.open(key,frame=>frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!)));
  pageEvents.open(other,frame=>others.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!)));
  closes.push(()=>{questions.stop();service.stop();store.close();});
  const body={pageKey:key,scopeGen:scopes.scope(key)!.scopeGen,sessionId:'s1',launch:'launch-1',opId:'op-1',text:'hello'};
  return {store,service,pageEvents,scopes,adapter:()=>adapter,appServer,runner,key,other,body,frames,others,emit:(event:Json)=>receive(event),turns:(value:Json[])=>{turns=value;},advance:(ms=6_000)=>{now+=ms;},start:(value:Json|null)=>{start=value;}};
}

describe('Codex conversation adapter and shared service',()=>{
  it('sends the page a new hello without the stored text once Codex says an ended thread is gone',async()=>{
    const c=setup();
    c.turns([{startedAt:1,items:[{id:'i1',type:'agentMessage',text:'Secret plan.'}]}]);
    await c.service.poll();
    c.store.sessions.updateSession('s1',{state:'ended'});
    c.runner.hasTurns.mockRejectedValue(new AppServerError('invalid paginated history lineage for thread-1: missing source rollout',true));
    c.frames.length=0;
    c.service.scopesChanged([c.key]);
    await vi.waitFor(()=>expect(c.frames.filter((frame)=>frame['type']==='hello').at(-1)).toMatchObject({items:[],unread:0,sessions:[{gone:true,conversation:'none'}]}));
    expect(c.frames.filter((frame)=>frame['type']==='hello')).toHaveLength(2);
  });

  it('keeps the stored items, their order and seen marks when a thread longer than the limit is read again',async()=>{
    const c=setup();
    const items=(count:number):Json[]=>Array.from({length:count},(_,at)=>at%2===0?{id:`i${at}`,type:'userMessage',content:[{type:'text',text:`i${at}`}]}:{id:`i${at}`,type:'agentMessage',text:`i${at}`});
    const stored=()=>c.store.conversations.conversation('s1',null,1_000).items.map((one)=>one.id);
    const total=CONVERSATION_RETENTION+20;

    c.turns([{startedAt:1,items:items(total)}]);
    await c.service.poll();
    const before=stored();
    expect(before).toHaveLength(CONVERSATION_RETENTION);
    c.store.conversations.markSeen('s1',c.store.conversations.conversation('s1',null,1_000).items.flatMap((one)=>one.type==='reply'?[one.id]:[]),5);

    c.turns([{startedAt:1,items:items(total+2)}]);
    c.appServer.generation++;
    c.advance();
    await c.service.poll();
    expect(stored().slice(0,-2)).toEqual(before.slice(2));
    expect(c.store.conversations.unreadCount('s1')).toBe(1);
  });

  it('reads no history of an ended Codex session that was not an app-server thread when a page opens it',()=>{
    const p=setup();
    p.store.sessions.updateSession('s2',{harnessRecord:null,state:'ended',endedAt:1_000});
    const hello:Json[]=[];
    p.pageEvents.open(p.other,frame=>hello.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!)));
    expect(hello[0]).toMatchObject({type:'hello',sessions:[{id:'s2',conversation:'none'}],items:[]});
    expect(p.runner.history).not.toHaveBeenCalled();
    expect(p.appServer.request).not.toHaveBeenCalled();
  });
  it.each([['between turns',{}],['released, which its message would resume',{state:'ended',endedAt:1_000,released:true}]] as const)("keeps a child's result for a parent %s while Codex restarts, though it refuses the message only once sent, and delivers it after",async(_name,patch)=>{
    let results:ChildResults|null=null;
    const notes:string[]=[];
    const refusal=()=>{p.appServer.restarting=true;return new CodexRestarting(1);};
    const resume=vi.fn(async():Promise<string|null>=>`Codex could not resume the session: ${String(refusal())}`);
    const p=setup(resume,undefined,{results:{check:()=>results?.check(),announced:()=>{},lost:(message,error)=>results?.lost(message,error)}});
    p.store.sessions.updateSession('s1',{state:'idle',...patch});
    p.store.sessions.insertSession({...p.store.sessions.session('s1')!,id:'c1',kind:'child',parentId:'s1',nativeSessionId:'thread-c',shortId:'thread-c',state:'idle',endedAt:null,released:false,currentAt:undefined as never,currents:undefined as never});
    results=new ChildResults({results:p.store.results,sessions:p.store.sessions,work:p.store.work,conversations:p.store.conversations,harnessLabel:()=>'Codex',message:(from,to,text)=>p.service.sessionMessage(from,to,text),restarting:(one)=>p.service.restarting(one),note:(_id,text)=>void notes.push(text),folder:'/unused',writeFile:()=>{},now:()=>1_000,later:()=>{},settle:()=>{},log:()=>{}});
    const open=p.store.results.openFor('c1','s1',0,1_000);
    p.store.results.freeze(open.id,'done','Two findings.',null,1_000);
    p.runner.send.mockImplementation(async()=>{throw refusal();});
    results.check();
    await vi.waitFor(()=>expect(p.appServer.restarting).toBe(true));
    await vi.waitFor(()=>expect(p.store.results.undelivered()).toHaveLength(1));
    results.check();
    expect(p.store.results.undelivered()).toHaveLength(1);
    expect(p.store.results.pending('s1')).toBe(true);
    expect(notes).toEqual([]);

    // The daemon exits, and the next one takes messages.
    p.appServer.restarting=false;
    p.runner.send.mockImplementation(async()=>{});
    resume.mockImplementation(async()=>{p.store.sessions.updateSession('s1',{state:'idle',endedAt:null,released:false});return null;});
    p.service.sessionsChanged();
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenLastCalledWith('thread-1',expect.any(String),expect.stringContaining('Two findings.'),expect.anything(),undefined,expect.anything()));
    await vi.waitFor(()=>expect(p.store.results.pending('s1')).toBe(false));
    expect(p.store.results.undelivered()).toEqual([]);
    expect(notes).toEqual([]);
  });
  it('names no session or work item after a thread name Codex gives',async()=>{
    const p=setup();
    p.emit({method:'thread/name/updated',params:{threadId:'thread-1',threadName:'Investigate startup failure'}});
    p.runner.follow.mockResolvedValue({name:'Investigate startup failure',status:{type:'idle'}});
    await p.service.poll();
    expect(p.store.sessions.session('s1')?.title).toBeNull();
  });
  it('resumes an ended thread before sending a message typed to it, under its new launch, and gives the message back when it cannot',async()=>{
    let refuse:string|null=null;
    const resume=vi.fn(async(sessionId:string)=>{if(refuse===null)p.store.sessions.updateSession(sessionId,{state:'idle',endedAt:null,released:false,launchId:'launch-2'});return refuse;});
    const p=setup(resume);await p.service.poll();
    p.store.sessions.updateSession('s1',{state:'ended',endedAt:1_000,released:true});
    expect(sessionView(p.store.sessions.session('s1')!, sessionViewOf(BUILT_IN_HARNESSES, p.store.sessions.session('s1')!),true)).toMatchObject({conversation:'full',reason:null,state:'ended'});
    const result=await sendVia(p.service, p.body);expect(result.status).toBe(200);
    const id=(result.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenCalledWith('thread-1',id,'hello',[],undefined,expect.any(Function)));
    expect(resume).toHaveBeenCalledWith('s1');
    expect(p.store.conversations.message(id)?.delivery).toBe('sent');

    p.store.sessions.updateSession('s1',{state:'ended',endedAt:2_000,released:true});refuse='A newer session of this work item started, so this session cannot resume.';
    const refused=await sendVia(p.service, {...p.body,launch:'launch-2',opId:'op-2'});
    const gone=(refused.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(gone)).toBeNull());
    expect(p.frames.some(f=>f['type']==='message'&&(f['message'] as Json)['id']===gone&&(f['message'] as Json)['delivery']==='not-sent'&&(f['message'] as Json)['error']===refuse)).toBe(true);
    expect(p.runner.send).toHaveBeenCalledTimes(1);
    // A session that never got a thread ID has nothing to resume.
    expect(sessionView({...p.store.sessions.session('s1')!,nativeSessionId:null}, sessionViewOf(BUILT_IN_HARNESSES, {...p.store.sessions.session('s1')!,nativeSessionId:null}),true)).toMatchObject({conversation:'none',reason:'The session never started.'});
  });
  it("carries the chip's model and effort on the message's turn/start, and refuses one while a turn runs",async()=>{
    const list={providers:[],models:[{harness:'codex',id:'gpt-b',label:'GPT B',coding:null,efforts:['low','high'],speeds:[],isDefault:true,from:'catalog',hidden:false,via:'sign-in'}]} as unknown as HarnessModels;
    const p=setup(undefined,undefined,{models:()=>({label:'Codex',list})});await p.service.poll();
    p.store.sessions.updateSession('s1',{state:'running'});
    expect((await sendVia(p.service,{...p.body,choice:{effort:'high'}})).body).toEqual({error:t('harness.turnLock.note')});
    p.store.sessions.updateSession('s1',{state:'idle'});
    const result=await sendVia(p.service,{...p.body,opId:'op-2',choice:{model:{id:'gpt-b'},effort:'high'}});expect(result.status).toBe(200);
    const id=(result.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenCalledWith('thread-1',id,'hello',[],undefined,expect.any(Function),{model:'gpt-b',effort:'high'}));
    await vi.waitFor(()=>expect(p.store.conversations.message(id)?.delivery).toBe('sent'));
  });
  it('names a rerouted model on the chip only while its turn runs, and carries a later pick of that model on the next turn/start',async()=>{
    const model=(id:string)=>({harness:'codex',id,label:id,coding:null,efforts:[],speeds:[],isDefault:id==='gpt-a',from:'catalog',hidden:false,via:'sign-in'});
    const list={providers:[],models:[model('gpt-a'),model('gpt-b')]} as unknown as HarnessModels;
    const p=setup(undefined,undefined,{models:()=>({label:'Codex',list})});
    p.start({model:'gpt-a',effort:null,serviceTier:null,approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access',mode:'default'});await p.service.poll();
    const chip=()=>{const hello:Json[]=[];p.pageEvents.open(p.key,frame=>hello.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!)));return ((hello[0]!['sessions'] as Json[])[0]!['model'] as Json)['model'];};
    p.store.sessions.updateSession('s1',{state:'running'});
    p.emit({method:'model/rerouted',params:{threadId:'thread-1',turnId:'turn-1',fromModel:'gpt-a',toModel:'gpt-b',reason:'highRiskCyberActivity'}});
    expect(chip()).toBe('gpt-b');
    // Codex reports the thread idle before it ends the turn.
    p.store.sessions.updateSession('s1',{state:'idle'});
    expect(chip()).toBe('gpt-a');
    const result=await sendVia(p.service,{...p.body,choice:{model:{id:'gpt-b'}}});expect(result.status).toBe(200);
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenCalledWith('thread-1',expect.any(String),'hello',[],undefined,expect.any(Function),{model:'gpt-b'}));
  });
  it("keeps the chip's switch with a message an approval held just before dispatch, and carries it on the turn that takes the message",async()=>{
    const list={providers:[],models:[{harness:'codex',id:'gpt-b',label:'GPT B',coding:null,efforts:['low','high'],speeds:[],isDefault:true,from:'catalog',hidden:false,via:'sign-in'}]} as unknown as HarnessModels;
    const p=setup(undefined,undefined,{models:()=>({label:'Codex',list})});await p.service.poll();
    p.store.sessions.updateSession('s1',{state:'idle'});
    // The approval opens after the server started the message and before the adapter dispatches it, then closes.
    const permissions=p.adapter().permissions!;const blocker=permissions.blocker.bind(permissions);let calls=0;
    permissions.blocker=(session)=>(++calls===2?{requestId:'approval'}:blocker(session));
    const result=await sendVia(p.service,{...p.body,opId:'op-held',choice:{model:{id:'gpt-b'},effort:'high'}});expect(result.status).toBe(200);
    const id=(result.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(id)?.delivery).toBe('sent'),{timeout:4_000});
    expect(calls).toBeGreaterThan(2);
    expect(p.runner.send).toHaveBeenCalledTimes(1);
    expect(p.runner.send).toHaveBeenCalledWith('thread-1',id,'hello',[],undefined,expect.any(Function),{model:'gpt-b',effort:'high'});
  });
  it('resumes an ended thread whose last follow failed, rather than refusing with that failure',async()=>{
    const resume=vi.fn(async(sessionId:string)=>{p.store.sessions.updateSession(sessionId,{state:'idle',endedAt:null,released:false,launchId:'launch-2'});return null;});
    const p=setup(resume);
    p.runner.follow.mockRejectedValueOnce(new Error('daemon gone'));
    await p.service.poll();
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toContain('daemon gone');
    p.store.sessions.updateSession('s1',{state:'ended',endedAt:1_000,released:true});
    expect((await sendVia(p.service, p.body)).status).toBe(200);
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenCalledTimes(1));
    expect(resume).toHaveBeenCalledWith('s1');
  });
  it('reads a thread before its first user message as an empty conversation, never as unavailable, and shows its messages once Codex has them',async()=>{
    const p=setup();
    // A thread started elsewhere cannot be resumed before its first turn.
    p.runner.follow.mockRejectedValueOnce(new AppServerError('thread/resume failed: no rollout found for thread id thread-1',true));
    await p.service.poll();
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toBeNull();
    expect(p.store.conversations.conversation('s1',null,10).items).toEqual([]);
    expect(JSON.stringify(p.frames)).not.toContain('Codex conversation unavailable');
    // Polling goes on, and the thread's first turn shows once it is there.
    p.turns([{items:[(recorded.user['params'] as Json)['item'],(recorded.reply['params'] as Json)['item']]}]);
    p.advance();await p.service.poll();
    expect(p.store.conversations.conversation('s1',null,10).items.map(i=>i.type)).toEqual(['message','reply']);
    // Any other failure still says the conversation is unavailable.
    p.runner.follow.mockRejectedValueOnce(new AppServerError('Codex refused the request.',true));
    ++p.appServer.generation;p.advance();await p.service.poll();
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toContain('Codex conversation unavailable');
  });
  it("reads a new thread whose rollout Codex has not written yet as not read yet, never as unavailable, and reads it again at the next poll",async()=>{
    const p=setup();
    const rollout='/home/ada/.codex/sessions/2026/12/07/rollout-2026-12-07T10-00-00-thread-1.jsonl';
    // Codex's refusal of a read a few milliseconds after the thread's first turn started (live check, 2026-12-07).
    const refusal=new AppServerError(`failed to read thread: thread-store internal error: failed to read session metadata ${rollout}: rollout at ${rollout} is empty`,true);
    let refusals=1;
    p.runner.follow.mockImplementation(async(session)=>{if(session.id==='s1'&&refusals>0){refusals--;throw refusal;}return {status:{type:'idle'}};});
    const reads=()=>p.runner.follow.mock.calls.filter(([one])=>one.id==='s1').length;
    p.turns([{items:[(recorded.user['params'] as Json)['item'],(recorded.reply['params'] as Json)['item']]}]);
    await p.service.poll();
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toBeNull();
    expect(JSON.stringify(p.frames)).not.toContain('Codex conversation unavailable');
    // The next poll, with no time passed, reads the thread once Codex has written its rollout.
    await p.service.poll();
    expect(reads()).toBe(2);
    expect(p.store.conversations.conversation('s1',null,10).items.map(i=>i.type)).toEqual(['message','reply']);
    // A rollout still empty 3 seconds (`ROLLOUT_WAIT_MS`) after the first refusal says the conversation is unavailable.
    refusals=3;
    ++p.appServer.generation;p.advance();await p.service.poll();
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toBeNull();
    p.advance(2_999);await p.service.poll();
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toBeNull();
    p.advance(1);await p.service.poll();
    expect(reads()).toBe(5);
    expect(p.adapter().cannotSend(p.store.sessions.session('s1')!)).toContain('Codex conversation unavailable: Error: failed to read thread');
  });
  it('refuses a message to an ended thread when the server cannot resume it',async()=>{
    const p=setup();await p.service.poll();
    p.store.sessions.updateSession('s1',{state:'ended',endedAt:1_000,released:true});
    const id=((await sendVia(p.service, p.body)).body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(id)).toBeNull());
    expect(p.runner.send).not.toHaveBeenCalled();
  });
  it('buffers a live reply until older history is imported, so it answers the right message',async()=>{
    const p=setup();
    p.runner.history.mockImplementationOnce(async()=>{p.emit(recorded.reply);return [{items:[(recorded.user['params'] as Json)['item']]}];});
    await p.service.poll();
    const ordered=p.store.conversations.conversation('s1',null,100).items;
    expect(ordered.map(i=>i.type)).toEqual(['message','reply']);
    expect(p.store.conversations.latestReplies('s1',10)[0]?.answers).toBe(ordered[0]!.id);
  });
  it("shows a Codex agent message's [title] line as text and names no session by it",async()=>{
    const p=setup();
    const reply=recorded.reply['params'] as Json;
    const item={...(reply['item'] as Json),id:'titled-1',text:'Planned.\n\n[title: Count unread mail per folder]'};
    p.turns([{items:[item]}]);
    await p.service.poll();
    expect(p.store.conversations.latestReplies('s1',10)[0]?.opening).toBe('Planned.\n\n[title: Count unread mail per folder]');
    expect(p.store.sessions.session('s1')?.title).toBeNull();
  });
  it('holds back a turn end while a thread is not followed or live items wait, and catches up on request',async()=>{
    const p=setup();
    const s1=()=>p.store.sessions.session('s1')!;
    expect(p.adapter().pending(s1())).toBe(true);
    expect(p.service.catchUp('s1')).not.toBeNull();
    await p.service.catchUp('s1');
    expect(p.adapter().pending(s1())).toBe(false);
    expect(p.service.catchUp('s1')).toBeNull();
    expect(p.service.catchUp('forged')).toBeNull();
    // A new subscription holds it back again, and its catch-up stores the reply its history holds.
    p.runner.subscription=()=>1;
    p.turns([{items:[(recorded.reply['params'] as Json)['item']]}]);
    expect(p.adapter().pending(s1())).toBe(true);
    await p.service.catchUp('s1');
    expect(p.store.conversations.conversation('s1',null,10).items.map(i=>i.type)).toEqual(['reply']);
    expect(p.adapter().pending(s1())).toBe(false);
  });
  it('reads recorded native entries once, filters tool output, and scopes every event without Claude hooks or screens',async()=>{
    const p=setup();
    expect(sessionView(p.store.sessions.session('s1')!, sessionViewOf(BUILT_IN_HARNESSES, p.store.sessions.session('s1')!),true).conversation).toBe('full');
    p.turns([{items:[(recorded.user['params'] as Json)['item'],(recorded.reply['params'] as Json)['item'],{type:'commandExecution',id:'tool-1',aggregatedOutput:'secret tool output'}]}]);
    await p.service.poll(); await p.service.poll();
    p.emit(recorded.reply);p.emit(recorded.reply);
    expect(p.store.conversations.conversation('s1',null,100).items.map(i=>i.type)).toEqual(['message','reply']);
    expect(p.store.conversations.latestReplies('s1',10)[0]?.opening).toBe('OSPREY HERON');
    expect(p.others.some(e=>e['type']==='reply'||e['type']==='message')).toBe(false);
    expect(p.frames.filter(e=>e['type']==='reply')).toHaveLength(1);
  });

  it('confirms sends by client ID, returns a repeated opId without a second send, and refuses stale scope or another window',async()=>{
    const p=setup(); await p.service.poll();
    const result=await sendVia(p.service, p.body);expect(result.status).toBe(200);
    const message=(result.body as {message:{id:string}}).message;
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenCalledWith('thread-1',message.id,'hello',[],undefined,expect.any(Function)));
    const event=structuredClone(recorded.user);const raw=(event['params'] as Json)['item'] as Json;raw['clientId']=message.id;raw['content']=[{type:'text',text:'hello'}];
    p.emit(event);p.emit(event);
    expect(p.store.conversations.message(message.id)).toMatchObject({delivery:'sent',provisional:false,transcriptUuid:'native-message'});
    expect((await sendVia(p.service, p.body)).status).toBe(200);expect(p.runner.send).toHaveBeenCalledTimes(1);
    expect((await sendVia(p.service, {...p.body,pageKey:p.other,opId:'op-other'})).status).toBe(403);
    expect((await sendVia(p.service, {...p.body,scopeGen:99,opId:'op-stale'})).status).toBe(409);
    expect((await sendVia(p.service, {...p.body,launch:'old',opId:'op-old'})).status).toBe(409);
  });

  it("lists the command folders' files after the harness's commands, a harness's own first, and logs a folder it cannot read",async()=>{
    const folder=mkdtempSync(join(tmpdir(),'commands-'));writeFileSync(join(folder,'compact.md'),'# Mine\n');writeFileSync(join(folder,'ship.md'),'# Ship it\n');
    const log=vi.fn();const asked:string[]=[];
    const p=setup(undefined,undefined,{log,commandFolders:async(session)=>{asked.push(session.cwd);return [folder,join(folder,'missing')];}});await p.service.poll();
    expect(await commandsVia(p.service, p.body)).toEqual({status:200,body:{commands:[{name:'compact',description:'Compact the conversation'},{name:'ship',description:'Ship it',file:join(folder,'ship.md')}]}});
    expect(asked).toEqual([p.store.sessions.session('s1')!.cwd]);
    expect(log.mock.calls.filter(([line])=>String(line).startsWith('commands: could not read'))).toHaveLength(1);
  });

  it('sends a dictated message with the voice tag and its text as written, escaping no command prefix',async()=>{
    const p=setup(); await p.service.poll();
    const result=await sendVia(p.service, {...p.body,text:'/compact & go',dictated:true});
    expect(result).toMatchObject({status:200,body:{message:{origin:'voice'}}});
    const message=(result.body as {message:{id:string}}).message;
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenCalledWith('thread-1',message.id,'[voice] /compact & go',[],undefined,expect.any(Function)));
  });

  it('retains uncertain delivery after a lost response and reconciles it from history without resending',async()=>{
    const p=setup();await p.service.poll();p.runner.send.mockRejectedValueOnce(new Error('lost connection'));
    const result=await sendVia(p.service, p.body);const id=(result.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(id)?.delivery).toBe('uncertain'));
    expect(p.store.conversations.message(id)?.error).toContain('before you send the message again');
    const user=structuredClone((recorded.user['params'] as Json)['item']) as Json;user['clientId']=id;
    p.turns([{items:[user]}]);p.advance();++p.appServer.generation;await p.service.poll();
    expect(p.store.conversations.message(id)).toMatchObject({delivery:'sent',error:null,provisional:false});
    expect(p.runner.send).toHaveBeenCalledTimes(1);
  });

  it.each([new AppServerError('refused',true),new AppServerError('socket closing',false,true)])('gives a refused or unsent message back and runs compact through the API: %s',async(error)=>{
    const p=setup();await p.service.poll();p.runner.send.mockRejectedValueOnce(error);
    const result=await sendVia(p.service, p.body);const id=(result.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(id)).toBeNull());
    expect((await sendVia(p.service, p.body)).status).toBe(409);
    expect(await commandsVia(p.service, p.body)).toEqual({status:200,body:{commands:[{name:'compact',description:'Compact the conversation'}]}});
    expect((await sendVia(p.service, {...p.body,opId:'compact',text:'/compact',command:true})).status).toBe(200);
    await vi.waitFor(()=>expect(p.appServer.request).toHaveBeenCalledWith('thread/compact/start',{threadId:'thread-1'},expect.any(Function)));
  });

  it.each([['a message','hello'],['/compact','/compact']])('rechecks the session at dispatch, after the wait for the Codex connection, and gives %s back when it was stopped meanwhile',async(_name,text)=>{
    const p=setup();await p.service.poll();
    // The real client runs the check once connected, before the write, and refuses unsent when it fails (packages/codex appServer test).
    let connected=():void=>{};const wait=new Promise<void>(resolve=>{connected=resolve;});const written:string[]=[];
    const dispatch=async(method:string,check?:()=>string|null):Promise<Json>=>{await wait;const why=check?.()??null;if(why!==null)throw new AppServerError(why,false,true);written.push(method);return {};};
    p.runner.send.mockImplementation(async(...args:unknown[])=>{await dispatch('turn/start',args[5] as (()=>string|null)|undefined);});
    p.runner.configure.mockImplementation(async(...args:unknown[])=>{await dispatch('thread/resume',args[1] as (()=>string|null)|undefined);});
    p.appServer.request.mockImplementation((async(method:string,_params:Json,check?:()=>string|null)=>dispatch(method,check)) as never);
    const result=await sendVia(p.service, {...p.body,text,command:text.startsWith('/')});expect(result.status).toBe(200);
    const id=(result.body as {message:{id:string}}).message.id;
    p.store.sessions.updateSession('s1',{state:'ended',endedAt:1_000});connected();
    await vi.waitFor(()=>expect(p.store.conversations.message(id)).toBeNull());
    expect(written).toEqual([]);
  });

  it("shows what a running turn does from its adapter's live reading, never stored, and nothing once the turn ended",async()=>{
    const p=setup();await p.service.poll();
    // An adapter that reads its sessions' running tool, as Claude's does for a structured session.
    Object.assign(p.adapter(),{activity:()=>'Bash: npm test'});
    p.store.sessions.updateSession('s1',{state:'running'});
    const shown=()=>(p.pageEvents.hello(p.key) as {sessions:Array<{activity?:string}>}).sessions[0]!;
    expect(shown().activity).toBe('Bash: npm test');
    expect(p.store.sessions.session('s1')?.stateDetail).toBeNull();
    p.store.sessions.updateSession('s1',{state:'idle'});
    expect(shown()).not.toHaveProperty('activity');
  });

  it("sends a retrying turn's warning in the running session's view, and none once the turn ended", async () => {
    const p = setup();
    await p.service.poll();
    p.store.sessions.updateSession('s1', { state: 'running' });
    const shown = () => (p.pageEvents.hello(p.key) as { sessions: Array<{ turnWarning?: string }> }).sessions[0]!;

    expect(shown()).not.toHaveProperty('turnWarning');
    p.emit({ method: 'error', params: { threadId: 'thread-1', turnId: 'turn-1', willRetry: true, error: { message: 'Reconnecting... 1/5' } } });
    expect(shown().turnWarning).toContain('is trying again');
    p.emit({ method: 'turn/completed', params: { threadId: 'thread-1', turn: { id: 'turn-1', status: 'completed' } } });
    expect(shown()).not.toHaveProperty('turnWarning');
  });

  it('replays native question cards and answers only a pending request in the current window and connection',async()=>{
    const p=setup();await p.service.poll();p.emit(recorded.question);
    const requests=p.adapter().requests(p.store.sessions.session('s1')!);
    expect(requests).toEqual([{shape:'request',id:'1:0',kind:'question',title:'Codex has a question',questions:[{id:'color',question:'Which color do you choose?',options:['Red','Blue']}],decisions:[]}]);
    // The page gets the request as the session's interaction, with no prompt in a terminal to read.
    expect((p.pageEvents.hello(p.key) as {sessions:Array<{interactions:readonly unknown[]}>}).sessions[0]!.interactions).toEqual(requests);
    const answer={...p.body,requestId:'1:0',answer:{color:'Red'}};
    expect((await answerVia(p.service, {...answer,pageKey:p.other})).status).toBe(403);
    expect((await answerVia(p.service, {...answer,scopeGen:99})).status).toBe(409);
    expect((await answerVia(p.service, {...answer,answer:{}})).status).toBe(409);
    expect((await answerVia(p.service, answer)).status).toBe(200);
    expect(p.appServer.respond).toHaveBeenCalledWith(0,{answers:{color:{answers:['Red']}}});
    expect((await answerVia(p.service, answer)).status).toBe(409);
    p.emit(recorded.question);p.appServer.connection='2';
    expect((await answerVia(p.service, answer)).status).toBe(409);
  });

  it("types the continue text of a due usage-limit attempt as the thread's next turn, after the attempt itself was recorded",async()=>{
    const p=setup();await p.service.poll();
    p.store.sessions.updateSession('s1',{state:'failed',stateDetail:'rate_limit',rateLimit:{kind:'usage',window:null,resetsAt:null,exact:false,cli:false,message:null,since:0,at:0,launchId:'launch-1',attempts:0,nextAt:500}});
    const limits=new LimitContinue({
      sessions:{activeSessions:()=>p.store.sessions.activeSessions(),session:(id)=>p.store.sessions.session(id),sessionsFor:(id)=>p.store.sessions.sessionsFor(id)},
      work:{workItem:(id)=>p.store.work.workItem(id),ticket:(id)=>p.store.work.ticket(id)},
      holds:()=>true,
      observe:async()=>({}),
      type:(sessionId,text,guard)=>p.service.continueAfterLimit(sessionId,text,guard),
      // As the flow applies limit-attempt: the attempt counts and moves the next one before the adapter types.
      send:(event)=>{for(const step of limitAttempted(p.store.sessions.session(event.sessionId),1_000))if(step.type==='session')p.store.sessions.updateSession(step.sessionId,step.patch);},
      now:()=>1_000,
      log:()=>{},
    });
    await limits.run();
    expect(p.store.sessions.session('s1')?.rateLimit).toMatchObject({attempts:1});
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenCalledWith('thread-1',expect.any(String),expect.stringContaining('Your usage limit has reset.'),[],undefined,expect.any(Function)));
  });

  it("shows a usage limit's next attempt only while the work item runs the session",async()=>{
    const p=setup();await p.service.poll();
    p.store.sessions.updateSession('s1',{state:'failed',stateDetail:'rate_limit',rateLimit:{kind:'usage',window:null,resetsAt:null,exact:false,cli:false,message:null,since:0,at:0,launchId:'launch-1',attempts:0,nextAt:500}});
    const limitShown=()=>{const hello:Json[]=[];const page=p.scopes.openPage();p.scopes.select(page,1);p.pageEvents.open(page,frame=>hello.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!)));return ((hello[0]!['sessions'] as Json[]).find(one=>one['id']==='s1') as Json)['limit'];};
    expect(limitShown()).toEqual({until:500,retry:true});
    p.store.work.updateWorkItem(1,{status:'blocked',error:'The turn failed: Codex reported a system error.'});
    expect(limitShown()).toBeNull();
  });

  it('gives a message back unsent when reserving the session fails',async()=>{
    const p=setup(undefined,async()=>{throw new Error('The store is closed.');});await p.service.poll();
    const result=await sendVia(p.service,p.body);expect(result.status).toBe(200);
    const id=(result.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(id)).toBeNull());
    expect(p.runner.send).not.toHaveBeenCalled();
  });

  it('dispatches no answer once a Stop took the lane from it',async()=>{
    const p=setup(undefined,async()=>({current:()=>false,release:()=>{}}));await p.service.poll();p.emit(recorded.question);
    expect(await answerVia(p.service,{...p.body,requestId:'1:0',answer:{color:'Red'}})).toMatchObject({status:409,body:{error:t('harness.superseded.error')}});
    expect(p.appServer.respond).not.toHaveBeenCalled();
  });

  it("answers nothing when the page moved to another work item while the answer waited for the session's lane",async()=>{
    let enter=():void=>{};const entered=new Promise<void>(resolve=>{enter=resolve;});
    const p=setup(undefined,async()=>{await entered;return {current:()=>true,release:()=>{}};});await p.service.poll();p.emit(recorded.question);
    const answered=answerVia(p.service,{...p.body,requestId:'1:0',answer:{color:'Red'}});
    p.scopes.select(p.key,2);enter();
    // The page no longer shows the session, as when it moved before asking.
    expect((await answered).status).toBe(403);
    expect(p.appServer.respond).not.toHaveBeenCalled();
  });

  it('shows an approval as a permission card, refuses an old page its answer, leaves unsupported requests to the terminal, and removes resolved ones',async()=>{
    const p=setup();await p.service.poll();
    p.emit({method:'item/commandExecution/requestApproval',id:4,params:{threadId:'thread-1',turnId:'turn-9',command:'test command',availableDecisions:['accept','decline','cancel']}});
    const hello=p.pageEvents.hello(p.key) as {sessions:Array<{interactions:readonly unknown[];permissions?:readonly unknown[]}>};
    expect(hello.sessions[0]!.interactions).toEqual([]);
    expect(hello.sessions[0]!.permissions).toEqual([expect.objectContaining({id:'1:4',tool:'Shell',decisions:[{id:'d0',kind:'allow-once',label:'Allow once'},{id:'d2',kind:'deny',label:'Deny and stop'}]})]);
    // A page of an older build answers the approval as a request.
    expect(await answerVia(p.service,{...p.body,requestId:'1:4',answer:'d2'})).toMatchObject({status:409,body:{error:expect.stringContaining('Reload the page to answer.')}});
    expect(p.appServer.respond).not.toHaveBeenCalled();
    p.emit({method:'mcpServer/elicitation/request',id:5,params:{threadId:'thread-1',reason:'Choose in terminal'}});
    expect(p.adapter().requests(p.store.sessions.session('s1')!)[0]?.kind).toBe('unsupported');
    expect((await answerVia(p.service, {...p.body,requestId:'1:5',answer:'accept'})).status).toBe(409);
    p.emit({method:'serverRequest/resolved',params:{threadId:'thread-1',requestId:5}});
    expect(p.adapter().requests(p.store.sessions.session('s1')!)).toEqual([]);
  });

  it("holds a message sent during an approval, answers Deny and stop through the page's route, and sends the message as the next turn once that turn has ended",async()=>{
    const p=setup();await p.service.poll();
    const store=p.store;
    const answers=scopedBy(new PermissionAnswers({session:(id)=>store.sessions.session(id),adapter:(session)=>p.service.adapter(session),input:{reserve:async()=>({current:()=>true,release:()=>{}})},device:()=>'Phone',changed:()=>p.service.sessionsChanged(),log:()=>{}}),p.scopes);
    const ports={operations:store.operations,actor:()=>'phone',now:()=>1_000};
    const settle=()=>new Promise(resolve=>setImmediate(resolve));
    p.emit({method:'item/commandExecution/requestApproval',id:4,params:{threadId:'thread-1',turnId:'turn-9',command:'rm -rf build',commandActions:[{type:'unknown',command:'rm -rf build'}],availableDecisions:['accept','cancel']}});
    const result=await sendVia(p.service,p.body);expect(result.status).toBe(200);
    const id=(result.body as {message:{id:string}}).message.id;
    // The page hears the hold on the message.
    await vi.waitFor(()=>expect(JSON.stringify(p.frames)).toContain('"hold":{"on":"permission","requestId":"1:4"}'));
    expect(p.runner.send).not.toHaveBeenCalled();
    const answer={pageKey:p.key,scopeGen:p.body.scopeGen,opId:'answer-1',sessionId:'s1',launch:'launch-1',requestId:'1:4',decision:'d1'};
    expect(await permissionAnswerVia(answers,ports,answer)).toEqual({status:200,body:{answered:true}});
    expect(await permissionAnswerVia(answers,ports,answer)).toEqual({status:200,body:{answered:true}});
    expect(p.appServer.respond.mock.calls).toEqual([[4,{decision:'cancel'}]]);
    // Still held until the canceled turn has ended.
    p.emit({method:'serverRequest/resolved',params:{threadId:'thread-1',requestId:4}});
    p.service.sessionsChanged();await settle();
    expect(p.adapter().permissions.blocker(store.sessions.session('s1')!)).toEqual({requestId:'1:4'});
    expect(p.runner.send).not.toHaveBeenCalled();
    p.emit({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-9',status:'interrupted'}}});
    await vi.waitFor(()=>expect(p.runner.send).toHaveBeenCalledWith('thread-1',id,'hello',[],undefined,expect.any(Function)),{timeout:3_000});
    expect(p.runner.send).toHaveBeenCalledTimes(1);
    expect(store.conversations.message(id)?.delivery).toBe('sent');
    expect(JSON.stringify(p.pageEvents.hello(p.key))).toContain('You denied Shell: `rm -rf build` (from Phone).');
  });

  it('bounds automatic checks for unknown delivery and refuses sends during release',async()=>{
    const p=setup();await p.service.poll();p.runner.send.mockRejectedValueOnce(new Error('lost'));
    await sendVia(p.service, p.body);await vi.waitFor(()=>expect(p.store.conversations.openMessages()[0]?.delivery).toBe('uncertain'));
    for(let n=0;n<5;n++){p.advance();await p.service.poll();}
    const calls=p.runner.history.mock.calls.length;
    p.advance();await p.service.poll();expect(p.runner.history).toHaveBeenCalledTimes(calls);
    p.store.sessions.updateSession('s1',{releasing:true});
    const result=await sendVia(p.service, {...p.body,opId:'while-releasing'});const id=(result.body as {message:{id:string}}).message.id;
    await vi.waitFor(()=>expect(p.store.conversations.message(id)).toBeNull());
    expect(p.runner.send).toHaveBeenCalledTimes(1);
  });
});

describe("Codex settings changed outside Volant Code",()=>{
  const update=(patch:Json={}):Json=>({method:'thread/settings/updated',params:{threadId:'thread-1',threadSettings:{model:'gpt-a',approvalPolicy:'never',approvalsReviewer:'user',sandboxPolicy:{type:'dangerFullAccess'},collaborationMode:{mode:'default',settings:{developer_instructions:'# Collaboration Mode: Default'}},serviceTier:'default',...patch}}});
  const notes=(p:ReturnType<typeof setup>)=>p.store.conversations.latestReplies('s1',50).filter(r=>r.kind==='note').map(r=>r.opening).reverse();

  it("notes a model, sandbox, approvals or Plan mode change once, and their return, but not a terminal turn's own instructions",async()=>{
    const p=setup();await p.service.poll();
    // The first turn typed in the terminal sets Codex's Default-mode text and service tier: nothing to note.
    p.emit(update());
    expect(notes(p)).toEqual([]);
    p.emit(update({model:'gpt-b'}));
    expect(notes(p)).toEqual(["The session's Codex settings changed outside Volant Code: model gpt-b (was gpt-a). Every later turn uses the changed settings, also for messages you send from Volant Code."]);
    p.emit(update({model:'gpt-b'}));
    expect(notes(p)).toHaveLength(1);
    p.emit(update({model:'gpt-b',sandboxPolicy:{type:'workspaceWrite'},approvalPolicy:'on-request',collaborationMode:{mode:'plan',settings:{}}}));
    expect(notes(p).at(-1)).toBe("The session's Codex settings changed outside Volant Code: model gpt-b (was gpt-a); approvals on-request, reviewed by user (started with never, reviewed by user); sandbox workspace-write (started with danger-full-access); Plan mode. Every later turn uses the changed settings, also for messages you send from Volant Code.");
    p.emit(update());
    expect(notes(p).at(-1)).toBe("The session's Codex settings are back to those Volant Code started it with.");
    // Another session's thread is noted in its own conversation only; an ended session and a runner that cannot tell the start's settings note nothing.
    p.emit({method:'thread/settings/updated',params:{threadId:'thread-2',threadSettings:{model:'gpt-z',approvalPolicy:'untrusted',sandboxPolicy:{type:'dangerFullAccess'}}}});
    expect(p.store.conversations.latestReplies('s2',50).filter(r=>r.kind==='note').map(r=>r.opening)).toEqual(["The session's Codex settings changed outside Volant Code: approvals untrusted, reviewed by user (started with never, reviewed by user). Every later turn uses the changed settings, also for messages you send from Volant Code."]);
    expect(notes(p)).toHaveLength(3);
    p.start(null);
    p.emit(update({sandboxPolicy:{type:'readOnly'}}));
    p.start({model:'gpt-a',approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access',mode:'default'});
    p.store.sessions.updateSession('s1',{state:'ended'});
    p.emit(update({sandboxPolicy:{type:'readOnly'}}));
    expect(notes(p)).toHaveLength(3);
  });

  it('compares the model with the one Volant Code set',async()=>{
    const p=setup();await p.service.poll();
    p.start({model:'gpt-a',approvalPolicy:'never',approvalsReviewer:'user',sandbox:'danger-full-access',mode:'default'});
    p.emit(update({model:'gpt-c'}));
    expect(notes(p)).toEqual(["The session's Codex settings changed outside Volant Code: model gpt-c (started with gpt-a). Every later turn uses the changed settings, also for messages you send from Volant Code."]);
  });
});
