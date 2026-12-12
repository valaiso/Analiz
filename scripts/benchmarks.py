"""Kiyaslama (benchmark) serileri: BIST 100, S&P 500, USD/TRY, gram altin, TUFE, TLREF, mevduat.

Kaynaklar:
  * Borsa Istanbul           -> BIST 100 Getiri endeksi (XU100_CFNNTLTL, temettu dahil), TLREF (anahtar gerekmez)
  * Yahoo Finance chart API  -> ^SP500TR (temettu dahil), USDTRY=X, GC=F; yedek olarak XU100.IS ve ^GSPC
  * TCMB EVDS                -> TUFE, TL mevduat faizi (yalnizca EVDS_API_KEY tanimliysa)

Elle TUFE kontrolu: EVDS_API_KEY tanimliyken `python scripts/benchmarks.py`
son TUFE aylarini ve yayim gunlerini yazar.

Gram altin TL, ons altin (USD) ve USD/TRY'den turetilir:
    gram_altin = ons_usd / 31.1034768 * usdtry
"""
from __future__ import annotations

import datetime as dt
import gzip
import json
import math
import os
import time
import urllib.error
import urllib.parse
import urllib.request

YAHOO_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{symbol}"
# Borsa İstanbul'un kendi sitesindeki endeks ve TLREF geçmişi (sitedeki grafiklerin kullandığı JSON).
BIST_INDEX_URL = "https://borsaistanbul.com/graphic.php?veriTuru=endeks-graphic&indexCode={code}"
BIST_TOTAL_RETURN = "XU100_CFNNTLTL"           # BIST 100 Getiri: temettüler endekse yeniden yatırılmış
TLREF_URL = "https://borsaistanbul.com/bist-tlrefk.php?op=fetchTlrefkData&dataType=tlref-history&day={days}"
# TL mevduat, 3 aya kadar vadeli: yeni açılan/yenilenen hesapların haftalık ağırlıklı ortalama faizi (brüt, %).
DEPOSIT_SERIES = "TP.TRY.MT02"
# 6 aya kadar vadeli TL mevduatta stopaj (Cumhurbaşkanı kararları): 1 Şubat 2025'ten %15, 9 Temmuz 2025'ten %17,5.
# Seri 1 Şubat 2025'ten başlar; öncesinin oranları burada tutulmuyor.
DEPOSIT_TAX = (("2025-02-01", 0.15), ("2025-07-09", 0.175))
# 3 aylık mevduatın faizi vade sonunda anaparaya eklenir; her gece eklenmiş gibi işletmek yıllık getiriyi
# 2-3 puan yüksek gösterir.
DEPOSIT_TERM_DAYS = 91
# Vergi beyanı özeti için (kıyas çizgisi değil, sitede gizli seriler):
# Yİ-ÜFE genel endeksi (2003=100): yurt dışı hisse/ETF satışında maliyet endekslemesi (GVK 81).
YIUFE_SERIES = "TP.TUFE1YI.T1"
# TCMB döviz alış kuru (USD): yurt dışı menkul kıymetin alış ve satış bedeli bu kurla TL'ye çevrilir.
TCMB_USD_SERIES = "TP.DK.USD.A.YTL"
EVDS3_URL = "https://evds3.tcmb.gov.tr/igmevdsms-dis/series={series}&startDate={start}&endDate={end}&type=json"
# EVDS 3 yıllık günlük istekte yalnızca son ~1000 günü verdi, eskiler uyarısız eksikti; uzun aralık parça parça istenir.
EVDS_MAX_DAYS = 900
# TÜİK Ocak 2026 verisiyle TÜFE'yi 2025=100 bazına taşıdı ve TP.FG.J0 arşive alındı (son ay
# Ocak 2026). TCMB 2003=100 genel endeksi TP.GENENDEKS.T1 olarak sürdürüyor: geçmişi TP.FG.J0 ile
# birebir aynı, zincirleme gerekmez. O alınamazsa eski seri 2025=100 serisiyle zincirlenir.
TUFE_SERIES = "TP.GENENDEKS.T1"               # TÜFE genel endeks 2003=100; güncel
TUFE_OLD_SERIES = "TP.FG.J0"                  # TÜFE 2003=100; Ocak 2026'da arşivlendi
TUFE_NEW_SERIES = "TP.TUKFIY2025.GENEL"       # TÜFE 2025=100; güncel
TROY_OUNCE_GRAMS = 31.1034768

