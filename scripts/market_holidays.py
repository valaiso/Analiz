"""Türkiye piyasasının (BIST/TEFAS) kapalı olduğu resmî tatiller.

Liste tek yerdedir: assets/js/holidays.js. Site de bildirim de onu kullanır; yeni yılların bayramları
yalnızca oraya eklenir.

Komut satırı (bildirim bekçisi): python scripts/market_holidays.py 2027-01-01
  resmî tatilse adını yazar ve 0 ile, değilse 1 ile çıkar.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / "assets" / "js" / "holidays.js"


def load_holidays(source: Path = SOURCE) -> dict[str, str]:
    """{'01-01' ya da '2027-03-09': tatilin adı}"""
    found = dict(re.findall(r"'((?:\d{4}-)?\d{2}-\d{2})':\s*'([^']+)'", source.read_text(encoding="utf-8")))
    if not found:
        raise ValueError(f"{source.name} içinde tatil bulunamadı")
    return found


def holiday_name(day: str) -> str | None:
    """'YYYY-MM-DD' resmî tatilse adı, değilse None (hafta sonuna bakmaz)."""
    holidays = load_holidays()
    return holidays.get(day) or holidays.get(day[5:])


if __name__ == "__main__":
    name = holiday_name(sys.argv[1])
    if name:
        print(name)
    sys.exit(0 if name else 1)
