/** 在仓库中核对开发索引。Git 提供待提交的路径清单，内容读取工作区，便于边改边检查。 */
import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {posix} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = new URL('../', import.meta.url);
const read = file => readFileSync(new URL(file, root), 'utf8');
const tracked = execFileSync('git', ['ls-files', '-z'], {cwd: fileURLToPath(root), encoding: 'utf8'});
const files = new Set(tracked.split('\0').filter(Boolean));
const indexed = new Set();
const errors = [];

// GitHub 的相对链接可能使用百分号编码，目录链接只验证目录存在。
for (const guide of ['docs/developer-guide.md', 'docs/alexnote-development.md']) {
    for (const [, href] of read(guide).matchAll(/\]\(([^)\s]+)\)/g)) {
        if (/^(?:#|[a-z]+:)/i.test(href)) continue;
        const target = posix.join(posix.dirname(guide), decodeURIComponent(href.split('#')[0]));
        if (files.has(target)) indexed.add(target);
        else if (!Array.from(files).some(file => file.startsWith(target.replace(/\/$/, '') + '/'))) {
            errors.push(guide + ' 链接失效 ' + href);
        }
    }
}

const tables = new Set();
for (const file of files) {
    // 发布包名称随版本和摘要改变，索引指向固定的清单和下载目录。
    if (!indexed.has(file) && !/^frontend\/public\/static\/alexnote\/windows-x64\/AlexNote-[^/]+\.zip$/.test(file)) {
        errors.push('开发索引漏列 ' + file);
    }
    if (!/^src\/(main|test)\/resources\/(mapper\/.*\.xml|database\/.*\.sql)$/.test(file)) continue;
    const text = read(file).replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*--.*$/gm, '');
    if (file.endsWith('.xml') && text.match(/<mapper\s+namespace="([^"]+)"/)?.[1] !== posix.basename(file, '.xml')) {
        errors.push('Mapper 命名空间与文件名不一致 ' + file);
    }
    if (file.startsWith('src/test/')) continue;
    const ddl = /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?(\w+)"?/gi;
    for (const [, name] of text.matchAll(ddl)) tables.add(name);
}

const documented = new Set();
for (const [, name] of read('docs/database-tables.md').matchAll(/^\|\s*(\w+)\s*\|/gm)) {
    if (documented.has(name)) errors.push('表清单重复 ' + name);
    if (!tables.has(name)) errors.push('未找到生产建表语句 ' + name);
    documented.add(name);
}
for (const name of tables) {
    if (!documented.has(name)) errors.push('表清单漏列 ' + name);
}
if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
} else {
    console.log('开发索引检查通过，共 ' + files.size + ' 个跟踪文件，' + tables.size + ' 张生产表。');
}