_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)


def _get_json(url: str, headers: dict | None = None, timeout: int = 45) -> dict:
    hdr = {"User-Agent": _UA, "Accept": "application/json, */*", "Accept-Encoding": "gzip"}
    if headers:
        hdr.update(headers)
    req = urllib.request.Request(url, headers=hdr)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        if resp.headers.get("Content-Encoding") == "gzip":
            raw = gzip.decompress(raw)
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            # Yanıt içeriğini veya istekteki API anahtarını loglama.
            host = urllib.parse.urlparse(url).netloc
            content_type = resp.headers.get("Content-Type", "bilinmiyor")
            raise ValueError(
                f"{host} JSON olmayan yanıt verdi (HTTP {resp.status}, "
                f"Content-Type: {content_type}, {len(raw)} bayt)"
            ) from exc


def yahoo_series(symbol: str, start: dt.date, end: dt.date) -> dict[str, float]:
    """Yahoo Finance'ten gunluk kapanis serisi ({'YYYY-MM-DD': deger})."""
    params = urllib.parse.urlencode({
        "period1": int(dt.datetime.combine(start, dt.time.min).timestamp()),
        "period2": int(dt.datetime.combine(end + dt.timedelta(days=1), dt.time.min).timestamp()),
        "interval": "1d",
        "events": "history",
    })
    data = _get_json(f"{YAHOO_URL.format(symbol=symbol)}?{params}")
    result = (data.get("chart") or {}).get("result") or []
    if not result:
        return {}
    node = result[0]
    stamps = node.get("timestamp") or []
    quote = (node.get("indicators") or {}).get("quote") or [{}]
    closes = quote[0].get("close") or []
    out: dict[str, float] = {}
    for ts, close in zip(stamps, closes):
        if close is None:
            continue
        try:
            close = float(close)
        except (TypeError, ValueError):
            continue
        if not math.isfinite(close) or close <= 0:
            continue
        # Yahoo zaman damgasi borsanin yerel gunudur; UTC gunu yeterince dogru.
        day = dt.datetime.utcfromtimestamp(ts).date().isoformat()
        out[day] = close
    return out


def bist_index_series(code: str, start: dt.date, end: dt.date) -> dict[str, float]:
    """Borsa İstanbul endeksinin günlük kapanışları ({'YYYY-MM-DD': değer})."""
    data = _get_json(BIST_INDEX_URL.format(code=urllib.parse.quote(code)),
                     headers={"Referer": "https://borsaistanbul.com/"})
    out: dict[str, float] = {}
    first, last = start.isoformat(), end.isoformat()
    for row in (data.get("data") or []) if isinstance(data, dict) else []:
        day = str((row or {}).get("hisTs") or "")[:10]
        value = _parse_evds_number((row or {}).get("clval"))
        if value is not None and first <= day <= last:
            out[day] = value
    return out


def tlref_rates(start: dt.date, end: dt.date) -> dict[str, float]:
    """Günlük TLREF oranları (yıllık %, {'YYYY-MM-DD': oran})."""
    days = max(30, (dt.date.today() - start).days + 10)
    data = _get_json(TLREF_URL.format(days=days), headers={"Referer": "https://borsaistanbul.com/endeksler/tlref"})
    out: dict[str, float] = {}
    first, last = start.isoformat(), end.isoformat()
    for row in (data.get("data") or []) if isinstance(data, dict) else []:
        row = row or {}
        if row.get("indSname") not in (None, "TLREF"):
            continue
        day = str(row.get("date") or "")[:10]
        rate = _parse_evds_number(row.get("clval"))
        if rate is not None and first <= day <= last:
            out[day] = rate
    return out


