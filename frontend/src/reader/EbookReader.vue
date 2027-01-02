<script setup lang="ts">
import './ebook.css';
// script setup 中的顶层变量和函数能直接在下方模板使用，不需要像 vue-model.js 里的普通 setup 那样手动返回。
import {computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch} from 'vue';
import {persist, stored} from '../progress';
import {progressKey} from './shelf';

type Position = {chapter: number, fraction: number, changed: number, total?: number}
type Entry = {ordinal: number, title: string}
type Book = {revision: string, format: string, pages: number, title: string, author: string, get_absolute_url: string}

const props = defineProps<{book: Book, chapters: Entry[], owner: string, initial: Position | null, csrf: string}>();
// 阅读页地址使用书目的 slug，实际请求文件使用 revision。更换文件后即使书名不变，章节地址也会变化。
const base = '/library/files/' + encodeURIComponent(props.book.revision) + '/';
const isPdf = props.book.format === 'pdf';
const isKindle = ['mobi','azw3'].includes(props.book.format);
const unit = isPdf ? '页' : '节';
// 同一书目更换文件后 revision 会变化，旧进度只属于原文件和原读者。
const key = progressKey(props.owner, props.book.revision);
const local = typeof window === 'undefined' ? {} : stored(key, {});
// 按最后阅读时间选起点。读者可能翻回了前面的章节，所以不能直接取最大的章号。
const start: Position = local.changed > (props.initial?.changed || 0) ? local : props.initial || {chapter: 1, fraction: 0, changed: 0};
const directory = shallowRef(props.chapters);
const count = computed(() => isPdf ? props.book.pages : directory.value.length);
const number = ref(1);
const jump = ref(1);
const fraction = ref(0);
const loading = ref(true);
const error = ref('');
const saveMessage = ref('');
const section = shallowRef({body: '', html: false});
const screen = ref<HTMLElement>();
const content = ref<HTMLElement>();
const paper = ref<HTMLElement>();
const panel = ref<HTMLDialogElement>();
const mode = ref('目录');
const filter = ref('');
const zoom = ref(1);
const prefs = ref({font: 19, width: 700, line: 2, tone: '跟随', serif: true});
const tones = ['跟随','米纸','护眼','夜读'];
const style = computed(() => ({
    '--book-font': prefs.value.font + 'px', '--book-line': prefs.value.line,
    '--book-width': prefs.value.width + 'px', '--book-face': prefs.value.serif ? 'var(--serif)' : 'var(--sans)'
}));
const matches = computed(() => directory.value.filter(item =>
    item.title.toLocaleLowerCase().includes(filter.value.trim().toLocaleLowerCase())));
const heading = computed(() => isPdf ? '第 ' + number.value + ' 页' : directory.value[number.value - 1]?.title);
const percent = computed(() => count.value ? Math.min(100, Math.round(
    (number.value - 1 + (isPdf ? 1 : fraction.value / 10000)) * 100 / count.value)) : 0);
let pdf: Awaited<ReturnType<typeof import('./pdf.js').openPdf>> | null = null;
let kindle: Awaited<ReturnType<typeof import('./kindle.js').openKindle>> | null = null;
let active: AbortController | null = null;
let turn = 0;
let lastSaved = 0;
let saveTimer: ReturnType<typeof setTimeout>;
let resizeTimer: ReturnType<typeof setTimeout>;
let stopped = false;
let restoring = false;
let latest: Position | undefined;
const frame = () => new Promise<void>(done => requestAnimationFrame(() => done()));

/** 合并连续滚动产生的保存请求。旧请求的回执不能覆盖更新的位置。 */
async function sync() {
    clearTimeout(saveTimer);
    const data = latest;
    if (!data || props.owner === '0' || lastSaved >= data.changed) return;
    try {
        const res = await fetch('/account/ebook-progress/', {
            method: 'POST', headers: {'X-CSRFToken': props.csrf}, keepalive: true, redirect: 'error',
            body: new URLSearchParams({owner: props.owner, revision: props.book.revision,
                chapter: String(data.chapter), fraction: String(data.fraction), changed: String(data.changed)})
        });
        // 本次保存还在路上时，读者可能又翻了页。旧请求的确认不能标记新位置已同步。
        if (latest !== data) return;
        if (!res.ok) throw Error();
        lastSaved = data.changed;
        saveMessage.value = '';
    } catch {
        if (latest === data) saveMessage.value = '账号进度同步未完成';
    }
}

