"""TEFAS bakımdayken yayın: kod değişikliği kayıtlı fiyatlarla çıkar, fiyat turu durur."""
import datetime as dt
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import tefas  # noqa: E402
import update  # noqa: E402

TODAY = dt.date(2026, 12, 14)
CUTOFF = dt.date(2023, 12, 1)


class FakeTefas:
    """Yatırım fonlarını verir, emeklilik fonlarına gelince bakıma girer."""

    def __init__(self, broken=True):
        self.broken = broken

    def prices(self, kind, start, end):
        if self.broken and kind == "EMK":
            raise tefas.TefasError("bakım")
        yield {"date": "2026-12-14", "code": f"{kind}1", "price": 2.0, "name": kind,
               "shares": 1, "investors": 1, "size": 1}

    def allocation(self, kind, start, end):
        return []

    def fund_types(self, kind):
        return []

    def codes_for_type(self, kind, code, end):
        return set()


class TefasKesintisi(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "tefas.sqlite"
        self.conn = update.open_db(self.path)
        self.addCleanup(self.conn.close)

    def add_stored_price(self):
        self.conn.execute("INSERT INTO prices (date, code, price) VALUES ('2026-12-11', 'YAT1', 1.5)")
        self.conn.commit()

    def rows(self):
        return self.conn.execute("SELECT date, code, price FROM prices ORDER BY date, code").fetchall()

    def refresh(self, client, **options):
        with mock.patch("builtins.print"):
            return update.refresh_store(self.conn, client, ["YAT", "EMK"], TODAY, CUTOFF, **options)

    def test_kod_yayininda_depo_eski_haline_doner(self):
        self.add_stored_price()
        self.assertFalse(self.refresh(FakeTefas(), stored_ok=True))
        # Yatırım fonlarının yeni günü yazılmıştı; yarım gün kalmamalı.
        self.assertEqual(self.rows(), [("2026-12-11", "YAT1", 1.5)])
        self.conn.execute("INSERT INTO prices (date, code, price) VALUES ('2026-12-14', 'YAT1', 2.0)")
        self.conn.commit()

    def test_fiyat_turu_hata_verir(self):
        self.add_stored_price()
        with self.assertRaises(tefas.TefasError):
            self.refresh(FakeTefas())

    def test_depo_bossa_hata_verir(self):
        with self.assertRaises(tefas.TefasError):
            self.refresh(FakeTefas(), stored_ok=True)

    def test_tefas_acikken_yeni_fiyat_yazilir(self):
        self.add_stored_price()
        self.assertTrue(self.refresh(FakeTefas(broken=False), stored_ok=True))
        self.assertEqual([row[:2] for row in self.rows()],
                         [("2026-12-11", "YAT1"), ("2026-12-14", "EMK1"), ("2026-12-14", "YAT1")])

    def test_bakim_sayfasi_anlasilir_hata_olur(self):
        page = mock.MagicMock()
        page.__enter__.return_value = page
        page.read.return_value = "<html>planlı çalışma</html>".encode("utf-16")
        page.headers = {}
        with mock.patch("urllib.request.urlopen", return_value=page), self.assertRaises(tefas.TefasError):
            tefas._post(tefas.INFO_URL, {})


if __name__ == "__main__":
    unittest.main()
