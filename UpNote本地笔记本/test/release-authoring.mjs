/** 先比对发行包中的关键代码，再从桌面投稿并检查公开页面。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {startIsolatedStack} from '../../scripts/e2e-isolated-stack.mjs';
import {seedBlogData} from '../../scripts/e2e-helpers.mjs';

const root=fileURLToPath(new URL('..',import.meta.url));
const cache=path.join(root,'desktop','cache');
const dir=fs.mkdtempSync(path.join(cache,'alexnote-package-'));
const jarPath=process.env.BLOG_JAR || path.join(root,'..','target','alexb-blog.jar');
let stack;
try {
  const zip=path.join(root,'发行包','AlexNote-Windows-x64.zip');
  execFileSync('pwsh.exe',['-NoProfile','-Command','[IO.Compression.ZipFile]::ExtractToDirectory($env:QA_ZIP,$env:QA_TARGET)'],
    {windowsHide:true,env:{...process.env,QA_ZIP:zip,QA_TARGET:dir}});
  assert.ok(!fs.existsSync(path.join(dir,'data')));
  assert.ok(!fs.existsSync(path.join(dir,'AlexNote.Test.exe')));
  assert.ok(!fs.existsSync(path.join(dir,'Microsoft.Web.WebView2.WinForms.dll')));
  for (const f of ['AlexNote.exe','src/publication.js','src/server.js','src/sync-engine.js','src/repository.js','src/db.js','public/app.js','public/js/views/editor.js','Microsoft.Web.WebView2.Wpf.dll']) {
    assert.ok(fs.readFileSync(path.join(root,f)).equals(fs.readFileSync(path.join(dir,f))), 'release file mismatch '+f);
  }
  const fx=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319');
  execFileSync(path.join(fx,'csc.exe'),['/nologo','/utf8output','/codepage:65001','/platform:x64','/target:winexe',
    '/out:Probe.exe','/r:System.Xaml.dll',...['WindowsBase','PresentationFramework','PresentationCore'].map(f=>'/r:'+path.join(fx,'WPF',f+'.dll')),
    path.join(root,'test','ReleaseAuthoring.cs')],{cwd:dir,stdio:'inherit',windowsHide:true});
  stack=await startIsolatedStack({jarPath});
  await seedBlogData(stack);
  const child=spawn(path.join(dir,'Probe.exe'),[],{
    cwd:dir,windowsHide:true,stdio:'ignore',
    env:{...process.env,QA_ORIGIN:stack.origin,QA_USER:stack.adminUser,QA_PASS:stack.adminPassword},
  });
  const timeout=setTimeout(()=>child.kill(),80000);
  let exit;
  try {
    exit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',resolve);});
  } finally {clearTimeout(timeout);}
  const report=path.join(dir,'probe.txt');
  assert.equal(exit,0,fs.existsSync(report)?fs.readFileSync(report,'utf8'):'发布包未产生验收结果');
  const rows=await stack.queryJson("select p.body,p.slug,p.status,p.kind,c.name from blog_post p join blog_category c on p.category_id=c.id where p.title='从编辑器投稿'");
  assert.equal(rows.length,1);
  const [row]=rows;
  assert.equal(row.kind,'note');assert.equal(row.status,'published');assert.equal(row.name,'随笔归档');
  assert.match(row.body,/这是确认后的终稿/);
  const publicPage=await fetch(stack.origin+'/post/'+encodeURIComponent(row.slug)+'/');
  assert.equal(publicPage.status,200);
  assert.match(await publicPage.text(),/这是确认后的终稿/);
  const md=path.join(dir,'data','Markdown');
  assert.ok(fs.readdirSync(md).some(f=>f.endsWith('.md') && fs.readFileSync(path.join(md,f),'utf8').includes('这是确认后的终稿')));
  console.log('正式包通过 Windows 原生投稿、博客配对、新建分类、预览返回、草稿转定时、公开发布、本机修订、原文更新、历史与读者页核验。');
} finally {
  if(stack)await stack.stopAll();
  fs.rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:300});
}
