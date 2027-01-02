/** 维护阅读收藏、最近访问和滚动位置，访客使用本机存储，登录时按账号同步。
 * 文章路径、条目主键与后端公开路径清单配套。修改本机记录结构时同步检查 progress.js 的账号合并。
 */
(() => {
  const storageKey = 'alexb:reading-list:v1' + (window.alexProgress?.suffix || '');
  const resumeKey = storageKey + ':auto-resume';
  const recentLimit = 50;
  const resumeHash = '#continue-reading';

  function readRecords() {
    let raw;
    try {
      raw = localStorage.getItem(storageKey);
    } catch {
      return null;
    }
    try {
      const records = JSON.parse(raw || '[]');
      if (!Array.isArray(records)) return new Map();
      return new Map(records
        .filter((record) => record && /^\d+$/.test(record.id)
          && typeof record.title === 'string' && /^\/post\/[^/?#\\]+\/$/.test(record.path))
        .map((record) => [record.id, record]));
    } catch {
      return new Map();
    }
  }

  // 更新某一项时按文章编号找旧记录。这样点击收藏只需提供变化的字段，不必同时知道上次读到了哪里。
  function updateRecord(id, changes) {
    const records = readRecords();
    if (!records) return null;
    const record = {...records.get(id), ...changes, id};
    if (record.savedAt || record.readAt || record.laterAt) records.set(id, record);
    else records.delete(id);

    const recent = [...records.values()].filter((item) => item.readAt).sort((a, b) => b.readAt - a.readAt);
    for (const item of recent.slice(recentLimit)) {
      if (item.savedAt || item.laterAt) item.readAt = 0;
      else records.delete(item.id);
    }
    try {
      localStorage.setItem(storageKey, JSON.stringify([...records.values()]));
      const type = 'savedAt' in changes || 'group' in changes ? 'star:' : 'laterAt' in changes ? 'later:' : 'read:';
      window.alexProgress?.save(type + id, record);
      return record;
    } catch {
      return null;
    }
  }

  function hasPosition(record) {
    const position = record?.position;
    return Number.isInteger(position?.index) && position.index >= 0
      && Number.isFinite(position.fraction) && position.fraction >= 0 && position.fraction <= 1;
  }

  /** 本设备的续读设置按当前身份保存。 */
  function autoResume() {
    try { return localStorage.getItem(resumeKey) === 'yes'; }
    catch { return false; }
  }

  /** 创建可以直接提交的收藏分组输入。 */
  function groupEditor(item, onSave) {
    const form = document.createElement('form');
    form.className = 'reading-group-form';
    const input = document.createElement('input');
    input.maxLength = 32;
    input.value = typeof item.group === 'string' ? item.group : '';
    input.placeholder = '未分组';
    input.setAttribute('aria-label', '收藏分组 ' + item.title);
    const submit = document.createElement('button');
    submit.className = 'text-button';
    submit.type = 'submit';
    submit.textContent = '保存分组';
    form.append(input, submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (onSave(input.value.trim())) return;
      input.focus();
    });
    return form;
  }

  function setupList(root) {
    const publicPaths = new Set((root.dataset.publicPaths || '').split('|').filter(Boolean));
    const shelves = root.querySelector('[data-reading-shelves]');
    const unavailable = root.querySelector('[data-reading-unavailable]');
    const template = root.querySelector('[data-reading-template]');
    const groups = root.querySelector('[data-reading-groups]');
    const resumeSetting = root.querySelector('[data-reading-auto-resume]');
    resumeSetting.parentElement.hidden = false;
    resumeSetting.checked = autoResume();
    resumeSetting.addEventListener('change', () => {
      try { localStorage.setItem(resumeKey, resumeSetting.checked ? 'yes' : 'no'); }
      catch { unavailable.hidden = false; resumeSetting.checked = autoResume(); }
    });

    // 筛选条件或记录改变后重新生成列表。模板里只预留容器，排查每条记录的按钮要从这个函数往下找。
    function render() {
      const records = readRecords();
      unavailable.hidden = records !== null;
      shelves.hidden = !records;
      if (!records) return;

      const currentGroup = groups.value;
      const names = new Set([...records.values()].filter((item) => item.savedAt && typeof item.group === 'string')
        .map((item) => item.group).filter(Boolean));
      groups.replaceChildren(new Option('全部分组', ''), ...[...names].sort().map((name) => new Option(name, name)));
      groups.value = names.has(currentGroup) ? currentGroup : '';

      for (const section of shelves.querySelectorAll('[data-reading-shelf]')) {
        const saved = section.dataset.readingShelf === 'saved';
        const later = section.dataset.readingShelf === 'later';
        const prop = saved ? 'savedAt' : later ? 'laterAt' : 'readAt';
        const entries = [...records.values()]
          .filter((item) => publicPaths.has(item.path)
            && item[prop] && (!saved || !groups.value || item.group === groups.value))
          .sort((a, b) => b[prop] - a[prop]);
        const list = section.querySelector('[data-reading-items]');
        section.querySelector('[data-reading-empty]').hidden = entries.length > 0;
        list.replaceChildren();
        entries.forEach((item, index) => {
          const row = template.content.cloneNode(true);
          const link = row.querySelector('[data-reading-title]');
          const resume = row.querySelector('[data-reading-continue]');
          const remove = row.querySelector('[data-reading-remove]');

          link.href = item.path;
          link.textContent = item.title;
          if (hasPosition(item)) {
            resume.href = item.path + resumeHash;
            resume.hidden = false;
            resume.setAttribute('aria-label', '继续阅读 ' + item.title);
          }

          remove.textContent = saved ? '取消收藏' : later ? '移出稍后读' : '移除记录';
          remove.setAttribute('aria-label', remove.textContent + ' ' + item.title);
          remove.addEventListener('click', () => {
            const changes = saved ? {savedAt: 0, group: ''} : later ? {laterAt: 0} : {readAt: 0, position: null};
            if (!updateRecord(item.id, changes)) {
              unavailable.hidden = false;
              return;
            }
            render();
            const buttons = list.querySelectorAll('[data-reading-remove]');
            const focus = buttons[Math.min(index, buttons.length - 1)] || section.querySelector('h2');
            if (focus.tagName === 'H2') focus.tabIndex = -1;
            focus.focus();
          });
          if (saved) {
            row.firstElementChild.append(groupEditor(item, (group) => {
              if (!updateRecord(item.id, {group})) {
                unavailable.hidden = false;
                return false;
              }
              render();
              groups.focus();
              return true;
            }));
          }
          list.append(row);
        });
      }
    }

    render();
    groups.addEventListener('change', render);
    window.addEventListener('storage', (event) => {
      if (event.key === storageKey || event.key === null) render();
    });
  }

  function setupArticle(root) {
    // HTML 里的 data-reading-id 在脚本里写成 dataset.readingId。这里把文章页的标记转换成保存记录需要的字段。
    const id = root.dataset.readingId;
    const title = root.dataset.readingTitle;
    const path = root.dataset.readingPath;
    const controls = root.parentElement;
    const favorite = controls.querySelector('[data-reading-favorite]');
    const later = controls.querySelector('[data-reading-later]');
    const resume = controls.querySelector('[data-reading-resume]');
    const body = document.querySelector('.reading-body');
    const blocks = Array.from(body.children);
    const readingLine = 96;
    const positionDelay = 250;
    let scrollTimer;

    function showState(record) {
      const saved = Boolean(record?.savedAt);
      favorite.setAttribute('aria-pressed', String(saved));
      favorite.querySelector('span').textContent = saved ? '已收藏' : '收藏文章';
      later.setAttribute('aria-pressed', String(Boolean(record?.laterAt)));
      later.querySelector('span').textContent = record?.laterAt ? '已加入稍后读' : '稍后读';
      resume.hidden = !hasPosition(record);
    }

    function jumpToPosition() {
      const record = readRecords()?.get(id);
      if (!hasPosition(record) || !blocks.length) return;
      const position = record.position;
      const block = blocks[Math.min(position.index, blocks.length - 1)];
      const rect = block.getBoundingClientRect();
      // 根据当前正文高度还原相对位置。手机和电脑的文字换行不同，直接照搬上一次的像素值容易跳错段落。
      window.scrollBy({top: rect.top + rect.height * position.fraction - readingLine, behavior: 'instant'});
    }

    function savePosition() {
      scrollTimer = undefined;
      const bounds = body.getBoundingClientRect();
      if (bounds.top > readingLine || bounds.bottom <= readingLine) return;
      const index = blocks.findLastIndex((block) => block.getBoundingClientRect().top <= readingLine);
      if (index < 0) return;
      const rect = blocks[index].getBoundingClientRect();
      const fraction = Math.min(1, Math.max(0, (readingLine - rect.top) / Math.max(1, rect.height)));
      const percent = Math.min(100, Math.max(0, Math.round(100 * (readingLine - bounds.top) / bounds.height)));
      const position = {index, fraction, percent};
      const record = updateRecord(id, {title, path, readAt: Date.now(), position});
      if (record) showState(record);
    }

    const record = updateRecord(id, {title, path, readAt: Date.now()});
    if (!record) return;
    favorite.hidden = false;
    later.hidden = false;
    showState(record);
    if (location.hash === resumeHash || (!location.hash && autoResume())) {
      requestAnimationFrame(jumpToPosition);
    }

    favorite.addEventListener('click', () => {
      const saved = Boolean(readRecords()?.get(id)?.savedAt);
      const current = updateRecord(id, {title, path, savedAt: saved ? 0 : Date.now(), ...(saved ? {group: ''} : {})});
      if (current) showState(current);
      root.textContent = current ? (saved ? '已取消收藏' : '已加入我的收藏') : '浏览器暂时无法保存收藏';
    });
    later.addEventListener('click', () => {
      const marked = Boolean(readRecords()?.get(id)?.laterAt);
      const current = updateRecord(id, {title, path, laterAt: marked ? 0 : Date.now()});
      if (current) showState(current);
      root.textContent = current ? (marked ? '已移出稍后读' : '已加入稍后读') : '浏览器暂时无法保存稍后读';
    });
    resume.addEventListener('click', jumpToPosition);
    window.addEventListener('scroll', () => {
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(savePosition, positionDelay);
    }, {passive: true});
    // 离开页面时再记录一次位置，覆盖用户刚滚动完就关闭页面、延迟保存尚未执行的情况。
    window.addEventListener('pagehide', () => {
      if (scrollTimer !== undefined) {
        clearTimeout(scrollTimer);
        savePosition();
      }
    });
    window.addEventListener('storage', (event) => {
      if (event.key === storageKey || event.key === null) showState(readRecords()?.get(id));
    });
  }

  const readingList = document.querySelector('[data-reading-list]');
  const article = document.querySelector('[data-reading-controls]');
  if (readingList) setupList(readingList);
  if (article) setupArticle(article);
})();
