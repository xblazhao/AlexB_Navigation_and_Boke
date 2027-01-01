import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

function resolvePowerShell() {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const full = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(full) ? full : 'powershell.exe';
}

function runPowerShellStdin(script, inputBase64, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    const psExe = resolvePowerShell();
    const child = spawn(psExe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let done = false;
    const timer = setTimeout(() => {
      if (!done) {
        done = true;
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        reject(new Error('PowerShell DPAPI 调用超时'));
      }
    }, timeoutMs);

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`PowerShell 退出码 ${code}: ${stderr.slice(-500)}`));
      else resolve(stdout.trim());
    });
    child.stdin.on('error', () => { /* EPIPE 由 close 统一处理 */ });
    child.stdin.write(inputBase64, 'utf8');
    child.stdin.end();
  });
}

const DPAPI_PROTECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'try { Add-Type -AssemblyName System.Security -ErrorAction Stop } catch {}',
  '$b64 = [Console]::In.ReadToEnd().Trim()',
  '$bytes = [Convert]::FromBase64String($b64)',
  '$enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($enc))',
].join('\n');

const DPAPI_UNPROTECT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'try { Add-Type -AssemblyName System.Security -ErrorAction Stop } catch {}',
  '$b64 = [Console]::In.ReadToEnd().Trim()',
  '$enc = [Convert]::FromBase64String($b64)',
  '$bytes = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)',
  '[Console]::Out.Write([Convert]::ToBase64String($bytes))',
].join('\n');

export function createSecretStore({ dir }) {
  if (!dir || typeof dir !== 'string') throw new Error('createSecretStore 需要提供 dir 目录');
  const tokenFile = path.join(dir, 'secret-token.json');
  const keyFile = path.join(dir, 'secret-store.bin');
  let lastMode = null; // 'dpapi' | 'aesgcm' | null

  async function readOrCreateAesKey() {
    try {
      const key = await fs.promises.readFile(keyFile);
      if (key.length === 32) return key;
    } catch {
      // 不存在则创建
    }
    const key = crypto.randomBytes(32);
    await fs.promises.writeFile(keyFile, key, { mode: 0o600 });
    try { await fs.promises.chmod(keyFile, 0o600); } catch { /* Windows 下可忽略 */ }
    return key;
  }

  async function saveToken(token) {
    if (typeof token !== 'string' || !token.trim()) {
      throw new Error('要保存的令牌必须是非空字符串');
    }
    await fs.promises.mkdir(dir, { recursive: true });

    if (process.platform === 'win32') {
      try {
        const plainB64 = Buffer.from(token, 'utf8').toString('base64');
        const encB64 = await runPowerShellStdin(DPAPI_PROTECT_SCRIPT, plainB64);
        if (!encB64 || !/^[A-Za-z0-9+/=]+$/.test(encB64)) throw new Error('DPAPI 返回内容无效');
        const payload = JSON.stringify({ mode: 'dpapi', data: encB64 });
        await fs.promises.writeFile(tokenFile, payload, { mode: 0o600 });
        try { await fs.promises.chmod(tokenFile, 0o600); } catch { /* ignore */ }
        lastMode = 'dpapi';
        return;
      } catch {
        // 回退到 AES-256-GCM
      }
    }

    const key = await readOrCreateAesKey();
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([cipher.update(Buffer.from(token, 'utf8')), cipher.final()]);
    const tag = cipher.getAuthTag();
    const payload = JSON.stringify({
      mode: 'aesgcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: enc.toString('base64'),
    });
    await fs.promises.writeFile(tokenFile, payload, { mode: 0o600 });
    try { await fs.promises.chmod(tokenFile, 0o600); } catch { /* ignore */ }
    lastMode = 'aesgcm';
  }

  async function loadToken() {
    let raw;
    try {
      raw = await fs.promises.readFile(tokenFile, 'utf8');
    } catch {
      return '';
    }
    try {
      const parsed = JSON.parse(raw);
      if (parsed.mode === 'dpapi' && parsed.data) {
        const plainB64 = await runPowerShellStdin(DPAPI_UNPROTECT_SCRIPT, String(parsed.data));
        lastMode = 'dpapi';
        return Buffer.from(plainB64, 'base64').toString('utf8');
      }
      if (parsed.mode === 'aesgcm' && parsed.iv && parsed.tag && parsed.data) {
        const key = await fs.promises.readFile(keyFile);
        if (key.length !== 32) return '';
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parsed.iv, 'base64'));
        decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
        const dec = Buffer.concat([decipher.update(Buffer.from(parsed.data, 'base64')), decipher.final()]);
        lastMode = 'aesgcm';
        return dec.toString('utf8');
      }
      return '';
    } catch {
      // 解密失败不覆盖原文件，返回空串提示重新配对
      return '';
    }
  }

  async function clearToken() {
    try { await fs.promises.rm(tokenFile, { force: true }); } catch { /* ignore */ }
    lastMode = null;
  }

  function protection() {
    if (lastMode === 'dpapi') return 'DPAPI';
    if (lastMode === 'aesgcm') return 'AES-GCM';
    try {
      const parsed = JSON.parse(fs.readFileSync(tokenFile, 'utf8'));
      if (parsed.mode === 'dpapi') return 'DPAPI';
      if (parsed.mode === 'aesgcm') return 'AES-GCM';
    } catch {
      // 无文件时按平台能力预估
    }
    return process.platform === 'win32' ? 'DPAPI' : 'AES-GCM';
  }

  return { saveToken, loadToken, clearToken, protection };
}
