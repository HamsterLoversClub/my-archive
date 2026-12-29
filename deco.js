'use strict';
/* ---------- 색상 ---------- */
const Theme = (() => {
  const DEFAULT = { main: '#7763ac', sub: '#20202b' };
  const PRESETS = [
    ['라벤더', DEFAULT.main, DEFAULT.sub], ['딸기우유', '#c9446c', '#fbe3e9'], ['민트', '#23806c', '#d9efe7'], ['하늘', '#3373b8', '#16283f'],
    ['버터', '#f2c14e', '#fff4d2'], ['햄스터', '#b0692f', '#f6e6d0'], ['초코', '#8a5a44', '#2e211d'], ['흑백', '#3a3a40', '#ececef'],
  ];
  const ok = c => /^#[0-9a-f]{6}$/i.test(c);
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const hex = c => '#' + c.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  const mix = (a, b, t) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * t)); };
  const lum = h => { const [r, g, b] = rgb(h).map(v => (v /= 255) <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b; };
  const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); };
  const inkOn = bg => contrast('#ffffff', bg) >= 4 ? '#ffffff' : '#25222e';
  // 배경 위에서 읽힐 때까지 글자색을 어둡게(또는 밝게) 한다
  const readable = (c, bg, min = 4.6) => { const to = inkOn(bg) === '#ffffff' ? '#ffffff' : '#000000'; for (let t = 0; t <= 1; t += .06) { const m = mix(c, to, t); if (contrast(m, bg) >= min) return m; } return to; };
  const VARS = ['accent', 'accent-d', 'on-accent', 'accent-ink', 'accent-2', 'tint', 'soft', 'edge', 'ring', 'hover', 'side', 'side-ink', 'side-mute', 'side-on', 'side-on-ink', 'side-accent', 'side-hover', 'side-warn', 'side-line'];
  let last;

  function apply(t) {
    const main = ok(t?.main) ? t.main : DEFAULT.main, sub = ok(t?.sub) ? t.sub : DEFAULT.sub, key = main + sub;
    if (key === last) return;
    last = key;
    const css = document.documentElement.style;
    VARS.forEach(v => css.removeProperty('--' + v)); // 기본색은 style.css의 값을 그대로 쓴다
    document.querySelector('meta[name=theme-color]').content = sub;
    if (key.toLowerCase() === DEFAULT.main + DEFAULT.sub) return;
    const tint = mix('#ffffff', main, .15), on = mix(sub, main, .32), ink = inkOn(sub), val = {
      accent: main, 'accent-d': mix(main, inkOn(main) === '#ffffff' ? '#000000' : '#ffffff', .14), 'on-accent': inkOn(main), 'accent-ink': readable(main, tint),
      'accent-2': mix(main, '#ffffff', .22), tint, soft: mix('#ffffff', main, .07), edge: mix('#ffffff', main, .42), ring: readable(main, '#ffffff', 3), hover: main + '1f',
      side: sub, 'side-ink': mix(ink, sub, .1), 'side-mute': readable(mix(ink, sub, .4), sub), 'side-on': on, 'side-on-ink': inkOn(on),
      'side-accent': readable(main, sub), 'side-hover': ink + '12', 'side-warn': readable('#d08a2c', sub), 'side-line': contrast(main, sub) < 1.35 ? ink + '55' : 'transparent',
    };
    for (const v of VARS) css.setProperty('--' + v, val[v]);
  }
  const clean = t => ({ main: ok(t?.main) ? t.main : '', sub: ok(t?.sub) ? t.sub : '' });
  return { DEFAULT, PRESETS, apply, clean, ok };
})();

/* ---------- 스티커 ----------
   {id, src, x, y, size, mx, my, msize, rot} : x는 화면 너비의 %, y는 맨 위에서의 px (둘 다 스티커 중심).
   컴퓨터와 휴대폰은 화면 모양이 달라 위치와 크기를 따로 둔다(mx, my, msize). src는 기본 그림 이름 또는 내 이미지 id. */
