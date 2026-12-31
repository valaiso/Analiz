"""Günlük bildirimdeki toplam, paneldeki toplamla aynı olmalı: pozisyonlar + nakit (TL + dolar) + tahvil.

Ayrıca: resmî tatilde bildirim gitmez, fiyatı bugüne ait olmayan varlığın değişimi sayılmaz, kaydedilen günlük
değer son taramanın nakdiyle yazılır. Tutarlar örnektir. Çalıştırma: python -m unittest discover -s tests -p "test_*.py"
"""
import contextlib
import datetime as dt
import io
import os
import pathlib
import sys
import tempfile
import types
import unittest
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts"))
# Bildirim gönderen kütüphane testte gerekmez (CI'da kurulu değil).
if "pywebpush" not in sys.modules:
    stub = types.ModuleType("pywebpush")
    stub.WebPushException = Exception
    stub.webpush = lambda **_: None
    sys.modules["pywebpush"] = stub
import daily_push  # noqa: E402
import market_holidays  # noqa: E402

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

    def test_cash_must_come_from_the_current_scan(self):
        current = daily_push.cash_is_current
        key = "2030-08-01T09:00:00.000Z|50000"
        self.assertTrue(current({"pushTotals": {"scanKey": key}}, self.cloud))
        self.assertTrue(current({"midasScanCash": {"key": key}}, self.cloud))
        self.assertFalse(current({"midasScanCash": {"key": "2030-07-01T09:00:00.000Z|48000"}}, self.cloud))
        self.assertFalse(current({}, self.cloud))
        self.assertTrue(current({}, {"stockCapturedAt": None}))


class Holidays(unittest.TestCase):
    def test_reads_the_list_the_site_uses(self):
        name = market_holidays.holiday_name
        self.assertEqual(name("2027-01-01"), "Yılbaşı")
        self.assertEqual(name("2031-10-29"), "Cumhuriyet Bayramı")
        self.assertEqual(name("2027-03-09"), "Ramazan Bayramı")
        self.assertIsNone(name("2027-01-04"))
        self.assertIsNone(name("2026-12-25"))
        self.assertGreaterEqual(len(market_holidays.load_holidays()), 25)


class QuoteDate(unittest.TestCase):
    """25 Aralık 2026 Cuma: ABD borsası kapalı, Türkiye açık."""
    now = dt.datetime(2026, 12, 25, 15, 0, tzinfo=dt.timezone.utc)

    def check(self, day, hour, zone):
        stamp = dt.datetime(2026, 12, day, hour, 0, tzinfo=dt.timezone.utc).timestamp()
        return daily_push.quote_is_from_today({"regularMarketTime": stamp, "exchangeTimezoneName": zone}, self.now)

    def test_previous_session_is_not_today(self):
        self.assertFalse(self.check(24, 18, "America/New_York"))
        self.assertTrue(self.check(25, 14, "Europe/Istanbul"))
        self.assertTrue(daily_push.quote_is_from_today({}, self.now))


class PortfolioChange(unittest.TestCase):
    cloud = {"positions": [{"code": "FON", "units": 1000, "price": 10.0}]}

    def change(self, date):
        funds = {"FON": {"kind": "YAT", "price": 10.0, "chg": 1.0, "date": date}}
        with mock.patch.object(daily_push, "yahoo_quote", return_value=(40.0, 40.0)):
            now, prev, *_ = daily_push.portfolio_change(self.cloud, funds, "2030-08-02")
        return now, now - prev

    def test_fund_change_counts_only_on_its_own_day(self):
        now, change = self.change("2030-08-02")
        self.assertAlmostEqual(change, 10000 - 10000 / 1.01)
        self.assertEqual(self.change("2030-08-01"), (now, 0.0))


class TradedToday(unittest.TestCase):
    """Bugün satılanın kazancı bildirimde de sayılır (sitedeki applyDailyMarketTransactions ile aynı)."""
    quotes = {"USDTRY=X": (40.0, 39.0), "HISSE.IS": (101.0, 100.0), "ETF": (52.0, 50.0)}

    def trade(self, code, kind, units, price, date="2030-08-02", currency="TRY", fee=0):
        return {"code": code, "type": kind, "units": units, "price": price, "date": date, "currency": currency, "fee": fee}

    def run_trades(self, trades, positions=(), funds=None, today="2030-08-02"):
        with mock.patch.object(daily_push, "yahoo_quote", self.quotes.get):
            return daily_push.traded_today({"midasTxCloud": trades}, {"positions": list(positions)}, funds or {}, today)

    def test_sold_stock_keeps_its_gain(self):
        gain, base, missing = self.run_trades([self.trade("HISSE", "SAT", 30, 106, fee=5)])
        self.assertAlmostEqual(gain, 30 * 6 - 5)
        self.assertAlmostEqual(base, 3000)
        self.assertEqual(missing, [])

    def test_bought_today_counts_from_the_purchase_price(self):
        # Eldeki 10 adet önceki kapanıştan (100) sayılmıştı; 104'ten alındığı için 40 fazla görünüyordu.
        gain, base, _ = self.run_trades([self.trade("HISSE", "AL", 10, 104)],
                                        [{"code": "HISSE", "units": 10, "currency": "TRY"}])
        self.assertAlmostEqual(gain, -40)
        self.assertAlmostEqual(base, -1000)

    def test_dollar_sale_includes_the_exchange_rate(self):
        gain, base, _ = self.run_trades([self.trade("ETF", "SAT", 2, 51, currency="USD")])
        self.assertAlmostEqual(gain, 2 * (51 * 40 - 50 * 39))
        self.assertAlmostEqual(base, 2 * 50 * 39)

    def test_fund_sale_uses_the_previous_fund_price(self):
        funds = {"FON": {"kind": "YAT", "price": 10.1, "chg": 1.0, "date": "2030-08-02"}}
        gain, _, _ = self.run_trades([self.trade("FON", "SAT", 100, 10.1)], funds=funds)
        self.assertAlmostEqual(gain, 100 * 0.1)

    def test_window_and_unknown_prices(self):
        old = self.trade("HISSE", "SAT", 30, 106, date="2030-08-01")
        self.assertEqual(self.run_trades([old]), (0.0, 0.0, []))
        # Pazartesi: hafta sonu verilen emir de bugünün sayılır, cumanınki sayılmaz.
        weekend = [self.trade("HISSE", "SAT", 10, 106, date="2030-08-03"), self.trade("HISSE", "SAT", 10, 106)]
        self.assertAlmostEqual(self.run_trades(weekend, today="2030-08-05")[0], 60)
        self.assertEqual(self.run_trades([self.trade("YOK", "SAT", 1, 5)]), (0.0, 0.0, ["YOK"]))
        # Tasfiyedeki fon ve kripto hesaba katılmaz.
        self.assertEqual(self.run_trades([self.trade("THF", "SAT", 1, 5), self.trade("BTC", "SAT", 1, 5, currency="USD")]),
                         (0.0, 0.0, []))


