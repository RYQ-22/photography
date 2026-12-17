(async function () {
  const $ = (id) => document.getElementById(id);
  const grid = $('grid');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  $('year').textContent = new Date().getFullYear();

  // 照片（只包含“在前台显示”的）和前台文字 / 链接（后台 Site 面板里设置）一起取
  const getJSON = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null); // 后端未启动时用页面里写好的默认内容
  const [photosData, site] = await Promise.all([getJSON('/api/photos'), getJSON('/api/site')]);
  const photos = photosData || [];
  if (site) applySite(site);

  // 把后台设置的文字和链接填进页面；只用 textContent / 属性赋值，不拼 HTML
  function applySite(s) {
    if (s.title) document.title = s.title;
    const meta = document.querySelector('meta[name="description"]');
    if (meta && s.description) meta.content = s.description;
    if (s.wordmark) {
      const gw = document.querySelector('.giant-word');
      gw.textContent = s.wordmark;
      gw.dataset.text = s.wordmark; // 光影用的那层字（::after）读这个
      // 大字的字体只下载用到的字符：默认只有 R1CKY，换了名字就按新的字符再取一次
      const chars = [...new Set(s.wordmark.toUpperCase().replace(/\s/g, ''))].join('');
      if ([...chars].some((c) => !'R1CKY'.includes(c))) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = 'https://fonts.googleapis.com/css2?family=Noto+Serif+Display:wdth,wght@62.5,300&display=block&text=' + encodeURIComponent(chars);
        document.head.appendChild(link);
      }
    }
    if (s.avatar && /^(https?:\/\/|\/(?!\/))/i.test(s.avatar)) {
      const img = document.querySelector('.tile-avatar img');
      if (img && img.getAttribute('src') !== s.avatar) img.src = s.avatar;
    }
    if (s.name) {
      document.querySelector('h1.sr-only').textContent = `${s.name} — Photography`;
      $('ownerName').textContent = s.name;
      const av = document.querySelector('.tile-avatar .tile-img');
      if (av) { av.setAttribute('aria-label', `About ${s.name}`); av.querySelector('img').alt = s.name; }
    }
    if (typeof s.about === 'string') document.querySelector('.about p').textContent = s.about;
    if (Array.isArray(s.links)) {
      const ul = document.querySelector('.links');
      ul.replaceChildren(...s.links.filter((l) => /^(https?:|mailto:)/i.test(l.url)).map((l) => {
        const li = document.createElement('li'), a = document.createElement('a');
        a.href = l.url;
        a.textContent = l.label || l.url;
        if (!/^mailto:/i.test(l.url)) { a.target = '_blank'; a.rel = 'noopener'; }
        li.appendChild(a);
        return li;
      }));
    }
  }

  // ======================================================================
  // 动效：一个弹簧，所有跟手势有关的位移 / 缩放都用它
  // 参数和 Apple 一致：感知时长 duration + 回弹 bounce（0 = 平滑收尾、不过冲）。
  //   stiffness = (2π / duration)²，damping = 4π(1 − bounce) / duration，mass = 1
  // 随时可以打断、改目标；改目标时保留当前速度，手松开的速度也能直接传进来。
  // ======================================================================
  class Spring {
    constructor(values, onUpdate) {
      this.x = values.slice();
      this.v = values.map(() => 0);
      this.t = values.slice();
      this.onUpdate = onUpdate;
      this.raf = 0;
      this.tick = this.tick.bind(this);
    }
    get running() { return !!this.raf; }
    // 直接设值（手指拖动时），停掉正在进行的动画
    jump(values) {
      this.stop();
      this.x = values.slice(); this.t = values.slice(); this.v = values.map(() => 0);
      this.onUpdate(this.x);
    }
    stop() { cancelAnimationFrame(this.raf); this.raf = 0; this.done = null; }
    to(target, { duration = 0.45, bounce = 0, velocity, eps, done } = {}) {
      this.t = target.slice();
      if (velocity) this.v = velocity.slice();
      this.k = (2 * Math.PI / duration) ** 2;
      this.c = 4 * Math.PI * (1 - bounce) / duration;
      this.eps = eps || target.map(() => 0.5);
      this.done = done || null;
      if (reduceMotion.matches) return this.finish();
      if (!this.raf) { this.last = performance.now(); this.raf = requestAnimationFrame(this.tick); }
    }
    tick(now) {
      const dt = Math.min(0.064, (now - this.last) / 1000);
      this.last = now;
      const n = Math.max(1, Math.ceil(dt * 240)), h = dt / n; // 小步积分，稳定
      for (let s = 0; s < n; s++) {
        for (let i = 0; i < this.x.length; i++) {
          const a = -this.k * (this.x[i] - this.t[i]) - this.c * this.v[i];
          this.v[i] += a * h;
          this.x[i] += this.v[i] * h;
        }
      }
      const rest = this.x.every((x, i) => Math.abs(x - this.t[i]) < this.eps[i] && Math.abs(this.v[i]) < this.eps[i] * 20);
      if (rest) return this.finish();
      this.onUpdate(this.x);
      this.raf = requestAnimationFrame(this.tick);
    }
    finish() {
      cancelAnimationFrame(this.raf); this.raf = 0;
      this.x = this.t.slice(); this.v = this.x.map(() => 0);
      this.onUpdate(this.x);
      const d = this.done; this.done = null;
      if (d) d();
    }
  }
  // 越界时的阻尼（橡皮筋）：越拉越难拉
  const rubber = (over, dim) => Math.sign(over) * (1 - 1 / (Math.abs(over) * 0.55 / dim + 1)) * dim;

  // ---- 占位色块：后端给的 [宽][高][RGB…] 画到小 canvas 上，CSS 负责模糊放大 ----
  function placeholder(ph) {
    const c = document.createElement('canvas');
    c.className = 'ph';
    c.setAttribute('aria-hidden', 'true');
    if (!ph) return c;
    try {
      const b = Uint8Array.from(atob(ph), (ch) => ch.charCodeAt(0));
      const w = b[0], h = b[1];
      if (!w || !h || b.length < 2 + w * h * 3) return c;
      c.width = w; c.height = h;
      const d = new ImageData(w, h);
      for (let i = 0; i < w * h; i++) {
        d.data.set(b.subarray(2 + i * 3, 5 + i * 3), i * 4);
        d.data[i * 4 + 3] = 255;
      }
      c.getContext('2d').putImageData(d, 0, 0);
    } catch (_) { /* 数据异常时就只剩底色 */ }
    return c;
  }

  // ======================================================================
  // 照片墙
  // 四列小图，统一裁成 4:5 / 5:4 / 1:1；背后固定一个超大的名字（见 home.css）。
  // 开场：大字从中线向上下展开（2s）；结束后眼前的照片一起“快门”进场，
  // 屏幕外的照片滚动到眼前时再进场。
  // ======================================================================
  const leads = [...grid.children]; // 写在 HTML 里、排在最前面的格子（头像）
  const tiles = photos.map((p, i) => {
    const fig = document.createElement('figure');
    // 横 / 竖 / 方：照片墙按这个统一裁成 5:4 / 4:5 / 1:1
    fig.className = 'tile ' + (p.w > p.h * 1.05 ? 'land' : p.h > p.w * 1.05 ? 'port' : 'sq');
    fig.dataset.index = i;
    fig.innerHTML = `
      <div class="tile-img" style="--ar:${p.w}/${p.h}">
        <img loading="lazy" decoding="async" src="${esc(p.src)}" alt="${esc(p.title)}" width="${p.w}" height="${p.h}">
      </div>`;
    const box = fig.querySelector('.tile-img');
    const ph = placeholder(p.ph);
    box.prepend(ph);
    whenLoaded(box.querySelector('img'), () => setTimeout(() => ph.remove(), 600)); // 真图淡入后移除模糊图层
    fig.addEventListener('click', () => openLightbox(i));
    return fig;
  });
  // 图片加载完成后加上 loaded（淡入），再执行 then
  function whenLoaded(img, then) {
    const done = () => { img.classList.add('loaded'); if (then) then(); };
    if (img.complete && img.naturalWidth) done();
    else img.addEventListener('load', done, { once: true });
  }
  leads.forEach((t) => whenLoaded(t.querySelector('img')));
  if (photos.length) grid.append(...tiles);
  else grid.insertAdjacentHTML('afterend', '<p class="grid-empty">No photos yet.</p>');

  // ---- 开场 ----
  // 第一段（自动，2s）：头像和 “R1CKY” 排在同一行，用同一个动画从中线向上下展开，同时展开完，停在这里。
  // 第二段（跟着滚动播放，可倒放）：页面顶部留出一段“舞台”高度，往下滚的这一段里，
  //   头像逐渐上移落进照片墙第一格、名字逐渐左移回正中、第一屏的照片逐行“快门”进场。
  //   进度对滚动位置做了平滑，滚轮一格一格地滚也不会跳。
  // 其余照片：滚动到眼前时按时间“快门”进场。
  // 页面底部：About 快到大字下沿时，大字用缓入缓出的曲线慢慢上移（不是被顶一下），让开 About。
  const giant = document.querySelector('.giant');
  const word = giant.querySelector('.giant-word');
  const avatarTile = grid.querySelector('.tile-avatar');
  const aboutEl = $('about');
  const root = document.documentElement;
  const clamp01 = (t) => Math.min(1, Math.max(0, t));
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
  const smoother = (t) => t * t * t * (t * (t * 6 - 15) + 10); // 两端速度都为 0
  const STAGE = !!avatarTile && !reduceMotion.matches && !location.hash;

  // 屏幕外的照片：滚动到眼前时按时间进场
  const reveal = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (e.isIntersecting) { e.target.classList.add('in'); reveal.unobserve(e.target); }
    });
  }, { rootMargin: '0px 0px -6% 0px' });
  grid.classList.add('ready');

  let G = null; // 几何缓存：只在加载和改变窗口大小时量，滚动时只读 scrollY
  let scrubTiles = [];
  let fly = null;

  function measure() {
    const vw = root.clientWidth, vh = innerHeight;
    const D = STAGE && !collapsed ? Math.round(vh * 0.6) : 0; // 第二段对应的滚动距离（走完一次后为 0）
    root.style.setProperty('--stage', D + 'px');
    scrubTiles.forEach((it) => { it.tile.style.transform = ''; it.tile.style.clipPath = ''; });
    const H = giant.offsetHeight, ww = word.offsetWidth, gap = H * 0.1;
    const g = { D, vh, H };
    if (avatarTile) {
      const t = avatarTile.querySelector('.tile-img').getBoundingClientRect();
      g.tileLeft = t.left; g.tileTop = t.top + scrollY; g.tileW = t.width;
      // 开场时头像和照片一样大；窄屏放不下时按比例缩小，落位时再放大回去
      g.size = Math.max(40, Math.min(t.width, H * 0.8, vw - ww - gap - 32));
      g.x0 = (vw - (g.size + gap + ww)) / 2; g.y0 = vh / 2 - g.size / 2;
      g.shift = (g.size + gap) / 2;
    }
    // 光影用的几何：字不位移时的位置；光束方向按头像落位时的位置定好，之后不变
    g.wordLeft0 = (vw - ww) / 2; g.wordTop0 = vh / 2 - H / 2;
    if (avatarTile) {
      const sx = g.tileLeft + g.tileW / 2, sy = g.tileTop - D + g.tileW / 2; // 落位时头像中心（视口坐标）
      const tx = g.wordLeft0 + ww * 0.45, ty = g.wordTop0 + H * 0.62;      // 那时光束照向字的中下部
      const dist = Math.hypot(tx - sx, ty - sy);
      word.style.setProperty('--la', (Math.atan2(tx - sx, sy - ty) * 180 / Math.PI - 22).toFixed(1) + 'deg');
      word.style.setProperty('--r1', Math.round(dist * 0.5) + 'px');
      word.style.setProperty('--r2', Math.round(dist * 1.7) + 'px');
    }
    // 第一屏的照片按行排好，逐行进场
    const tops = [...new Set(scrubTiles.map((it) => Math.round(it.tile.getBoundingClientRect().top + scrollY)))].sort((a, b) => a - b);
    scrubTiles.forEach((it) => { it.row = Math.min(2, tops.indexOf(Math.round(it.tile.getBoundingClientRect().top + scrollY))); });
    // 底部：滚到底时 About 的上沿位置；大字需要让开的距离 L，在最后 R 这段滚动里慢慢完成
    const maxS = root.scrollHeight - vh;
    const aboutTopAtEnd = aboutEl.getBoundingClientRect().top + scrollY - maxS;
    g.maxS = maxS;
    g.L = Math.max(0, vh / 2 + H / 2 - (aboutTopAtEnd - 32));
    g.R = Math.max(g.L * 2.5, 240); // 曲线最陡处也比滚动慢，About 永远碰不到大字
    G = g;
    if (fly) Object.assign(fly.style, { left: g.x0 + 'px', top: g.y0 + 'px', width: g.size + 'px', height: g.size + 'px' });
  }

  let pShown = 0, lastT = 0, rafId = 0, liftShown = -1;
  // 第二段只走一次：头像落位后就停在终点，往回滚也不倒放（刷新页面才会重新开场）
  let done = false, collapsed = false;
  function apply(s, p) {
    if (STAGE && !done && p >= 0.99 && s >= G.D) done = true; // 99% 时缓动后的位置已和终点差不到 1px
    if (done) p = 1;
    let cx, cy, shift = 0; // 光源（头像中心，视口坐标）和名字当前的横向位移，给光影用
    if (STAGE && !collapsed) {
      const e = easeInOut(p);
      if (p >= 0.999) { // 落位：换成照片墙里真正的那一格
        fly.style.visibility = 'hidden';
        avatarTile.classList.add('placed');
      } else {
        fly.style.visibility = '';
        avatarTile.classList.remove('placed');
        // 目标是那一格最终停下的位置（舞台滚完时），所以头像一路只往上走；滚过头时跟着那一格
        const dx = (G.tileLeft - G.x0) * e, dy = (G.tileTop - Math.max(s, G.D) - G.y0) * e;
        const sc = 1 + (G.tileW / G.size - 1) * e;
        fly.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sc})`;
        cx = G.x0 + dx + G.size * sc / 2; cy = G.y0 + dy + G.size * sc / 2;
      }
      shift = e < 1 ? G.shift * (1 - e) : 0;
      word.style.transform = shift ? `translate3d(${shift}px, 0, 0)` : '';
      for (const it of scrubTiles) {
        const k = easeInOut(clamp01((p - 0.25 - 0.1 * it.row) / 0.5));
        it.tile.style.opacity = k > 0 ? '1' : '0';
        it.tile.style.clipPath = k < 1 ? `inset(0 0 ${(1 - k) * 100}% 0)` : '';
        it.tile.style.transform = k < 1 ? `translate3d(0, ${(1 - k) * 80}px, 0)` : '';
      }
    }
    const lift = G.L ? Math.round(G.L * smoother(clamp01((s - (G.maxS - G.R)) / G.R)) * 10) / 10 : 0;
    if (lift !== liftShown) {
      liftShown = lift;
      giant.style.transform = lift ? `translate3d(0, calc(-50% - ${lift}px), 0)` : '';
    }
    if (avatarTile && cx === undefined) { cx = G.tileLeft + G.tileW / 2; cy = G.tileTop - s + G.tileW / 2; }
    light(p, cx, cy, shift);
    if (done && !collapsed) collapse(); // 头像一落位就收起顶部空白（放在最后，collapse 里会再 apply 一次）
  }

  // 大字的光影（样式见 home.css 的 .giant-word）。光源 = 头像中心，全部用缓存的几何算出来，
  // 每帧不读布局，只在数值变化时写几个 CSS 变量（光源位置取到 0.5px）。
  let lightKey = '';
  function light(p, cx, cy, shift) {
    if (!avatarTile) return;
    const e = easeInOut(p);
    const half = (v) => (Math.round(v * 2) / 2) + 'px';
    const vals = {
      '--amb': (100 - 86 * e).toFixed(1) + '%',
      '--spot': e.toFixed(3),
      '--lx': half(cx - (G.wordLeft0 + shift)),          // 光源相对于字的左上角
      '--ly': half(cy - (G.wordTop0 - Math.max(0, liftShown))),
    };
    const key = vals['--amb'] + vals['--spot'] + vals['--lx'] + vals['--ly'];
    if (key === lightKey) return;
    lightKey = key;
    for (const k in vals) word.style.setProperty(k, vals[k]);
  }
  function frame(now) {
    rafId = 0;
    const s = scrollY;
    const target = G.D ? clamp01(s / G.D) : 1;
    const dt = lastT ? Math.min(0.05, (now - lastT) / 1000) : 1 / 60;
    lastT = now;
    pShown += (target - pShown) * (1 - Math.exp(-dt / 0.09)); // 约 90ms 追上
    if (Math.abs(target - pShown) < 0.0005) pShown = target;
    apply(s, done ? 1 : pShown);
    if (pShown !== target) rafId = requestAnimationFrame(frame);
    else lastT = 0;
  }
  const kick = () => { if (G && !rafId) rafId = requestAnimationFrame(frame); };

  // 名字太长时把大字缩小一点：最多占屏幕宽度的 66%，开场时左边留得下和照片一样大的头像
  function fitWordmark() {
    giant.style.fontSize = '';
    const vw = root.clientWidth, ww = word.offsetWidth, max = vw * 0.66;
    if (ww > max) giant.style.fontSize = (parseFloat(getComputedStyle(giant).fontSize) * max / ww) + 'px';
  }
  // 等大字的字体到了再量尺寸、开始开场（最多等 1.2s），免得按备用字体算错位置、展开的是一片空白
  const fontReady = Promise.race([
    document.fonts.load('300 100px "Noto Serif Display"', word.textContent.toUpperCase()).catch(() => {}),
    new Promise((r) => setTimeout(r, 1200)),
  ]);

  function setupStage() {
    // 第一屏（舞台滚完之后看得到的）照片跟着滚动进场，其余的交给 IntersectionObserver
    root.style.setProperty('--stage', Math.round(innerHeight * 0.6) + 'px');
    const vh = innerHeight, D = Math.round(vh * 0.6);
    tiles.forEach((tile) => {
      const top = tile.getBoundingClientRect().top + scrollY;
      if (top - D < vh) { tile.classList.add('scrub'); scrubTiles.push({ tile, row: 0 }); }
      else reveal.observe(tile);
    });
    fly = document.createElement('div');
    fly.className = 'intro-avatar';
    fly.setAttribute('aria-hidden', 'true');
    fly.style.clipPath = 'inset(50% 0)'; // 开场前先藏着
    fly.appendChild(avatarTile.querySelector('img').cloneNode());
    document.body.appendChild(fly);

    // 第一段：大字和头像用同一个动画同时展开
    fontReady.then(() => {
      fitWordmark();
      measure();
      apply(scrollY, pShown = G.D ? clamp01(scrollY / G.D) : 1);
      const opts = { duration: 2000, delay: 200, easing: 'ease', fill: 'both' };
      const frames = [{ clipPath: 'inset(50% 0)' }, { clipPath: 'inset(0 0)' }];
      giant.animate(frames, opts);
      // 字母只占大字框高的中间一段（上下各空约 11% / 15%），框展开到约 78% 时字就完整了（约 1.16s）；
      // 头像填满整个框，用同样的时长要到 2.2s 才完整，看起来晚了 1s。缩短头像的时长，让它比字晚约 0.5s 完成（约 1.65s）
      fly.animate(frames, { ...opts, duration: 1450 });
    });
  }

  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  if (STAGE) { scrollTo(0, 0); setupStage(); }
  else {
    giant.classList.add('shown');
    if (avatarTile) avatarTile.classList.add('placed');
    tiles.forEach((t) => reveal.observe(t));
    fontReady.then(() => { fitWordmark(); measure(); apply(scrollY, 1); });
  }
  // 走完之后，顶部那段“舞台”空白就没用了：头像落位的同一帧里把它收起来，
  // 同时把滚动位置往回减同样的高度，画面纹丝不动；之后往回滚看到的就是正常的照片墙
  function collapse() {
    if (collapsed || !done) return;
    const s = scrollY, D = G.D;
    if (s < D) return;
    collapsed = true;
    root.style.overflowAnchor = 'none'; // 关掉浏览器自带的滚动锚定，由这里自己补偿
    root.style.setProperty('--stage', '0px');
    scrollTo({ top: s - D, behavior: 'instant' });
    root.style.overflowAnchor = '';
    if (fly) { fly.remove(); fly = null; }
    measure();
    apply(scrollY, 1);
    if (jump) jump.from -= D; // 正在页面内跳转时，起点跟着一起平移，滚动不断档
  }
  addEventListener('scroll', kick, { passive: true });

  // ---- 页面内跳转 ----
  // 按钮上写 data-goto="about" / "top"：不改网址（不会出现 #about、#top），也不靠浏览器的锚点跳转，
  // 而是用和整站一样的缓入缓出曲线自己滚过去；距离越远时间越长（0.5–1.4s）。
  // 途中经过开场的“舞台”时，开场会跟着滚动自然播完；用户一动滚轮 / 触屏 / 键盘，立刻把控制交还给用户。
  let jump = null;
  function goTo(name) {
    const el = name === 'top' ? null : $(name);
    if (name !== 'top' && !el) return;
    const targetY = () => {
      const max = root.scrollHeight - innerHeight;
      return Math.max(0, Math.min(max, el ? el.getBoundingClientRect().top + scrollY - 40 : 0));
    };
    cancelJump();
    const dist = Math.abs(targetY() - scrollY);
    if (reduceMotion.matches || dist < 2) { scrollTo({ top: targetY(), behavior: 'instant' }); return; }
    jump = { from: scrollY, t0: performance.now(), dur: Math.min(1400, Math.max(500, 380 + dist * 0.3)), raf: 0 };
    const step = (now) => {
      if (!jump) return;
      const k = Math.min(1, (now - jump.t0) / jump.dur);
      scrollTo({ top: jump.from + (targetY() - jump.from) * easeInOut(k), behavior: 'instant' }); // 目标每帧重新量
      if (k < 1) jump.raf = requestAnimationFrame(step);
      else jump = null;
    };
    jump.raf = requestAnimationFrame(step);
  }
  function cancelJump() { if (jump) { cancelAnimationFrame(jump.raf); jump = null; } }
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-goto]');
    if (b) { e.preventDefault(); goTo(b.dataset.goto); }
  });
  ['wheel', 'touchstart'].forEach((t) => addEventListener(t, cancelJump, { passive: true }));
  addEventListener('keydown', (e) => { if (!['Enter', ' ', 'Tab', 'Shift'].includes(e.key)) cancelJump(); });
  addEventListener('resize', () => { if (!G) return; fitWordmark(); measure(); apply(scrollY, done ? 1 : pShown); });

  const visible = () => tiles.map((t) => +t.dataset.index);

  // ======================================================================
  // 灯箱
  // - 打开：照片从它在网格里的位置放大到全屏；关闭（含下拉关闭）时缩回当前这张在网格里的位置。
  // - 翻页：5 张照片排成一条胶片带，左右拖动 1:1 跟手，松手时的速度交给弹簧。
  // - 点图片放大（以点击处为中心），拖动平移带惯性，越界有阻尼回弹；再点一下缩小。
  // - 键盘 ← → 翻页，Esc 先缩小再关闭，I 显示拍摄信息；触屏双指缩放；触控板捏合缩放、双指平移。
  // ======================================================================
  const lb = $('lightbox');
  const track = $('lbTrack');
  const GAP = 40; // 胶片带里相邻照片的间距
  const SLOTS = 5; // 当前 ±2 张，连续快速翻页时两侧也不会露空
  let list = [], pos = 0, isOpen = false, heroTile = null;

  const wrap = (k) => ((k % list.length) + list.length) % list.length;
  const pitch = () => innerWidth + GAP;

  const slides = Array.from({ length: SLOTS }, () => {
    const el = document.createElement('div');
    el.className = 'lb-slide';
    el.innerHTML = '<div class="lb-frame"><img class="lb-thumb" alt="" aria-hidden="true" draggable="false"><img class="lb-full" alt="" draggable="false"></div>';
    track.appendChild(el);
    const frame = el.firstChild;
    return { el, frame, thumb: frame.children[0], full: frame.children[1], ph: null, i: -1, g: null };
  });
  const cur = () => slides[2];

  // 照片在灯箱里的位置：上留关闭按钮，下留说明栏，两侧留翻页按钮
  function geom(p) {
    const vw = innerWidth, vh = innerHeight, small = vw <= 640;
    const side = small ? 0 : 72, top = small ? 48 : 56, bottom = small ? 72 : 64;
    const aw = vw - side * 2, ah = vh - top - bottom, r = p.w / p.h;
    const w = Math.min(aw, ah * r), h = w / r;
    return { left: (vw - w) / 2, top: top + (ah - h) / 2, w, h };
  }
  function place(sl) {
    const g = sl.g = geom(photos[sl.i]);
    Object.assign(sl.frame.style, { left: g.left + 'px', top: g.top + 'px', width: g.w + 'px', height: g.h + 'px' });
  }
  // 先显示占位（网格里已加载的缩略图，否则模糊色块），大图到了再淡入
  function fill(sl, i) {
    if (sl.i === i) return;
    sl.i = i;
    const p = photos[i];
    place(sl);
    sl.frame.style.transform = '';
    if (sl.ph) sl.ph.remove();
    sl.ph = placeholder(p.ph);
    sl.frame.prepend(sl.ph);
    const tileImg = tiles[i].querySelector('.tile-img img');
    sl.thumb.classList.remove('ready');
    sl.thumb.removeAttribute('src');
    if (tileImg.complete && tileImg.naturalWidth) { sl.thumb.src = p.src; sl.thumb.classList.add('ready'); }
    sl.full.classList.remove('loaded');
    sl.full.alt = p.title;
    sl.full.onload = () => sl.full.classList.add('loaded');
    sl.full.src = p.full || p.src;
    if (sl.full.complete && sl.full.naturalWidth) sl.full.classList.add('loaded');
  }
  function arrange() {
    slides.forEach((sl, k) => {
      fill(sl, list[wrap(pos + k - 2)]);
      sl.el.style.transform = `translate3d(${(k - 2) * pitch()}px,0,0)`;
      sl.el.style.visibility = list.length < 2 && k !== 2 ? 'hidden' : '';
    });
  }
  function caption() {
    const p = photos[list[pos]], e = p.exif || {};
    $('lbIndex').textContent = `${pos + 1} / ${list.length}`;
    $('lbTitle').textContent = p.title;
    $('lbPlace').textContent = p.place;
    $('lbExif').textContent = [e.camera, e.lens, e.focal, e.f, e.s && e.s + 's', e.iso && 'ISO ' + e.iso].filter(Boolean).join('   ');
  }

  // 胶片带的横向位移（0 = 当前照片居中）
  const ts = new Spring([0], ([x]) => { track.style.transform = x ? `translate3d(${x}px,0,0)` : ''; });

  // 当前照片的变换 [x, y, scale, o]；o 是背景和界面的不透明度（打开 / 关闭 / 下拉时变化）
  let heroClip = null; // 打开 / 关闭时的裁切量，见 tileTransform
  const fs = new Spring([0, 0, 1, 0], ([x, y, s, o]) => {
    const frame = cur().frame;
    frame.style.transform = x || y || s !== 1 ? `translate3d(${x}px,${y}px,0) scale(${s})` : '';
    const k = heroClip ? Math.min(1, Math.max(0, 1 - o / heroClip.o0)) : 0;
    frame.style.clipPath = k ? `inset(${heroClip.y * k}px ${heroClip.x * k}px)` : '';
    lb.style.setProperty('--o', o);
    lb.classList.toggle('zoomed', s > 1.01 && isOpen);
  });
  const FS_EPS = [0.5, 0.5, 0.001, 0.005];
  const z = () => ({ x: fs.x[0], y: fs.x[1], s: fs.x[2] });
  const zoomed = () => fs.x[2] > 1.01;

  // 放大后允许的平移范围：图比视口大时不露空白，比视口小时居中
  function bounds(s) {
    const g = cur().g, vw = innerWidth, vh = innerHeight;
    const cx = g.left + g.w / 2, cy = g.top + g.h / 2, w = g.w * s, h = g.h * s;
    const bx = w <= vw ? [vw / 2 - cx, vw / 2 - cx] : [vw - w / 2 - cx, w / 2 - cx];
    const by = h <= vh ? [vh / 2 - cy, vh / 2 - cy] : [vh - h / 2 - cy, h / 2 - cy];
    return { x: bx, y: by };
  }
  const clampTo = (v, [a, b]) => Math.min(b, Math.max(a, v));
  // 以屏幕上 (px, py) 为中心缩放到 s 时的平移量，这一点保持在手指 / 鼠标下面
  function zoomAt(s, px, py) {
    const g = cur().g, { x, y, s: s0 } = z();
    const cx = g.left + g.w / 2, cy = g.top + g.h / 2;
    const ux = (px - cx - x) / s0, uy = (py - cy - y) / s0;
    let nx = px - cx - ux * s, ny = py - cy - uy * s;
    if (s > 1) { const b = bounds(s); nx = clampTo(nx, b.x); ny = clampTo(ny, b.y); }
    return [nx, ny];
  }
  // 点击放大的倍数：放到大图原始像素，限制在 2–4 倍
  function tapScale() {
    const nw = cur().full.naturalWidth;
    return nw ? Math.min(4, Math.max(2, nw / cur().g.w)) : 2.5;
  }
  const maxScale = () => Math.max(5, tapScale());

  // 照片在网格中的位置，换算成当前照片的变换（打开 / 关闭的起点和终点）
  // opening：打开时裁切从 o = 0 到 1 逐渐放开；关闭时从当前的 o 收到 0
  function tileTransform(i, opening) {
    const r = tiles[i].querySelector('.tile-img').getBoundingClientRect();
    if (r.bottom < 0 || r.top > innerHeight || !r.width) return null;
    const g = cur().g;
    // 缩放到盖满缩略图；缩略图是裁切过的（方案 a）时，多出来的部分用 clip-path 裁掉，过程中逐渐放开
    const s = Math.max(r.width / g.w, r.height / g.h);
    const cx = Math.max(0, (g.w * s - r.width) / 2 / s), cy = Math.max(0, (g.h * s - r.height) / 2 / s);
    heroClip = cx > 0.5 || cy > 0.5 ? { x: cx, y: cy, o0: opening ? 1 : Math.max(0.01, fs.x[3]) } : null;
    return [r.left + r.width / 2 - (g.left + g.w / 2), r.top + r.height / 2 - (g.top + g.h / 2), s];
  }
  function setHero(i) {
    if (heroTile) heroTile.classList.remove('hero');
    heroTile = i == null ? null : tiles[i];
    if (heroTile) heroTile.classList.add('hero');
  }

  function openLightbox(i) {
    list = visible(); pos = list.indexOf(i);
    if (pos < 0) return;
    isOpen = true;
    lb.classList.remove('closing', 'dragging');
    lb.classList.add('open'); lb.setAttribute('aria-hidden', 'false');
    document.documentElement.classList.add('lb-lock');
    slides.forEach((sl) => (sl.i = -1));
    ts.jump([0]);
    arrange();
    caption();
    const from = tileTransform(i, true);
    setHero(i);
    fs.jump(from ? [...from, 0] : [0, 24, 0.96, 0]);
    fs.to([0, 0, 1, 1], { duration: 0.5, eps: FS_EPS, done: () => { heroClip = null; if (isOpen) setHero(null); } });
  }

  // velocity：下拉松手时的速度，接着往网格里飞
  function close(velocity) {
    if (!isOpen) return;
    isOpen = false;
    lb.classList.add('closing'); lb.classList.remove('dragging', 'zoomed');
    lb.setAttribute('aria-hidden', 'true');
    ts.stop();
    const i = list[pos];
    // 当前照片不在可视范围（翻了很多张）时，先把网格滚到它那里，再缩回去
    const r = tiles[i].querySelector('.tile-img').getBoundingClientRect();
    if (r.bottom < 60 || r.top > innerHeight - 20) {
      scrollTo({ top: scrollY + r.top - (innerHeight - r.height) / 2, behavior: 'instant' });
    }
    // 胶片带还没停稳时，把剩下的位移并进照片的位移，保证位置连续
    const tx = ts.x[0];
    if (tx) { const x = fs.x.slice(); x[0] += tx; ts.jump([0]); fs.jump(x); }
    const to = tileTransform(i);
    setHero(i);
    const v = velocity ? [velocity[0], velocity[1], 0, 0] : undefined;
    fs.to(to ? [...to, 0] : [fs.x[0], fs.x[1] + 24, 0.96, 0], {
      duration: 0.45, velocity: v, eps: FS_EPS,
      done: () => {
        if (isOpen) return;
        lb.classList.remove('open', 'closing');
        document.documentElement.classList.remove('lb-lock');
        setHero(null);
        heroClip = null;
      },
    });
  }

  // 翻页：pos 立即更新，胶片带的位移同步补偿，视觉上不跳，然后弹簧滑到新位置。
  // 连按时每次都在当前速度上继续，不会丢步也不会卡顿。
  function go(dir, velocity = 0) {
    if (!isOpen) return;
    if (list.length < 2) return ts.to([0], { velocity: [velocity], bounce: 0.15, duration: 0.45 });
    if (zoomed() || fs.running) fs.jump([0, 0, 1, 1]);
    pos = wrap(pos + dir);
    if (dir > 0) slides.push(slides.shift()); else slides.unshift(slides.pop());
    const p = pitch();
    const x = Math.max(-1.5 * p, Math.min(1.5 * p, ts.x[0] + dir * p));
    const v = velocity || ts.v[0];
    ts.jump([x]);
    arrange();
    fs.jump([0, 0, 1, 1]);
    caption();
    ts.to([0], { velocity: [v], duration: 0.45, eps: [0.5] });
  }

  function toggleInfo() {
    const on = lb.classList.toggle('info');
    $('lbInfo').setAttribute('aria-pressed', on);
  }

  $('lbClose').onclick = () => close();
  $('lbPrev').onclick = () => go(-1);
  $('lbNext').onclick = () => go(1);
  $('lbInfo').onclick = toggleInfo;
  document.addEventListener('keydown', (e) => {
    if (!isOpen) return;
    if (e.key === 'Escape') zoomed() ? fs.to([0, 0, 1, 1], { eps: FS_EPS }) : close();
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'i' || e.key === 'I') toggleInfo();
  });
  addEventListener('resize', () => {
    if (!isOpen) return;
    // 窗口大小变了：动画直接走到终点（保留收尾回调），再按新尺寸重新摆放
    if (fs.running) fs.finish();
    if (ts.running) ts.finish();
    slides.forEach(place);
    arrange();
    ts.jump([0]);
    fs.jump([0, 0, 1, 1]);
  });

  // ---- 指针：鼠标和触屏共用 ----
  // 一根手指 / 鼠标：移动 < 6px 算点击；放大时拖动 = 平移；未放大时横向 = 翻页，向下 = 关闭。
  // 两根手指：缩放。
  const ptrs = new Map();
  let gst = null;
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  // 最近约 80ms 的移动算松手速度（px/s）
  function velocityOf(hist) {
    const b = hist[hist.length - 1];
    if (!b) return [0, 0];
    let a = hist[0];
    for (const h of hist) if (b.t - h.t <= 80) { a = h; break; }
    const dt = (b.t - a.t) / 1000;
    return dt > 0 ? [(b.x - a.x) / dt, (b.y - a.y) / dt] : [0, 0];
  }

  lb.addEventListener('pointerdown', (e) => {
    if (!isOpen || e.button !== 0) return;
    if (e.target.closest('button, .lb-bar')) return;
    try { lb.setPointerCapture(e.pointerId); } catch (_) { /* 指针已失效 */ }
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (ptrs.size === 2) {
      ts.to([0], { duration: 0.35 });
      fs.stop();
      const [a, b] = [...ptrs.values()];
      gst = { type: 'pinch', d0: dist(a, b), s0: fs.x[2], m: mid(a, b) };
      lb.classList.add('dragging');
    } else if (ptrs.size === 1) {
      // 动画进行中被按住：停在当前位置，从这里继续跟手
      ts.stop(); fs.stop();
      gst = {
        type: 'tap', x0: e.clientX, y0: e.clientY, fx: fs.x[0], fy: fs.x[1], tx: ts.x[0],
        onImg: !!e.target.closest('.lb-frame'), hist: [{ x: e.clientX, y: e.clientY, t: e.timeStamp }],
      };
    }
  });

  lb.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!gst) return;
    if (gst.type === 'pinch') {
      if (ptrs.size < 2) return;
      const [a, b] = [...ptrs.values()];
      const m = mid(a, b);
      fs.x[0] += m.x - gst.m.x; fs.x[1] += m.y - gst.m.y; gst.m = m; // 跟随两指中点移动
      const s = Math.min(maxScale(), Math.max(0.8, gst.s0 * dist(a, b) / gst.d0));
      fs.jump([...zoomAt(s, m.x, m.y), s, 1]);
      return;
    }
    const dx = e.clientX - gst.x0, dy = e.clientY - gst.y0;
    gst.hist.push({ x: e.clientX, y: e.clientY, t: e.timeStamp });
    if (gst.hist.length > 12) gst.hist.shift();
    if (gst.type === 'tap') {
      if (Math.hypot(dx, dy) < 6) return;
      gst.type = zoomed() ? 'pan' : Math.abs(dx) >= Math.abs(dy) ? 'swipe' : dy > 0 ? 'pull' : 'none';
      lb.classList.add('dragging');
    }
    if (gst.type === 'pan') {
      // 越界部分打折（橡皮筋），松手后弹回
      const b = bounds(fs.x[2]);
      const rx = gst.fx + dx, ry = gst.fy + dy;
      const cx = clampTo(rx, b.x), cy = clampTo(ry, b.y);
      fs.jump([cx + rubber(rx - cx, innerWidth), cy + rubber(ry - cy, innerHeight), fs.x[2], 1]);
    } else if (gst.type === 'swipe') {
      const x = gst.tx + dx;
      ts.jump([list.length < 2 ? rubber(x, innerWidth) : x]);
    } else if (gst.type === 'pull') {
      // 照片 1:1 跟手，越往下越小，背景越透，露出后面的网格
      const d = Math.max(0, dy);
      const k = Math.min(1, d / (innerHeight * 0.6));
      fs.jump([gst.fx + dx, gst.fy + (dy < 0 ? rubber(dy, innerHeight) : dy), 1 - k * 0.3, 1 - k]);
    }
  });

  function pointerEnd(e) {
    if (!ptrs.delete(e.pointerId)) return;
    if (!ptrs.size) lb.classList.remove('dragging');
    if (!gst) return;
    if (gst.type === 'pinch') {
      if (ptrs.size === 1) { // 抬起一根手指后接着平移
        const [p] = [...ptrs.values()];
        gst = { type: 'pan', x0: p.x, y0: p.y, fx: fs.x[0], fy: fs.x[1], hist: [] };
        return;
      }
      gst = null;
      if (fs.x[2] < 1.05) fs.to([0, 0, 1, 1], { eps: FS_EPS });
      else {
        const s = Math.min(fs.x[2], maxScale()), b = bounds(s);
        fs.to([clampTo(fs.x[0], b.x), clampTo(fs.x[1], b.y), s, 1], { eps: FS_EPS });
      }
      return;
    }
    if (ptrs.size) return;
    const g = gst; gst = null;
    const [vx, vy] = velocityOf(g.hist);
    if (e.type === 'pointercancel') {
      ts.to([0]);
      if (!zoomed()) fs.to([0, 0, 1, 1], { eps: FS_EPS });
      return;
    }
    const dx = e.clientX - g.x0, dy = e.clientY - g.y0;

    if (g.type === 'tap') {
      // 按住时打断了翻页 / 打开动画：点一下就让它们走完
      const settled = fs.x[3] > 0.99 && Math.abs(fs.x[2] - 1) < 0.01;
      if (ts.x[0]) ts.to([0]);
      if (zoomed() || !settled) fs.to([0, 0, 1, 1], { eps: FS_EPS });
      else if (g.onImg) { const s = tapScale(); fs.to([...zoomAt(s, e.clientX, e.clientY), s, 1], { eps: FS_EPS }); }
      else if (!ts.x[0]) close();
    } else if (g.type === 'pan') {
      // 惯性：按松手速度往前滑一段（类似滚动的减速），再落到边界以内；越界时自然弹回
      const s = fs.x[2], b = bounds(s);
      const tx = clampTo(fs.x[0] + vx * 0.3, b.x), ty = clampTo(fs.x[1] + vy * 0.3, b.y);
      fs.to([tx, ty, s, 1], { duration: 0.6, velocity: [vx, vy, 0, 0], eps: FS_EPS });
    } else if (g.type === 'swipe') {
      const far = Math.abs(dx) > Math.min(120, innerWidth * 0.2);
      const fast = Math.abs(dx) > 40 && Math.abs(vx) > 450 && Math.sign(vx) === Math.sign(dx);
      if (list.length > 1 && (far || fast)) go(dx < 0 ? 1 : -1, vx);
      else ts.to([0], { velocity: [vx], duration: 0.45, bounce: list.length < 2 ? 0.15 : 0 });
    } else if (g.type === 'pull') {
      const projected = dy + vy * 0.2;
      if (projected > innerHeight * 0.18 && vy > -200) close([vx, vy]);
      else fs.to([0, 0, 1, 1], { velocity: [vx, vy, 0, 0], bounce: 0.12, eps: FS_EPS });
    } else if (g.type === 'none') {
      fs.to([0, 0, 1, 1], { eps: FS_EPS });
    }
  }
  lb.addEventListener('pointerup', pointerEnd);
  lb.addEventListener('pointercancel', pointerEnd);

  // 触控板：捏合（浏览器报告为 Ctrl + 滚轮）缩放，放大后双指滑动平移
  lb.addEventListener('wheel', (e) => {
    if (!isOpen) return;
    e.preventDefault();
    if (e.ctrlKey) {
      const s = Math.min(maxScale(), Math.max(1, fs.x[2] * Math.exp(-e.deltaY * 0.01)));
      if (s <= 1.01) fs.jump([0, 0, 1, 1]); else fs.jump([...zoomAt(s, e.clientX, e.clientY), s, 1]);
    } else if (zoomed()) {
      const b = bounds(fs.x[2]);
      fs.jump([clampTo(fs.x[0] - e.deltaX, b.x), clampTo(fs.x[1] - e.deltaY, b.y), fs.x[2], 1]);
    }
  }, { passive: false });

})();