/** 记录节内滚动范围的万分比，恢复位置时忽略程序自动触发的滚动。 */
function record() {
    if (loading.value || error.value || restoring || !screen.value || stopped) return;
    const view = screen.value;
    // scrollHeight 是全部内容高度，clientHeight 是窗口能显示的部分，差值才是滚动条可移动的距离。
    const height = view.scrollHeight - view.clientHeight;
    fraction.value = height > 1 ? Math.min(10000, Math.max(0, Math.round(view.scrollTop / height * 10000))) : 0;
    latest = {chapter: number.value, fraction: fraction.value, total: count.value,
        changed: Math.max(Date.now(), (latest?.changed || 0) + 1)};
    if (!persist(key, latest) && props.owner === '0') saveMessage.value = '浏览器未允许保存进度';
    clearTimeout(saveTimer);
    if (props.owner !== '0') saveTimer = setTimeout(sync, 650);
}

async function restore(position: number) {
    const element = screen.value;
    if (!element) return;
    restoring = true;
    element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight) * position / 10000;
    await frame();
    restoring = false;
}

async function drawPdf() {
    if (!pdf || !screen.value || !paper.value) return;
    const width = Math.min(screen.value.clientWidth - 24, 1024);
    await pdf.draw(number.value, Math.max(200, width), zoom.value, paper.value);
}

/** 切换章节或 PDF 页时取消前一次加载，用请求序号过滤已返回的旧内容。 */
async function load(target: number, position = 0) {
    if (stopped || !Number.isInteger(target) || target < 1 || target > count.value) return;
    const request = ++turn;
    // 取消尚未结束的请求可以少做无用功。对于已经返回的结果，还要靠 turn 和 request 判断是否仍是当前页。
    active?.abort();
    active = new AbortController();
    pdf?.cancel();
    loading.value = true;
    error.value = '';
    number.value = jump.value = target;
    if (mode.value === '目录') panel.value?.close();
    try {
        if (isPdf) {
            await drawPdf();
        } else if (kindle) {
            const data = await kindle.chapter(target);
            if (turn !== request || stopped) return;
            section.value = data;
            directory.value = [...kindle.directory];
        } else {
            const res = await fetch(base + 'chapter/' + target + '/', {signal: active.signal});
            if (!res.ok) throw Error();
            const data = await res.json();
            if (turn !== request) return;
            section.value = data;
        }
        if (turn !== request || stopped) return;
        // Vue 更新状态后不会立刻重建页面节点。等 nextTick 结束再找插图，拿到的才是这一章的新元素。
        await nextTick();
        const images = Array.from(content.value?.querySelectorAll<HTMLImageElement>('img[data-illustration]') || []);
        for (const img of images) {
            if (/^\d+$/.test(img.dataset.illustration || '')) {
                img.loading = position > 0 ? 'eager' : 'lazy';
                img.src = base + 'image/' + img.dataset.illustration + '/';
            }
        }
        // 恢复 EPUB 位置前给插图留出解码时间，慢图最多阻塞 1.5 秒。
        if (position && images.length) {
            await Promise.race([Promise.allSettled(images.map(img => img.decode())), new Promise(r => setTimeout(r, 1500))]);
        }
        if (turn !== request || stopped) return;
        loading.value = false;
        await nextTick();
        screen.value!.scrollLeft = 0;
        await restore(position);
        if (turn === request) record();
    } catch {
        if (turn !== request || stopped) return;
        loading.value = false;
        error.value = '本' + unit + '加载失败，请重试。若文件已更换，请从书架重新打开。';
    }
}

// 初次打开先按格式准备解析器和目录，后面切换章节则共用 load，不需要每次翻页都重新打开文件。
async function init() {
    error.value = '';
    loading.value = true;
    try {
        // PDF 和 Kindle 首次打开时才加载对应解析器。已由服务器拆章的书会直接进入 load，按章节取正文。
        if (isPdf && !pdf) {
            const {openPdf} = await import('./pdf.js');
            pdf = await openPdf(base + 'source/');
            if (stopped) return pdf.destroy();
            pdf.outline().then(entries => { directory.value = entries; }).catch(() => {});
        }
        if (isKindle && !kindle) {
            active = new AbortController();
            const {openKindle} = await import('./kindle.js');
            kindle = await openKindle(base + 'source/', active.signal);
            if (stopped) return kindle.destroy();
            directory.value = kindle.directory;
        }
        const ordinal = Number.isInteger(start.chapter) && start.chapter <= count.value && start.chapter > 0
            ? start.chapter : 1;
        if (!count.value) throw Error();
        await load(ordinal, Math.min(10000, Math.max(0, Number(start.fraction) || 0)));
    } catch {
        loading.value = false;
        error.value = '未能打开这本书，请检查网络，或联系站长确认文件完整且未加密。';
    }
}

