-- =====================================================================
-- Panel macroeconómico Perú – EE.UU. · Esquema de base de datos (Supabase / PostgreSQL 15+)
-- Migración 1: tablas, relaciones, validaciones y seguridad.
-- =====================================================================
create schema if not exists macro;
comment on schema macro is 'Base de datos macroeconómica Perú – EE.UU. que alimenta el Panel macroeconómico.';

-- ---------- Catálogos ----------
create table macro.pais (
  id smallint generated always as identity primary key,
  iso3 char(3) not null unique check (iso3 = upper(iso3)),
  nombre text not null unique
);
comment on table macro.pais is 'Países o agregados a los que se refiere un indicador (PER, USA, WLD = mercado internacional).';

create table macro.fuente (
  id smallint generated always as identity primary key,
  sigla text not null unique,
  nombre text not null,
  url text check (url is null or url ~ '^https?://'),
  descripcion text
);
comment on table macro.fuente is 'Fuentes madre de los datos (BCRP, Banco Mundial, FMI, FRED, INEI).';

create table macro.unidad (
  id smallint generated always as identity primary key,
  codigo text not null unique,
  nombre text not null,
  simbolo text
);

create table macro.frecuencia (
  codigo char(1) primary key check (codigo in ('A','M')),
  nombre text not null unique,
  formato_periodo text not null
);

create table macro.categoria (
  id smallint generated always as identity primary key,
  nombre text not null unique,
  orden smallint not null default 0
);

-- ---------- Indicadores ----------
create table macro.indicador (
  id integer generated always as identity primary key,
  codigo text not null check (codigo ~ '^[a-z][a-z0-9_]{1,62}$'),
  frecuencia char(1) not null references macro.frecuencia(codigo) on update cascade,
  nombre text not null check (length(trim(nombre)) between 3 and 120),
  pais_id smallint not null references macro.pais(id) on delete restrict,
  categoria_id smallint not null references macro.categoria(id) on delete restrict,
  unidad_id smallint not null references macro.unidad(id) on delete restrict,
  fuente_id smallint not null references macro.fuente(id) on delete restrict,
  codigo_serie text,
  transformacion text check (transformacion is null or transformacion in ('div1e6','dic','yoy12','derivada')),
  decimales smallint not null default 2 check (decimales between 0 and 4),
  valor_min numeric not null,
  valor_max numeric not null,
  activo boolean not null default true,
  descripcion text,
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  constraint indicador_codigo_frecuencia_uk unique (codigo, frecuencia),
  constraint indicador_rango_ck check (valor_min < valor_max)
);
comment on table macro.indicador is 'Catálogo de indicadores. El par (codigo, frecuencia) es la columna que ve el dashboard en las tablas Anual y Mensual.';
create index on macro.indicador (categoria_id);
create index on macro.indicador (pais_id);
create index on macro.indicador (fuente_id);
create index on macro.indicador (unidad_id);

-- ---------- Cargas y observaciones ----------
create table macro.carga (
  id bigint generated always as identity primary key,
  origen text not null check (origen in ('inicial','excel','manual','api')),
  archivo text,
  filas_insertadas integer not null default 0 check (filas_insertadas >= 0),
  filas_actualizadas integer not null default 0 check (filas_actualizadas >= 0),
  filas_sin_cambio integer not null default 0 check (filas_sin_cambio >= 0),
  nota text,
  creado_en timestamptz not null default now()
);
comment on table macro.carga is 'Cada carga en bloque (Excel, script o carga inicial). Las observaciones apuntan a la carga que las escribió por última vez.';

create table macro.observacion (
  id bigint generated always as identity primary key,
  indicador_id integer not null references macro.indicador(id) on delete restrict,
  periodo date not null,
  valor numeric(20,6) not null,
  carga_id bigint references macro.carga(id) on delete set null,
  nota text check (nota is null or length(nota) <= 500),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now(),
  constraint observacion_indicador_periodo_uk unique (indicador_id, periodo)
);
comment on table macro.observacion is 'Un valor por indicador y periodo. Periodo anual = 1 de enero; mensual = día 1 del mes.';
create index on macro.observacion (periodo);
create index on macro.observacion (carga_id);

