import assert from 'node:assert/strict';
import fs from 'node:fs';

/** 轻量 Cookie Jar + 同源 CSRF 客户端（同时适用于博客 session 与本地笔记本 session）。 */
export class HttpClient {
    constructor(baseUrl, options = {}) {
        this.baseUrl = baseUrl.replace(/\/$/, '');
        this.cookies = new Map();
        this.defaultHeaders = options.headers || {};
        this.localMode = !!options.localMode;
        this.timeoutMs = options.timeoutMs || 30000;
    }

    cookieHeader() {
        return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
    }

    csrf() {
        return this.cookies.get('csrftoken') || '';
    }

    async request(pathname, options = {}) {
        const method = (options.method || 'GET').toUpperCase();
        const url = pathname.startsWith('http') ? pathname : this.baseUrl + pathname;
        const headers = {...this.defaultHeaders, ...options.headers};
        if (!headers.Accept && !headers.accept) headers.Accept = options.raw ? '*/*' : 'application/json';
        let body;
        if (options.json !== undefined) {
            body = JSON.stringify(options.json);
            headers['Content-Type'] = 'application/json';
        } else if (options.form !== undefined) {
            body = new URLSearchParams(options.form).toString();
            headers['Content-Type'] = 'application/x-www-form-urlencoded';
        } else if (options.body !== undefined) {
            body = options.body;
            if (options.contentType && !headers['Content-Type']) headers['Content-Type'] = options.contentType;
        }
        const needsCsrf = !['GET', 'HEAD', 'OPTIONS'].includes(method);
        if (this.localMode) {
            if (needsCsrf && !headers['X-Requested-With']) headers['X-Requested-With'] = 'XMLHttpRequest';
        } else if (needsCsrf && !options.noCsrf) {
            if (!headers['X-CSRFToken'] && this.csrf()) headers['X-CSRFToken'] = this.csrf();
        }
        if (needsCsrf && !headers.Origin && !options.noOrigin) {
            headers.Origin = options.origin || new URL(this.baseUrl).origin;
        }
        const cookie = this.cookieHeader();
        if (cookie && !headers.Cookie) headers.Cookie = cookie;

        const response = await fetch(url, {
            method,
            headers,
            body,
            redirect: options.redirect || 'manual',
            signal: options.signal || AbortSignal.timeout(options.timeoutMs || this.timeoutMs)
        });
        const setCookies = typeof response.headers.getSetCookie === 'function'
            ? response.headers.getSetCookie() : [];
        for (const line of setCookies) {
            const pair = line.split(';', 1)[0];
            const eq = pair.indexOf('=');
            if (eq <= 0) continue;
            const name = pair.slice(0, eq).trim();
            const value = pair.slice(eq + 1).trim();
            if (!value || /Max-Age=0(?:;|$)/i.test(line)) this.cookies.delete(name);
            else this.cookies.set(name, value);
        }
        const buffer = Buffer.from(await response.arrayBuffer());
        const text = buffer.toString('utf8');
        let data = null;
        const contentType = response.headers.get('content-type') || '';
        if (contentType.includes('json') || (!contentType && text.trim().startsWith('{'))) {
            try { data = JSON.parse(text); } catch { data = null; }
        } else if (text.trim().startsWith('{') && (options.expectJson || options.json !== undefined)) {
            try { data = JSON.parse(text); } catch { data = null; }
        }
        return {status: response.status, ok: response.status >= 200 && response.status < 300, headers: response.headers, buffer, text, data};
    }

    async json(pathname, options = {}) {
        const res = await this.request(pathname, {...options, expectJson: true});
        if (!res.ok || res.data === null) {
            const err = new Error(`${options.method || 'GET'} ${pathname} -> HTTP ${res.status}: ${res.text.slice(0, 500)}`);
            err.status = res.status;
            err.body = res.data || res.text.slice(0, 500);
            err.response = res;
            throw err;
        }
        if (options.allowStatus) return res.data;
        return res.data;
    }

    get(pathname) {
        return this.json(pathname, {method: 'GET'});
    }

