(function () {
  const $ = (id) => document.getElementById(id);
  const pad = (n) => String(n).padStart(2, '0');
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const META = ['camera', 'lens', 'focal', 'aperture', 'shutter', 'iso', 'takenAt'];

  let photos = [];
  let editing = null;

  // ---------- API ----------
  async function api(method, url, body) {
    const opt = { method, headers: {} };
    if (body instanceof FormData) opt.body = body;
    else if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
    const r = await fetch(url, opt);
    const data = await r.json().catch(() => ({}));
    if (r.status === 401 && url !== '/api/admin/login') { showLogin(); throw new Error('Not logged in'); }
    if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
    return data;
  }

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2200);
  }

  // ---------- Login ----------
  function showLogin() {
    $('loginView').hidden = false; $('libraryView').hidden = true; $('logout').hidden = true; $('siteBtn').hidden = true;
    $('password').focus();
  }
  async function showLibrary() {
    $('loginView').hidden = true; $('libraryView').hidden = false; $('logout').hidden = false; $('siteBtn').hidden = false;
    await load();
  }
  $('loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('loginError').textContent = '';
    try {
      await api('POST', '/api/admin/login', { password: $('password').value });
      $('password').value = '';
      showLibrary();
    } catch (err) { $('loginError').textContent = err.message; }
  });
  $('logout').onclick = async () => { await api('POST', '/api/admin/logout').catch(() => {}); showLogin(); };

  // ---------- Library ----------
  async function load() {
    photos = await api('GET', '/api/admin/photos');
    render();
  }

  function render() {
    $('count').textContent = `${photos.length} ${photos.length === 1 ? 'photo' : 'photos'}`;

    // 类别功能暂时去掉：不再筛选，也不显示类别（数据库里的值保留不动）
    $('empty').hidden = photos.length > 0;
    $('cards').innerHTML = photos.map((p, i) => {
      return `
      <figure class="card${p.published ? '' : ' off'}" data-id="${p.id}">
        <div class="ph">
          <img src="/uploads/thumb/${esc(p.file)}" alt="" loading="lazy" draggable="false">
          ${p.published ? '' : '<span class="badge">Hidden</span>'}
        </div>
        <figcaption class="cap">
          <span class="t"><span class="n">${pad(i + 1)}</span>${esc(p.title || 'Untitled')}</span>
        </figcaption>
        <div class="sub">${esc(p.camera || '—')}</div>
      </figure>`;
    }).join('');
  }

  $('cards').addEventListener('click', (e) => {
    if (sort.suppressClick) return;
    const c = e.target.closest('.card'); if (c) openEditor(+c.dataset.id);
  });

  // ---------- Drag to reorder ----------
  // Pointer-based: the picked-up card stays solid and follows the pointer,
  // the others slide out of the way, and an empty tile marks where it will land.
  const EASE = 'cubic-bezier(.2,.7,.2,1)';
  const sort = { suppressClick: false };
  const grid = $('cards');
  let s = null; // active gesture

  const cardsEls = () => [...grid.children];
  const order = () => cardsEls().map((el) => +el.dataset.id);

  // Move DOM and animate every other card from where it was to where it is now (FLIP).
  function flip(mutate) {
    const els = cardsEls().filter((el) => el !== s.slot);
    const first = new Map(els.map((el) => [el, el.getBoundingClientRect()]));
    els.forEach((el) => el.getAnimations().forEach((a) => a.cancel()));
    mutate();
    measure();
    for (const el of els) {
      const a = first.get(el), b = el.getBoundingClientRect();
      const dx = a.left - b.left, dy = a.top - b.top;
      if (dx || dy) el.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 260, easing: EASE });
    }
  }
  // Layout boxes in page coordinates, without any running animation.
  function measure() {
    s.boxes = cardsEls().map((el) => {
      const r = el.getBoundingClientRect();
      return { el, top: r.top + scrollY, left: r.left + scrollX, bottom: r.bottom + scrollY, right: r.right + scrollX };
    });
  }

  function start() {
    const el = s.card, r = el.getBoundingClientRect();
    s.started = true;
    s.before = order();
    s.dx = s.x - r.left; s.dy = s.y - r.top;
    const ghost = el.cloneNode(true);
    ghost.classList.add('ghost');
    Object.assign(ghost.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    document.body.appendChild(ghost);
    s.ghost = ghost; s.slot = el;
    el.classList.add('slot');
    grid.classList.add('sorting');
    document.documentElement.classList.add('grabbing');
    measure();
    requestAnimationFrame(() => ghost.classList.add('lifted'));
    s.raf = requestAnimationFrame(tick);
  }

  function hit() {
    const px = s.x + scrollX, py = s.y + scrollY;
    const b = s.boxes.find((b) => px >= b.left && px <= b.right && py >= b.top && py <= b.bottom);
    if (!b || b.el === s.slot) return;
    const els = cardsEls(), to = els.indexOf(b.el), from = els.indexOf(s.slot);
    flip(() => (to > from ? b.el.after(s.slot) : b.el.before(s.slot)));
  }

  // Follow the pointer and scroll the page when it nears the top or bottom edge.
  function tick() {
    if (!s || !s.started) return;
    s.ghost.style.translate = `${s.x - s.dx - parseFloat(s.ghost.style.left)}px ${s.y - s.dy - parseFloat(s.ghost.style.top)}px`;
    const edge = 70, h = innerHeight;
    const v = s.y < edge ? -(edge - s.y) / 4 : s.y > h - edge ? (s.y - (h - edge)) / 4 : 0;
    if (v) scrollBy(0, v);
    hit();
    s.raf = requestAnimationFrame(tick);
  }

  function finish(cancel) {
    const g = s; s = null;
    cancelAnimationFrame(g.raf);
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    clearTimeout(g.hold);
    if (!g.started) return;

    sort.suppressClick = true;
    setTimeout(() => (sort.suppressClick = false), 0);

    if (cancel) {
      s = g;
      const byId = new Map(cardsEls().map((el) => [+el.dataset.id, el]));
      flip(() => g.before.forEach((id) => grid.appendChild(byId.get(id))));
      s = null;
    }
    // Settle the ghost into the empty tile, then swap back to the real card.
    const r = g.slot.getBoundingClientRect();
    const ghost = g.ghost;
    ghost.classList.add('settling');
    ghost.classList.remove('lifted');
    ghost.style.translate = `${r.left - parseFloat(ghost.style.left)}px ${r.top - parseFloat(ghost.style.top)}px`;
    let settled = false;
    const done = () => {
      if (settled) return; settled = true;
      ghost.remove();
      g.slot.classList.remove('slot');
      grid.classList.remove('sorting');
      document.documentElement.classList.remove('grabbing');
      const after = order();
      if (after.join() === g.before.join()) return; // dropped back where it was: nothing to save
      const byId = new Map(photos.map((p) => [p.id, p]));
      photos = after.map((id) => byId.get(id));
      render();
      api('PUT', '/api/admin/order', { ids: after }).then(() => toast('Order saved'), (err) => { toast(err.message); load(); });
    };
    ghost.addEventListener('transitionend', (e) => e.propertyName === 'translate' && done());
    setTimeout(done, 400);
  }

  function onMove(e) {
    if (!s || e.pointerId !== s.id) return;
    s.x = e.clientX; s.y = e.clientY;
    if (!s.started) {
      const moved = Math.hypot(s.x - s.x0, s.y - s.y0) > 6;
      if (s.touch) { if (moved) finish(); return; } // touch: moving before the long-press means scroll
      if (moved) start();
    }
    if (s.started) hit();
  }
  const onUp = (e) => s && e.pointerId === s.id && finish(false);
  const onCancel = (e) => s && e.pointerId === s.id && finish(true);

  grid.addEventListener('pointerdown', (e) => {
    const card = e.target.closest('.card');
    if (!card || s || e.button !== 0) return;
    s = { id: e.pointerId, card, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch' };
    if (s.touch) s.hold = setTimeout(() => s && !s.started && start(), 320);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  });
  // Stop the page scrolling under a finger that is dragging a card.
  grid.addEventListener('touchmove', (e) => { if (s && s.started) e.preventDefault(); }, { passive: false });
  grid.addEventListener('contextmenu', (e) => { if (s) e.preventDefault(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && s && s.started) finish(true); });

  // ---------- Upload ----------
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault(); drop.classList.add('over');
  }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', (e) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault(); upload([...e.dataTransfer.files]);
  });
  $('fileInput').addEventListener('change', (e) => { upload([...e.target.files]); e.target.value = ''; });

  async function upload(files) {
    const items = files.map((f) => {
      const li = document.createElement('li');
      li.className = 'busy';
      li.innerHTML = `<span class="name">${esc(f.name)}</span><span class="st">Waiting</span>`;
      $('queue').prepend(li);
      return { f, li };
    });
    // At most 2 uploads at a time
    let next = 0, ok = 0;
    const added = []; // 按选择顺序记下新照片；两路并发，服务端的入库顺序可能和选择顺序不同
    async function worker() {
      while (next < items.length) {
        const i = next++;
        const { f, li } = items[i];
        const st = li.querySelector('.st');
        st.textContent = 'Uploading';
        try {
          const fd = new FormData(); fd.append('file', f);
          const p = await api('POST', '/api/admin/photos', fd);
          added[i] = p;
          photos.push(p); render();
          li.className = 'ok';
          st.textContent = [p.camera, p.lens].filter(Boolean).join(' · ') || 'Done (no EXIF)';
          ok++;
        } catch (err) {
          li.className = 'err'; st.textContent = err.message;
        }
      }
    }
    await Promise.all([worker(), worker()]);
    // 先完成的先入库：如果和选择顺序不一致，把这批照片按选择顺序重排到末尾
    const fresh = added.filter(Boolean);
    const want = photos.filter((p) => !fresh.includes(p)).concat(fresh);
    if (want.some((p, i) => p !== photos[i])) {
      photos.splice(0, photos.length, ...want); render();
      try { await api('PUT', '/api/admin/order', { ids: want.map((p) => p.id) }); }
      catch (err) { toast(err.message); load(); }
    }
    if (ok) toast(`Uploaded ${ok} ${ok === 1 ? 'photo' : 'photos'}`);
    setTimeout(() => items.forEach(({ li }) => li.classList.contains('ok') && li.remove()), 6000);
  }

  // ---------- Edit ----------
  const form = $('editForm');

  function openEditor(id) {
    const p = photos.find((x) => x.id === id); if (!p) return;
    editing = p;
    $('dIndex').textContent = `No.${pad(photos.indexOf(p) + 1)} · ${p.w}×${p.h}`;
    $('dImg').src = `/uploads/large/${p.file}`;
    fill(p);
    $('dStatus').textContent = '';
    $('drawer').classList.add('open'); $('drawer').setAttribute('aria-hidden', 'false');
    $('scrim').classList.add('open');
  }
  function closeEditor() {
    editing = null;
    $('drawer').classList.remove('open'); $('drawer').setAttribute('aria-hidden', 'true');
    $('scrim').classList.remove('open');
  }
  function fill(p) {
    for (const k of ['title', 'place', ...META]) form.elements[k].value = p[k] || '';
    form.elements.published.checked = p.published;
    showExifHints(p);
  }
  // Show the original EXIF value under a field when it has been changed
  function showExifHints(p) {
    form.querySelectorAll('small[data-exif]').forEach((s) => {
      const k = s.dataset.exif, orig = (p.exif && p.exif[k]) || '';
      const cur = form.elements[k].value.trim();
      s.innerHTML = cur !== orig ? `EXIF: ${esc(orig || '(none)')}<button type="button" data-k="${k}">Restore</button>` : '';
    });
  }
  form.addEventListener('input', () => editing && showExifHints(editing));
  form.addEventListener('click', (e) => {
    const b = e.target.closest('small button'); if (!b || !editing) return;
    form.elements[b.dataset.k].value = editing.exif[b.dataset.k] || '';
    showExifHints(editing);
  });

  function replace(p) {
    const i = photos.findIndex((x) => x.id === p.id);
    if (i >= 0) photos[i] = p;
    editing = p; render();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault(); if (!editing) return;
    const body = { published: form.elements.published.checked };
    for (const k of ['title', 'place', ...META]) body[k] = form.elements[k].value;
    body.series = editing.series || ''; // 类别暂时不在后台编辑，保存时原样带回，免得被清空
    try {
      replace(await api('PUT', `/api/admin/photos/${editing.id}`, body));
      fill(editing);
      $('dStatus').textContent = 'Saved · ' + new Date().toLocaleTimeString();
      toast('Saved');
    } catch (err) { $('dStatus').textContent = err.message; }
  });

  $('dReset').onclick = async () => {
    if (!editing) return;
    try {
      replace(await api('POST', `/api/admin/photos/${editing.id}/reset-exif`));
      fill(editing); toast('Reset to EXIF values');
    } catch (err) { $('dStatus').textContent = err.message; }
  };

  $('dDelete').onclick = async () => {
    if (!editing) return;
    if (!confirm(`Delete "${editing.title || 'Untitled'}"? The original, large and thumbnail files will be removed. This can't be undone.`)) return;
    try {
      await api('DELETE', `/api/admin/photos/${editing.id}`);
      photos = photos.filter((x) => x.id !== editing.id);
      closeEditor(); render(); toast('Deleted');
    } catch (err) { $('dStatus').textContent = err.message; }
  };

  $('dClose').onclick = closeEditor;
  $('scrim').onclick = () => { closeEditor(); closeSite(); };
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (editing) closeEditor();
    else if ($('siteDrawer').classList.contains('open')) closeSite();
  });

  // ---------- Site：前台显示的文字和链接 ----------
  const siteForm = $('siteForm');
  const SITE_FIELDS = ['avatar', 'wordmark', 'name', 'about', 'title', 'description'];
  // 头像预览：改网址时跟着变，地址打不开就先藏起来
  const preview = $('avatarPreview');
  const showPreview = () => { const v = siteForm.elements.avatar.value.trim(); if (v) preview.src = v; else preview.removeAttribute('src'); };
  preview.onerror = () => preview.removeAttribute('src');
  siteForm.elements.avatar.addEventListener('input', showPreview);
  function linkRow(l = { label: '', url: '' }) {
    const row = document.createElement('div');
    row.className = 'link-row';
    row.innerHTML = `
      <label class="field"><span>Label</span><input class="l-label" maxlength="40" placeholder="Instagram"></label>
      <label class="field"><span>URL</span><input class="l-url" maxlength="500" placeholder="https://… or an email address"></label>
      <button type="button" class="nav-btn link-del">Remove</button>`;
    row.querySelector('.l-label').value = l.label || '';
    row.querySelector('.l-url').value = l.url || '';
    return row;
  }
  async function openSite() {
    closeEditor();
    try {
      const s = await api('GET', '/api/site');
      for (const k of SITE_FIELDS) siteForm.elements[k].value = s[k] || '';
      showPreview();
      $('linksEdit').replaceChildren(...(s.links || []).map(linkRow));
      $('sStatus').textContent = '';
      $('siteDrawer').classList.add('open'); $('siteDrawer').setAttribute('aria-hidden', 'false');
      $('scrim').classList.add('open');
    } catch (err) { toast(err.message); }
  }
  function closeSite() {
    $('siteDrawer').classList.remove('open'); $('siteDrawer').setAttribute('aria-hidden', 'true');
    if (!editing) $('scrim').classList.remove('open');
  }
  $('siteBtn').onclick = openSite;
  $('sClose').onclick = closeSite;
  $('addLink').onclick = () => {
    const row = linkRow();
    $('linksEdit').append(row);
    row.querySelector('input').focus();
  };
  $('linksEdit').addEventListener('click', (e) => {
    const b = e.target.closest('.link-del'); if (b) b.closest('.link-row').remove();
  });
  siteForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {};
    for (const k of SITE_FIELDS) body[k] = siteForm.elements[k].value;
    body.links = [...$('linksEdit').children].map((r) => ({
      label: r.querySelector('.l-label').value, url: r.querySelector('.l-url').value,
    }));
    try {
      const s = await api('PUT', '/api/admin/site', body);
      $('linksEdit').replaceChildren(...s.links.map(linkRow)); // 显示服务器整理后的结果（比如邮箱自动补上 mailto:）
      $('sStatus').textContent = 'Saved · ' + new Date().toLocaleTimeString();
      toast('Saved');
    } catch (err) { $('sStatus').textContent = err.message; }
  });

  const bar = document.querySelector('.topbar');
  addEventListener('scroll', () => bar.classList.toggle('scrolled', scrollY > 8), { passive: true });

  // ---------- Start ----------
  fetch('/api/admin/me').then((r) => (r.ok ? showLibrary() : showLogin())).catch(showLogin);
})();
