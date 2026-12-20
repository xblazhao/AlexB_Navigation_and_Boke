/** 首页交互入口。协调布局、背景、搜索、快捷导航和阅读模块的显示状态。 */
import type * as Runtime from 'vue';
import type {PageModel} from './vue-model';
import {stored,persist,readingKey,type ArticleRecord} from './progress';
import {accountForm} from './account';
import {shortcuts} from './shortcuts';
import {utilities} from './portal-tools';
import {moduleNames} from './home-model';

/** 图片元数据来自仓库摄影目录或管理员指定的媒体。 */
interface Scene {id:string;label:string;src:string;url:string;credit:string}
interface Engine {key:string;label:string}
// 首屏与预解码共用同一组候选图，避免小屏同时下载原图。
const inkSources='/static/blog/yunqi/lake-960.webp 960w, /static/blog/yunqi/lake-1600.webp 1600w, /static/blog/yunqi/lake.webp 3000w';
const layoutScenes:Record<string,string>={A:'alps',B:'yunqi',C:'rotterdam-blue'};
/** 采样饱和区域以获得自定义壁纸主色，灰色图片保留默认蓝灰色。 */
function tint(image:HTMLImageElement) {
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=32;
  const ctx=canvas.getContext('2d')!;
  ctx.drawImage(image,0,0,32,32);
  const data=ctx.getImageData(0,0,32,32).data;
  const bins=Array<number>(36).fill(0);
  for(let i=0;i<data.length;i+=4) {
    const [r,g,b,a]=data.subarray(i,i+4);
    const hi=Math.max(r,g,b), spread=hi-Math.min(r,g,b);
    if(spread<12||a<128) continue;
    const sector=hi===r?(g-b)/spread:hi===g?2+(b-r)/spread:4+(r-g)/spread;
    bins[Math.floor(((sector+6)%6)*6)]+=spread;
  }
  return Math.max(...bins)?bins.indexOf(Math.max(...bins))*10+5:203;
}

