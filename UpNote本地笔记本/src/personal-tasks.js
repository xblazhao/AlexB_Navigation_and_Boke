import {randomUUID} from 'node:crypto';
import {normalizeTasks, sameTasks, mergeTasks, exchangeTasks} from './task-list.js';
import {nowIso} from './util.js';

function fail(message,status=400) {throw Object.assign(new Error(message),{status});}

export function readTasks(db) {
  return db.getSetting('personal_tasks', {items:[],base:[],owner:'',enabled:false,rev:0,lastSync:'',error:''});
}

function store(repo,next) {
  const prev=readTasks(repo.db);
  if (JSON.stringify(prev)===JSON.stringify(next))return;
  if (!sameTasks(prev.items,next.items) || prev.enabled!==next.enabled)next.rev=prev.rev+1;
  repo.db.setSetting('personal_tasks',next);
  if (prev.rev!==next.rev || prev.error!==next.error || !sameTasks(prev.base,next.base))repo.emitChange('personal-tasks');
}

export function taskView(db) {
  const {items,base,rev,enabled,lastSync,error}=readTasks(db);
  return {items,rev,enabled,lastSync,error,pending:enabled && !sameTasks(items,base)};
}

export function changeTasks(repo,change,sync) {
  const state=readTasks(repo.db);
  const {op,id}=change;
  const items=state.items.slice();
  const previous=items.find(item=>item.id===id);
  // 本机界面也可能同时编辑。版本落后时，只有目标字段仍和打开时相同，才允许继续修改该字段。
  if(change.rev!==state.rev && op!=='add'){
    const fields=Object.keys(change.fields || {});
    if(op!=='edit' || !previous || !change.expected || fields.some(key=>previous[key]!==change.expected[key]))
      fail('清单已有新变化，请刷新后再试。',409);
  }
  if(op==='enable' || op==='disable'){
    if(op==='enable' && (!sync.token || !sync.isPairedAddress() || !sync.source.userId || sync.changingConnection))
      fail('请先完成博客配对。',409);
    const owner=op==='enable'?String(sync.source.userId):state.owner;
    if(state.owner && state.owner!==owner)fail('该任务清单属于其他账号。',409);
    store(repo,{...state,owner,enabled:op==='enable',error:''});
  }else{
    const idx=items.findIndex(x=>x.id===id);
    const fields=change.fields || {};
    if(op==='add'){
      items.push({id:randomUUID(),text:String(fields.text??'').trim(),due:fields.due??'',priority:fields.priority??'normal',done:false});
    }else if(idx===-1)fail('任务已移除，请刷新清单。',409);
    else if(op==='remove')items.splice(idx,1);
    else if(op==='edit'){
      const updated={...items[idx]};
      for(const key of ['text','due','priority','done'])if(Object.hasOwn(fields,key))updated[key]=fields[key];
      if(typeof updated.text==='string')updated.text=updated.text.trim();
      items[idx]=updated;
    }else fail('不支持的任务操作。');
    try {store(repo,{...state,items:normalizeTasks(items)});}
    catch(error){if(error.code)throw error;fail(error.message,422);}
  }
  return taskView(repo.db);
}

// Keep the last common snapshot separate from live items. Edits during a
// request are re-applied to its acknowledgement rather than discarded.
export async function syncTasks(engine,session,pullOnly=false) {
  const {repo,db}=engine;
  const snapshot=readTasks(db);
  if(!snapshot.enabled)return;
  // 待办绑定配对时的账号。换账号后先暂停同步，不能把旧清单发给新账号。
  const owner=String(session.user.id);
  if(snapshot.owner!==owner) {
    store(repo,{...snapshot,enabled:false,error:'待办账号不一致，已暂停同步。'});
    return;
  }
  try {
    if(!session.capabilities?.personalTasks)fail('博客尚未部署待办同步，任务已保存在本机。',409);
    const result=await exchangeTasks(owner,snapshot.base,snapshot.items,async body=>{
      if(engine.changingConnection || !readTasks(db).enabled)fail('待办同步已暂停。');
      return engine._request('/tasks',body?{method:'POST',body,timeoutMs:10000}:{timeoutMs:10000});
    },!pullOnly);
    const current=readTasks(db);
    if(!current.enabled || current.owner!==owner)return;
    // snapshot 是联网前的清单，current 是此刻的本地清单。两者之间的差异就是等待网络时又做的修改。
    const items=mergeTasks(snapshot.items,current.items,result.items);
    if (!current.error && sameTasks(items,current.items) && sameTasks(result.base,current.base) &&
        Date.now()-Date.parse(current.lastSync)<60000) return;
    store(repo,{...current,items,base:result.base,lastSync:nowIso(),error:''});
  }catch(err){
    const current=readTasks(db);
    if(current.enabled && current.owner===owner && !engine.stopped) {
      const message=err.status===409||err.status===400?err.message:'待办同步未确认，已保留本机任务。';
      store(repo,{...current,error:message});
    }
  }
}
