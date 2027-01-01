import { zipSync, unzipSync } from './zip.js';

function escapeXml(str) {
  return String(str ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\xFFFE\xFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(str) {
  return String(str ?? '').replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, ent) => {
    if (ent[0] === '#') {
      const hex = ent[1] === 'x' || ent[1] === 'X';
      const code = Number.parseInt(ent.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return m;
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[ent] ?? m;
  });
}

function cleanText(str) {
  return String(str ?? '').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}

/* ------------------------- 内联解析（生成 run 节点） ------------------------- */

function isSafeExternalHref(url) {
  const u = String(url || '').trim();
  return /^(https?|mailto):/i.test(u);
}

function splitUrlTitle(inner) {
  const s = String(inner || '').trim();
  if (s.startsWith('<')) {
    const end = s.indexOf('>');
    if (end !== -1) return s.slice(1, end);
  }
  const m = s.match(/^(\S+)/);
  return m ? m[1] : '';
}

function parseInlineNodes(src) {
  const text = String(src ?? '');
  const nodes = [];
  let pos = 0;

  const tokenRe = /(`+)([\s\S]*?)\1|!\[([^\]]*)\]\(([^)]*)\)|\[([^\]]+)\]\(([^()]*(?:\([^()]*\))?[^()]*)\)|\[\[([^\]]+)\]\]|\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|==([^=]+)==|\*([^*\n]+)\*/g;
  let m;
  const pushText = (t, fmt) => {
    if (t) nodes.push({ type: 'text', text: t, ...fmt });
  };

  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > pos) pushText(text.slice(pos, m.index), {});
    pos = tokenRe.lastIndex;
    if (m[1] !== undefined) {
      nodes.push({ type: 'text', text: m[2].replace(/^ (.*) $/s, '$1'), code: true });
    } else if (m[3] !== undefined) {
      nodes.push({ type: 'image', src: splitUrlTitle(m[4]), alt: m[3] });
    } else if (m[5] !== undefined) {
      const href = splitUrlTitle(m[6]);
      nodes.push({ type: 'link', href, children: parseInlineNodes(m[5]) });
    } else if (m[7] !== undefined) {
      const parts = m[7].split('|');
      const target = (parts[1] !== undefined ? parts[1] : parts[0]).trim();
      nodes.push({ type: 'text', text: target, ...{} });
    } else if (m[8] !== undefined || m[9] !== undefined) {
      for (const c of parseInlineNodes(m[8] ?? m[9])) nodes.push({ ...c, bold: true });
    } else if (m[10] !== undefined) {
      for (const c of parseInlineNodes(m[10])) nodes.push({ ...c, strike: true });
    } else if (m[11] !== undefined) {
      for (const c of parseInlineNodes(m[11])) nodes.push({ ...c, highlight: true });
    } else if (m[12] !== undefined) {
      for (const c of parseInlineNodes(m[12])) nodes.push({ ...c, italic: true });
    }
  }
  if (pos < text.length) pushText(text.slice(pos), {});
  return nodes;
}

/* ------------------------- 图片尺寸与 Drawing XML ------------------------- */

function getImageDimensions(data) {
  if (!Buffer.isBuffer(data) || data.length < 24) return null;
  // PNG
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { width: data.readUInt32BE(16), height: data.readUInt32BE(20), format: 'png' };
  }
  // JPEG
  if (data[0] === 0xff && data[1] === 0xd8) {
    let pos = 2;
    const sofMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    while (pos + 4 < data.length) {
      if (data[pos] !== 0xff) { pos++; continue; }
      let markerPos = pos;
      while (markerPos < data.length && data[markerPos] === 0xff) markerPos++;
      const marker = data[markerPos];
      if (marker === 0xd8 || marker === 0xd9) { pos = markerPos + 1; continue; }
      if (markerPos + 3 > data.length) break;
      const segLen = data.readUInt16BE(markerPos + 1);
      if (segLen < 2) break;
      if (sofMarkers.has(marker) && markerPos + 9 <= data.length) {
        return {
          height: data.readUInt16BE(markerPos + 3),
          width: data.readUInt16BE(markerPos + 5),
          format: 'jpg',
        };
      }
      pos = markerPos + 1 + segLen;
    }
  }
  return null;
}

function buildDrawingXml(relId, docPrId, cx, cy, descr) {
  const d = escapeXml(descr || `图片 ${docPrId}`);
  return `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">` +
    `<wp:extent cx="${cx}" cy="${cy}"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    `<wp:docPr id="${docPrId}" name="${d}" descr="${d}"/><wp:cNvGraphicFramePr/>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:nvPicPr><pic:cNvPr id="${docPrId}" name="${d}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
}

/* ------------------------- Markdown -> WordprocessingML ------------------------- */

function createDocxBuilder(options) {
  const attachments = new Map();
  if (Array.isArray(options.attachments)) {
    for (const a of options.attachments) {
      if (a && a.id !== undefined && a.id !== null) attachments.set(String(a.id), a);
    }
  }
  const rels = []; // {id, type, target, external}
  let relSeq = 1;
  const nextRel = () => `rId${relSeq++}`;
  const styleRelId = nextRel();
  rels.push({ id: styleRelId, type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles', target: 'styles.xml', external: false });

  const media = []; // {fileName, zipPath, data}
  let imageSeq = 1;
  let docPrSeq = 1;
  const captions = [];

  function makeTextRun(text, fmt = {}, forceFont = null) {
    if (text === '') return '';
    let rPr = '';
    if (forceFont || fmt.code) {
      rPr += `<w:rFonts w:ascii="${forceFont || 'Consolas'}" w:hAnsi="${forceFont || 'Consolas'}" w:eastAsia="宋体"/>`;
      if (fmt.code && !forceFont) rPr += '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>';
    }
    if (fmt.bold) rPr += '<w:b/>';
    if (fmt.italic) rPr += '<w:i/>';
    if (fmt.strike) rPr += '<w:strike/>';
    if (fmt.highlight) rPr += '<w:highlight w:val="yellow"/>';
    const rPrXml = rPr ? `<w:rPr>${rPr}</w:rPr>` : '';
    const lines = cleanText(text).split('\n');
    const inner = lines.map((line, idx) => `${idx > 0 ? '<w:br/>' : ''}<w:t xml:space="preserve">${escapeXml(line)}</w:t>`).join('');
    return `<w:r>${rPrXml}${inner}</w:r>`;
  }

  function makeNodesRuns(nodes, fmt = {}) {
    let out = '';
    for (const n of nodes || []) {
      if (n.type === 'text') {
        out += makeTextRun(n.text, {
          bold: fmt.bold || n.bold,
          italic: fmt.italic || n.italic,
          strike: fmt.strike || n.strike,
          highlight: fmt.highlight || n.highlight,
          code: n.code,
        });
      } else if (n.type === 'link') {
        const inner = makeNodesRuns(n.children, { ...fmt });
        if (isSafeExternalHref(n.href)) {
          const rid = nextRel();
          rels.push({ id: rid, type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink', target: n.href.trim(), external: true });
          out += `<w:hyperlink r:id="${rid}" w:history="1">${inner}</w:hyperlink>`;
        } else {
          out += inner;
        }
      } else if (n.type === 'image') {
        out += handleImage(n, fmt);
      }
    }
    return out;
  }

  function handleImage(n, fmt) {
    const src = String(n.src || '');
    const altText = n.alt || '';
    let att;
    if (src.startsWith('attachment://')) {
      const id = decodeURIComponentSafe(src.slice('attachment://'.length));
      att = attachments.get(id);
      if (att && Buffer.isBuffer(att.data)) {
        const dims = getImageDimensions(att.data);
        if (dims && (dims.format === 'png' || dims.format === 'jpg') && dims.width > 0 && dims.height > 0) {
          const ext = dims.format === 'png' ? 'png' : 'jpg';
          const idx = imageSeq++;
          const fileName = `image${idx}.${ext}`;
          media.push({ fileName, zipPath: `word/media/${fileName}`, data: att.data });
          const rid = nextRel();
          rels.push({ id: rid, type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image', target: `media/${fileName}`, external: false });

          const maxWidthPt = 540;
          let widthPt = dims.width * 0.75; // 96dpi 像素转 pt 近似
          if (!Number.isFinite(widthPt) || widthPt <= 0) widthPt = maxWidthPt;
          if (widthPt > maxWidthPt) widthPt = maxWidthPt;
          let heightPt = widthPt * (dims.height / dims.width);
          if (heightPt > 700) { widthPt *= 700 / heightPt; heightPt = 700; }
          const cx = Math.round(widthPt * 12700);
          const cy = Math.round(heightPt * 12700);
          const docPrId = docPrSeq++;
          const caption = altText || att.name || `图片 ${idx}`;
          captions.push(caption);
          return `<w:drawing-placeholder/>${buildDrawingXml(rid, docPrId, cx, cy, altText || caption)}`;
        }
      }
    }
    // 非 PNG/JPEG、找不到附件或外部图片：输出文字占位
    const label = altText || att?.name || (src.startsWith('attachment://') ? '本地附件图片' : src || '图片');
    return makeTextRun(`[图片：${label}]`, { ...fmt, italic: true });
  }

  function makeParagraph(innerNodes, pPrXml = '', defaultRunFmt = {}) {
    captions.length = 0;
    // 用单独段落包裹独立图片 drawing，避免图片与文本混排时尺寸异常
    const runsXml = makeNodesRuns(innerNodes, defaultRunFmt);
    const parts = runsXml.split('<w:drawing-placeholder/>');
    const outParas = [];
    const baseP = `<w:p>${pPrXml ? `<w:pPr>${pPrXml}</w:pPr>` : ''}`;
    const nonEmpty = parts.filter((seg) => seg.length > 0);
    for (const seg of nonEmpty) {
      outParas.push(`${baseP}${seg}</w:p>`);
    }
    if (nonEmpty.length === 0 && captions.length === 0) {
      outParas.push(`${baseP}<w:r><w:t xml:space="preserve"> </w:t></w:r></w:p>`);
    }
    for (const c of captions) {
      outParas.push(`<w:p><w:pPr><w:pStyle w:val="Caption"/></w:pPr>${makeTextRun(c, { italic: true })}</w:p>`);
    }
    captions.length = 0;
    return outParas;
  }

  function makeHeading(text, level) {
    const styleVal = level === 0 ? 'Title' : `Heading${Math.min(6, Math.max(1, level))}`;
    return makeParagraph(parseInlineNodes(text), `<w:pStyle w:val="${styleVal}"/>`);
  }

  function makeQuote(textLines) {
    const out = [];
    for (const raw of textLines) {
      const line = raw.replace(/^> \[!([A-Za-z]+)\]\s*/, (m, k) => `【${k.toUpperCase()}】`);
      out.push(...makeParagraph(parseInlineNodes(line), '<w:pStyle w:val="Quote"/>'));
    }
    return out;
  }

  function makeCodeBlock(codeLines, lang = '') {
    const out = [];
    if (lang) {
      out.push(`<w:p><w:pPr><w:pStyle w:val="Code"/></w:pPr>${makeTextRun(`[代码语言: ${lang}]`, { code: true })}</w:p>`);
    }
    if (!codeLines.length) {
      out.push(`<w:p><w:pPr><w:pStyle w:val="Code"/></w:pPr><w:r><w:t xml:space="preserve"> </w:t></w:r></w:p>`);
    } else {
      for (const line of codeLines) {
        out.push(`<w:p><w:pPr><w:pStyle w:val="Code"/></w:pPr>${line ? makeTextRun(line, { code: true, codeBlock: true }) : '<w:r><w:t xml:space="preserve"> </w:t></w:r>'}</w:p>`);
      }
    }
    return out;
  }

  function splitTableCells(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    return s.split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
  }

  function makeTable(headerRow, bodyRows) {
    const cols = Math.max(headerRow.length, ...bodyRows.map((r) => r.length), 1);
    const widthTwips = Math.floor(9360 / cols);
    const borders = '<w:tblBorders>' + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
      .map((b) => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`).join('') + '</w:tblBorders>';
    const tblPr = `<w:tblPr><w:tblW w:w="${cols * widthTwips}" w:type="dxa"/>${borders}<w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>`;
    const grid = `<w:tblGrid>${Array.from({ length: cols }, () => `<w:gridCol w:w="${widthTwips}"/>`).join('')}</w:tblGrid>`;
    const makeCell = (cellText, isHeader) => {
      captions.length = 0;
      const runs = makeNodesRuns(parseInlineNodes(cellText || ''), { bold: isHeader });
      return `<w:tc><w:tcPr><w:tcW w:w="${widthTwips}" w:type="dxa"/>${isHeader ? '<w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/>' : ''}</w:tcPr><w:p>${runs || '<w:r><w:t></w:t></w:r>'}</w:p></w:tc>`;
    };
    const headerXml = `<w:tr><w:trPr><w:tblHeader/></w:trPr>${Array.from({ length: cols }, (_, i) => makeCell(headerRow[i] || '', true)).join('')}</w:tr>`;
    const bodyXml = bodyRows.map((r) => `<w:tr>${Array.from({ length: cols }, (_, i) => makeCell(r[i] || '', false)).join('')}</w:tr>`).join('');
    return [`<w:tbl>${tblPr}${grid}${headerXml}${bodyXml}</w:tbl>`];
  }

  function convertMarkdownLines(markdown) {
    const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;

    const isFence = (l) => l.match(/^\s{0,3}(`{3,}|~{3,})\s*([^\s`]*)/);
    const isHr = (l) => /^\s{0,3}((-\s*){3,}|(\*\s*){3,}|(_\s*){3,})$/.test(l);

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }

      const fm = isFence(line);
      if (fm) {
        const ch = fm[1][0];
        const len = fm[1].length;
        const codeLines = [];
        let j = i + 1;
        const closeRe = ch === '`' ? new RegExp(`^\\s{0,3}\`{${len},}\\s*$`) : new RegExp(`^\\s{0,3}~{${len},}\\s*$`);
        while (j < lines.length && !closeRe.test(lines[j])) {
          codeLines.push(lines[j]);
          j++;
        }
        out.push(...makeCodeBlock(codeLines, fm[2] || ''));
        i = j < lines.length ? j + 1 : j;
        continue;
      }

      const t = line.trim();
      if (t.startsWith('$$')) {
        const after = t.slice(2);
        const closeIdx = after.indexOf('$$');
        if (closeIdx !== -1) {
          const tex = after.slice(0, closeIdx).trim();
          out.push(...makeParagraph([{ type: 'text', text: tex, italic: true }], '<w:jc w:val="center"/>'));
          i++;
          continue;
        }
        const mathLines = [after];
        let j = i + 1;
        while (j < lines.length && !lines[j].includes('$$')) {
          mathLines.push(lines[j]);
          j++;
        }
        if (j < lines.length) {
          mathLines.push(lines[j].slice(0, lines[j].indexOf('$$')));
          const tex = mathLines.join('\n').trim();
          out.push(...makeParagraph([{ type: 'text', text: tex, italic: true }], '<w:jc w:val="center"/>'));
          i = j + 1;
          continue;
        }
      }

      const h = line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
      if (h) {
        out.push(...makeHeading(h[2], h[1].length));
        i++;
        continue;
      }

      if (isHr(line)) {
        out.push('<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="AAAAAA"/></w:pBdr></w:pPr></w:p>');
        i++;
        continue;
      }

      const dm = line.match(/^\s{0,3}:::details\s*(.*)$/);
      if (dm) {
        const inner = [];
        let j = i + 1;
        while (j < lines.length && !/^\s{0,3}:::\s*$/.test(lines[j])) {
          inner.push(lines[j]);
          j++;
        }
        out.push(...makeParagraph([{ type: 'text', text: dm[1].trim() || '详情', bold: true }]));
        out.push(...convertMarkdownLines(inner.join('\n')));
        i = j < lines.length ? j + 1 : j;
        continue;
      }

      if (/^\s{0,3}>/.test(line)) {
        const qLines = [];
        while (i < lines.length && /^\s{0,3}>/.test(lines[i])) {
          qLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
          i++;
        }
        out.push(...makeQuote(qLines));
        continue;
      }

      if (line.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?[\s:|-]*$/.test(lines[i + 1]) && lines[i + 1].includes('-')) {
        const header = splitTableCells(line);
        const body = [];
        let j = i + 2;
        while (j < lines.length && lines[j].trim() && lines[j].includes('|')) {
          body.push(splitTableCells(lines[j]));
          j++;
        }
        out.push(...makeTable(header, body));
        i = j;
        continue;
      }

      if (/^\s*(?:[-*+]|\d{1,9}[.)])\s+/.test(line)) {
        const orderedCounters = {};
        while (i < lines.length) {
          const lm = lines[i].match(/^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/);
          if (lm) {
            const indentLevel = Math.floor(lm[1].replace(/\t/g, '    ').length / 2);
            const left = 420 + indentLevel * 360;
            const isOrdered = !/^[-*+]$/.test(lm[2]);
            const key = indentLevel;
            if (isOrdered) orderedCounters[key] = (orderedCounters[key] || 0) + 1;
            else for (const k of Object.keys(orderedCounters)) if (Number(k) >= key) delete orderedCounters[k];

            const task = lm[3].match(/^\[([ xX])\]\s*(.*)$/);
            let prefix;
            let textPart;
            if (task) {
              prefix = task[1].toLowerCase() === 'x' ? '☑ ' : '☐ ';
              textPart = task[2];
            } else if (isOrdered) {
              prefix = `${orderedCounters[key]}. `;
              textPart = lm[3];
            } else {
              prefix = indentLevel % 2 === 0 ? '• ' : '◦ ';
              textPart = lm[3];
            }
            const pPr = `<w:ind w:left="${left}" w:hanging="260"/>`;
            out.push(...makeParagraph([{ type: 'text', text: prefix }, ...parseInlineNodes(textPart)], pPr));
            i++;
            continue;
          }
          if (lines[i].trim() && /^\s{2,}/.test(lines[i])) {
            // 列表项续行
            i++;
            continue;
          }
          if (!lines[i].trim()) {
            // 若下一行仍是列表项则继续，否则结束列表
            let k = i + 1;
            while (k < lines.length && !lines[k].trim()) k++;
            if (k < lines.length && /^\s*(?:[-*+]|\d{1,9}[.)])\s+/.test(lines[k])) { i = k; continue; }
            i = k;
            break;
          }
          break;
        }
        continue;
      }

      // 普通段落：合并连续非块级行
      const paraLines = [line];
      let j = i + 1;
      while (j < lines.length && lines[j].trim()) {
        const l = lines[j];
        if (/^\s{0,3}#{1,6}\s/.test(l) || isFence(l) || isHr(l) || /^\s{0,3}>/.test(l) || /^\s*(?:[-*+]|\d{1,9}[.)])\s+/.test(l) || /^\s{0,3}:::details\b/.test(l)) break;
        paraLines.push(l);
        j++;
      }
      const inlineNodes = [];
      paraLines.forEach((pl, idx) => {
        if (idx > 0) inlineNodes.push({ type: 'text', text: '\n' });
        inlineNodes.push(...parseInlineNodes(pl));
      });
      out.push(...makeParagraph(inlineNodes));
      i = j;
    }
    return out;
  }

  return {
    rels,
    styleRelId,
    media,
    convertMarkdownLines,
    makeHeading,
  };
}

function decodeURIComponentSafe(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

function buildStylesXml() {
  const eastAsia = '宋体';
  const rFonts = `<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="${eastAsia}" w:cs="Calibri"/>`;
  const heading = (n, sz, color, extra = '') => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${n === 1 ? 240 : 200}" w:after="120"/><w:outlineLvl w:val="${n - 1}"/>${extra}</w:pPr><w:rPr><w:b/><w:color w:val="${color}"/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/></w:rPr></w:style>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:docDefaults><w:rPrDefault><w:rPr>${rFonts}<w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="zh-CN" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="320" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>` +
    `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:rPr>${rFonts}</w:rPr></w:style>` +
    heading(1, 32, '111827') + heading(2, 28, '1F2937') + heading(3, 25, '1F2937') +
    heading(4, 23, '374151') + heading(5, 22, '374151') + heading(6, 22, '4B5563') +
    `<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:jc w:val="center"/><w:spacing w:before="120" w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/><w:color w:val="111827"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:i/><w:color w:val="6B7280"/><w:sz w:val="26"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="420" w:right="240"/><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="9CA3AF"/></w:pBdr><w:spacing w:before="60" w:after="60"/></w:pPr><w:rPr><w:color w:val="4B5563"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="0" w:after="0" w:line="260" w:lineRule="auto"/><w:shd w:val="clear" w:color="auto" w:fill="F6F8FA"/><w:ind w:left="120" w:right="120"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="${eastAsia}"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Caption"><w:name w:val="Caption"/><w:basedOn w:val="Normal"/><w:pPr><w:jc w:val="center"/><w:spacing w:before="40" w:after="140"/></w:pPr><w:rPr><w:i/><w:color w:val="6B7280"/><w:sz w:val="20"/></w:rPr></w:style>` +
    `</w:styles>`;
}

function buildContentTypes(hasPng, hasJpg) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Default Extension="png" ContentType="image/png"/>` +
    `<Default Extension="jpg" ContentType="image/jpeg"/>` +
    `<Default Extension="jpeg" ContentType="image/jpeg"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
    `<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>` +
    `<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>` +
    `</Types>`;
}

export async function markdownToDocx(title, markdown, options = {}) {
  const author = options.author || 'UpNote 本地笔记本';
  const builder = createDocxBuilder(options);
  const bodyParts = [];

  if (Array.isArray(options.combineItems)) {
    if (title) bodyParts.push(...builder.makeHeading(title, 0));
    options.combineItems.forEach((item, idx) => {
      if (idx > 0) bodyParts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      if (item && item.title) bodyParts.push(...builder.makeHeading(item.title, 1));
      if (item && item.markdown) bodyParts.push(...builder.convertMarkdownLines(item.markdown));
    });
  } else {
    if (title) bodyParts.push(...builder.makeHeading(title, 0));
    bodyParts.push(...builder.convertMarkdownLines(markdown || ''));
  }

  const sectPr = '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>';
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<w:body>${bodyParts.join('')}${sectPr}</w:body></w:document>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    builder.rels.map((r) => `<Relationship Id="${escapeXml(r.id)}" Type="${escapeXml(r.type)}" Target="${escapeXml(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('') +
    `</Relationships>`;

  const nowIso = new Date().toISOString();
  const coreXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">` +
    `<dc:title>${escapeXml(title || '')}</dc:title><dc:creator>${escapeXml(author)}</dc:creator><cp:lastModifiedBy>${escapeXml(author)}</cp:lastModifiedBy>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${nowIso}</dcterms:modified></cp:coreProperties>`;

  const appXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>UpNote 本地笔记本</Application><DocSecurity>0</DocSecurity><ScaleCrop>false</ScaleCrop><Company></Company><LinksUpToDate>false</LinksUpToDate><SharedDoc>false</SharedDoc><HyperlinksChanged>false</HyperlinksChanged><AppVersion>16.0000</AppVersion></Properties>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>` +
    `</Relationships>`;

  const hasPng = builder.media.some((m) => m.fileName.endsWith('.png'));
  const hasJpg = builder.media.some((m) => m.fileName.endsWith('.jpg'));

  const entries = [
    { name: '[Content_Types].xml', data: buildContentTypes(hasPng, hasJpg) },
    { name: '_rels/.rels', data: rootRels },
    { name: 'docProps/core.xml', data: coreXml },
    { name: 'docProps/app.xml', data: appXml },
    { name: 'word/styles.xml', data: buildStylesXml() },
    { name: 'word/_rels/document.xml.rels', data: relsXml },
    { name: 'word/document.xml', data: documentXml },
    ...builder.media.map((m) => ({ name: m.zipPath, data: m.data })),
  ];
  return zipSync(entries);
}

/* ------------------------- DOCX -> Markdown（XML 流式扫描建树） ------------------------- */

function localName(tagName) {
  const idx = tagName.indexOf(':');
  return idx === -1 ? tagName : tagName.slice(idx + 1);
}

function parseXmlTree(xmlText, sourceLabel) {
  if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(xmlText)) {
    throw new Error(`DOCX XML 包含禁止的 DOCTYPE/ENTITY 声明（${sourceLabel}）`);
  }
  const root = { name: '#root', attrs: {}, children: [] };
  const stack = [root];
  const s = String(xmlText || '');
  let pos = 0;

  const addText = (txt) => {
    if (!txt) return;
    stack[stack.length - 1].children.push({ name: '#text', text: unescapeXml(txt), attrs: {}, children: [] });
  };

  while (pos < s.length) {
    const lt = s.indexOf('<', pos);
    if (lt === -1) { addText(s.slice(pos)); break; }
    if (lt > pos) addText(s.slice(pos, lt));

    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      pos = end === -1 ? s.length : end + 3;
      continue;
    }
    if (s.startsWith('<?', lt)) {
      const end = s.indexOf('?>', lt + 2);
      pos = end === -1 ? s.length : end + 2;
      continue;
    }
    if (s.startsWith('<![CDATA[', lt)) {
      const end = s.indexOf(']]>', lt + 9);
      const content = end === -1 ? s.slice(lt + 9) : s.slice(lt + 9, end);
      stack[stack.length - 1].children.push({ name: '#text', text: content, attrs: {}, children: [] });
      pos = end === -1 ? s.length : end + 3;
      continue;
    }
    if (/^<![A-Za-z\[]/i.test(s.slice(lt, lt + 10))) {
      throw new Error(`DOCX XML 包含不允许的声明（${sourceLabel}）`);
    }

    let j = lt + 1;
    let quote = '';
    while (j < s.length) {
      const ch = s[j];
      if (quote) { if (ch === quote) quote = ''; }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
      j++;
    }
    if (j >= s.length) break;
    const raw = s.slice(lt + 1, j);
    pos = j + 1;

    if (raw.startsWith('/')) {
      const closeName = localName(raw.slice(1).trim());
      for (let k = stack.length - 1; k >= 1; k--) {
        if (stack[k].name === closeName) { stack.length = k; break; }
      }
      continue;
    }

    const selfClose = /\/\s*$/.test(raw);
    const cleanRaw = selfClose ? raw.replace(/\/\s*$/, '') : raw;
    const nameMatch = cleanRaw.match(/^([A-Za-z_][\w:.-]*)/);
    if (!nameMatch) continue;
    const name = localName(nameMatch[1]);
    const attrs = {};
    const attrRe = /([A-Za-z_:][\w:.-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
    let am;
    const restAttrs = cleanRaw.slice(nameMatch[0].length);
    while ((am = attrRe.exec(restAttrs)) !== null) {
      attrs[localName(am[1])] = unescapeXml(am[3] !== undefined ? am[3] : am[4]);
    }
    const node = { name, attrs, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClose) stack.push(node);
  }
  return root;
}

function findFirst(node, name) {
  if (!node || node.name === '#text') return null;
  if (node.name === name) return node;
  for (const c of node.children || []) {
    const r = findFirst(c, name);
    if (r) return r;
  }
  return null;
}

function findAll(node, name, out = []) {
  if (!node || node.name === '#text') return out;
  for (const c of node.children || []) {
    if (c.name === name) out.push(c);
    findAll(c, name, out);
  }
  return out;
}

function propEnabled(el) {
  if (!el) return false;
  const v = el.attrs.val;
  return !(v === '0' || v === 'false' || v === 'off');
}

function runRawText(runNode) {
  let text = '';
  const walk = (n) => {
    if (n.name === '#text') return;
    if (n.name === 't') {
      for (const c of n.children || []) if (c.name === '#text') text += c.text;
      return;
    }
    if (n.name === 'tab') { text += '\t'; return; }
    if (n.name === 'br' || n.name === 'cr') {
      if (n.attrs.type !== 'page') text += '\n';
      return;
    }
    if (n.name === 'noBreakHyphen') { text += '-'; return; }
    for (const c of n.children || []) walk(c);
  };
  for (const c of runNode.children || []) walk(c);
  return text;
}

function renderParagraphInline(pNode, relMap) {
  const segments = []; // {text, bold, italic, strike, highlight, code}
  let currentHyperlink = null; // href url

  const addSeg = (text, fmt) => {
    if (!text) return;
    const last = segments[segments.length - 1];
    const key = `${fmt.bold ? 1 : 0}${fmt.italic ? 1 : 0}${fmt.strike ? 1 : 0}${fmt.highlight ? 1 : 0}${fmt.code ? 1 : 0}`;
    const lastKey = last ? `${last.bold ? 1 : 0}${last.italic ? 1 : 0}${last.strike ? 1 : 0}${last.highlight ? 1 : 0}${last.code ? 1 : 0}` : '';
    if (last && last.key === key && last.href === currentHyperlink) {
      last.text += text;
    } else {
      segments.push({ text, key, href: currentHyperlink, ...fmt });
    }
  };

  const processRun = (r) => {
    const rPr = (r.children || []).find((c) => c.name === 'rPr');
    const props = {};
    if (rPr) {
      for (const p of rPr.children || []) {
        if (p.name === 'b' && propEnabled(p)) props.bold = true;
        if (p.name === 'i' && propEnabled(p)) props.italic = true;
        if ((p.name === 'strike' || p.name === 'dstrike') && propEnabled(p)) props.strike = true;
        if (p.name === 'highlight' && propEnabled(p) && p.attrs.val !== 'none') props.highlight = true;
        if (p.name === 'rFonts') {
          const font = `${p.attrs.ascii || ''} ${p.attrs.hAnsi || ''}`;
          if (/consolas|courier|mono|menlo/i.test(font)) props.code = true;
        }
        if (p.name === 'rStyle' && /code|html/i.test(p.attrs.val || '')) props.code = true;
      }
    }
    let t = runRawText(r);
    if (!t) {
      const drawing = findFirst(r, 'drawing');
      if (drawing) {
        const docPr = findFirst(drawing, 'docPr');
        const descr = docPr ? (docPr.attrs.descr || docPr.attrs.name || '') : '';
        t = descr ? `[图片：${descr}]` : '[图片]';
      }
    }
    if (t) addSeg(t, props);
  };

  const walkChildren = (container) => {
    for (const c of container.children || []) {
      if (c.name === '#text') continue;
      if (c.name === 'r') {
        processRun(c);
      } else if (c.name === 'hyperlink') {
        const prev = currentHyperlink;
        const rid = c.attrs.id;
        const url = rid && relMap.get(rid) ? relMap.get(rid) : '';
        if (url) currentHyperlink = url;
        walkChildren(c);
        currentHyperlink = prev;
      } else {
        walkChildren(c);
      }
    }
  };
  walkChildren(pNode);

  let out = '';
  for (const seg of segments) {
    let text = seg.text.replace(/\n/g, '\n');
    if (!text.trim() && !text.includes('\n')) {
      out += text;
      continue;
    }
    if (seg.code && text.trim()) {
      text = text.includes('`') ? `\`\` ${text} \`\`` : `\`${text}\``;
    } else {
      text = applyFmtKeepingSpaces(seg.text, seg);
    }
    if (seg.href && isSafeExternalHref(seg.href)) {
      out += `[${text}](${seg.href})`;
    } else {
      out += text;
    }
  }
  return out;
}

function applyFmtKeepingSpaces(raw, fmt) {
  if (fmt.code) return raw.trim() ? (raw.includes('`') ? `\`\` ${raw} \`\`` : `\`${raw}\``) : raw;
  const lead = raw.match(/^\s*/)[0];
  const trail = raw.match(/\s*$/)[0];
  let core = raw.slice(lead.length, raw.length - trail.length);
  if (!core) return raw;
  if (fmt.bold) core = `**${core}**`;
  if (fmt.italic) core = `*${core}*`;
  if (fmt.strike) core = `~~${core}~~`;
  if (fmt.highlight) core = `==${core}==`;
  return lead + core + trail;
}

export async function docxToMarkdown(buffer) {
  const entries = unzipSync(Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []));
  const docEntry = entries.find((e) => e.name === 'word/document.xml');
  if (!docEntry) throw new Error('无效的 DOCX 文件：缺少 word/document.xml 部件');

  const relMap = new Map();
  const relsEntry = entries.find((e) => e.name === 'word/_rels/document.xml.rels');
  if (relsEntry) {
    const relXml = relsEntry.data.toString('utf8');
    if (/<!\s*(?:DOCTYPE|ENTITY)/i.test(relXml)) throw new Error('DOCX 关系文件包含非法 XML 声明');
    const relRe = /<Relationship\b([^>]*)\/?>/gi;
    let rm;
    while ((rm = relRe.exec(relXml)) !== null) {
      const attrs = rm[1];
      const getAttr = (k) => {
        const m = attrs.match(new RegExp(`${k}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
        return m ? unescapeXml(m[2] !== undefined ? m[2] : m[3]) : '';
      };
      const id = getAttr('Id');
      const target = getAttr('Target');
      const type = getAttr('Type');
      if (id && type.includes('/hyperlink')) relMap.set(id, target);
    }
  }

  let coreTitle = '';
  const coreEntry = entries.find((e) => e.name === 'docProps/core.xml');
  if (coreEntry) {
    const coreXml = coreEntry.data.toString('utf8');
    if (!/<!\s*(?:DOCTYPE|ENTITY)/i.test(coreXml)) {
      const tm = coreXml.match(/<dc:title\b[^>]*>([\s\S]*?)<\/dc:title\s*>/i);
      if (tm) coreTitle = unescapeXml(tm[1]).trim();
    }
  }

  const tree = parseXmlTree(docEntry.data.toString('utf8'), 'word/document.xml');
  const body = findFirst(tree, 'body');
  if (!body) throw new Error('无效的 DOCX 文件：缺少 w:body 正文');

  const blocks = [];
  let titleCandidate = '';
  let firstH1 = '';

  const pStyleOf = (p) => {
    const pPr = (p.children || []).find((c) => c.name === 'pPr');
    if (!pPr) return { style: '', numPr: false };
    const ps = (pPr.children || []).find((c) => c.name === 'pStyle');
    const numPr = (pPr.children || []).some((c) => c.name === 'numPr');
    return { style: ps ? (ps.attrs.val || '') : '', numPr };
  };

  for (const child of body.children || []) {
    if (child.name === 'p') {
      const { style, numPr } = pStyleOf(child);
      const styleLower = style.toLowerCase();
      const text = renderParagraphInline(child, relMap).trim();
      if (!text) continue;

      if (style === 'Code') {
        const prev = blocks[blocks.length - 1];
        if (prev && prev.type === 'code') prev.lines.push(text);
        else blocks.push({ type: 'code', lines: [text] });
        continue;
      }
      if (style === 'Title' || /^heading1$/i.test(style) || style === '1') {
        if (!titleCandidate) titleCandidate = text.replace(/\*\*/g, '');
        if (style === 'Title' || /^heading1$/i.test(style)) {
          blocks.push({ type: 'text', md: `# ${text}` });
          continue;
        }
      }
      const hm = style.match(/heading\s*([1-6])/i) || (/^[1-6]$/.test(style) ? [null, style] : null);
      if (hm) {
        const lvl = Number(hm[1]);
        if (lvl === 1 && !firstH1) firstH1 = text.replace(/\*\*/g, '');
        blocks.push({ type: 'text', md: `${'#'.repeat(lvl)} ${text}` });
        continue;
      }
      if (style === 'Subtitle') {
        blocks.push({ type: 'text', md: `> ${text}` });
        continue;
      }
      if (numPr || /^list/i.test(style)) {
        blocks.push({ type: 'list', md: `- ${text}` });
        continue;
      }
      if (style === 'Quote' || /quote/i.test(style)) {
        blocks.push({ type: 'quote', md: text.split('\n').map((l) => `> ${l}`).join('\n') });
        continue;
      }
      blocks.push({ type: 'text', md: text });
    } else if (child.name === 'tbl') {
      const trs = (child.children || []).filter((c) => c.name === 'tr');
      const matrix = trs.map((tr) => {
        const tcs = (tr.children || []).filter((c) => c.name === 'tc');
        return tcs.map((tc) => {
          const ps = (tc.children || []).filter((c) => c.name === 'p');
          return ps.map((p) => renderParagraphInline(p, relMap).replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean).join(' ').replace(/\|/g, '\\|');
        });
      });
      if (!matrix.length) continue;
      const cols = Math.max(...matrix.map((r) => r.length), 1);
      const norm = (r) => Array.from({ length: cols }, (_, i) => r[i] ?? '');
      const rows = [norm(matrix[0]), Array.from({ length: cols }, () => '---'), ...matrix.slice(1).map(norm)];
      blocks.push({ type: 'table', md: rows.map((r) => `| ${r.join(' | ')} |`).join('\n') });
    }
  }

  // 合并相邻 list / code / quote 块
  const mdParts = [];
  for (const b of blocks) {
    if (b.type === 'code') {
      mdParts.push('```\n' + b.lines.join('\n') + '\n```');
    } else {
      mdParts.push(b.md);
    }
  }
  const markdown = mdParts.join('\n\n').trim();
  const title = titleCandidate || firstH1 || coreTitle || '';
  return { title, markdown };
}
