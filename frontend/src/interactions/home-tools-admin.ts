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
      if(data.version!==1 || !Array.isArray(data.links)||data.links.length>Number(model.max_links)
          || data.links.some((x:Shortcut)=>typeof x.label!=='string'||typeof x.url!=='string')
          || !Array.isArray(options.series) || !Array.isArray(options.modules)
          || options.series.some((s:Series)=>!Array.isArray(s.posts))
          || !['A','B','C'].includes(options.layout)) throw Error();
      // 保留当前支持的字段和模块，忽略旧备份中的图片配置。
      profile.value={layout:options.layout,rotation:options.rotation,
        modules:options.modules.filter((key:string)=>(model.module_keys as string[]).includes(key)),
        series:options.series.map(({name,posts,slug,intro}:Series)=>({name,posts,slug,intro}))};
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
