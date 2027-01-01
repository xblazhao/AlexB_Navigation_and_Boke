/** 在测试安装目录演练客户端更新，检查更新程序的执行结果。 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import http from 'node:http';
import {spawn,execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {once} from 'node:events';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
import {serve} from '../../frontend/server/index.js';
import {checkRelease} from '../../frontend/server/check-alexnote.js';

const root=fileURLToPath(new URL('..',import.meta.url));
const feed=path.resolve(root,'../frontend/dist/static/alexnote/windows-x64');
const release=checkRelease(feed);
const cache=path.join(root,'desktop','cache');
const channel='/static/alexnote/windows-x64/';
const website=serve({host:'127.0.0.1',port:0});
await once(website,'listening');
const blog='http://127.0.0.1:'+website.address().port;
let checkCount=0,downloadCount=0;
let altered=false;
const proxy=http.createServer(async(req,res)=>{
  if(req.headers.authorization || req.headers.cookie || req.headers['x-sync-device'])altered=true;
  if(req.url===channel+'latest.json'){
    checkCount++;
    const response=await fetch(blog+req.url);
    const envelope=await response.json();
    if(checkCount===1)envelope.signature=Buffer.alloc(384).toString('base64');
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(envelope));
  }else if(req.url===channel+release.filename){
    downloadCount++;
    if(downloadCount===1) {
      const damaged=fs.readFileSync(path.join(feed,release.filename));
      damaged[73]^=1;res.writeHead(200,{'Content-Length':damaged.length});res.end(damaged);return;
    }
    if(downloadCount===2){
      res.writeHead(200,{'Content-Length':release.size});res.write('wait');return;
    }
    const resp=await fetch(blog+req.url);
    res.writeHead(resp.status,{'Content-Length':Number(resp.headers.get('content-length'))});
    for await(const chunk of resp.body)res.write(chunk);
    res.end();
  }else res.writeHead(404).end();
});
proxy.listen(0,'127.0.0.1');
await once(proxy,'listening');
const origin='http://127.0.0.1:'+proxy.address().port;
const fx=path.join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319');
const csc=path.join(fx,'csc.exe');
const ps=(cwd,cmd,extra={})=>execFileSync('pwsh.exe',['-NoProfile','-Command',"$ErrorActionPreference='Stop';"+cmd],
  {cwd,env:{...process.env,...extra},windowsHide:true,encoding:'utf8'});
async function waitFor(condition,seconds=75){
  for(let i=0;i<seconds*5;i++){if(condition())return;await delay(200);}
  throw Error('update wait timed out');
}
async function exercise(rollback){
  checkCount=0;downloadCount=0;
  const dir=fs.mkdtempSync(path.join(cache,'alexnote-updater-test-'));
  const read=f=>fs.readFileSync(path.join(dir,f),'utf8');
  const exists=f=>fs.existsSync(path.join(dir,f));
  const data=path.join(dir,'data');
  let lock;
  try{
    ps(dir,'[IO.Compression.ZipFile]::ExtractToDirectory($env:QA_ZIP,(Get-Location).Path)',{QA_ZIP:path.join(feed,release.filename)});
    fs.mkdirSync(data);
    fs.writeFileSync(path.join(data,'config.json'),JSON.stringify({serverUrl:origin,autoSync:false}));
    fs.writeFileSync(path.join(data,'personal.keep'),'retained');
    fs.writeFileSync(path.join(dir,'previous.cs'),'[assembly:System.Reflection.AssemblyVersion("2.3.99.0")]\n[assembly:System.Reflection.AssemblyFileVersion("2.3.99.0")]');
    const desktop=path.join(root,'desktop');
    const common=['/nologo','/codepage:65001','/utf8output','/target:winexe','/platform:x64',
      '/resource:'+path.resolve(root,'../frontend/server/alexnote-key.json')+',alexnote-key.json',
      '/r:System.Web.Extensions.dll','/r:System.IO.Compression.dll'];
    const compile=args=>execFileSync(csc,[...common,...args,'previous.cs'],{cwd:dir,windowsHide:true,stdio:'inherit'});
    const helperSource=fs.readFileSync(path.join(desktop,'updater','Apply.cs'),'utf8');
    fs.writeFileSync(path.join(dir,'Apply.cs'),rollback==='probe'?helperSource.replace('Probe(Root);','throw new IOException("模拟新版自检异常");'):helperSource);
    compile(['/out:runtime/AlexNote.Update.exe','/r:System.Windows.Forms.dll',path.join(desktop,'ReleaseFeed.cs'),'Apply.cs']);
    compile(['/out:AlexNote.exe','/main:ExerciseEntry','/r:System.Net.Http.dll','/r:System.Xaml.dll','/r:System.IO.Compression.FileSystem.dll','/r:System.Xml.Linq.dll',
      ...['WindowsBase','PresentationCore','PresentationFramework','WindowsFormsIntegration'].map(f=>'/r:'+path.join(fx,'WPF',f+'.dll')),
      ...['Microsoft.Web.WebView2.Core','Microsoft.Web.WebView2.Wpf','ICSharpCode.AvalonEdit','ExcelDataReader'].map(f=>'/r:'+f+'.dll'),
      ...fs.readdirSync(desktop).filter(f=>f.endsWith('.cs')).map(f=>path.join(desktop,f)),path.join(root,'test','UpdateExercise.cs')]);
    const old=fs.readFileSync(path.join(dir,'AlexNote.exe'));
    fs.appendFileSync(path.join(dir,'使用说明.md'),'\nold-version');
    if(rollback==='lock') {
      lock=spawn('pwsh.exe',['-NoProfile','-Command',"$f=[IO.File]::OpenRead((Resolve-Path -LiteralPath './vendor/katex/katex.min.js'));try{[IO.File]::WriteAllText((Join-Path (Get-Location) 'held'), 'yes');[Console]::ReadLine()}finally{$f.Dispose()}"],
        {cwd:dir,stdio:['pipe','ignore','inherit'],windowsHide:true});
      await waitFor(()=>exists('held'),6);
    }
    const app=spawn(path.join(dir,'AlexNote.exe'),[],{cwd:dir,windowsHide:true,env:{...process.env,UPNOTE_DATA_DIR:data}});
    const timeout=setTimeout(()=>app.kill(),70000);
    const [exit]=await once(app,'exit');clearTimeout(timeout);
    assert.equal(exit,0,exists('failure.txt')?read('failure.txt'):'old client stopped');
    assert.equal(altered,false);
    assert.equal(downloadCount,3);
    if(rollback){
      await waitFor(()=>exists('restored.txt') || exists('.alexnote-update-error.txt') && read('.alexnote-update-error.txt').includes('无法完全恢复'));
      assert(exists('restored.txt'));
      assert(exists('.alexnote-update-error.txt'));
      assert(read('.alexnote-update-error.txt').includes(rollback==='probe'?'模拟新版自检异常':'katex.min.js'),read('.alexnote-update-error.txt'));
      assert(old.equals(fs.readFileSync(path.join(dir,'AlexNote.exe'))));
      assert(read('使用说明.md').endsWith('old-version'));
    }else{
      await waitFor(()=>exists('data/.runtime.json') && !exists('.alexnote-applying') || exists('restored.txt'));
      assert(!exists('restored.txt'),exists('.alexnote-update-error.txt')?read('.alexnote-update-error.txt'):'unexpected rollback');
      assert(fs.readFileSync(path.join(root,'AlexNote.exe')).equals(fs.readFileSync(path.join(dir,'AlexNote.exe'))));
      await delay(1600);
      const port=JSON.parse(read('data/.runtime.json')).port;
      const health=await (await fetch('http://127.0.0.1:'+port+'/local-api/health')).json();
      assert(health.ok);
      fs.copyFileSync(path.join(dir,'update-preview.png'),path.join(cache,'update-preview.png'));
      const closed=ps(dir,"$p=Get-Process -Name AlexNote -ErrorAction SilentlyContinue|Where-Object {$_.Path -eq (Join-Path (Get-Location) 'AlexNote.exe')};if($p){$p.CloseMainWindow();$p.WaitForExit(15000)}");
      assert.match(closed,/True/);
    }
    const db=new DatabaseSync(path.join(data,'notebook.sqlite'),{readOnly:true});
    assert.equal(db.prepare('select body from notes where id=?').get(read('note-id.txt')).body,'开头，最后一行。');
    assert.equal(JSON.parse(db.prepare("select value from settings where key='personal_tasks'").get().value).items[0].text,'更新后保留');
    assert.equal(JSON.parse(db.prepare("select value from settings where key='user_settings'").get().value).fontSize,18);
    db.close();
    assert.equal(read('data/personal.keep'),'retained');
    console.log(rollback?rollback+' 模式下原版、原笔记、任务和设置完整':'签名、取消、损坏包拒绝、更新重启、最后输入和任务持久化全部通过');
  }catch(e){
    if(exists('.alexnote-update-error.txt'))console.log(read('.alexnote-update-error.txt'));
    if(exists('failure.txt'))console.log(read('failure.txt'));
    throw e;
  }finally{
    if(lock && lock.exitCode===null){lock.stdin.end('\n');await once(lock,'exit');}
    await delay(800);
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:6,retryDelay:400});
  }
}
try {
  const resp=await fetch(blog+channel+'latest.json');
  assert.equal(resp.headers.get('cache-control'),'no-store');
  const zip=await fetch(blog+channel+release.filename,{method:'HEAD'});
  assert.equal(Number(zip.headers.get('content-length')),release.size);
  await exercise('lock');
  await exercise('probe');
  await exercise(false);
}finally{
  proxy.closeAllConnections();proxy.close();
  website.closeAllConnections();website.close();
}
