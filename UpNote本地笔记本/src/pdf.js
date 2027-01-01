import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export function findBrowserExecutable() {
  const envPath = process.env.BROWSER_PATH;
  if (envPath && typeof envPath === 'string') {
    const trimmed = envPath.trim().replace(/^"|"$/g, '');
    if (trimmed && fs.existsSync(trimmed)) return trimmed;
  }

  const candidates = process.platform === 'win32'
    ? [
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    ]
    : [
      '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
      '/usr/bin/microsoft-edge', '/usr/bin/google-chrome-stable', '/snap/bin/chromium',
    ];

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }

  const names = process.platform === 'win32'
    ? ['msedge.exe', 'chrome.exe']
    : ['chromium', 'chromium-browser', 'google-chrome', 'microsoft-edge'];
  for (const name of names) {
    try {
      const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [name], { encoding: 'utf8', timeout: 5000, windowsHide: true });
      if (r.status === 0 && r.stdout) {
        const first = r.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
        if (first && fs.existsSync(first)) return first;
      }
    } catch {
      // 忽略查询失败
    }
  }
  return null;
}

function injectPageCss(html, pageSize, landscape) {
  const rawSize = String(pageSize || 'A4').trim();
  const allowedSizes = new Set(['A3', 'A4', 'A5', 'Letter', 'Legal', 'Tabloid']);
  const size = allowedSizes.has(rawSize) ? rawSize : 'A4';
  const margin = landscape ? '15mm' : '16mm';
  const pageCss = `<style id="upnote-pdf-page">@page { size: ${size}${landscape ? ' landscape' : ''}; margin: ${margin}; }</style>`;
  const s = String(html || '');
  if (/<\/head\s*>/i.test(s)) return s.replace(/<\/head\s*>/i, `${pageCss}</head>`);
  if (/<body[^>]*>/i.test(s)) return s.replace(/<body[^>]*>/i, (m) => `${m}${pageCss}`);
  return pageCss + s;
}

function isValidPdf(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size <= 500) return false;
    const fd = fs.openSync(filePath, 'r');
    try {
      const head = Buffer.alloc(4);
      fs.readSync(fd, head, 0, 4, 0);
      return head.toString('ascii') === '%PDF';
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function runBrowserOnce(browser, htmlPath, pdfPath, profileDir, args, timeoutMs) {
  return new Promise((resolve) => {
    let stderrTail = '';
    let stdoutTail = '';
    let settled = false;
    const child = spawn(browser, [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-data-dir=${profileDir}`,
      ...args,
      `--print-to-pdf=${pdfPath}`,
      '--virtual-time-budget=3000',
      pathToFileURL(htmlPath).href,
    ], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      finish({ ok: false, timedOut: true, stderr: stderrTail || '导出 PDF 超时' });
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdoutTail = (stdoutTail + chunk.toString('utf8')).slice(-4096);
    });
    child.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-8192);
    });
    child.on('error', (err) => {
      finish({ ok: false, stderr: `${err.message}\n${stderrTail}` });
    });
    child.on('close', (code) => {
      // Windows 下浏览器有时退出码非 0 但已生成 PDF，交由文件校验判断
      const valid = isValidPdf(pdfPath);
      finish({ ok: valid, code, stderr: stderrTail || stdoutTail });
    });
  });
}

export async function renderPdf(html, options = {}) {
  const browser = findBrowserExecutable();
  if (!browser) throw new Error('未找到可用的 Edge/Chrome 浏览器可执行文件，无法导出 PDF');

  const workDir = options.workDir ? String(options.workDir) : os.tmpdir();
  fs.mkdirSync(workDir, { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(workDir, 'upnote-pdf-'));
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 45000;
  const htmlPath = path.join(tempDir, 'print.html');
  const pdfPath = path.join(tempDir, 'output.pdf');
  const profileDir = path.join(tempDir, 'profile');

  try {
    const prepared = injectPageCss(html, options.pageSize || 'A4', Boolean(options.landscape));
    fs.writeFileSync(htmlPath, prepared, 'utf8');

    let result = await runBrowserOnce(
      browser, htmlPath, pdfPath, profileDir,
      ['--no-pdf-header-footer'], timeoutMs,
    );
    if (!result.ok && !result.timedOut && !isValidPdf(pdfPath)) {
      try { fs.rmSync(pdfPath, { force: true }); } catch { /* ignore */ }
      result = await runBrowserOnce(browser, htmlPath, pdfPath, profileDir, [], timeoutMs);
    }

    if (!result.ok || !isValidPdf(pdfPath)) {
      const reason = result.timedOut ? '生成超时' : `浏览器退出码 ${result.code ?? '未知'}`;
      const stderrSummary = String(result.stderr || '').replace(/\s+/g, ' ').trim().slice(0, 600);
      throw new Error(`PDF 导出失败（${reason}）${stderrSummary ? '：' + stderrSummary : ''}`);
    }

    return fs.readFileSync(pdfPath);
  } finally {
    // 只清理本次创建的独立临时目录
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* 清理失败不影响已生成结果 */ }
  }
}
