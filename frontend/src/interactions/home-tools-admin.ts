/** 首页工具管理表单。编辑公共导航、搜索选项、模块排序和文章专栏。 */
import type * as Runtime from 'vue';
import type {PageModel} from '../vue-model';

import {blankLink, download, moduleNames, move, type Shortcut} from '../home-model';

/** 系列章节保留主键，文章改标题后自动更新。 */
interface Series {name:string;posts:number[];slug?:string;intro?:string}
interface Profile {layout:string;rotation:string;modules:string[];series:Series[]}

/** 后台保留原表单提交协议。导入只填充待保存项，权限和合法性由 Java 再校验。 */
export function adminTools(Vue:typeof Runtime, model:PageModel) {
  const {ref,computed}=Vue;
  const profile=ref(model.profile as Profile);
  const links=ref(model.links as Shortcut[]);
  const searchMode=ref(String(model.search_mode));
  const defaultEngine=ref(String(model.default_engine));
  const feedback=ref('');
  const dragged=ref(-1);
  const hiddenModules=computed(()=>(model.module_keys as string[]).filter(key=>!profile.value.modules.includes(key)));
  const profileText=computed(()=>JSON.stringify(profile.value));
  /** 将布局和导航设置保存到本机。 */
  function exportAdmin() {
    download('AlexB-site.json', JSON.stringify({version:1,links:links.value,profile:profile.value,
      searchMode:searchMode.value,defaultEngine:defaultEngine.value},null,2));
  }
  /** 只接受本站导出的数据形状，禁止向模板插入导入的 HTML。 */
  async function importAdmin(event:Event) {
    const input=event.target as HTMLInputElement;
    const file=input.files?.[0];
    if(!file) return;
    try {
      const data=JSON.parse(await file.text());
      const options=data.profile;
      const modes:Record<string,string[]>={
        all:['baidu','google','bing','github','site'],both:['google','baidu'],
        google:['google'],baidu:['baidu'],off:[]
      };
      const engines=['baidu','google','bing','github','site'];
      const allowedModules=model.module_keys as string[];
      const validUrl=(value:string) => {
        try {const url=new URL(value);return ['http:','https:'].includes(url.protocol)&&!url.username&&!url.password;}
        catch {return false;}
      };
      if(data.version!==1 || !Array.isArray(data.links)||data.links.length>Number(model.max_links)
          || !options || !Array.isArray(options.series) || options.series.length>100
          || !Array.isArray(options.modules) || !['A','B','C'].includes(options.layout)
          || !['manual','daily','visit'].includes(options.rotation)
          || options.modules.some((key:string)=>!allowedModules.includes(key))
          || new Set(options.modules).size!==options.modules.length
          || !Object.hasOwn(modes,data.searchMode) || !engines.includes(data.defaultEngine)
          || modes[data.searchMode].length>0&&!modes[data.searchMode].includes(data.defaultEngine)
          || options.series.some((s:Series)=>!s || typeof s.name!=='string'||!s.name.trim()
            ||s.name.length>60||!Array.isArray(s.posts)||s.posts.length>500
            ||s.posts.some((id:number)=>!Number.isSafeInteger(id)||id<=0)
            ||new Set(s.posts).size!==s.posts.length
            ||s.slug!==undefined&&(typeof s.slug!=='string'||! /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s.slug)||s.slug.length>64)
            ||s.intro!==undefined&&(typeof s.intro!=='string'||s.intro.length>1000))) throw Error();
      const seen=new Set<string>();
      for(const row of data.links as Shortcut[]) {
        if(!row||typeof row.label!=='string'||row.label.length>40||typeof row.url!=='string'
            ||row.url.length>Number(model.max_url)||typeof row.group!=='string'||row.group.length>24
            ||typeof row.members!=='boolean'||typeof row.health!=='string'
            ||(row.label.trim()==='')!==(row.url==='')
            ||(row.url!==''&&!validUrl(row.url))||(row.health!==''&&!validUrl(row.health))) throw Error();
        if(row.url) {const normalized=new URL(row.url).href;if(seen.has(normalized))throw Error();seen.add(normalized);}
      }
      // 完整验证通过后再替换响应式表单，失败时保留现有编辑内容。
      profile.value={layout:options.layout,rotation:options.rotation,
        modules:[...options.modules],series:options.series.map(({name,posts,slug,intro}:Series)=>({name,posts:[...posts],slug,intro}))};
      links.value=data.links.map(({label,url,group,members,health}:Shortcut)=>({label,url,group,members,health}));
      searchMode.value=data.searchMode;
      defaultEngine.value=data.defaultEngine;
      feedback.value='已载入备份，请核对导航与专栏后保存。';
    } catch {feedback.value='无法读取此站点配置备份。';}
    input.value='';
  }
  /** 按所选文章追加章节，同一专栏不重复添加。 */
  function chapter(event:Event,series:Series) {
    const select=event.target as HTMLSelectElement;
    const id=Number(select.value);
    if(id&&!series.posts.includes(id)) series.posts.push(id);
    select.value='';
  }
  return {profile,links,searchMode,defaultEngine,feedback,dragged,hiddenModules,profileText,
    exportAdmin,importAdmin,chapter,move,blankLink,moduleNames,
    postTitle:(id:number)=>(model.post_options as {id:number; title:string}[]).find(p=>p.id===id)?.title || '未公开章节 #'+id};
}
