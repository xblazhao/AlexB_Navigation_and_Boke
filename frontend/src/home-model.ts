/** 首页个人导航和后台公共配置共享的数据类型、排序与导出操作。 */
/** 导航表单通过媒体地址复用已验证的公开图标和壁纸。 */
export interface Shortcut {
  label:string; url:string; group:string; icon:string; members:boolean; health:string;
  glyph?:string;
}

/** 页面和后台复用相同的中文栏目名。 */
export const moduleNames:Record<string,string>={
  news:'最新文章',resume:'继续阅读',review:'每日回顾',notes:'学习笔记',
  projects:'项目',systems:'其他系统',recent:'最近访问',explore:'发现与专栏'
};

/** 生成独立的新增行，避免不同按钮共享上传结果。 */
export function blankLink():Shortcut {
  return {label:'',url:'',group:'常用',icon:'',members:false,health:''};
}
/** 将配置或书签写入本机，使用后释放下载对象。 */
export function download(name:string,content:string,type='application/json') {
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([content],{type}));
  a.download=name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}
/** 头尾移动时维持数组边界，供按钮和拖放排序共用。 */
export function move<T>(items:T[],from:number,to:number) {
  if(from>=0 && from<items.length && to>=0 && to<items.length) items.splice(to,0,...items.splice(from,1));
}
