// 启动失败时应用可能还未挂载，桌面宿主和浏览器测试可从根元素读取错误。
(function () {
  function record(message) {
    try {
      document.documentElement.dataset.jsError = String(message || 'unknown error');
    } catch (_) { /* ignore */ }
  }
  window.addEventListener('error', function (ev) {
    record(ev && (ev.message || (ev.target && (ev.target.src || ev.target.href))) || ev);
  }, true);
  window.addEventListener('unhandledrejection', function (ev) {
    var reason = ev && ev.reason;
    record(reason && (reason.message || String(reason)) || 'unhandled rejection');
  });
})();