const Deco = (() => {
  const MAX = 80, MAX_PICS = 24, MIN_SIZE = 28, MAX_SIZE = 400;
  const phone = matchMedia('(max-width:760px)');
  let on = false, list = [], pics = [], sel = null, timer, drag = null;
  const num = (v, lo, hi, d) => Number.isFinite(+v) && v !== null && v !== undefined && v !== '' ? Math.min(hi, Math.max(lo, +v)) : d;
  const pos = s => phone.matches ? [s.mx ?? s.x, s.my ?? s.y] : [s.x ?? s.mx, s.y ?? s.my];
  const move = (s, x, y) => { x = num(x, 0, 100, 50); y = num(y, 0, 20000, 100); if (phone.matches) { s.mx = x; s.my = y; } else { s.x = x; s.y = y; } };
  // 크기도 기기별로 기억한다. 휴대폰에서 아직 정하지 않았으면 컴퓨터 크기의 70%로 보여 준다.
  const sizeOf = s => phone.matches ? s.msize ?? Math.max(MIN_SIZE, Math.round(s.size * .7)) : s.size ?? Math.min(MAX_SIZE, Math.round(s.msize / .7));
  const resize = (s, v) => { v = Math.round(num(v, MIN_SIZE, MAX_SIZE, 90)); if (phone.matches) s.msize = v; else s.size = v; };
  const srcOf = s => STICKERS[s.src]?.src || pics.find(p => p.id === s.src)?.data;
  const nameOfS = s => STICKERS[s.src]?.name || '내 이미지';

  function clean(d) {
    const pic = (Array.isArray(d?.pics) ? d.pics : []).filter(p => /^p[a-z0-9]+$/.test(p?.id) && typeof p.data === 'string' && p.data.length < 400000 && /^data:image\/(webp|png);base64,[A-Za-z0-9+/=]+$/.test(p.data)).slice(0, MAX_PICS).map(p => ({ id: p.id, data: p.data }));
    const opt = (v, hi) => num(v, 0, hi, undefined);
    return {
      pics: pic,
      stickers: (Array.isArray(d?.stickers) ? d.stickers : []).filter(s => s && /^[a-z0-9]+$/.test(s.id) && (Object.hasOwn(STICKERS, s.src) || pic.some(p => p.id === s.src))).slice(0, MAX)
        .map(s => ({ id: s.id, src: s.src, x: opt(s.x, 100), y: opt(s.y, 20000), mx: opt(s.mx, 100), my: opt(s.my, 20000), size: num(s.size, MIN_SIZE, MAX_SIZE, s.msize ? undefined : 90), msize: num(s.msize, MIN_SIZE, MAX_SIZE, undefined), rot: num(s.rot, -360, 360, 0) })),
    };
  }

  function draw() {
    if (!on) { const c = clean(names); list = c.stickers; pics = c.pics; }
    const layer = $('#stickers'), focus = layer.contains(document.activeElement);
    layer.innerHTML = list.map(s => {
      const [x = 50, y = 100] = pos(s), size = sizeOf(s), h = size / 2;
      const style = `width:${size}px;height:${size}px;left:clamp(0px,calc(${x}% - ${h}px),calc(100% - ${size}px));top:clamp(0px,${y - h}px,calc(100% - ${size}px));transform:rotate(${s.rot}deg)`;
      return on ? `<button type="button" class="stk${s.id === sel ? ' sel' : ''}" data-stk="${s.id}" style="${style}" aria-label="${nameOfS(s)} 스티커"><img alt="" draggable="false" src="${srcOf(s)}">${s.id === sel ? '<span class="grip" data-grip></span>' : ''}</button>`
        : `<span class="stk" style="${style}"><img alt="" src="${srcOf(s)}"></span>`;
    }).join('');
    if (on && focus && sel) layer.querySelector(`[data-stk="${sel}"]`)?.focus({ preventScroll: true });
    if (!on) return;
    $('#stkTools').querySelectorAll('button').forEach(b => { b.disabled = !sel; });
    const cur = list.find(s => s.id === sel), size = $('#stkSize');
    size.disabled = !cur;
    if (cur) size.value = sizeOf(cur);
    $('#stkSizeText').textContent = cur ? sizeOf(cur) + 'px' : '스티커를 골라 주세요';
  }
  function drawTray() {
    $('#stkPick').innerHTML = `<button type="button" class="mine" data-act="stkUpload">${icon('plus')}<span>이미지 추가</span></button>`
      + pics.map(p => `<span class="pic1"><button type="button" data-stk-add="${p.id}" aria-label="내 이미지 스티커 붙이기"><img alt="" src="${p.data}"></button><button type="button" class="rm" data-stk-pic="${p.id}" aria-label="내 이미지 목록에서 빼기">${icon('x')}</button></span>`).join('')
      + (pics.length ? '' : '<p class="hint">아직 스티커가 없어요. 내 이미지를 추가해 보세요.</p>');
  }
  const changed = () => { draw(); clearTimeout(timer); timer = setTimeout(save, 700); };
  async function save() {
    clearTimeout(timer); timer = null;
    try { await saveSettings({ stickers: list, pics }); return true; } catch (e) { toast(failMsg(e)); return false; }
  }

  function open() {
    const c = clean(names);
    list = c.stickers; pics = c.pics; sel = null; on = true;
    document.body.classList.remove('nav-open');
    document.body.classList.add('deco');
    $('#tray').hidden = false;
    drawTray(); draw();
  }
  async function close() {
    if (!on || (timer && !await save())) return;
    on = false; sel = null;
    document.body.classList.remove('deco');
    $('#tray').hidden = true;
    draw();
  }
  function add(src) {
    if (list.length >= MAX) return toast(`스티커는 ${MAX}개까지 붙일 수 있어요.`);
    const r = $('#stickers').getBoundingClientRect(), room = innerHeight - $('#tray').offsetHeight;
    const s = { id: uid(), src, rot: Math.round(Math.random() * 24 - 12) };
    resize(s, phone.matches ? 90 : 120);
    move(s, 50 + Math.random() * 16 - 8, room / 2 - r.top + Math.random() * 40 - 20);
    list.push(s); sel = s.id;
    changed();
  }
  function tool(name) {
    const i = list.findIndex(s => s.id === sel), s = list[i];
    if (!s) return;
    if (name === 'big') resize(s, sizeOf(s) * 1.18);
    if (name === 'small') resize(s, sizeOf(s) / 1.18);
    if (name === 'left') s.rot = (s.rot - 15) % 360;
    if (name === 'right') s.rot = (s.rot + 15) % 360;
    if (name === 'front') list.push(...list.splice(i, 1));
    if (name === 'del') {
      list.splice(i, 1); sel = null;
      toast('스티커를 뗐어요.', '되돌리기', () => { if (on) { list.splice(i, 0, s); sel = s.id; changed(); } });
    }
    changed();
  }
  async function upload(file) {
    if (pics.length >= MAX_PICS) return toast(`내 이미지는 ${MAX_PICS}개까지 넣을 수 있어요.`);
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      let data = '';
      for (const max of [480, 320, 220, 150]) { // 용량이 크면 더 작게
        const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        data = c.toDataURL('image/webp', .85);
        if (data.length < 150000) break;
      }
      const id = 'p' + uid();
      pics.push({ id, data });
      drawTray(); add(id);
    } catch { toast('이 이미지는 스티커로 쓸 수 없어요. PNG나 JPG로 넣어 주세요.'); } finally { URL.revokeObjectURL(url); }
  }
  function dropPic(id) {
    const used = list.filter(s => s.src === id).length;
    if (used && !confirm(`이 이미지로 붙인 스티커 ${used}개도 함께 떼어져요. 뺄까요?`)) return;
    pics = pics.filter(p => p.id !== id); list = list.filter(s => s.src !== id);
    if (!list.some(s => s.id === sel)) sel = null;
    drawTray(); changed();
  }

  function init() {
    const layer = $('#stickers');
    layer.addEventListener('pointerdown', e => {
      if (!on) return;
      const b = e.target.closest('[data-stk]'), s = b && list.find(x => x.id === b.dataset.stk);
      if (!s) { sel = null; return draw(); }
      const grip = !!e.target.closest('[data-grip]');
      e.preventDefault();
      sel = s.id; draw();
      layer.querySelector(`[data-stk="${sel}"]`).focus({ preventScroll: true });
      const r = layer.getBoundingClientRect(), [x, y] = pos(s);
      drag = { s, dx: e.clientX - r.left - r.width * x / 100, dy: e.clientY - r.top - y, id: e.pointerId, moved: false, grip };
      layer.setPointerCapture(e.pointerId);
    });
    layer.addEventListener('pointermove', e => {
      if (!drag || e.pointerId !== drag.id) return;
      if (drag.grip) { // 모서리 손잡이: 중심에서 멀어질수록 커진다
        const r = layer.getBoundingClientRect(), b = layer.querySelector(`[data-stk="${drag.s.id}"]`).getBoundingClientRect();
        resize(drag.s, Math.min(r.width, Math.hypot(e.clientX - b.left - b.width / 2, e.clientY - b.top - b.height / 2) * Math.SQRT2));
        drag.moved = true;
        return draw();
      }
      const r = layer.getBoundingClientRect(), h = sizeOf(drag.s) / 2, at = (v, max) => Math.min(max - h, Math.max(h, v));
      move(drag.s, at(e.clientX - r.left - drag.dx, r.width) / r.width * 100, at(e.clientY - r.top - drag.dy, r.height));
      drag.moved = true; draw();
    });
    for (const n of ['pointerup', 'pointercancel']) layer.addEventListener(n, () => { if (drag?.moved) changed(); drag = null; });
    layer.addEventListener('focusin', e => { const id = e.target.dataset?.stk; if (on && id && id !== sel) { sel = id; draw(); } });
    layer.addEventListener('keydown', e => {
      const s = list.find(x => x.id === sel), d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -8], ArrowDown: [0, 8] }[e.key];
      if (!on || !s) return;
      if (d) { const [x, y] = pos(s); move(s, x + d[0], y + d[1]); changed(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') tool('del');
      else if (e.key === '+' || e.key === '=') tool('big');
      else if (e.key === '-') tool('small');
      else return;
      e.preventDefault();
    });
    document.addEventListener('keydown', e => { if (on && e.key === 'Escape' && !document.querySelector('dialog[open]')) close(); });
    phone.addEventListener('change', draw);
    $('#stkFile').onchange = e => { const files = [...e.target.files]; e.target.value = ''; (async () => { for (const f of files) await upload(f); })(); };
    $('#stkSize').oninput = e => { const s = list.find(x => x.id === sel); if (s) { resize(s, e.target.value); changed(); } };
    addEventListener('pagehide', () => { if (timer) save(); });
  }
  return { init, draw, clean, open, close, add, tool, dropPic, isOn: () => on };
})();