async function openPanel(name: string) {
    mode.value = name;
    filter.value = '';
    jump.value = number.value;
    await nextTick();
    panel.value?.showModal();
    panel.value?.querySelector('[aria-current="true"]')?.scrollIntoView({block:'center'});
}
function go() {
    if (Number.isInteger(jump.value) && jump.value >= 1 && jump.value <= count.value) load(jump.value);
}
function keyboard(event: KeyboardEvent) {
    if (panel.value?.open || event.ctrlKey || event.altKey || event.metaKey || event.defaultPrevented) return;
    if (['ArrowLeft','ArrowRight'].includes(event.key) && !loading.value) {
        event.preventDefault();
        load(number.value + (event.key === 'ArrowLeft' ? -1 : 1));
    }
}
function resize() {
    if (error.value || stopped) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
        if (loading.value || error.value || stopped) return;
        if (isPdf && pdf) load(number.value, fraction.value);
        else restore(fraction.value);
    }, 150);
}
function visibility() {
    if (document.hidden) sync();
}
// 改字号或行距会让文字重新换行。先记住相对进度，布局更新后再按新高度恢复位置。
watch(prefs, async value => {
    persist('alexb.ebook.layout', value);
    const position = fraction.value;
    await nextTick();
    if (!loading.value && !isPdf) await restore(position);
}, {deep: true});
watch(zoom, resize);
onMounted(() => {
    const saved = stored('alexb.ebook.layout', {});
    if ([saved.font, saved.line, saved.width].every(Number.isFinite)
        && saved.font >= 14 && saved.font <= 32 && saved.line >= 1.4 && saved.line <= 2.6
        && saved.width >= 520 && saved.width <= 1000 && tones.includes(saved.tone)) prefs.value = saved;
    window.addEventListener('keydown', keyboard);
    window.addEventListener('pagehide', sync);
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', visibility);
    init();
});
// 离开阅读器时，窗口仍可能继续发出缩放或键盘事件。这里撤销监听并释放当前书占用的资源。
onBeforeUnmount(() => {
    stopped = true;
    turn++;
    active?.abort();
    clearTimeout(resizeTimer);
    sync();
    pdf?.destroy();
    kindle?.destroy();
    window.removeEventListener('keydown', keyboard);
    window.removeEventListener('pagehide', sync);
    window.removeEventListener('resize', resize);
    document.removeEventListener('visibilitychange', visibility);
});
</script>

