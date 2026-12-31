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

Theme.apply(prefs.theme); // 자료를 읽기 전에 지난번 색을 먼저 입혀 깜빡임을 막는다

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
// 칸 이름: 종류마다 바꿀 수 있고, 자료와 같은 저장소에 한 건으로 두어 함께 동기화한다
const NAMES_ID = 'settings-names';
let names = null; // {id, settings:true, labels:{photo:{title:'…'}, …}}
const FIELDS = { title: '제목', photo: '사진', caption: '사진 메모', imgTags: '사진별 태그', body: '내용', collection: '컬렉션', model: '생성 모델', tags: '태그', negative: '네거티브 프롬프트', memo: '메모', link: '링크' };
const FIELDS_BY = {
  photo: { body: '설명' },
  prompt: { photo: '이미지', body: '프롬프트' },
  note: { photo: '첨부 사진 (선택)', body: '메모 내용' },
};
// 종류별로 보여 줄 칸과 순서. '/'가 붙은 칸은 두 개가 한 줄에 놓인다.
const LAYOUT = {
  photo: ['title', 'photo', 'body', 'collection/', 'tags/', 'link'],
  prompt: ['title', 'collection/', 'model/', 'tags', 'photo', 'body', 'negative', 'memo', 'link'],
  note: ['title', 'photo', 'body', 'collection/', 'tags/', 'link'],
};
const PROMPT_MAX = 12, PROMPT_MB = 15, PROMPT_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'];
const customName = (type, f) => names?.labels?.[type]?.[f] || '';
const defaultName = (type, f) => FIELDS_BY[baseOf(type)][f] || FIELDS[f];

/* 보관함: 기본 세 종류 + 직접 만든 것 {id, name, base}. base는 입력 칸 구성을 빌려 올 기본 종류.
   자료에는 type(기본 종류)과 box(직접 만든 보관함 id)를 함께 적어, 보관함을 없애도 자료가 기본 종류로 돌아간다. */
const boxes = () => names?.boxes || [];
const hiddenBoxes = () => names?.hidden || [];
const boxBy = key => boxes().find(b => b.id === key);
const baseOf = key => Object.hasOwn(TYPES, key) ? key : boxBy(key)?.base || 'note';
const keyOf = i => i.box && boxBy(i.box) ? i.box : i.type;
const label = key => TYPES[key] || boxBy(key)?.name || '';
const isBox = key => Object.hasOwn(TYPES, key) || !!boxBy(key);
// 메뉴 순서: 직접 정한 순서(names.order)를 따르고, 거기 없는 것은 기본 순서로 뒤에 붙인다
// 상위 폴더: names.groups [{id:'g…', name}], names.inside {보관함: 폴더}. 순서(order)에는 폴더 id도 함께 들어 있다
const groups = () => names?.groups || [];
const groupBy = id => groups().find(g => g.id === id);
const parentOf = k => { const g = names?.inside?.[k]; return groupBy(g) ? g : ''; };
const orderedAll = () => {
  const all = [...Object.keys(TYPES), ...boxes().map(b => b.id), 'fav', ...groups().map(g => g.id)], order = names?.order || [];
  const seq = [...order.filter(k => all.includes(k)), ...all.filter(k => !order.includes(k))];
  return seq.filter(k => !parentOf(k)).flatMap(k => groupBy(k) ? [k, ...seq.filter(m => parentOf(m) === k)] : [k]);
};
const orderedKeys = () => orderedAll().filter(k => !groupBy(k));
const menuKeys = () => orderedKeys().filter(k => !hiddenBoxes().includes(k));
// 메뉴를 한 줄로 편 것. 폴더는 'g…'로 열고 '/g…'로 닫는다
const menuTokens = () => {
  const show = orderedAll().filter(k => !hiddenBoxes().includes(k));
  return show.filter(k => !parentOf(k)).flatMap(k => groupBy(k) ? [k, ...show.filter(m => parentOf(m) === k), '/' + k] : [k]);
};
const boxKeys = () => menuKeys().filter(k => k !== 'fav');
const viewInfo = key => VIEWS[key] || [label(key), label(key), '직접 만든 보관함.'];
const BOX_KEY = /^(fav|photo|prompt|note|b[a-z0-9]+)$/;
const cleanGroups = d => {
  const seen = new Set();
  const groups = (Array.isArray(d.groups) ? d.groups : []).map(g => ({ id: str(g?.id), name: str(g?.name).trim().slice(0, 20) }))
    .filter(g => /^g[a-z0-9]+$/.test(g.id) && g.name && !seen.has(g.id) && seen.add(g.id)).slice(0, 50);
  const ids = new Set(groups.map(g => g.id));
  return { groups, inside: Object.fromEntries(Object.entries(d.inside && typeof d.inside === 'object' ? d.inside : {}).filter(([k, g]) => BOX_KEY.test(k) && ids.has(g)).slice(0, 300)) };
};
const cleanSettings = d => {
  const seen = new Set();
  return {
    labels: cleanNames(d.labels),
    boxes: (Array.isArray(d.boxes) ? d.boxes : []).map(b => ({ id: str(b?.id), name: str(b?.name).trim().slice(0, 20), base: Object.hasOwn(TYPES, b?.base) ? b.base : 'note' }))
      .filter(b => /^b[a-z0-9]+$/.test(b.id) && b.name && !seen.has(b.id) && seen.add(b.id)),
    hidden: (Array.isArray(d.hidden) ? d.hidden : []).filter(k => k === 'fav' || Object.hasOwn(TYPES, k)),
    order: [...new Set((Array.isArray(d.order) ? d.order : []).filter(k => BOX_KEY.test(k) || /^g[a-z0-9]+$/.test(k)))].slice(0, 350),
    ...cleanGroups(d),
    look: cleanLook(d.look), theme: Theme.clean(d.theme), ...Deco.clean(d),
  };
};
// 보기 설정: ratios 메뉴마다 고른 썸네일 비율(''는 기본), ratio 따로 고르지 않은 메뉴의 비율, size 크기, hide 제목·태그를 숨긴 메뉴들
const RATIOS = ['1:1', '4:3', '3:2', '16:9', '16:8', '3:4', '2:3', '9:16'];
const SIZES = { s: '작게', m: '보통', l: '크게' };
const VIEW_KEY = /^(all|fav|col|photo|prompt|note|b[a-z0-9]+)$/;
const cleanLook = d => ({
  layouts: Object.fromEntries(Object.entries(d?.layouts && typeof d.layouts === 'object' ? d.layouts : {}).filter(([k, v]) => VIEW_KEY.test(k) && (v === 'grid' || v === 'list')).slice(0, 300)), // 메뉴마다 고른 갤러리형(grid)·목록형(list)
  ratios: Object.fromEntries(Object.entries(d?.ratios && typeof d.ratios === 'object' ? d.ratios : {}).filter(([k, v]) => VIEW_KEY.test(k) && (v === '' || RATIOS.includes(v))).slice(0, 300)),
  spread: [...new Set((Array.isArray(d?.spread) ? d.spread : []).filter(k => VIEW_KEY.test(k)))].slice(0, 300), // 여러 장을 펼쳐 보는 메뉴들
  tags: d?.tags === 'text' ? 'text' : 'pic', // 태그 폴더 모양
  ratio: RATIOS.includes(d?.ratio) ? d.ratio : '', size: Object.hasOwn(SIZES, d?.size) ? d.size : 'm',
  hide: [...new Set((Array.isArray(d?.hide) ? d.hide : []).filter(k => VIEW_KEY.test(k)))].slice(0, 300),
});
const look = () => cleanLook(names?.look);
const ratioNow = (l = look()) => l.ratios[view.kind] ?? l.ratio;
const saveSettings = patch => put({ id: NAMES_ID, settings: true, ...cleanSettings({ ...names, ...patch }) });

