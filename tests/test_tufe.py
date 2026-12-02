"""TÜFE serisi: güncel 2003=100 serisi, arşivlenen seriyle 2025=100 zinciri, yeniden deneme ve
güncellik uyarısı. EVDS'ye bağlanmaz; değerler EVDS'de görülen gerçek gözlemlerdir.

Çalıştırma: python -m unittest discover -s tests -p "test_*.py"
"""
import contextlib
import datetime as dt
import io
import os
import pathlib
import sys
import unittest
import urllib.error
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts"))
import benchmarks  # noqa: E402

# TP.GENENDEKS.T1 (2003=100, güncel) ve aynı aylarda TP.TUKFIY2025.GENEL (2025=100).
GENEL_2003 = {
    "2025-8": "3261.72", "2025-9": "3367.22", "2025-10": "3453.09", "2025-11": "3482.96",
    "2025-12": "3513.87", "2026-1": "3683.83", "2026-2": "3793.05", "2026-3": "3866.74",
    "2026-4": "4028.47", "2026-5": "4097.55", "2026-6": "4137.93", "2026-7": "4211.58",
    "2026-8": "4289.23", "2026-9": "4368.35", "2026-10": "4481.04",
}
GENEL_2025 = {
    "2025-8": "102.47", "2025-9": "105.78", "2025-10": "108.48", "2025-11": "109.42",
    "2025-12": "110.39", "2026-1": "115.73", "2026-2": "119.16", "2026-3": "121.47",
    "2026-4": "126.55", "2026-5": "128.72", "2026-6": "129.99", "2026-7": "132.31",
    "2026-8": "134.75", "2026-9": "137.23", "2026-10": "140.77",
}
# Arşivlenen TP.FG.J0: Ocak 2026'da biter.
ARSIV_2003 = {m: v for m, v in GENEL_2003.items() if dt.date(*map(int, m.split("-")), 1) <= dt.date(2026, 1, 1)}


def payload(series_code, rows):
    column = series_code.replace(".", "_")
    return {"totalCount": len(rows), "items": [{"Tarih": month, column: value} for month, value in rows.items()]}


class EvdsStub:
    """benchmarks._get_json yerine geçer; seri koduna göre yanıt ya da hata döndürür."""

    def __init__(self, answers):
        self.answers = answers          # seri kodu -> yanıt sözlüğü, istisna ya da bunların listesi
        self.calls = []

    def __call__(self, url, headers=None, timeout=45):
        code = url.split("series=")[1].split("&")[0]
        self.calls.append(code)
        answer = self.answers.get(code, {"items": []})
        if isinstance(answer, list):
            answer = answer.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer


def http_error(code):
    return urllib.error.HTTPError("https://evds3.tcmb.gov.tr/", code, "hata", {}, None)


