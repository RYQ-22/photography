// 明暗主题切换：新主题从一侧推过来，黑白交界线横扫整个页面。
// 变暗时从左往右（与开关圆点的移动方向一致），变亮时从右往左。
// 不支持 View Transitions 的浏览器、或开启了“减少动态效果”时，直接切换。
(function () {
  var root = document.documentElement;
  var btn = document.getElementById('themeToggle');
  if (!btn) return;
  var reduce = matchMedia('(prefers-reduced-motion: reduce)');

  btn.addEventListener('click', function () {
    var next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    function apply() {
      root.dataset.theme = next;
      localStorage.setItem('theme', next);
    }
    if (!document.startViewTransition || reduce.matches) return apply();

    root.dataset.sweep = next === 'dark' ? 'ltr' : 'rtl';
    root.classList.add('theme-switching');
    var vt = document.startViewTransition(apply);
    vt.finished.finally(function () {
      root.classList.remove('theme-switching');
      delete root.dataset.sweep;
    });
  });
})();
