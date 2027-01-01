import { escapeHtml as esc, formatDate } from '../utils.js';
import { icon } from '../icons.js';

const priorities = {high:'高',normal:'普通',low:'低'};
function options(current) {
  return Object.entries(priorities).map(([id,title])=>`<option value="${id}" ${id===current?'selected':''}>${title}</option>`).join('');
}
// 独立待办有自己的同步开关，正文中提取的任务仍随所属笔记保存。
export function personalTasks(state, markdownTasks, remaining) {
  const list = state.taskList || {items:[],enabled:false};
  const draft = state.taskInput || {text:'',priority:'normal',due:''};
  const today = new Date().toLocaleDateString('sv-SE');
  const pending = list.items.filter(item=>!item.done);
  const tab = state.taskTab || 'mine';
  const filters = [['all','全部'],['open','未完成'],['today','今天'],['late','已逾期'],['done','已完成']];
  const filter = state.taskFilter || 'all';
  const match = (item,key) => key==='all' || (key==='done' ? item.done : !item.done && (
    key==='open' || (key==='today' && item.due===today) || (key==='late' && item.due && item.due<today)));
  const rows = list.items.filter(t=>match(t,filter));
  const message = !list.enabled ? list.error || '仅保存在本机' : !state.sync.configured ? '未配对，已暂停同步' :
    list.error || (list.pending?'已保存在本机，待同步':list.lastSync?'上次同步 '+formatDate(list.lastSync).slice(0,16):'等待首次同步');
  return `<section class="task-board">
    <div class="task-tabs">
      <button type="button" data-action="task-tab" data-key="mine" aria-pressed="${tab==='mine'}">我的待办 <small>${pending.length}</small></button>
      <button type="button" data-action="task-tab" data-key="notes" aria-pressed="${tab==='notes'}">笔记中的任务 <small>${remaining}</small></button>
      <button type="button" title="刷新任务" aria-label="刷新任务" data-action="refresh-todos">${icon('refresh-cw',16)}</button>
    </div>
    <div ${tab==='mine'?'':'hidden'}>
      <form class="task-compose" data-form="personal-task">
        <label>任务<input name="text" required maxlength="200" placeholder="写下要做的事" autocomplete="off" data-preserve="task-text" value="${esc(draft.text)}"></label>
        <label>截止日期<input type="date" name="due" min="0001-01-01" max="9999-12-31" data-preserve="task-due" value="${esc(draft.due)}"></label>
        <label>新任务优先级<select name="priority" data-preserve="task-priority">${options(draft.priority)}</select></label>
        <button type="submit" class="task-add">${icon('plus',16)}添加任务</button>
      </form>
      <div class="task-filters">${filters.map(([key,title])=>`<button type="button" data-action="task-filter" data-key="${key}" aria-pressed="${key===filter}">${title} <small>${list.items.filter(t=>match(t,key)).length}</small></button>`).join('')}</div>
      <div class="task-list">${rows.map(t=>{
        const late=!t.done && t.due && t.due<today;
        return `<div class="task-line ${t.done?'done':''}" data-item="${esc(t.id)}">
          <label><input type="checkbox" data-task-field="done" ${t.done?'checked':''}><span>${esc(t.text)}</span></label>
          <time class="${late?'late':''}">${late?'逾期 · ':''}${t.due===today?'今天':esc(t.due)}</time>
          <select data-task-field="priority" aria-label="${esc(t.text)}的优先级" class="level-${t.priority}">${options(t.priority)}</select>
          <button type="button" data-action="task-edit" data-id="${esc(t.id)}" title="编辑任务" aria-label="编辑任务">${icon('pencil-line',15)}</button>
          <button type="button" data-action="task-remove" data-id="${esc(t.id)}" title="删除任务" aria-label="删除任务">${icon('trash-2',15)}</button>
        </div>`;
      }).join('') || `<p class="task-empty">${state.todosLoading?'正在加载…':list.items.length?'这个筛选条件下没有任务。':'暂时没有待办。'}</p>`}</div>
      <div class="task-sync">
        <span role="status" class="${list.error?'late':''}">${esc(message)}</span>
        ${list.enabled ? '<button type="button" data-action="task-sync">立即同步</button>' : ''}
        <button type="button" data-action="task-cloud">${list.enabled?'关闭待办同步':'与博客待办同步'}</button>
      </div>
      <p class="muted small">${list.enabled?'请在博客首页的「待办」工具中也开启同步。只同步当前账号的独立任务。':'独立待办不会新建笔记。开启同步后，可与博客首页工具栏共用这份清单。'}</p>
    </div>
    <div ${tab==='notes'?'':'hidden'}>${markdownTasks}</div>
  </section>`;
}
