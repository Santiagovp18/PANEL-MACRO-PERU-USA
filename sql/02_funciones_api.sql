-- =====================================================================
-- Migración 2: funciones de la API (las únicas puertas de entrada a los datos).
-- Las llama el servidor Node con la llave publicable de Supabase.
-- =====================================================================

-- Convierte 'AAAA' o 'AAAA-MM' en la fecha que corresponde a la frecuencia
create or replace function macro.parse_periodo(p_frecuencia char, p_txt text) returns date
language plpgsql immutable set search_path = '' as $$
begin
  p_txt := trim(coalesce(p_txt, ''));
  if p_frecuencia = 'A' then
    if p_txt !~ '^\d{4}$' then raise exception 'Periodo anual inválido «%»: usa AAAA (ej. 2025).', p_txt using errcode = 'P0001'; end if;
    return make_date(p_txt::int, 1, 1);
  else
    if p_txt !~ '^\d{4}-(0[1-9]|1[0-2])$' then raise exception 'Periodo mensual inválido «%»: usa AAAA-MM (ej. 2026-11).', p_txt using errcode = 'P0001'; end if;
    return make_date(left(p_txt, 4)::int, right(p_txt, 2)::int, 1);
  end if;
end $$;

-- Lectura completa para el dashboard: tablas Anual/Mensual (pivotadas), indicadores, catálogos y última carga
create or replace function public.api_datos() returns jsonb
language sql stable security definer set search_path = '' as $$
select jsonb_build_object(
  'anual', coalesce((
    select jsonb_agg(fila order by anio) from (
      select extract(year from o.periodo)::int as anio,
             jsonb_build_object('anio', extract(year from o.periodo)::int) || jsonb_object_agg(i.codigo, o.valor) as fila
        from macro.observacion o join macro.indicador i on i.id = o.indicador_id
       where i.frecuencia = 'A' and i.activo
       group by o.periodo) a), '[]'::jsonb),
  'mensual', coalesce((
    select jsonb_agg(fila order by mes) from (
      select to_char(o.periodo, 'YYYY-MM') as mes,
             jsonb_build_object('mes', to_char(o.periodo, 'YYYY-MM')) || jsonb_object_agg(i.codigo, o.valor) as fila
        from macro.observacion o join macro.indicador i on i.id = o.indicador_id
       where i.frecuencia = 'M' and i.activo
       group by o.periodo) m), '[]'::jsonb),
  'indicadores', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', i.id, 'codigo', i.codigo, 'frecuencia', i.frecuencia, 'nombre', i.nombre,
      'pais_id', i.pais_id, 'pais', p.iso3, 'categoria_id', i.categoria_id, 'categoria', c.nombre,
      'unidad_id', i.unidad_id, 'unidad', u.simbolo, 'fuente_id', i.fuente_id, 'fuente', f.sigla,
      'codigo_serie', i.codigo_serie, 'transformacion', i.transformacion, 'decimales', i.decimales,
      'valor_min', i.valor_min, 'valor_max', i.valor_max, 'activo', i.activo, 'descripcion', i.descripcion,
      'observaciones', (select count(*) from macro.observacion o where o.indicador_id = i.id),
      'ultimo_periodo', (select case when i.frecuencia = 'A' then to_char(max(o.periodo), 'YYYY') else to_char(max(o.periodo), 'YYYY-MM') end
                           from macro.observacion o where o.indicador_id = i.id))
      order by i.frecuencia, c.orden, i.id)
      from macro.indicador i join macro.pais p on p.id = i.pais_id join macro.categoria c on c.id = i.categoria_id
      join macro.unidad u on u.id = i.unidad_id join macro.fuente f on f.id = i.fuente_id), '[]'::jsonb),
  'catalogos', jsonb_build_object(
    'paises', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from macro.pais x),
    'fuentes', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from macro.fuente x),
    'unidades', (select coalesce(jsonb_agg(to_jsonb(x) order by x.id), '[]') from macro.unidad x),
    'categorias', (select coalesce(jsonb_agg(to_jsonb(x) order by x.orden), '[]') from macro.categoria x),
    'frecuencias', (select coalesce(jsonb_agg(to_jsonb(x) order by x.codigo), '[]') from macro.frecuencia x)),
  'ultima_carga', (select to_jsonb(c) from macro.carga c order by c.id desc limit 1)
) $$;