const nameOf = (type, f) => customName(type, f) || defaultName(type, f);
const cleanNames = x => {
  const out = {};
  for (const t of Object.keys(x || {}).filter(k => /^(photo|prompt|note|b[a-z0-9]+)$/.test(k))) for (const f of Object.keys(FIELDS)) {
    const v = str(x?.[t]?.[f]).trim().slice(0, 20);
    if (v) (out[t] ||= {})[f] = v;
  }
  return out;
};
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
  items = all.filter(i => !i.deleted && !i.settings);
  names = all.find(i => i.settings) || null;
  tombs.clear();
  all.filter(i => i.deleted).forEach(i => tombs.set(i.id, i));
  render();
}
// 그대로 기록 (동기화용)
async function store(...list) {
  await write(s => list.forEach(i => s.put(i)));
  names = list.find(i => i.settings) || names;
  list = list.filter(i => !i.settings);
  const ids = new Set(list.map(i => i.id));
  items = items.filter(i => !ids.has(i.id)).concat(list.filter(i => !i.deleted));
  for (const i of list) i.deleted ? tombs.set(i.id, i) : tombs.delete(i.id);
  render();
}
// 사용자가 바꾼 내용을 기록하고 동기화 예약
async function put(...list) {
  const byId = new Map(items.map(i => [i.id, i]));
  await store(...list.map(i => {
    const old = i.settings ? names : byId.get(i.id) || tombs.get(i.id);
    const keep = new Set((i.images || []).map(m => m.id));
    return {
      ...i, rev: Math.max(Date.now(), (old?.rev || 0) + 1), synced: i.synced ?? old?.synced,
      gone: [...new Set([...(old?.gone || []), ...(old?.images || []).map(m => m.id)])].filter(id => !keep.has(id)),
    };
  }));
  Sync.poke();
}
const str = x => typeof x === 'string' ? x : '';
const tagList = x => Array.isArray(x) ? [...new Set(x.map(String))] : [];
// 바깥(백업 파일, Drive)에서 온 자료의 형태를 정리
const clean = (r, images) => ({
  id: r.id, box: str(r.box), type: Object.hasOwn(TYPES, r.type) ? r.type : 'note', title: str(r.title), body: str(r.body), link: str(r.link), model: str(r.model), negative: str(r.negative), memo: str(r.memo),
  collection: str(r.collection), tags: tagList(r.tags), fav: !!r.fav, images,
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
// 태그는 자료 전체(i.tags)에도, 사진 한 장(m.tags)에도 달 수 있다
const allTags = i => [...new Set([...i.tags, ...i.images.flatMap(m => m.tags || [])])];
const untagged = i => !i.tags.length && (!i.images.length || i.images.some(m => !m.tags?.length));
const inView = (i, v) => (v.tag === undefined || (v.tag ? allTags(i).includes(v.tag) : untagged(i))) && (v.kind === 'all' || (v.kind === 'fav' ? i.fav : v.kind === 'col' ? i.collection === v.name : keyOf(i) === v.kind));
// 태그 폴더: 많이 쓴 순서. [이름, 자료들]
function tagFolders(type) {
  const map = new Map();
  for (const i of items) if (keyOf(i) === type) for (const t of allTags(i)) map.has(t) ? map.get(t).push(i) : map.set(t, [i]);
  return [...map].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'ko'));
}
let allFolders = false;
function renderFolders() {
  // 글씨만 볼 때는 태그를 고른 뒤에도 띠가 남아 있어 바로 다른 태그로 옮겨 간다
  const text = look().tags === 'text', left = $('#folders .chips')?.scrollLeft || 0;
  const box = $('#folders'), tags = isBox(view.kind) && baseOf(view.kind) !== 'note' && (text || view.tag === undefined) && !$('#q').value.trim() ? tagFolders(view.kind) : [];
  box.hidden = !tags.length;
  if (!tags.length) { box.innerHTML = ''; return; }
  const rest = items.filter(i => keyOf(i) === view.kind && untagged(i));
  const all = rest.length ? [...tags, ['', rest]] : tags, show = allFolders ? all : all.slice(0, 8);
  if (text) {
    box.innerHTML = `<div class="strip2"><button class="fold" id="foldBtn" data-act="foldTags" aria-expanded="${!!prefs.folders}" aria-label="태그 폴더 ${all.length}개"><i></i>태그${prefs.folders ? '' : `<small>${all.length}</small>`}${icon('fold')}</button>${prefs.folders ? `<div class="chips">${all.map(([t, list]) =>
      `<button class="chip" data-tag="${esc(t)}" aria-pressed="${view.tag === t}">${esc(t || '태그 없음')}<small>${list.length}</small></button>`).join('')}</div>` : ''}</div>`;
    const row = box.querySelector('.chips');
    if (row) row.scrollLeft = left;
    return;
  }
  const head = `<h2 class="part"><button class="fold" id="foldBtn" data-act="foldTags" aria-expanded="${!!prefs.folders}">태그 폴더<small>${all.length}</small>${icon('fold')}</button></h2>`;
  if (!prefs.folders) { box.innerHTML = head; return; }
  box.innerHTML = `${head}<div class="folders">${show.map(([t, list]) => {
    const top = [...list].sort((a, b) => b.updated - a.updated).find(i => i.images.length), im = top && shown(top, t)[0];
    return `<button class="folder" data-tag="${esc(t)}">${im ? `<img alt="" src="${thumbUrl(im)}">` : `<span class="ph">${icon('folder')}</span>`}<span><b>${esc(t || '태그 없음')}</b><small>${list.length}개</small></span></button>`;
  }).join('')}</div>${all.length > 8 ? `<button class="more" data-act="folders">${allFolders ? '접기' : `폴더 ${all.length - 8}개 더 보기`}</button>` : ''}<h2 class="part" style="margin-top:26px">전체 ${esc(label(view.kind))}</h2>`;
}
const collections = () => [...new Set(items.map(i => i.collection).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));

const searchWords = () => $('#q').value.toLowerCase().split(/\s+/).filter(Boolean);
const itemText = i => [i.title, i.body, i.collection, i.link, i.model || '', i.negative || '', i.memo || '', ...i.tags].join('\n').toLowerCase();
const imageText = m => [m.caption || '', ...(m.tags || [])].join('\n').toLowerCase();
// 지금 화면에 보일 사진: 태그나 검색어가 특정 사진에만 해당하면 그 사진만
function shown(i, tag = view.tag) {
  let list = i.images;
  if (tag === '') list = list.filter(m => !m.tags?.length);
  else if (tag && !i.tags.includes(tag)) list = list.filter(m => m.tags?.includes(tag));
  const text = itemText(i), words = searchWords().filter(w => !text.includes(w));
  const hit = words.length ? list.filter(m => words.every(w => imageText(m).includes(w))) : [];
  return hit.length ? hit : list;
}
function visible() {
  const words = searchWords();
  const by = {
    updated: (a, b) => b.updated - a.updated, created: (a, b) => b.created - a.created,
    oldest: (a, b) => a.created - b.created, title: (a, b) => titleOf(a).localeCompare(titleOf(b), 'ko'),
  }[prefs.sort] || ((a, b) => b.updated - a.updated);
  return items.filter(i => {
    if (!inView(i, view)) return false;
    const hay = [itemText(i), ...i.images.map(imageText)].join('\n');
    return words.every(w => hay.includes(w));
  }).sort(by);
}

