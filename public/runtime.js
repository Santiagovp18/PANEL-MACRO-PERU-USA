// Entorno de ejecución del panel: lee los datos desde la API (/api/datos) y ofrece
// la misma interfaz «dash» que usan los gráficos.
(function () {
  const state = { status: 'loading', datos: null, error: null };
  const calcs = {}, draws = {}, onData = [];
  let ready = false;

  function rows(id) {
    const d = state.datos;
    if (!d) return [];
    if (id === 'anual') return d.anual || [];
    if (id === 'mensual') return d.mensual || [];
    if (id === 'carga') {
      const c = d.ultima_carga;
      return c ? [{ archivo: c.archivo || c.origen, fecha: c.creado_en, filas_anual: (d.anual || []).length, filas_mensual: (d.mensual || []).length }] : [];
    }
    return [];
  }

  const dash = {
    colors: ['var(--mc-s1)', 'var(--mc-s2)', 'var(--mc-s3)', 'var(--mc-s4)', 'var(--mc-s5)'],
    data(id) {
      if (calcs[id]) {
        if (state.status !== 'ok') return { status: state.status, data: null };
        const c = calcs[id];
        try { return { status: 'ok', data: c.fn(...c.inputs.map((i) => dash.data(i).data)) }; }
        catch (e) { console.error(e); return { status: 'error', data: null, message: String(e) }; }
      }
      if (state.status !== 'ok') return { status: state.status, data: [], message: state.error };
      const r = rows(id);
      return { status: 'ok', data: r, columns: r[0] ? Object.keys(r[0]) : [] };
    },
    calc(id, def) { calcs[id] = def; },
    loader() {},
    onData(fn) { onData.push(fn); },
    draw(name, fn) {
      if (fn) { draws[name] = fn; if (ready) runOne(name); return; }
      runOne(name);
    },
    setLink(id) { try { history.replaceState(null, '', '#' + id); } catch (e) { /* nada */ } setTimeout(runAll, 0); },
    params() { return {}; }, setParams() {}, resetParams() {}, refresh() { return cargar(); }
  };

  function runOne(name) {
    const fn = draws[name]; if (!fn) return;
    document.querySelectorAll('[data-draw="' + name + '"]').forEach((el) => {
      if (el.closest('[hidden]')) return;
      try { fn(el); } catch (e) { console.error('draw ' + name, e); }
    });
  }
  function runAll() {
    onData.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
    Object.keys(draws).forEach(runOne);
  }

  async function cargar() {
    try {
      const r = await fetch('/api/datos', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'No se pudieron leer los datos.');
      state.datos = j; state.status = 'ok'; state.error = null;
    } catch (e) {
      state.status = 'error'; state.error = String(e.message || e);
    }
    if (ready) runAll();
    document.dispatchEvent(new CustomEvent('mc:datos', { detail: state }));
    return state;
  }

  window.dash = dash;
  window.MCApi = { cargar, state, runAll };
  window.claude = { use: async () => null };
  document.addEventListener('DOMContentLoaded', () => { ready = true; runAll(); cargar(); });
  let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(runAll, 120); });
  window.addEventListener('beforeprint', () => setTimeout(runAll, 0));
})();