def accrual_index(rates: dict[str, float], start: dt.date, end: dt.date, tax=lambda day: 0.0,
                  term_days: int = 1) -> dict[str, float]:
    """Faiz oranlarından (yıllık %, basit) birikim endeksi; ilk oranın günü 100.

    Her takvim gecesi o gün bilinen son oranla 1/365 gün işler (hafta sonu ve tatilde son iş gününün oranı).
    tax(gün): o günün faizinden kesilen stopaj oranı (0,175 = %17,5).
    term_days: faizin kaç günde bir anaparaya eklendiği (gecelik faizde 1). Vade içindeki günlere eşit dağıtılır,
    böylece seri vadenin hangi gün başladığına bağlı olmaz.
    """
    known = sorted(day for day in rates if day <= end.isoformat())
    out: dict[str, float] = {}
    level = 100.0
    cursor = 0
    rate = None
    day = start
    while day <= end:
        iso = day.isoformat()
        while cursor < len(known) and known[cursor] <= iso:
            rate = rates[known[cursor]]
            cursor += 1
        if rate is not None:
            out[iso] = level
            level *= (1 + rate / 100 * (1 - tax(iso)) * term_days / 365) ** (1 / term_days)
        day += dt.timedelta(days=1)
    return out


def deposit_tax(day: str) -> float:
    rate = 0.0
    for since, value in DEPOSIT_TAX:
        if day >= since:
            rate = value
    return rate


def _forward_fill(series: dict[str, float], days: list[str]) -> dict[str, float]:
    """Her güne, o gün itibarıyla bilinen en son gözlemi taşır."""
    out: dict[str, float] = {}
    observation_days = sorted(day for day in series if days and day <= days[-1])
    cursor = 0
    last: float | None = None
    for day in days:
        while cursor < len(observation_days) and observation_days[cursor] <= day:
            last = series[observation_days[cursor]]
            cursor += 1
        if last is not None:
            out[day] = last
    return out

def _parse_evds_date(raw_date: object) -> dt.date | None:
    """EVDS tarihini ayın ilk günü olarak döndürür (YYYY-MM, DD-MM-YYYY vb.)."""
    if not raw_date:
        return None
    parts = str(raw_date).strip().replace(".", "-").replace("/", "-").split("-")
    try:
        if len(parts) == 3 and len(parts[0]) == 4:
            year, month = int(parts[0]), int(parts[1])
        elif len(parts) == 3 and len(parts[2]) == 4:
            month, year = int(parts[1]), int(parts[2])
        elif len(parts) == 3:
            _, month, year = map(int, parts)
        elif len(parts) == 2 and len(parts[0]) == 4:
            year, month = int(parts[0]), int(parts[1])
        elif len(parts) == 2:
            month, year = int(parts[0]), int(parts[1])
        else:
            return None
        return dt.date(year, month, 1)
    except (ValueError, IndexError):
        return None


def _release_day(reference_month: dt.date) -> dt.date:
    """TÜFE ayın 3'ünde, hafta sonuna gelirse sonraki iş gününde yayımlanır."""
    if reference_month.month == 12:
        year, month = reference_month.year + 1, 1
    else:
        year, month = reference_month.year, reference_month.month + 1
    day = dt.date(year, month, 3)
    while day.weekday() >= 5:
        day += dt.timedelta(days=1)
    return day


def _parse_evds_number(raw: object) -> float | None:
    """EVDS değeri: "4481.04", "4,481.04" (binlik virgül) ya da "4481,04" (ondalık virgül)."""
    text = str(raw).strip()
    if "," in text and "." in text:
        text = text.replace(",", "")
    else:
        text = text.replace(",", ".")
    try:
        value = float(text)
    except ValueError:
        return None
    return value if math.isfinite(value) and value > 0 else None


def _parse_tufe_items(data: object, series_code: str) -> dict[dt.date, float]:
    """EVDS yanıtındaki aylık gözlemler: {ayın ilk günü: değer}."""
    items = data.get("items", []) if isinstance(data, dict) else []
    column = series_code.lower().replace(".", "_")
    values: dict[dt.date, float] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        normalized = {str(k).strip().lower().replace(".", "_"): v for k, v in item.items()}
        period = _parse_evds_date(normalized.get("tarih"))
        raw_value = normalized.get(column)
        if period is None or raw_value in (None, "", "null"):
            continue
        value = _parse_evds_number(raw_value)
        if value is not None:
            values[period] = value
    return values