/** 仅在水合后加载设备偏好和时间，SSR 不依赖访问者的时区和本机数据。 */
export function portal(Vue:typeof Runtime,model:PageModel) {
  const {computed,ref,onMounted,watch,nextTick}=Vue;
  const key='alexb.portal.'+(model.navigationAccount?.owner||'guest')+'.';
  const auth=accountForm(Vue,model);
  const dock=shortcuts(Vue,model,key);
  const tools=utilities(Vue,key);
  const layout=ref(String(model.layout));
  const focus=ref(false);
  const panel=ref('');
  const dialog=ref<HTMLDialogElement>();
  const time=ref('--:--');
  const day=ref('');
  const lunar=ref('');
  const showLunar=ref(false);
  const showClock=ref(false);
  const read=ref<ArticleRecord[]>([]);
  const resume=computed(()=>read.value[0]);
  const engines=model.web_search_engines as Engine[];
  const engine=ref(String(model.web_search_default));
  const query=ref('');
  const history=ref<string[]>([]);
  /** 候选栏条目：百度实时联想，或与本机搜索历史匹配的关键词。 */
  type Hint={text:string;history:boolean};
  const live=ref<string[]>([]);
  const hintsOpen=ref(false);
  const activeHint=ref(-1);
  let hintTimer:number|undefined;
  let hintBlur:number|undefined;
  let hintTurn=0;
  let requested='';
  const filter=ref('');
  type Entry = {kind:string;title:string;get_absolute_url:string};
  const posts=computed(()=>[model.featured as Entry,...model.more_pinned as Entry[],...model.latest as Entry[]]
    .filter(post=>post && (!filter.value||filter.value===post.kind)));
  const scenes=[...model.scenes as Scene[]];
  if(model.wallpaper)scenes.unshift({id:'custom',label:'自定义壁纸',src:String(model.wallpaper),url:'',credit:''});
  function defaultScene() {
    return scenes.find(x=>x.id===(model.wallpaper?'custom':layoutScenes[layout.value])) || scenes[0];
  }
  const scene=ref(defaultScene());
  const inkScene=computed(()=>layout.value==='B' && scene.value.id==='yunqi');
  const rotation=ref(String(model.rotation));
  const mood=ref('system');
  const start=ref(19);
  const end=ref(7);
  const switching=ref(false);
  const sceneError=ref('');
  const iconCount=computed(()=>layout.value==='C'?6:7);
  const visible=computed(()=>dock.filtered.value.slice(0,iconCount.value));
  
  /** 内容模块按后台顺序展示，空模块回退到功能入口。 */
  const modules=computed(()=>(model.modules as string[]).filter(k=>{
    if(k==='systems')return (model.system_links as unknown[]).length>0;
    if(k==='recent')return read.value.length || dock.recentLinks.value.length;
    if(k==='review')return model.review;
    return true;
  }));
  /** 新标签页优先使用用户上次选择的合法搜索引擎。 */
  function remember() {
    const value=query.value.trim();
    if(!value)return;
    history.value=[value,...history.value.filter(q=>q!==value)].slice(0,12);
    persist(key+'history',history.value);
  }
  function clearHistory() {history.value=[];persist(key+'history',[]);}
  /** 百度联想在前，其余位置留给匹配当前输入的本机搜索历史。 */
  const hints=computed<Hint[]>(()=>{
    const typed=query.value.trim().toLowerCase();
    const fresh=engine.value==='baidu'?live.value:[];
    const seen=new Set(fresh.map(text=>text.toLowerCase()));
    const remembered=history.value.filter(text=>!seen.has(text.toLowerCase())&&(!typed||text.toLowerCase().includes(typed)))
      .slice(0,fresh.length?3:12);
    return [...fresh.map(text=>({text,history:false})),...remembered.map(text=>({text,history:true}))];
  });
  /** 停止输入片刻后向站点请求联想词；输入已经变化时丢弃迟到的响应。 */
  function requestHints() {
    window.clearTimeout(hintTimer);
    const text=query.value.trim();
    const current=engine.value+'|'+text;
    if(!text){requested='';live.value=[];activeHint.value=-1;return;}
    if(current===requested)return;
    requested=current;
    live.value=[];
    activeHint.value=-1;
    if(engine.value!=='baidu')return;
    const turn=++hintTurn;
    hintTimer=window.setTimeout(async()=>{
      try {
        const response=await fetch('/web-search/suggest/?engine=baidu&q='+encodeURIComponent(text),{cache:'no-store',signal:AbortSignal.timeout(4000)});
        if(!response.ok)return;
        const data=await response.json();
        if(turn!==hintTurn||requested!==current)return;
        live.value=(Array.isArray(data.items)?data.items:[]).filter((item:unknown)=>typeof item==='string'&&item.trim()).slice(0,8);
      } catch { /* 联想词只用于辅助输入，网络异常时仍显示本机搜索历史。 */ }
    },180);
  }
  function openHints() {window.clearTimeout(hintBlur);hintsOpen.value=true;requestHints();}
  /** 稍后再收起候选栏，等待候选条目上的点击完成。 */
  function leaveHints() {hintBlur=window.setTimeout(()=>{hintsOpen.value=false;activeHint.value=-1;},150);}
  /** 选中候选后立即按该关键词搜索，并像手动提交一样写入搜索历史。 */
  function chooseHint(index:number) {
    const item=hints.value[index];
    if(!item)return;
    query.value=item.text;
    hintsOpen.value=false;
    activeHint.value=-1;
    const input=document.getElementById('web-search-query') as HTMLInputElement|null;
    if(input)input.value=item.text;
    input?.form?.requestSubmit();
  }
  /** 方向键在候选间移动，Esc 先收起候选栏，回车选中高亮的候选。 */
  function searchKey(e:KeyboardEvent) {
    if(e.isComposing)return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp') {
      if(!hints.value.length)return;
      e.preventDefault();
      const step=e.key==='ArrowDown'?1:-1;
      activeHint.value=(activeHint.value+step+hints.value.length)%hints.value.length;
      nextTick(()=>document.getElementById('search-hint-'+activeHint.value)?.scrollIntoView({block:'nearest'}));
    } else if(e.key==='Escape'&&hintsOpen.value) {
      e.preventDefault();e.stopPropagation();hintsOpen.value=false;activeHint.value=-1;
    } else if(e.key==='Enter'&&hintsOpen.value&&hints.value[activeHint.value]) {
      e.preventDefault();chooseHint(activeHint.value);
    }
  }
  function toggleFocus() {
    focus.value=!focus.value;
    document.body.classList.toggle('focused',focus.value);
    scrollTo(0,0);
    nextTick(()=>document.querySelector<HTMLElement>(focus.value?'#web-search-query, .portal-more':'[data-home-tools]')?.focus());
  }
  function siteSearch() {
    if(!engines.some(e=>e.key==='site'))return openPanel('站内搜索');
    engine.value='site';
    document.getElementById('web-search-query')?.focus();
  }
  function focusFromTools() {
    dialog.value?.close();
    toggleFocus();
  }
  /** 打开原生工具对话框，关闭后将焦点交回原入口。 */
  function openPanel(name:string) {
    panel.value=name;
    auth.resetAccountForm();
    dock.feedback.value='';
    if(name==='导航'||name==='工具')dock.edit();
    if(name==='外观')mood.value=document.documentElement.dataset.mode||'system';
    nextTick(()=>{
      const box=dialog.value;
      if(!box)return;
      if(!box.open)box.showModal();
      box.scrollTop=0;
      box.querySelector<HTMLInputElement>('[name=username]')?.focus();
    });
  }
  /** 以本地日期轮换，跨午夜更新时钟。 */
  function tick() {
    const now=new Date();
    time.value=now.toTimeString().slice(0,5);
    const next=now.toLocaleDateString('zh-CN',{month:'long',day:'numeric',weekday:'long'}).replace('星期',' · 星期');
    if(day.value===next)return;
    const midnight=!!day.value;
    day.value=next;
    // 国际化接口负责闰月和跨年换算，日序按中文农历习惯显示。
    const parts=new Intl.DateTimeFormat('zh-CN-u-ca-chinese',{month:'long',day:'numeric'}).formatToParts(now);
    const lunarDay=Number(parts.find(p=>p.type==='day')?.value);
    const tens=['初','十','廿'];
    const suffix=lunarDay%10===0?['','初十','二十','三十'][lunarDay/10]:tens[Math.floor(lunarDay/10)]+'一二三四五六七八九'[lunarDay%10-1];
    lunar.value=(parts.find(p=>p.type==='month')?.value||'')+suffix;
    if(midnight&&rotation.value==='daily')chooseBackground();
  }
  /** 先解码再更新色板。图片损坏时顺序尝试其他照片。 */
  async function background(index:number,manual=true) {
    if(switching.value || !scenes.length)return;
    switching.value=true;
    sceneError.value='';
    try {
      for(let offset=0;offset<scenes.length;offset++) {
        const item=scenes[(index+offset)%scenes.length];
        const image=new Image();
        if(item.id==='yunqi')image.srcset=inkSources;
        image.src=item.src;
        try {await image.decode();} catch {continue;}
        scene.value=item;
        const root=document.documentElement;
        root.dataset.scene=item.id;
        if(item.id==='custom') {
          const hue=String(tint(image));
          root.style.setProperty('--scene-hue',hue);
          localStorage.setItem('alexb.hue',hue);
        } else root.style.removeProperty('--scene-hue');
        if(manual) localStorage.setItem('alexb-home-scene',item.id);
        return;
      }
      sceneError.value='背景加载失败';
    } catch {sceneError.value='本机无法保存背景';}
    finally {switching.value=false;}
  }
  function nextScene() {void background((scenes.findIndex(x=>x.id===scene.value.id)+1)%scenes.length);}
  function chooseBackground() {
    const now=new Date();
    const dayIndex=Math.floor(Date.UTC(now.getFullYear(),now.getMonth(),now.getDate())/86400000);
    let index=scenes.indexOf(defaultScene());
    try {
      const saved=scenes.findIndex(x=>x.id===localStorage.getItem('alexb-home-scene'));
      if(saved>=0)index=saved;
    } catch {}
    if(rotation.value==='daily') index=dayIndex%scenes.length;
    if(rotation.value==='visit') index=(index+1+Math.floor(Math.random()*(scenes.length-1)))%scenes.length;
    void background(index,rotation.value==='visit');
  }
  function switchLayout(value:string) {
    layout.value=value;
    document.body.classList.remove('layout-A','layout-B','layout-C');
    document.body.classList.add('layout-'+value);
    localStorage.setItem(key+'layout',value);
    // 明确选中「云起山水」时，即使站点设置了自定义壁纸，也能固定使用水墨图。
    if(value==='B') {
      localStorage.setItem('alexb-home-scene','yunqi');
      if(rotation.value!=='manual') {
        rotation.value='manual';
        return; // 轮换方式的监听器会刷新图片。
      }
    } else localStorage.removeItem('alexb-home-scene');
    chooseBackground();
  }
  function changeTheme() {
    if(!Number.isInteger(start.value)||!Number.isInteger(end.value)||start.value===end.value||start.value<0||start.value>23||end.value<0||end.value>23) {
      dock.feedback.value='起止小时应为不同的 0 至 23 整数。';return;
    }
    localStorage.setItem('baiyu-theme',mood.value);
    localStorage.setItem('alexb.nightStart',String(start.value));
    localStorage.setItem('alexb.nightEnd',String(end.value));
    window.dispatchEvent(new Event('alex-theme'));
    dock.feedback.value='外观已保存。';
  }
  function resetAppearance() {
    for(const k of [key+'layout',key+'rotation',key+'clock',key+'lunar','alexb-home-scene','baiyu-theme'])localStorage.removeItem(k);
    location.reload();
  }
  function loadReader() {
    const suffix=window.alexProgress?.suffix||'';
    read.value=stored<ArticleRecord[]>(readingKey+suffix,[]).filter(item=>item.readAt&&/^\/post\/[^/?#\\]+\/$/.test(item.path))
      .sort((a,b)=>Number(b.readAt)-Number(a.readAt));
  }
  onMounted(()=>{
    tick();
    setInterval(tick,1000);
    loadReader();
    window.addEventListener('storage',loadReader);
    window.addEventListener('pageshow',loadReader);
    history.value=stored(key+'history',[]);
    showLunar.value=stored(key+'lunar',false);
    showClock.value=stored(key+'clock',showLunar.value);
    try {
      const pref=localStorage.getItem(key+'engine');
      if(pref&&engines.some(x=>x.key===pref))engine.value=pref;
      const saved=localStorage.getItem(key+'layout')||'';
      if(['A','B','C'].includes(saved)) {
        layout.value=saved;
        document.body.classList.remove('layout-A','layout-B','layout-C');
        document.body.classList.add('layout-'+saved);
      }
      rotation.value=localStorage.getItem(key+'rotation')||String(model.rotation);
      start.value=Number(localStorage.getItem('alexb.nightStart')??19);
      end.value=Number(localStorage.getItem('alexb.nightEnd')??7);
    } catch {}
    chooseBackground();
    watch(engine,value=>localStorage.setItem(key+'engine',value));
    watch(rotation,value=>{localStorage.setItem(key+'rotation',value);chooseBackground();});
    watch(showLunar,value=>persist(key+'lunar',value));
    watch(showClock,value=>persist(key+'clock',value));
    document.addEventListener('keydown',e=>{
      if(dialog.value?.open||e.isComposing)return;
      if(e.key==='Escape'&&focus.value){toggleFocus();return;}
      if(e.target instanceof HTMLElement && e.target.closest('input,textarea,select,[contenteditable]'))return;
      if(e.key==='/'&&!e.ctrlKey&&!e.metaKey){e.preventDefault();document.getElementById('web-search-query')?.focus();}
      if(e.altKey&&/^[1-9]$/.test(e.key)){
        const link=document.querySelectorAll<HTMLAnchorElement>('.quick-app a')[Number(e.key)-1];
        if(link){e.preventDefault();link.click();}
      }
    });
    window.addEventListener('portal-tools',()=>openPanel('工具'));
    window.addEventListener('portal-account',()=>openPanel(model.navigationAccount?'我的账号':'登录'));
    const entry = new URL(window.location.href);
    if (entry.searchParams.get('account') === 'login') {
      entry.searchParams.delete('account');
      window.history.replaceState(window.history.state, '', entry);
      openPanel(model.navigationAccount ? '我的账号' : '登录');
    }
  });
  return {...auth,...dock,...tools,layout,inkScene,inkSources,focus,toggleFocus,focusFromTools,panel,dialog,openPanel,time,day,lunar,showLunar,showClock,read,resume,
    engine,query,history,remember,siteSearch,clearHistory,hints,hintsOpen,activeHint,openHints,leaveHints,chooseHint,searchKey,filter,posts,scene,scenes,rotation,switching,
    sceneError,background,nextScene,visible,modules,moduleNames,switchLayout,mood,start,end,changeTheme,resetAppearance};
}