class Main(unittest.TestCase):
    """main() uçtan uca: ağ, bildirim ve veritabanı yerine geçenlerle."""
    scan = "2030-08-01T09:00:00.000Z"

    def run_main(self, day, state, force="false"):
        sent, saved = [], []
        clock = type("Clock", (dt.datetime,), {
            "now": classmethod(lambda cls, tz=None: cls.fromisoformat(f"{day}T18:00:00").replace(tzinfo=tz))})
        fake_dt = types.SimpleNamespace(datetime=clock, date=dt.date, timezone=dt.timezone, timedelta=dt.timedelta, time=dt.time)
        tables = {"push_subscriptions": [{"user_id": "deneme", "endpoint": "e", "subscription": {}}],
                  "portfolio_state": [{"user_id": "deneme", "state_json": state}]}
        quotes = {"USDTRY=X": (40.0, 40.0), "HISSE.IS": (100.0, 98.0)}
        here = os.getcwd()
        with tempfile.TemporaryDirectory() as folder, contextlib.redirect_stdout(io.StringIO()) as out, \
                mock.patch.dict(os.environ, {"FORCE_SEND": force, "VAPID_PRIVATE_KEY": "yok"}), \
                mock.patch.multiple(
                    daily_push, dt=fake_dt, wait_until_send_time=lambda: None, yahoo_quote=quotes.get,
                    supabase_get=lambda table, _: tables[table], webpush=lambda **kw: sent.append(kw["data"]),
                    save_daily_value=lambda user, date, value: saved.append((date, value)) or True,
                    requests=types.SimpleNamespace(get=lambda *a, **k: types.SimpleNamespace(json=lambda: []))):
            os.chdir(folder)
            try:
                code = daily_push.main()
            finally:
                os.chdir(here)
        self.assertEqual(code, 0)
        return sent, saved, out.getvalue()

    def state(self, **extra):
        return {"midasPositionsCloud": {"stockCapturedAt": self.scan,
                                        "positions": [{"code": "HISSE", "units": 400, "price": 100.0}]}, **extra}

    def test_public_holiday_sends_and_saves_nothing(self):
        state = self.state(pushTotals={"scanKey": f"{self.scan}|50000", "cashTRY": 10000})
        sent, saved, out = self.run_main("2027-01-01", state)
        self.assertEqual((sent, saved), ([], []))
        self.assertIn("Yılbaşı", out)
        sent, saved, _ = self.run_main("2027-01-04", state)
        self.assertEqual(len(sent), 1)

    def test_saved_value_uses_the_cash_of_the_current_scan(self):
        # Eski taramada 50.000 nakit vardı; 40.000'i hisseye gitti, yeni taramada 10.000 kaldı.
        old = {"key": "2030-07-01T09:00:00.000Z|50000", "cash": 50000}
        state = self.state(midasScanCash=old, pushTotals={"scanKey": f"{self.scan}|50000", "cashTRY": 10000})
        sent, saved, _ = self.run_main("2030-08-02", state)
        self.assertEqual(saved, [("2030-08-02", 50000.0)])
        self.assertIn("50.000", sent[0])

    def test_notification_counts_the_stock_sold_today(self):
        # Eldeki 400 × 2 = 800; bugün 107'den satılan 100 adet (önceki kapanış 98) 900 daha kazandırdı.
        sold = {"code": "HISSE", "type": "SAT", "units": 100, "price": 107.0, "date": "2030-08-02", "currency": "TRY"}
        state = self.state(midasTxCloud=[sold], pushTotals={"scanKey": f"{self.scan}|50000", "cashTRY": 10700})
        sent, saved, out = self.run_main("2030-08-02", state)
        self.assertIn("1.700", sent[0])
        self.assertIn("3,47", sent[0])  # 1.700 / (500 × 98)
        self.assertEqual(saved, [("2030-08-02", 50700.0)])
        self.assertNotIn("1.700", out)

    def test_value_is_not_saved_with_the_cash_of_an_old_scan(self):
        old = {"key": "2030-07-01T09:00:00.000Z|50000", "cash": 50000}
        sent, saved, out = self.run_main("2030-08-02", self.state(midasScanCash=old))
        self.assertEqual(saved, [])
        self.assertEqual(len(sent), 1)
        self.assertIn("nakit son taramadan değil", out)


if __name__ == "__main__":
    unittest.main()
