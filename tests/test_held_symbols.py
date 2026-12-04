"""Hesaptaki hisselerin veri derlemesine otomatik eklenmesi (ISCTR, Aralık 2026).

Çalıştırma: python -m unittest discover -s tests -p "test_*.py"
"""
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts"))
import held_symbols  # noqa: E402


class HeldSymbolsTest(unittest.TestCase):
    def test_reads_open_positions_without_crypto_or_zero_units(self):
        states = [{"state_json": {"midasPositionsCloud": {
            "positions": [
                {"code": "ISCTR", "units": 3321, "currency": "TRY"},
                {"code": "spy", "units": 0.0089, "currency": "USD"},
                {"code": "ZBJ", "units": 37402, "currency": "TRY"},
                {"code": "BIMAS", "units": 0, "currency": "TRY"},
                {"code": "kötü kod!", "units": 5},
            ],
            "cryptoPositions": [{"code": "ETH", "units": 1}],
        }}}, {"state_json": None}]
        self.assertEqual(held_symbols.held_from_states(states), [
            {"code": "ISCTR", "currency": "TRY"},
            {"code": "SPY", "currency": "USD"},
            {"code": "ZBJ", "currency": "TRY"},
        ])


class ExtraInstrumentsTest(unittest.TestCase):
    def test_adds_new_stock_skips_funds_and_existing(self):
        try:
            import update  # noqa: PLC0415 - yfinance yoksa bu test atlanır
        except ImportError as error:
            self.skipTest(f"update.py içe aktarılamadı: {error}")
        base = {"SPY": {"symbol": "SPY", "title": "SPDR", "type": "US_ETF", "cat": "Yabancı ETF"}}
        held = [{"code": "ISCTR", "currency": "TRY"}, {"code": "ZBJ", "currency": "TRY"},
                {"code": "SPY", "currency": "USD"}, {"code": "VOO", "currency": "USD"}]
        merged = update.extra_instruments(held, base, {"ZBJ", "THF"})
        self.assertEqual(merged["ISCTR"]["symbol"], "ISCTR.IS")
        self.assertEqual(merged["ISCTR"]["type"], "HISSE")
        self.assertEqual(merged["VOO"]["type"], "US_ETF")
        self.assertNotIn("ZBJ", merged)               # TEFAS fonu: borsadan çekilmez
        self.assertEqual(merged["SPY"]["title"], "SPDR")  # sabit listedeki değişmez
        self.assertNotIn("held", merged["SPY"])


if __name__ == "__main__":
    unittest.main()
