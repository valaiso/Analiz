"""Hesaptaki hisselerin veri derlemesine otomatik eklenmesi (ISCTR, Aralık 2026) ve fon ücretleri.

Çalıştırma: python -m unittest discover -s tests -p "test_*.py"
"""
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts"))
import held_symbols  # noqa: E402

try:
    import update  # noqa: E402 - yfinance yoksa update testleri atlanır
except ImportError as error:  # pragma: no cover
    update = None
    UPDATE_ERROR = str(error)


def state(positions, assets=None, trades=None, start="2026-11-03"):
    return {"state_json": {
        "midasPositionsCloud": {"positions": positions, "cryptoPositions": [{"code": "ETH", "units": 1}]},
        "marketAssets": assets or [], "scanRebuild": {"trades": trades or []},
        "settings": {"trackingStart": start},
    }}


class HeldSymbolsTest(unittest.TestCase):
    def test_reads_open_positions_without_crypto_or_zero_units(self):
        rows = held_symbols.held_from_states([state([
            {"code": "ISCTR", "units": 3321, "currency": "TRY"},
            {"code": "spy", "units": 0.0089, "currency": "USD"},
            {"code": "BIMAS", "units": 0, "currency": "TRY"},
            {"code": "kötü kod!", "units": 5},
        ]), {"state_json": None}])
        self.assertEqual([(r["code"], r["currency"]) for r in rows], [("ISCTR", "TRY"), ("SPY", "USD")])

    def test_purchase_date_priority(self):
        positions = [{"code": "ISCTR", "units": 3321, "currency": "TRY"},
                     {"code": "TUPRS", "units": 60, "currency": "TRY"},
                     {"code": "GARAN", "units": 10, "currency": "TRY"}]
        rows = {r["code"]: r["start"] for r in held_symbols.held_from_states([state(
            positions,
            assets=[{"code": "TUPRS", "startDate": "2026-11-12"}],
            trades=[{"code": "ISCTR", "type": "AL", "date": "2026-12-03"},
                    {"code": "ISCTR", "type": "AL", "date": "2026-12-02"},
                    {"code": "ISCTR", "type": "SAT", "date": "2026-11-20"},
                    {"code": "TUPRS", "type": "AL", "date": "2026-12-01"}],
        )])}
        self.assertEqual(rows["TUPRS"], "2026-11-12")  # fiyat havuzundaki alış tarihi önce gelir
        self.assertEqual(rows["ISCTR"], "2026-12-02")  # sonra işlem kaydındaki ilk alış
        self.assertEqual(rows["GARAN"], "2026-11-03")  # en son takip başlangıcı


@unittest.skipIf(update is None, "update.py içe aktarılamadı")
class UpdateTest(unittest.TestCase):
    def test_adds_new_stock_with_start_skips_funds_and_existing(self):
        base = {"SPY": {"symbol": "SPY", "title": "SPDR", "type": "US_ETF", "cat": "Yabancı ETF"}}
        held = [{"code": "ISCTR", "currency": "TRY", "start": "2026-12-02"}, {"code": "ZBJ", "currency": "TRY"},
                {"code": "SPY", "currency": "USD"}, {"code": "VOO", "currency": "USD", "start": None}]
        merged = update.extra_instruments(held, base, {"ZBJ", "THF"})
        self.assertEqual(merged["ISCTR"]["symbol"], "ISCTR.IS")
        self.assertEqual(merged["ISCTR"]["start"], "2026-12-02")
        self.assertEqual(merged["VOO"]["type"], "US_ETF")
        self.assertIsNone(merged["VOO"]["start"])
        self.assertNotIn("ZBJ", merged)
        self.assertNotIn("held", merged["SPY"])

    def test_fee_table_and_category_median(self):
        table = update.fee_table_from_tq([
            {"c": "ZBJ", "fee": 0.49, "st": 17.5}, {"c": "AIS", "fee": 0.39, "st": 17.5},
            {"c": "XX1", "fee": None, "st": 0}, {"c": "BAD", "fee": -1}, {"c": ""},
        ])
        self.assertEqual(table["ZBJ"], {"fee": 0.49, "st": 17.5})
        self.assertEqual(table["XX1"], {"st": 0.0})
        self.assertNotIn("BAD", table)
        funds = [{"code": c, "cat": "Para Piyasası"} for c in ("A", "B", "C", "D", "E")] + [{"code": "Z", "cat": "Hisse"}]
        fees = {"A": {"fee": 1.0}, "B": {"fee": 2.0}, "C": {"fee": 3.0}, "D": {"fee": 4.0}, "E": {"fee": 5.0, "st": 17.5},
                "Z": {"fee": 9.0}}
        self.assertEqual(update.attach_fees(funds, fees), 6)
        self.assertEqual(funds[4], {"code": "E", "cat": "Para Piyasası", "fee": 5.0, "st": 17.5, "feeCat": 3.0})
        self.assertNotIn("feeCat", funds[5])  # 5'ten az fonlu kategoride ortanca yok


if __name__ == "__main__":
    unittest.main()