    post(pathname, json, extra = {}) {
        return this.json(pathname, {method: 'POST', json: json ?? {}, ...extra});
    }

    put(pathname, json, extra = {}) {
        return this.json(pathname, {method: 'PUT', json: json ?? {}, ...extra});
    }

    async ensureSession() {
        const res = await this.request('/', {method: 'GET'});
        return res.status;
    }

    async loginBlogAdmin(username, password, code) {
        await this.request('/admin/login/', {method: 'GET'});
        const form = {csrfmiddlewaretoken: this.csrf(), username, password, next: '/admin/'};
        if (code) form.code = code;
        const res = await this.request('/admin/login/', {method: 'POST', form, expectJson: false});
        if (res.status !== 302 || !this.cookies.get('sessionid')) {
            throw new Error(`博客后台登录失败：HTTP ${res.status}，csrf=${this.csrf().slice(0, 6)}，正文摘要=${res.text.slice(0, 200)}`);
        }
        const location = res.headers.get('location') || '';
        if (location.includes('/admin/login')) throw new Error('博客后台登录被拒绝：' + location);
        return true;
    }

    bearer(token, extra = {}) {
        const headers = {...this.defaultHeaders, ...(extra.headers || {}), Authorization: 'Bearer ' + token};
        const client = new HttpClient(this.baseUrl, {localMode: this.localMode, timeoutMs: this.timeoutMs, headers});
        for (const [k, v] of this.cookies) client.cookies.set(k, v);
        return client;
    }
}

export class E2EReport {
    constructor(title) {
        this.title = title;
        this.startedAt = new Date().toISOString();
        this.results = [];
    }

    get summary() {
        return {
            passed: this.results.filter(r => r.status === 'passed').length,
            failed: this.results.filter(r => r.status === 'failed').length,
            skipped: this.results.filter(r => r.status === 'skipped').length,
            total: this.results.length
        };
    }

    async run(name, fn) {
        const started = Date.now();
        process.stdout.write(`\n[运行] ${name} ... `);
        try {
            const detail = await fn();
            const durationMs = Date.now() - started;
            this.results.push({name, status: 'passed', durationMs, detail: detail ?? null});
            process.stdout.write(`通过 (${durationMs}ms)${detail ? ' · ' + String(detail).slice(0, 120) : ''}\n`);
            return true;
        } catch (error) {
            const durationMs = Date.now() - started;
            const message = error?.stack || String(error);
            this.results.push({name, status: 'failed', durationMs, error: message.slice(0, 5000)});
            process.stdout.write(`失败 (${durationMs}ms)\n  ${String(error?.message || error).slice(0, 800)}\n`);
            return false;
        }
    }

    skip(name, reason) {
        this.results.push({name, status: 'skipped', durationMs: 0, error: reason});
        console.log(`[跳过] ${name}：${reason}`);
    }

    save(filePath, extra = {}) {
        const report = {title: this.title, startedAt: this.startedAt, finishedAt: new Date().toISOString(), summary: this.summary, extra, results: this.results};
        fs.mkdirSync(pathDirname(filePath), {recursive: true});
        fs.writeFileSync(filePath, JSON.stringify(report, null, 2), 'utf8');
        console.log(`\n==== E2E 汇总：通过 ${report.summary.passed} / 失败 ${report.summary.failed} / 跳过 ${report.summary.skipped}（共 ${report.summary.total}） ====`);
        return report;
    }
}

function pathDirname(filePath) {
    const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
    return idx >= 0 ? filePath.slice(0, idx) : '.';
}

export {assert};
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function waitUntil(label, fn, timeoutMs = 20000, intervalMs = 300) {
    const deadline = Date.now() + timeoutMs;
    let last;
    while (Date.now() < deadline) {
        try {
            last = await fn();
            if (last) return last;
        } catch (error) {
            last = error;
        }
        await sleep(intervalMs);
    }
    throw new Error(`等待条件超时（${timeoutMs}ms）：${label}${last instanceof Error ? '；最后错误：' + last.message : ''}`);
}