def _fetch_tufe_series(series_code: str, start: dt.date, end: dt.date,
                       attempts: int = 3) -> tuple[dict[dt.date, float], list[str]]:
    """Bir TÜFE serisini EVDS3'ten alır. Geçici hatada (429, 5xx, zaman aşımı) yeniden dener.

    Dönen hata metinleri API anahtarını içermez; CI kaydına yazılabilir.
    """
    url = EVDS3_URL.format(series=series_code, start=start.replace(day=1).strftime("%d-%m-%Y"),
                           end=end.strftime("%d-%m-%Y"))
    host = urllib.parse.urlparse(url).netloc
    problem = "bilinmeyen hata"
    for attempt in range(attempts):
        if attempt:
            time.sleep(4 * attempt)
        try:
            data = _get_json(url, headers={"key": os.environ.get("EVDS_API_KEY", "").strip()})
        except urllib.error.HTTPError as exc:
            problem = f"HTTP {exc.code}"
            if exc.code == 429 or exc.code >= 500:
                continue
            break
        except Exception as exc:  # noqa: BLE001  (zaman aşımı, bağlantı, JSON olmayan yanıt)
            problem = str(exc) or type(exc).__name__
            continue
        values = _parse_tufe_items(data, series_code)
        if values:
            return values, []
        problem = "JSON yanıtında seri gözlemi yok"
        break
    return {}, [f"{host}/{series_code}: {problem}"]


def _parse_evds_day(raw_date: object) -> dt.date | None:
    """Haftalık EVDS tarihi (DD-MM-YYYY ya da YYYY-MM-DD) → gün."""
    parts = str(raw_date or "").strip().replace(".", "-").replace("/", "-").split("-")
    try:
        if len(parts) == 3 and len(parts[0]) == 4:
            return dt.date(int(parts[0]), int(parts[1]), int(parts[2]))
        if len(parts) == 3 and len(parts[2]) == 4:
            return dt.date(int(parts[2]), int(parts[1]), int(parts[0]))
    except ValueError:
        return None
    return None


def deposit_rates(start: dt.date, end: dt.date) -> dict[str, float]:
    """TL mevduat faizi (3 aya kadar vadeli, haftalık, brüt yıllık %) {'YYYY-MM-DD': oran}; anahtar yoksa boş."""
    return evds_daily(DEPOSIT_SERIES, start, end, "Mevduat faizi")


def tcmb_usd_rates(start: dt.date, end: dt.date) -> dict[str, float]:
    """TCMB USD döviz alış kuru {'YYYY-MM-DD': kur}; anahtar yoksa boş."""
    return evds_daily(TCMB_USD_SERIES, start, end, "TCMB dolar kuru")


def yiufe_monthly(start: dt.date, end: dt.date) -> dict[str, float]:
    """Yİ-ÜFE aylık endeksi {'YYYY-MM': değer}; anahtar yoksa boş."""
    if not os.environ.get("EVDS_API_KEY", "").strip():
        print("  Yİ-ÜFE atlandi: EVDS_API_KEY tanimli degil", flush=True)
        return {}
    values, errors = _fetch_tufe_series(YIUFE_SERIES, start, end)
    for error in errors:
        print(f"  Yİ-ÜFE alinamadi: {error}", flush=True)
    return {day.strftime("%Y-%m"): round(value, 4) for day, value in sorted(values.items())}


