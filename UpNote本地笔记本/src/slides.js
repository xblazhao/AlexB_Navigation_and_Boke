// Text-only fallback when Windows has no native .ppt preview handler.
import fs from 'node:fs';
import CFB from 'cfb';

const file = CFB.read(fs.readFileSync(process.env.SLIDES_FILE), { type: 'buffer' });
const data = CFB.find(file, 'PowerPoint Document')?.content;
const pages = [[]];
function read(start, end, depth) {
  if (depth >= 48) return;
  for (let p = start; p + 8 <= end;) {
    const version = data.readUInt16LE(p) & 15;
    const type = data.readUInt16LE(p + 2);
    const next = p + 8 + data.readUInt32LE(p + 4);
    if (next > end) return;
    if (type === 1006 || type === 1011) pages.push([]);
    if (version === 15) read(p + 8, next, depth + 1);
    else if (type === 4000 || type === 4008) {
      const text = data.toString(type === 4000 ? 'utf16le' : 'latin1', p + 8, next).replace(/\r/g, '\n').trim();
      if (text) pages.at(-1).push(text);
    }
    p = next;
  }
}
if (data) read(0, data.length, 0);
process.stdout.write(pages.map(p => p.join('\n')).filter(Boolean).join('\f'));
