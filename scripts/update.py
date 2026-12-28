#!/usr/bin/env python3
"""TEFAS ve Ekstra Varlıkları (BIST/US ETF) çekip SQLite'a işleyen ve statik site üreten betik."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import shutil
import sqlite3
import statistics
import sys
import time
import urllib.request
from pathlib import Path
from zoneinfo import ZoneInfo
import yfinance as yf

sys.path.insert(0, str(Path(__file__).resolve().parent))

import benchmarks
import buckets
from categorize import categorize
from fund_lists import lite_funds
from tefas import Tefas, KIND_LABELS, UNAVAILABLE

ROOT = Path(__file__).resolve().parent.parent



# Gram altın kıyası için TEFAS altın borsa yatırım fonları (Ziraat, İş, QNB).
GOLD_BENCHMARK_FUNDS = {"ZGD", "ILK", "FGA"}

def _json_safe(value):
    """Replace non-finite floats with JSON null before writing generated data."""
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, dict):
        return {key: _json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_json_safe(item) for item in value]
    return value


def _write_json(path: Path, value, *, indent=None) -> None:
    text = json.dumps(
        _json_safe(value), ensure_ascii=False, separators=(',', ':') if indent is None else None,
        indent=indent, allow_nan=False,
    )
    path.write_text(text, encoding='utf-8')

EKSTRA_ENSTRUMANLAR = {
    # ABD ETF'leri
    "SPY":   {"symbol": "SPY",      "title": "SPDR S&P 500 ETF Trust", "type": "US_ETF", "cat": "Yabancı ETF"},
    "QQQ":   {"symbol": "QQQ",     "title": "Invesco QQQ Trust (Nasdaq 100)", "type": "US_ETF", "cat": "Yabancı ETF"},
    "SCHD":  {"symbol": "SCHD",     "title": "Schwab U.S. Dividend Equity ETF", "type": "US_ETF", "cat": "Yabancı ETF"},
    "VIG":   {"symbol": "VIG",      "title": "Vanguard Dividend Appreciation ETF", "type": "US_ETF", "cat": "Yabancı ETF"},
    "MGV":   {"symbol": "MGV",      "title": "Vanguard Mega Cap Value ETF", "type": "US_ETF", "cat": "Yabancı ETF"},
    "ETH":   {"symbol": "ETH-USD", "title": "Ethereum", "type": "CRYPTO", "cat": "Kripto"},

    # BIST Hisseleri
    "ASELS": {"symbol": "ASELS.IS", "title": "Aselsan Elektronik Sanayi", "type": "HISSE", "cat": "Hisse Senedi"},
    "SISE":  {"symbol": "SISE.IS",  "title": "Türkiye Şişe ve Cam Fabrikaları", "type": "HISSE", "cat": "Hisse Senedi"},
    "TUPRS": {"symbol": "TUPRS.IS", "title": "TÜPRAŞ - Türkiye Petrol Rafinerileri", "type": "HISSE", "cat": "Hisse Senedi"},
    "FROTO": {"symbol": "FROTO.IS", "title": "Ford Otomotiv Sanayi", "type": "HISSE", "cat": "Hisse Senedi"},
    "TOASO": {"symbol": "TOASO.IS", "title": "Tofaş Türk Otomobil Fabrikası", "type": "HISSE", "cat": "Hisse Senedi"},
    "ENJSA": {"symbol": "ENJSA.IS", "title": "Enerjisa Enerji", "type": "HISSE", "cat": "Hisse Senedi"},
    "TRGYO": {"symbol": "TRGYO.IS", "title": "Torunlar Gayrimenkul Yatırım Ortaklığı", "type": "HISSE", "cat": "Hisse Senedi"},
    "GARAN": {"symbol": "GARAN.IS", "title": "Garanti Bankası", "type": "HISSE", "cat": "Hisse Senedi"},
    "AEFES": {"symbol": "AEFES.IS", "title": "Anadolu Efes Biracılık ve Malt Sanayi", "type": "HISSE", "cat": "Hisse Senedi"},
    "BIMAS": {"symbol": "BIMAS.IS", "title": "BİM Birleşik Mağazalar", "type": "HISSE", "cat": "Hisse Senedi"},
    "ANHYT": {"symbol": "ANHYT.IS", "title": "Anadolu Hayat Emeklilik", "type": "HISSE", "cat": "Hisse Senedi"},
    "ENKAI": {"symbol": "ENKAI.IS", "title": "Enka İnşaat ve Sanayi", "type": "HISSE", "cat": "Hisse Senedi"},
    "MPARK": {"symbol": "MPARK.IS", "title": "MLP Sağlık Hizmetleri (Medical Park)", "type": "HISSE", "cat": "Hisse Senedi"},
    "AKSA":  {"symbol": "AKSA.IS",  "title": "Aksa Akrilik Kimya Sanayii", "type": "HISSE", "cat": "Hisse Senedi"},
    "AYGAZ": {"symbol": "AYGAZ.IS", "title": "Aygaz Sanayi", "type": "HISSE", "cat": "Hisse Senedi"},
    "TCELL": {"symbol": "TCELL.IS", "title": "Turkcell İletişim Hizmetleri", "type": "HISSE", "cat": "Hisse Senedi"},
    "TTKOM": {"symbol": "TTKOM.IS", "title": "Türk Telekomünikasyon", "type": "HISSE", "cat": "Hisse Senedi"},
    "CCOLA": {"symbol": "CCOLA.IS", "title": "Coca-Cola İçecek", "type": "HISSE", "cat": "Hisse Senedi"},
    "DOAS":  {"symbol": "DOAS.IS",  "title": "Doğuş Otomotiv", "type": "HISSE", "cat": "Hisse Senedi"},
    "OTKAR": {"symbol": "OTKAR.IS", "title": "Otokar", "type": "HISSE", "cat": "Hisse Senedi"},
}

OVERLAP_DAYS = 7
RETURN_WINDOWS = {"1h": 7, "1a": 30, "3a": 90, "6a": 180, "1y": 365, "3y": 1095}
RETENTION_BUFFER_DAYS = 20
CATEGORY_REFRESH_DAYS = 7
MIN_KATEGORI_FON = 5

SCHEMA = """
CREATE TABLE IF NOT EXISTS prices (
    date TEXT NOT NULL, code TEXT NOT NULL, price REAL NOT NULL, PRIMARY KEY (date, code)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS funds (
    code TEXT PRIMARY KEY, name TEXT, kind TEXT, shares REAL, investors INTEGER, size REAL, updated TEXT
);
CREATE TABLE IF NOT EXISTS allocation (code TEXT PRIMARY KEY, date TEXT, json TEXT);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
CREATE INDEX IF NOT EXISTS idx_prices_code ON prices (code, date);
"""

EK_SUTUNLAR = {"category": "TEXT", "category_src": "TEXT"}


def open_db(path: Path) -> sqlite3.Connection:
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path)
    conn.executescript(SCHEMA)
    conn.execute("PRAGMA journal_mode=WAL")
    mevcut = {r[1] for r in conn.execute("PRAGMA table_info(funds)")}
    for ad, tip in EK_SUTUNLAR.items():
        if ad not in mevcut:
            conn.execute(f"ALTER TABLE funds ADD COLUMN {ad} {tip}")
    conn.commit()
    return conn


def meta_get(conn: sqlite3.Connection, key: str) -> str | None:
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
    return row[0] if row else None


def meta_set(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute("INSERT OR REPLACE INTO meta (key, value) VALUES (?,?)", (key, value))
    conn.commit()


def sync_categories(conn: sqlite3.Connection, client: Tefas, end: dt.date, force: bool = False) -> int:
    son = meta_get(conn, "category_sync")
    eksik = conn.execute("SELECT COUNT(*) FROM funds WHERE kind = 'YAT' AND category IS NULL").fetchone()[0]
    if not force and son and not eksik and (end - dt.date.fromisoformat(son)).days < CATEGORY_REFRESH_DAYS:
        print("[kategori] Yakın zamanda eşlendi, atlanıyor", flush=True)
        return 0

    try:
        turler = client.fund_types("YAT")
        tumu = client.codes_for_type("YAT", None, end)
    except Exception as exc:
        print(f"[kategori] Hata: {exc}", flush=True)
        return 0

    eslesen = {}
    for tur in turler:
        kod, ad = tur.get("sfonTuru"), (tur.get("sfonTurAciklama") or "").strip()
        if not kod or not ad:
            continue
        try:
            kodlar = client.codes_for_type("YAT", kod, end)
            if kodlar and kodlar != tumu:
                for c in kodlar:
                    eslesen[c] = ad
        except Exception:
            continue

    if eslesen:
        conn.executemany("UPDATE funds SET category = ?, category_src = 'tefas' WHERE code = ?",
                         [(ad, c) for c, ad in eslesen.items()])
        conn.commit()
        meta_set(conn, "category_sync", end.isoformat())
    return len(eslesen)


def fetch_prices(conn: sqlite3.Connection, client: Tefas, kinds: list[str], start: dt.date, end: dt.date) -> int:
    total = 0
    for kind in kinds:
        print(f"[fiyat] {KIND_LABELS.get(kind, kind)} ({kind}) {start} -> {end}", flush=True)
        price_rows, fund_rows = [], {}
        for rec in client.prices(kind, start, end):
            price_rows.append((rec["date"], rec["code"], rec["price"]))
            prev = fund_rows.get(rec["code"])
            if prev is None or rec["date"] >= prev[6]:
                fund_rows[rec["code"]] = (rec["code"], rec["name"], kind, rec["shares"], rec["investors"], rec["size"], rec["date"])
            
            if len(price_rows) >= 50_000:
                conn.executemany("INSERT OR REPLACE INTO prices (date, code, price) VALUES (?,?,?)", price_rows)
                total += len(price_rows)
                price_rows.clear()

        if price_rows:
            conn.executemany("INSERT OR REPLACE INTO prices (date, code, price) VALUES (?,?,?)", price_rows)
            total += len(price_rows)
        if fund_rows:
            conn.executemany(
                "INSERT INTO funds (code, name, kind, shares, investors, size, updated) "
                "VALUES (?,?,?,?,?,?,?) "
                "ON CONFLICT(code) DO UPDATE SET "
                "name=excluded.name, kind=excluded.kind, shares=excluded.shares, "
                "investors=excluded.investors, size=excluded.size, updated=excluded.updated",
                list(fund_rows.values())
            )
        conn.commit()
    return total


def fetch_allocation(conn: sqlite3.Connection, client: Tefas, kinds: list[str], end: dt.date) -> int:
    start = end - dt.timedelta(days=10)
    latest = {}
    for kind in kinds:
        for rec in client.allocation(kind, start, end):
            code, date = rec["code"], rec["date"]
            if code not in latest or date >= latest[code][0]:
                latest[code] = (date, json.dumps(buckets.summarize(rec["row"]), ensure_ascii=False))
    if latest:
        conn.executemany("INSERT OR REPLACE INTO allocation VALUES (?,?,?)", [(c, d, p) for c, (d, p) in latest.items()])
        conn.commit()
    return len(latest)


def prune(conn: sqlite3.Connection, cutoff: dt.date) -> int:
    cur = conn.execute("DELETE FROM prices WHERE date < ?", (cutoff.isoformat(),))
    conn.commit()
    return cur.rowcount


def refresh_store(conn: sqlite3.Connection, client: Tefas, kinds: list[str], today: dt.date, cutoff: dt.date,
                  full: bool = False, stored_ok: bool = False) -> bool:
    """Fiyat deposunu TEFAS'tan günceller.

    stored_ok: TEFAS'a ulaşılamazsa (bakım, kesinti) depo çalışma başındaki haline döndürülür ve False döner;
    site kayıtlı son fiyatlarla üretilir. Yalnızca kod değişikliği yayınlanırken kullanılır. Depo boşsa ya da
    stored_ok verilmediyse hata yükselir ve yayın durur.
    """
    last = conn.execute("SELECT MAX(date) FROM prices").fetchone()[0]
    start = cutoff if full or not last else max(dt.date.fromisoformat(last) - dt.timedelta(days=OVERLAP_DAYS), cutoff)
    backup = None
    if stored_ok and last:
        backup = sqlite3.connect(":memory:")
        conn.backup(backup)
    try:
        fetch_prices(conn, client, kinds, start, today)
        fetch_allocation(conn, client, kinds, today)
        sync_categories(conn, client, today, force=full)
        prune(conn, cutoff)
    except UNAVAILABLE as exc:
        if backup is None:
            raise
        # Fon türlerinin bir kısmı yazılmış olabilir; yarım gün yayınlanmasın.
        conn.rollback()
        backup.backup(conn)
        print(f"::warning::TEFAS'a ulaşılamadı ({exc}); site kayıtlı son fiyatlarla ({last}) üretiliyor.", flush=True)
        return False
    finally:
        if backup is not None:
            backup.close()
    return True


def _pct(new: float | None, old: float | None) -> float | None:
    return round((new / old - 1) * 100, 2) if old and new else None


def _volatility_and_drawdown(prices: list[float]) -> tuple[float | None, float | None]:
    clean = [p for p in prices if p and p > 0]
    if len(clean) < 30:
        return None, None
    rets = [clean[i] / clean[i - 1] - 1 for i in range(1, len(clean))]
    mean = sum(rets) / len(rets)
    var = sum((r - mean) ** 2 for r in rets) / (len(rets) - 1)
    vol = (var ** 0.5) * (252 ** 0.5) * 100
    peak, max_dd = clean[0], 0.0
    for p in clean:
        peak = max(peak, p)
        max_dd = min(max_dd, p / peak - 1)
    return round(vol, 2), round(max_dd * 100, 2)


def add_category_percentiles(funds: list[dict]) -> None:
    metrikler = {
        "1y": lambda f: (f["ret"] or {}).get("1y"),
        "3y": lambda f: (f["ret"] or {}).get("3y"),
        "vol": lambda f: f.get("vol"),
        "mdd": lambda f: f.get("mdd"),
    }
    kategoriler = {}
    for f in funds:
        kategoriler.setdefault(f["cat"], []).append(f)

    for grup in kategoriler.values():
        for f in grup:
            f["catN"] = len(grup)
        if len(grup) < MIN_KATEGORI_FON:
            continue
        for etiket, al in metrikler.items():
            degerler = sorted(v for v in (al(f) for f in grup) if v is not None)
            if len(degerler) < MIN_KATEGORI_FON:
                continue
            for f in grup:
                v = al(f)
                if v is not None:
                    alt = sum(1 for d in degerler if d < v)
                    f.setdefault("pct", {})[etiket] = round(alt / (len(degerler) - 1) * 100, 1)
                    if etiket == "1y":
                        f["catRank"], f["catRanked"] = len(degerler) - alt, len(degerler)


def _session_closed(day: str, symbol: str, now_utc: dt.datetime | None = None) -> bool:
    """Borsa günü bitti mi? (BIST 18:10 TR, ABD 16:15 New York). Bitmemiş gün kapanış sayılmaz."""
    now_utc = now_utc or dt.datetime.now(dt.timezone.utc)
    if symbol.endswith(".IS"):
        local = now_utc.astimezone(dt.timezone(dt.timedelta(hours=3)))
        close_at = dt.time(18, 10)
    else:
        local = now_utc.astimezone(ZoneInfo("America/New_York"))
        close_at = dt.time(16, 15)
    today = local.date().isoformat()
    return day < today or (day == today and local.time() >= close_at)


def fill_missing_closes(symbol: str, price_map: dict[str, float], calendar: list[str],
                        intraday=None, now_utc: dt.datetime | None = None) -> list[str]:
    """Yahoo son günlerden birinin günlük kapanışını boş verirse (16.11.2026 TUPRS gibi) o günün
    gün içi son fiyatı kapanış sayılır. Yalnızca bitmiş seanslar doldurulur. Doldurulan günleri döndürür.
    """
    try:
        if intraday is None:
            intraday = yf.Ticker(symbol).history(period="5d", interval="60m")
    except Exception:
        return []
    if intraday is None or getattr(intraday, "empty", True):
        return []
    last_by_day: dict[str, float] = {}
    for stamp, row in intraday.iterrows():
        try:
            value = float(row["Close"])
        except (TypeError, ValueError):
            continue
        if math.isfinite(value) and value > 0:
            last_by_day[stamp.strftime("%Y-%m-%d")] = round(value, 4)   # sıralı: günün son değeri kalır
    known = set(calendar)
    filled = []
    for day, value in sorted(last_by_day.items()):
        if day in price_map or (known and day not in known and symbol.endswith(".IS")):
            continue
        if not _session_closed(day, symbol, now_utc):
            continue
        price_map[day] = value
        filled.append(day)
    return filled


TQ_FUNDS_URL = os.environ.get("TQ_FUNDS_URL", "https://valaiso.github.io/tefas-quant/data/funds.json")


def fee_table_from_tq(rows: list) -> dict[str, dict]:
    """TEFAS Quant'ın funds.json'undan {kod: {fee, st}} (yönetim ücreti yıllık %, stopaj %)."""
    table: dict[str, dict] = {}
    for row in rows or []:
        code = str((row or {}).get("c") or "").strip().upper()
        if not code:
            continue
        fee, st = row.get("fee"), row.get("st")
        entry = {}
        if isinstance(fee, (int, float)) and math.isfinite(fee) and fee > 0:
            entry["fee"] = round(float(fee), 2)
        if isinstance(st, (int, float)) and math.isfinite(st) and st >= 0:
            entry["st"] = round(float(st), 1)
        if entry:
            table[code] = entry
    return table


def attach_fees(funds_out: list[dict], table: dict[str, dict]) -> int:
    """Fonlara yönetim ücreti, stopaj ve kendi kategorisinin ortanca ücretini ekler. Eklenen fon sayısı."""
    by_cat: dict[str, list[float]] = {}
    for fund in funds_out:
        fee = (table.get(fund.get("code")) or {}).get("fee")
        if fee:
            by_cat.setdefault(fund.get("cat") or "", []).append(fee)
    median = {cat: statistics.median(v) for cat, v in by_cat.items() if len(v) >= 5}
    added = 0
    for fund in funds_out:
        entry = table.get(fund.get("code"))
        if not entry:
            continue
        fund.update(entry)
        if "fee" in entry and fund.get("cat") in median:
            fund["feeCat"] = round(median[fund["cat"]], 2)
        added += 1
    return added


def load_fee_table(conn: sqlite3.Connection) -> tuple[dict[str, dict], str]:
    """Ücret/stopaj tablosu: TEFAS Quant'tan (haftalık FVT verisi); alınamazsa son başarılı kopya."""
    try:
        request = urllib.request.Request(TQ_FUNDS_URL, headers={"User-Agent": "analiz-build/1.0"})
        with urllib.request.urlopen(request, timeout=60) as response:
            table = fee_table_from_tq(json.loads(response.read().decode("utf-8")))
        if len(table) >= 100:
            meta_set(conn, "fee_table", json.dumps(table, separators=(",", ":")))
            return table, "TEFAS Quant"
    except Exception as error:  # noqa: BLE001 - ücret bilgisi yoksa derleme sürer
        print(f"[ücret] TEFAS Quant verisi alınamadı ({type(error).__name__})", flush=True)
    cached = meta_get(conn, "fee_table")
    return (json.loads(cached), "önceki kopya") if cached else ({}, "yok")


def extra_instruments(held: list[dict], base: dict[str, dict], skip_codes: set[str]) -> dict[str, dict]:
    """Sabit listeye hesaptaki açık ve yeni satılmış hisse/ETF kodlarını ekler (held_symbols.py çıktısı).

    TEFAS fonları (skip_codes) ve listede zaten olanlar eklenmez. TL kodlar BIST hissesi (KOD.IS),
    dolar kodlar ABD ETF'i sayılır. Böylece yeni alınan bir hisse kod değişikliği gerekmeden tanınır.
    """
    merged = dict(base)
    for row in held or []:
        code = str((row or {}).get("code") or "").strip().upper()
        if not code or code in merged or code in skip_codes:
            continue
        start = str(row.get("start") or "")[:10] or None
        if str(row.get("currency") or "").upper() == "USD":
            merged[code] = {"symbol": code, "title": code, "type": "US_ETF", "cat": "Yabancı ETF", "held": True, "start": start}
        else:
            merged[code] = {"symbol": f"{code}.IS", "title": code, "type": "HISSE", "cat": "Hisse Senedi", "held": True, "start": start}
    return merged


def _held_symbols() -> list[dict]:
    path = Path(os.environ.get("HELD_SYMBOLS_FILE", "held_symbols.json"))
    try:
        value = json.loads(path.read_text(encoding="utf-8")) if path.exists() else []
        return value if isinstance(value, list) else []
    except (OSError, ValueError):
        return []


def process_extra_assets(hist_dir: Path, calendar: list[str], index_of: dict[str, int],
                         skip_codes: set[str] | None = None) -> list[dict]:
    """Ekstra BIST/ETF enstrümanlarını yfinance ile çeker ve funds.json formatına getirir."""
    print("\n[ekstra] BIST Hisseleri ve ABD ETF'leri yfinance ile çekiliyor...", flush=True)
    extra_funds = []
    instruments = extra_instruments(_held_symbols(), EKSTRA_ENSTRUMANLAR, set(skip_codes or ()))
    held_count = sum(1 for info in instruments.values() if info.get("held"))
    if held_count:
        # Depo herkese açık: hangi kodların hesaptan geldiği yazılmaz, yalnızca sayısı.
        print(f"  [ekstra] hesaptaki {held_count} kod listeye eklendi", flush=True)

    for code, info in instruments.items():
        if info.get("held"):
            # Unvan yfinance'tan; alınamazsa kod kalır.
            try:
                name = yf.Ticker(info["symbol"]).info.get("longName")
                if name:
                    info = {**info, "title": str(name)}
            except Exception:  # noqa: BLE001
                pass
        try:
            if info.get("start"):
                # Hesaptaki hisse: yalnızca alıştan bir hafta öncesinden itibaren (ilk günün değişimi için).
                since = dt.date.fromisoformat(info["start"]) - dt.timedelta(days=7)
                hist = yf.Ticker(info["symbol"]).history(start=since.isoformat())
            else:
                hist = yf.Ticker(info["symbol"]).history(period="3y")
            if hist.empty:
                continue
            
            price_map = {}
            for day, row in hist.iterrows():
                try:
                    close = float(row["Close"])
                except (TypeError, ValueError):
                    continue
                # Seans sürerken Yahoo bugünün yarım gün fiyatını "kapanış" gibi verir; o fiyat
                # akşama kadar sabit kalıp siteyi yanıltıyordu (TUPRS 17.11 sabah 352,75). Bitmemiş
                # gün yazılmaz; gün içinde site canlı fiyatı ya da Midas taramasını kullanır.
                day_iso = day.strftime("%Y-%m-%d")
                if math.isfinite(close) and close > 0 and _session_closed(day_iso, info["symbol"]):
                    price_map[day_iso] = round(close, 4)
            filled =fill_missing_closes(info["symbol"], price_map, calendar)
            if filled:
                label = "hesaptaki bir kod" if info.get("held") else code
                print(f"  [ekstra] {label}: boş kapanış gün içi son fiyatla dolduruldu: {', '.join(filled)}", flush=True)
            matching_days = [d for d in calendar if d in price_map]
            if not matching_days:
                continue
            
            i0, i1 = index_of[matching_days[0]], index_of[matching_days[-1]]
            series = [price_map.get(d) for d in calendar[i0:i1 + 1]]
            
            # JSON olarak kaydet
            _write_json(hist_dir / f"{code}.json", {"c": code, "i": i0, "p": series})

            last_p = price_map[matching_days[-1]]
            prev_p = price_map.get(calendar[i1 - 1]) if i1 > 0 else None
            
            extra_funds.append({
                "code": code, "name": info["title"], "kind": info["type"], "cat": info["cat"],
                "catSrc": "ekstra", "price": last_p, "date": matching_days[-1],
                "chg": _pct(last_p, prev_p), "ret": {}, "vol": None, "mdd": None,
                "size": 0, "inv": 0, "alloc": {}, "i0": i0, "n": len(series)
            })
            if not info.get("held"):
                print(f"  [ekstra] {code} ({info['title']}) eklendi.", flush=True)
        except Exception as e:
            print(f"  [ekstra] {'hesaptaki bir kod' if info.get('held') else code} hatası: {type(e).__name__ if info.get('held') else e}", flush=True)
            
    return extra_funds


def build_site(conn: sqlite3.Connection, out_dir: Path, years: int) -> dict:
    data_dir, hist_dir = out_dir / "data", out_dir / "data" / "history"
    if out_dir.exists():
        shutil.rmtree(out_dir)
    hist_dir.mkdir(parents=True, exist_ok=True)

    calendar = [r[0] for r in conn.execute("SELECT DISTINCT date FROM prices ORDER BY date")]
    if not calendar:
        raise SystemExit("Veritabanında fiyat yok.")
    index_of = {day: i for i, day in enumerate(calendar)}
    last_day = calendar[-1]

    allocations = {c: json.loads(p) for c, p in conn.execute("SELECT code, json FROM allocation")}
    meta = {c: dict(zip(("name", "kind", "shares", "investors", "size", "category", "category_src"), rest))
            for c, *rest in conn.execute("SELECT code, name, kind, shares, investors, size, category, category_src FROM funds")}

    funds_out, para_piyasasi, altin_fonlari = [], [], []

    for code, info in sorted(meta.items()):
        rows = conn.execute("SELECT date, price FROM prices WHERE code = ? ORDER BY date", (code,)).fetchall()
        if not rows:
            continue
        
        dates, prices = [r[0] for r in rows], [r[1] for r in rows]
        first_idx, last_idx = index_of[dates[0]], index_of[dates[-1]]
        span = last_idx - first_idx + 1
        series = [None] * span
        for d, p in rows:
            series[index_of[d] - first_idx] = round(p, 6)

        _write_json(hist_dir / f"{code}.json", {"c": code, "i": first_idx, "p": series})

        returns = {}
        for label, days in RETURN_WINDOWS.items():
            target = (dt.date.fromisoformat(dates[-1]) - dt.timedelta(days=days)).isoformat()
            base = next((p for d, p in reversed(rows) if d <= target), None)
            returns[label] = _pct(prices[-1], base)

        cutoff = (dt.date.fromisoformat(dates[-1]) - dt.timedelta(days=365)).isoformat()
        vol, max_dd = _volatility_and_drawdown([p for d, p in rows if d >= cutoff])

        resmi = (info.get("category") or "").replace(" Şemsiye Fonu", "").strip()
        kategori = resmi or categorize(info["name"])
        if kategori == "Para Piyasası":
            para_piyasasi.append((first_idx, series))
        # Gram altın kıyası: yurt içi gram fiyatını izleyen büyük altın borsa yatırım fonları.
        if code in GOLD_BENCHMARK_FUNDS:
            altin_fonlari.append((first_idx, series))

        funds_out.append({
            "code": code, "name": info["name"], "kind": info["kind"], "cat": kategori,
            "catSrc": "tefas" if resmi else "unvan", "price": round(prices[-1], 6), "date": dates[-1],
            "chg": _pct(prices[-1], prices[-2] if len(prices) > 1 else None), "ret": returns,
            "vol": vol, "mdd": max_dd, "size": info["size"], "inv": info["investors"],
            "alloc": allocations.get(code) or {}, "i0": first_idx, "n": span
        })

    # Ekstra Hisse ve ETF'leri sürece dahil et
    funds_out.extend(process_extra_assets(hist_dir, calendar, index_of, set(meta)))
    add_category_percentiles(funds_out)
    # Yönetim ücreti ve stopaj (Fintables benzeri fon kartı için); kaynak TEFAS Quant'ın haftalık FVT verisi.
    fee_table, fee_source = load_fee_table(conn)
    print(f"[ücret] {attach_fees(funds_out, fee_table)} fona yönetim ücreti ve stopaj eklendi (kaynak: {fee_source})", flush=True)

    _write_json(data_dir / "funds.json", funds_out)
    # Açılışta yüklenen hafif liste; tam liste yalnızca Fonlar sayfası açılınca okunur.
    _write_json(data_dir / "funds-lite.json", lite_funds(funds_out))
    _write_json(data_dir / "calendar.json", calendar)

    # Benchmarks
    bench = benchmarks.collect(dt.date.fromisoformat(calendar[0]), dt.date.fromisoformat(last_day), calendar,
                               money_market=para_piyasasi, gold_funds=altin_fonlari or None)
    _write_json(data_dir / "benchmarks.json", bench)

    info = {
        "built": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "lastDataDate": last_day, "firstDataDate": calendar[0], "days": len(calendar),
        "fundCount": len(funds_out), "years": years, "benchmarks": list(bench), "buckets": buckets.BUCKET_ORDER
    }
    _write_json(data_dir / "meta.json", info, indent=1)

    shutil.copy2(ROOT / "index.html", out_dir / "index.html")
    shutil.copytree(ROOT / "assets", out_dir / "assets")
    shutil.copy2(ROOT / "iconV1.png", out_dir / "iconV1.png")
    shutil.copy2(ROOT / "sw.js", out_dir / "sw.js")
    shutil.copy2(ROOT / "public" / "site.webmanifest", out_dir / "site.webmanifest")
    (out_dir / ".nojekyll").write_text("", encoding="utf-8")
    _version_assets(out_dir)

    return info


def _version_assets(out_dir: Path) -> None:
    """Önbellek kırıcı (TEFAS Quant ile aynı yöntem).

    GitHub Pages dosyaları ~10 dk önbellekte tutar; yeni panel.js eski tiles.js ile
    karışınca modül hatası olur ve site eski haliyle kalır. JS/CSS içerik özetli
    klasöre (v/<özet>/assets) kopyalanır, index.html oraya yönlendirilir. ES modül
    içe aktarmaları göreli olduğu için tüm alt modüller aynı sürümden gelir.
    Veri, logolar ve görseller kök yollarında kalır.
    """
    import hashlib

    assets = out_dir / "assets"
    digest = hashlib.sha1()
    for f in sorted(assets.rglob("*")):
        if f.is_file() and f.suffix in (".js", ".css"):
            digest.update(f.relative_to(assets).as_posix().encode())
            digest.update(f.read_bytes())
    version = digest.hexdigest()[:10]
    target = out_dir / "v" / version / "assets"
    shutil.copytree(assets, target, ignore=shutil.ignore_patterns("logos"))
    index = out_dir / "index.html"
    html = index.read_text(encoding="utf-8")
    for attr, path in (("href", "assets/css/style.css"), ("href", "assets/css/goal.css"),
                       ("href", "assets/css/rapor.css"),
                       ("href", "assets/css/themes.css"), ("href", "assets/css/atlas.css"),
                       ("src", "assets/js/app.js")):
        old = f'{attr}="{path}"'
        if old not in html:
            raise RuntimeError(f"index.html içinde bulunamadı: {old}")
        html = html.replace(old, f'{attr}="v/{version}/{path}"')
    index.write_text(html, encoding="utf-8")
    print(f"[sürüm] varlıklar v/{version}/ altında", flush=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="TEFAS verisini güncelle ve siteyi üret")
    parser.add_argument("--years", type=int, default=int(os.environ.get("TEFAS_YEARS", 3)))
    parser.add_argument("--kinds", default=os.environ.get("TEFAS_KINDS", "YAT,EMK,BYF"))
    parser.add_argument("--db", default=str(ROOT / "data" / "tefas.sqlite"))
    parser.add_argument("--out", default=str(ROOT / "dist"))
    parser.add_argument("--delay", type=float, default=float(os.environ.get("TEFAS_DELAY", 3.0)))
    parser.add_argument("--days", type=int, default=None)
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--skip-fetch", action="store_true")
    parser.add_argument("--stored-ok", action="store_true",
                        help="TEFAS'a ulaşılamazsa siteyi kayıtlı son fiyatlarla üret (kod değişikliği yayını)")
    args = parser.parse_args()

    started = time.time()
    kinds = [k.strip().upper() for k in args.kinds.split(",") if k.strip()]
    today = dt.date.today()
    cutoff = today - dt.timedelta(days=(args.days or args.years * 365) + RETENTION_BUFFER_DAYS)

    conn = open_db(Path(args.db))

    if not args.skip_fetch:
        refresh_store(conn, Tefas(delay=args.delay), kinds, today, cutoff, full=args.full, stored_ok=args.stored_ok)

    info = build_site(conn, Path(args.out), args.years)
    conn.commit()
    conn.close()
    print(f"Bitti: {info['fundCount']} varlık işlendi ({time.time() - started:.0f}s).", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
