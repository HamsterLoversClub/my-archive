'use strict';
// Google Drive의 앱 전용 공간(appDataFolder)과 자료를 맞춘다.
// item-<id>: 자료 1건(JSON), img-<id>: 원본 사진. 각 자료의 rev(변경 번호)를 비교한다.
const Sync = (() => {
  const SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
  const API = 'https://www.googleapis.com/drive/v3/files', UP = 'https://www.googleapis.com/upload/drive/v3/files';
  const load = () => { try { return JSON.parse(localStorage.getItem('archive-google')) || {}; } catch { return {}; } };
  let auth = load(); // {on, email, token, until}
  const save = () => localStorage.setItem('archive-google', JSON.stringify(auth));
  let client, running = false, again = false, lastRun = 0, timer, message = '', error = false;
  const valid = () => auth.on && auth.token && auth.until > Date.now() + 60000;

  function say(m, bad = false) { message = m; error = bad; paint(); }
  function paint() {
    $('#gName').textContent = !auth.on ? 'Google로 로그인' : valid() ? '지금 동기화' : 'Google 다시 연결';
    $('#gOut').hidden = !auth.on;
    $('#gState').textContent = [auth.on && auth.email, message || (!auth.on ? '로그인하면 다른 기기에서도 볼 수 있어요.' : valid() ? '' : '연결 시간이 끝났어요. 다시 연결하면 이어서 동기화돼요.')].filter(Boolean).join('\n');
    $('#gState').classList.toggle('warn', error || !!(auth.on && !valid()));
  }

  function init() {
    paint();
    addEventListener('storage', e => { // 다른 탭에서 로그인·로그아웃한 경우
      if (e.key !== 'archive-google') return;
      const next = load();
      if ((next.email || '') !== (auth.email || '')) location.reload();
      else { auth = next; paint(); }
    });
    if (!GOOGLE_CLIENT_ID) return;
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => {
      client = google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE_CLIENT_ID, scope: SCOPE,
        callback: async r => {
          if (r.error) return say('로그인하지 못했어요. (' + r.error + ')', true);
          if (!google.accounts.oauth2.hasGrantedAllScopes(r, SCOPE)) return say('Google Drive 앱 데이터 권한을 허용해야 동기화할 수 있어요.', true);
          try { await signIn(r); } catch (e) { say('로그인하지 못했어요. ' + e.message, true); }
        },
        error_callback: e => say(e.type === 'popup_failed_to_open' ? '팝업이 막혔어요. 이 사이트의 팝업을 허용해 주세요.' : '로그인 창이 닫혔어요.', true),
      });
    };
    s.onerror = () => { if (auth.on) say('Google에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.', true); };
    document.head.append(s);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastRun > 30000) poke(0); else paint(); });
    setInterval(() => { if (!document.hidden && Date.now() - lastRun > 120000) poke(0); paint(); }, 30000);
    poke(0);
  }

  async function signIn(r) {
    // 어느 계정인지 확인되기 전에는 저장 공간을 바꾸거나 동기화하지 않는다
    const a = await (await call('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', {}, r.access_token)).json();
    const email = a.user?.emailAddress;
    if (!email) throw new Error('계정을 확인할 수 없어요.');
    const guest = auth.on ? [] : items;
    const changed = auth.email !== email;
    if (changed && editor.open) throw new Error('작성 중인 자료를 먼저 저장해 주세요.');
    if (changed && running) throw new Error('동기화가 끝난 뒤 다시 시도해 주세요.');
    if (changed) {
      viewer.close();
      const before = db;
      const move = guest.length && confirm(`로그인하기 전에 저장한 자료 ${guest.length}개를 ${email} 계정으로 옮길까요?\n\n본인 자료가 아니라면 [취소]를 누르세요.`);
      const target = await openDb(email);
      if (move) {
        const has = await readAll(target), ids = new Set(has.map(i => i.id));
        await write(s => [...guest, ...(names ? [names] : [])].filter(i => !ids.has(i.id)).forEach(i => s.put({ ...i, synced: undefined })), target);
        await write(s => s.clear(), before);
      }
      target.close();
    }
    auth = { on: true, email, token: r.access_token, until: Date.now() + r.expires_in * 1000 };
    save();
    if (changed) await switchDb(email);
    run();
  }

  function button() {
    if (!GOOGLE_CLIENT_ID) return toast('예전 화면이 열려 있어요. 새로고침한 뒤 다시 눌러 주세요.');
    if (valid()) return run();
    if (!client) return toast('Google 로그인을 준비하고 있어요. 잠시 뒤 다시 눌러 주세요.');
    client.requestAccessToken(auth.email ? { prompt: '', login_hint: auth.email } : { prompt: 'select_account' });
  }
  async function logout() {
    if (running) return toast('동기화가 끝난 뒤 다시 눌러 주세요.');
    const dirty = [...items, ...tombs.values(), ...(names ? [names] : [])].some(i => i.rev !== i.synced);
    const wipe = db && items.length && !dirty && confirm('이 기기에 있는 자료도 지울까요?\n\nGoogle Drive에는 그대로 남아 있어서 다시 로그인하면 볼 수 있어요. 공용 컴퓨터라면 [확인]을 누르세요.\n\n[취소]를 누르면 화면에서는 사라지지만 이 기기에 남겨 두어 다음 로그인이 빨라요.');
    clearTimeout(timer);
    if (wipe) await write(s => s.clear());
    auth = {}; save(); say('');
    await switchDb('');
    toast(dirty ? '로그아웃했어요. 아직 동기화되지 않은 자료는 다시 로그인하면 이어서 올라가요.' : '로그아웃했어요.');
  }
  function poke(ms = 1500) {
    if (!valid()) return paint();
    clearTimeout(timer);
    timer = setTimeout(run, ms);
  }

  async function call(url, opt = {}, token = auth.token) {
    for (let n = 0; ; n++) {
      const r = await fetch(url, { ...opt, headers: { ...opt.headers, Authorization: 'Bearer ' + token } });
      if (r.ok) return r;
      const text = await r.text();
      if (r.status === 401) { auth.token = ''; save(); throw new Error('연결 시간이 끝났어요. 다시 연결해 주세요.'); }
      if (/storageQuotaExceeded/.test(text)) throw new Error('Google Drive 저장 공간이 부족해요.');
      if (/accessNotConfigured|SERVICE_DISABLED/.test(text)) throw new Error('Google Cloud에서 Drive API를 켜 주세요.');
      if (n < 4 && (r.status === 429 || r.status >= 500 || /rateLimitExceeded/i.test(text))) { await new Promise(k => setTimeout(k, 1000 * 2 ** n)); continue; }
      const e = new Error('Google Drive 오류 (' + r.status + ')');
      e.status = r.status;
      throw e;
    }
  }
  async function listRemote() {
    const recs = new Map(), imgs = new Map();
    let page = '';
    do {
      const q = new URLSearchParams({ spaces: 'appDataFolder', pageSize: '1000', fields: 'nextPageToken,files(id,name,appProperties)' });
      if (page) q.set('pageToken', page);
      const r = await (await call(API + '?' + q)).json();
      for (const f of r.files) {
        if (f.name.startsWith('img-')) imgs.set(f.name.slice(4), f.id);
        else if (f.name.startsWith('item-')) {
          const id = f.name.slice(5), rec = { id, file: f.id, rev: +f.appProperties?.rev || 0, deleted: f.appProperties?.deleted === '1' };
          if (!recs.has(id) || recs.get(id).rev < rec.rev) recs.set(id, rec);
        }
      }
      page = r.nextPageToken;
    } while (page);
    return { recs, imgs };
  }
  async function upload(meta, blob, file) {
    const start = await call(`${UP}${file ? '/' + file : ''}?uploadType=resumable&fields=id`, {
      method: file ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': blob.type || 'application/octet-stream' },
      body: JSON.stringify(file ? meta : { ...meta, parents: ['appDataFolder'] }),
    });
    return (await (await call(start.headers.get('Location'), { method: 'PUT', body: blob })).json()).id;
  }
  const fetchBlob = async f => (await call(`${API}/${f}?alt=media`)).blob();

  const content = i => JSON.stringify([i.type, i.box || '', i.title, i.body, i.link, i.collection, i.tags, i.photoLayout, i.model || '', i.negative || '', i.memo || '', i.images.map(m => [m.id, m.caption || '', m.tags || []])]);
  const local = id => id === NAMES_ID ? names : items.find(i => i.id === id) || tombs.get(id);

  async function push(rec, r, imgs) {
    if (!rec.deleted) for (const m of rec.images || []) if (!imgs.has(m.id)) imgs.set(m.id, await upload({ name: 'img-' + m.id }, m.blob));
    const { synced, gone = [], images = [], ...rest } = rec;
    const body = rec.deleted ? { id: rec.id, deleted: true } : { ...rest, images: images.map(m => ({ id: m.id, name: m.name, caption: m.caption || '', tags: m.tags || [], type: m.blob.type })) };
    await upload({ name: 'item-' + rec.id, appProperties: { rev: String(rec.rev), deleted: rec.deleted ? '1' : '0' } }, new Blob([JSON.stringify(body)], { type: 'application/json' }), r?.file);
    // 이번에 빠진 사진을 Drive에서도 정리 (실패해도 자료에는 영향 없음)
    for (const id of gone) if (imgs.has(id)) try { await call(`${API}/${imgs.get(id)}`, { method: 'DELETE' }); imgs.delete(id); } catch (e) { if (e.status !== 404) throw e; }
    const cur = local(rec.id);
    if (cur) await store({ ...cur, synced: rec.rev, gone: cur.rev === rec.rev ? [] : cur.gone });
  }
  async function fetchItem(r, imgs, have) {
    const d = JSON.parse(await (await fetchBlob(r.file)).text());
    if (d.deleted) return null;
    if (r.id === NAMES_ID) return { id: NAMES_ID, settings: true, ...cleanSettings(d), rev: r.rev, synced: r.rev, gone: [] };
    const mine = new Map((have?.images || []).map(m => [m.id, m])), images = [];
    for (const m of d.images || []) {
      if (mine.has(m.id)) { images.push({ ...mine.get(m.id), caption: str(m.caption), tags: tagList(m.tags) }); continue; }
      if (!imgs.has(m.id)) throw new Error('사진이 아직 다 올라오지 않았어요.');
      const blob = new Blob([await fetchBlob(imgs.get(m.id))], { type: m.type });
      images.push({ id: m.id, name: m.name, caption: str(m.caption), tags: tagList(m.tags), blob, thumb: await makeThumb(blob) });
    }
    return { ...clean(d, images), rev: r.rev, synced: r.rev, gone: [] };
  }

  async function one(id, r, imgs) {
    const l = local(id);
    if (!r) { if (l && !l.deleted) await push(l, null, imgs); return; }
    if (l && l.rev === r.rev) { if (l.synced !== l.rev) await store({ ...l, synced: l.rev }); return; }
    const mineNew = l && l.rev !== l.synced, theirsNew = !l || r.rev !== l.synced;
    if (mineNew && (!theirsNew || (r.deleted && !l.deleted))) return push(l, r, imgs);
    if (r.deleted) { await store({ id, deleted: true, rev: r.rev, synced: r.rev }); return; }
    const theirs = await fetchItem(r, imgs, l?.deleted ? null : l);
    if (!theirs || local(id)?.rev !== l?.rev) { again = true; return; } // 그 사이 여기서 바뀌었으면 다음 차례에
    if (mineNew && !l.deleted && !l.settings && content(l) !== content(theirs)) {
      // 양쪽에서 고친 자료: 어느 쪽도 버리지 않고 이 기기의 것을 사본으로 남긴다
      const copy = { ...l, id: uid(), title: titleOf(l) + ' (사본)', images: l.images.map(m => ({ ...m, id: uid() })), synced: undefined, gone: [] };
      await store(theirs, copy);
      await push(copy, null, imgs);
      toast('두 기기에서 함께 고친 자료가 있어 사본을 남겼어요.');
    } else if (mineNew && !l.deleted && l.rev > r.rev) await push(l, r, imgs);
    else await store(theirs);
  }

  async function run() {
    if (running) { again = true; return; }
    if (!valid() || !db) return paint();
    running = true; again = false; lastRun = Date.now();
    say('동기화하는 중…');
    let failed;
    const work = async () => {
      const { recs, imgs } = await listRemote();
      for (const id of new Set([...recs.keys(), ...items.map(i => i.id), ...tombs.keys(), ...(names ? [NAMES_ID] : [])])) {
        try { await one(id, recs.get(id), imgs); }
        catch (e) { failed = e; if (!valid() || e instanceof TypeError || /부족/.test(e.message)) break; }
      }
    };
    try {
      // 탭을 여러 개 열어도 한 번에 하나만 동기화
      if (navigator.locks) await navigator.locks.request('my-archive-sync', async () => { await reload(); await work(); });
      else await work();
    } catch (e) { failed = e; }
    running = false;
    const time = new Date().toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
    if (failed) say(failed instanceof TypeError ? '인터넷에 연결되면 다시 동기화할게요.' : failed.message, true);
    else say('동기화 완료 · ' + time);
    if (again) poke();
  }
  return { account: () => (auth.on && auth.email) || '', init, button, logout, poke };
})();
