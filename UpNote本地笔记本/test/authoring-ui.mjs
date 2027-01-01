/** 通过浏览器操作编辑界面，检查投稿选项和实际提交结果。 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import {CdpBrowser} from '../../scripts/cdp-browser.mjs';
import {createMockBlogServer} from './mock-blog.mjs';
import {createNotebookServer} from '../src/server.js';

const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'alexnote-browser-'));
const mock=await createMockBlogServer();
let browser,app;
try {
  mock.seed('category',14,{name:'编辑',slug:'author'});
  mock.seed('library_book',22,{title:'测试阅读',author:'测试'});
  app=await createNotebookServer({dataDir,port:0,startSync:false});
  await app.sync.pair({serverUrl:mock.url,token:mock.token});
  await app.sync.syncNow({manual:true});
  const draft=app.repo.createNote({title:'本机写稿',body:'试稿'});
  browser=await new CdpBrowser({width:1240,height:800}).launch();
  await browser.goto(app.origin);
  await browser.waitFor(()=>document.querySelector('#editor-input')?.value==='试稿');
  assert(await browser.evaluate(()=>!document.querySelector('[data-action=new-tag],[data-view=tag],[data-value=reference]')));
  await browser.evaluate(()=>document.querySelector('#ed-header [data-action=note-sync]').click());
  await browser.waitFor(()=>document.querySelector('form [name=libraryBookId]'));
  await browser.evaluate(()=>{
    const form=document.querySelector('[data-form=modal-generic]');
    form.elements.kind.value='library';
    form.elements.kind.dispatchEvent(new Event('change',{bubbles:true}));
    form.elements.libraryBookId.value='22';
    form.elements.categoryId.value='14';
    form.elements.status.value='scheduled';
    form.elements.status.dispatchEvent(new Event('change',{bubbles:true}));
  });
  assert(await browser.evaluate(()=>document.querySelector('form [name=libraryBookId]').offsetWidth>0 && document.querySelector('form [name=publishAt]').offsetWidth>0));
  assert.equal(app.repo.getNoteRow(draft.id).remote_type,null);
  await browser.evaluate(()=>{
    const form=document.querySelector('[data-form=modal-generic]');
    form.elements.kind.value='article';
    form.elements.status.value='draft';
    form.elements.status.dispatchEvent(new Event('change',{bubbles:true}));
    form.requestSubmit();
  });
  await browser.waitFor(()=>!document.querySelector('[data-form=modal-generic]'));
  const note=app.repo.getNoteDetail(draft.id).note;
  assert.equal(note.status,'draft');
  assert.equal(note.kind,'article');
  assert.equal(String(note.categoryId),'14');
  assert.equal(note.libraryBookId,null);
  assert.equal(mock.itemView('post',note.remoteId).data.category_id,14);
  assert.equal(mock.state.appliedCreateCount,1);
  assert.deepEqual(browser.exceptions,[]);
  console.log('本机浏览器兼容入口的提交前暂存、分类、类型切换、书目和定时字段检查通过。');
} catch(error) {
  if(browser)console.error(await browser.evaluate(()=>document.body.innerText.slice(-310)),browser.exceptions);
  throw error;
} finally {
  await browser?.close();
  await app?.close();
  await mock.close();
  fs.rmSync(dataDir,{recursive:true,force:true,maxRetries:4});
}