-- Observaciones de un indicador (pestaña «Administrar datos»)
create or replace function public.api_observaciones(p_indicador_id int) returns jsonb
language sql stable security definer set search_path = '' as $$
select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'periodo', v.periodo_txt, 'valor', v.valor, 'nota', v.nota,
       'carga_id', v.carga_id, 'actualizado_en', v.actualizado_en) order by v.periodo desc), '[]'::jsonb)
  from macro.v_observacion v where v.indicador_id = p_indicador_id $$;

-- Alta (p_id nulo) o modificación (p_id) de una observación
create or replace function public.api_guardar_observacion(p_indicador_id int, p_periodo text, p_valor numeric, p_nota text default null, p_id bigint default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_frec char(1); v_fecha date; v_id bigint; v_existe bigint;
begin
  select frecuencia into v_frec from macro.indicador where id = p_indicador_id;
  if not found then raise exception 'El indicador seleccionado no existe.' using errcode = 'P0001'; end if;
  if p_valor is null then raise exception 'Ingresa un valor numérico.' using errcode = 'P0001'; end if;
  v_fecha := macro.parse_periodo(v_frec, p_periodo);
  select id into v_existe from macro.observacion where indicador_id = p_indicador_id and periodo = v_fecha;
  if p_id is null then
    if v_existe is not null then raise exception 'Ya existe un dato para % en ese indicador. Usa «Editar» para cambiarlo.', p_periodo using errcode = 'P0001'; end if;
    insert into macro.observacion (indicador_id, periodo, valor, nota) values (p_indicador_id, v_fecha, p_valor, nullif(trim(p_nota), '')) returning id into v_id;
  else
    if v_existe is not null and v_existe <> p_id then raise exception 'Ya existe otro dato para % en ese indicador.', p_periodo using errcode = 'P0001'; end if;
    update macro.observacion set periodo = v_fecha, valor = p_valor, nota = nullif(trim(p_nota), '')
     where id = p_id and indicador_id = p_indicador_id returning id into v_id;
    if v_id is null then raise exception 'El dato que intentas modificar ya no existe.' using errcode = 'P0001'; end if;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

create or replace function public.api_eliminar_observacion(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id bigint;
begin
  delete from macro.observacion where id = p_id returning id into v_id;
  if v_id is null then raise exception 'El dato que intentas eliminar ya no existe.' using errcode = 'P0001'; end if;
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

-- Alta o modificación de un indicador (p.id nulo = alta)
create or replace function public.api_guardar_indicador(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_id int; v_min numeric; v_max numeric; v_fuera int;
begin
  v_min := (p->>'valor_min')::numeric; v_max := (p->>'valor_max')::numeric;
  if v_min is null or v_max is null or v_min >= v_max then raise exception 'El rango válido requiere un mínimo menor que el máximo.' using errcode = 'P0001'; end if;
  if (p->>'id') is null then
    insert into macro.indicador (codigo, frecuencia, nombre, pais_id, categoria_id, unidad_id, fuente_id, codigo_serie, transformacion, decimales, valor_min, valor_max, activo, descripcion)
    values (lower(trim(p->>'codigo')), p->>'frecuencia', trim(p->>'nombre'), (p->>'pais_id')::smallint, (p->>'categoria_id')::smallint,
            (p->>'unidad_id')::smallint, (p->>'fuente_id')::smallint, nullif(trim(p->>'codigo_serie'), ''), nullif(p->>'transformacion', ''),
            coalesce((p->>'decimales')::smallint, 2), v_min, v_max, coalesce((p->>'activo')::boolean, true), nullif(trim(p->>'descripcion'), ''))
    returning id into v_id;
  else
    select count(*) into v_fuera from macro.observacion where indicador_id = (p->>'id')::int and (valor < v_min or valor > v_max);
    if v_fuera > 0 then raise exception 'Hay % datos existentes fuera del nuevo rango; ajústalos o amplía el rango.', v_fuera using errcode = 'P0001'; end if;
    if exists (select 1 from macro.indicador where id = (p->>'id')::int and frecuencia <> p->>'frecuencia')
       and exists (select 1 from macro.observacion where indicador_id = (p->>'id')::int) then
      raise exception 'No se puede cambiar la frecuencia de un indicador que ya tiene datos.' using errcode = 'P0001'; end if;
    update macro.indicador set codigo = lower(trim(p->>'codigo')), frecuencia = p->>'frecuencia', nombre = trim(p->>'nombre'),
      pais_id = (p->>'pais_id')::smallint, categoria_id = (p->>'categoria_id')::smallint, unidad_id = (p->>'unidad_id')::smallint,
      fuente_id = (p->>'fuente_id')::smallint, codigo_serie = nullif(trim(p->>'codigo_serie'), ''), transformacion = nullif(p->>'transformacion', ''),
      decimales = coalesce((p->>'decimales')::smallint, 2), valor_min = v_min, valor_max = v_max,
      activo = coalesce((p->>'activo')::boolean, true), descripcion = nullif(trim(p->>'descripcion'), '')
     where id = (p->>'id')::int returning id into v_id;
    if v_id is null then raise exception 'El indicador que intentas modificar ya no existe.' using errcode = 'P0001'; end if;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id);
exception
  when unique_violation then raise exception 'Ya existe un indicador con ese código y frecuencia.' using errcode = 'P0001';
  when foreign_key_violation then raise exception 'País, categoría, unidad o fuente no válidos.' using errcode = 'P0001';
  when check_violation then raise exception 'Datos del indicador no válidos: el código debe ir en minúsculas, sin espacios (ej. inflacion_pe), y el nombre tener al menos 3 caracteres.' using errcode = 'P0001';
end $$;

-- Eliminación de un indicador: exige confirmar si tiene datos
create or replace function public.api_eliminar_indicador(p_id int, p_con_datos boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_n int; v_id int;
begin
  select count(*) into v_n from macro.observacion where indicador_id = p_id;
  if v_n > 0 and not p_con_datos then
    raise exception 'El indicador tiene % datos. Confirma la eliminación de sus datos o desactívalo en lugar de borrarlo.', v_n using errcode = 'P0001'; end if;
  delete from macro.observacion where indicador_id = p_id;
  delete from macro.indicador where id = p_id returning id into v_id;
  if v_id is null then raise exception 'El indicador ya no existe.' using errcode = 'P0001'; end if;
  return jsonb_build_object('ok', true, 'id', v_id, 'datos_eliminados', v_n);
end $$;

-- Carga en bloque. p_filas = [{codigo, frecuencia, periodo, valor}]
create or replace function public.api_previsualizar_carga(p_filas jsonb) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare r jsonb; v_ind record; v_fecha date; v_val numeric; v_prev numeric;
        n_ins int := 0; n_upd int := 0; n_eq int := 0; errores jsonb := '[]'; cambios jsonb := '[]';
begin
  if jsonb_typeof(p_filas) <> 'array' then raise exception 'Formato de carga inválido.' using errcode = 'P0001'; end if;
  if jsonb_array_length(p_filas) > 20000 then raise exception 'La carga supera 20 000 datos.' using errcode = 'P0001'; end if;
  for r in select * from jsonb_array_elements(p_filas) loop
    select id, nombre, valor_min, valor_max, activo into v_ind from macro.indicador
     where codigo = r->>'codigo' and frecuencia = r->>'frecuencia';
    if not found then errores := errores || jsonb_build_object('codigo', r->>'codigo', 'periodo', r->>'periodo', 'error', 'Indicador desconocido'); continue; end if;
    begin
      v_fecha := macro.parse_periodo((r->>'frecuencia')::char, r->>'periodo');
      v_val := (r->>'valor')::numeric;
    exception when others then
      errores := errores || jsonb_build_object('codigo', r->>'codigo', 'periodo', r->>'periodo', 'error', sqlerrm); continue;
    end;
    if v_val < v_ind.valor_min or v_val > v_ind.valor_max then
      errores := errores || jsonb_build_object('codigo', r->>'codigo', 'periodo', r->>'periodo', 'error', format('Valor %s fuera de rango (%s a %s)', v_val, v_ind.valor_min, v_ind.valor_max)); continue; end if;
    if not v_ind.activo then
      errores := errores || jsonb_build_object('codigo', r->>'codigo', 'periodo', r->>'periodo', 'error', 'Indicador inactivo'); continue; end if;
    select valor into v_prev from macro.observacion where indicador_id = v_ind.id and periodo = v_fecha;
    if not found then n_ins := n_ins + 1;
      if jsonb_array_length(cambios) < 300 then cambios := cambios || jsonb_build_object('tipo', 'nuevo', 'codigo', r->>'codigo', 'periodo', r->>'periodo', 'nuevo', v_val); end if;
    elsif abs(v_prev - v_val) > 0.0000005 then n_upd := n_upd + 1;
      if jsonb_array_length(cambios) < 300 then cambios := cambios || jsonb_build_object('tipo', 'cambio', 'codigo', r->>'codigo', 'periodo', r->>'periodo', 'anterior', v_prev, 'nuevo', v_val); end if;
    else n_eq := n_eq + 1; end if;
  end loop;
  return jsonb_build_object('nuevos', n_ins, 'cambios', n_upd, 'sin_cambio', n_eq, 'errores', errores, 'detalle', cambios);
end $$;

-- Aplica la carga en una sola transacción; si hay un error no se escribe nada
create or replace function public.api_aplicar_carga(p_archivo text, p_filas jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare pre jsonb; v_carga bigint; r jsonb; v_ind int; v_fecha date;
begin
  pre := public.api_previsualizar_carga(p_filas);
  if jsonb_array_length(pre->'errores') > 0 then
    raise exception 'La carga tiene % errores; corrígelos en el Excel antes de aplicarla.', jsonb_array_length(pre->'errores') using errcode = 'P0001'; end if;
  insert into macro.carga (origen, archivo, filas_insertadas, filas_actualizadas, filas_sin_cambio)
  values ('excel', left(coalesce(p_archivo, 'archivo.xlsx'), 200), (pre->>'nuevos')::int, (pre->>'cambios')::int, (pre->>'sin_cambio')::int)
  returning id into v_carga;
  for r in select * from jsonb_array_elements(p_filas) loop
    select id into v_ind from macro.indicador where codigo = r->>'codigo' and frecuencia = r->>'frecuencia';
    v_fecha := macro.parse_periodo((r->>'frecuencia')::char, r->>'periodo');
    insert into macro.observacion (indicador_id, periodo, valor, carga_id)
    values (v_ind, v_fecha, (r->>'valor')::numeric, v_carga)
    on conflict (indicador_id, periodo) do update set valor = excluded.valor, carga_id = excluded.carga_id
      where macro.observacion.valor is distinct from excluded.valor;
  end loop;
  return pre || jsonb_build_object('carga_id', v_carga);
end $$;

-- Permisos: solo las funciones api_* son ejecutables por la API pública
revoke all on function public.api_datos(), public.api_observaciones(int), public.api_guardar_observacion(int, text, numeric, text, bigint),
  public.api_eliminar_observacion(bigint), public.api_guardar_indicador(jsonb), public.api_eliminar_indicador(int, boolean),
  public.api_previsualizar_carga(jsonb), public.api_aplicar_carga(text, jsonb) from public;
grant execute on function public.api_datos(), public.api_observaciones(int), public.api_guardar_observacion(int, text, numeric, text, bigint),
  public.api_eliminar_observacion(bigint), public.api_guardar_indicador(jsonb), public.api_eliminar_indicador(int, boolean),
  public.api_previsualizar_carga(jsonb), public.api_aplicar_carga(text, jsonb) to anon, authenticated, service_role;
revoke all on function macro.parse_periodo(char, text) from public, anon, authenticated;
