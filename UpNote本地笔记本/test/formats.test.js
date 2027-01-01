import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import {
  renderMarkdown, markdownToPlainText, htmlToMarkdown,
  extractTasks, extractLinks, exportHtmlDocument,
} from '../src/markdown.js';
import { zipSync, unzipSync } from '../src/zip.js';
import { markdownToDocx, docxToMarkdown } from '../src/docx.js';
import { findBrowserExecutable, renderPdf } from '../src/pdf.js';
import { buildExports } from '../src/exports.js';
import { parseImport, clipHtmlToMarkdown } from '../src/importers.js';
import { DEFAULT_TEMPLATES } from '../src/templates.js';
import { createSecretStore } from '../src/secrets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const tempDirs = [];

function makeTempDir(prefix = 'upnote-fmt-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

test.after(() => {
  for (const dir of tempDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// 1x1 透明 PNG
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

function assertXmlWellFormed(xml, label = 'xml') {
  const stack = [];
  const re = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<[^>]+>/g;
  let m;
  while ((m = re.exec(xml)) !== null) {
    const tag = m[0];
    if (tag.startsWith('<?') || tag.startsWith('<!--') || tag.startsWith('<!')) continue;
    if (/^<\/\s*/.test(tag)) {
      const name = tag.replace(/^<\/\s*/, '').replace(/\s*>$/, '').trim();
      const open = stack.pop();
      assert.equal(open, name, `${label} 标签闭合不匹配：期望 </${open}> 实得 </${name}>`);
    } else if (!/\/>$/.test(tag)) {
      const name = tag.replace(/^<\s*/, '').split(/[\s>]/)[0];
      stack.push(name);
    }
  }
  assert.deepEqual(stack, [], `${label} 存在未闭合标签: ${stack.join(',')}`);
}

function loadKatexDirect() {
  const p = path.resolve(__dirname, '../vendor/katex/katex.min.js');
  if (!fs.existsSync(p)) return null;
  const require = createRequire(import.meta.url);
  try {
    const m = require(p);
    const k = m?.default || m;
    if (typeof k?.renderToString === 'function') return k;
  } catch { /* type:module 下改用沙箱执行 UMD */ }
  const mod = { exports: {} };
  const runner = new Function('module', 'exports', `${fs.readFileSync(p, 'utf8')}\n;return module.exports;`);
  const m = runner(mod, mod.exports) || mod.exports;
  return m?.default || m;
}

test('Markdown XSS 转义与危险链接拒绝', () => {
  const src = [
    '<script>alert(1)</script>',
    '',
    '[点我](javascript:alert(1)) 和 [vb](vbscript:evil) 和 [dt](data:text/html;base64,PHNjcmlwdD4=)',
    '',
    '[好链接](https://example.com "标题") 与 ![图"onerror="alert(1)](https://example.com/a.png)',
    '',
    '## 标题 `code`',
    '',
    '正文 $a < b & c$ 与 $$$',
  ].join('\n');
  const { html } = renderMarkdown(src);
  assert.ok(!html.includes('<script>'), 'script 标签必须被转义');
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!html.toLowerCase().includes('href="javascript:'), '禁止 javascript 链接');
  assert.ok(!html.toLowerCase().includes('href="vbscript:'), '禁止 vbscript 链接');
  assert.ok(!html.toLowerCase().includes('href="data:text/html'), '禁止 data:text/html 链接');
  assert.ok(html.includes('点我'), '危险链接保留文本');
  assert.ok(html.includes('href="https://example.com" title="标题"'));
  assert.ok(!html.includes('" onerror="alert'), 'alt 引号必须转义');
  assert.ok(html.includes('data-tex="a &lt; b &amp; c"'), '公式 data-tex 属性必须 HTML 转义');
  assert.ok(html.includes('<div class="math math-block"') === false);
  assert.ok(html.includes('$$'), '空块级分隔不完整时按文本处理');
});

test('Markdown 块级元素、任务行号、details、高亮、内链、公式与标题目录', () => {
  const src = [
    '# 第一章',                        // 0
    '',                                 // 1
    '- [ ] 写测试',                     // 2
    '- [x] 写代码',                     // 3
    '```',                              // 4
    '- [ ] 代码内任务',                 // 5
    '```',                              // 6
    '  - [x] 缩进任务',                 // 7
    '',                                 // 8
    ':::details 折叠标题',              // 9
    '里面 ==高亮== 与 ~~删除线~~',      // 10
    ':::',                              // 11
    '',                                 // 12
    '| 名称 | 数值 |',                  // 13
    '| :--- | ---: |',                  // 14
    '| **甲** | $x^2$ |',               // 15
    '',                                 // 16
    '$$',                               // 17
    'E = mc^2',                         // 18
    '$$',                               // 19
    '',                                 // 20
    '[[内部笔记]] [站内](/post/hello/) [内部](upnote://note/uuid-1) [[忽略：](javascript:x)]', // 21
    '> [!NOTE] 提示',                   // 22
    '> 引用内容',                       // 23
    '',                                 // 24
    '---',                              // 25
  ].join('\n');

  const { html, headings, plainText } = renderMarkdown(src);
  assert.ok(headings.some((h) => h.level === 1 && h.text === '第一章' && h.id));
  assert.ok(html.includes('<li class="task-item"><input type="checkbox" data-task-line="2"> 写测试</li>'), `任务1行号不对: ${html}`);
  assert.ok(html.includes('data-task-line="3" checked'));
  assert.ok(html.includes('data-task-line="7" checked'));
  assert.ok(!html.includes('data-task-line="5"'), '代码块中的 - [ ] 不能渲染成任务');
  assert.ok(!/data-task-line="[^"]*"[^>]*disabled/.test(html), 'checkbox 不能带 disabled');
  assert.ok(html.includes('<details><summary>折叠标题</summary><div class="details-body"><p>里面 <mark>高亮</mark> 与 <del>删除线</del></p></div></details>'));
  assert.ok(html.includes('<table>') && html.includes('style="text-align:left"') && html.includes('style="text-align:right"'));
  assert.ok(html.includes('<strong>甲</strong>') && html.includes('<span class="math" data-tex="x^2">'));
  assert.ok(html.includes('<div class="math math-block" data-tex="E = mc^2">E = mc^2</div>'));
  assert.ok(html.includes('data-note-target="内部笔记"') && html.includes('upnote://resolve?target='));
  assert.ok(html.includes('data-blog-path="/post/hello/"'));
  assert.ok(html.includes('data-note-id="uuid-1"'));
  assert.ok(html.includes('class="callout callout-note"'));
  assert.ok(html.includes('<hr>'));

  const tasks = extractTasks(src);
  assert.deepEqual(tasks.map((t) => [t.line, t.text, t.checked]), [
    [2, '写测试', false],
    [3, '写代码', true],
    [7, '缩进任务', true],
  ]);
  assert.ok(!plainText.includes('```') && plainText.includes('里面 高亮 与 删除线'));

  // 嵌套列表
  const nested = renderMarkdown('- 一级\n  - 二级\n  - 二级2\n- 一级2');
  assert.ok(nested.html.indexOf('二级') > nested.html.indexOf('一级'));
});

test('extractLinks 排除代码与图片，支持 wiki 和 Markdown 链接', () => {
  const src = [
    '看 [文档](https://example.com/a "标题") 与 [[另一篇笔记]]',
    '![图片](https://example.com/img.png)',
    '`[代码](https://code.example.com)`',
    '```js',
    '[块内](https://block.example.com)',
    '```',
  ].join('\n');
  const links = extractLinks(src);
  assert.deepEqual(links, [
    { target: 'https://example.com/a', text: '文档' },
    { target: '另一篇笔记', text: '另一篇笔记' },
  ]);
});

test('htmlToMarkdown 解析关键元素、实体、表格、任务与 details', () => {
  const html = `<!DOCTYPE html><html><head><title>T</title><style>body{color:red}</style><script>alert(1)</script></head><body>
  <h1>大标题</h1><h3>小标题</h3>
  <p>这是 <strong>粗体</strong>、<em>斜体</em>、<del>删除</del>、<mark>标记</mark>、<code>x=1</code>，实体：&amp; &lt; &quot; &#39; &nbsp; &#x4E2D;。</p>
  <pre><code class="language-js">const a = 1 < 2;\nconsole.log(a);</code></pre>
  <blockquote><p>引用段落</p></blockquote>
  <ul><li><input type="checkbox" checked> 已完成</li><li><input type="checkbox"> 未完成<ul><li>子项</li></ul></li></ul>
  <ol><li>第一</li><li>第二</li></ol>
  <p><a href="https://a.com">链接文字</a> <img src="https://a.com/i.png" alt="图"></p>
  <hr>
  <table><thead><tr><th>列A</th><th>列B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>
  <details><summary>展开看</summary><p>隐藏内容</p></details>
  </body></html>`;
  const md = htmlToMarkdown(html);
  assert.ok(!md.includes('alert(1)') && !md.includes('color:red') && !md.includes('DOCTYPE'));
  assert.ok(md.includes('# 大标题') && md.includes('### 小标题'));
  assert.ok(md.includes('**粗体**') && md.includes('*斜体*') && md.includes('~~删除~~') && md.includes('==标记==') && md.includes('`x=1`'));
  assert.ok(md.includes('& < " \'   中') || md.includes('& <'), `实体解码异常: ${md}`);
  assert.ok(md.includes('```js\nconst a = 1 < 2;\nconsole.log(a);\n```'), `代码块保留失败: ${md}`);
  assert.ok(md.includes('> 引用段落'));
  assert.ok(md.includes('- [x] 已完成') && md.includes('- [ ] 未完成'));
  assert.ok(md.includes('1. 第一') && md.includes('2. 第二'));
  assert.ok(md.includes('[链接文字](https://a.com)') && md.includes('![图](https://a.com/i.png)'));
  assert.ok(md.includes('---'));
  assert.ok(md.includes('| 列A | 列B |') && md.includes('| --- | --- |') && md.includes('| 1 | 2 |'));
  assert.ok(md.includes(':::details 展开看') && md.includes('隐藏内容') && md.includes(':::'));

  // 往返渲染
  const back = renderMarkdown(md).html;
  assert.ok(back.includes('<table>') && back.includes('<mark>标记</mark>') && back.includes('data-task-line='));
});

test('exportHtmlDocument 生成独立 HTML 并防护 CSS 注入', () => {
  const html = exportHtmlDocument('标题<>&', '<p>正文</p>', { subtitle: '副标题', css: 'p{color:blue}</style><script>alert(1)</script>' });
  assert.ok(html.startsWith('<!doctype html><html lang="zh-CN">'));
  assert.ok(html.includes('<meta charset="utf-8">'));
  assert.ok(html.includes('标题&lt;&gt;&amp;'));
  assert.ok(!html.includes('</style><script>'), '额外 CSS 中不得逃逸 </style>');
});

test('ZIP 中文文件名、二进制 roundtrip 与安全校验', () => {
  const bin = crypto.randomBytes(2048);
  const zipBuf = zipSync([
    { name: '文件夹/中文笔记.md', data: '# 你好\n世界' },
    { name: 'bin/data.bin', data: bin, store: true },
    { name: 'plain.txt', data: 'plain' },
  ]);
  const entries = unzipSync(zipBuf);
  assert.equal(entries.length, 3);
  assert.equal(entries[0].name, '文件夹/中文笔记.md');
  assert.equal(entries[0].data.toString('utf8'), '# 你好\n世界');
  assert.ok(entries[1].data.equals(bin));

  assert.throws(() => zipSync([{ name: '../evil.txt', data: 'x' }]), /\.\.|穿越|不安全/);
  assert.throws(() => zipSync([{ name: 'C:\\abs\\evil.txt', data: 'x' }]), /绝对路径|不安全/);
  assert.throws(() => zipSync([{ name: '/root.txt', data: 'x' }]), /绝对路径|不安全/);

  // 构造 Zip Slip 包：把 evil.txt 名称改为 ../evil（等长 8 字节），同时改 local 与 central
  const slipZip = Buffer.from(zipSync([{ name: 'evil.txt', data: 'x' }]));
  const nameIdx = slipZip.indexOf(Buffer.from('evil.txt', 'utf8'), 0);
  assert.ok(nameIdx > 0);
  slipZip.write('../evil', nameIdx, 'utf8');
  const centralNameIdx = slipZip.indexOf(Buffer.from('evil.txt', 'utf8'), nameIdx + 1);
  assert.ok(centralNameIdx > 0);
  slipZip.write('../evil', centralNameIdx, 'utf8');
  assert.throws(() => unzipSync(slipZip), /不安全|\.\./);

  // CRC 损坏检测（store 模式下翻转数据字节）
  const crcZip = Buffer.from(zipSync([{ name: 'a.txt', data: 'hello-world-12345', store: true }]));
  const dataPos = crcZip.indexOf('hello-world-12345');
  crcZip[dataPos] ^= 0xff;
  assert.throws(() => unzipSync(crcZip), /CRC32/);

  // 解压限制
  assert.throws(() => unzipSync(zipSync([{ name: '1.txt', data: 'a' }, { name: '2.txt', data: 'b' }]), { maxEntries: 1 }), /数量/);
  assert.throws(() => unzipSync(Buffer.from('not a zip file at all....')), /ZIP|zip/);
});

test('DOCX 生成真实 OOXML、嵌入 PNG、超链接关系与 docxToMarkdown 回导', async () => {
  const md = [
    '# 一级标题中文',
    '',
    '段落包含 **加粗文字**、*斜体*、==高亮==、~~删除~~、`code` 以及 [示例链接](https://example.com/docx) 和 [危险](javascript:alert(1))。',
    '',
    '- [ ] 待办事项A',
    '- [x] 已完成事项B',
    '- 普通列表项',
    '',
    '> 这是一段引用',
    '',
    '| 姓名 | 年龄 |',
    '| --- | --- |',
    '| 张三 | 28 |',
    '',
    '```js',
    'const x = 1;',
    'console.log(x);',
    '```',
    '',
    ':::details 补充材料',
    '折叠里的内容',
    ':::',
    '',
    '![示意图](attachment://img-1)',
    '![缺失图](attachment://missing-id)',
  ].join('\n');

  const docxBuf = await markdownToDocx('文档总标题', md, {
    author: '测试作者',
    attachments: [{ id: 'img-1', name: 'pic.png', mime: 'image/png', data: PNG_1X1 }],
  });
  assert.ok(Buffer.isBuffer(docxBuf) && docxBuf.subarray(0, 2).toString() === 'PK');

  const parts = unzipSync(docxBuf);
  const names = parts.map((p) => p.name);
  for (const req of ['[Content_Types].xml', '_rels/.rels', 'docProps/core.xml', 'docProps/app.xml', 'word/styles.xml', 'word/_rels/document.xml.rels', 'word/document.xml']) {
    assert.ok(names.includes(req), `缺少部件 ${req}`);
  }
  assert.ok(names.some((n) => n.startsWith('word/media/image') && n.endsWith('.png')), 'PNG 图片应嵌入 word/media');

  const docXml = parts.find((p) => p.name === 'word/document.xml').data.toString('utf8');
  assertXmlWellFormed(docXml, 'document.xml');
  assertXmlWellFormed(parts.find((p) => p.name === 'word/styles.xml').data.toString('utf8'), 'styles.xml');
  assert.ok(docXml.includes('文档总标题') && docXml.includes('张三'));
  assert.ok(docXml.includes('<w:tbl>') && docXml.includes('<w:tblBorders>'));
  assert.ok(docXml.includes('☐') && docXml.includes('☑'));
  assert.ok(docXml.includes('w:highlight w:val="yellow"'));

  const relsXml = parts.find((p) => p.name === 'word/_rels/document.xml.rels').data.toString('utf8');
  assert.ok(relsXml.includes('https://example.com/docx') && relsXml.includes('TargetMode="External"'));
  assert.ok(!relsXml.includes('javascript:'), 'javascript 链接不得生成超链接关系');
  assert.ok(relsXml.includes('image/png') || relsXml.includes('/image'));

  // 用系统 PowerShell/.NET 压缩库验证可读性（加分验证）
  const tmp = makeTempDir();
  const docxPath = path.join(tmp, 'check.docx');
  fs.writeFileSync(docxPath, docxBuf);
  if (process.platform === 'win32') {
    const psScript = `Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[System.IO.Compression.ZipFile]::Open('${docxPath.replace(/'/g, "''")}', 'Read'); if ($z.Entries.Count -lt 7) { exit 2 }; $z.Dispose(); exit 0`;
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], { timeout: 20000, windowsHide: true });
    assert.equal(r.status, 0, `.NET ZipFile 打开 docx 失败: ${r.stderr?.toString()}`);
  }

  const round = await docxToMarkdown(docxBuf);
  assert.ok(round.title.length > 0, '回导应提取到标题');
  assert.ok(round.markdown.includes('加粗文字') && round.markdown.includes('**加粗文字**'));
  assert.ok(round.markdown.includes('[示例链接](https://example.com/docx)'), `超链接回导失败: ${round.markdown}`);
  assert.ok(round.markdown.includes('张三') && round.markdown.includes('姓名'));
  assert.ok(round.markdown.includes('| --- | --- |'), '表格应转回 GFM');
  assert.ok(round.markdown.includes('- 待办事项A') || round.markdown.includes('☐ 待办事项A') || round.markdown.includes('待办事项A'));
  assert.ok(round.markdown.includes('const x = 1;'));

  // combineItems 分页
  const comb = await markdownToDocx('合集', '', { combineItems: [{ title: '篇一', markdown: '内容一' }, { title: '篇二', markdown: '内容二' }] });
  const combXml = unzipSync(comb).find((e) => e.name === 'word/document.xml').data.toString('utf8');
  assert.ok(combXml.includes('w:type="page"') && combXml.includes('篇一') && combXml.includes('篇二'));

  // 异常输入拒绝
  await assert.rejects(() => docxToMarkdown(zipSync([{ name: 'hello.txt', data: 'x' }])), /word\/document\.xml/);
  const evilDoc = new Map(unzipSync(docxBuf).map((e) => [e.name, e.data]));
  evilDoc.set('word/document.xml', Buffer.from('<?xml version="1.0"?><!DOCTYPE w:document [<!ENTITY xxe SYSTEM "file:///c:/x">]><w:document><w:body/></w:document>'));
  await assert.rejects(() => docxToMarkdown(zipSync([...evilDoc.entries()].map(([name, data]) => ({ name, data })))), /DOCTYPE|ENTITY/);
});

test('renderPdf 使用本机 Edge 生成含中文与 KaTeX MathML 的真实 PDF', async () => {
  const browser = findBrowserExecutable();
  assert.ok(browser && fs.existsSync(browser), `应找到本机浏览器: ${browser}`);
  const katex = loadKatexDirect();
  let mathHtml = '<span class="math">E=mc^2</span>';
  if (katex) mathHtml = katex.renderToString('E = mc^2', { output: 'mathml', throwOnError: false });
  const htmlDoc = exportHtmlDocument('PDF 中文测试', `<p>这是一段中文正文，包含公式：</p><p>${mathHtml}</p><table><tr><th>列</th><td>值</td></tr></table>`);
  const workDir = makeTempDir('upnote-pdf-parent-');
  const pdf = await renderPdf(htmlDoc, { workDir });
  assert.ok(Buffer.isBuffer(pdf) && pdf.length > 500, `PDF 体积异常: ${pdf?.length}`);
  assert.equal(pdf.subarray(0, 4).toString('ascii'), '%PDF');
  // 自定义 workDir 下只清理本次唯一子目录
  assert.deepEqual(fs.readdirSync(workDir), [], 'renderPdf 完成后应清理临时子目录');
});

test('buildExports 各格式、附件 Files 目录、MathML 与下载逻辑', async () => {
  const notes = [
    { id: 'n1', title: '笔记/一<非法>:', body: '正文 **一**\n\n![本地图](attachment://att-1)', slug: 'n-1', kind: 'note', status: 'draft', tags: ['甲', { name: '乙' }], categoryName: '分类A', updatedAt: '2026-12-30' },
    { id: 'n2', title: '第二篇', body: '公式 $a+b=c$\n\n![本地图](attachment://att-1)' },
  ];
  const getAttachment = async (id) => (id === 'att-1' ? { name: '照片 1.png', mime: 'image/png', data: PNG_1X1 } : null);
  const ctx = { notes, getAttachment, workDir: makeTempDir('upnote-exp-work-') };

  // 单篇带 JSON frontmatter
  const singleMd = await buildExports({ format: 'md' }, { ...ctx, notes: [notes[0]] });
  assert.equal(singleMd.count, 1);
  assert.equal(singleMd.download.mime, 'text/markdown;charset=utf-8');
  assert.ok(!/[/\\<>:"|?*]/.test(singleMd.download.name));
  const sText = singleMd.download.data.toString('utf8');
  assert.ok(sText.startsWith('---\n'));
  const fmEnd = sText.indexOf('\n---\n');
  const fmJson = JSON.parse(sText.slice(4, fmEnd));
  assert.equal(fmJson.tags.length, 2);
  assert.deepEqual(fmJson.tags, ['甲', '乙']);
  assert.equal(fmJson.category, '分类A');

  // 不携带元数据
  const pureMd = await buildExports({ format: 'md', includeMetadata: false }, { ...ctx, notes: [notes[0]] });
  assert.ok(!pureMd.download.data.toString('utf8').startsWith('---\n'));

  // 多篇非合并 -> ZIP 含 Files 与相对链接
  const multiMd = await buildExports({ format: 'md', combine: false }, ctx);
  assert.equal(multiMd.download.mime, 'application/zip');
  const unz = unzipSync(multiMd.download.data);
  const unzNames = unz.map((e) => e.name);
  assert.ok(unzNames.some((n) => n.startsWith('Files/') && n.endsWith('.png')), `ZIP 内应有 Files 附件: ${unzNames}`);
  const mdItems = unz.filter((e) => e.name.endsWith('.md'));
  assert.equal(mdItems.length, 2);
  assert.ok(mdItems[0].data.toString('utf8').includes('Files/'), 'Markdown 中附件链接应替换为相对 Files 路径');
  for (const e of multiMd.entries) assert.ok(!e.path.includes('\\'), 'entries.path 必须用 / 分隔');

  // 合并 HTML：MathML 与 data URI 图片
  const combHtml = await buildExports({ format: 'html', combine: true }, ctx);
  assert.equal(combHtml.download.mime, 'text/html;charset=utf-8');
  const htmlText = combHtml.download.data.toString('utf8');
  assert.ok((htmlText.match(/<article class="export-note"/g) || []).length === 2);
  assert.ok(htmlText.includes('<math'), '公式应离线渲染为 MathML');
  assert.ok(htmlText.includes('data:image/png;base64,'), '内联图片应为 data URI');

  // 合并 PDF -> 单一 PDF
  const combPdf = await buildExports({ format: 'pdf', combine: true, pageSize: 'A4' }, ctx);
  assert.equal(combPdf.download.mime, 'application/pdf');
  assert.equal(combPdf.download.data.subarray(0, 4).toString('ascii'), '%PDF');
  assert.equal(combPdf.entries.filter((e) => e.path.endsWith('.pdf')).length, 1);

  // DOCX 单篇与合并
  const singleDocx = await buildExports({ format: 'docx' }, { ...ctx, notes: [notes[0]] });
  assert.equal(singleDocx.download.mime, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
  const dxParts = unzipSync(singleDocx.download.data);
  assert.ok(dxParts.some((p) => p.name.startsWith('word/media/')), 'docx 应嵌入图片');

  // format zip -> manifest.json + Markdown + Files
  const fullZip = await buildExports({ format: 'zip' }, ctx);
  assert.equal(fullZip.download.mime, 'application/zip');
  const zipFiles = unzipSync(fullZip.download.data);
  const manifest = JSON.parse(zipFiles.find((e) => e.name === 'manifest.json').data.toString('utf8'));
  assert.equal(manifest.count, 2);
  assert.ok(zipFiles.some((e) => e.name.startsWith('Files/')));

  // txt 导出
  const txtExp = await buildExports({ format: 'txt' }, { ...ctx, notes: [notes[0]] });
  assert.equal(txtExp.download.mime, 'text/plain;charset=utf-8');
  assert.ok(txtExp.download.data.toString('utf8').includes('正文 一'));
});

test('parseImport 支持 md JSON/YAML、HTML、DOCX、ZIP 容错、ENEX CDATA、JSON 备份', async () => {
  // Markdown JSON frontmatter
  const mdJson = `---\n${JSON.stringify({ title: '导入标题', tags: ['t1', 't2'], excerpt: '摘要', category: '分类' })}\n---\n\n正文内容`;
  const r1 = await parseImport({ filename: 'x.md', buffer: Buffer.from(mdJson, 'utf8') });
  assert.equal(r1.items.length, 1);
  assert.equal(r1.items[0].title, '导入标题');
  assert.deepEqual(r1.items[0].tags, ['t1', 't2']);
  assert.equal(r1.items[0].excerpt, '摘要');
  assert.ok(r1.items[0].markdown.startsWith('正文内容'));

  // YAML frontmatter（含多行列表与引号）
  const mdYaml = `---\ntitle: "YAML 标题"\ntags: [工作, "紧急"]\nlist:\n  - a\n  - b\nstatus: draft\n---\n\nYAML 正文`;
  const r2 = await parseImport({ filename: 'y.md', buffer: Buffer.from(mdYaml, 'utf8') });
  assert.equal(r2.items[0].title, 'YAML 标题');
  assert.deepEqual(r2.items[0].tags, ['工作', '紧急']);
  assert.equal(r2.items[0].metadata.status, 'draft');
  assert.ok(r2.items[0].markdown.startsWith('YAML 正文'));

  // 无 frontmatter 时回退文件名
  const r2b = await parseImport({ filename: '我的文件.markdown', buffer: Buffer.from('无头正文') });
  assert.equal(r2b.items[0].title, '我的文件');

  // TXT
  const rTxt = await parseImport({ filename: 'note.txt', buffer: Buffer.from('第一行标题\n\n第二行正文') });
  assert.equal(rTxt.items[0].title, '第一行标题');

  // HTML
  const rHtml = await parseImport({ filename: 'p.html', buffer: Buffer.from('<html><head><title>网页标题</title></head><body><h2>小节</h2><p><b>加粗</b>内容</p></body></html>') });
  assert.equal(rHtml.items[0].title, '网页标题');
  assert.ok(rHtml.items[0].markdown.includes('## 小节') && rHtml.items[0].markdown.includes('**加粗**'));

  // DOCX 回导
  const docxBuf = await markdownToDocx('导入DOCX标题', '段落 **重点** 内容\n\n| A | B |\n| --- | --- |\n| 1 | 2 |');
  const rDocx = await parseImport({ filename: 'a.docx', buffer: docxBuf });
  assert.equal(rDocx.items.length, 1);
  assert.ok(rDocx.items[0].title.includes('导入DOCX标题'));
  assert.ok(rDocx.items[0].markdown.includes('重点') && rDocx.items[0].markdown.includes('1'));

  // ZIP 多文件容错：含坏 docx 进 skipped，忽略 __MACOSX、隐藏文件、manifest.json、Files
  const zipBuf = zipSync([
    { name: 'a/好笔记.md', data: '# 好笔记\n内容' },
    { name: 'b.txt', data: '文本内容' },
    { name: 'bad.docx', data: Buffer.from('broken-not-zip') },
    { name: '__MACOSX/._a.md', data: '垃圾' },
    { name: '.hidden.md', data: '隐藏' },
    { name: 'manifest.json', data: '{}' },
    { name: 'Files/pic.png', data: Buffer.from([1, 2, 3]) },
  ]);
  const rZip = await parseImport({ filename: 'pack.zip', buffer: zipBuf });
  assert.equal(rZip.items.length, 2, `ZIP 有效文件数应为 2，实际: ${JSON.stringify(rZip)}`);
  assert.equal(rZip.skipped.length, 1);
  assert.equal(rZip.skipped[0].name, 'bad.docx');

  // ENEX CDATA 与实体、标签、创建时间
  const enex = `<?xml version="1.0" encoding="UTF-8"?>
<en-export><note><title>Evernote &amp; 笔记</title><content><![CDATA[<en-note><p>你好 <b>世界</b> &amp; 朋友</p><en-todo checked="true"/>完成项</en-note>]]></content><tag>工作</tag><tag>参考</tag><created>20240102030405Z</created></note></en-export>`;
  const rEnex = await parseImport({ filename: 'e.enex', buffer: Buffer.from(enex, 'utf8') });
  assert.equal(rEnex.items.length, 1);
  assert.equal(rEnex.items[0].title, 'Evernote & 笔记');
  assert.deepEqual(rEnex.items[0].tags, ['工作', '参考']);
  assert.equal(rEnex.items[0].metadata.created, '20240102030405Z');
  assert.ok(rEnex.items[0].markdown.includes('你好 **世界** & 朋友'), `ENEX 正文转换异常: ${rEnex.items[0].markdown}`);
  assert.ok(rEnex.items[0].markdown.includes('- [x] 完成项') || rEnex.items[0].markdown.includes('[x]'));

  // ENEX DOCTYPE 拒绝 -> skipped
  const rEnexBad = await parseImport({ filename: 'evil.enex', buffer: Buffer.from('<!DOCTYPE foo [<!ENTITY x "y">]><en-export><note><title>t</title></note></en-export>') });
  assert.equal(rEnexBad.items.length, 0);
  assert.equal(rEnexBad.skipped.length, 1);

  // JSON 备份映射且不携带 remoteId
  const backup = { notes: [{ id: 'local1', title: '备份一', body: '内容A', tags: [{ name: '标签1' }, '标签2'], excerpt: '摘', kind: 'note', remoteId: 999 }] };
  const rJson = await parseImport({ filename: 'b.json', buffer: Buffer.from(JSON.stringify(backup)) });
  assert.equal(rJson.items.length, 1);
  assert.equal(rJson.items[0].markdown, '内容A');
  assert.deepEqual(rJson.items[0].tags, ['标签1', '标签2']);
  assert.ok(!('remoteId' in rJson.items[0].metadata));

  // 单文件损坏返回 skipped 不抛崩
  const badSingle = await parseImport({ filename: 'bad.docx', buffer: Buffer.from('bad') });
  assert.equal(badSingle.items.length, 0);
  assert.equal(badSingle.skipped.length, 1);
});

test('clipHtmlToMarkdown 提取 article 正文并附来源', () => {
  const html = `<html><head><meta property="og:title" content="剪藏标题 - 示例站"><script>evil()</script></head><body><nav>导航栏</nav><article><h1>正文标题</h1><p>核心段落 <strong>重点</strong></p></article><footer>页脚信息</footer></body></html>`;
  const r = clipHtmlToMarkdown(html, 'https://example.com/post/1');
  assert.equal(r.title, '剪藏标题 - 示例站');
  assert.ok(r.markdown.includes('核心段落 **重点**'));
  assert.ok(!r.markdown.includes('导航栏') && !r.markdown.includes('页脚信息'));
  assert.ok(r.markdown.includes('> 来源：[https://example.com/post/1](https://example.com/post/1) · 剪藏于 '));
});

test('templates 内置至少 8 个合法中文模板', () => {
  assert.ok(DEFAULT_TEMPLATES.length >= 8);
  for (const t of DEFAULT_TEMPLATES) {
    assert.ok(t.name && typeof t.name === 'string');
    assert.ok(typeof t.title === 'string' && typeof t.body === 'string');
    assert.ok(['article', 'note', 'library'].includes(t.kind));
    assert.equal(typeof t.syncToBlog, 'boolean');
  }
  const todo = DEFAULT_TEMPLATES.find((t) => t.name === '待办清单');
  assert.ok((todo.body.match(/- \[ \]/g) || []).length >= 2);
});

test('secrets 加密存储 roundtrip、磁盘无明文与清除', async () => {
  const dir = makeTempDir('upnote-secret-test-');
  const store = createSecretStore({ dir });
  const token = `upnote-test-token-${crypto.randomBytes(12).toString('hex')}-中文密码-P@ss!`;

  assert.equal(await store.loadToken(), '');
  await store.saveToken(token);
  const prot = store.protection();
  assert.ok(prot === 'DPAPI' || prot === 'AES-GCM');
  if (process.platform === 'win32') assert.equal(prot, 'DPAPI');
  assert.equal(await store.loadToken(), token);

  // 磁盘上所有文件均不包含明文 token（UTF-8 字符串与原始字节双重检查）
  for (const fname of fs.readdirSync(dir)) {
    const content = fs.readFileSync(path.join(dir, fname));
    assert.ok(!content.toString('utf8').includes(token), `文件 ${fname} 泄漏了明文 token`);
    assert.ok(!content.includes(Buffer.from(token, 'utf8')), `文件 ${fname} 二进制中包含 token 字节`);
  }

  await store.clearToken();
  assert.equal(await store.loadToken(), '');
  // 删除不存在的令牌不报错
  await store.clearToken();

  // 非空校验
  await assert.rejects(() => store.saveToken(''), /非空/);
  await assert.rejects(() => store.saveToken('   '), /非空/);
});
