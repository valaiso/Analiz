"""Sitenin açılışta yüklediği hafif fon listesi.

Tam liste (funds.json) getiri, risk, varlık dağılımı ve kategori sıralarını da taşır (~1,3 MB); bunlar yalnızca
Fonlar sayfası ve fon kartı açılınca gerekir. Panel, arama ve işlemler için bu alanlar yeterlidir; yönetim ücreti
ve stopaj (fee, feeCat, st) paneldeki fon kutucuklarında gösterildiği için hafif listede de kalır.
"""
from __future__ import annotations

LITE_KEYS = ("code", "name", "kind", "cat", "catSrc", "price", "date", "chg", "i0", "n", "fee", "feeCat", "st")


def lite_funds(funds: list[dict]) -> list[dict]:
    """Her fonun hafif kaydı; BIST hisse payı (stopaj kuralı için) `eq` alanında."""
    out = []
    for fund in funds:
        row = {key: fund[key] for key in LITE_KEYS if fund.get(key) is not None}
        equity = (fund.get("alloc") or {}).get("Hisse Senedi")
        if equity:
            row["eq"] = equity
        out.append(row)
    return out
