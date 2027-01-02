/** 直达页可使用同源代理预取的 JSON，避免重复登记浏览量或消费一次性消息。 */
export async function loadPage(route, signal) {
    // 地址中的 # 只用于定位页内元素。保留问号后的搜索和页码参数，服务器才能返回对应的一页。
    const result = await fetch('/api' + route.split('#')[0], {
        signal, credentials: 'same-origin', headers: {Accept: 'application/json'}
    });
    // fetch 收到响应不代表拿到了页面模型。比如登录跳转后的 HTML 不能当成 JSON，调用方会处理这个失败。
    if (result.redirected || !result.headers.has('X-Blog-View')) {
        throw new Error('无法加载页面数据');
    }
    return result.json();
}