-- ---------- Disparadores ----------
create or replace function macro.tg_actualizado_en() returns trigger
language plpgsql set search_path = '' as $$
begin new.actualizado_en := now(); return new; end $$;
create trigger indicador_actualizado before update on macro.indicador for each row execute function macro.tg_actualizado_en();
create trigger observacion_actualizado before update on macro.observacion for each row execute function macro.tg_actualizado_en();

-- Valida frecuencia del periodo, rango del valor, indicador activo y fechas razonables
create or replace function macro.tg_validar_observacion() returns trigger
language plpgsql set search_path = '' as $$
declare i record;
begin
  select ind.codigo, ind.nombre, ind.frecuencia, ind.valor_min, ind.valor_max, ind.activo, ind.decimales, u.simbolo
    into i
    from macro.indicador ind join macro.unidad u on u.id = ind.unidad_id
   where ind.id = new.indicador_id;
  if not found then raise exception 'El indicador % no existe.', new.indicador_id using errcode = 'P0001'; end if;
  if not i.activo then raise exception 'El indicador «%» está inactivo; actívalo antes de registrar datos.', i.nombre using errcode = 'P0001'; end if;
  if i.frecuencia = 'A' and new.periodo <> date_trunc('year', new.periodo)::date then
    raise exception 'Periodo inválido para «%»: un dato anual debe ser el 1 de enero.', i.nombre using errcode = 'P0001'; end if;
  if i.frecuencia = 'M' and new.periodo <> date_trunc('month', new.periodo)::date then
    raise exception 'Periodo inválido para «%»: un dato mensual debe ser el día 1 del mes.', i.nombre using errcode = 'P0001'; end if;
  if new.periodo < date '1950-01-01' or new.periodo > (date_trunc('month', now()) + interval '1 month')::date then
    raise exception 'Periodo fuera de rango para «%»: debe estar entre 1950 y el mes actual.', i.nombre using errcode = 'P0001'; end if;
  if new.valor < i.valor_min or new.valor > i.valor_max then
    raise exception 'Valor % fuera del rango permitido para «%» (entre % y %).', new.valor, i.nombre, i.valor_min, i.valor_max using errcode = 'P0001'; end if;
  new.valor := round(new.valor, greatest(i.decimales, 2));
  return new;
end $$;
create trigger observacion_validar before insert or update on macro.observacion for each row execute function macro.tg_validar_observacion();

-- ---------- Seguridad ----------
-- Nadie accede a las tablas directamente; todo pasa por las funciones api_* (ver 02_funciones_api.sql).
alter table macro.pais enable row level security;
alter table macro.fuente enable row level security;
alter table macro.unidad enable row level security;
alter table macro.frecuencia enable row level security;
alter table macro.categoria enable row level security;
alter table macro.indicador enable row level security;
alter table macro.carga enable row level security;
alter table macro.observacion enable row level security;
revoke all on schema macro from public, anon, authenticated;
revoke all on all tables in schema macro from public, anon, authenticated;
revoke all on all functions in schema macro from public, anon, authenticated;

-- ---------- Vista de detalle ----------
create view macro.v_observacion with (security_invoker = true) as
select o.id, i.id as indicador_id, i.codigo, i.frecuencia, i.nombre as indicador,
       p.iso3 as pais, c.nombre as categoria, u.simbolo as unidad, f.sigla as fuente,
       o.periodo,
       case when i.frecuencia = 'A' then to_char(o.periodo, 'YYYY') else to_char(o.periodo, 'YYYY-MM') end as periodo_txt,
       o.valor, o.nota, o.carga_id, o.actualizado_en
  from macro.observacion o
  join macro.indicador i on i.id = o.indicador_id
  join macro.pais p on p.id = i.pais_id
  join macro.categoria c on c.id = i.categoria_id
  join macro.unidad u on u.id = i.unidad_id
  join macro.fuente f on f.id = i.fuente_id;
