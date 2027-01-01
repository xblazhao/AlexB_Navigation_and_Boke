import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { requireServerUrl } from './sync-http.js';

export const DEFAULT_SERVER_URL = 'http://wv3m3q.ccwu.cc:23232';

export function defaultConfig() {
  return {
    serverUrl: DEFAULT_SERVER_URL,
    deviceId: crypto.randomUUID(),
    deviceName: os.hostname() || 'local-notebook',
    autoSync: true,
    pollIntervalMs: 5000,
    pushDebounceMs: 800,
  };
}

export class ConfigStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = path.join(dataDir, 'config.json');
    fs.mkdirSync(dataDir, { recursive: true });
    this.value = this._load();
  }

  _load() {
    const def = defaultConfig();
    let loaded = {};
    try {
      if (fs.existsSync(this.filePath)) loaded = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) || {};
    } catch {
      loaded = {};
    }
    const merged = { ...def, ...loaded };
    merged.serverUrl = String(merged.serverUrl || DEFAULT_SERVER_URL).replace(/\/+$/, '');
    if (!merged.deviceId || typeof merged.deviceId !== 'string') merged.deviceId = def.deviceId;
    if (typeof merged.deviceName !== 'string' || !merged.deviceName) merged.deviceName = def.deviceName;
    merged.pollIntervalMs = Math.max(2000, Number(merged.pollIntervalMs) || 5000);
    merged.pushDebounceMs = Math.max(200, Number(merged.pushDebounceMs) || 800);
    if (JSON.stringify(loaded) !== JSON.stringify(merged)) this._write(merged);
    return merged;
  }

  _write(obj) {
    const tmp = `${this.filePath}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx', flush: true });
      // Windows indexers can briefly hold a newly created file without delete sharing.
      for (let i = 0; ; i++) {
        try { fs.renameSync(tmp, this.filePath); break; }
        catch (err) {
          if (i >= 6 || !['EPERM','EBUSY','EACCES'].includes(err.code)) throw err;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * 2 ** i);
        }
      }
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* rename consumed it */ }
    }
  }

  get() {
    return { ...this.value };
  }

  update(patch = {}) {
    const allowed = ['serverUrl', 'deviceId', 'deviceName', 'autoSync', 'pollIntervalMs', 'pushDebounceMs'];
    const next = { ...this.value };
    let serverChanged = false;
    for (const k of allowed) {
      if (patch[k] !== undefined) {
        if (k === 'serverUrl') {
          const normalized = String(patch[k]).trim().replace(/\/+$/, '');
          if (normalized && normalized !== next.serverUrl) {
            next.serverUrl = requireServerUrl(normalized);
            serverChanged = true;
          }
        } else if (k === 'pollIntervalMs' || k === 'pushDebounceMs') {
          next[k] = Number(patch[k]) || next[k];
        } else {
          next[k] = patch[k];
        }
      }
    }
    if (JSON.stringify(this.value) !== JSON.stringify(next)) this._write(next);
    this.value = next;
    return { config: this.get(), serverChanged };
  }
}
