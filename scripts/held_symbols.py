"""Hesaptaki açık hisse/ETF kodlarını okur ve held_symbols.json'a yazar.

Veri derlemesi (update.py) kodda elle yazılmış hisse listesine ek olarak bu kodların
fiyat geçmişini de çeker; böylece yeni alınan bir hisse (ör. ISCTR) kendiliğinden tanınır.

Güvenlik: Supabase anahtarı yalnızca bu küçük adıma verilir (derleme adımı görmez).
Depo herkese açık olduğu için Actions çıktısına kod ya da tutar yazılmaz; yalnızca sayı.
Hata olursa boş liste yazılır, derleme durmaz.

Ortam: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Çıktı: held_symbols.json
  [{"code": "ISCTR", "currency": "TRY"}, {"code": "SPY", "currency": "USD"}]
"""
from __future__ import annotations

import json
import os
import pathlib
import re
import sys
import urllib.parse
import urllib.request

OUT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "held_symbols.json")
CODE = re.compile(r"^[A-Z0-9]{2,10}$")


def held_from_states(states: list[dict]) -> list[dict]:
    """Bütün hesapların Midas pozisyonlarından tekil (kod, para birimi) listesi; kripto hariç."""
    found: dict[str, str] = {}
    for row in states or []:
        cloud = ((row or {}).get("state_json") or {}).get("midasPositionsCloud") or {}
        for position in cloud.get("positions") or []:
            code = str(position.get("code") or "").strip().upper()
            if not CODE.match(code) or not float(position.get("units") or 0) > 0:
                continue
            currency = "USD" if str(position.get("currency") or "").upper() == "USD" else "TRY"
            found.setdefault(code, currency)
    return [{"code": code, "currency": currency} for code, currency in sorted(found.items())]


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