def evds_daily(series: str, start: dt.date, end: dt.date, label: str) -> dict[str, float]:
    """Günlük ya da haftalık EVDS serisi {'YYYY-MM-DD': değer}; anahtar yoksa ya da alınamazsa boş."""
    key = os.environ.get("EVDS_API_KEY", "").strip()
    if not key:
        print(f"  {label} atlandi: EVDS_API_KEY tanimli degil", flush=True)
        return {}
    items: list = []
    since = start
    while since <= end:
        until = min(end, since + dt.timedelta(days=EVDS_MAX_DAYS - 1))
        url = EVDS3_URL.format(series=series, start=since.strftime("%d-%m-%Y"), end=until.strftime("%d-%m-%Y"))
        try:
            data = _get_json(url, headers={"key": key})
        except Exception as exc:  # noqa: BLE001  (hata metni anahtarı içermez)
            # Bir parça eksikse seri hiç kullanılmaz: aradaki boşluk eski oranla doldurulmuş gibi görünürdü.
            print(f"  {label} cekilemedi: {type(exc).__name__}", flush=True)
            return {}
        items.extend((data.get("items") or []) if isinstance(data, dict) else [])
        since = until + dt.timedelta(days=1)
    column = series.lower().replace(".", "_")
    out: dict[str, float] = {}
    for item in items:
        if not isinstance(item, dict):
            continue
        normalized = {str(k).strip().lower().replace(".", "_"): v for k, v in item.items()}
        day = _parse_evds_day(normalized.get("tarih"))
        raw = normalized.get(column)
        value = _parse_evds_number(raw) if raw not in (None, "", "null") else None
        if day and value is not None:
            out[day.isoformat()] = value
    return out


def _chain(base: dict[dt.date, float], extra: dict[dt.date, float]) -> tuple[dict[dt.date, float], dt.date | None]:
    """`base`'i `extra`'nın sonraki aylarıyla uzatır. `extra` son ortak ayda `base`'in düzeyine
    ölçeklenir, böylece aylık değişimler korunur. Ortak ay yoksa `base` olduğu gibi döner."""
    common = sorted(set(base) & set(extra))
    if not common:
        return dict(base), None
    anchor = common[-1]
    factor = base[anchor] / extra[anchor]
    merged = dict(base)
    merged.update({month: value * factor for month, value in extra.items() if month > anchor})
    return merged, anchor


def _latest_released_month(today: dt.date) -> dt.date:
    """`today` itibarıyla açıklanmış olması gereken son TÜFE ayı (ör. 2 Aralık -> Ekim, 3 Aralık -> Kasım)."""
    month = dt.date(today.year, today.month, 1)
    while True:
        month = (month - dt.timedelta(days=1)).replace(day=1)
        if _release_day(month) <= today:
            return month


def tufe_series(start: dt.date, end: dt.date) -> dict[str, float]:
    """Aylık TÜFE'yi (2003=100) yayımlandığı tarihten itibaren kullanılabilir kılar."""
    key = os.environ.get("EVDS_API_KEY", "").strip()
    if not key:
        print("  TUFE atlandi: EVDS_API_KEY bu CMD penceresinde tanimli degil", flush=True)
        return {}

    fetch_start = start - dt.timedelta(days=70)
    monthly, errors = _fetch_tufe_series(TUFE_SERIES, fetch_start, end)
    source = TUFE_SERIES
    if not monthly:
        old_values, old_errors = _fetch_tufe_series(TUFE_OLD_SERIES, fetch_start, end)
        new_values, new_errors = _fetch_tufe_series(TUFE_NEW_SERIES, fetch_start, end)
        errors += old_errors + new_errors
        if old_values and new_values:
            monthly, anchor = _chain(old_values, new_values)
            source = (f"{TUFE_OLD_SERIES} + {TUFE_NEW_SERIES} ({anchor:%Y-%m} gözleminde zincirlendi)"
                      if anchor else f"{TUFE_OLD_SERIES} (yeni seriyle ortak ay yok)")
        else:
            monthly = old_values or new_values
            source = TUFE_OLD_SERIES if old_values else TUFE_NEW_SERIES
    for error in errors:
        print(f"  TUFE uyarisi: {error}", flush=True)
    if not monthly:
        print("  TUFE cekilemedi", flush=True)
        return {}

    # Yayım günü kayabildiği ve EVDS veriyi gün içinde yüklediği için 2 gün pay bırakılır.
    expected = _latest_released_month(end - dt.timedelta(days=2))
    last = max(monthly)
    if last < expected:
        # GitHub Actions bu satırı çalışma özetinde uyarı olarak gösterir.
        print(f"::warning title=TUFE guncel degil::Son TUFE ayi {last:%Y-%m}, beklenen {expected:%Y-%m} "
              f"(kaynak {source}). " + " | ".join(errors), flush=True)

    # TÜFE referans ayın başında henüz bilinmez. Ayın 3'ünde, hafta sonuysa
    # takip eden ilk iş gününde yayımlanmış kabul edilir (TÜİK takvim kuralı).
    published = {_release_day(period).isoformat(): value for period, value in monthly.items()}
    print(f"  TUFE: {len(published)} aylik gozlem, son ay {last:%Y-%m}, kaynak {source}", flush=True)
    return published


