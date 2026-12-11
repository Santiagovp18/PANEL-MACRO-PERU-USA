// Administración de datos y carga de Excel contra la API del panel.
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const el = (tag, props = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v === true ? '' : v);
    }
    kids.flat().forEach((c) => n.append(c instanceof Node ? c : document.createTextNode(String(c))));
    return n;
  };
  const fmt = (v, d = 2) => (v === null || v === undefined || v === '') ? '' : Number(v).toLocaleString('es-PE', { minimumFractionDigits: 0, maximumFractionDigits: Math.max(d, 2) });

  async function api(method, url, body) {
    const r = await fetch(url, {
      method, headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
    return j;
  }

  // ---------- Mensajes ----------
  let msg = null, msgTimer = null;
  dash.draw('upload-msg', (n) => {
    n.replaceChildren();
    if (msg) n.appendChild(el('span', { class: msg.tipo, text: msg.texto }));
  });
  function say(tipo, texto, autoclear = tipo === 'ok') {
    msg = { tipo, texto }; dash.draw('upload-msg');
    clearTimeout(msgTimer);
    if (autoclear) msgTimer = setTimeout(() => { msg = null; dash.draw('upload-msg'); }, 8000);
  }
  window.MCsay = say;

  // ---------- Modal ----------
  function modal(titulo, cuerpo, botones) {
    const dlg = el('dialog', { class: 'mc-modal' });
    const close = () => { dlg.close(); dlg.remove(); };
    dlg.append(el('h2', { text: titulo }), cuerpo, el('div', { class: 'adm-actions mc-modal-actions' }, botones.map((b) =>
      el('button', { class: 'mc-btn' + (b.primary ? ' mc-btn-pri' : '') + (b.danger ? ' adm-danger' : ''), type: 'button', disabled: b.disabled, onclick: async (ev) => {
        if (!b.onclick) return close();
        const btn = ev.currentTarget; btn.setAttribute('aria-busy', 'true');
        try { const keep = await b.onclick(close, dlg); if (!keep) close(); }
        catch (e) { const er = dlg.querySelector('.adm-err'); if (er) er.textContent = e.message; else alert(e.message); }
        finally { btn.removeAttribute('aria-busy'); }
      } }, b.label))));
    dlg.addEventListener('cancel', () => dlg.remove());
    ($('.mc') || document.body).appendChild(dlg);
    dlg.showModal();
    return dlg;
  }

  // ---------- Estado de administración ----------
  const adm = { indicadores: [], catalogos: null, sel: null, obs: [], editId: null };
  const indActual = () => adm.indicadores.find((i) => i.id === adm.sel) || null;

  function poblarSelector() {
    const sel = $('#adm-sel'); if (!sel) return;
    const prev = adm.sel;
    sel.replaceChildren();
    for (const [fr, lbl] of [['A', 'Anuales'], ['M', 'Mensuales']]) {
      const g = el('optgroup', { label: lbl });
      adm.indicadores.filter((i) => i.frecuencia === fr).forEach((i) =>
        g.appendChild(el('option', { value: i.id, text: `${i.nombre} · ${i.pais} (${i.codigo})${i.activo ? '' : ' — inactivo'}` })));
      if (g.children.length) sel.appendChild(g);
    }
    if (!adm.indicadores.length) { adm.sel = null; return; }
    adm.sel = adm.indicadores.some((i) => i.id === prev) ? prev : adm.indicadores[0].id;
    sel.value = String(adm.sel);
  }

  function ficha() {
    const d = $('#adm-ficha'); if (!d) return;
    d.replaceChildren();
    const i = indActual(); if (!i) return;
    const items = [
      ['Código', `${i.codigo} (${i.frecuencia === 'A' ? 'anual' : 'mensual'})`], ['Categoría', i.categoria], ['País', i.pais],
      ['Unidad', i.unidad], ['Fuente', `${i.fuente}${i.codigo_serie ? ' · ' + i.codigo_serie : ''}`],
      ['Rango válido', `${fmt(i.valor_min)} a ${fmt(i.valor_max)}`], ['Datos', `${i.observaciones}${i.ultimo_periodo ? ' · último ' + i.ultimo_periodo : ''}`],
      ['Estado', i.activo ? 'Activo' : 'Inactivo']
    ];
    items.forEach(([k, v]) => d.append(el('dt', { text: k }), el('dd', { text: v })));
    $('#adm-form-ayuda').textContent = i.frecuencia === 'A'
      ? `Periodo en formato AAAA (ej. 2026). Valor entre ${fmt(i.valor_min)} y ${fmt(i.valor_max)} ${i.unidad}.`
      : `Periodo en formato AAAA-MM (ej. 2026-12). Valor entre ${fmt(i.valor_min)} y ${fmt(i.valor_max)} ${i.unidad}.`;
    $('#adm-periodo').placeholder = i.frecuencia === 'A' ? 'AAAA' : 'AAAA-MM';
  }

  async function cargarObs() {
    const i = indActual();
    adm.obs = [];
    if (i) {
      try { adm.obs = await api('GET', `/api/indicadores/${i.id}/observaciones`); }
      catch (e) { say('error', e.message, false); }
    }
    tabla(); serie();
  }

  function tabla() {
    const tb = $('#adm-tbody'); if (!tb) return;
    tb.replaceChildren();
    const i = indActual();
    if (!adm.obs.length) { tb.appendChild(el('tr', {}, el('td', { colspan: 6, class: 'note', text: i ? 'Sin datos. Agrega el primero con el formulario.' : 'No hay indicadores.' }))); return; }
    adm.obs.forEach((o) => tb.appendChild(el('tr', {},
      el('td', { text: o.periodo }), el('td', { text: fmt(o.valor, i ? i.decimales : 2) }), el('td', { text: o.nota || '' }),
      el('td', { text: o.carga_id ? `Carga #${o.carga_id}` : 'Manual' }),
      el('td', { text: new Date(o.actualizado_en).toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' }) }),
      el('td', { class: 'adm-acc' },
        el('button', { class: 'mc-btn adm-mini', type: 'button', onclick: () => editar(o) }, 'Editar'),
        el('button', { class: 'mc-btn adm-mini adm-danger', type: 'button', onclick: () => eliminarObs(o) }, 'Eliminar')))));
  }

  function serie() {
    const box = $('#adm-chart'); if (!box) return;
    const i = indActual();
    $('#adm-serie-titulo').textContent = i ? `Serie: ${i.nombre} (${i.unidad})` : 'Serie del indicador';
    if (!i || !adm.obs.length) { box.replaceChildren(el('p', { class: 'note', text: 'Sin datos para graficar.' })); return; }
    const key = i.frecuencia === 'A' ? 'anio' : 'mes';
    const rowsSel = adm.obs.map((o) => ({ [key]: i.frecuencia === 'A' ? +o.periodo : o.periodo, valor: Number(o.valor) }));
    const prev = window.dash.data;
    window.dash.data = (id) => id === '__sel' ? { status: 'ok', data: rowsSel } : prev(id);
    try {
      window.MC.chart(box, { source: '__sel', annual: i.frecuencia === 'A', type: 'line', h: 220, fmt: (v) => fmt(v, 0), tipFmt: (v) => fmt(v, i.decimales),
        unit: i.unidad === '%' ? '%' : '', aria: `Serie de ${i.nombre}`, series: [{ field: 'valor', label: i.nombre }] });
    } finally { window.dash.data = prev; }
  }

  function limpiarForm() {
    adm.editId = null;
    $('#adm-form').reset();
    $('#adm-form-err').textContent = '';
    $('#adm-form-titulo').textContent = 'Agregar dato';
    $('#adm-cancelar').hidden = true;
    $('#adm-guardar').textContent = 'Guardar';
  }
  function editar(o) {
    adm.editId = o.id;
    $('#adm-periodo').value = o.periodo;
    $('#adm-valor').value = String(Number(o.valor));
    $('#adm-nota').value = o.nota || '';
    $('#adm-form-titulo').textContent = `Modificar dato ${o.periodo}`;
    $('#adm-guardar').textContent = 'Guardar cambios';
    $('#adm-cancelar').hidden = false;
    $('#adm-form-err').textContent = '';
    $('#adm-valor').focus();
  }

  function validarLocal(i, periodo, valorTxt) {
    const re = i.frecuencia === 'A' ? /^\d{4}$/ : /^\d{4}-(0[1-9]|1[0-2])$/;
    if (!re.test(periodo)) return `Periodo inválido: usa ${i.frecuencia === 'A' ? 'AAAA' : 'AAAA-MM'}.`;
    const v = Number(String(valorTxt).trim().replace(',', '.'));
    if (valorTxt === '' || !isFinite(v)) return 'Ingresa un valor numérico (usa punto o coma decimal).';
    if (v < Number(i.valor_min) || v > Number(i.valor_max)) return `El valor debe estar entre ${fmt(i.valor_min)} y ${fmt(i.valor_max)}.`;
    return null;
  }

  async function guardar(ev) {
    ev.preventDefault();
    const i = indActual(); if (!i) return;
    const periodo = $('#adm-periodo').value.trim(), valorTxt = $('#adm-valor').value.trim(), nota = $('#adm-nota').value.trim();
    const err = validarLocal(i, periodo, valorTxt);
    if (err) { $('#adm-form-err').textContent = err; return; }
    const valor = Number(valorTxt.replace(',', '.'));
    const editando = adm.editId;
    if (editando) {
      const o = adm.obs.find((x) => x.id === editando);
      if (o && !confirm(`¿Confirmas modificar ${i.nombre} ${periodo}?\nValor anterior: ${fmt(o.valor, i.decimales)}\nValor nuevo: ${fmt(valor, i.decimales)}`)) return;
    }
    const btn = $('#adm-guardar'); btn.setAttribute('aria-busy', 'true');
    try {
      if (editando) await api('PUT', `/api/observaciones/${editando}`, { indicador_id: i.id, periodo, valor, nota });
      else await api('POST', '/api/observaciones', { indicador_id: i.id, periodo, valor, nota });
      say('ok', `${editando ? 'Modificado' : 'Agregado'}: ${i.nombre} ${periodo} = ${fmt(valor, i.decimales)}.`);
      limpiarForm();
      await refrescarTodo();
    } catch (e) { $('#adm-form-err').textContent = e.message; }
    finally { btn.removeAttribute('aria-busy'); }
  }

  async function eliminarObs(o) {
    const i = indActual();
    if (!confirm(`¿Eliminar el dato de ${i ? i.nombre : ''} para ${o.periodo} (valor ${fmt(o.valor)})?\nEsta acción no se puede deshacer.`)) return;
    try {
      await api('DELETE', `/api/observaciones/${o.id}`);
      say('ok', `Eliminado: ${i ? i.nombre : ''} ${o.periodo}.`);
      if (adm.editId === o.id) limpiarForm();
      await refrescarTodo();
    } catch (e) { say('error', e.message, false); }
  }

  // ---------- Formulario de indicador ----------
  function formIndicador(ind) {
    const c = adm.catalogos;
    const opt = (list, valKey, lblFn, cur) => list.map((x) => el('option', { value: x[valKey], selected: String(x[valKey]) === String(cur), text: lblFn(x) }));
    const f = el('form', { class: 'adm-fields adm-ind-form', novalidate: true },
      el('label', {}, 'Código', el('input', { name: 'codigo', value: ind?.codigo || '', required: true, pattern: '^[a-z][a-z0-9_]{1,62}$', placeholder: 'ej. pbi_var_cl' })),
      el('label', {}, 'Frecuencia', el('select', { name: 'frecuencia', class: 'dash-select' }, opt(c.frecuencias, 'codigo', (x) => x.nombre, ind?.frecuencia || 'A'))),
      el('label', { class: 'adm-wide' }, 'Nombre', el('input', { name: 'nombre', value: ind?.nombre || '', required: true, maxlength: 120 })),
      el('label', {}, 'País', el('select', { name: 'pais_id', class: 'dash-select' }, opt(c.paises, 'id', (x) => `${x.nombre} (${x.iso3})`, ind?.pais_id))),
      el('label', {}, 'Categoría', el('select', { name: 'categoria_id', class: 'dash-select' }, opt(c.categorias, 'id', (x) => x.nombre, ind?.categoria_id))),
      el('label', {}, 'Unidad', el('select', { name: 'unidad_id', class: 'dash-select' }, opt(c.unidades, 'id', (x) => `${x.nombre} (${x.simbolo})`, ind?.unidad_id))),
      el('label', {}, 'Fuente', el('select', { name: 'fuente_id', class: 'dash-select' }, opt(c.fuentes, 'id', (x) => x.sigla, ind?.fuente_id))),
      el('label', {}, 'Código de serie en la fuente', el('input', { name: 'codigo_serie', value: ind?.codigo_serie || '' })),
      el('label', {}, 'Transformación', el('select', { name: 'transformacion', class: 'dash-select' },
        [['', 'Ninguna'], ['div1e6', 'Dividir entre 1 000 000'], ['dic', 'Valor de diciembre'], ['yoy12', 'Var. % a 12 meses'], ['derivada', 'Derivada']]
          .map(([v, l]) => el('option', { value: v, selected: (ind?.transformacion || '') === v, text: l })))),
      el('label', {}, 'Decimales', el('input', { name: 'decimales', type: 'number', min: 0, max: 4, value: ind?.decimales ?? 2 })),
      el('label', {}, 'Valor mínimo', el('input', { name: 'valor_min', inputmode: 'decimal', value: ind?.valor_min ?? '' })),
      el('label', {}, 'Valor máximo', el('input', { name: 'valor_max', inputmode: 'decimal', value: ind?.valor_max ?? '' })),
      el('label', { class: 'adm-check' }, el('input', { name: 'activo', type: 'checkbox', checked: ind ? ind.activo : true }), 'Activo'),
      el('label', { class: 'adm-wide' }, 'Descripción', el('input', { name: 'descripcion', value: ind?.descripcion || '', maxlength: 300 })),
      el('p', { class: 'adm-err adm-wide', role: 'alert' }));
    return f;
  }
  function leerIndicador(f, id) {
    const g = (n) => f.elements[n];
    const p = {
      id: id ?? null, codigo: g('codigo').value.trim().toLowerCase(), frecuencia: g('frecuencia').value, nombre: g('nombre').value.trim(),
      pais_id: +g('pais_id').value, categoria_id: +g('categoria_id').value, unidad_id: +g('unidad_id').value, fuente_id: +g('fuente_id').value,
      codigo_serie: g('codigo_serie').value.trim(), transformacion: g('transformacion').value, decimales: +g('decimales').value,
      valor_min: Number(g('valor_min').value.replace(',', '.')), valor_max: Number(g('valor_max').value.replace(',', '.')),
      activo: g('activo').checked, descripcion: g('descripcion').value.trim()
    };
    if (!/^[a-z][a-z0-9_]{1,62}$/.test(p.codigo)) throw new Error('Código inválido: minúsculas, números y guion bajo, empezando con letra (ej. pbi_var_cl).');
    if (p.nombre.length < 3) throw new Error('El nombre debe tener al menos 3 caracteres.');
    if (!isFinite(p.valor_min) || !isFinite(p.valor_max) || g('valor_min').value === '' || g('valor_max').value === '') throw new Error('Indica el valor mínimo y máximo permitidos.');
    if (p.valor_min >= p.valor_max) throw new Error('El mínimo debe ser menor que el máximo.');
    if (!(p.decimales >= 0 && p.decimales <= 4)) throw new Error('Decimales entre 0 y 4.');
    return p;
  }
  function abrirIndicador(ind) {
    if (!adm.catalogos) return;
    const f = formIndicador(ind);
    modal(ind ? `Editar indicador «${ind.nombre}»` : 'Nuevo indicador', f, [
      { label: 'Cancelar' },
      { label: ind ? 'Guardar cambios' : 'Crear indicador', primary: true, onclick: async () => {
        const p = leerIndicador(f, ind?.id);
        const r = ind ? await api('PUT', `/api/indicadores/${ind.id}`, p) : await api('POST', '/api/indicadores', p);
        adm.sel = r.id;
        say('ok', `${ind ? 'Indicador actualizado' : 'Indicador creado'}: ${p.nombre}.`);
        await refrescarTodo();
      } }
    ]);
  }
  function eliminarIndicador() {
    const i = indActual(); if (!i) return;
    const cuerpo = el('div', {},
      el('p', { text: i.observaciones > 0
        ? `«${i.nombre}» tiene ${i.observaciones} datos. Se eliminarán el indicador y todos sus datos, sin posibilidad de deshacer. Si solo quieres ocultarlo, edítalo y desmarca «Activo».`
        : `Se eliminará el indicador «${i.nombre}». No tiene datos registrados.` }),
      el('label', {}, `Para confirmar escribe el código: ${i.codigo}`, el('input', { id: 'adm-conf-cod', autocomplete: 'off' })),
      el('p', { class: 'adm-err', role: 'alert' }));
    modal('Eliminar indicador', cuerpo, [
      { label: 'Cancelar' },
      { label: 'Eliminar definitivamente', danger: true, onclick: async () => {
        if ($('#adm-conf-cod').value.trim() !== i.codigo) throw new Error('El código escrito no coincide.');
        const r = await api('DELETE', `/api/indicadores/${i.id}?con_datos=${i.observaciones > 0 ? 1 : 0}`);
        adm.sel = null;
        say('ok', `Indicador eliminado (${r.datos_eliminados || 0} datos borrados).`);
        await refrescarTodo();
      } }
    ]);
  }

  // ---------- Sincronización ----------
  async function refrescarTodo() {
    await window.MCApi.cargar();
  }
  document.addEventListener('mc:datos', (ev) => {
    const st = ev.detail;
    if (st.status !== 'ok') { say('error', 'No se pudo conectar con la base de datos: ' + (st.error || ''), false); return; }
    adm.indicadores = st.datos.indicadores || [];
    adm.catalogos = st.datos.catalogos || null;
    poblarSelector(); ficha(); cargarObs();
  });

  // ---------- Carga de Excel ----------
  async function leerExcel(file) {
    const sheets = await window.MCXlsx.readXlsx(await file.arrayBuffer());
    const filas = [], avisos = [];
    for (const [hoja, fr, clave] of [['Anual', 'A', 'anio'], ['Mensual', 'M', 'mes']]) {
      const rows = sheets[hoja];
      if (!rows || !rows[0]) { avisos.push(`No se encontró la hoja «${hoja}».`); continue; }
      const head = rows[0].map((h) => String(h ?? '').trim());
      const kx = head.indexOf(clave);
      if (kx < 0) { avisos.push(`La hoja «${hoja}» no tiene la columna «${clave}».`); continue; }
      for (let r = 1; r < rows.length; r++) {
        const row = rows[r]; if (!row) continue;
        let k = row[kx];
        if (k === null || k === undefined || k === '') continue;
        if (fr === 'A') k = String(Math.round(Number(k)));
        else if (typeof k === 'number' && k > 20000) { const d = new Date(Date.UTC(1899, 11, 30) + k * 864e5); k = d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0'); }
        else k = String(k).trim().slice(0, 7);
        head.forEach((col, ci) => {
          if (ci === kx || !col) return;
          const v = row[ci];
          if (v === null || v === undefined || v === '') return;
          const num = typeof v === 'number' ? v : Number(String(v).trim().replace(',', '.').replace('%', ''));
          filas.push({ codigo: col, frecuencia: fr, periodo: k, valor: isFinite(num) ? num : String(v) });
        });
      }
    }
    if (!filas.length) throw new Error(avisos.join(' ') || 'El Excel no tiene datos.');
    return { filas, avisos };
  }

  async function cargarExcel(file) {
    if (!file) return;
    if (!/\.xlsx$/i.test(file.name)) { say('error', 'Elige un archivo .xlsx con el formato de la base de datos.', false); return; }
    if (typeof DecompressionStream === 'undefined') { say('error', 'Este navegador no puede leer Excel. Usa una versión reciente de Chrome, Edge, Firefox o Safari.', false); return; }
    say('info', `Leyendo ${file.name}…`, false);
    let lect, pre;
    try {
      lect = await leerExcel(file);
      pre = await api('POST', '/api/carga/previsualizar', { filas: lect.filas });
    } catch (e) { say('error', 'No se pudo leer el Excel: ' + e.message, false); return; }
    msg = null; dash.draw('upload-msg');
    const nombre = (c) => (adm.indicadores.find((i) => i.codigo === c) || {}).nombre || c;
    const cuerpo = el('div', { class: 'mc-prev' },
      el('p', {}, `Archivo «${file.name}»: ${lect.filas.length} datos leídos.`),
      el('div', { class: 'mc-prev-kpis' },
        el('div', {}, el('b', { text: String(pre.nuevos) }), ' nuevos'),
        el('div', {}, el('b', { text: String(pre.cambios) }), ' cambian'),
        el('div', {}, el('b', { text: String(pre.sin_cambio) }), ' sin cambio'),
        el('div', { class: pre.errores.length ? 'mc-bad' : '' }, el('b', { text: String(pre.errores.length) }), ' con error')),
      lect.avisos.length ? el('p', { class: 'adm-err', text: lect.avisos.join(' ') }) : '',
      pre.errores.length ? el('div', {}, el('h3', { text: 'Errores (corrígelos en el Excel; la carga no se aplicará)' }),
        el('ul', { class: 'mc-prev-list' }, pre.errores.slice(0, 50).map((e) => el('li', { text: `${e.codigo} ${e.periodo}: ${e.error}` })))) : '',
      pre.detalle.length ? el('div', {}, el('h3', { text: 'Cambios' + (pre.nuevos + pre.cambios > pre.detalle.length ? ` (primeros ${pre.detalle.length})` : '') }),
        el('div', { class: 'mc-tablewrap mc-prev-scroll' }, el('table', { class: 'mc-table' },
          el('thead', {}, el('tr', {}, ['Indicador', 'Periodo', 'Anterior', 'Nuevo'].map((h) => el('th', { text: h })))),
          el('tbody', {}, pre.detalle.map((d) => el('tr', {}, el('td', { text: nombre(d.codigo) }), el('td', { text: d.periodo }),
            el('td', { text: d.tipo === 'nuevo' ? '—' : fmt(d.anterior) }), el('td', { text: fmt(d.nuevo) }))))))) : el('p', { text: 'No hay cambios que aplicar.' }),
      el('p', { class: 'adm-err', role: 'alert' }));
    const sinNada = pre.nuevos + pre.cambios === 0;
    modal('Vista previa de la carga', cuerpo, [
      { label: 'Cancelar' },
      { label: `Aplicar ${pre.nuevos + pre.cambios} cambios`, primary: true, disabled: pre.errores.length > 0 || sinNada, onclick: async () => {
        const r = await api('POST', '/api/carga/aplicar', { archivo: file.name, filas: lect.filas });
        say('ok', `Carga #${r.carga_id} aplicada: ${r.nuevos} datos nuevos y ${r.cambios} modificados.`);
        await refrescarTodo();
      } }
    ]);
  }

  // ---------- Conexión de controles ----------
  document.addEventListener('DOMContentLoaded', () => {
    const sel = $('#adm-sel');
    if (sel) sel.addEventListener('change', () => { adm.sel = +sel.value; limpiarForm(); ficha(); cargarObs(); });
    const form = $('#adm-form'); if (form) form.addEventListener('submit', guardar);
    const canc = $('#adm-cancelar'); if (canc) canc.addEventListener('click', limpiarForm);
    $('#adm-ind-nuevo')?.addEventListener('click', () => abrirIndicador(null));
    $('#adm-ind-editar')?.addEventListener('click', () => { const i = indActual(); if (i) abrirIndicador(i); });
    $('#adm-ind-eliminar')?.addEventListener('click', eliminarIndicador);
    const inp = $('#mc-archivo');
    if (inp) inp.addEventListener('change', () => { const f = inp.files && inp.files[0]; cargarExcel(f).finally(() => { inp.value = ''; }); });
    document.querySelectorAll('[data-tab="admin"]').forEach((b) => b.addEventListener('click', () => setTimeout(serie, 30)));
  });
})();
