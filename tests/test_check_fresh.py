"""Sabah yoklaması: site güncel görünse de fiyatı sonradan açıklanan fonlar akşama kadar dünkü fiyatta kalmasın."""
import contextlib
import datetime as dt
import io
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import check_fresh  # noqa: E402
import tefas  # noqa: E402

TODAY, YESTERDAY = "2026-12-22", "2026-12-21"


def fund(code, date, kind="YAT"):
    return {"code": code, "kind": kind, "date": date}


class LateFunds(unittest.TestCase):
    def decide(self, time, site_funds, announced, last=TODAY, force=False):
        """(derle mi, gerekçe): saat, sitedeki fonlar ve TEFAS'ın o an verdiği kodlar için."""
        now = dt.datetime.fromisoformat(f"{TODAY}T{time}:00").replace(tzinfo=check_fresh.TR)
        clock = type("Clock", (dt.datetime,), {"now": classmethod(lambda cls, tz=None: now)})

        class Client:
            def __init__(self, **_):
                pass

            def prices(self, kind, start, end):
                if isinstance(announced, Exception):
                    raise announced
                return iter([{"code": c, "date": TODAY} for c in announced.get(kind, [])])

        funds = mock.Mock(side_effect=site_funds) if isinstance(site_funds, Exception) else mock.Mock(return_value=site_funds)
        result = mock.Mock(return_value=0)
        argv = ["check_fresh.py", "--site-url", "https://ornek"] + (["--force-refresh"] if force else [])
        with mock.patch.multiple(check_fresh, Tefas=Client, published_last_date=lambda _: last, published_funds=funds, emit=result), \
                mock.patch.object(check_fresh.dt, "datetime", clock), mock.patch.object(sys, "argv", argv), \
                contextlib.redirect_stdout(io.StringIO()):
            check_fresh.main()
        return result.call_args.args

    many = [fund(f"F{i}", YESTERDAY) for i in range(12)] + [fund("OK", TODAY)]

    def test_many_late_funds_rebuild_in_the_morning(self):
        run, reason = self.decide("09:25", self.many, {"YAT": [f"F{i}" for i in range(12)] + ["OK"]})
        self.assertTrue(run)
        self.assertIn("12 fonun", reason)

    def test_few_late_funds_wait_for_the_last_rounds(self):
        announced = {"YAT": ["F0", "OK"], "EMK": ["F1"]}
        self.assertFalse(self.decide("09:25", self.many, announced)[0])
        self.assertTrue(self.decide("11:45", self.many, announced)[0])

    def test_unannounced_funds_do_not_rebuild(self):
        self.assertFalse(self.decide("11:45", self.many, {"YAT": ["OK", "YENI"]})[0])
        self.assertFalse(self.decide("11:45", [fund("OK", TODAY)], {"YAT": ["OK"]})[0])

    def test_stocks_are_not_counted(self):
        stocks = [fund("GARAN", YESTERDAY, "HISSE"), fund("SPY", YESTERDAY, "US_ETF")]
        self.assertFalse(self.decide("11:45", stocks, {"YAT": ["GARAN", "SPY"]})[0])

    def test_outage_does_not_fail_an_already_fresh_site(self):
        self.assertFalse(self.decide("11:45", self.many, tefas.TefasError("bakım"))[0])
        self.assertFalse(self.decide("11:45", OSError("ağ yok"), {"YAT": ["F0"]})[0])

    def test_stale_site_still_rebuilds_or_fails_loudly(self):
        self.assertTrue(self.decide("09:05", self.many, {"YAT": ["OK"]}, last=YESTERDAY)[0])
        self.assertFalse(self.decide("09:05", self.many, {}, last=YESTERDAY)[0])
        with self.assertRaises(tefas.TefasError):
            self.decide("09:05", self.many, tefas.TefasError("bakım"), last=YESTERDAY)


if __name__ == "__main__":
    unittest.main()
