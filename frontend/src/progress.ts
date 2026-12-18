/** 维护收藏、阅读位置和稍后读。区分访客与账号数据，合并离线修改。 */
import type {PageModel} from './vue-model';

/** 账号隔离，访客仍沿用迁移前的浏览器记录。 */
export const readingKey = 'alexb:reading-list:v1';

/** localStorage 不可用时保证首页、访客阅读操作可继续。 */
export function stored<T>(key:string, fallback:T):T {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; }
  catch { return fallback; }
}
/** 保存本机配置，调用方可对容量不足给出明确反馈。 */
export function persist(key:string, value:unknown) {
  try { localStorage.setItem(key,JSON.stringify(value)); return true; }
  catch { return false; }
}

/** 最近阅读与收藏共享标题和地址，独立记录更新时刻。 */
export interface ArticleRecord {
  id:string; title:string; path:string; savedAt?:number; readAt?:number; laterAt?:number; group?:string;
  position?:{index:number; fraction:number; percent?:number};
}
/** 同步按条目合并，取消操作保留为带时间戳的空值。 */
interface Change { item:string; changed:number; payload:string }
declare global {
  interface Window {
    alexProgress?: {suffix:string; save:(item:string,data:unknown)=>void};
  }
}

/** 合并当前账号的服务器快照和离线变更，访客记录保留在本机的独立分区。 */
export function prepareProgress(model:PageModel) {
  // 按当前身份清理旧版已停用的进度键，其他账号在各自登录时处理。
  if (model.view === 'blog-home') {
    try {
      const owner = model.navigationAccount?.owner;
      const retired = 'alexb.learning.completed.v1';
      localStorage.removeItem(retired);
      if (owner) localStorage.removeItem(retired + ':user:' + owner);
    } catch { /* 离线或隐私模式下仍可阅读。 */ }
  }
  if (!Array.isArray(model.reader_state)) return;
  const account=(model.request as {user:{pk:number}}).user.pk;
  const suffix=':user:'+account;
  const queueKey='alexb.pending'+suffix;
  const cloud=new Map<string,Change>(model.reader_state.map(row=>[row.item,row]));
  const pending=()=>stored<Record<string,Change>>(queueKey,{});
  /** 过期会话保留本地队列，下次打开页面继续同步。 */
  async function send(row:Change) {
    try {
      const res=await fetch('/account/reader-progress/',{method:'POST',redirect:'error',keepalive:true,
        headers:{'X-CSRFToken':String(model.csrf)},body:new URLSearchParams({
          item:row.item,changed:String(row.changed),payload:row.payload,owner:String(account)
        })});
      if(res.status===204 || res.status===400) {
        const queue=pending();
        if(queue[row.item]?.changed===row.changed) {
          delete queue[row.item];
          persist(queueKey,queue);
        }
      }
    } catch { /* 离线时保留待同步记录。 */ }
  }
  /** 同一毫秒的连续操作仍按点击顺序写入。 */
  function save(item:string,data:unknown) {
    const queue=pending();
    const changed=Math.max(Date.now(),(queue[item]?.changed||cloud.get(item)?.changed||0)+1);
    const row={item,changed,payload:JSON.stringify(data)};
    cloud.set(item,row);
    persist(queueKey,{...queue,[item]:row});
    void send(row);
  }
  window.alexProgress={suffix,save};
  const queue=pending();
  for (const [key, row] of Object.entries(queue)) {
    if (!/^(read|star|later):[0-9]{1,19}$/.test(key) || row?.item !== key) {
      delete queue[key];
      continue;
    }
    if((cloud.get(row.item)?.changed||0)>=row.changed) delete queue[row.item];
    else cloud.set(row.item,row);
  }
  persist(queueKey,queue);
  for(const row of Object.values(queue)) void send(row);
  const records=new Map<string,ArticleRecord>();
  for(const row of cloud.values()) {
    const [type,id]=row.item.split(':');
    if (!['read','star','later'].includes(type)) continue;
    let data;
    try { data=JSON.parse(row.payload); }
    catch { continue; }
    if(!data || typeof data.path!=='string' || !/^\/post\/[^/?#\\]+\/$/.test(data.path)) continue;
    const record:ArticleRecord=records.get(id) || {id,path:data.path,title:data.title};
    if(type==='star') Object.assign(record,{savedAt:data.savedAt,group:data.group});
    else if(type==='later') record.laterAt=data.laterAt;
    else Object.assign(record,{readAt:data.readAt,position:data.position,path:data.path,title:data.title});
    records.set(id,record);
  }
  const ordered=[...records.values()].sort((a,b)=>(b.readAt||0)-(a.readAt||0));
  for(const record of ordered.slice(50)) record.readAt=0;
  persist(readingKey+suffix,ordered.filter(r=>r.savedAt||r.readAt||r.laterAt));
}
