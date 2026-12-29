'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const icon = n => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
const uid = () => Date.now().toString(36) + Array.from(crypto.getRandomValues(new Uint8Array(6)), b => b.toString(16).padStart(2, '0')).join('');
const TYPES = { photo: '사진', prompt: '프롬프트', note: '메모' };
const VIEWS = {
  all: ['전체 자료', '전체 보관함', '사진과 프롬프트, 마음에 드는 것들을 한곳에.'],
  photo: ['사진', '사진', '간직하고 싶은 장면들.'],
  prompt: ['프롬프트', '프롬프트', '다시 쓰고 싶은 프롬프트 모음.'],
  note: ['메모', '메모', '떠오른 생각과 기록.'],
  fav: ['즐겨찾기', '즐겨찾기', '자주 꺼내 보는 자료.'],
};

/* ---------- 설정 (이 브라우저에만 저장) ---------- */
const prefs = { layout: 'grid', photo: 'grid', sort: 'updated', backup: 0 };
try { Object.assign(prefs, JSON.parse(localStorage.getItem('archive-prefs'))); } catch {}
const setPref = (k, v) => { prefs[k] = v; try { localStorage.setItem('archive-prefs', JSON.stringify(prefs)); } catch {} };

/* ---------- 저장소: IndexedDB ---------- */
let db;
// 계정마다 저장 공간을 나눈다. 로그인하지 않았을 때는 account가 빈 문자열.
const openDb = account => new Promise((ok, no) => {
  const r = indexedDB.open(account ? 'my-archive:' + account : 'my-archive', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('items', { keyPath: 'id' });
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
const readAll = (from = db) => new Promise((ok, no) => {
  const r = from.transaction('items').objectStore('items').getAll();
  r.onsuccess = () => ok(r.result);
  r.onerror = () => no(r.error);
});
const write = (fn, to = db) => new Promise((ok, no) => {
  const t = to.transaction('items', 'readwrite');
  t.oncomplete = () => { channel?.postMessage(1); ok(); };
  t.onerror = t.onabort = () => no(t.error);
  fn(t.objectStore('items'));
});
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('my-archive') : null;
if (channel) channel.onmessage = () => reload();

let items = [];
const tombs = new Map(); // 삭제 기록: 다른 기기에도 삭제를 알리기 위해 남긴다
let view = { kind: 'all' }; // 컬렉션이면 {kind:'col', name}

async function switchDb(account) {
  const next = await openDb(account);
  db?.close();
  db = next;
  view = { kind: 'all' };
  await reload();
}
async function reload() {
  const all = await readAll();
  items = all.filter(i => !i.deleted);
  tombs.clear();
  all.filter(i => i.deleted).forEach(i => tombs.set(i.id, i));
  render();
}
// 그대로 기록 (동기화용)
async function store(...list) {
  await write(s => list.forEach(i => s.put(i)));
  const ids = new Set(list.map(i => i.id));
  items = items.filter(i => !ids.has(i.id)).concat(list.filter(i => !i.deleted));
  for (const i of list) i.deleted ? tombs.set(i.id, i) : tombs.delete(i.id);
  render();
}
// 사용자가 바꾼 내용을 기록하고 동기화 예약
async function put(...list) {
  const byId = new Map(items.map(i => [i.id, i]));
  await store(...list.map(i => {
    const old = byId.get(i.id) || tombs.get(i.id);
    const keep = new Set((i.images || []).map(m => m.id));
    return {
      ...i, rev: Math.max(Date.now(), (old?.rev || 0) + 1), synced: i.synced ?? old?.synced,
      gone: [...new Set([...(old?.gone || []), ...(old?.images || []).map(m => m.id)])].filter(id => !keep.has(id)),
    };
  }));
  Sync.poke();
}
const str = x => typeof x === 'string' ? x : '';
// 바깥(백업 파일, Drive)에서 온 자료의 형태를 정리
const clean = (r, images) => ({
  id: r.id, type: Object.hasOwn(TYPES, r.type) ? r.type : 'note', title: str(r.title), body: str(r.body), link: str(r.link),
  collection: str(r.collection), tags: (Array.isArray(r.tags) ? r.tags : []).map(String), fav: !!r.fav, images,
  photoLayout: r.photoLayout === 'list' ? 'list' : 'gallery', created: +r.created || Date.now(), updated: +r.updated || Date.now(),
});
const failMsg = e => e?.name === 'QuotaExceededError' ? '브라우저 저장 공간이 부족해서 저장하지 못했어요.' : '저장하지 못했어요. ' + (e?.message || '');

/* ---------- 이미지 ---------- */
async function makeThumb(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const k = Math.min(1, 640 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, 'image/webp', .82));
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}
const thumbUrls = new Map();
const thumbUrl = im => {
  if (!thumbUrls.has(im.id)) thumbUrls.set(im.id, URL.createObjectURL(im.thumb || im.blob));
  return thumbUrls.get(im.id);
};

/* ---------- 화면 ---------- */
const titleOf = i => i.title || i.body.trim().split('\n')[0].slice(0, 80) || '제목 없음';
const day = t => new Date(t).toLocaleDateString('ko-KR', { year: 'numeric', month: 'short', day: 'numeric' });
const inView = (i, v) => v.kind === 'all' || (v.kind === 'fav' ? i.fav : v.kind === 'col' ? i.collection === v.name : i.type === v.kind);
const collections = () => [...new Set(items.map(i => i.collection).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));

function visible() {
  const words = $('#q').value.toLowerCase().split(/\s+/).filter(Boolean);
  const by = {
    updated: (a, b) => b.updated - a.updated, created: (a, b) => b.created - a.created,
    oldest: (a, b) => a.created - b.created, title: (a, b) => titleOf(a).localeCompare(titleOf(b), 'ko'),
  }[prefs.sort] || ((a, b) => b.updated - a.updated);
  return items.filter(i => {
    if (!inView(i, view)) return false;
    const hay = [i.title, i.body, i.collection, i.link, ...i.tags, ...(i.type === 'prompt' ? i.images.map(m => m.caption || '') : [])].join('\n').toLowerCase();
    return words.every(w => hay.includes(w));
  }).sort(by);
}

function card(i) {
  const im = i.images[0];
  const face = im ? `<img class="pic" loading="lazy" alt="" src="${thumbUrl(im)}">`
    : `<span class="quote">${icon(i.type)}<em>${esc(i.body.slice(0, 400))}</em></span>`;
  return `<article class="card ${i.type}"><button class="open" data-open="${esc(i.id)}">${face}
    <span class="info"><b>${esc(titleOf(i))}</b><span class="meta">${icon(i.type)}<span>${[TYPES[i.type], i.collection, day(i.updated)].filter(Boolean).map(esc).join(' · ')}</span></span>${view.kind === 'photo' && i.images.length > 1 ? `<span class="strip">${i.images.slice(1, 7).map(m => `<img alt="" src="${thumbUrl(m)}">`).join('')}</span>` : ''}</span></button>
    <button class="star" data-fav="${esc(i.id)}" aria-pressed="${i.fav}" aria-label="즐겨찾기: ${esc(titleOf(i))}">${icon('fav')}</button></article>`;
}

// 사진 갤러리: 자료에 든 사진을 자르지 않은 비율로 한 장씩
const tiles = i => i.images.length
  ? i.images.map(m => `<button data-open="${esc(i.id)}"><img alt="" src="${thumbUrl(m)}"><span>${esc(titleOf(i))}</span></button>`).join('')
  : `<button class="none" data-open="${esc(i.id)}">${icon('photo')}<span>${esc(titleOf(i))}</span></button>`;

function render() {
  const cols = collections();
  if (view.kind === 'col' && !cols.includes(view.name)) view = { kind: 'all' };
  const n = v => items.filter(i => inView(i, v)).length;
  $('#nav').innerHTML = Object.entries(VIEWS).map(([k, [label]]) =>
    `<button class="nav" data-view="${k}" ${view.kind === k ? 'aria-current="page"' : ''}>${icon(k)}<span>${label}</span><i>${n({ kind: k })}</i></button>`).join('');
  $('#cols').innerHTML = cols.map(c =>
    `<button class="nav" data-col="${esc(c)}" ${view.kind === 'col' && view.name === c ? 'aria-current="page"' : ''}>${icon('folder')}<span>${esc(c)}</span><i>${n({ kind: 'col', name: c })}</i></button>`).join('')
    || '<p>자료를 등록하며 컬렉션을 만들어 보세요.</p>';
  $('#colList').innerHTML = cols.map(c => `<option value="${esc(c)}">`).join('');

  if (view.kind === 'col') {
    $('#heading').textContent = view.name;
    $('#sub').innerHTML = '컬렉션 · <button data-act="rename">이름 변경</button>';
  } else {
    $('#heading').textContent = VIEWS[view.kind][1];
    $('#sub').textContent = VIEWS[view.kind][2];
  }

  const last = (prefs.backupOf || '') === Sync.account() ? prefs.backup : 0;
  const pending = items.some(i => i.updated > last);
  $('#last').textContent = !items.length ? '' : !last ? '아직 백업한 적이 없어요.' : `마지막 백업: ${day(last)}${pending ? ' (이후 변경 있음)' : ''}`;
  $('#last').classList.toggle('warn', pending);

  const photos = view.kind === 'photo', layout = photos ? prefs.photo : prefs.layout;
  $('.seg').classList.toggle('wide', photos);
  document.querySelectorAll('[data-layout]').forEach(b => b.setAttribute('aria-pressed', b.dataset.layout === layout));
  const list = visible();
  $('#count').textContent = list.length;
  const box = $('#items');
  if (list.length) {
    box.className = layout === 'list' ? (photos ? 'list photos' : 'list') : photos ? 'gallery' : 'grid';
    box.innerHTML = list.map(photos && layout !== 'list' ? tiles : card).join('');
    return;
  }
  box.className = '';
  const art = `<div class="art" aria-hidden="true"><div class="a">${icon('note')}</div><div class="b"><span>${icon('photo')}</span></div><div class="c">${icon('mark')}</div></div>`;
  box.innerHTML = $('#q').value.trim()
    ? `<div class="empty"><h2>검색 결과가 없어요</h2><p>다른 낱말로 찾아보세요.</p><button class="btn ghost" data-act="clear">검색 지우기</button></div>`
    : !items.length
      ? `<div class="empty">${art}<h2>아직 저장된 자료가 없어요</h2><p>좋아하는 이미지나 프롬프트부터 차곡차곡 모아보세요.</p><button class="btn" data-act="new">${icon('plus')}첫 자료 등록하기</button></div>`
      : view.kind === 'fav'
        ? `<div class="empty">${art}<h2>즐겨찾기한 자료가 없어요</h2><p>자료에 있는 별을 누르면 여기에 모여요.</p></div>`
        : `<div class="empty">${art}<h2>아직 ${VIEWS[view.kind][0]} 자료가 없어요</h2><p>첫 번째 자료를 등록해 보세요.</p><button class="btn" data-act="new">${icon('plus')}새 자료</button></div>`;
}

let toastTimer;
function toast(msg, label, fn) {
  const t = $('#toast');
  t.textContent = msg;
  if (label) {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = () => { t.hidden = true; fn(); };
    t.append(b);
  }
  t.hidden = false;
  // 열린 창 위에도 보이도록 옮겨 붙인다
  (document.querySelector('dialog[open]') || document.body).append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, label ? 8000 : 3500);
}

/* ---------- 등록 · 수정 ---------- */
const form = $('#form'), editor = $('#editor'), viewer = $('#viewer');
let editing = null, draft = [], initial = '', busy = 0;
const snapshot = () => JSON.stringify([...new FormData(form)].concat(draft.map(d => [d.id, d.caption || ''])));

function labels() {
  const t = form.type.value;
  $('#bodyLabel').textContent = { photo: '설명', prompt: '프롬프트 내용', note: '메모 내용' }[t];
  $('#photoLabel').textContent = { photo: '사진', prompt: '사진과 설명 (선택)', note: '첨부 사진 (선택)' }[t];
}
function drawThumbs() {
  $('#plBox').hidden = draft.length < 2;
  const cap = form.type.value === 'prompt'; // 프롬프트만 사진마다 설명을 적는다
  $('#thumbs').classList.toggle('caps', cap);
  $('#thumbs').innerHTML = draft.map((d, k) => `<div><img alt="${esc(d.name)}" src="${thumbUrl(d)}"><button type="button" data-drop="${k}" aria-label="${esc(d.name)} 빼기">${icon('x')}</button>${cap ? `<textarea rows="3" data-cap="${k}" aria-label="${k + 1}번째 사진 설명" placeholder="이 사진에 대한 설명">${esc(d.caption)}</textarea>` : ''}</div>`).join('');
}
function openEditor(item, type) {
  editing = item || null;
  form.reset();
  $('#edTitle').textContent = item ? '자료 수정' : '새 자료';
  $('#err').textContent = '';
  form.type.value = item?.type || type || (TYPES[view.kind] ? view.kind : 'photo');
  form.collection.value = item ? item.collection : view.kind === 'col' ? view.name : '';
  form.photoLayout.value = item?.photoLayout || 'gallery';
  form.fav.checked = item ? item.fav : view.kind === 'fav';
  if (item) {
    form.title.value = item.title; form.body.value = item.body;
    form.tags.value = item.tags.join(', '); form.link.value = item.link;
  }
  draft = item ? item.images.map(m => ({ ...m })) : [];
  labels(); drawThumbs();
  initial = snapshot();
  document.body.classList.remove('nav-open');
  editor.showModal();
  form.title.focus();
}
function closeEditor() {
  if ((busy || snapshot() !== initial) && !confirm('저장하지 않은 내용이 있어요. 닫을까요?')) return;
  editor.close();
}
async function addFiles(files) {
  const imgs = [...files].filter(f => f.type.startsWith('image/'));
  if (!imgs.length) { if (files.length) toast('이미지 파일만 넣을 수 있어요.'); return; }
  if (!editor.open) openEditor(null, 'photo');
  const target = draft;
  busy++; $('#save').disabled = true;
  try {
    for (const f of imgs) {
      const im = { id: uid(), name: f.name || '붙여넣은 이미지', blob: f, thumb: await makeThumb(f) };
      if (target !== draft) return; // 그 사이 창을 닫고 새로 연 경우
      draft.push(im);
      drawThumbs();
    }
  } finally { if (!--busy) $('#save').disabled = false; }
}
form.onsubmit = async e => {
  e.preventDefault();
  if (busy) return;
  const v = k => form[k].value.trim();
  let link = v('link');
  if (link && !/^https?:\/\//i.test(link)) link = 'https://' + link;
  if (link && !URL.canParse(link)) { $('#err').textContent = '링크 주소를 확인해 주세요.'; return form.link.focus(); }
  if (!v('title') && !v('body') && !draft.length && !link) { $('#err').textContent = '제목, 내용, 사진 중 하나는 넣어 주세요.'; return; }
  const now = Date.now(), cur = editing && items.find(i => i.id === editing.id);
  const item = {
    // 고치는 동안 다른 기기의 수정본이 들어왔다면 처음 열었던 판을 기준으로 삼아 충돌을 알아챈다
    synced: (cur && cur.updated === editing.updated ? cur : editing)?.synced, photoLayout: form.photoLayout.value,
    id: editing?.id || uid(), type: form.type.value, title: v('title'), body: form.body.value.trimEnd(), link,
    collection: v('collection'), tags: [...new Set(v('tags').split(',').map(t => t.trim().replace(/^#/, '')).filter(Boolean))],
    fav: form.fav.checked, images: draft.map(m => ({ ...m, caption: (m.caption || '').trim() })), created: editing?.created || now, updated: now,
  };
  $('#save').disabled = true;
  try {
    await put(item);
    editor.close();
    toast(editing ? '수정했어요.' : '보관했어요.');
    navigator.storage?.persist?.(); // 브라우저가 임의로 지우지 않도록 요청
  } catch (x) { $('#err').textContent = failMsg(x); } finally { $('#save').disabled = false; }
};
form.addEventListener('change', e => { if (e.target.name === 'type') { labels(); drawThumbs(); } });
form.addEventListener('input', e => { if (e.target.dataset.cap) draft[e.target.dataset.cap].caption = e.target.value; });

/* ---------- 자세히 보기 ---------- */
let fullUrls = [];
function openViewer(id) {
  const i = items.find(x => x.id === id);
  if (!i) return;
  fullUrls = i.images.map(im => URL.createObjectURL(im.blob));
  viewer.className = i.type;
  viewer.innerHTML = `<div class="dhead"><h2 id="vTitle">${esc(titleOf(i))}</h2><button class="icon" data-act="closeViewer" aria-label="닫기">${icon('x')}</button></div>
    <div class="dbody">${i.type === 'prompt' && i.images.some(m => m.caption)
      ? `<div class="figs${i.images.length > 1 && i.photoLayout !== 'list' ? '' : ' one'}">${i.images.map((im, k) => `<figure><button data-zoom aria-label="${k + 1}번째 사진 크게 보기"><img alt="" src="${fullUrls[k]}"></button>${im.caption ? `<figcaption>${esc(im.caption)}</figcaption>` : ''}</figure>`).join('')}</div>`
      : i.images.length > 1 && i.photoLayout !== 'list'
      ? `<div class="gallery">${i.images.map((im, k) => `<button data-zoom aria-label="${esc(im.name)} 크게 보기"><img alt="" src="${fullUrls[k]}"></button>`).join('')}</div>`
      : i.images.map((im, k) => `<img class="full" alt="${esc(im.name)}" src="${fullUrls[k]}">`).join('')}
    ${i.body ? `<div class="text">${esc(i.body)}</div>` : ''}
    <div class="facts"><span>${TYPES[i.type]}</span>${i.collection ? `<span>${esc(i.collection)}</span>` : ''}<span>등록 ${day(i.created)}</span><span>수정 ${day(i.updated)}</span>
    ${i.tags.map(t => `<span class="tag">#${esc(t)}</span>`).join('')}${/^https?:\/\//i.test(i.link) ? `<a href="${esc(i.link)}" target="_blank" rel="noopener noreferrer">${esc(i.link)}</a>` : ''}</div></div>
    <div class="dfoot"><button class="btn ghost danger" data-del="${esc(i.id)}" style="margin-right:auto">삭제</button>
    ${i.images.length ? `<button class="btn ghost" data-dl="${esc(i.id)}">사진 저장</button>` : ''}
    <button class="btn ghost" data-edit="${esc(i.id)}">수정</button>${i.body ? `<button class="btn" data-copy="${esc(i.id)}">내용 복사</button>` : ''}</div>`;
  viewer.showModal();
}
viewer.onclose = () => { fullUrls.forEach(u => URL.revokeObjectURL(u)); fullUrls = []; document.body.append($('#toast')); viewer.innerHTML = ''; };
editor.onclose = () => { document.body.append($('#toast')); draft = []; };

async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('복사했어요.'); }
  catch { toast('복사하지 못했어요. 글을 직접 선택해 복사해 주세요.'); }
}
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
async function remove(id) {
  const old = items.find(i => i.id === id);
  await put({ id, deleted: true });
  viewer.close();
  toast('삭제했어요.', '되돌리기', () => put(old).catch(e => toast(failMsg(e))));
}

/* ---------- 백업 ---------- */
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/avif': 'avif', 'image/heic': 'heic', 'image/bmp': 'bmp' };
async function exportAll() {
  if (!items.length) return toast('아직 백업할 자료가 없어요.');
  toast('백업 파일을 만드는 중이에요…');
  const at = Date.now(), files = [];
  const data = items.map(({ rev, synced, gone, ...i }) => ({ ...i, images: i.images.map(im => {
    const file = `images/${im.id}.${EXT[im.blob.type] || 'img'}`;
    files.push({ name: file, blob: im.blob });
    return { id: im.id, name: im.name, caption: im.caption || '', type: im.blob.type, file };
  }) }));
  files.unshift({ name: 'data.json', blob: new Blob([JSON.stringify({ app: 'my-archive', version: 1, items: data }, null, 1)]) });
  const zip = await Zip.create(files);
  const d = new Date(at), p = n => String(n).padStart(2, '0');
  download(zip, `my-archive-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.zip`);
  setPref('backup', at); setPref('backupOf', Sync.account());
  render();
  toast(`자료 ${items.length}개를 백업 파일로 만들었어요.`);
}
async function importAll(file) {
  toast('백업을 불러오는 중이에요…');
  const zip = await Zip.read(file);
  if (!zip.has('data.json')) throw new Error('이 보관함에서 만든 백업 파일이 아니에요.');
  const data = JSON.parse(await (await zip.get('data.json')()).text());
  if (data.app !== 'my-archive' || !Array.isArray(data.items)) throw new Error('이 보관함에서 만든 백업 파일이 아니에요.');
  const have = new Map(items.map(i => [i.id, i]));
  const list = [];
  for (const r of data.items) {
    if (!str(r.id) || have.get(r.id)?.updated >= r.updated) continue; // 더 최신인 쪽을 남긴다
    const images = [];
    for (const im of r.images || []) {
      if (!zip.has(im.file)) throw new Error('백업 파일에 빠진 사진이 있어요.');
      const blob = new Blob([await zip.get(im.file)()], { type: str(im.type) });
      images.push({ id: str(im.id) || uid(), name: str(im.name), caption: str(im.caption), blob, thumb: await makeThumb(blob) });
    }
    list.push(clean(r, images));
  }
  if (list.length) await put(...list);
  toast(list.length ? `자료 ${list.length}개를 불러왔어요.` : '이미 모두 보관함에 있는 자료예요.');
}
$('#restore').onchange = e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (f) importAll(f).catch(x => toast('불러오지 못했어요. ' + x.message));
};

/* ---------- 동작 연결 ---------- */
const acts = {
  new: () => openEditor(),
  menu: () => document.body.classList.toggle('nav-open'),
  google: () => Sync.button(), logout: () => Sync.logout(),
  closeEditor, closeViewer: () => viewer.close(),
  export: () => exportAll().catch(e => toast('백업하지 못했어요. ' + e.message)),
  import: () => $('#restore').click(),
  clear: () => { $('#q').value = ''; render(); },
  rename: async () => {
    const from = view.name, to = prompt('컬렉션 이름', from)?.trim();
    if (!to || to === from) return;
    const list = items.filter(i => i.collection === from).map(i => ({ ...i, collection: to, updated: Date.now() }));
    await put(...list);
    view = { kind: 'col', name: to };
    render();
  },
};
document.addEventListener('click', async e => {
  const b = e.target.closest('button,[data-act]');
  if (!b) return;
  const d = b.dataset, find = id => items.find(i => i.id === id);
  try {
    if (d.act) await acts[d.act]();
    else if (d.view || d.col !== undefined) {
      view = d.view ? { kind: d.view } : { kind: 'col', name: d.col };
      document.body.classList.remove('nav-open');
      render(); scrollTo(0, 0);
    } else if (d.layout) { setPref(view.kind === 'photo' ? 'photo' : 'layout', d.layout); render(); }
    else if (d.open) openViewer(d.open);
    else if (d.fav) {
      const i = find(d.fav);
      await put({ ...i, fav: !i.fav });
      document.querySelector(`[data-fav="${CSS.escape(d.fav)}"]`)?.focus();
    } else if (d.drop) { draft.splice(+d.drop, 1); drawThumbs(); }
    else if (d.zoom !== undefined) b.classList.toggle('big');
    else if (d.edit) { const i = find(d.edit); viewer.close(); openEditor(i); }
    else if (d.copy) await copy(find(d.copy).body);
    else if (d.dl) find(d.dl).images.forEach(im => download(im.blob, im.name));
    else if (d.del) await remove(d.del);
  } catch (x) { toast(failMsg(x)); }
});
$('#q').oninput = render;
$('#sort').value = prefs.sort;
$('#sort').onchange = e => { setPref('sort', e.target.value); render(); };
$('#files').onchange = async e => { const f = [...e.target.files]; e.target.value = ''; await addFiles(f); };
editor.addEventListener('keydown', e => { if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); closeEditor(); } });
editor.addEventListener('cancel', e => { if (e.target === editor) { e.preventDefault(); closeEditor(); } });
document.addEventListener('keydown', e => { if (e.key === 'Escape') document.body.classList.remove('nav-open'); });

const hasFiles = e => e.dataTransfer?.types.includes('Files');
addEventListener('dragover', e => { if (hasFiles(e)) { e.preventDefault(); document.body.classList.add('dragging'); } });
addEventListener('dragleave', e => { if (!e.relatedTarget) document.body.classList.remove('dragging'); });
addEventListener('drop', e => {
  document.body.classList.remove('dragging');
  if (!hasFiles(e)) return;
  e.preventDefault();
  if (!viewer.open) addFiles(e.dataTransfer.files);
});
addEventListener('paste', e => { if (e.clipboardData.files.length && !viewer.open) { e.preventDefault(); addFiles(e.clipboardData.files); } });
addEventListener('beforeunload', e => { if (editor.open && snapshot() !== initial) e.preventDefault(); });

(async () => {
  try { await switchDb(Sync.account()); Sync.init(); }
  catch { render(); toast('이 브라우저에서는 저장소를 쓸 수 없어요. 시크릿 모드라면 일반 창에서 열어 주세요.'); }
})();
