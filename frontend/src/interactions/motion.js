/** 为文章目录、站点导航及首页设置随滚动触发的动效，遵循系统的减弱动效设置。
 * 选择器与正文目录、站点导航及 motion.css 配套。更新滚动行为时核对页面布局后的锚点定位。
 */
(() => {
  'use strict';
  const root = document.documentElement;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  const header = document.querySelector('.site-header');
  const nav = document.querySelector('#navigation');

  // 滚动进度、页头和回到顶部按钮共用同一次帧更新。
  const bar = document.createElement('div');
  bar.className = 'scroll-progress';
  bar.setAttribute('aria-hidden', 'true');
  const top = document.createElement('button');
  top.type = 'button';
  top.className = 'to-top';
  top.setAttribute('aria-label', '回到顶部');
  top.title = '回到顶部';
  top.innerHTML = '<svg viewBox="0 0 50 50" preserveAspectRatio="none" aria-hidden="true"><rect x="0" y="0" width="50" height="50" pathLength="100" vector-effect="non-scaling-stroke"/></svg><span aria-hidden="true">↑</span>';
  top.addEventListener('click', () => {
    scrollTo({top: 0, behavior: calm.matches ? 'auto' : 'smooth'});
    document.querySelector('#main')?.focus({preventScroll: true});
  });
  document.body.append(bar, top);

  const contents = [...document.querySelectorAll('.toc nav a[href^="#"]')].map(link => {
    let id = link.hash.slice(1);
    try { id = decodeURIComponent(id); } catch { /* 保留原样以匹配现有锚点。 */ }
    return {link, heading: document.getElementById(id)};
  });
  let activeHeading = null;
  // 根据当前滚动位置同步目录活动章节。
  const updateContents = () => {
    let current = null;
    for (const {heading} of contents) {
      if (!heading) continue;
      if (heading.getBoundingClientRect().top > 130) break;
      current = heading;
    }
    if (current === activeHeading) return;
    activeHeading = current;
    for (const {link, heading} of contents) link.classList.toggle('is-active', !!current && heading === current);
  };

  let lastY = scrollY;
  let ticking = false;
  // 在帧内合并滚动处理，避免高频事件争用布局。
  const refresh = () => {
    ticking = false;
    const y = scrollY;
    const room = root.scrollHeight - innerHeight;
    const progress = room > 0 ? Math.min(1, Math.max(0, y / room)) : 0;
    updateContents();
    bar.style.setProperty('--progress', progress.toFixed(4));
    top.style.setProperty('--progress', progress.toFixed(4));
    top.classList.toggle('is-visible', y > innerHeight * .8);
    if (header) {
      header.classList.toggle('is-scrolled', y > 8);
      const heldOpen = nav?.classList.contains('open') || header.contains(document.activeElement);
      if (calm.matches || heldOpen || y < 260 || y < lastY - 12) header.classList.remove('is-tucked');
      else if (y > lastY + 12) header.classList.add('is-tucked');
    }
    if (Math.abs(y - lastY) > 12) lastY = y;
  };
  const schedule = () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(refresh);
  };
  addEventListener('scroll', schedule, {passive: true});
  addEventListener('resize', schedule, {passive: true});
  calm.addEventListener('change', schedule);
  header?.addEventListener('focusin', () => header.classList.remove('is-tucked'));
  refresh();

  // 首屏和正文直接可读。只在下方的列表卡片第一次接近视口时补一段短过渡。
  if (!('IntersectionObserver' in window)) return;
  const cards = [...document.querySelectorAll('.entry, .index-card, .project-card, .library-card, .reference-entry')];
  const belowFold = cards.filter(card => card.getBoundingClientRect().top >= innerHeight);
  if (!belowFold.length) return;
  const observer = new IntersectionObserver(entries => {
    for (const {isIntersecting, target} of entries) {
      if (!isIntersecting) continue;
      observer.unobserve(target);
      if (!calm.matches && !target.contains(document.activeElement)) {
        target.classList.add('is-arriving');
        const settle = event => {
          if (event.animationName !== 'card-arrive') return;
          target.classList.remove('is-arriving');
          target.removeEventListener('animationend', settle);
          target.removeEventListener('animationcancel', settle);
        };
        target.addEventListener('animationend', settle);
        target.addEventListener('animationcancel', settle);
      }
    }
  }, {rootMargin: '0px 0px 16px'});
  for (const card of belowFold) observer.observe(card);
})();
