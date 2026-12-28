"""Hesaptaki açık ve son iki ayda satılmış hisse/ETF kodlarını okur ve held_symbols.json'a yazar.

Veri derlemesi (update.py) kodda elle yazılmış hisse listesine ek olarak bu kodların
fiyat geçmişini de çeker; böylece yeni alınan bir hisse (ör. ISCTR) kendiliğinden tanınır.

Tamamen satılan varlığın fiyatı da SOLD_DAYS gün daha yayımlanır: satış gününün kazancı önceki kapanışla,
aylık raporun katkıları günlük fiyatlarla hesaplanır. Liste yalnızca eldekilerden kurulunca, satıştan sonraki
ilk derleme fiyatı siliyor ve o satış günlük kazançtan düşüyordu (Aralık 2026).

Güvenlik: Supabase anahtarı yalnızca bu küçük adıma verilir (derleme adımı görmez).
Depo herkese açık olduğu için Actions çıktısına kod ya da tutar yazılmaz; yalnızca sayı.
Hata olursa boş liste yazılır, derleme durmaz.

Fiyat geçmişi yalnızca alış tarihinden itibaren tutulur (depolama küçük kalsın): alış tarihi Midas
okumasının hesaba kaydettiği fiyat havuzundan (marketAssets[].startDate), yoksa taramalar arası işlem
kaydındaki ilk alıştan (scanRebuild.trades), o da yoksa takip başlangıcından.

Ortam: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Çıktı: held_symbols.json
  [{"code": "ISCTR", "currency": "TRY", "start": "2026-12-02"}, {"code": "SPY", "currency": "USD", "start": null}]
"""
from __future__ import annotations

import datetime as dt
import json
import os
import pathlib
import re
import sys
import urllib.parse
import urllib.request

OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "held_symbols.json")
CODE = re.compile(r"^[A-Z0-9]{2,10}$")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


# Aylık rapor bir önceki ayı gösterir: ayın 1'inde satılan, ertesi ayın sonuna kadar gerekir (en çok 61 gün).
SOLD_DAYS = 62
# Satılan kriptonun hesaptaki kopyasında türü yazmaz; dolar kodu aynı adlı ABD hissesiyle karışmasın (ETH = Ethan Allen).
CRYPTO = {"BTC", "ETH", "SOL", "XRP", "BNB", "ADA", "AVAX", "DOGE", "DOT", "LTC", "LINK", "TRX", "SHIB", "ATOM", "UNI",
          "XLM", "NEAR", "ARB", "OP", "SUI", "TON", "PEPE", "USDT", "USDC"}


def _sold_recently(state: dict, today: dt.date) -> dict[str, dict]:
    """Son SOLD_DAYS günde satışı olan kodlar: {kod: {"currency", "first"}}; first kayıttaki ilk alış günü."""
    crypto = CRYPTO | {str((p or {}).get("code") or "").strip().upper()
                       for p in (state.get("midasPositionsCloud") or {}).get("cryptoPositions") or []}
    since = (today - dt.timedelta(days=SOLD_DAYS)).isoformat()
    sold: dict[str, dict] = {}
    first: dict[str, str] = {}
    for trade in state.get("midasTxCloud") or []:
        code = str((trade or {}).get("code") or "").strip().upper()
        date = str((trade or {}).get("date") or "")[:10]
        if not CODE.match(code) or not DATE.match(date) or code in crypto:
            continue
        if trade.get("type") == "AL":
            first[code] = min(date, first.get(code) or date)
        elif date >= since:
            sold[code] = {"currency": "USD" if str(trade.get("currency") or "").upper() == "USD" else "TRY"}
    return {code: {**row, "first": first.get(code)} for code, row in sold.items()}


def held_from_states(states: list[dict], today: dt.date | None = None) -> list[dict]:
    """Bütün hesapların Midas pozisyonlarından ve son satışlarından tekil (kod, para birimi) listesi; kripto hariç."""
    today = today or dt.datetime.now(dt.timezone(dt.timedelta(hours=3))).date()
    found: dict[str, dict] = {}
    for row in states or []:
        state = (row or {}).get("state_json") or {}
        cloud = state.get("midasPositionsCloud") or {}
        starts = {str(a.get("code") or "").strip().upper(): str(a.get("startDate") or "")[:10]
                  for a in state.get("marketAssets") or [] if isinstance(a, dict)}
        # Taramalar arasındaki işlemlerden her kodun ilk alışı (yeni alınmış hisse için).
        for trade in ((state.get("scanRebuild") or {}).get("trades") or []):
            code = str((trade or {}).get("code") or "").strip().upper()
            date = str((trade or {}).get("date") or "")[:10]
            if trade.get("type") == "AL" and DATE.match(date) and DATE.match(starts.get(code) or "") is None:
                first = starts.get(f"~{code}")
                starts[f"~{code}"] = date if not first or date < first else first
        fallback = str((state.get("settings") or {}).get("trackingStart") or "")[:10]
        rows = []
        for position in cloud.get("positions") or []:
            code = str(position.get("code") or "").strip().upper()
            if not CODE.match(code) or not float(position.get("units") or 0) > 0:
                continue
            currency = "USD" if str(position.get("currency") or "").upper() == "USD" else "TRY"
            start = next((d for d in (starts.get(code), starts.get(f"~{code}"), fallback) if DATE.match(d or "")), None)
            rows.append((code, currency, start))
        held = {code for code, _, _ in rows}
        for code, info in _sold_recently(state, today).items():
            if code not in held:
                # İlk alıştan itibaren; takip başlangıcından önceki fiyat gösterilmediği için ondan geriye gidilmez.
                known = [d for d in (info["first"], starts.get(code), starts.get(f"~{code}")) if DATE.match(d or "")]
                rows.append((code, info["currency"], max(min(known, default=""), fallback) or None))
        for code, currency, start in rows:
            previous = found.get(code)
            # Birden çok hesapta aynı kod: en erken alış tarihi geçerli.
            if previous is None or (start and (previous["start"] is None or start < previous["start"])):
                found[code] = {"code": code, "currency": currency, "start": start}
    return [found[code] for code in sorted(found)]


def main() -> int:
    held: list[dict] = []
    base = os.environ.get("SUPABASE_URL", "").rstrip("/")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    if base and key:
        try:
            query = urllib.parse.urlencode({"select": "state_json"})
            request = urllib.request.Request(f"{base}/rest/v1/portfolio_state?{query}",
                                             headers={"apikey": key, "Authorization": f"Bearer {key}"})
            with urllib.request.urlopen(request, timeout=30) as response:
                held = held_from_states(json.loads(response.read().decode("utf-8")))
        except Exception as error:  # noqa: BLE001 - derleme hiçbir koşulda bu yüzden durmamalı
            print(f"Hesaptaki semboller okunamadı ({type(error).__name__}); yalnızca sabit liste kullanılacak")
    else:
        print("Supabase bilgisi yok; yalnızca sabit liste kullanılacak")
    OUT.write_text(json.dumps(held), encoding="utf-8")
    print(f"Hesaptaki {len(held)} hisse/ETF kodu veri derlemesine aktarıldı")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
