"""Günlük bildirimdeki toplam, paneldeki toplamla aynı olmalı: pozisyonlar + nakit (TL + dolar) + tahvil.

Tutarlar örnektir. Çalıştırma: python -m unittest discover -s tests -p "test_*.py"
"""
import pathlib
import sys
import types
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts"))
# Bildirim gönderen kütüphane testte gerekmez (CI'da kurulu değil).
if "pywebpush" not in sys.modules:
    stub = types.ModuleType("pywebpush")
    stub.WebPushException = Exception
    stub.webpush = lambda **_: None
    sys.modules["pywebpush"] = stub
import daily_push  # noqa: E402

TL_BOND = {"currency": "TRY", "buy": "2030-03-02", "end": "2031-12-29", "firstCoupon": "2030-07-02",
           "paid": 2100, "afterFirst": 2000}


class BondBookValue(unittest.TestCase):
    def test_constant_between_payments(self):
        value = daily_push.bond_book_value
        self.assertIsNone(value(TL_BOND, "2030-03-01"))
        self.assertEqual(value(TL_BOND, "2030-03-02"), 2100)
        self.assertEqual(value(TL_BOND, "2030-07-01"), 2100)
        self.assertEqual(value(TL_BOND, "2030-07-02"), 2000)
        self.assertEqual(value(TL_BOND, "2031-06-30"), 2000)
        self.assertEqual(value(TL_BOND, "2031-12-29"), 0)

    def test_zero_coupon_keeps_paid_until_maturity(self):
        bond = {**TL_BOND, "firstCoupon": None}
        self.assertEqual(daily_push.bond_book_value(bond, "2031-12-28"), 2100)
        self.assertEqual(daily_push.bond_book_value(bond, "2031-12-29"), 0)


class BondsNow(unittest.TestCase):
    def test_currencies_and_lazy_eur_rate(self):
        calls = []
        state = {"pushTotals": {"bonds": [
            TL_BOND,
            {**TL_BOND, "currency": "USD", "paid": 100, "afterFirst": 98},
            {**TL_BOND, "currency": "EUR", "paid": 50, "afterFirst": 49},
        ]}}
        total, missing = daily_push.bonds_now(state, "2030-08-01", {
            "TRY": 1.0, "USD": 40.0, "EUR": lambda: calls.append(1) or 45.0})
        self.assertAlmostEqual(total, 2000 + 98 * 40 + 49 * 45)
        self.assertEqual(missing, [])
        self.assertEqual(len(calls), 1)

    def test_missing_rate_is_reported(self):
        state = {"pushTotals": {"bonds": [{**TL_BOND, "currency": "EUR"}]}}
        total, missing = daily_push.bonds_now(state, "2030-08-01", {"TRY": 1.0, "USD": 40.0, "EUR": lambda: None})
        self.assertEqual(total, 0)
        self.assertEqual(missing, ["EUR/TRY"])

    def test_no_bonds(self):
        self.assertEqual(daily_push.bonds_now({}, "2030-08-01", {"TRY": 1.0}), (0.0, []))


class CashNow(unittest.TestCase):
    cloud = {"stockCapturedAt": "2030-08-01T09:00:00.000Z"}

    def test_lira_plus_dollar_at_todays_rate(self):
        state = {"midasScanCash": {"key": "eski", "cash": 999},
                 "pushTotals": {"scanKey": "2030-08-01T09:00:00.000Z|50000", "cashTRY": 1000, "cashUSD": 200}}
        self.assertAlmostEqual(daily_push.cash_now(state, self.cloud, 40.0), 1000 + 200 * 40)

    def test_other_scan_falls_back_to_scan_cash(self):
        state = {"midasScanCash": {"key": "x", "cash": 1500},
                 "pushTotals": {"scanKey": "2030-07-01T09:00:00.000Z|48000", "cashTRY": 1000, "cashUSD": 200}}
        self.assertEqual(daily_push.cash_now(state, self.cloud, 40.0), 1500)
        self.assertEqual(daily_push.cash_now({}, self.cloud, 40.0), 0)


if __name__ == "__main__":
    unittest.main()
