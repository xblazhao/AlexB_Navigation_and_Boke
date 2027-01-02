import {initMobiFile, initKf8File} from '@lingo-reader/mobi-parser';

/** 部分老 MOBI 没有可选的 EXTH 元数据。解析库要求该对象存在，只在内存副本中补一个空表。 */
function withMetadata(bytes, first, buffer) {
    const end = first + 16 + buffer.getUint32(first + 20);
    if (end < first + 132 || end > buffer.getUint32(86)) throw Error('MOBI 文件头不完整。');
    const copy = new Uint8Array(bytes.length + 12);
    copy.set(bytes.subarray(0, end));
    copy.set([69, 88, 84, 72, 0, 0, 0, 12, 0, 0, 0, 0], end);
    copy.set(bytes.subarray(end), end + 12);
    const view = new DataView(copy.buffer);
    // 在文件前部插入元数据会把后续内容向后推。记录表里的偏移量也要跟着变，否则解析器会从错误位置读取。
    const count = buffer.getUint16(76);
    for (let i = 1; i < count; i++) {
        const offset = 78 + i * 8;
        view.setUint32(offset, buffer.getUint32(offset) + 12);
    }
    view.setUint32(first + 128, buffer.getUint32(first + 128) | 64);
    const title = buffer.getUint32(first + 84);
    if (title + first >= end) view.setUint32(first + 84, title + 12);
    return copy;
}

/** 通过首条记录的版本区分 MOBI 与 KF8，兼容包含两个版本的文件。 */
async function openKindle(bytes) {
    const buffer = new DataView(bytes.buffer);
    const first = buffer.getUint32(78);
    let kf8 = buffer.getUint32(first + 36) >= 8;
    const metadata = Boolean(buffer.getUint32(first + 128) & 64);
    if (!kf8 && metadata) {
        let pos = first + 16 + buffer.getUint32(first + 20);
        let records = buffer.getUint32(pos + 8);
        pos += 12;
        while (records-- && pos + 12 <= bytes.length) {
            const len = buffer.getUint32(pos + 4);
            if (len < 8) break;
            if (buffer.getUint32(pos) === 121 && buffer.getUint32(pos + 8) < 0xffffffff) kf8 = true;
            pos += len;
        }
    }
    book = kf8 ? await initKf8File(bytes) : await initMobiFile(metadata ? bytes : withMetadata(bytes, first, buffer));
    spine = book.getSpine();
    if (!spine.length) throw Error('没有找到 Kindle 正文。');
    const toc = new Map();
    // 目录可以有多层，递归遍历把子目录也收集进来。章节的实际阅读顺序仍由 spine 决定。
    function collect(entries) {
        for (const item of entries || []) {
            try {
                const location = book.resolveHref(item.href);
                if (location) toc.set(String(location.id), item.label);
            } catch { /* 地址无效时保留顺序目录。 */ }
            if (item.children?.length) collect(item.children);
        }
    }
    collect(book.getToc());
    const directory = spine.map((item, index) => ({
        ordinal: index + 1, title: toc.get(String(item.id)) || '第 ' + (index+1) + ' 节'
    }));
    return directory;
}

// 较长的 Kindle 文件在单独线程中解包，不阻塞阅读器返回、重试和翻页。
let book, spine;
self.onmessage = async ({data}) => {
    try {
        if (data.bytes) {
            self.postMessage({id: data.id, value: await openKindle(data.bytes)});
        } else {
            // 界面章号从 1 开始，数组下标从 0 开始。取到对应章节后，回复中带上原请求的 id，方便主线程匹配。
            const value = book.loadChapter(spine[data.number-1].id)?.html;
            if (typeof value !== 'string') throw Error();
            self.postMessage({id: data.id, value});
        }
    } catch {
        self.postMessage({id: data.id, error: true});
    }
};
