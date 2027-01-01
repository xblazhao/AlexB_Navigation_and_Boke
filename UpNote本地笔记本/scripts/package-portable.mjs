import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const prefix = 'UpNote本地笔记本/';

function walkFiles(relDir, filter = () => true) {
  const abs = path.join(rootDir, relDir);
  if (!fs.existsSync(abs)) return [];
  const out = [];
  for (const entry of fs.readdirSync(abs, { withFileTypes: true })) {
    if (entry.name === '.test-tmp' || entry.name === 'node_modules' || entry.name === '.git') continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walkFiles(rel, filter));
    else if (filter(rel)) out.push(rel.replace(/\\/g, '/'));
  }
  return out;
}

export async function buildPortableZip(outputPath) {
  const publicIndex = path.join(rootDir, 'public', 'index.html');
  if (!fs.existsSync(publicIndex)) {
    throw new Error('缺少 public/index.html，请先完成前端构建后再打包便携版。');
  }
  const { zipSync, unzipSync } = await import('../src/zip.js');

  const whitelistFiles = new Set();
  const addFile = (rel) => {
    const p = path.join(rootDir, rel);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) whitelistFiles.add(rel.replace(/\\/g, '/'));
  };

  addFile('package.json');
  addFile('README.md');
  addFile('后台运行与开机启动说明.md');
  addFile('config.example.json');
  for (const f of fs.readdirSync(rootDir)) {
    if (f.endsWith('.bat') && fs.statSync(path.join(rootDir, f)).isFile()) addFile(f);
  }
  for (const dir of ['src', 'public', 'vendor']) {
    for (const rel of walkFiles(dir)) whitelistFiles.add(rel);
  }
  for (const rel of walkFiles('scripts', (p) => !p.endsWith('.zip'))) whitelistFiles.add(rel);

  const sorted = [...whitelistFiles].sort();
  const entries = sorted.map((rel) => ({
    name: prefix + rel,
    data: fs.readFileSync(path.join(rootDir, rel)),
  }));
  const buf = zipSync(entries);

  // Self-check: no data/ secrets/logs inside zip
  const extracted = unzipSync(buf, { maxEntries: 5000, maxTotalBytes: 256 * 1024 * 1024 });
  if (extracted.length !== entries.length) throw new Error('ZIP 自检失败：条目数量不一致');
  for (const e of extracted) {
    const low = e.name.toLowerCase();
    if (low.includes('/data/') || low.endsWith('.log') || low.includes('.runtime.json') || low.includes('secret-token') || low.includes('sync-token')) {
      throw new Error('ZIP 自检失败：包含禁止打包的运行数据文件 ' + e.name);
    }
  }

  const target = outputPath
    ? path.resolve(process.cwd(), outputPath)
    : path.join(rootDir, '发行包', 'UpNote本地笔记本-便携版.zip');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, buf);
  return { target, count: entries.length, size: buf.length };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = process.argv[2];
  try {
    const r = await buildPortableZip(out);
    console.log(`便携包已生成：${r.target}`);
    console.log(`文件数：${r.count}，大小：${(r.size / 1024 / 1024).toFixed(2)} MB（不含 data/、日志或令牌）`);
  } catch (e) {
    console.error('打包失败：' + e.message);
    process.exit(1);
  }
}
