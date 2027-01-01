/** 使用原生 multipart 表单提交书目。选文件时即时检查大小，避免先上传再等待错误页。 */
export function bookUpload(Vue, model) {
    // 文件字段来自 StudioModels，上传上限来自 EbookImport.LIMITS。这里只做即时提醒，提交后 Java 还会检查文件内容。
    const field = model.fieldsets.flatMap(group => group.fields).find(f => f.name === 'file');
    const bookIssue = Vue.ref('');
    const bookBusy = Vue.ref(false);
    const bookSelected = Vue.ref('');
    function selectBook(event) {
        const file = event.target.files?.[0];
        bookIssue.value = '';
        bookSelected.value = '';
        if (!file) return;
        const extension = file.name.split('.').pop().toLowerCase();
        const max = Object.hasOwn(field.limits, extension) ? field.limits[extension] : 0;
        if (!max || !file.name.includes('.')) bookIssue.value = '请选择上面列出的电子书格式。';
        else if (file.size === 0) bookIssue.value = '文件为空，请重新选择。';
        else if (file.size > max * 1048576) bookIssue.value = extension.toUpperCase() + ' 文件最大 ' + max + ' MB。';
        else bookSelected.value = file.name + ' · ' + (file.size < 1048576
            ? Math.max(1, Math.ceil(file.size / 1024)) + ' KB' : (file.size / 1048576).toFixed(2) + ' MB');
    }
    // 通过检查时让浏览器按表单原有方式上传文件。重复提交或选错文件时才阻止请求。
    function sendBook(event) {
        if (bookIssue.value || bookBusy.value) {
            event.preventDefault();
            if (bookIssue.value) document.getElementById('id_file')?.focus();
            return;
        }
        const remove = event.target.elements.remove_ebook;
        if (remove?.checked && !window.confirm('移除这本书的电子书文件和所有阅读进度？书目及关联文章会保留。')) {
            event.preventDefault();
            return;
        }
        if (bookSelected.value) bookBusy.value = true;
    }
    Vue.onMounted(() => {
        window.addEventListener('pageshow', () => { bookBusy.value = false; });
    });
    return {bookBusy, bookIssue, bookSelected, selectBook, sendBook};
}