// 사진이 있는 자료만 제목·태그를 숨긴다 (글만 있는 자료는 알아볼 수 없게 되므로)
const bare = () => layoutNow() !== 'list' && look().hide.includes(view.kind);
// 메뉴마다 따로 고르기 전에 쓰던 기기별 설정(prefs)은 아직 고르지 않은 메뉴에만 쓴다
const layoutNow = () => look().layouts[view.kind] || (isBox(view.kind) && baseOf(view.kind) === 'photo' ? prefs.photo : prefs.layout);
// 사진이 여러 장이면 대표 사진에 겹친 네모를 얹는다
const spread = () => layoutNow() !== 'list' && look().spread.includes(view.kind);
const many = i => i.images.length > 1 && !spread() ? `<span class="many" role="img" aria-label="사진 ${i.images.length}장">${icon('stack')}</span>` : '';
function card(i, im = shown(i)[0]) {
  const face = im ? `<span class="cover"><img class="pic" loading="lazy" alt="" src="${thumbUrl(im)}">${many(i)}</span>`
    : `<span class="quote">${icon(i.type)}<em>${esc(i.body.slice(0, 400))}</em></span>`;
  return `<article class="card ${i.type}"><button class="open" data-open="${esc(i.id)}" ${im && bare() ? `aria-label="${esc(titleOf(i))}"` : ''}>${face}
    ${im && bare() ? '' : `<span class="info"><b>${esc(titleOf(i))}</b><span class="meta">${icon(i.type)}<span>${[label(keyOf(i)), i.collection, allTags(i).map(t => '#' + t).join(' ')].filter(Boolean).map(esc).join(' · ')}</span></span></span>`}</button>
    <button class="star" data-fav="${esc(i.id)}" aria-pressed="${i.fav}" aria-label="즐겨찾기: ${esc(titleOf(i))}">${icon('fav')}</button></article>`;
}

// 사진 갤러리: 자료마다 대표 사진 한 장(펼치면 모두)을 자르지 않은 비율로
const tiles = i => i.images.length
  ? shown(i).slice(0, spread() ? undefined : 1).map(m => `<button data-open="${esc(i.id)}"><img alt="${bare() ? esc(titleOf(i)) : ''}" src="${thumbUrl(m)}">${bare() ? '' : `<span class="name">${esc(titleOf(i))}</span>`}${many(i)}</button>`).join('')
  : `<button class="none" data-open="${esc(i.id)}">${icon('photo')}<span>${esc(titleOf(i))}</span></button>`;

