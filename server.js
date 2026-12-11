// Panel macroeconómico Perú – EE.UU.: servidor web + API sobre Supabase.
// Sin dependencias externas (Node 18+). Toda escritura pasa por funciones de la base
// de datos que validan rango, periodo y duplicados.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_KEY || '';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 2 * 1024 * 1024; // 2 MB
const WRITE_LIMIT = Number(process.env.WRITE_LIMIT_PER_10MIN) || 120;

if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error('Faltan las variables de entorno SUPABASE_URL y SUPABASE_KEY.');
  process.exit(1);
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' };
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"
};

// ---------- utilidades ----------
function send(res, status, body, headers = {}) {
  const isObj = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, { ...SEC_HEADERS, 'Content-Type': isObj ? 'application/json; charset=utf-8' : (headers['Content-Type'] || 'text/plain; charset=utf-8'), 'Cache-Control': 'no-store', ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

function readJson(req) {
  return new Promise((resolve, reject) => {
    if (!/application\/json/i.test(req.headers['content-type'] || '')) return reject(new ApiError(415, 'Se esperaba JSON.'));
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > MAX_BODY) { reject(new ApiError(413, 'La solicitud es demasiado grande (máx. 2 MB).')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { reject(new ApiError(400, 'JSON inválido.')); } });
    req.on('error', reject);
  });
}

// Límite simple de escrituras por IP (protege la base de abusos accidentales o automatizados)
const hits = new Map();
function rateLimit(req) {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const now = Date.now(), win = 10 * 60 * 1000;
  const arr = (hits.get(ip) || []).filter((t) => now - t < win);
  if (arr.length >= WRITE_LIMIT) throw new ApiError(429, 'Demasiadas modificaciones seguidas. Espera unos minutos e inténtalo de nuevo.');
  arr.push(now); hits.set(ip, arr);
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 600000)) hits.delete(k); }, 300000).unref();

