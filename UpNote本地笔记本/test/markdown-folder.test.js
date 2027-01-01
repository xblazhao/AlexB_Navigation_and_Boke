/** 使用临时目录验证磁盘 Markdown 文件和本地笔记之间的同步。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, readdirSync, unlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRepository } from '../src/repository.js';
import { parseImport } from '../src/importers.js';
import CFB from 'cfb';

async function open(t) {
  const dataDir = mkdtempSync(path.join(os.tmpdir(),'alexnote-md-'));
  const repo = await createRepository({ dataDir });
  const file = id => path.join(repo.folder.dir, repo.db.get('SELECT name FROM md_files WHERE note_id=?', id).name);
  t.after(() => { repo.close(); rmSync(dataDir,{recursive:true,force:true}); });
  return {repo, dataDir, file};
}

test('Chinese Markdown bodies round-trip across edits and restart, including duplicate and reserved titles', async t=>{
  const {repo,file,dataDir}=await open(t);
  const source='## 工作笔记\n\n- [ ] 备份\n\n**你好**  \n';
  const a=repo.createNote({title:'NUL',body:source});
  const b=repo.createNote({title:'NUL',body:'二'});
  assert.notEqual(file(a.id),file(b.id));
  assert.equal(readFileSync(file(a.id),'utf8'),source);
  const old=file(a.id);
  repo.updateNote(a.id,{title:'周三/计划'});
  assert.ok(!existsSync(old));
  const changed=file(a.id);
  repo.close();
  writeFileSync(changed,'\uFEFF# 外部编辑\r\n计划');
  const next=await createRepository({dataDir});
  try {
    assert.equal(next.getNoteRow(a.id).body,'# 外部编辑\n计划');
    assert.equal(next.getCounts().all,2);
    assert.equal(next.getCounts().syncPending,0);
  }finally{next.close();}
});

test('unmanaged files enter the local library and a missing file never deletes a note',async t=>{
  const {repo}=await open(t);
  const pathName=path.join(repo.folder.dir,'手稿.md');
  writeFileSync(pathName,'# 手稿');
  repo.folder.scan();
  const n=repo.listNotes().items[0];
  assert.equal(n.remoteType,null);
  repo.updateNote(n.id,{body:'新正文'});
  assert.equal(readFileSync(pathName,'utf8'),'新正文');
  unlinkSync(pathName);
  repo.folder.scan();
  assert.equal(readFileSync(pathName,'utf8'),'新正文');
  repo.deleteForever(n.id,true);
  repo.folder.scan();
  assert.equal(repo.getCounts().all,0);
});

test('external and app edits racing each other retain both revisions; SQL rollback never changes files',async t=>{
  const {repo,file}=await open(t);
  const n=repo.createNote({title:'同一篇',body:'底稿'});
  assert.throws(()=>repo.db.transaction(()=>{
    repo.updateNote(n.id,{body:'回滚'});
    throw new Error('cancel');
  }));
  assert.equal(readFileSync(file(n.id),'utf8'),'底稿');
  writeFileSync(file(n.id),'外部版本');
  repo.updateNote(n.id,{body:'应用版本'});
  repo.folder.scan();
  assert.equal(readFileSync(file(n.id),'utf8'),'应用版本');
  assert.deepEqual(repo.db.all('SELECT body FROM notes').map(r=>r.body).sort(),['应用版本','外部版本'].sort());
  assert.equal(repo.getCounts().syncPending,0);
});

test('blog pulls invalidate stale editors, external changes to a linked post create only a local copy',async t=>{
  const {repo,file}=await open(t);
  const n=repo.createNote({title:'远端',body:'A',remoteType:'post',remoteId:'11',remoteVersion:2,status:'published'},{fromSync:true});
  repo.writeCleanNote(n.id,{body:'B',remoteVersion:3});
  assert.throws(()=>repo.updateNote(n.id,{body:'C',expectedLocalRev:n.localRev}),{status:409});
  writeFileSync(file(n.id),'外部版本');
  repo.folder.scan();
  assert.equal(repo.getNoteRow(n.id).body,'B');
  assert.equal(readFileSync(file(n.id),'utf8'),'B');
  const copy=repo.listNotes({view:'local'}).items[0];
  assert.equal(repo.getNoteRow(copy.id).body,'外部版本');
  assert.equal(repo.getCounts().syncPending,0);
  assert.equal(repo.listNotes({view:'kind',value:'note',blogOnly:'1'}).total,1);
  repo.detachNote(n.id);
  assert.equal(repo.convertLocalToSync(n.id).status,'draft');
});

test('lock suppresses plain text, unlock restores it, invalid UTF-8 never overwrites local data',async t=>{
  const {repo,file}=await open(t);
  const a=repo.createNote({title:'A',body:'A',locked:true});
  assert.equal(readdirSync(repo.folder.dir).length,0);
  repo.updateNote(a.id,{locked:false});
  const target=file(a.id);
  repo.setLockConfig({enabled:true});
  assert.equal(existsSync(target),false);
  repo.setLockConfig({enabled:false});
  writeFileSync(target,Buffer.from([0xff,0xff]));
  repo.folder.scan();
  assert.equal(repo.getNoteRow(a.id).body,'A');
  assert.ok(repo.folder.status.error);
  writeFileSync(target,'B');repo.folder.scan();
  assert.equal(repo.getNoteRow(a.id).body,'B');
  assert.equal(repo.folder.status.error,'');
});

test('legacy Word binary piece table returns Unicode text, spreadsheets and slides are not note imports',async()=>{
  const compound=CFB.utils.cfb_new(),word=Buffer.alloc(8192),table=Buffer.alloc(4096);
  const text='Word 旧版导入示例\r中文测试\r';
  word.writeUInt16LE(0xa5ec,0);word.writeUInt16LE(0xc1,2);word.writeUInt16LE(0x0200,10);
  word.writeUInt32LE(2048,24);word.writeUInt32LE(text.length,76);word.writeUInt32LE(21,0x1a6);
  Buffer.from(text,'utf16le').copy(word,2048);
  table[0]=2;table.writeUInt32LE(16,1);table.writeUInt32LE(text.length,9);table.writeUInt32LE(2048,15);
  CFB.utils.cfb_add(compound,'WordDocument',word);CFB.utils.cfb_add(compound,'1Table',table);
  const buffer=CFB.write(compound,{type:'buffer'});
  const result=await parseImport({filename:'旧稿.doc',buffer});
  assert.equal(result.items[0].markdown,'Word 旧版导入示例\n中文测试');
  for (const ext of ['xls','xlsx','ppt','pptx','pdf']){
    const parsed=await parseImport({filename:'demo.'+ext,buffer}).catch(()=>null);
    assert.equal(parsed?.items?.length||0,0);
  }
});

test('local pins affect desktop sorting but never the blog or upload queue',async t=>{
  const {repo}=await open(t);
  const n=repo.createNote({title:'第一篇',body:'个人手稿'});
  repo.createNote({title:'第二篇',body:'笔记'});
  repo.updateSettings({localPins:[n.id]});
  assert.equal(repo.listNotes({localPins:'1'}).items[0].id,n.id);
  assert.equal(repo.listNotes({view:'pinned'}).total,0);
  assert.equal(repo.getCounts().syncPending,0);
});

test('configuration replacement tolerates temporary Windows sharing violations and keeps the old state on failure', async t=>{
  const fs=(await import('node:fs')).default;
  const {ConfigStore}=await import('../src/config.js');
  const dataDir=mkdtempSync(path.join(os.tmpdir(),'alexnote-config-'));
  t.after(()=>rmSync(dataDir,{recursive:true,force:true}));
  const config=new ConfigStore(dataDir);
  const rename=fs.renameSync;
  let attempts=0;
  t.mock.method(fs,'renameSync',(...args)=>{
    if (++attempts<3) throw Object.assign(new Error('in use'),{code:'EPERM'});
    return rename(...args);
  });
  config.update({deviceName:'新设备'});
  assert.equal(attempts,3);
  fs.renameSync.mock.mockImplementation(()=>{throw Object.assign(new Error('disk full'),{code:'ENOSPC'});});
  assert.throws(()=>config.update({deviceName:'未保存'}),/disk full/);
  assert.equal(config.get().deviceName,'新设备');
  assert.equal(JSON.parse(readFileSync(config.filePath,'utf8')).deviceName,'新设备');
  assert.deepEqual(readdirSync(dataDir),['config.json']);
});
