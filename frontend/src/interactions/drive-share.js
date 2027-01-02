/** 后台网盘列表和详情页共用的分享操作，地址及有效期由服务器决定。 */
export function driveShare(Vue) {
    return Vue.defineComponent({
        props: {
            /** 服务器只为有效分享返回完整 URL，其他情况返回状态文字。 */
            value: { type: String, required: true }
        },
        setup(props) {
            // 每个文件独立反馈，避免批量生成时误认已复制其他行。
            const copied = Vue.ref(false);
            // 从最近一次成功复制起计时，1.5 秒后恢复按钮文字。
            let reset;
            /** 局域网 HTTP 页面可能不支持剪贴板 API，此时保留手动复制途径。 */
            async function copyLink() {
                try {
                    // 剪贴板操作是异步的，只有等待写入成功后才显示已复制。浏览器不允许写入时会进入异常处理。
                    await navigator.clipboard.writeText(props.value);
                    copied.value = true;
                    window.clearTimeout(reset);
                    reset = window.setTimeout(() => { copied.value = false; }, 1500);
                }
                catch {
                    window.prompt('请复制此分享外链', props.value);
                }
            }
            // 离开列表时不再更新已经卸载的按钮。
            Vue.onBeforeUnmount(() => window.clearTimeout(reset));
            // 直接渲染文本节点，未分享和已过期的文件没有可点击的下载入口。
            return () => /^https?:\/\//i.test(props.value) ? Vue.h('div', { class: 'drive-share' }, [
                Vue.h('a', { href: props.value, rel: 'noreferrer' }, props.value),
                Vue.h('button', { type: 'button', class: 'button', 'aria-live': 'polite', onClick: copyLink }, copied.value ? '已复制' : '复制外链')
            ]) : props.value;
        }
    });
}
