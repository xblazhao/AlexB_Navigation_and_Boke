import {stored} from '../progress';

export const progressKey = (owner, revision) => 'alexb.book.' + owner + '.' + revision;

/** 只显示服务端仍存在的版本，用户改名、删书或换书后不留下失效的续读链接。 */
export function recentBooks(model) {
    return (model.book_index || []).flatMap(book => {
        const local = stored(progressKey(model.book_owner, book.revision), {});
        // 看最后修改时间而非最大章号。读者可能在手机上翻回第一章，较新的记录才代表这次想继续的位置。
        const last = Number(local.changed) > Number(book.changed || 0) ? local : book;
        if (!last.changed || !Number.isInteger(last.chapter) || last.chapter < 1) return [];
        const total = book.pages || last.total;
        const position = total ? {
            percent: Math.min(100, Math.round(100 * (last.chapter - 1 + (book.format === 'pdf' ? 1 : last.fraction / 10000)) / total))
        } : null;
        return [{book: true, title: book.title, revision: book.revision, readAt: Number(last.changed), position,
            label: '第 ' + last.chapter + (book.format === 'pdf' ? ' 页' : ' 节'),
            path: '/library/' + encodeURIComponent(book.slug) + '/read/'}];
    }).sort((a,b) => b.readAt - a.readAt);
}

export function libraryShelf(Vue, model) {
    const query = Vue.ref('');
    const format = Vue.ref('');
    const books = model.books || [];
    const recentShelf = Vue.shallowRef([]);
    const refresh = () => { recentShelf.value = recentBooks(model); };
    Vue.onMounted(() => {
        refresh();
        // 从阅读器后退和在另一个标签页阅读都可能改变进度。前者由 pageshow 更新，后者由 storage 通知。
        window.addEventListener('pageshow', refresh);
        window.addEventListener('storage', refresh);
    });
    Vue.onUnmounted(() => {
        window.removeEventListener('pageshow', refresh);
        window.removeEventListener('storage', refresh);
    });
    const formats = [...new Set(books.map(book => book.format || 'none'))].sort();
    // 书架在浏览器里筛选已经加载的书目，匹配书名、作者和推荐语。这里不会请求整本书或检索正文。
    const shelf = Vue.computed(() => {
        const text = query.value.trim().toLocaleLowerCase();
        return books.filter(book => (!format.value || (book.format || 'none') === format.value)
            && [book.title, book.author, book.recommendation].join(' ').toLocaleLowerCase().includes(text));
    });
    function readingLabel(book) {
        const progress = recentShelf.value.find(row => row.revision === book.revision);
        return progress ? '继续阅读 · ' + progress.label : '开始阅读';
    }
    return {shelfQuery: query, shelfFormat: format, formats, shelf, recentShelf, readingLabel};
}
