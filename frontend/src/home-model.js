/** 页面和后台复用相同的中文栏目名。 */
export const moduleNames = {
    news: '置顶文章', resume: '继续阅读', review: '每日回顾', notes: '学习笔记',
    projects: '项目', systems: '其他系统', recent: '最近访问', explore: '发现与专栏'
};
/** 生成独立的新增导航行。 */
export function blankLink() {
    return { label: '', url: '', group: '常用', members: false, health: '' };
}
/** 将配置或书签写入本机，使用后释放下载对象。 */
export function download(name, content, type = 'application/json') {
    const a = document.createElement('a');
    // Blob 把导出内容包装成文件数据；临时地址交给下载链接，不需要先把书签上传到服务器。
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
/** 头尾移动时维持数组边界，供按钮和拖放排序共用。 */
export function move(items, from, to) {
    if (from >= 0 && from < items.length && to >= 0 && to < items.length)
        // 先用内层 splice 取出原位置的元素，再展开到外层 splice 插入目标位置。原数组会直接改变。
        items.splice(to, 0, ...items.splice(from, 1));
}
