import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {sql} from './sql.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export {sql};

export async function freePort() {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            const port = server.address().port;
            server.close(() => resolve(port));
        });
    });
}

function runSync(command, args, options = {}) {
    // 关键：stdio 必须指向文件句柄而非 pipe，否则 pg_ctl 拉起的 postgres 守护进程继承 stdout/stderr 管道，
    // 导致 Node spawnSync 永远等不到 EOF（即使 pg_ctl 已经退出）。
    const logFile = options.logFile || path.join(options.cwd || process.cwd(), 'pg-tools-output.log');
    delete options.logFile;
    const fd = fs.openSync(logFile, 'a');
    try {
        const result = spawnSync(command, args, {stdio: ['ignore', fd, fd], timeout: 120_000, windowsHide: true, ...options});
        if (result.error) throw result.error;
        if (result.status !== 0) {
            const tail = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(-6000) : '';
            throw new Error(`${path.basename(command)} 失败 (${result.status}):\n${tail}`);
        }
        return logFile;
    } finally {
        fs.closeSync(fd);
    }
}

async function waitHttp(url, timeoutMs = 90000, accept = [200, 301, 302, 401, 403]) {
    const deadline = Date.now() + timeoutMs;
    let lastError = '';
    while (Date.now() < deadline) {
        try {
            const response = await fetch(url, {redirect: 'manual', signal: AbortSignal.timeout(4000)});
            if (accept.includes(response.status)) return response;
            lastError = 'HTTP ' + response.status;
        } catch (error) {
            lastError = error.message;
        }
        await sleep(500);
    }
    throw new Error(`等待服务超时 ${url}：${lastError}`);
}

/**
 * 在 target/ 下启动完全隔离的一次性 PostgreSQL + Spring Boot + Vue Node 网关。
 * 所有配置显式传入，绝不读取仓库里已有的本地数据库配置。
 */
