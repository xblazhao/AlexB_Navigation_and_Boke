/**
 * 在 Vue 挂载后为指定区域启用原生选区高亮。不修改正文，也不保存选区；取消选中后高亮消失。
 *
 * @param root 要启用高亮的根元素，通常是 Vue 的挂载容器。
 * @returns 移除本次绑定的清理函数；重复绑定时返回不执行任何操作的函数。
 */
export function bindAnnotations(root) {
    // 用同一个属性标记已绑定的根元素，并限定 CSS 规则的作用范围。
    const attribute = 'data-selection-highlight';
    // 已绑定时不重复插入样式，也不让本次调用清理上一次绑定。
    if (root.hasAttribute(attribute))
        return () => { };
    // 在根元素所属的文档中创建样式，例如挂载容器位于 iframe 内时使用 iframe 的文档。
    const style = root.ownerDocument.createElement('style');
    // ::selection 是浏览器给正在选中的文字提供的伪元素，因此这里只需写样式，不必把正文切开再插入标签。
    style.textContent = `
    /* 分别覆盖根元素自身和后代元素的原生选区，不影响未选中的文字。 */
    [${attribute}]::selection,
    [${attribute}] *::selection {
      /* 用主题强调色填充选区；未定义变量时用深绿色。 */
      background-color: var(--accent, #274b45);
      /* 用主题页面底色绘制选中文字；未定义变量时用浅米白色。 */
      color: var(--bg, #fffef8);
    }
  `;
    // 把样式加入文档，再通过根元素上的属性启用该区域的高亮。
    root.ownerDocument.head.append(style);
    root.setAttribute(attribute, '');
    // 调用方可以在组件卸载或不再需要高亮时执行清理。
    return () => {
        // 解除区域标记，使后续可以重新绑定。
        root.removeAttribute(attribute);
        // 移除本次绑定插入的样式，不影响页面原有的选区规则。
        style.remove();
    };
}
