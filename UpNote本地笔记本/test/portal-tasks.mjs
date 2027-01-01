/** 用隔离站点和临时笔记本验证首页待办的跨端同步。 */
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CdpBrowser} from '../../scripts/cdp-browser.mjs';
import {HttpClient,waitUntil} from '../../scripts/e2e-clients.mjs';
import {startIsolatedStack} from '../../scripts/e2e-isolated-stack.mjs';
import {createNotebookServer} from '../src/server.js';

const root=fileURLToPath(new URL('..',import.meta.url));
const stack=await startIsolatedStack({jarPath:process.env.BLOG_JAR||path.join(root,'..','target','alexb-blog.jar')});
let browser,app;
try {
  app=await createNotebookServer({rootDir:root,dataDir:path.join(stack.workDir,'tasks-client'),port:0,startSync:false});
  const local=new HttpClient(app.origin,{localMode:true});
  await local.ensureSession();
  await local.post('/local-api/sync/pair',{serverUrl:stack.origin,username:stack.adminUser,password:stack.adminPassword});
  await local.post('/local-api/sync/now?wait=1',{});
  assert.match((await local.get('/local-api/sync/status')).updateHint,/^\d+\.\d+\.\d+$/);
  browser=await new CdpBrowser({width:1366,height:800}).launch();
  await browser.goto(stack.origin+'/admin/login/',600);
  await browser.fill('input[name="username"]',stack.adminUser);
  await browser.fill('input[name="password"]',stack.adminPassword);
  await browser.evaluate(()=>document.querySelector('input[name="password"]').form.requestSubmit());
  await browser.waitFor(()=>location.pathname.startsWith('/admin') && !location.pathname.includes('/login'));
  await browser.goto(stack.origin+'/',850);
  async function openTasks(){
    await browser.evaluate(()=>window.dispatchEvent(new Event('portal-tools')));
    await browser.waitFor(()=>document.querySelector('dialog[open]'));
    await browser.clickText('.portal-dialog button','待办');
    await browser.waitFor(()=>document.querySelector('.portal-dialog input[type=date]'));
  }
  await openTasks();
  await browser.fill('.portal-dialog input[maxlength="200"]','从博客写一条任务');
  await browser.evaluate(()=>{
    const form=document.querySelector('.portal-dialog .panel-form');
    const date=form.querySelector('input[type=date]');
    date.value='2027-06-01';date.dispatchEvent(new Event('input',{bubbles:true}));
    const level=form.querySelector('select');level.value='high';level.dispatchEvent(new Event('change',{bubbles:true}));
    form.requestSubmit();
  });
  await browser.waitFor(()=>document.querySelector('.tool-task-row')?.innerText.includes('从博客'));
  await browser.clickText('.portal-dialog button','与笔记本同步');
  await browser.waitFor(()=>document.querySelector('.portal-dialog').innerText.includes('已同步到账号'));
  const before=(await local.get('/local-api/todos')).personal;
  assert.equal(before.items.length,0);
  await local.post('/local-api/todos/personal',{rev:before.rev,op:'enable'});
  const result=await local.post('/local-api/todos/sync',{});
  assert.equal(result.items.length,1);
  assert.equal(result.items[0].priority,'high');
  assert.equal(result.items[0].due,'2027-06-01');
  const count=app.repo.getCounts().all;
  await browser.goto(app.origin,500);
  await browser.evaluate(()=>document.querySelector('[data-panel=todos]').click());
  await browser.waitFor(()=>document.querySelector('.task-line')?.innerText.includes('从博客'));
  await browser.evaluate(()=>document.querySelector('[data-task-field=done]').click());
  await browser.waitFor(()=>document.querySelector('.task-line.done'));
  await browser.fill('[data-form=personal-task] input[name=text]','从电脑添加');
  await browser.evaluate(()=>document.querySelector('[data-form=personal-task]').requestSubmit());
  await browser.waitFor(()=>document.querySelectorAll('.task-line').length===2);
  await browser.evaluate(()=>document.querySelectorAll('[data-action=task-edit]')[1].click());
  await browser.waitFor(()=>document.querySelector('[data-form=modal-generic]'));
  await browser.fill('[data-form=modal-generic] input[name=text]','电脑端已编辑');
  await browser.evaluate(()=>document.querySelector('[data-form=modal-generic]').requestSubmit());
  await browser.waitFor(()=>document.querySelector('.task-list').innerText.includes('电脑端已编辑'));
  assert.equal(app.repo.getCounts().all,count);
  await local.post('/local-api/todos/sync',{});
  await browser.goto(stack.origin+'/',800);
  await openTasks();
  await browser.waitFor(()=>document.querySelectorAll('.tool-task-row').length===2);
  assert(await browser.evaluate(()=>document.querySelector('.tool-task-row input').checked));
  assert(await browser.evaluate(()=>document.querySelector('.portal-dialog').innerText.includes('电脑端已编辑')));
  await browser.evaluate(()=>document.querySelector('.tool-task-row button').click());
  await waitUntil('网页删除同步到本地',async()=>{
    const state=(await local.get('/local-api/todos')).personal;
    return state.items.length===1 && state.items[0]?.text==='电脑端已编辑';
  },20000,300);
  assert.deepEqual(browser.exceptions,[]);
  console.log('通过博客工具栏与笔记本的实际界面测试，覆盖授权、创建、截止日期、优先级、勾选、编辑、删除、持久化和定时同步。');
} catch(error) {
  if(browser)console.log('隔离界面',await browser.evaluate(()=>document.querySelector('dialog[open],.task-board')?.innerText.slice(0,350)),browser.exceptions.slice(0,2));
  throw error;
}finally{
  await browser?.close();
  await app?.close();
  await stack.stopAll();
}