export async function startIsolatedStack(options = {}) {
    const pgBin = process.env.PG_BIN || 'C:\\Program Files\\PostgreSQL\\18\\bin';
    const runId = crypto.randomBytes(4).toString('hex');
    const workDir = path.join(ROOT, 'target', `e2e-stack-${runId}`);
    fs.mkdirSync(workDir, {recursive: true});
    const clusterDir = path.join(workDir, 'pgdata');
    const blogDataDir = path.join(workDir, 'blog-data');
    const emptyConfig = path.join(workDir, 'empty-blog.env');
    fs.writeFileSync(emptyConfig, '', 'utf8');
    const jarPath = options.jarPath || path.join(ROOT, 'target', 'alexb-blog.jar');
    if (!fs.existsSync(jarPath)) throw new Error('请先打包 target/alexb-blog.jar');
    if (!fs.existsSync(path.join(ROOT, 'frontend/dist/index.html'))) throw new Error('请先构建 frontend/dist');

    const pgPort = await freePort();
    const javaPort = await freePort();
    const webPort = await freePort();
    const pgPassword = 'Pg!' + crypto.randomBytes(12).toString('hex');
    const adminUser = 'e2e_admin_' + runId.slice(0, 4);
    const adminPassword = 'E2e!' + crypto.randomBytes(12).toString('hex') + 'aA9';
    const secretFile = path.join(workDir, 'pg-init-secret.tmp');
    fs.writeFileSync(secretFile, pgPassword, {mode: 0o600});

    try {
        runSync(path.join(pgBin, 'initdb.exe'), [
            '-D', clusterDir, '-U', 'blogtest', '-A', 'scram-sha-256', '--pwfile=' + secretFile,
            '--locale=C', '-E', 'UTF8'
        ], {cwd: workDir});
    } finally {
        fs.rmSync(secretFile, {force: true});
    }
    runSync(path.join(pgBin, 'pg_ctl.exe'), [
        '-D', clusterDir, '-w', '-l', path.join(workDir, 'postgres.log'),
        '-o', `-p ${pgPort} -h 127.0.0.1`, 'start'
    ], {cwd: workDir});

    const commonArgs = [
        '--POSTGRES_HOST=127.0.0.1', `--POSTGRES_PORT=${pgPort}`, '--POSTGRES_DB=postgres',
        '--POSTGRES_USER=blogtest', `--POSTGRES_PASSWORD=${pgPassword}`,
        `--blog.config=${emptyConfig}`, `--blog.data=${blogDataDir}`,
        '--MONGO_ENABLED=0'
    ];
    const javaBin = process.env.JAVA_BIN || (fs.existsSync('C:\\Program Files\\Java\\jdk-25\\bin\\java.exe')
        ? 'C:\\Program Files\\Java\\jdk-25\\bin\\java.exe' : 'java');
    const nodeBin = process.execPath;
    const baseEnv = {
        ...process.env,
        BLOG_CONFIG: emptyConfig,
        BLOG_DATA: blogDataDir,
        POSTGRES_HOST: '127.0.0.1',
        POSTGRES_PORT: String(pgPort),
        POSTGRES_DB: 'postgres',
        POSTGRES_USER: 'blogtest',
        POSTGRES_PASSWORD: pgPassword,
        MONGO_ENABLED: '0',
        BLOG_NODE: nodeBin,
        JAVA_TOOL_OPTIONS: '-Dfile.encoding=UTF-8'
    };

    const runCommand = async extraArgs => {
        const logFile = path.join(workDir, 'command-' + extraArgs.join('_').replace(/[^a-z0-9]+/gi, '-').slice(0, 60) + '.log');
        await new Promise((resolve, reject) => {
            const out = fs.openSync(logFile, 'w');
            const child = spawn(javaBin, ['--enable-native-access=ALL-UNNAMED', '-jar', jarPath, ...commonArgs, ...extraArgs], {
                cwd: ROOT, env: baseEnv, stdio: ['ignore', out, out], windowsHide: true
            });
            let settled = false;
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                try { child.kill('SIGKILL'); } catch {}
                try { fs.closeSync(out); } catch {}
                const tail = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').slice(-6000) : '';
                reject(new Error(`Java 命令超时（120s）已终止：\n${tail}`));
            }, 120_000);
            child.on('error', err => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try { fs.closeSync(out); } catch {}
                reject(err);
            });
            child.on('exit', code => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                try { fs.closeSync(out); } catch {}
                if (code === 0) resolve();
                else reject(new Error(`Java 命令退出码 ${code}，日志：\n${fs.readFileSync(logFile, 'utf8').slice(-6000)}`));
            });
        });
    };

    await runCommand(['--blog.command=init_db']);
    const previousAdminPassword = baseEnv.BLOG_ADMIN_PASSWORD;
    const previousAdminUser = baseEnv.BLOG_ADMIN_USERNAME;
    baseEnv.BLOG_ADMIN_PASSWORD = adminPassword;
    baseEnv.BLOG_ADMIN_USERNAME = adminUser;
    try {
        await runCommand(['--blog.command=bootstrap_admin']);
    } finally {
        if (previousAdminPassword === undefined) delete baseEnv.BLOG_ADMIN_PASSWORD;
        else baseEnv.BLOG_ADMIN_PASSWORD = previousAdminPassword;
        if (previousAdminUser === undefined) delete baseEnv.BLOG_ADMIN_USERNAME;
        else baseEnv.BLOG_ADMIN_USERNAME = previousAdminUser;
    }

    const stack = {
        runId, workDir, blogDataDir, pgBin, pgPort, javaPort, webPort, pgPassword,
        adminUser, adminPassword, javaBin, jarPath, nodeBin,
        origin: `http://127.0.0.1:${webPort}`,
        apiOrigin: `http://127.0.0.1:${javaPort}`,
        javaProcess: null,
        webProcess: null,
        javaLogPath: path.join(workDir, 'java-server.log'),
        webLogPath: path.join(workDir, 'web-server.log'),
        javaArgs: [...commonArgs,
            '--server.address=127.0.0.1', `--server.port=${javaPort}`,
            '--server.tomcat.threads.max=60', '--spring.main.banner-mode=off',
            `--SITE_URL=http://127.0.0.1:${webPort}`, `--BLOG_SITE_URL=http://127.0.0.1:${webPort}`,
            '--ALLOWED_HOSTS=127.0.0.1,localhost'],

        async startJava() {
            if (this.javaProcess && this.javaProcess.exitCode === null) return;
            const out = fs.openSync(this.javaLogPath, 'a');
            this.javaProcess = spawn(this.javaBin, ['--enable-native-access=ALL-UNNAMED', '-jar', this.jarPath, ...this.javaArgs], {
                cwd: ROOT,
                env: {...baseEnv, SITE_URL: this.origin, BLOG_SITE_URL: this.origin, ALLOWED_HOSTS: '127.0.0.1,localhost'},
                stdio: ['ignore', out, out], windowsHide: true
            });
            this.javaProcess.on('exit', () => { try { fs.closeSync(out); } catch {} });
            await waitHttp(`http://127.0.0.1:${this.javaPort}/`, 90000, [200]);
        },
        async stopJava() {
            const child = this.javaProcess;
            if (!child || child.exitCode !== null) { this.javaProcess = null; return; }
            const exited = new Promise(resolve => child.once('exit', resolve));
            child.kill('SIGTERM');
            await Promise.race([exited, sleep(12000)]);
            if (child.exitCode === null) {
                const killed = new Promise(resolve => child.once('exit', resolve));
                child.kill('SIGKILL');
                await Promise.race([killed, sleep(5000)]);
            }
            this.javaProcess = null;
        },
        startWeb() {
            if (this.webProcess && this.webProcess.exitCode === null) return;
            const out = fs.openSync(this.webLogPath, 'a');
            this.webProcess = spawn(this.nodeBin, [path.join(ROOT, 'frontend/server/index.js')], {
                cwd: path.join(ROOT, 'frontend'),
                env: {...process.env, BLOG_HOST: '127.0.0.1', BLOG_PORT: String(this.webPort), BLOG_API: `http://127.0.0.1:${this.javaPort}`},
                stdio: ['ignore', out, out], windowsHide: true
            });
            this.webProcess.on('exit', () => { try { fs.closeSync(out); } catch {} });
        },
        query(querySql) {
            return new Promise((resolve, reject) => {
                const child = spawn(path.join(this.pgBin, 'psql.exe'), [
                    '-X', '-h', '127.0.0.1', '-p', String(this.pgPort), '-U', 'blogtest', '-d', 'postgres',
                    '-v', 'ON_ERROR_STOP=1', '-At', '-f', '-'
                ], {env: {...process.env, PGPASSWORD: this.pgPassword}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true});
                let stdout = '', stderr = '';
                child.stdout.on('data', c => { stdout += c.toString('utf8'); });
                child.stderr.on('data', c => { stderr += c.toString('utf8'); });
                child.on('error', reject);
                child.on('close', code => code === 0 ? resolve(stdout.trim()) : reject(new Error(`psql 失败：${stderr || stdout}`)));
                child.stdin.end(querySql, 'utf8');
            });
        },
        async queryJson(selectSql) {
            const out = await this.query(`select coalesce(json_agg(row_to_json(t)), '[]'::json) from (${selectSql}) t;`);
            return out ? JSON.parse(out.split(/\r?\n/).pop()) : [];
        },
        tailJavaLog(lines = 120) {
            if (!fs.existsSync(this.javaLogPath)) return '';
            const all = fs.readFileSync(this.javaLogPath, 'utf8').split(/\r?\n/);
            return all.slice(-lines).join('\n');
        },
        async stopAll(keepFiles = false) {
            await this.stopJava();
            if (this.webProcess && this.webProcess.exitCode === null) {
                const exited = new Promise(resolve => this.webProcess.once('exit', resolve));
                this.webProcess.kill('SIGTERM');
                await Promise.race([exited, sleep(5000)]);
                if (this.webProcess.exitCode === null) this.webProcess.kill('SIGKILL');
            }
            try {
                runSync(path.join(this.pgBin, 'pg_ctl.exe'), ['-D', clusterDir, '-w', '-m', 'fast', 'stop'], {cwd: workDir});
            } catch (error) {
                console.error('停止临时 PostgreSQL 失败：', error.message);
            }
            if (!keepFiles) {
                for (let i = 0; i < 6; i++) {
                    try { fs.rmSync(this.workDir, {recursive: true, force: true}); break; }
                    catch { await sleep(500); }
                }
            } else {
                console.log('隔离测试现场保留在：' + this.workDir);
            }
        }
    };

    stack.startWeb();
    await stack.startJava();
    await waitHttp(stack.origin + '/', 30000, [200]);
    return stack;
}
