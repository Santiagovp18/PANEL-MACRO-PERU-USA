#!/usr/bin/env python3
"""
Actualiza base_datos_macro.xlsx desde las fuentes madre (BCRP, Banco Mundial, FMI y FRED).

Uso:
    python actualizar_base_macro.py base_datos_macro.xlsx
    python actualizar_base_macro.py base_datos_macro.xlsx --solo inflacion_12m_pe,tasa_ref_bcrp
    python actualizar_base_macro.py base_datos_macro.xlsx --simular      (no guarda, solo informa)

Requisitos: Python 3.9+ y openpyxl (pip install openpyxl). Conexión a internet.
Lee qué descargar de la hoja «Catalogo» y los rangos de la hoja «Control».
Antes de guardar crea una copia de respaldo  <archivo>_respaldo_AAAAMMDD_HHMM.xlsx
y anota cada serie en la hoja «Bitacora».
"""
import argparse
import csv
import io
import json
import shutil
import sys
import time
import urllib.request
from datetime import datetime, timezone

from openpyxl import load_workbook
from openpyxl.styles import Font, Border, Side
from openpyxl.utils import get_column_letter

UA = {"User-Agent": "Mozilla/5.0 (base-macro-peru; actualizacion de datos publicos)"}
MESES = {"ene": 1, "feb": 2, "mar": 3, "abr": 4, "may": 5, "jun": 6, "jul": 7, "ago": 8,
         "sep": 9, "set": 9, "oct": 10, "nov": 11, "dic": 12}
FONT = "Arial"


# --------------------------------------------------------------------------- descarga
def http_get(url, intentos=3, espera=2.0):
    ultimo = None
    for i in range(intentos):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read().decode("utf-8", errors="replace")
        except Exception as e:  # noqa: BLE001
            ultimo = e
            time.sleep(espera * (i + 1))
    raise RuntimeError(f"No se pudo descargar {url}: {ultimo}")


