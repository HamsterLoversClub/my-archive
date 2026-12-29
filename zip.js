'use strict';
// 외부 라이브러리 없이 ZIP을 만들고 읽는 최소 구현.
const Zip = (() => {
  const table = Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n;
  });
  const crc32 = bytes => {
    let c = 0xffffffff;
    for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  // [바이트 수, 값] 목록을 리틀 엔디언으로 기록
  const pack = fields => {
    const v = new DataView(new ArrayBuffer(fields.reduce((n, f) => n + f[0], 0)));
    let p = 0;
    for (const [size, val] of fields) {
      size === 2 ? v.setUint16(p, val, true) : v.setUint32(p, val, true);
      p += size;
    }
    return v.buffer;
  };

  // files: [{name, blob}]
  async function create(files) {
    if (files.length > 65000) throw new Error('파일이 너무 많아요.');
    const out = [], central = [];
    let offset = 0;
    for (const { name, blob } of files) {
      const n = new TextEncoder().encode(name);
      const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
      const common = [[2, 0x800], [2, 0], [2, 0], [2, 0x21], [4, crc], [4, blob.size], [4, blob.size], [2, n.length], [2, 0]];
      out.push(pack([[4, 0x04034b50], [2, 20], ...common]), n, blob);
      central.push(pack([[4, 0x02014b50], [2, 20], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, offset]]), n);
      offset += 30 + n.length + blob.size;
      if (offset > 0xf0000000) throw new Error('백업 용량이 4GB를 넘어 하나의 파일로 만들 수 없어요.');
    }
    const dir = new Blob(central);
    const end = pack([[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, dir.size], [4, offset], [2, 0]]);
    return new Blob([...out, dir, end], { type: 'application/zip' });
  }

  // 반환: Map(name -> async () => Blob)
  async function read(file) {
    const bad = () => new Error('올바른 ZIP 파일이 아니에요.');
    const tail = Math.max(0, file.size - 65557);
    const t = new DataView(await file.slice(tail).arrayBuffer());
    let e = t.byteLength - 22;
    while (e >= 0 && t.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw bad();
    const count = t.getUint16(e + 10, true), size = t.getUint32(e + 12, true), start = t.getUint32(e + 16, true);
    const d = new DataView(await file.slice(start, start + size).arrayBuffer());
    const files = new Map();
    for (let i = 0, p = 0; i < count; i++) {
      if (p + 46 > d.byteLength || d.getUint32(p, true) !== 0x02014b50) throw bad();
      const method = d.getUint16(p + 10, true), crc = d.getUint32(p + 16, true), len = d.getUint32(p + 20, true);
      const nl = d.getUint16(p + 28, true), xl = d.getUint16(p + 30, true), cl = d.getUint16(p + 32, true), at = d.getUint32(p + 42, true);
      const name = new TextDecoder().decode(new Uint8Array(d.buffer, p + 46, nl));
      files.set(name, async () => {
        const h = new DataView(await file.slice(at, at + 30).arrayBuffer());
        const from = at + 30 + h.getUint16(26, true) + h.getUint16(28, true);
        let blob = file.slice(from, from + len);
        if (method === 8) blob = await new Response(blob.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob();
        else if (method !== 0) throw bad();
        const buf = await blob.arrayBuffer();
        if (crc32(new Uint8Array(buf)) !== crc) throw new Error('백업 파일이 손상됐어요: ' + name);
        return new Blob([buf]);
      });
      p += 46 + nl + xl + cl;
    }
    return files;
  }
  return { create, read };
})();