// Llamada a una función RPC de Supabase (PostgREST)
async function rpc(fn, args = {}) {
  const headers = { apikey: SUPABASE_KEY, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (SUPABASE_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SUPABASE_KEY}`;
  let r;
  try {
    r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify(args), signal: AbortSignal.timeout(30000) });
  } catch (e) {
    console.error('Supabase no responde:', e.message);
    throw new ApiError(502, 'La base de datos no responde. Inténtalo en unos segundos.');
  }
  const txt = await r.text();
  let j; try { j = txt ? JSON.parse(txt) : null; } catch { j = txt; }
  if (!r.ok) {
    // Errores de validación de la base (P0001) se muestran tal cual al usuario
    if (j && (j.code === 'P0001' || j.code === '22P02' || j.code === '23505' || j.code === '23503')) throw new ApiError(400, j.message);
    console.error('Error Supabase', fn, r.status, txt.slice(0, 500));
    throw new ApiError(500, 'Error interno de la base de datos.');
  }
  return j;
}

// ---------- validación de entradas ----------
const isInt = (v) => Number.isInteger(v) && v > 0;
function obsPayload(b) {
  const indicador_id = Number(b.indicador_id);
  if (!isInt(indicador_id)) throw new ApiError(400, 'Indicador inválido.');
  const periodo = String(b.periodo ?? '').trim();
  if (!/^\d{4}(-(0[1-9]|1[0-2]))?$/.test(periodo)) throw new ApiError(400, 'Periodo inválido: usa AAAA o AAAA-MM.');
  const valor = typeof b.valor === 'number' ? b.valor : Number(String(b.valor ?? '').replace(',', '.'));
  if (!Number.isFinite(valor)) throw new ApiError(400, 'El valor debe ser numérico.');
  const nota = b.nota == null ? null : String(b.nota).slice(0, 500);
  return { p_indicador_id: indicador_id, p_periodo: periodo, p_valor: valor, p_nota: nota };
}
function indPayload(b, id) {
  const p = {
    codigo: String(b.codigo ?? '').trim().toLowerCase(), frecuencia: String(b.frecuencia ?? ''), nombre: String(b.nombre ?? '').trim().slice(0, 120),
    pais_id: Number(b.pais_id), categoria_id: Number(b.categoria_id), unidad_id: Number(b.unidad_id), fuente_id: Number(b.fuente_id),
    codigo_serie: String(b.codigo_serie ?? '').slice(0, 60), transformacion: String(b.transformacion ?? ''), decimales: Number(b.decimales ?? 2),
    valor_min: Number(b.valor_min), valor_max: Number(b.valor_max), activo: b.activo !== false, descripcion: String(b.descripcion ?? '').slice(0, 300)
  };
  if (id) p.id = id;
  if (!/^[a-z][a-z0-9_]{1,62}$/.test(p.codigo)) throw new ApiError(400, 'Código inválido: minúsculas, números y guion bajo (ej. pbi_var_cl).');
  if (!['A', 'M'].includes(p.frecuencia)) throw new ApiError(400, 'Frecuencia inválida.');
  if (p.nombre.length < 3) throw new ApiError(400, 'El nombre debe tener al menos 3 caracteres.');
  for (const k of ['pais_id', 'categoria_id', 'unidad_id', 'fuente_id']) if (!isInt(p[k])) throw new ApiError(400, 'Completa país, categoría, unidad y fuente.');
  if (!['', 'div1e6', 'dic', 'yoy12', 'derivada'].includes(p.transformacion)) throw new ApiError(400, 'Transformación inválida.');
  if (!(Number.isInteger(p.decimales) && p.decimales >= 0 && p.decimales <= 4)) throw new ApiError(400, 'Decimales entre 0 y 4.');
  if (!Number.isFinite(p.valor_min) || !Number.isFinite(p.valor_max) || p.valor_min >= p.valor_max) throw new ApiError(400, 'El mínimo debe ser menor que el máximo.');
  return p;
}
function filasPayload(b) {
  if (!Array.isArray(b.filas)) throw new ApiError(400, 'Faltan las filas de la carga.');
  if (b.filas.length === 0) throw new ApiError(400, 'La carga no tiene datos.');
  if (b.filas.length > 20000) throw new ApiError(413, 'La carga supera 20 000 datos.');
  return b.filas.map((f) => ({
    codigo: String(f.codigo ?? '').trim().slice(0, 64), frecuencia: f.frecuencia === 'M' ? 'M' : 'A',
    periodo: String(f.periodo ?? '').trim().slice(0, 7), valor: typeof f.valor === 'number' && Number.isFinite(f.valor) ? f.valor : String(f.valor ?? '').slice(0, 30)
  }));
}

// ---------- rutas ----------
async function handleApi(req, res, url) {
  const m = req.method, p = url.pathname;
  let mm;
  if (m === 'GET' && p === '/api/datos') return send(res, 200, await rpc('api_datos'));
  if (m === 'GET' && (mm = p.match(/^\/api\/indicadores\/(\d+)\/observaciones$/))) return send(res, 200, await rpc('api_observaciones', { p_indicador_id: +mm[1] }));

  if (['POST', 'PUT', 'DELETE'].includes(m)) rateLimit(req);
  if (m === 'POST' && p === '/api/observaciones') return send(res, 201, await rpc('api_guardar_observacion', { ...obsPayload(await readJson(req)), p_id: null }));
  if (m === 'PUT' && (mm = p.match(/^\/api\/observaciones\/(\d+)$/))) return send(res, 200, await rpc('api_guardar_observacion', { ...obsPayload(await readJson(req)), p_id: +mm[1] }));
  if (m === 'DELETE' && (mm = p.match(/^\/api\/observaciones\/(\d+)$/))) return send(res, 200, await rpc('api_eliminar_observacion', { p_id: +mm[1] }));
  if (m === 'POST' && p === '/api/indicadores') return send(res, 201, await rpc('api_guardar_indicador', { p: indPayload(await readJson(req)) }));
  if (m === 'PUT' && (mm = p.match(/^\/api\/indicadores\/(\d+)$/))) return send(res, 200, await rpc('api_guardar_indicador', { p: indPayload(await readJson(req), +mm[1]) }));
  if (m === 'DELETE' && (mm = p.match(/^\/api\/indicadores\/(\d+)$/))) return send(res, 200, await rpc('api_eliminar_indicador', { p_id: +mm[1], p_con_datos: url.searchParams.get('con_datos') === '1' }));
  if (m === 'POST' && p === '/api/carga/previsualizar') return send(res, 200, await rpc('api_previsualizar_carga', { p_filas: filasPayload(await readJson(req)) }));
  if (m === 'POST' && p === '/api/carga/aplicar') {
    const b = await readJson(req);
    return send(res, 200, await rpc('api_aplicar_carga', { p_archivo: String(b.archivo ?? 'archivo.xlsx').slice(0, 200), p_filas: filasPayload(b) }));
  }
  throw new ApiError(404, 'Ruta no encontrada.');
}

function serveStatic(req, res, url) {
  if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, 'Método no permitido');
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'Prohibido');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'No encontrado');
    const type = MIME[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { ...SEC_HEADERS, 'Content-Type': type, 'Cache-Control': rel === '/index.html' ? 'no-cache' : 'public, max-age=300' });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname === '/health') return send(res, 200, { ok: true });
  if (url.pathname.startsWith('/api/')) {
    try { await handleApi(req, res, url); }
    catch (e) {
      const status = e instanceof ApiError ? e.status : 500;
      if (status === 500) console.error(e);
      send(res, status, { error: e instanceof ApiError ? e.message : 'Error interno.' });
    }
    return;
  }
  serveStatic(req, res, url);
});
server.listen(PORT, () => console.log(`Panel macro escuchando en el puerto ${PORT}`));
