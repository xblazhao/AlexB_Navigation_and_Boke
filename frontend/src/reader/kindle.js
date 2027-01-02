import DOMPurify from 'dompurify';

/** Kindle 文档只使用本地解析出的静态正文与插图，拒绝任意 URL、事件和样式。 */
function safeChapter(html) {
    // 电子书正文可能带有 HTML。先限制允许的标签和属性，再交给阅读页渲染，不能把整章原样放入页面。
    const fragment = DOMPurify.sanitize(html, {
        ALLOWED_TAGS: ['h1','h2','h3','h4','h5','h6','p','br','span','section','div','em','i','b','u','strong',
            'bdi','bdo','hr','sup','sub','pre','code','blockquote','ol','ul','li','table','tr','th','td','img',
            'ruby','rp','rt','figure','figcaption'],
        ALLOWED_ATTR: ['src','alt'], ALLOWED_URI_REGEXP: /^blob:/i, ALLOW_DATA_ATTR: false,
        RETURN_DOM_FRAGMENT: true
    });
    const content = document.createElement('div');
    content.append(fragment);
    for (const img of content.querySelectorAll('img')) {
        if (!img.src.startsWith('blob:' + location.origin + '/')) img.remove();
    }
    return content;
}

/** 大文件交给专用工作线程，解析超时或离开阅读页时释放对应的文件资源。 */
export async function openKindle(url, signal) {
    const response = await fetch(url, {signal});
    if (!response.ok) throw Error('无法读取原文件。');
    const bytes = new Uint8Array(await response.arrayBuffer());
    const worker = new Worker(new URL('./kindle-worker.js', import.meta.url), {type: 'module'});
    const pending = new Map();
    let serial = 0;
    let closed = false;
    function destroy() {
        closed = true;
        worker.terminate();
        for (const waiting of pending.values()) {
            clearTimeout(waiting.timer);
            waiting.reject(Error('电子书解析已停止。'));
        }
        pending.clear();
    }
    function request(payload, transfer = []) {
        if (closed) return Promise.reject(Error('请重新打开电子书。'));
        // 把一次消息往返包装成 Promise。发出时登记编号和回调，收到 worker 回信时按同一编号找到等待者。
        return new Promise((resolve, reject) => {
            const id = ++serial;
            pending.set(id, {resolve, reject, timer: setTimeout(destroy, 30000)});
            worker.postMessage({id, ...payload}, transfer);
        });
    }
    worker.onerror = destroy;
    worker.onmessage = ({data}) => {
        const waiting = pending.get(data.id);
        if (!waiting) return;
        clearTimeout(waiting.timer);
        pending.delete(data.id);
        if (data.error) waiting.reject(Error('无法解析 Kindle 文件。'));
        else waiting.resolve(data.value);
    };
    try {
        signal.addEventListener('abort', destroy, {once: true});
        // 第二个参数是转移列表。把文件缓冲区交给工作线程后，当前线程就不再持有这块数据，避免复制整本书。
        const directory = await request({bytes}, [bytes.buffer]);
        async function chapter(number) {
            const content = safeChapter(await request({number}));
            const heading = content.querySelector('h1,h2,h3')?.textContent?.trim();
            if (heading) directory[number-1].title = heading.slice(0,120);
            return {body: content.innerHTML, html: true};
        }
        return {directory, chapter, destroy};
    } catch (error) {
        destroy();
        throw error;
    } finally {
        signal.removeEventListener('abort', destroy);
    }
}