class TufeSeriesTest(unittest.TestCase):
    def setUp(self):
        patches = [
            mock.patch.dict(os.environ, {"EVDS_API_KEY": "deneme"}),
            mock.patch.object(benchmarks.time, "sleep", lambda _s: None),
        ]
        for patch in patches:
            patch.start()
            self.addCleanup(patch.stop)

    def run_series(self, answers, end=dt.date(2026, 12, 2)):
        stub = EvdsStub(answers)
        out = io.StringIO()
        with mock.patch.object(benchmarks, "_get_json", stub), contextlib.redirect_stdout(out):
            series = benchmarks.tufe_series(dt.date(2025, 10, 1), end)
        return series, stub.calls, out.getvalue()

    def test_guncel_seri_dogrudan_kullanilir_ve_yayim_gunune_hizalanir(self):
        series, calls, log = self.run_series({"TP.GENENDEKS.T1": payload("TP.GENENDEKS.T1", GENEL_2003)})
        self.assertEqual(calls, ["TP.GENENDEKS.T1"])
        self.assertEqual(series["2026-02-03"], 3683.83)      # Ocak 2026, 3 Şubat'ta açıklandı
        self.assertEqual(series["2026-01-05"], 3513.87)      # Aralık 2025; 3 Ocak cumartesi
        self.assertEqual(series["2026-11-03"], 4481.04)      # Ekim 2026
        self.assertAlmostEqual((series["2026-11-03"] / series["2026-10-05"] - 1) * 100, 2.58, places=2)
        self.assertNotIn("::warning", log)

    def test_guncel_seri_yoksa_arsiv_2025_serisiyle_zincirlenir(self):
        series, calls, log = self.run_series({
            "TP.GENENDEKS.T1": http_error(404),
            "TP.FG.J0": payload("TP.FG.J0", ARSIV_2003),
            "TP.TUKFIY2025.GENEL": payload("TP.TUKFIY2025.GENEL", GENEL_2025),
        })
        self.assertEqual(calls, ["TP.GENENDEKS.T1", "TP.FG.J0", "TP.TUKFIY2025.GENEL"])  # 404 yeniden denenmez
        self.assertEqual(series["2026-02-03"], 3683.83)      # zincir noktasına kadar eski seri
        self.assertAlmostEqual(series["2026-11-03"], 3683.83 * 140.77 / 115.73, places=6)
        self.assertAlmostEqual(series["2026-11-03"], 4481.04, delta=1.0)
        self.assertIn("TP.GENENDEKS.T1: HTTP 404", log)
        self.assertNotIn("::warning", log)

    def test_yeni_seri_alinamazsa_guncellik_uyarisi_ve_hata_nedeni_yazilir(self):
        series, _calls, log = self.run_series({
            "TP.GENENDEKS.T1": {"items": []},
            "TP.FG.J0": payload("TP.FG.J0", ARSIV_2003),
            "TP.TUKFIY2025.GENEL": http_error(403),
        })
        self.assertEqual(max(series), "2026-02-03")
        self.assertIn("::warning title=TUFE guncel degil::Son TUFE ayi 2026-01, beklenen 2026-10", log)
        self.assertIn("TP.TUKFIY2025.GENEL: HTTP 403", log)
        self.assertIn("TP.GENENDEKS.T1: JSON yanıtında seri gözlemi yok", log)

    def test_gecici_hatada_yeniden_denenir(self):
        series, calls, _log = self.run_series({
            "TP.GENENDEKS.T1": [http_error(429), TimeoutError("zaman aşımı"), payload("TP.GENENDEKS.T1", GENEL_2003)],
        })
        self.assertEqual(calls, ["TP.GENENDEKS.T1"] * 3)
        self.assertEqual(series["2026-11-03"], 4481.04)

    def test_anahtar_yoksa_istek_atilmaz(self):
        with mock.patch.dict(os.environ, {"EVDS_API_KEY": ""}):
            series, calls, log = self.run_series({})
        self.assertEqual((series, calls), ({}, []))
        self.assertIn("EVDS_API_KEY", log)


class TufeHelpersTest(unittest.TestCase):
    def test_sayi_bicimleri(self):
        self.assertEqual(benchmarks._parse_evds_number("4481.04"), 4481.04)
        self.assertEqual(benchmarks._parse_evds_number("4,481.04"), 4481.04)
        self.assertEqual(benchmarks._parse_evds_number("4481,04"), 4481.04)
        self.assertEqual(benchmarks._parse_evds_number(115.73), 115.73)
        self.assertIsNone(benchmarks._parse_evds_number("abc"))
        self.assertIsNone(benchmarks._parse_evds_number("0"))

    def test_aciklanmis_son_ay(self):
        f = benchmarks._latest_released_month
        self.assertEqual(f(dt.date(2026, 12, 2)), dt.date(2026, 10, 1))
        self.assertEqual(f(dt.date(2026, 12, 3)), dt.date(2026, 11, 1))
        self.assertEqual(f(dt.date(2027, 1, 3)), dt.date(2026, 11, 1))   # 3 Ocak 2027 pazar: Aralık 4'ünde
        self.assertEqual(f(dt.date(2027, 1, 4)), dt.date(2026, 12, 1))

    def test_zincir_ortak_ay_yoksa_tabani_korur(self):
        base = {dt.date(2025, 1, 1): 100.0}
        merged, anchor = benchmarks._chain(base, {dt.date(2026, 1, 1): 5.0})
        self.assertEqual((merged, anchor), (base, None))


if __name__ == "__main__":
    unittest.main()
