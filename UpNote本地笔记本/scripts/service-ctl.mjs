import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.UPNOTE_DATA_DIR || path.join(rootDir, 'data');
const rtFile = path.join(dataDir, '.runtime.json');

function readRuntime() {
  try { return JSON.parse(fs.readFileSync(rtFile, 'utf8')); } catch { return null; }
}

async function healthOk(rt, timeoutMs = 1500) {
  if (!rt?.port || !rt?.pid) return false;
  try {
    const res = await fetch(`http://127.0.0.1:${rt.port}/local-api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return false;
    const j = await res.json();
    return j.ok === true && j.pid === rt.pid;
  } catch { return false; }
}

function pidAlive(pid) {
  if (!pid || typeof pid !== 'number') return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; }
}

async function cmdIsRunning() {
  const rt = readRuntime();
  process.exit(await healthOk(rt) ? 0 : 1);
}

async function cmdWaitReady() {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const rt = readRuntime();
    if (await healthOk(rt, 1200)) {
      console.log(`就绪：http://127.0.0.1:${rt.port}/`);
      process.exit(0);
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  process.exit(1);
}

function verifyPidCommandLine(pid) {
  if (!pid || pid === process.pid) return false;
  try {
    const out = execFileSync('powershell.exe', [
      '-NoProfile', '-Command',
      `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue).CommandLine`,
    ], { encoding: 'utf8', timeout: 8000, windowsHide: true }).trim();
    const norm = out.replace(/\\/g, '/').toLowerCase();
    const rootNorm = rootDir.replace(/\\/g, '/').toLowerCase();
    return norm.includes('server.js') && (norm.includes(rootNorm) || norm.includes('upnote本地笔记本'));
  } catch { return false; }
}

async function cmdStop() {
  const rt = readRuntime();
  if (!rt?.port) {
    console.log('未找到正在运行的本地笔记本记录。');
    return;
  }
  let stopped = false;
  try {
    const res = await fetch(`http://127.0.0.1:${rt.port}/local-api/shutdown`, {
      method: 'POST',
      headers: { 'X-Runtime-Token': rt.runtimeToken || '' },
      signal: AbortSignal.timeout(3000),
    });
    if (res.ok) stopped = true;
  } catch { /* fall through */ }

  const deadline = Date.now() + 6000;
  while (Date.now() < deadline && pidAlive(rt.pid)) {
    await new Promise((r) => setTimeout(r, 200));
  }
  if (pidAlive(rt.pid) && verifyPidCommandLine(rt.pid)) {
    try { execFileSync('taskkill', ['/PID', String(rt.pid), '/F'], { stdio: 'ignore' }); } catch { /* ignore */ }
  }
  const killDeadline = Date.now() + 4000;
  while (Date.now() < killDeadline && pidAlive(rt.pid)) {
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!pidAlive(rt.pid)) {
    try { fs.unlinkSync(rtFile); } catch { /* ignore */ }
    console.log('本地笔记本服务已停止。');
  } else {
    console.error('服务仍在运行，请稍候或检查任务管理器。');
    process.exitCode = 1;
  }
  void stopped;
}

function findBrowser() {
  const candidates = [
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft\\Edge\\Application\\msedge.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

async function cmdOpen() {
  const rt = readRuntime();
  if (!rt?.port) { console.error('服务尚未启动'); process.exit(1); }
  const url = `http://127.0.0.1:${rt.port}/`;
  const forceBrowser = process.argv.includes('--browser');
  const browser = findBrowser();
  if (browser && !forceBrowser) {
    spawn(browser, [`--app=${url}`], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn('cmd', ['/c', 'start', '""', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
  }
}

function cmdInstallStartup() {
  const startupDir = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  fs.mkdirSync(startupDir, { recursive: true });
  const vbsPath = path.join(startupDir, 'UpNoteLocalNotebook.vbs');
  const batPath = path.join(rootDir, '启动笔记本.bat');
  const vbsContent = [
    'Set sh = CreateObject("Wscript.Shell")',
    `sh.Run "cmd /c " & Chr(34) & Chr(34) & "${batPath.replace(/"/g, '')}" & Chr(34) & " --background" & Chr(34), 0, False`,
  ].join('\r\n') + '\r\n';
  fs.writeFileSync(vbsPath, '﻿' + vbsContent, { encoding: 'utf16le' });
  console.log('已安装开机启动（仅后台同步，不自动弹窗）：' + vbsPath);
}

function cmdUninstallStartup() {
  const startupDir = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
  const vbsPath = path.join(startupDir, 'UpNoteLocalNotebook.vbs');
  if (fs.existsSync(vbsPath)) {
    fs.unlinkSync(vbsPath);
    console.log('已取消开机启动。');
  } else {
    console.log('未安装开机启动，无需清理。');
  }
}

const cmd = process.argv[2];
if (cmd === 'is-running') await cmdIsRunning();
else if (cmd === 'wait-ready') await cmdWaitReady();
else if (cmd === 'stop') await cmdStop();
else if (cmd === 'open') await cmdOpen();
else if (cmd === 'install-startup') cmdInstallStartup();
else if (cmd === 'uninstall-startup') cmdUninstallStartup();
else {
  console.log('Usage: node scripts/service-ctl.mjs <is-running|wait-ready|stop|open|install-startup|uninstall-startup>');
  process.exitCode = 1;
}
