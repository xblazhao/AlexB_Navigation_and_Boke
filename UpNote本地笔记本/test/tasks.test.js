/** 覆盖待办的本地持久化、跨端合并、账号隔离和离线重试。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRepository} from '../src/repository.js';
import {normalizeTasks, mergeTasks, exchangeTasks} from '../src/task-list.js';
import {changeTasks, taskView, syncTasks} from '../src/personal-tasks.js';

const task = {id:'a',text:'读完第一章',due:'2028-02-29',priority:'normal',done:false};
const session={user:{id:1},capabilities:{personalTasks:true}};
const paired={token:'test',source:{userId:'1'},isPairedAddress:()=>true};
async function setup(t){
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'alexnote-tasks-'));
  const repo=await createRepository({dataDir});
  t.after(()=>{repo.close();fs.rmSync(dataDir,{recursive:true,force:true,maxRetries:5});});
  const change=(op,fields,id)=>changeTasks(repo,{op,id,fields,rev:taskView(repo.db).rev},paired);
  return {repo,db:repo.db,change,dataDir};
}

test('task format matches the homepage with a date independent of the client timezone',()=>{
  assert.deepEqual(normalizeTasks([task]),[task]);
  for (const patch of [{text:' '},{text:'x'.repeat(201)},{due:'2027-02-29'},{due:'2027-1-2'},{priority:'medium'},{done:1},{id:'a/b'}])
    assert.throws(()=>normalizeTasks([{...task,...patch}]));
  assert.throws(()=>normalizeTasks([task,task]));
  assert.throws(()=>normalizeTasks(Array(2001).fill(task)));
  assert.equal(normalizeTasks([{...task,due:''}])[0].due,'');
});

test('independent tasks survive restart and backup without creating Markdown notes or posting personal data',async t=>{
  const {repo,db,change,dataDir}=await setup(t);
  const n=repo.createNote({title:'保留清单',body:'- [ ] 计划'});
  const original=repo.listTodos();
  const one=change('add',task).items[0];
  change('edit',{done:true},one.id);
  assert.equal(repo.getCounts().all,1);
  assert.equal(repo.getCounts().syncPending,0);
  assert.deepEqual(repo.listTodos(),original);
  const backup=JSON.parse(fs.readFileSync(repo.createBackup().files[0],'utf8'));
  assert.equal(backup.personalTasks[0].id,one.id);
  change('remove',null,one.id);
  assert.equal(taskView(db).items.length,0);
  repo.restoreBackupObject(backup,'merge');
  assert(!taskView(db).enabled);
  assert(taskView(db).items[0].done);
  repo.updateNote(n.id,{body:'- [ ] 另一项'});
  assert.throws(()=>repo.toggleTodo(n.id,0,true,n.localRev),{status:409});
  repo.close();
  const again=await createRepository({dataDir});
  try {assert.equal(taskView(again.db).items[0].id,one.id);}
  finally {again.close();}
});

test('concurrent changes merge separate fields, deletes propagate and editing wins over concurrent deletion',()=>{
  const checked={...task,done:true},priority={...task,priority:'high'};
  assert.deepEqual(mergeTasks([task],[checked],[priority]),[{...checked,priority:'high'}]);
  assert.deepEqual(mergeTasks([task],[],[task]),[]);
  assert.deepEqual(mergeTasks([task],[task],[]),[]);
  assert.deepEqual(mergeTasks([task],[checked],[]),[checked]);
  assert.deepEqual(mergeTasks([task],[],[priority]),[priority]);
  assert.deepEqual(mergeTasks([],[task],[{...task,id:'b'}]).map(t=>t.id),['b','a']);
});

test('version mismatch re-reads remote data, never submits to a different account',async()=>{
  let updates=0;
  const local={...task,done:true};
  const result=await exchangeTasks('1',[task],[local],async body=>{
    if(!body)return {owner:'1',revision:String(updates),items:[updates?{...task,priority:'low'}:task]};
    if(!updates++)throw Object.assign(Error('stale'),{status:409});
    return {owner:'1',revision:'2'};
  });
  assert.deepEqual(result.items,[{...local,priority:'low'}]);
  assert.equal(updates,2);
  await assert.rejects(exchangeTasks('1',[],[task],async()=>({owner:'2',items:[],revision:'5'})),/账号/);
});

test('task sync is opt-in, handles old blogs, offline retry and in-flight edits without a note mutation',async t=>{
  const {repo,db,change}=await setup(t);
  const one=change('add',task).items[0];
  let writes=0;
  const engine={repo,db,async _request(){throw Error('offline');}};
  await syncTasks(engine,session);
  assert.equal(taskView(db).error,'');
  change('enable');
  await syncTasks(engine,{user:{id:1}});
  assert.match(taskView(db).error,/尚未部署/);
  await syncTasks(engine,session);
  assert(taskView(db).pending);
  let cloud=[];
  engine._request=async (route,opts)=>{
    assert.equal(route,'/tasks');
    if(opts.method!=='POST')return {items:cloud,revision:String(writes),owner:'1'};
    cloud=opts.body.items;
    if(writes===0)change('edit',{done:true},one.id);
    return {owner:'1',revision:String(++writes)};
  };
  await syncTasks(engine,session,true);
  assert.equal(writes,0);
  await syncTasks(engine,session);
  assert(!cloud[0].done);
  assert(taskView(db).items[0].done);
  assert(taskView(db).pending);
  await syncTasks(engine,session);
  assert(cloud[0].done);
  assert(!taskView(db).pending);
  assert.equal(repo.getCounts().syncPending,0);
  change('disable');change('remove',null,one.id);
  await syncTasks(engine,session);
  assert.equal(cloud.length,1);
});

test('stale list revisions cannot change the wrong task or overwrite an overlapping change',async t=>{
  const {repo,change}=await setup(t);
  const one=change('add',task).items[0];
  change('edit',{priority:'high'},one.id);
  assert.throws(()=>changeTasks(repo,{op:'edit',rev:1,id:one.id,expected:one,fields:{priority:'low'}},paired),{status:409});
  assert.throws(()=>changeTasks(repo,{op:'remove',rev:1,id:one.id},paired),{status:409});
  const merged=changeTasks(repo,{op:'edit',rev:1,id:one.id,expected:one,fields:{done:true}},paired);
  assert.deepEqual(merged.items,[{...one,priority:'high',done:true}]);
});
