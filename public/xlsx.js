(function (root) {
  // Lector mínimo de .xlsx (zip + XML) sin dependencias. Devuelve {hoja: [[celdas]]}.
  const dec = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
  async function inflate(bytes, method) {
    if (method === 0) return new TextDecoder().decode(bytes);
    if (method !== 8) throw new Error('Compresión no soportada en el Excel.');
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    return await new Response(stream).text();
  }
  async function unzip(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf);
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 70000); i--) { if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; } }
    if (eocd < 0) throw new Error('El archivo no es un Excel .xlsx válido.');
    const n = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const files = {};
    for (let k = 0; k < n; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
      const off = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
      files[name] = { method, csize, off };
      p += 46 + nl + el + cl;
    }
    return {
      names: Object.keys(files),
      async text(name) {
        const f = files[name]; if (!f) return null;
        const lnl = dv.getUint16(f.off + 26, true), lel = dv.getUint16(f.off + 28, true);
        const start = f.off + 30 + lnl + lel;
        return inflate(u8.subarray(start, start + f.csize), f.method);
      }
    };
  }
  const attr = (tag, a) => { const m = tag.match(new RegExp('\\s' + a + '="([^"]*)"')); return m ? dec(m[1]) : null; };
  const colIdx = (ref) => { const L = ref.replace(/[0-9]/g, ''); let n = 0; for (const ch of L) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; };
  const tText = (xml) => { let s = ''; xml.replace(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g, (m, t) => { s += dec(t); return m; }); return s; };
  async function readXlsx(buf) {
    const z = await unzip(buf);
    const wb = await z.text('xl/workbook.xml');
    if (!wb) throw new Error('El archivo no es un Excel .xlsx válido.');
    const rels = (await z.text('xl/_rels/workbook.xml.rels')) || '';
    const relMap = {};
    (rels.match(/<Relationship\b[^>]*>/g) || []).forEach((t) => { relMap[attr(t, 'Id')] = attr(t, 'Target'); });
    const ssXml = (await z.text('xl/sharedStrings.xml')) || '';
    const ss = (ssXml.match(/<si>[\s\S]*?<\/si>/g) || []).map(tText);
    const out = {};
    for (const t of (wb.match(/<sheet\b[^>]*>/g) || [])) {
      const name = attr(t, 'name'), rid = attr(t, 'r:id');
      let target = relMap[rid] || '';
      target = target.startsWith('/') ? target.slice(1) : 'xl/' + target.replace(/^\.\//, '');
      const xml = await z.text(target);
      if (!xml) continue;
      const rows = [];
      (xml.match(/<row\b[\s\S]*?(?:<\/row>|\/>)/g) || []).forEach((rx) => {
        const rnum = +attr(rx.match(/<row\b[^>]*>/)[0], 'r') || rows.length + 1;
        const row = [];
        (rx.match(/<c\b[^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) || []).forEach((cx) => {
          const open = cx.match(/<c\b[^>]*?\/?>/)[0];
          const ref = attr(open, 'r'), typ = attr(open, 't');
          const vm = cx.match(/<v>([\s\S]*?)<\/v>/);
          let v = null;
          if (typ === 's') v = vm ? ss[+vm[1]] : null;
          else if (typ === 'inlineStr') v = tText(cx);
          else if (typ === 'str' || typ === 'e') v = vm ? dec(vm[1]) : null;
          else if (typ === 'b') v = vm ? vm[1] === '1' : null;
          else v = vm ? Number(vm[1]) : null;
          row[ref ? colIdx(ref) : row.length] = v;
        });
        rows[rnum - 1] = row;
      });
      out[name] = rows;
    }
    return out;
  }
  root.MCXlsx = { readXlsx };
})(typeof window !== 'undefined' ? window : globalThis);
