/** 后台首页设置表单，维护模块、链接和专栏排序。 */
import { blankLink, download, moduleNames, move } from '../home-model';
/** 后台保留原表单提交协议。导入只填充待保存项，权限和合法性由 Java 再校验。 */
export function adminTools(Vue, model) {
    const { ref, computed } = Vue;
    const profile = ref(model.profile);
    const links = ref(model.links);
    const searchMode = ref(String(model.search_mode));
    const defaultEngine = ref(String(model.default_engine));
    const feedback = ref('');
    const dragged = ref(-1);
    // 可添加的模块来自全部模块减去已启用项。computed 会跟随 profile 变化，不需要再维护第二份可编辑列表。
    const hiddenModules = computed(() => model.module_keys.filter(key => !profile.value.modules.includes(key)));
    const profileText = computed(() => JSON.stringify(profile.value));
    /** 将布局和导航设置保存到本机。 */
    function exportAdmin() {
        download('AlexB-site.json', JSON.stringify({ version: 1, links: links.value, profile: profile.value,
            searchMode: searchMode.value, defaultEngine: defaultEngine.value }, null, 2));
    }
    /** 只接受本站导出的数据形状，禁止向模板插入导入的 HTML。 */
    async function importAdmin(event) {
        const input = event.target;
        const file = input.files?.[0];
        if (!file)
            return;
        try {
            // JSON.parse 只负责把文本变成对象。字段类型、链接地址和数量是否符合首页规则，还要逐项验证。
            const data = JSON.parse(await file.text());
            const options = data.profile;
            const modes = {
                all: ['baidu', 'google', 'bing', 'github', 'site'], both: ['google', 'baidu'],
                google: ['google'], baidu: ['baidu'], off: []
            };
            const engines = ['baidu', 'google', 'bing', 'github', 'site'];
            const allowedModules = model.module_keys;
            const validUrl = (value) => {
                try {
                    const url = new URL(value);
                    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
                }
                catch {
                    return false;
                }
            };
            if (data.version !== 1 || !Array.isArray(data.links) || data.links.length > Number(model.max_links)
                || !options || !Array.isArray(options.series) || options.series.length > 100
                || !Array.isArray(options.modules) || !['A', 'B', 'C'].includes(options.layout)
                || !['manual', 'daily', 'visit'].includes(options.rotation)
                || options.modules.some((key) => !allowedModules.includes(key))
                || new Set(options.modules).size !== options.modules.length
                || !Object.hasOwn(modes, data.searchMode) || !engines.includes(data.defaultEngine)
                || modes[data.searchMode].length > 0 && !modes[data.searchMode].includes(data.defaultEngine)
                || options.series.some((s) => !s || typeof s.name !== 'string' || !s.name.trim()
                    || s.name.length > 60 || !Array.isArray(s.posts) || s.posts.length > 500
                    || s.posts.some((id) => !Number.isSafeInteger(id) || id <= 0)
                    || new Set(s.posts).size !== s.posts.length
                    || s.slug !== undefined && (typeof s.slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s.slug) || s.slug.length > 64)
                    || s.intro !== undefined && (typeof s.intro !== 'string' || s.intro.length > 1000)))
                throw Error();
            const seen = new Set();
            for (const row of data.links) {
                if (!row || typeof row.label !== 'string' || row.label.length > 40 || typeof row.url !== 'string'
                    || row.url.length > Number(model.max_url) || typeof row.group !== 'string' || row.group.length > 24
                    || typeof row.members !== 'boolean' || typeof row.health !== 'string'
                    || (row.label.trim() === '') !== (row.url === '')
                    || (row.url !== '' && !validUrl(row.url)) || (row.health !== '' && !validUrl(row.health)))
                    throw Error();
                if (row.url) {
                    const normalized = new URL(row.url).href;
                    if (seen.has(normalized))
                        throw Error();
                    seen.add(normalized);
                }
            }
            // 完整验证通过后再替换响应式表单，失败时保留现有编辑内容。
            profile.value = { layout: options.layout, rotation: options.rotation,
                modules: [...options.modules], series: options.series.map(({ name, posts, slug, intro }) => ({ name, posts: [...posts], slug, intro })) };
            links.value = data.links.map(({ label, url, group, members, health }) => ({ label, url, group, members, health }));
            searchMode.value = data.searchMode;
            defaultEngine.value = data.defaultEngine;
            feedback.value = '已载入备份，请核对导航与专栏后保存。';
        }
        catch {
            feedback.value = '无法读取此站点配置备份。';
        }
        input.value = '';
    }
    /** 按所选文章追加章节，同一专栏不重复添加。 */
    // 选择框的 change 事件携带所选文章，series 表示目标专栏。修改的是当前专栏的文章顺序，不是文章本身。
    function chapter(event, series) {
        const select = event.target;
        const id = Number(select.value);
        if (id && !series.posts.includes(id))
            series.posts.push(id);
        select.value = '';
    }
    return { profile, links, searchMode, defaultEngine, feedback, dragged, hiddenModules, profileText,
        exportAdmin, importAdmin, chapter, move, blankLink, moduleNames,
        postTitle: (id) => model.post_options.find(p => p.id === id)?.title || '未公开章节 #' + id };
}
