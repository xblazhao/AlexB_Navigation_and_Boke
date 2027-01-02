/** 详情页复用主页色板，首页换图由 Vue 在图片解码成功后接管。
 * 使用与 portal.js 约定的浏览器偏好键。涉及首次绘制的读取须与 Pages.java 的加载顺序配套。
 */
(() => {
  const root = document.documentElement;
  try {
    const saved = localStorage.getItem('alexb-home-scene');
    // dataset.scene 对应根元素上的 data-scene 属性。hero-background.css 靠这个属性选择色板，无需脚本逐个设置颜色。
    root.dataset.scene = saved && saved !== 'custom' ? saved : 'yunqi';
  } catch { root.dataset.scene = 'yunqi'; }
})();

