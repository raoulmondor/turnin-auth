// Turnin Auth — minimal ZIP reader (background script only)
//
// Lives in the background page on purpose: in a Firefox content script,
// buffers returned by fetch belong to the web page's compartment, and
// building streams / DecompressionStream / DataView over them fails with
// "Permission denied to access property 'constructor'". Here everything is
// in one compartment.
//
// Supports what turnin serves: stored (0) and deflate (8) entries, UTF-8 or
// ASCII names, no ZIP64, no encryption.

const TurninZip = (() => {
  'use strict';

  const JUNK = [/^__MACOSX\//, /(^|\/)\.DS_Store$/, /(^|\/)Thumbs\.db$/i, /(^|\/)desktop\.ini$/i];

  async function inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  // bytes: Uint8Array. Returns [{ name, data: Uint8Array }]; a single wrapper
  // folder shared by every entry (e.g. labo5base/) is removed.
  async function extract(bytes) {
    const b = bytes;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 22 - 0xffff); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip');
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    if (count === 0xffff || p === 0xffffffff) throw new Error('zip64 not supported');

    const utf8 = new TextDecoder('utf-8');
    const entries = [];
    for (let i = 0; i < count; i++) {
      if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('bad central directory');
      const flags = dv.getUint16(p + 8, true);
      const method = dv.getUint16(p + 10, true);
      const csize = dv.getUint32(p + 20, true);
      const nameLen = dv.getUint16(p + 28, true);
      const extraLen = dv.getUint16(p + 30, true);
      const commentLen = dv.getUint16(p + 32, true);
      const localOffset = dv.getUint32(p + 42, true);
      const name = utf8.decode(b.subarray(p + 46, p + 46 + nameLen)).replace(/\\/g, '/');
      p += 46 + nameLen + extraLen + commentLen;

      if (name.endsWith('/') || JUNK.some(re => re.test(name))) continue;
      if (flags & 1) throw new Error('encrypted zip');
      if (dv.getUint32(localOffset, true) !== 0x04034b50) throw new Error('bad local header');
      const start = localOffset + 30 + dv.getUint16(localOffset + 26, true) + dv.getUint16(localOffset + 28, true);
      const comp = b.subarray(start, start + csize);
      let data;
      if (method === 0) data = comp.slice();
      else if (method === 8) data = await inflateRaw(comp);
      else throw new Error('unsupported compression ' + method);
      entries.push({ name, data });
    }

    const tops = new Set(entries.map(e => e.name.includes('/') ? e.name.split('/')[0] : null));
    if (entries.length && tops.size === 1 && !tops.has(null)) {
      const cut = [...tops][0].length + 1;
      entries.forEach(e => { e.name = e.name.slice(cut); });
    }
    return entries;
  }

  return { extract };
})();
