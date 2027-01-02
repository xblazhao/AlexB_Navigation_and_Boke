import { getDocument, GlobalWorkerOptions, TextLayer } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

/** 只绘制当前页，按可用宽度缩放。文字层允许复制和浏览器查找，不运行文件内脚本或链接。 */
export async function openPdf(url) {
    const base = '/assets/pdfjs/';
    const loading = getDocument({
        url, cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/',
        wasmUrl: base + 'wasm/', iccUrl: base + 'iccs/', isEvalSupported: false,
        rangeChunkSize: 256 * 1024, disableAutoFetch: true, disableStream: true
    });
    const pdf = await loading.promise;
    let render, textLayer;
    let turn = 0;
    function cancel() {
        turn++;
        render?.cancel();
        textLayer?.cancel();
    }
    async function draw(number, width, zoom, target) {
        cancel();
        const current = turn;
        const page = await pdf.getPage(number);
        if (current !== turn) return;
        // 先算纸张放进阅读区需要的比例，再叠加用户缩放。下方 ratio 控制画布像素密度，不是第二个阅读缩放按钮。
        const scale = width * zoom / page.getViewport({scale: 1}).width;
        const viewport = page.getViewport({scale});
        const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(12000000 / (viewport.width * viewport.height)),
            8192 / viewport.width, 8192 / viewport.height);
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width * ratio);
        canvas.height = Math.ceil(viewport.height * ratio);
        canvas.setAttribute('aria-label', 'PDF 第 ' + number + ' 页');
        canvas.setAttribute('role', 'img');
        const container = document.createElement('div');
        container.className = 'pdf-text';
        container.style.setProperty('--total-scale-factor', String(scale * page.userUnit));
        render = page.render({canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0]});
        await render.promise;
        if (current !== turn) return;
        target.style.width = viewport.width + 'px';
        target.style.height = viewport.height + 'px';
        target.replaceChildren(canvas, container);
        textLayer = new TextLayer({textContentSource: page.streamTextContent(), container, viewport});
        // 画布负责显示页面图像，文字层负责选中和复制。因此扫描件能显示并不意味着一定能选中文字。
        try { await textLayer.render(); } catch { /* 扫描件或缺字 PDF 仍展示绘制结果。 */ }
        if (current === turn) page.cleanup();
    }
    async function outline() {
        const items = [];
        async function walk(nodes) {
            for (const node of nodes || []) {
                if (items.length >= 2000) return;
                try {
                    const dest = typeof node.dest === 'string' ? await pdf.getDestination(node.dest) : node.dest;
                    if (Array.isArray(dest)) {
                        const index = Number.isInteger(dest[0]) ? dest[0] : await pdf.getPageIndex(dest[0]);
                        // PDF.js 的页索引从 0 计数，阅读器目录从第 1 页开始显示，转换只需在边界处加一。
                        items.push({title: node.title, ordinal: index + 1});
                    }
                } catch { /* 忽略没有有效页码的目录项。 */ }
                if (node.items?.length) await walk(node.items);
            }
        }
        await walk(await pdf.getOutline());
        return items;
    }
    return {draw, outline, cancel, destroy: () => { cancel(); loading.destroy(); }};
}