def money_market_index(days: list[str], funds: list[tuple[int, list]], max_daily: float = 0.05) -> dict[str, float]:
    """Para piyasası fonlarının eşit ağırlıklı günlük getiri endeksi (başlangıç 100).

    Her gün, o gün ve önceki gün fiyatı olan PPF'lerin günlük getirilerinin
    ortalaması alınır ve zincirlenir. %5'ten büyük günlük sıçramalar (hatalı
    veri, bölünme) ortalamaya katılmaz.
    """
    out: dict[str, float] = {}
    level = 100.0
    for k in range(len(days)):
        returns = []
        for start, series in funds:
            i = k - start
            if i < 1 or i >= len(series):
                continue
            prev, cur = series[i - 1], series[i]
            if prev and cur and prev > 0:
                r = cur / prev - 1
                if abs(r) <= max_daily:
                    returns.append(r)
        if returns:
            level *= 1 + sum(returns) / len(returns)
        if returns or out:
            out[days[k]] = level
    return out


def collect(start: dt.date, end: dt.date, days: list[str], money_market: list[tuple[int, list]] | None = None,
            gold_funds: list[tuple[int, list]] | None = None) -> dict:
    """Tum kiyaslama serilerini toplayip takvim gunlerine hizalar.

    `days` portfoy takviminin gunleridir (TEFAS'in veri urettigi gunler).
    Her seri bu gunlere ileri-doldurma ile hizalanir, boylece on uc
    tarafinda hizalama yapmak gerekmez.
    """
    series: dict[str, dict] = {}

    def add(key: str, label: str, unit: str, raw: dict[str, float], hidden: bool = False) -> None:
        if not raw:
            print(f"  {label}: veri yok, atlandi", flush=True)
            return
        aligned = _forward_fill(raw, days)
        if not aligned:
            return
        series[key] = {
            "label": label,
            "unit": unit,
            "values": [round(aligned.get(d), 6) if aligned.get(d) is not None else None
                       for d in days],
        }
        if hidden:
            series[key]["hidden"] = True       # kıyaslamada çizilmez; vergi hesabı için
        print(f"  {label}: {len(raw)} ham nokta -> {len(aligned)} hizali gun", flush=True)

    # BIST 100: temettüler dahil getiri endeksi (portföyün getirisi de temettü dahil ölçülür).
    # Borsa İstanbul'dan alınamazsa Yahoo'daki fiyat endeksi kullanılır ve etiketi öyle yazılır.
    bist_label = "BIST 100 Getiri (temettü dahil)"
    try:
        bist = bist_index_series(BIST_TOTAL_RETURN, start, end)
    except Exception as exc:                                    # noqa: BLE001
        print(f"  BIST 100 Getiri cekilemedi: {exc}", flush=True)
        bist = {}
    if len(bist) < 5:
        bist_label = "BIST 100 (fiyat endeksi)"
        try:
            bist = yahoo_series("XU100.IS", start, end)
        except Exception as exc:                                # noqa: BLE001
            print(f"  BIST 100 cekilemedi: {exc}", flush=True)
            bist = {}
    try:
        usdtry = yahoo_series("USDTRY=X", start, end)
    except Exception as exc:                                    # noqa: BLE001
        print(f"  USD/TRY cekilemedi: {exc}", flush=True)
        usdtry = {}
    try:
        gold_usd = yahoo_series("GC=F", start, end)
    except Exception as exc:                                    # noqa: BLE001
        print(f"  Ons altin cekilemedi: {exc}", flush=True)
        gold_usd = {}

    # EUR/TRY: Euro cinsi eurobondların TL değeri için.
    try:
        eurtry = yahoo_series("EURTRY=X", start, end)
    except Exception as exc:                                    # noqa: BLE001
        print(f"  EUR/TRY cekilemedi: {exc}", flush=True)
        eurtry = {}

    add("BIST100", bist_label, "puan", bist)
    add("USDTRY", "Dolar/TL", "TL", usdtry)
    if eurtry:
        add("EURTRY", "Euro/TL", "TL", eurtry)

    # Gram altın: Türkiye'deki gerçek gram fiyatını takip eden altın borsa yatırım fonlarının
    # (TEFAS) eşit ağırlıklı getirisi. Vadeli ons × kur formülü yurt içi fiyattan sapıyordu
    # (ör. son 1 yılda %21,5'e karşı altın BYF'lerinde %14–15). Fon yoksa formüle dönülür.
    if gold_funds:
        add("GRAMALTIN", "Gram Altın (altın BYF'leri)", "endeks", money_market_index(days, gold_funds, max_daily=0.15))
    elif gold_usd and usdtry:
        usd_ff = _forward_fill(usdtry, sorted(set(usdtry) | set(gold_usd)))
        gram = {
            day: value / TROY_OUNCE_GRAMS * usd_ff[day]
            for day, value in gold_usd.items()
            if day in usd_ff
        }
        add("GRAMALTIN", "Gram Altın (ons × kur)", "TL", gram)

    add("TUFE", "TUFE (Enflasyon)", "endeks", tufe_series(start, end))

    # Vergi beyanı özeti için gizli seriler: TCMB dolar alış kuru (günlük) ve Yİ-ÜFE (aylık).
    add("USDTRY_TCMB", "TCMB dolar alış kuru", "TL", tcmb_usd_rates(start, end), hidden=True)
    yiufe = yiufe_monthly(dt.date(2015, 1, 1), end)
    if yiufe:
        series["YIUFE"] = {"label": "Yİ-ÜFE (2003=100)", "unit": "endeks", "hidden": True, "monthly": yiufe}
        print(f"  Yİ-ÜFE: {len(yiufe)} ay", flush=True)

    # S&P 500, Türk yatırımcının gördüğü haliyle TL'ye çevrilir; temettüler dahil (toplam getiri) endeksi.
    spx_label = "S&P 500 Toplam Getiri (TL)"
    try:
        spx = yahoo_series("^SP500TR", start, end)
    except Exception as exc:                                    # noqa: BLE001
        print(f"  S&P 500 Toplam Getiri cekilemedi: {exc}", flush=True)
        spx = {}
    if len(spx) < 5:
        spx_label = "S&P 500 (TL, fiyat endeksi)"
        try:
            spx = yahoo_series("^GSPC", start, end)
        except Exception as exc:                                # noqa: BLE001
            print(f"  S&P 500 cekilemedi: {exc}", flush=True)
            spx = {}
    if spx and usdtry:
        usd_ff = _forward_fill(usdtry, sorted(set(usdtry) | set(spx)))
        add("SP500TL", spx_label, "puan",
            {day: value * usd_ff[day] for day, value in spx.items() if day in usd_ff})

    # TLREF: gecelik referans faiz (brüt) her gece işletilerek birikim endeksi olur.
    try:
        tlref = tlref_rates(start - dt.timedelta(days=10), end)
    except Exception as exc:                                    # noqa: BLE001
        print(f"  TLREF cekilemedi: {exc}", flush=True)
        tlref = {}
    if tlref:
        add("TLREF", "TLREF (brüt)", "endeks", accrual_index(tlref, start, end))

    # Mevduat: 3 aya kadar vadeli TL mevduat faizi; stopaj düşülür, faiz 3 ayda bir anaparaya eklenir.
    deposit_start = max(start, dt.date.fromisoformat(DEPOSIT_TAX[0][0]))
    deposits = deposit_rates(deposit_start - dt.timedelta(days=14), end)
    if deposits:
        add("MEVDUAT", "Mevduat (3 ay, stopaj sonrası)", "endeks",
            accrual_index(deposits, deposit_start, end, deposit_tax, DEPOSIT_TERM_DAYS))

    if money_market:
        add("PARAPIYASASI", "PPF Ortalaması", "endeks", money_market_index(days, money_market))
    return series


if __name__ == "__main__":
    today = dt.date.today()
    for day, value in sorted(tufe_series(today - dt.timedelta(days=430), today).items())[-6:]:
        print(f"  {day}  {value:,.2f}")
