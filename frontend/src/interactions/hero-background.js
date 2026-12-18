/** 详情页复用主页色板，首页换图由 Vue 在图片解码成功后接管。 */
(() => {
  const root = document.documentElement;
  try {
    const saved = localStorage.getItem('alexb-home-scene');
    root.dataset.scene = saved || 'yunqi';
    if (saved === 'custom') root.style.setProperty('--scene-hue', String(Number(localStorage.getItem('alexb.hue')) || 203));
  } catch { root.dataset.scene = 'yunqi'; }
})();