function render() {
  if (!setter.open) {
    Theme.apply(names?.theme);
    if (JSON.stringify(prefs.theme) !== JSON.stringify(names?.theme)) setPref('theme', names?.theme);
  }
  if (!Deco.isOn()) Deco.draw();
  const cols = collections();
  if (view.kind === 'col' && !cols.includes(view.name)) view = { kind: 'all' };
  if (!['all', 'col'].includes(view.kind) && (hiddenBoxes().includes(view.kind) || (view.kind !== 'fav' && !isBox(view.kind)))) view = { kind: 'all' };
  if (view.tag !== undefined && !items.some(i => inView(i, view))) view = { kind: view.kind };
  const n = v => items.filter(i => inView(i, v)).length;
  const link = k => `<button class="nav" data-view="${k}" ${view.kind === k ? 'aria-current="page"' : ''}>${icon(boxBy(k) ? 'mark' : k)}<span>${esc(viewInfo(k)[0])}</span><i>${n({ kind: k })}</i></button>`;
  const shut = prefs.shutGroups || [], tokens = menuTokens();
  const folder = g => {
    const keys = tokens.slice(tokens.indexOf(g) + 1, tokens.indexOf('/' + g)), open = !shut.includes(g);
    return `<button class="nav gfold ${!open && keys.includes(view.kind) ? 'has' : ''}" data-gfold="${g}" aria-expanded="${open}">${icon('folder')}<span>${esc(groupBy(g).name)}</span>${icon('fold')}</button>${open ? `<div class="gin">${keys.map(link).join('') || '<p>비어 있어요.</p>'}</div>` : ''}`;
  };
  $('#navFold').setAttribute('aria-expanded', !prefs.navShut);
  $('#nav').innerHTML = link('all') + (prefs.navShut ? '' : tokens.filter(k => k[0] !== '/' && !parentOf(k)).map(k => groupBy(k) ? folder(k) : link(k)).join(''));
  $('#cols').innerHTML = cols.map(c =>
    `<button class="nav" data-col="${esc(c)}" ${view.kind === 'col' && view.name === c ? 'aria-current="page"' : ''}>${icon('folder')}<span>${esc(c)}</span><i>${n({ kind: 'col', name: c })}</i></button>`).join('')
    || '<p>자료를 등록하며 컬렉션을 만들어 보세요.</p>';
  $('#colList').innerHTML = cols.map(c => `<option value="${esc(c)}">`).join('');

  $('#modelList').innerHTML = [...new Set(items.map(i => i.model).filter(Boolean))].map(m => `<option value="${esc(m)}">`).join('');
  renderFolders();
  if (view.tag !== undefined) {
    $('#heading').textContent = view.tag || '태그 없음';
    $('#sub').innerHTML = `<button data-view="${view.kind}">${esc(label(view.kind))}</button> › 태그 폴더${view.tag ? ' · <button data-act="renameTag">이름 변경</button>' : ''}`;
  } else if (view.kind === 'col') {
    $('#heading').textContent = view.name;
    $('#sub').innerHTML = '컬렉션 · <button data-act="rename">이름 변경</button>';
  } else {
    $('#heading').textContent = viewInfo(view.kind)[1];
    $('#sub').textContent = viewInfo(view.kind)[2];
  }

  const last = (prefs.backupOf || '') === Sync.account() ? prefs.backup : 0;
  const pending = items.some(i => i.updated > last);
  $('#last').textContent = !items.length ? '' : !last ? '아직 백업한 적이 없어요.' : `마지막 백업: ${day(last)}${pending ? ' (이후 변경 있음)' : ''}`;
  $('#last').classList.toggle('warn', pending);

  const photos = isBox(view.kind) && baseOf(view.kind) === 'photo', layout = layoutNow();
  document.querySelectorAll('[data-layout]').forEach(b => b.setAttribute('aria-pressed', b.dataset.layout === layout));
  drawLook();
  const list = visible();
  $('#count').textContent = list.length;
  const box = $('#items');
  if (list.length) {
    const { size } = look(), ratio = ratioNow(), [w, h] = (ratio || '1:1').split(':').map(Number), base = photos ? 84 : 56;
    box.style.setProperty('--ratio', `${w} / ${h}`);
    // 목록형은 넓이를 비슷하게 유지하며 비율만 바꾼다
    box.style.setProperty('--lw', Math.round(base * Math.sqrt(w / h)) + 'px');
    box.style.setProperty('--lh', Math.round(base * Math.sqrt(h / w)) + 'px');
    box.className = layout === 'list' ? (photos ? 'list photos' : 'list') : photos ? 'gallery' : 'grid';
    box.classList.add('size-' + size);
    box.classList.toggle('ratio', !!ratio);
    box.classList.toggle('bare', bare());
    box.innerHTML = list.map(photos && layout !== 'list' ? tiles : i => spread() && i.images.length ? shown(i).map(m => card(i, m)).join('') : card(i)).join('');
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
        : `<div class="empty">${art}<h2>아직 ${esc(viewInfo(view.kind)[0])} 자료가 없어요</h2><p>첫 번째 자료를 등록해 보세요.</p><button class="btn" data-act="new">${icon('plus')}새 자료</button></div>`;
}

function drawLook() {
  const l = look(), list = layoutNow() === 'list';
  const pick = (kind, opts, cur) => opts.map(([v, body]) => `<button type="button" data-look-${kind}="${v}" aria-pressed="${v === cur}">${body}</button>`).join('');
  $('#lookRatio').innerHTML = pick('ratio', [['', '<i class="auto"></i>기본'], ...RATIOS.map(r => {
    const [w, h] = r.split(':').map(Number), k = 24 / Math.max(w, h);
    return [r, `<i style="width:${Math.round(w * k)}px;height:${Math.round(h * k)}px"></i>${r}`];
  })], ratioNow(l));
  $('#lookSize').innerHTML = pick('size', Object.entries(SIZES), l.size);
  $('#lookTags').innerHTML = pick('tags', [['pic', '사진과 함께'], ['text', '글씨만']], l.tags);
  $('#lookTagRow').hidden = !isBox(view.kind) || baseOf(view.kind) === 'note';
  $('#lookSpread').innerHTML = pick('spread', [['', '모아두기'], ['1', '펼치기']], l.spread.includes(view.kind) ? '1' : '');
  $('#lookSpreadRow').hidden = $('#lookSizeRow').hidden = list;
  $('#lookInfo').checked = list || !l.hide.includes(view.kind);
  $('#lookInfo').disabled = list;
  const name = view.kind === 'col' ? '컬렉션' : viewInfo(view.kind)[0];
  $('#lookRatioNote').textContent = `모양${list ? '' : '·여러 장'}·비율은 '${name}'에만 적용`;
  $('#lookNote').textContent = list ? '목록형에서는 항상 보여요.' : `'${name}' 화면에만 적용돼요.`;
}
async function setLook(patch, focus) {
  await saveSettings({ look: { ...look(), ...patch } });
  if (focus) $('#lookBox').querySelector(focus)?.focus();
}
function toggleLook(open = $('#lookBox').hidden) {
  $('#lookBox').hidden = !open;
  $('#lookBtn').setAttribute('aria-expanded', open);
}
$('#lookInfo').onchange = e => {
  const hide = look().hide.filter(k => k !== view.kind);
  setLook({ hide: e.target.checked ? hide : [...hide, view.kind] }).catch(x => { toast(failMsg(x)); drawLook(); });
};
document.addEventListener('pointerdown', e => { if (!$('#lookBox').hidden && !e.target.closest('#lookBox, #lookBtn')) toggleLook(false); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#lookBox').hidden) { toggleLook(false); $('#lookBtn').focus(); } });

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
const curKey = () => form.querySelector('[name=type]:checked')?.value || 'photo';
const curBase = () => baseOf(curKey());
let editing = null, draft = [], initial = '', busy = 0;
const snapshot = () => JSON.stringify([...new FormData(form)].concat(draft.map(d => [d.id, d.caption || '', d.tags || []])));

function labels() {
  const t = curBase();
  form.querySelectorAll('[data-label]').forEach(e => { e.textContent = nameOf(curKey(), e.dataset.label); });
  const prompt = t === 'prompt', box = $('#fields');
  form.classList.toggle('asPrompt', prompt);
  if (prompt) form.querySelector('[data-label=title]').insertAdjacentHTML('beforeend', ' <span class="req" aria-label="필수">*</span>');
  $('#edSub').textContent = prompt ? '이미지와 프롬프트, 관련 메모를 함께 보관하세요.' : '';
  form.title.placeholder = prompt ? '예: 샬롯 — 겨울 컨셉아트' : '비워 두면 내용 첫 줄이 제목이 돼요';
  form.collection.placeholder = prompt ? '예: W.W OPS' : '예: 여행, 디자인';
  form.tags.placeholder = prompt ? '캐릭터, 구도, 조명 (쉼표로 구분)' : '쉼표로 구분';
  form.body.placeholder = prompt ? 'Positive prompt, tags…' : '';
  $('#files').accept = prompt ? PROMPT_TYPES.join(',') : 'image/*';
  $('#dropHint').textContent = prompt ? `PNG · JPG · WEBP · GIF · AVIF / 1장 ${PROMPT_MB}MB 이하` : '붙여넣기(Ctrl+V)도 돼요';
  // 종류에 맞게 칸을 늘어놓는다. 이 종류에 없는 칸이라도 이미 쓴 내용이 있으면 숨기지 않는다.
  const blocks = [...box.children], order = LAYOUT[t].map(f => f.replace('/', ''));
  for (const b of blocks) {
    b.classList.toggle('half', LAYOUT[t].includes(b.dataset.f + '/'));
    b.hidden = !order.includes(b.dataset.f) && !form[b.dataset.f]?.value.trim();
  }
  order.forEach(f => box.append(blocks.find(b => b.dataset.f === f)));
  blocks.filter(b => !order.includes(b.dataset.f)).forEach(b => box.append(b));
  drawTags();
}
const splitTags = v => [...new Set(v.split(',').map(t => t.trim().replace(/^#/, '')).filter(Boolean))];
function drawTags() {
  const on = splitTags(form.tags.value);
  $('#tagPick').innerHTML = tagFolders(curKey()).slice(0, 15).map(([t]) => `<button type="button" data-pick="${esc(t)}" aria-pressed="${on.includes(t)}">${esc(t)}</button>`).join('');
}
function drawThumbs() {
  $('#photoCount').textContent = curBase() === 'prompt' ? `${draft.length}/${PROMPT_MAX}` : '';
  $('#plBox').hidden = draft.length < 2;
  // 사진 자료는 사진마다 메모를 적는다. 다른 종류는 이미 적힌 메모가 있을 때만 보인다.
  const t = curKey(), wants = d => baseOf(t) === 'photo' || d.caption, tagged = d => baseOf(t) !== 'note' || d.tags?.length;
  $('#thumbs').classList.toggle('caps', draft.some(d => wants(d) || tagged(d)));
  const several = draft.length > 1;
  $('#sortHint').hidden = !several;
  cancelAnimationFrame(pull?.frame); pull = null; // 끄는 중에 다시 그리면 끌기를 멈춘다
  $('#thumbs').innerHTML = draft.map((d, k) => `<div data-id="${esc(d.id)}"><span class="th"><img alt="${esc(d.name)}" draggable="false" src="${thumbUrl(d)}">${several ? `<button type="button" class="pull" data-pull="${k}" aria-label="${k + 1}번째 사진 순서 변경. 끌거나 화살표 키로 옮기세요.">${icon('grab')}</button>` : ''}${several ? '<i class="rep">대표</i>' : ''}</span><button type="button" data-drop="${k}" aria-label="${esc(d.name)} 빼기">${icon('x')}</button>${wants(d) || tagged(d) ? '<div class="per">' : ''}${wants(d) ? `<label>${customName(t, 'caption') ? `<span class="cl">${esc(customName(t, 'caption'))}</span>` : ''}<textarea rows="3" data-cap="${k}" aria-label="${k + 1}번째 사진: ${esc(nameOf(t, 'caption'))}" placeholder="${esc(customName(t, 'caption') || '이 사진에 대한 메모')}">${esc(d.caption)}</textarea></label>` : ''}${tagged(d) ? `<label>${customName(t, 'imgTags') ? `<span class="cl">${esc(customName(t, 'imgTags'))}</span>` : ''}<input data-itag="${k}" autocomplete="off" aria-label="${k + 1}번째 사진: ${esc(nameOf(t, 'imgTags'))}" placeholder="이 사진의 태그 (쉼표로 구분)" value="${esc((d.tags || []).join(', '))}"></label><div class="ipick" role="group" aria-label="쓰던 태그 고르기"></div>` : ''}${wants(d) || tagged(d) ? '</div>' : ''}</div>`).join('');
}
// 태그를 적고 있는 사진 아래에만 쓰던 태그를 보여 준다
function drawImgTags(k) {
  const on = draft[k].tags || [];
  const pool = [...new Set([...draft.flatMap(d => d.tags || []), ...tagFolders(curKey()).map(([t]) => t)])].slice(0, 12);
  $('#thumbs').querySelectorAll('.ipick').forEach(e => { e.innerHTML = ''; });
  $(`#thumbs [data-itag="${k}"]`).closest('.per').querySelector('.ipick').innerHTML = pool.map(t => `<button type="button" data-ipick="${esc(t)}" data-k="${k}" aria-pressed="${on.includes(t)}">${esc(t)}</button>`).join('');
}
// 사진 순서 바꾸기: {row, x, y(손가락), dx, dy(잡은 지점), id}
let pull = null;
function dragPic() {
  if (!pull) return;
  const { row } = pull, body = $('#editor .dbody'), edge = body.getBoundingClientRect(), column = $('#thumbs').classList.contains('caps');
  if (pull.y < edge.top + 40) body.scrollTop -= 8; else if (pull.y > edge.bottom - 40) body.scrollTop += 8;
  // 끄는 줄은 DOM에서 그대로 두고 이웃을 넘긴다 (줄을 옮기면 터치가 끊긴다)
  const passed = (el, dir) => {
    const b = el.getBoundingClientRect();
    if (column) return dir > 0 ? pull.y > b.top + b.height / 2 : pull.y < b.top + b.height / 2;
    return pull.x > b.left && pull.x < b.right && pull.y > b.top && pull.y < b.bottom;
  };
  const rows = [...$('#thumbs').children], at = rows.indexOf(row);
  const to = rows.findLastIndex((el, k) => k > at && passed(el, 1)), from = rows.findIndex((el, k) => k < at && passed(el, -1));
  if (to > at) row.before(...rows.slice(at + 1, to + 1));
  else if (from >= 0) row.after(...rows.slice(from, at));
  row.style.transform = '';
  const now = row.getBoundingClientRect();
  row.style.transform = `translate(${column ? 0 : pull.x - pull.dx - now.left}px,${pull.y - pull.dy - now.top}px)`;
  pull.frame = requestAnimationFrame(dragPic);
}
$('#thumbs').addEventListener('pointerdown', e => {
  // 마우스는 사진을 바로 끌 수 있고, 손가락은 화면을 넘길 수 있도록 손잡이로만 끈다
  const h = e.target.closest('[data-pull]') || (e.pointerType === 'mouse' && draft.length > 1 && e.target.closest('.th img'));
  if (!h || pull || e.button) return;
  const row = h.closest('[data-id]'), b = row.getBoundingClientRect();
  h.setPointerCapture(e.pointerId);
  pull = { row, x: e.clientX, y: e.clientY, dx: e.clientX - b.left, dy: e.clientY - b.top, id: e.pointerId };
  row.classList.add('moving');
  dragPic();
});
$('#thumbs').addEventListener('pointermove', e => { if (pull?.id === e.pointerId) { pull.x = e.clientX; pull.y = e.clientY; } });
function endPull(e) {
  if (pull?.id !== e.pointerId) return;
  if (e.type === 'pointerup') {
    pull.x = e.clientX; pull.y = e.clientY;
    cancelAnimationFrame(pull.frame); dragPic();
    const order = [...$('#thumbs').children].map(el => el.dataset.id);
    draft.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  }
  drawThumbs();
}
$('#thumbs').addEventListener('pointerup', endPull);
$('#thumbs').addEventListener('pointercancel', endPull);
$('#thumbs').addEventListener('keydown', e => {
  const at = +e.target.dataset?.pull, to = at + ({ ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key] || 0);
  if (e.target.dataset?.pull === undefined || to === at) return;
  e.preventDefault();
  if (pull || !draft[to]) return;
  [draft[at], draft[to]] = [draft[to], draft[at]];
  drawThumbs();
  $(`#thumbs [data-pull="${to}"]`).focus();
});
function openEditor(item, type) {
  editing = item || null;
  form.reset();
  $('#edTitle').textContent = item ? '자료 수정' : '새 자료 추가';
  $('#err').textContent = '';
  const key = item ? keyOf(item) : isBox(view.kind) && (!type || baseOf(view.kind) === type) ? view.kind : boxKeys().find(k => type && baseOf(k) === type) || type || boxKeys()[0] || 'photo';
  $('#typeBox').innerHTML = '<legend class="sr">보관함</legend>' + [...new Set([...boxKeys(), key])].map(k =>
    `<label><input type="radio" name="type" value="${esc(k)}" ${k === key ? 'checked' : ''}><span>${icon(boxBy(k) ? 'mark' : k)}${esc(label(k))}</span></label>`).join('');
  form.collection.value = item ? item.collection : view.kind === 'col' ? view.name : '';
  form.photoLayout.value = item?.photoLayout || 'gallery';
  form.fav.checked = item ? item.fav : view.kind === 'fav';
  if (item) {
    form.title.value = item.title; form.body.value = item.body;
    for (const k of ['model', 'negative', 'memo']) form[k].value = item[k] || '';
    form.tags.value = item.tags.join(', '); form.link.value = item.link;
  }
  if (!item && view.tag) form.tags.value = view.tag;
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
  if (curBase() === 'prompt') {
    const ok = imgs.filter(f => PROMPT_TYPES.includes(f.type) && f.size <= PROMPT_MB * 1048576), take = ok.slice(0, Math.max(0, PROMPT_MAX - draft.length));
    if (ok.length < imgs.length) toast(`PNG, JPG, WEBP, GIF, AVIF 형식의 ${PROMPT_MB}MB 이하 이미지만 넣을 수 있어요.`);
    else if (take.length < ok.length) toast(`이미지는 ${PROMPT_MAX}장까지 넣을 수 있어요.`);
    imgs.splice(0, imgs.length, ...take);
  }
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
  if (!v('title') && !v('body') && !v('negative') && !v('memo') && !draft.length && !link) { $('#err').textContent = '제목, 내용, 사진 중 하나는 넣어 주세요.'; return; }
  if (curBase() === 'prompt') {
    if (!v('title')) { $('#err').textContent = `${nameOf(curKey(), 'title')} 칸을 채워 주세요.`; return form.title.focus(); }
    if (draft.length > PROMPT_MAX) { $('#err').textContent = `프롬프트에는 이미지를 ${PROMPT_MAX}장까지 넣을 수 있어요.`; return; }
  }
  const now = Date.now(), cur = editing && items.find(i => i.id === editing.id);
  const item = {
    // 고치는 동안 다른 기기의 수정본이 들어왔다면 처음 열었던 판을 기준으로 삼아 충돌을 알아챈다
    synced: (cur && cur.updated === editing.updated ? cur : editing)?.synced, photoLayout: form.photoLayout.value,
    id: editing?.id || uid(), type: curBase(), box: boxBy(curKey()) ? curKey() : '', title: v('title'), body: form.body.value.trimEnd(), link,
    model: v('model'), negative: form.negative.value.trimEnd(), memo: form.memo.value.trimEnd(),
    collection: v('collection'), tags: splitTags(v('tags')),
    fav: form.fav.checked, images: draft.map(m => ({ ...m, caption: (m.caption || '').trim(), tags: tagList(m.tags) })), created: editing?.created || now, updated: now,
  };
  $('#save').disabled = true;
  try {
    await put(item);
    editor.close();
    toast(editing ? '수정했어요.' : '보관했어요.');
    navigator.storage?.persist?.(); // 브라우저가 임의로 지우지 않도록 요청
  } catch (x) { $('#err').textContent = failMsg(x); } finally { $('#save').disabled = false; }
};
form.addEventListener('change', e => { if (e.target.name === 'type') labelsAndThumbs(); });
form.addEventListener('focusin', e => { if (e.target.dataset.itag) drawImgTags(e.target.dataset.itag); });
form.addEventListener('input', e => { if (e.target.dataset.itag) { draft[e.target.dataset.itag].tags = splitTags(e.target.value); drawImgTags(e.target.dataset.itag); } if (e.target.dataset.cap) draft[e.target.dataset.cap].caption = e.target.value; if (e.target.name === 'tags') drawTags(); });

/* ---------- 설정 ---------- */
const setter = $('#setter');
const themeNow = () => ({ main: $('#cMain').value, sub: $('#cSub').value });
function drawSettings(t = names?.theme) {
  const main = t?.main || Theme.DEFAULT.main, sub = t?.sub || Theme.DEFAULT.sub;
  $('#cMain').value = main; $('#cSub').value = sub;
  $('#hMain').textContent = main; $('#hSub').textContent = sub;
  $('#presets').innerHTML = Theme.PRESETS.map(([n, m, s], k) => `<button type="button" data-preset="${k}" aria-pressed="${m === main && s === sub}"><i style="background:linear-gradient(110deg,${m} 50%,${s} 50%)"></i>${n}</button>`).join('');
}
async function setTheme(t) {
  Theme.apply(t); drawSettings(t);
  await saveSettings({ theme: t });
  setPref('theme', t);
}
for (const s of ['#cMain', '#cSub']) {
  $(s).oninput = () => { const t = themeNow(); Theme.apply(t); $('#hMain').textContent = t.main; $('#hSub').textContent = t.sub; };
  $(s).onchange = () => setTheme(themeNow()).catch(e => toast(failMsg(e)));
}
setter.onclose = () => { document.body.append($('#toast')); render(); };

/* ---------- 칸 이름 바꾸기 ---------- */
const namer = $('#namer');
function openNames() {
  const t = curKey(), base = baseOf(t);
  $('#nTitle').textContent = `${label(t)} 칸 이름`;
  $('#nHint').textContent = `${label(t)} 자료 전체에 적용돼요. 비워 두면 기본 이름을 써요.`;
  $('#nameFields').innerHTML = LAYOUT[base].map(f => f.replace('/', '')).flatMap(f => f !== 'photo' || base === 'note' ? [f] : base === 'photo' ? [f, 'caption', 'imgTags'] : [f, 'imgTags']).map(f =>
    `<label class="f">${esc(defaultName(t, f))}<input name="${f}" maxlength="20" autocomplete="off" value="${esc(customName(t, f))}" placeholder="${esc(defaultName(t, f))}"></label>`).join('');
  namer.showModal();
}
$('#nameForm').onsubmit = async e => {
  e.preventDefault();
  const labels = cleanNames({ ...names?.labels, [curKey()]: { ...names?.labels?.[curKey()], ...Object.fromEntries(new FormData(e.target)) } });
  try {
    await saveSettings({ labels });
    namer.close(); labelsAndThumbs();
    toast('칸 이름을 바꿨어요.');
  } catch (x) { toast(failMsg(x)); }
};
const labelsAndThumbs = () => { labels(); drawThumbs(); };

/* ---------- 보관함 추가 · 제거 ---------- */
const boxer = $('#boxer');
function drawBoxes() {
  const n = k => items.filter(i => inView(i, { kind: k })).length;
  const row = (k, act, grab = '') => `<div class="brow ${grab && parentOf(k) ? 'in' : ''}" ${grab && `data-key="${esc(k)}"`}>${grab}${icon(boxBy(k) ? 'mark' : k)}<b>${esc(viewInfo(k)[0])}<small>${n(k)}개</small></b>${act}</div>`;
  const handle = (k, name) => `<button class="grab" data-box-grab="${esc(k)}" aria-label="${esc(name)} 순서 변경. 끌거나 위아래 화살표 키로 옮기세요.">${icon('grab')}</button>`;
  const line = k => {
    if (k[0] === '/') return `<div class="gtail" data-key="${k}"><span></span></div>`;
    const g = groupBy(k);
    if (g) return `<div class="brow group" data-key="${k}">${handle(k, g.name + ' 폴더')}${icon('folder')}<b>${esc(g.name)}</b><button data-group-name="${k}">이름 변경</button><button class="danger" data-group-del="${k}" aria-label="${esc(g.name)} 폴더 풀기">폴더 풀기</button></div>`;
    return row(k, `${boxBy(k) ? `<button data-box-name="${esc(k)}">이름 변경</button>` : ''}<button class="danger" data-box-del="${esc(k)}" aria-label="${esc(viewInfo(k)[0])} 보관함 제거">제거</button>`, handle(k, viewInfo(k)[0]));
  };
  $('#boxList').innerHTML = `<div class="bhead"><h3>지금 보관함</h3><button data-act="newGroup">${icon('plus')}상위 폴더</button></div><p class="hint">왼쪽 손잡이를 끌면 순서가 바뀌어요.${groups().length ? ' 폴더 안으로 끌어 넣거나 밖으로 뺄 수 있어요.' : ''}</p>`
    + (menuTokens().map(line).join('') || '<p class="hint">남은 보관함이 없어요. 자료는 전체 자료에서 볼 수 있어요.</p>')
    + (hiddenBoxes().length ? '<h3>제거한 기본 보관함</h3>' + hiddenBoxes().map(k => row(k, `<button data-box-add="${esc(k)}">다시 추가</button>`)).join('') : '');
  markInside();
}
// 줄이 놓인 자리에 맞춰 들여쓰기와 폴더 끝 안내를 고친다
function markInside() {
  let g = '', n = 0;
  for (const el of boxRows()) {
    const k = el.dataset.key;
    if (k[0] === '/') { el.firstElementChild.textContent = n ? `'${groupBy(g)?.name}' 폴더 끝` : '보관함을 여기로 끌어 넣으세요'; el.classList.toggle('empty', !n); g = ''; }
    else if (groupBy(k)) { g = k; n = 0; }
    else { el.classList.toggle('in', !!g); if (g) n++; }
  }
}
async function saveOrder(tokens) {
  const inside = Object.fromEntries(Object.entries(names?.inside || {}).filter(([k]) => hiddenBoxes().includes(k))), next = [];
  let g = '';
  for (const k of tokens) {
    if (k[0] === '/') { g = ''; continue; }
    next.push(k);
    if (groupBy(k)) g = k; else if (g) inside[k] = g;
  }
  await saveSettings({ inside, order: orderedAll().map(k => hiddenBoxes().includes(k) ? k : next.shift()) }); // 제거해 둔 보관함의 자리는 그대로
}
const boxRows = () => [...$('#boxList').querySelectorAll('[data-key]')];
// at번째 줄과 함께 움직이는 줄들의 범위. 폴더는 안에 든 보관함까지 한 덩어리다
const span = (keys, at) => {
  const k = keys[at];
  return k[0] === '/' ? [keys.indexOf(k.slice(1)), at] : groupBy(k) ? [at, keys.indexOf('/' + k)] : [at, at];
};
let grab = null; // 끌고 있는 줄 {row, start, y, id}
function dragBox() {
  if (!grab) return;
  const { row } = grab, body = $('#boxer .dbody'), edge = body.getBoundingClientRect(), top = body.scrollTop;
  // 목록 끝에 닿으면 저절로 넘긴다
  if (grab.y < edge.top + 36) body.scrollTop -= 7; else if (grab.y > edge.bottom - 36) body.scrollTop += 7;
  grab.start -= body.scrollTop - top;
  const whole = !!groupBy(row.dataset.key), tall = l => l.reduce((h, el) => h + el.offsetHeight, 0);
  let mine;
  // 끄는 줄은 DOM에서 그대로 두고 이웃을 넘긴다 (줄을 옮기면 터치가 끊긴다)
  for (;;) {
    const rows = boxRows(), keys = rows.map(el => el.dataset.key), [from, to] = span(keys, rows.indexOf(row)), d = grab.y - grab.start;
    const side = at => { if (!rows[at]) return []; const [a, b] = whole ? span(keys, at) : [at, at]; return rows.slice(a, b + 1); };
    mine = rows.slice(from, to + 1);
    const near = d > 0 ? side(to + 1) : d < 0 ? side(from - 1) : [], h = tall(near);
    if (!near.length || Math.abs(d) <= h / 2) break;
    if (d > 0) { grab.start += h; row.before(...near); } else { grab.start -= h; mine.at(-1).after(...near); }
  }
  for (const el of mine) { el.classList.add('moving'); el.style.transform = `translateY(${grab.y - grab.start}px)`; }
  markInside();
  grab.frame = requestAnimationFrame(dragBox);
}
$('#boxList').addEventListener('pointerdown', e => {
  const h = e.target.closest('[data-box-grab]');
  if (!h || grab || e.button) return;
  h.setPointerCapture(e.pointerId);
  grab = { row: h.closest('.brow'), start: e.clientY, y: e.clientY, id: e.pointerId };
  dragBox();
});
$('#boxList').addEventListener('pointermove', e => { if (grab?.id === e.pointerId) grab.y = e.clientY; });
async function endDrag(e) {
  if (grab?.id !== e.pointerId) return;
  if (e.type === 'pointerup') { grab.y = e.clientY; cancelAnimationFrame(grab.frame); dragBox(); }
  cancelAnimationFrame(grab.frame);
  const order = boxRows().map(r => r.dataset.key);
  grab = null;
  try { if (e.type === 'pointerup' && order.join() !== menuTokens().join()) await saveOrder(order); } catch (x) { toast(failMsg(x)); }
  drawBoxes();
}
$('#boxList').addEventListener('pointerup', endDrag);
$('#boxList').addEventListener('pointercancel', endDrag);
$('#boxList').addEventListener('keydown', async e => {
  const key = e.target.dataset?.boxGrab, by = { ArrowUp: -1, ArrowDown: 1 }[e.key];
  if (!key || !by) return;
  e.preventDefault();
  const order = menuTokens(), whole = !!groupBy(key), [from, to] = span(order, order.indexOf(key)), next = by < 0 ? from - 1 : to + 1;
  if (grab || !order[next]) return;
  const [a, b] = whole ? span(order, next) : [next, next], mine = order.slice(from, to + 1), near = order.slice(a, b + 1);
  order.splice(Math.min(from, a), mine.length + near.length, ...(by < 0 ? [...mine, ...near] : [...near, ...mine]));
  try { await saveOrder(order); } catch (x) { return toast(failMsg(x)); }
  drawBoxes();
  $('#boxList').querySelector(`[data-box-grab="${key}"]`)?.focus();
});
function askGroup(old = '') {
  const name = prompt('상위 폴더 이름', old)?.trim().slice(0, 20);
  if (!name || name === old) return '';
  if (groups().some(g => g.name === name)) { toast('같은 이름의 폴더가 있어요.'); return ''; }
  return name;
}
async function newGroup() {
  const name = askGroup();
  if (!name) return;
  const id = 'g' + uid();
  await saveSettings({ groups: [...groups(), { id, name }] });
  drawBoxes();
  $(`#boxList [data-key="${id}"]`).scrollIntoView({ block: 'center' });
  toast(`'${name}' 폴더를 만들었어요.`);
}
async function removeGroup(id) {
  const old = { groups: groups(), inside: names.inside, order: names.order };
  await saveSettings({ groups: groups().filter(g => g.id !== id) });
  drawBoxes();
  toast('폴더를 풀었어요. 안에 있던 보관함은 그대로 있어요.', '되돌리기', async () => {
    try { await saveSettings(old); drawBoxes(); } catch (x) { toast(failMsg(x)); }
  });
}
async function removeBox(key) {
  const name = viewInfo(key)[0], box = boxBy(key), n = items.filter(i => inView(i, { kind: key })).length;
  const where = box && !hiddenBoxes().includes(box.base) ? `'${TYPES[box.base]}'과 '전체 자료'` : "'전체 자료'";
  if (n && !confirm(`'${name}' 보관함을 제거할까요?\n\n안에 있는 자료 ${n}개는 지워지지 않고 ${where}에서 계속 볼 수 있어요.`)) return;
  const at = boxes().indexOf(box);
  await saveSettings(box ? { boxes: boxes().filter(b => b.id !== key) } : { hidden: [...hiddenBoxes(), key] });
  drawBoxes();
  toast('보관함을 제거했어요.', '되돌리기', async () => {
    try {
      const list = [...boxes()];
      if (box) list.splice(at, 0, box);
      await saveSettings(box ? { boxes: list } : { hidden: hiddenBoxes().filter(k => k !== key) });
      drawBoxes();
    } catch (x) { toast(failMsg(x)); }
  });
}
$('#boxForm').onsubmit = async e => {
  e.preventDefault();
  const name = e.target.boxName.value.trim(), base = new FormData(e.target).get('base');
  if (!name) return;
  if ([...Object.keys(VIEWS), ...boxes().map(b => b.id)].some(k => viewInfo(k)[0] === name)) return toast('같은 이름의 보관함이 있어요.');
  const id = 'b' + uid();
  try {
    await saveSettings({ boxes: [...boxes(), { id, name, base }] });
    boxer.close();
    view = { kind: id };
    render(); scrollTo(0, 0);
    toast(`'${name}' 보관함을 만들었어요.`);
  } catch (x) { toast(failMsg(x)); }
};
boxer.onclose = () => document.body.append($('#toast'));

/* ---------- 자세히 보기 ---------- */
let fullUrls = [];
function openViewer(id) {
  const i = items.find(x => x.id === id);
  if (!i) return;
  fullUrls = i.images.map(im => URL.createObjectURL(im.blob));
  // 직접 지은 칸 이름만 자료 화면에 함께 보여 준다
  const cl = f => customName(keyOf(i), f) ? `<span class="cl">${esc(customName(keyOf(i), f))}</span>` : '';
  const pre = f => customName(keyOf(i), f) ? esc(customName(keyOf(i), f)) + ': ' : '';
  viewer.className = i.type;
  viewer.innerHTML = `<div class="dhead"><h2 id="vTitle">${esc(titleOf(i))}</h2><button class="icon" data-act="closeViewer" aria-label="닫기">${icon('x')}</button></div>
    <div class="dbody">${i.images.some(m => m.caption || m.tags?.length)
      ? `<div class="figs${i.images.length > 1 && i.photoLayout !== 'list' ? '' : ' one'}">${i.images.map((im, k) => `<figure><button data-zoom aria-label="${k + 1}번째 사진 크게 보기"><img alt="" src="${fullUrls[k]}"></button>${im.caption ? `<figcaption>${cl('caption')}${esc(im.caption)}</figcaption>` : ''}${im.tags?.length ? `<p class="itags">${pre('imgTags') ? `<span>${pre('imgTags').trim()}</span>` : ''}${im.tags.map(t => `<span class="tag">#${esc(t)}</span>`).join('')}</p>` : ''}</figure>`).join('')}</div>`
      : i.images.length > 1 && i.photoLayout !== 'list'
      ? `<div class="gallery">${i.images.map((im, k) => `<button data-zoom aria-label="${esc(im.name)} 크게 보기"><img alt="" src="${fullUrls[k]}"></button>`).join('')}</div>`
      : i.images.map((im, k) => `<img class="full" alt="${esc(im.name)}" src="${fullUrls[k]}">`).join('')}
    ${i.type === 'prompt' || i.negative || i.memo || i.model
      ? ['model', 'body', 'negative', 'memo'].filter(f => i[f]).map(f => `<div class="block"><div class="row"><span class="cl">${esc(nameOf(keyOf(i), f))}</span>${f === 'body' || f === 'negative' ? `<button data-copy="${esc(i.id)}" data-field="${f}" aria-label="${esc(nameOf(keyOf(i), f))} 복사">복사</button>` : ''}</div><div class="text ${f === 'body' || f === 'negative' ? 'code' : ''}">${esc(i[f])}</div></div>`).join('')
      : i.body ? `${cl('body')}<div class="text">${esc(i.body)}</div>` : ''}
    <div class="facts"><span>${label(keyOf(i))}</span>${i.collection ? `<span>${pre('collection')}${esc(i.collection)}</span>` : ''}<span>등록 ${day(i.created)}</span><span>수정 ${day(i.updated)}</span>
    ${i.tags.length && pre('tags') ? `<span>${pre('tags').trim()}</span>` : ''}${i.tags.map(t => `<span class="tag">#${esc(t)}</span>`).join('')}${/^https?:\/\//i.test(i.link) ? `${pre('link') ? `<span>${pre('link').trim()}</span>` : ''}<a href="${esc(i.link)}" target="_blank" rel="noopener noreferrer">${esc(i.link)}</a>` : ''}</div></div>
    <div class="dfoot"><button class="btn ghost danger" data-del="${esc(i.id)}" style="margin-right:auto">삭제</button>
    ${i.images.length ? `<button class="btn ghost" data-dl="${esc(i.id)}">사진 저장</button>` : ''}
    <button class="btn ghost" data-edit="${esc(i.id)}">수정</button>${i.body ? `<button class="btn" data-copy="${esc(i.id)}">${i.type === 'prompt' ? '프롬프트 복사' : '내용 복사'}</button>` : ''}</div>`;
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
    return { id: im.id, name: im.name, caption: im.caption || '', tags: im.tags || [], type: im.blob.type, file };
  }) }));
  files.unshift({ name: 'data.json', blob: new Blob([JSON.stringify({ app: 'my-archive', version: 1, names: names?.labels || {}, boxes: boxes(), hidden: hiddenBoxes(), order: names?.order, groups: groups(), inside: names?.inside, look: names?.look, theme: names?.theme, stickers: names?.stickers, pics: names?.pics, items: data }, null, 1)]) });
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
      images.push({ id: str(im.id) || uid(), name: str(im.name), caption: str(im.caption), tags: tagList(im.tags), blob, thumb: await makeThumb(blob) });
    }
    list.push(clean(r, images));
  }
  // 설정은 합치되, 이 기기에서 이미 정한 것을 우선한다
  const old = cleanSettings({ labels: data.names, boxes: data.boxes, hidden: data.hidden, order: data.order, groups: data.groups, inside: data.inside, look: data.look, theme: data.theme, stickers: data.stickers, pics: data.pics });
  const next = cleanSettings({ labels: { ...old.labels, ...names?.labels }, boxes: [...boxes(), ...old.boxes], hidden: names ? hiddenBoxes() : old.hidden, order: names?.order?.length ? names.order : old.order, groups: groups().length ? groups() : old.groups, inside: groups().length ? names.inside : old.inside, look: names?.look || old.look,
    theme: names?.theme?.main ? names.theme : old.theme, ...(names?.stickers?.length ? { stickers: names.stickers, pics: names.pics } : { stickers: old.stickers, pics: old.pics }) });
  if (JSON.stringify(next) !== JSON.stringify(cleanSettings(names || {}))) await saveSettings(next);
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
  boxes: () => { document.body.classList.remove('nav-open'); $('#boxForm').reset(); drawBoxes(); boxer.showModal(); },
  look: () => toggleLook(),
  settings: () => { document.body.classList.remove('nav-open'); drawSettings(); setter.showModal(); },
  closeSettings: () => setter.close(),
  deco: () => { setter.close(); scrollTo(0, 0); Deco.open(); }, decoDone: () => Deco.close(), stkUpload: () => $('#stkFile').click(),
  foldNav: () => { setPref('navShut', !prefs.navShut); render(); }, newGroup,
  closeBoxes: () => boxer.close(),
  names: openNames, closeNames: () => namer.close(),
  resetNames: () => $('#nameFields').querySelectorAll('input').forEach(i => { i.value = ''; }),
  closeEditor, closeViewer: () => viewer.close(),
  export: () => exportAll().catch(e => toast('백업하지 못했어요. ' + e.message)),
  import: () => $('#restore').click(),
  clear: () => { $('#q').value = ''; render(); },
  foldTags: () => { setPref('folders', !prefs.folders); render(); $('#foldBtn').focus(); },
  folders: () => { allFolders = !allFolders; render(); },
  renameTag: async () => {
    const { kind, tag } = view, to = prompt('태그 폴더 이름', tag)?.replaceAll(',', ' ').trim().replace(/^#/, '');
    if (!to || to === tag) return;
    const swap = l => tagList((l || []).map(t => t === tag ? to : t));
    await put(...items.filter(i => keyOf(i) === kind && allTags(i).includes(tag)).map(i => ({ ...i, tags: swap(i.tags), images: i.images.map(m => ({ ...m, tags: swap(m.tags) })), updated: Date.now() })));
    view = { kind, tag: to };
    render();
  },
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
    } else if (d.layout) await setLook({ layouts: { ...look().layouts, [view.kind]: d.layout } });
    else if (d.tag !== undefined) { view = view.tag === d.tag ? { kind: view.kind } : { kind: view.kind, tag: d.tag }; render(); scrollTo(0, 0); }
    else if (d.pick) {
      const now = splitTags(form.tags.value);
      form.tags.value = (now.includes(d.pick) ? now.filter(t => t !== d.pick) : [...now, d.pick]).join(', ');
      drawTags();
      $('#tagPick').querySelector(`[data-pick="${CSS.escape(d.pick)}"]`)?.focus();
    }
    else if (d.ipick) {
      const im = draft[d.k], now = im.tags || [];
      im.tags = now.includes(d.ipick) ? now.filter(t => t !== d.ipick) : [...now, d.ipick];
      $(`#thumbs [data-itag="${d.k}"]`).value = im.tags.join(', ');
      drawImgTags(d.k);
      $('#thumbs').querySelector(`[data-ipick="${CSS.escape(d.ipick)}"]`)?.focus();
    }
    else if (d.preset) { const [, main, sub] = Theme.PRESETS[d.preset]; await setTheme({ main, sub }); $('#presets').querySelector(`[data-preset="${d.preset}"]`).focus(); }
    else if (d.stkAdd) Deco.add(d.stkAdd);
    else if (d.stkTool) Deco.tool(d.stkTool);
    else if (d.stkPic) Deco.dropPic(d.stkPic);
    else if (d.lookRatio !== undefined) await setLook({ ratios: { ...look().ratios, [view.kind]: d.lookRatio } }, `[data-look-ratio="${d.lookRatio}"]`);
    else if (d.lookSpread !== undefined) {
      const rest = look().spread.filter(k => k !== view.kind);
      await setLook({ spread: d.lookSpread ? [...rest, view.kind] : rest }, `[data-look-spread="${d.lookSpread}"]`);
    }
    else if (d.lookTags) await setLook({ tags: d.lookTags }, `[data-look-tags="${d.lookTags}"]`);
    else if (d.lookSize) await setLook({ size: d.lookSize }, `[data-look-size="${d.lookSize}"]`);
    else if (d.boxDel) await removeBox(d.boxDel);
    else if (d.gfold) {
      const shut = (prefs.shutGroups || []).filter(groupBy);
      setPref('shutGroups', shut.includes(d.gfold) ? shut.filter(g => g !== d.gfold) : [...shut, d.gfold]);
      render();
      $(`#nav [data-gfold="${d.gfold}"]`)?.focus();
    }
    else if (d.groupDel) await removeGroup(d.groupDel);
    else if (d.groupName) {
      const to = askGroup(groupBy(d.groupName).name);
      if (to) { await saveSettings({ groups: groups().map(g => g.id === d.groupName ? { ...g, name: to } : g) }); drawBoxes(); }
    }
    else if (d.boxAdd) { await saveSettings({ hidden: hiddenBoxes().filter(k => k !== d.boxAdd) }); drawBoxes(); }
    else if (d.boxName) {
      const to = prompt('보관함 이름', label(d.boxName))?.trim();
      if (to) { await saveSettings({ boxes: boxes().map(b => b.id === d.boxName ? { ...b, name: to } : b) }); drawBoxes(); }
    }
    else if (d.open) openViewer(d.open);
    else if (d.fav) {
      const i = find(d.fav);
      await put({ ...i, fav: !i.fav });
      document.querySelector(`[data-fav="${CSS.escape(d.fav)}"]`)?.focus();
    } else if (d.drop) { draft.splice(+d.drop, 1); drawThumbs(); }
    else if (d.zoom !== undefined) b.classList.toggle('big');
    else if (d.edit) { const i = find(d.edit); viewer.close(); openEditor(i); }
    else if (d.copy) await copy(find(d.copy)[d.field || 'body']);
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

Deco.init();
(async () => {
  try { await switchDb(Sync.account()); Sync.init(); }
  catch { render(); toast('이 브라우저에서는 저장소를 쓸 수 없어요. 시크릿 모드라면 일반 창에서 열어 주세요.'); }
})();
