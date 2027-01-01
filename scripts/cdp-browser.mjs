import {spawn} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** 在本机查找 Chrome 或 Edge，用于零依赖 CDP 自动化验证。 */
export function findBrowser() {
    const candidates = [
        process.env.BROWSER_PATH,
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
    ].filter(Boolean);
    for (const candidate of candidates) if (fs.existsSync(candidate)) return candidate;
    throw new Error('未找到 Edge 或 Chrome，可通过 BROWSER_PATH 指定浏览器路径');
}

/**
 * 启动无头浏览器并建立一个可直接发送 CDP 命令的页面对话。
 * 不使用 Playwright/Puppeteer，方便在只有 Node 的机器上复现端到端验证。
 */
export class CdpBrowser {
    constructor(options = {}) {
        this.options = options;
        this.process = null;
        this.profileDir = null;
        this.ws = null;
        this.nextId = 1;
        this.pending = new Map();
        this.listeners = new Map();
        this.exceptions = [];
        this.consoleErrors = [];
        this.acceptDialogs = true;
    }

    async launch() {
        const executable = findBrowser();
        this.profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alexb-cdp-'));
        const portFile = path.join(this.profileDir, 'DevToolsActivePort');
        this.process = spawn(executable, [
            '--headless=new',
            '--disable-gpu',
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding',
            '--remote-debugging-port=0',
            '--remote-allow-origins=*',
            `--user-data-dir=${this.profileDir}`,
            '--window-size=1440,960',
            'about:blank'
        ], {stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true});
        let stderr = '';
        this.process.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-8000); });
        let port = 0;
        for (let i = 0; i < 100 && !port; i++) {
            if (fs.existsSync(portFile)) {
                const lines = fs.readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
                port = Number(lines[0]) || 0;
            }
            if (!port) await sleep(100);
        }
        if (!port) throw new Error('浏览器调试端口未就绪：' + stderr.slice(-500));
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const page = targets.find(t => t.type === 'page');
        if (!page) throw new Error('浏览器没有可用页面 target');
        this.ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 10000);
            this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, {once: true});
            this.ws.addEventListener('error', event => { clearTimeout(timer); reject(new Error('CDP WebSocket 失败 ' + event.message)); }, {once: true});
        });
        this.ws.addEventListener('message', event => {
            const message = JSON.parse(String(event.data));
            if (message.id) {
                const deferred = this.pending.get(message.id);
                if (!deferred) return;
                this.pending.delete(message.id);
                if (message.error) deferred.reject(new Error(`${message.error.message} (${JSON.stringify(message.error.data || '')})`));
                else deferred.resolve(message.result || {});
                return;
            }
            if (message.method === 'Runtime.exceptionThrown') {
                this.exceptions.push(message.params.exceptionDetails?.exception?.description
                    || message.params.exceptionDetails?.text || 'unknown exception');
            }
            if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
                this.consoleErrors.push((message.params.args || []).map(a => a.value ?? a.description ?? '').join(' '));
            }
            if (message.method === 'Page.javascriptDialogOpening' && this.acceptDialogs) {
                this.send('Page.handleJavaScriptDialog', {accept: true}).catch(() => {});
            }
            for (const fn of this.listeners.get(message.method) || []) fn(message.params);
        });
        await this.send('Page.enable');
        await this.send('Runtime.enable');
        await this.send('DOM.enable');
        await this.send('Page.setLifecycleEventsEnabled', {enabled: true}).catch(() => {});
        if (this.options.viewport !== false) {
            await this.send('Emulation.setDeviceMetricsOverride', {
                width: this.options.width || 1440,
                height: this.options.height || 960,
                deviceScaleFactor: 1,
                mobile: false
            });
        }
        return this;
    }

    on(method, fn) {
        if (!this.listeners.has(method)) this.listeners.set(method, new Set());
        this.listeners.get(method).add(fn);
    }

    send(method, params = {}) {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('CDP 连接已关闭'));
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, {resolve, reject});
            this.ws.send(JSON.stringify({id, method, params}));
        });
    }

    async goto(url, waitMs = 300) {
        await this.send('Page.navigate', {url});
        await sleep(waitMs);
        return this.waitFor(() => document.readyState === 'complete', 15000).catch(() => {});
    }

    async evaluate(expression, ...args) {
        const expressionText = typeof expression === 'function'
            ? `(${expression.toString()})(...${JSON.stringify(args)})`
            : expression;
        const result = await this.send('Runtime.evaluate', {
            expression: expressionText,
            awaitPromise: true,
            returnByValue: true,
            userGesture: true
        });
        if (result.exceptionDetails) {
            throw new Error('页面脚本执行失败：' + (result.exceptionDetails.exception?.description || result.exceptionDetails.text));
        }
        return result.result?.value;
    }

    async waitFor(predicate, timeoutMs = 15000, intervalMs = 200) {
        const deadline = Date.now() + timeoutMs;
        let lastError = null;
        while (Date.now() < deadline) {
            try {
                if (await this.evaluate(predicate)) return true;
            } catch (error) {
                lastError = error;
            }
            await sleep(intervalMs);
        }
        throw new Error(`等待页面条件超时 (${timeoutMs}ms)${lastError ? '：' + lastError.message : ''}`);
    }

    /** 按文本点击按钮/链接等可点击元素；exact=false 时包含匹配。 */
    async clickText(selector, text, exact = true) {
        const found = await this.evaluate((sel, expected, exactMatch) => {
            const nodes = [...document.querySelectorAll(sel)].filter(el => el.offsetParent !== null);
            const node = nodes.find(el => {
                const label = (el.innerText || el.textContent || '').trim();
                return exactMatch ? label === expected : label.includes(expected);
            });
            if (!node) return false;
            node.scrollIntoView({block: 'center'});
            node.click();
            return true;
        }, selector, text, exact);
        return Boolean(found);
    }

    /** 通过原生 value setter 赋值并触发 input/change，兼容 Vue 与原生监听器。 */
    async fill(selector, value, index = 0) {
        return this.evaluate((sel, next, idx) => {
            const elements = [...document.querySelectorAll(sel)].filter(el => el.offsetParent !== null || sel.includes('textarea'));
            const el = elements[idx];
            if (!el) return false;
            const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            el.focus();
            if (setter) setter.call(el, next); else el.value = next;
            el.dispatchEvent(new Event('input', {bubbles: true}));
            el.dispatchEvent(new Event('change', {bubbles: true}));
            return true;
        }, selector, value, index);
    }

    async selectValue(selector, value, index = 0) {
        return this.evaluate((sel, next, idx) => {
            const elements = [...document.querySelectorAll(sel)].filter(el => el.offsetParent !== null);
            const el = elements[idx];
            if (!el) return false;
            el.value = String(next);
            el.dispatchEvent(new Event('change', {bubbles: true}));
            el.dispatchEvent(new Event('input', {bubbles: true}));
            return el.value === String(next);
        }, selector, value, index);
    }

    async screenshot(filePath, fullPage = false) {
        fs.mkdirSync(path.dirname(path.resolve(filePath)), {recursive: true});
        let clip;
        if (fullPage) {
            const metrics = await this.send('Page.getLayoutMetrics');
            const content = metrics.cssContentSize || metrics.contentSize;
            if (content) clip = {x: 0, y: 0, width: Math.min(content.width, 4000), height: Math.min(content.height, 12000), scale: 1};
        }
        const shot = await this.send('Page.captureScreenshot', {format: 'png', ...(clip ? {clip, captureBeyondViewport: true} : {})});
        fs.writeFileSync(filePath, Buffer.from(shot.data, 'base64'));
        return path.resolve(filePath);
    }

    async close() {
        try { if (this.ws) this.ws.close(); } catch {}
        if (this.process && this.process.exitCode === null) {
            this.process.kill('SIGKILL');
            await Promise.race([
                new Promise(resolve => this.process.once('exit', resolve)),
                sleep(3000)
            ]);
        }
        if (this.profileDir) {
            for (let attempt = 0; attempt < 5; attempt++) {
                try {
                    fs.rmSync(this.profileDir, {recursive: true, force: true});
                    break;
                } catch {
                    await sleep(300);
                }
            }
        }
    }
}

export {sleep};
export function fileUrl(filePath) {
    return pathToFileURL(path.resolve(filePath)).href;
}