<template>
  <section class="ebook-reader" :data-tone="prefs.tone" :style="style" aria-label="在线阅读">
    <header class="ebook-bar">
      <a class="reader-back" href="/library/" aria-label="返回书架"><nav-icon name="ArrowLeft"/><span>书架</span></a>
      <h1><a :href="book.get_absolute_url" :title="book.title">{{ book.title }}</a></h1>
      <div class="reader-tools">
        <button type="button" aria-label="打开目录" @click="openPanel('目录')"><nav-icon name="ListTree"/><span>目录</span></button>
        <button type="button" aria-label="阅读设置" @click="openPanel('阅读设置')"><nav-icon name="SlidersHorizontal"/><span>设置</span></button>
      </div>
    </header>
    <div class="ebook-scroll" ref="screen" tabindex="0" :aria-busy="loading" @scroll.passive="record">
      <div class="ebook-loading" v-if="loading" role="status">正在打开{{ isPdf?'页面':'正文' }}…</div>
      <div class="ebook-error" v-if="error" role="alert">
        <p>{{ error }}</p>
        <button type="button" @click="isPdf && !pdf || isKindle && !kindle ? init() : load(number, fraction)">重试</button>
        <a href="/library/">返回书架</a>
      </div>
      <!-- PDF 需要实际的绘图容器，所以用 ref 交给脚本。文本章节则由下面的模板按 HTML 或纯文本两种方式展示。 -->
      <div v-if="isPdf" class="ebook-pdf" ref="paper" :class="{invisible:loading || error}"></div>
      <article v-else ref="content" class="ebook-page" :class="{invisible:loading || error}">
        <div class="ebook-running"><span>{{ book.author || book.format.toUpperCase() }}</span><span>第 {{ number }} 节</span></div>
        <div v-if="section.html" class="ebook-body" v-html="section.body"></div>
        <div v-else class="ebook-body ebook-plain"><template v-if="heading && section.body.trimStart().startsWith(heading)"><h2>{{ heading }}</h2>{{ section.body.trimStart().slice(heading.length).trimStart() }}</template><template v-else>{{ section.body }}</template></div>
        <div class="ebook-end" v-if="!loading && !error">{{ number===count ? '全书完' : '本节完' }}</div>
      </article>
    </div>
    <footer class="ebook-controls">
      <div class="ebook-meter" role="progressbar" :aria-valuenow="percent" aria-valuemin="0" aria-valuemax="100" aria-label="阅读进度">
        <span :style="{width:percent+'%'}"></span>
      </div>
      <button type="button" :disabled="number===1 || loading" @click="load(number-1)"><nav-icon name="ChevronLeft"/>上一{{ unit }}</button>
      <button class="ebook-index" type="button" aria-label="跳转到指定位置" @click="openPanel('目录')">
        <span>{{ number }} / {{ count || '—' }} {{ unit }}</span>
        <small>{{ saveMessage || (percent+'%') }}</small>
      </button>
      <button type="button" :disabled="number>=count || loading" @click="load(number+1)">下一{{ unit }}<nav-icon name="ChevronRight"/></button>
    </footer>
    <dialog ref="panel" class="ebook-panel" aria-labelledby="ebook-panel-title" @click.self="panel?.close()">
      <div>
        <header><h2 id="ebook-panel-title">{{ mode }}</h2><button type="button" aria-label="关闭" @click="panel?.close()"><nav-icon name="X"/></button></header>
        <template v-if="mode==='目录'">
          <form @submit.prevent="go" class="ebook-jump">
            <label>第 <input v-model.number="jump" type="number" min="1" :max="count" step="1" required> / {{ count }} {{ unit }}</label>
            <button type="submit">跳转</button>
          </form>
          <input v-if="directory.length>10" type="search" v-model="filter" aria-label="查找目录" placeholder="查找章节">
          <nav v-if="directory.length" aria-label="章节列表">
            <button type="button" v-for="(entry,i) in matches" :key="i+'-'+entry.ordinal" :aria-current="entry.ordinal===number"
                    @click="load(entry.ordinal)"><span>{{ entry.ordinal }}</span>{{ entry.title }}</button>
            <p v-if="!matches.length">未找到匹配的章节。</p>
          </nav>
          <p v-else-if="isPdf">这份 PDF 没有章节书签，可输入页码跳转。</p>
        </template>
        <template v-else>
          <div class="ebook-prefs">
            <label v-if="isPdf">缩放 <input type="range" min=".6" max="2.5" step=".1" v-model.number="zoom"> {{ Math.round(zoom*100) }}%</label>
            <template v-else>
              <label>字号 <input type="range" min="14" max="32" v-model.number="prefs.font"> {{ prefs.font }}</label>
              <label>行距 <input type="range" min="1.4" max="2.6" step=".1" v-model.number="prefs.line"> {{ prefs.line.toFixed(1) }}</label>
              <label>栏宽 <input type="range" min="520" max="1000" step="20" v-model.number="prefs.width"> {{ prefs.width }}</label>
              <div class="paper-options">
                <button type="button" :aria-pressed="prefs.serif" @click="prefs.serif=true">宋体</button>
                <button type="button" :aria-pressed="!prefs.serif" @click="prefs.serif=false">黑体</button>
              </div>
            </template>
            <div class="paper-options">
              <button type="button" v-for="tone in tones" :key="tone" :aria-pressed="prefs.tone===tone" @click="prefs.tone=tone">{{ tone }}</button>
            </div>
            <p>{{ owner==='0'?'本机自动保存阅读位置。':'阅读位置随账号同步。' }}可用左右方向键翻{{ unit }}。</p>
          </div>
        </template>
      </div>
    </dialog>
  </section>
</template>
