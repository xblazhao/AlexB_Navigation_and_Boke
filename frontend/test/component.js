import * as Vue from 'vue';
import {createMemoryHistory} from 'vue-router';
import {createBlogApp} from '../src/vue-model.js';
import {renderToString} from 'vue/server-renderer';

/** 仅供 JUnit 的 HTML 断言使用，执行与浏览器相同的已编译页面组件。 */
export async function snapshot(model, path) {
    // 测试没有浏览器地址栏，用内存路由模拟访问路径。先完成跳转，再把 Vue 组件渲染为可供断言的 HTML 字符串。
    const {app,router} = createBlogApp(Vue, model, createMemoryHistory());
    await router.push(path);
    await router.isReady();
    return renderToString(app);
}
