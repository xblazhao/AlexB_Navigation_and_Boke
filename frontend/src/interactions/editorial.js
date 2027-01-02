/** 保存文章前核查摘要和正文引用，作者可以选择确认后继续保存。
 * 检查结果由 EditorialPages 提供，校验提示与继续提交按钮依赖写作表单的 data 属性。
 */
(() => {
  const panel = document.querySelector('#editorial-check');
  const form = document.querySelector('#id_body')?.form;
  if (!panel || !form) return;

  const checkButton = panel.querySelector('[data-check-now]');
  const continueButton = panel.querySelector('[data-check-continue]');
  const statusLine = panel.querySelector('[data-check-status]');
  const results = panel.querySelector('[data-check-results]');
  const csrf = form.elements.csrfmiddlewaretoken.value;
  const inputNames = ['body', 'excerpt', 'slug', 'status', 'publish_at_0', 'publish_at_1'];
  let turn = 0;
  let cleanState = null;
  let approvedState = null;
  let pendingSave = null;

  // 收集发布检查关心的原始表单输入。

  const values = () => Object.fromEntries(inputNames.map(name => [name, form.elements[name]?.value ?? '']));
  // 记录已检查版本的表单内容，后续编辑使旧结果失效。
  const state = () => JSON.stringify(values());
  // 将键盘焦点移到检查结论。
  const focusResult = () => statusLine.focus();
  // 用安全文本生成检查问题清单。
  const showIssues = issues => {
    results.replaceChildren();
    for (const issue of issues) {
      const item = document.createElement('li');
      const target = document.createElement('a');
      target.href = '#id_' + issue.field;
      target.textContent = issue.message;
      target.addEventListener('click', event => {
        const control = form.elements[issue.field];
        if (!control) return;
        event.preventDefault();
        control.focus();
      });
      item.append(target);
      if (issue.target) {
        const address = document.createElement('code');
        address.textContent = issue.target;
        item.append(' ', address);
      }
      results.append(item);
    }
    results.hidden = !issues.length;
  };

  function submit(checkedState, submitter) {
    approvedState = checkedState;
    pendingSave = null;
    if (submitter) form.requestSubmit(submitter);
    else form.requestSubmit();
    approvedState = null;
  }

  async function check(submission = null) {
    const currentTurn = ++turn;
    const data = values();
    // 保存的是本次检查开始时的内容快照。等待接口的过程中仍可以打字，所以不能把旧结论直接套到新正文上。
    const checkedState = JSON.stringify(data);
    pendingSave = null;
    continueButton.hidden = true;
    checkButton.disabled = true;
    statusLine.textContent = '正在检查…';
    showIssues([]);
    const body = new FormData();
    for (const [key, value] of Object.entries(data)) body.set(key, value);
    body.set('post_id', panel.dataset.postId);
    try {
      const response = await fetch(panel.dataset.checkUrl, {method: 'POST', headers: {'X-CSRFToken': csrf}, body});
      if (!response.ok || response.redirected) throw new Error();
      const {issues} = await response.json();
      if (currentTurn !== turn) return;
      if (checkedState !== state()) {
        statusLine.textContent = '内容已修改，请重新检查。';
        return;
      }
      showIssues(issues);
      if (!issues.length) {
        cleanState = checkedState;
        statusLine.textContent = '摘要、图片替代文字和站内链接检查通过。';
        if (submission) submit(checkedState, submission.submitter);
        return;
      }
      statusLine.textContent = '有 ' + issues.length + ' 项需要检查。';
    } catch {
      if (currentTurn !== turn) return;
      if (checkedState !== state()) {
        statusLine.textContent = '内容已修改，请重新检查。';
        return;
      }
      statusLine.textContent = '检查暂时不可用，可以重试。';
    } finally {
      if (currentTurn === turn) checkButton.disabled = false;
    }
    if (submission) {
      pendingSave = {checkedState, submitter: submission.submitter};
      continueButton.textContent = data.status === 'scheduled' ? '仍然定时发布' : '仍然发布';
      continueButton.hidden = false;
      focusResult();
    }
  }

  checkButton.addEventListener('click', () => check());
  continueButton.addEventListener('click', () => {
    if (!pendingSave) return;
    if (pendingSave.checkedState !== state()) {
      pendingSave = null;
      continueButton.hidden = true;
      statusLine.textContent = '内容已修改，请重新检查。';
      focusResult();
      return;
    }
    submit(pendingSave.checkedState, pendingSave.submitter);
  });
  form.addEventListener('input', event => {
    if (!inputNames.includes(event.target.name) || !pendingSave) return;
    pendingSave = null;
    continueButton.hidden = true;
    statusLine.textContent = '内容已修改，请重新检查。';
    showIssues([]);
  });
  // 从这里追踪发布按钮：先看文章状态是否需要检查，再看当前输入是否与之前检查过的内容一致。
  form.addEventListener('submit', event => {
    if (!['published', 'scheduled'].includes(form.elements.status?.value)) return;
    const checkedState = state();
    if (checkedState === cleanState || checkedState === approvedState) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    check({submitter: event.submitter});
  }, true);
  panel.hidden = false;
})();
