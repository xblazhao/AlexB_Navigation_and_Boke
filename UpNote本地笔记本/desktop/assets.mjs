import fs from 'node:fs';
import { Resvg } from '@resvg/resvg-js';

const mark = fs.readFileSync('public/mark.svg');
const sizes = [16, 24, 32, 48, 64, 128, 256];
// ICO 文件头占 6 字节，每个尺寸有 16 字节目录项，图片偏移从文件起点计算。
const header = Buffer.alloc(6 + 16 * sizes.length);
header[2] = 1;
header[4] = sizes.length;
let offset = header.length;
const layers = sizes.map((width, i) => {
  const png = new Resvg(mark, { fitTo: { mode: 'width', value: width } }).render().asPng();
  const p = 6 + 16*i;
  header[p] = header[p+1] = width % 256;
  header[p+4] = 1;
  header[p+6] = 32;
  header.writeUInt32LE(png.length, p+8);
  header.writeUInt32LE(offset, p+12);
  offset += png.length;
  return png;
});
fs.writeFileSync('desktop/cache/mark.ico', Buffer.concat([header, ...layers]));

const names = `notebook-pen square-pen search panel-left list-filter arrow-down-wide-narrow
chevrons-up-down file-text hard-drive star bookmark list-checks archive trash-2
plus chevron-down chevron-right chevron-left ellipsis book book-open globe library network
hash cloud cloud-check cloud-off cloud-upload refresh-cw settings sun moon monitor
notebook sticky-note lock-keyhole key-round folder-open paperclip layout-template
import database-backup circle-help panels-top-left maximize minimize info pin
heading-1 heading-2 heading-3 bold italic strikethrough highlighter code code-xml
quote list list-ordered square-check link link-2 image table-2 minus list-collapse
calendar-days x check check-check columns-2 eye pencil-line text-select clock-3
files folders folder-closed layout-grid panel-right text-align-start circle-alert
circle-check arrow-up-right feather inbox book-marked clipboard-list folder-plus`.trim().split(/\s+/);
fs.mkdirSync('runtime/glyphs',{recursive:true});
for (const name of ['mark','lake']) {
  const image = fs.readFileSync('public/'+name+'.svg');
  fs.writeFileSync('runtime/glyphs/'+name+'.png',new Resvg(image,{fitTo:{mode:'width',value:800}}).render().asPng());
}
const symbols = names.map(name => {
  const svg = fs.readFileSync('node_modules/lucide-static/icons/'+name+'.svg','utf8');
  const png = new Resvg(svg.replace('currentColor','#527491'), { fitTo:{mode:'width',value:48} }).render().asPng();
  fs.writeFileSync('runtime/glyphs/'+name+'.png',png);
  fs.writeFileSync('runtime/glyphs/dark-'+name+'.png',new Resvg(svg.replace('currentColor','#aec9df'),{fitTo:{mode:'width',value:48}}).render().asPng());
  return '<symbol id="'+name+'" viewBox="0 0 24 24">'+svg.split('>\n').slice(2,-2).join('>\n')+'></symbol>';
});
fs.writeFileSync('public/icons.svg', '<svg xmlns="http://www.w3.org/2000/svg">\n'+symbols.join('\n')+'\n</svg>');
fs.copyFileSync('node_modules/lucide-static/LICENSE','public/Lucide-LICENSE.txt');
