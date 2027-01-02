/** 在编辑器内搜索已发布文章，把选中的文字或目标标题转为 Markdown 链接。
 * 建议列表使用 EditorialPages 提供的已发布文章。插入位置沿用传入的正文选区。
 */
export function bindArticleLinks(body, preview) {
    const picker = document.querySelector('.reference-picker');
    if (!picker || !body.form)
        return;
    const search = picker.querySelector('input');
    const list = picker.querySelector('ul');
    const status = picker.querySelector('p');
    const current = body.form.elements.namedItem('draft_post');
    const open = document.createElement('button');
    open.type = 'button';
    open.textContent = '插入文章链接';
    open.setAttribute('aria-haspopup', 'dialog');
    preview.before(open);
    let timer;
    let pending;
    /** 保留选区并转义标题中的 Markdown 标点，复用正文输入事件触发草稿与实时预览。 */
    function insert(title, url) {
        const selected = body.value.slice(body.selectionStart, body.selectionEnd);
        const text = (selected.trim() || title).replace(/\s+/g, ' ').replace(/[\\[\]*_`<>!&~]/g, '\\$&');
        const link = '[' + text + '](' + url + ')';
        if (body.maxLength > 0 && body.value.length - selected.length + link.length > body.maxLength) {
            status.textContent = '正文长度已达到上限，请精简后再插入。';
            return;
        }
        body.setRangeText(link, body.selectionStart, body.selectionEnd, 'end');
        picker.close();
        body.focus();
        // 代码直接改输入框的值不会自动触发 input。手动派发一次，让草稿和预览逻辑也知道正文变了。
        body.dispatchEvent(new Event('input', { bubbles: true }));
    }
    /** 快速输入时只显示最后一次查询的结果。 */
    async function lookup() {
        const controller = new AbortController();
        pending = controller;
        try {
            const params = new URLSearchParams({ q: search.value.trim(), current: current.value });
            const result = await fetch('/admin/editor/references/?' + params, { signal: controller.signal, redirect: 'error' });
            if (!result.ok)
                throw new Error();
            const matches = await result.json();
            if (controller.signal.aborted)
                return;
            status.textContent = matches.length ? (search.value.trim() ? '选择文章插入链接' : '最近发布') : '没有匹配的公开文章。';
            for (const { title, url } of matches) {
                const row = document.createElement('li');
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = title;
                const address = document.createElement('small');
                address.textContent = decodeURIComponent(url);
                button.append(address);
                button.addEventListener('click', () => insert(title, url));
                row.append(button);
                list.append(row);
            }
        }
        catch {
            if (!controller.signal.aborted)
                status.textContent = '暂时无法查询，请重新搜索。';
        }
    }
    function refresh(delay) {
        clearTimeout(timer);
        // 清定时器只能阻止还没开始的检索。已经发出的请求用 abort 取消，避免旧关键词的结果覆盖新列表。
        pending?.abort();
        list.replaceChildren();
        status.textContent = '正在查询…';
        timer = window.setTimeout(lookup, delay);
    }
    open.addEventListener('click', () => {
        search.value = '';
        picker.showModal();
        refresh(0);
    });
    search.addEventListener('input', () => refresh(200));
    picker.querySelector('[data-close-picker]')?.addEventListener('click', () => picker.close());
    picker.addEventListener('close', () => {
        clearTimeout(timer);
        pending?.abort();
    });
}
