# Panel macroeconómico Perú – EE.UU.

Dashboard interactivo de indicadores macroeconómicos del Perú y Estados Unidos (inflación, tipo de cambio, PBI, balanza comercial, tasas de política, sector externo, fiscal y empleo), con una **base de datos relacional en Supabase (PostgreSQL)** y una pestaña **Administrar datos** para agregar, modificar y eliminar información con validaciones.

- **Frontend:** HTML + JavaScript + d3 (gráficos), modo claro/oscuro.
- **Backend:** Node.js 18+ sin dependencias externas (`server.js`). Sirve la página y una API REST.
- **Base de datos:** Supabase, esquema `macro`, normalizado y con reglas de validación dentro de la base.
- **Despliegue:** Render (servicio web, plan gratuito).

> ⚠️ **Acceso abierto:** por decisión del propietario, cualquier persona con el enlace puede ver, agregar, modificar y eliminar datos sin identificarse. Las validaciones y confirmaciones evitan errores, pero no impiden borrados intencionales. Para restringir la edición en el futuro se puede agregar una clave o login en `server.js`.

---

## Estructura del repositorio

```
server.js                 Servidor web + API (Node, sin dependencias)
public/index.html         Dashboard (gráficos, tablas y pestaña «Administrar datos»)
public/runtime.js         Capa que lee /api/datos y alimenta los gráficos
public/app.js             Administración de datos (CRUD) y carga de Excel con vista previa
public/xlsx.js            Lector de .xlsx en el navegador (sin librerías)
sql/01_esquema.sql        Tablas, relaciones, validaciones y seguridad
sql/02_funciones_api.sql  Funciones api_* (única puerta de entrada a los datos)
sql/03_datos_iniciales.sql Catálogos, indicadores y datos iniciales
herramientas/             Excel base estándar y script de actualización desde fuentes madre
render.yaml               Blueprint de Render
```

## Modelo de datos (esquema `macro`)

```
pais ─┐        fuente ─┐      unidad ─┐     categoria ─┐     frecuencia ─┐
      │                │              │                │                 │
      └──────────────► indicador ◄────┴────────────────┴─────────────────┘
                          │ 1
                          │
                          ▼ n
                     observacion ◄──── n:1 ──── carga
```

| Tabla | Contenido | Claves y reglas |
|---|---|---|
| `pais` | PER, USA, WLD (mercado internacional) | `iso3` único en mayúsculas |
| `fuente` | BCRP, Banco Mundial, FMI, FRED, INEI | `sigla` única, `url` http(s) |
| `unidad` | %, var. %, % PBI, US$ MM, S/ por US$, US$/t | `codigo` único |
| `frecuencia` | A = anual, M = mensual | |
| `categoria` | Precios, Tasas de interés, Actividad, Sector externo, Fiscal, Empleo, Commodities | `nombre` único, `orden` |
| `indicador` | Catálogo de series: código, nombre, país, categoría, unidad, fuente, código de serie de origen, transformación, decimales, rango válido, activo | FK a los 5 catálogos (`on delete restrict`); `(codigo, frecuencia)` único; `valor_min < valor_max`; código `^[a-z][a-z0-9_]+$` |
| `observacion` | Un valor por indicador y periodo | FK a `indicador` (restrict) y `carga` (set null); `(indicador_id, periodo)` único |
| `carga` | Registro de cada carga en bloque (inicial, Excel) | Conteos de filas nuevas, modificadas y sin cambio |

**Validaciones en la base (disparador `tg_validar_observacion`):**
- el periodo debe coincidir con la frecuencia (anual = 1 de enero, mensual = día 1);
- entre 1950 y el mes actual;
- valor dentro del rango del indicador;
- el indicador debe estar activo;
- redondeo a los decimales definidos.

**Seguridad:** RLS activado en todas las tablas y sin permisos directos para `anon`/`authenticated`. Solo se pueden usar las funciones `public.api_*`, que validan y escriben dentro de una transacción.

## API

| Método | Ruta | Acción |
|---|---|---|
| GET | `/api/datos` | Tablas anual y mensual, indicadores, catálogos y última carga |
| GET | `/api/indicadores/:id/observaciones` | Datos de un indicador |
| POST | `/api/observaciones` | Agregar dato `{indicador_id, periodo, valor, nota}` |
| PUT | `/api/observaciones/:id` | Modificar dato |
| DELETE | `/api/observaciones/:id` | Eliminar dato |
| POST | `/api/indicadores` | Crear indicador |
| PUT | `/api/indicadores/:id` | Modificar indicador |
| DELETE | `/api/indicadores/:id?con_datos=1` | Eliminar indicador (y sus datos, si se confirma) |
| POST | `/api/carga/previsualizar` | Vista previa de una carga `{filas:[{codigo, frecuencia, periodo, valor}]}` |
| POST | `/api/carga/aplicar` | Aplica la carga (todo o nada) |
| GET | `/health` | Verificación de salud para Render |

**Controles del servidor:** validación de tipos y formatos, JSON de hasta 2 MB, carga de hasta 20 000 datos, límite de 120 modificaciones por IP cada 10 minutos (`WRITE_LIMIT_PER_10MIN`) y cabeceras de seguridad (CSP, nosniff, frame-ancestors). Los errores de validación de la base llegan al usuario en español.

## Ejecutar en local

```bash
cp .env.example .env    # completa SUPABASE_URL y SUPABASE_KEY (llave publicable)
export $(cat .env | xargs) && npm start
# http://localhost:3000
```

## Crear la base en otro proyecto de Supabase

Ejecuta en el editor SQL de Supabase, en orden: `sql/01_esquema.sql`, `sql/02_funciones_api.sql` y `sql/03_datos_iniciales.sql`.

## Actualizar los datos desde las fuentes madre

1. En `herramientas/`: `pip install openpyxl` y `python actualizar_base_macro.py base_datos_macro.xlsx` (descarga BCRP, Banco Mundial, FMI y FRED).
2. En el dashboard, pulsa **Cargar Excel**, revisa la vista previa (nuevos, cambios, errores) y pulsa **Aplicar**.

## Despliegue en Render

Servicio web Node: `startCommand: node server.js`, health check en `/health` y variables `SUPABASE_URL` y `SUPABASE_KEY`. En el plan gratuito el servicio se suspende tras 15 minutos sin visitas y tarda alrededor de un minuto en despertar.

## Fuentes

BCRP (BCRPData), INEI, Banco Mundial (World Development Indicators), FMI (World Economic Outlook) y FRED (Banco de la Reserva Federal de St. Louis). Cada indicador guarda su fuente y su código de serie.