def num(v):
    if v is None:
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip().replace(",", ".")
    if s in ("", "n.d.", "nd", "NA", ".", "null", "None"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def bcrp(codigo, frecuencia, ini, fin):
    """BCRPData API. Mensual: periodos 'Ene.2025' -> '2025-01'. Anual: '2025' -> 2025."""
    if frecuencia == "M":
        rango = f"{ini[:4]}-{int(ini[5:7])}/{fin[:4]}-{int(fin[5:7])}"
    else:
        rango = f"{ini}/{fin}"
    url = f"https://estadisticas.bcrp.gob.pe/estadisticas/series/api/{codigo}/json/{rango}"
    txt = http_get(url).strip()
    data = json.loads(txt)
    out = {}
    for p in data.get("periods", []):
        name = str(p.get("name", "")).strip()
        vals = p.get("values") or []
        v = num(vals[0] if vals else None)
        if v is None:
            continue
        if frecuencia == "M":
            parte = name.replace("-", ".").split(".")
            if len(parte) != 2:
                continue
            m = MESES.get(parte[0][:3].lower())
            y = int(parte[1]) if len(parte[1]) == 4 else 2000 + int(parte[1])
            if m:
                out[f"{y}-{m:02d}"] = v
        else:
            try:
                out[int(name[:4])] = v
            except ValueError:
                pass
    return out


def banco_mundial(codigo, pais):
    url = f"https://api.worldbank.org/v2/country/{pais}/indicator/{codigo}?format=json&per_page=500"
    data = json.loads(http_get(url))
    out = {}
    if isinstance(data, list) and len(data) > 1 and data[1]:
        for r in data[1]:
            v = num(r.get("value"))
            if v is not None:
                out[int(r["date"])] = v
    return out


def fmi(codigo, pais):
    url = f"https://www.imf.org/external/datamapper/api/v1/{codigo}/{pais}"
    data = json.loads(http_get(url))
    serie = data.get("values", {}).get(codigo, {}).get(pais, {})
    return {int(k): float(v) for k, v in serie.items() if num(v) is not None}


def fred(codigo, frecuencia, desde):
    url = f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={codigo}&cosd={desde}"
    if frecuencia == "A":
        url += "&fq=Annual&fam=avg"
    rows = list(csv.reader(io.StringIO(http_get(url))))
    out = {}
    for r in rows[1:]:
        if len(r) < 2:
            continue
        v = num(r[1])
        if v is None:
            continue
        out[int(r[0][:4]) if frecuencia == "A" else r[0][:7]] = v
    return out


# --------------------------------------------------------------------------- utilidades
def meses_entre(ini, fin):
    y, m = int(ini[:4]), int(ini[5:7])
    Y, M = int(fin[:4]), int(fin[5:7])
    out = []
    while (y, m) <= (Y, M):
        out.append(f"{y}-{m:02d}")
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return out


def mes_menos(mes, n):
    y, m = int(mes[:4]), int(mes[5:7]) - n
    while m <= 0:
        y, m = y - 1, m + 12
    return f"{y}-{m:02d}"


def leer_control(wb):
    ws = wb["Control"]
    c = {}
    for r in ws.iter_rows(min_row=2, values_only=True):
        if r and r[0]:
            c[str(r[0]).strip()] = r[1]
    hoy = datetime.now()
    ctrl = {
        "anio_inicio": int(c.get("anio_inicio") or 1995),
        "anio_fin": int(c.get("anio_fin") or hoy.year - 1),
        "mes_inicio": str(c.get("mes_inicio") or f"{hoy.year - 1}-01")[:7],
        "mes_fin": str(c.get("mes_fin") or "")[:7] or f"{hoy.year}-{hoy.month:02d}",
        "sobrescribir": str(c.get("sobrescribir_existentes") or "SI").strip().upper().startswith("S"),
    }
    return ctrl


def leer_catalogo(wb):
    ws = wb["Catalogo"]
    filas = list(ws.iter_rows(values_only=True))
    head = [str(h).strip() if h else "" for h in filas[0]]
    cat = []
    for r in filas[1:]:
        if not r or not r[0] or not r[1]:
            continue
        d = dict(zip(head, r))
        if d.get("hoja") not in ("Anual", "Mensual"):
            continue
        cat.append(d)
    return cat


class Hoja:
    """Tabla de una hoja con clave en la columna A."""

    def __init__(self, ws, clave):
        self.ws, self.clave = ws, clave
        self.cols = [c.value for c in ws[1] if c.value]
        self.idx = {c: i + 1 for i, c in enumerate(self.cols)}
        self.filas = {}
        for r in range(2, ws.max_row + 1):
            k = ws.cell(r, 1).value
            if k is None or k == "":
                continue
            k = int(k) if clave == "anio" else self._mes(k)
            self.filas[k] = r

    @staticmethod
    def _mes(v):
        if isinstance(v, datetime):
            return f"{v.year}-{v.month:02d}"
        return str(v).strip()[:7]

    def fila(self, k):
        if k not in self.filas:
            r = max(self.filas.values(), default=1) + 1
            self.ws.cell(r, 1, k)
            self.filas[k] = r
        return self.filas[k]

    def get(self, k, col):
        r = self.filas.get(k)
        return None if r is None else num(self.ws.cell(r, self.idx[col]).value)

    def set(self, k, col, v, sobrescribir):
        r = self.fila(k)
        cell = self.ws.cell(r, self.idx[col])
        prev = num(cell.value)
        if prev is not None and not sobrescribir:
            return False
        if prev is not None and abs(prev - v) < 1e-9:
            return False
        cell.value = v
        return True

    def ordenar_y_formatear(self, decimales):
        """Reordena filas por clave, aplica formato y ajusta el rango de la tabla de Excel."""
        ws = self.ws
        datos = []
        for k, r in self.filas.items():
            datos.append((k, [ws.cell(r, c).value for c in range(1, len(self.cols) + 1)]))
        datos.sort(key=lambda x: x[0])
        ultima = max(ws.max_row, len(datos) + 1)
        for r in range(2, ultima + 1):
            for c in range(1, len(self.cols) + 1):
                ws.cell(r, c).value = None
        thin = Side(style="thin", color="BFBFBF")
        for i, (k, vals) in enumerate(datos, start=2):
            for c, v in enumerate(vals, start=1):
                cell = ws.cell(i, c, v)
                col = self.cols[c - 1]
                d = decimales.get(col, 2)
                if col == "anio":
                    cell.number_format = "0"
                elif col == "mes":
                    cell.number_format = "@"
                    cell.value = str(k)
                else:
                    cell.number_format = "#,##0" if d == 0 else "#,##0." + "0" * d
                cell.font = Font(name=FONT, color=ws.cell(2, c).font.color.rgb if ws.cell(2, c).font and ws.cell(2, c).font.color and isinstance(ws.cell(2, c).font.color.rgb, str) else "FF000000")
                cell.border = Border(bottom=thin)
            self.filas[k] = i
        for t in ws.tables.values():
            t.ref = f"A1:{get_column_letter(len(self.cols))}{len(datos) + 1}"


# --------------------------------------------------------------------------- proceso
def descargar(item, ctrl):
    prov = str(item.get("proveedor") or "").strip().upper()
    cod = str(item.get("codigo") or "").strip()
    pais = str(item.get("pais") or "").strip()
    tr = str(item.get("transformacion") or "").strip().lower()
    hoja = item["hoja"]
    if hoja == "Anual":
        a0, a1 = ctrl["anio_inicio"], ctrl["anio_fin"]
        if prov == "BCRP":
            if tr == "dic":
                m = bcrp(cod, "M", f"{a0}-01", f"{a1}-12")
                serie = {int(k[:4]): v for k, v in m.items() if k.endswith("-12")}
            else:
                serie = bcrp(cod, "A", a0, a1)
        elif prov == "BM":
            serie = banco_mundial(cod, pais)
        elif prov == "FMI":
            serie = fmi(cod, pais)
        elif prov == "FRED":
            serie = fred(cod, "A", f"{a0}-01-01")
        else:
            return None
        serie = {k: v for k, v in serie.items() if a0 <= k <= a1}
    else:
        m0, m1 = ctrl["mes_inicio"], ctrl["mes_fin"]
        desde = mes_menos(m0, 12) if tr == "yoy12" else m0
        if prov == "BCRP":
            serie = bcrp(cod, "M", desde, m1)
        elif prov == "FRED":
            serie = fred(cod, "M", f"{desde}-01")
        else:
            return None
        if tr == "yoy12":
            serie = {k: (v / serie[mes_menos(k, 12)] - 1) * 100 for k, v in serie.items()
                     if serie.get(mes_menos(k, 12))}
        validos = set(meses_entre(m0, m1))
        serie = {k: v for k, v in serie.items() if k in validos}
    if tr == "div1e6":
        serie = {k: v / 1e6 for k, v in serie.items()}
    return serie


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("archivo")
    ap.add_argument("--solo", default="", help="columnas a actualizar, separadas por comas")
    ap.add_argument("--simular", action="store_true", help="no guarda cambios")
    a = ap.parse_args()

    wb = load_workbook(a.archivo)
    for h in ("Anual", "Mensual", "Catalogo", "Control", "Bitacora"):
        if h not in wb.sheetnames:
            sys.exit(f"Falta la hoja «{h}». El archivo no sigue el esquema estándar.")
    ctrl = leer_control(wb)
    cat = leer_catalogo(wb)
    hojas = {"Anual": Hoja(wb["Anual"], "anio"), "Mensual": Hoja(wb["Mensual"], "mes")}
    solo = {s.strip() for s in a.solo.split(",") if s.strip()}
    ahora = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    log = []

    print(f"Actualizando {a.archivo}  años {ctrl['anio_inicio']}–{ctrl['anio_fin']}  meses {ctrl['mes_inicio']}–{ctrl['mes_fin']}")
    for it in cat:
        col, hoja = str(it["columna"]), it["hoja"]
        modo = str(it.get("modo") or "").lower()
        if modo != "auto" or (solo and col not in solo):
            continue
        h = hojas[hoja]
        if col not in h.idx:
            log.append([ahora, hoja, col, it.get("proveedor"), it.get("codigo"), "omitida", "", "", "La columna no existe en la hoja."])
            continue
        dec = int(it.get("decimales") or 2)
        try:
            serie = descargar(it, ctrl)
            if serie is None:
                log.append([ahora, hoja, col, it.get("proveedor"), it.get("codigo"), "omitida", "", "", "Proveedor o transformación no soportados."])
                continue
            cambios = sum(h.set(k, col, round(v, dec), ctrl["sobrescribir"]) for k, v in sorted(serie.items()))
            estado = "ok" if serie else "sin datos"
            log.append([ahora, hoja, col, it.get("proveedor"), it.get("codigo"), estado, len(serie), cambios, ""])
            print(f"  ✓ {hoja}.{col:<22} {len(serie):>4} valores  {cambios:>3} celdas cambiadas")
        except Exception as e:  # noqa: BLE001
            log.append([ahora, hoja, col, it.get("proveedor"), it.get("codigo"), "error", "", "", str(e)[:300]])
            print(f"  ✗ {hoja}.{col:<22} ERROR: {e}")

    # Derivadas: balanza = exportaciones - importaciones, solo en celdas vacías
    for it in cat:
        if str(it.get("modo") or "").lower() != "derivada":
            continue
        col, hoja = str(it["columna"]), it["hoja"]
        expr = str(it.get("codigo") or "")
        if "-" not in expr or (solo and col not in solo):
            continue
        a_col, b_col = [s.strip() for s in expr.split("-", 1)]
        h = hojas[hoja]
        dec = int(it.get("decimales") or 0)
        n = 0
        for k in list(h.filas):
            if h.get(k, col) is None:
                x, y = h.get(k, a_col), h.get(k, b_col)
                if x is not None and y is not None:
                    n += h.set(k, col, round(x - y, dec), False)
        log.append([ahora, hoja, col, "DERIVADA", expr, "ok", "", n, "Solo celdas vacías."])
        print(f"  ✓ {hoja}.{col:<22} derivada, {n} celdas llenadas")

    decs = {}
    for it in cat:
        decs.setdefault(it["hoja"], {})[str(it["columna"])] = int(it.get("decimales") or 0)
    for nombre, h in hojas.items():
        h.ordenar_y_formatear(decs.get(nombre, {}))

    wl = wb["Bitacora"]
    for row in log:
        wl.append(row)
        for c in range(1, 10):
            wl.cell(wl.max_row, c).font = Font(name=FONT, color="C00000" if row[5] == "error" else "000000")

    errores = sum(1 for r in log if r[5] == "error")
    if a.simular:
        print(f"Simulación terminada: {errores} errores. No se guardó nada.")
        return
    respaldo = a.archivo.rsplit(".", 1)[0] + datetime.now().strftime("_respaldo_%Y%m%d_%H%M.xlsx")
    shutil.copyfile(a.archivo, respaldo)
    wb.save(a.archivo)
    print(f"Guardado. Respaldo: {respaldo}. Series con error: {errores} (ver hoja Bitacora).")
    print("Siguiente paso: en el dashboard pulsa «Cargar Excel» y elige este archivo.")


if __name__ == "__main__":
    main()
