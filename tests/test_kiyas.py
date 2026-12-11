"""Kıyas serileri: BIST 100 Getiri, TLREF ve mevduat birikim endeksi (ağ çağrısı yapılmaz)."""
import datetime as dt
import os
import pathlib
import sys
import unittest
from unittest import mock

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts"))
import benchmarks  # noqa: E402


class BirikimEndeksi(unittest.TestCase):
    def test_her_gece_bir_gunluk_faiz_isler_hafta_sonu_cumanin_orani(self):
        # Cuma %36,5 → hafta sonu dahil 3 gece; Pazartesi %73.
        rates = {"2026-12-04": 36.5, "2026-12-07": 73.0}
        idx = benchmarks.accrual_index(rates, dt.date(2026, 12, 4), dt.date(2026, 12, 8))
        self.assertEqual(idx["2026-12-04"], 100.0)
        self.assertAlmostEqual(idx["2026-12-07"], 100 * 1.001 ** 3)
        self.assertAlmostEqual(idx["2026-12-08"], 100 * 1.001 ** 3 * 1.002)

    def test_stopaj_faizden_dusulur_ve_oran_tarihe_gore(self):
        rates = {"2025-07-08": 36.5}
        idx = benchmarks.accrual_index(rates, dt.date(2025, 7, 8), dt.date(2025, 7, 10), benchmarks.deposit_tax)
        self.assertAlmostEqual(idx["2025-07-09"], 100 * (1 + 0.001 * 0.85))
        self.assertAlmostEqual(idx["2025-07-10"], 100 * (1 + 0.001 * 0.85) * (1 + 0.001 * 0.825))

    def test_oran_bilinmeden_once_seri_baslamaz(self):
        idx = benchmarks.accrual_index({"2026-01-05": 40.0}, dt.date(2026, 1, 1), dt.date(2026, 1, 6))
        self.assertEqual(sorted(idx), ["2026-01-05", "2026-01-06"])


class BorsaIstanbul(unittest.TestCase):
    def test_endeks_ve_tlref_yanitlari_okunur(self):
        index_reply = {"status": "success", "data": [
            {"indexName": "XU100_CFNNTLTL", "clval": 21629.27, "hisTs": "2026-12-09"},
            {"indexName": "XU100_CFNNTLTL", "clval": 21316.28, "hisTs": "2026-12-08"},
            {"indexName": "XU100_CFNNTLTL", "clval": 1.0, "hisTs": "1997-01-02"},
        ]}
        with mock.patch.object(benchmarks, "_get_json", return_value=index_reply):
            values = benchmarks.bist_index_series("XU100_CFNNTLTL", dt.date(2026, 1, 1), dt.date(2026, 12, 9))
        self.assertEqual(values, {"2026-12-09": 21629.27, "2026-12-08": 21316.28})

        tlref_reply = {"status": "success", "data": [
            {"indSname": "TLREF", "clval": "38.9942", "date": "2026-12-09"},
            {"indSname": "BASKA", "clval": "1", "date": "2026-12-09"},
        ]}
        with mock.patch.object(benchmarks, "_get_json", return_value=tlref_reply):
            self.assertEqual(benchmarks.tlref_rates(dt.date(2026, 12, 1), dt.date(2026, 12, 9)), {"2026-12-09": 38.9942})


class Mevduat(unittest.TestCase):
    def test_haftalik_evds_serisi_gun_gun_okunur(self):
        reply = {"items": [{"Tarih": "06-11-2026", "TP_TRY_MT02": "42.47"}, {"Tarih": "13-11-2026", "TP_TRY_MT02": None}]}
        with mock.patch.dict(os.environ, {"EVDS_API_KEY": "test"}), \
                mock.patch.object(benchmarks, "_get_json", return_value=reply):
            self.assertEqual(benchmarks.deposit_rates(dt.date(2026, 11, 1), dt.date(2026, 11, 30)), {"2026-11-06": 42.47})

    def test_anahtar_yoksa_istek_atilmaz(self):
        with mock.patch.dict(os.environ, {"EVDS_API_KEY": ""}), \
                mock.patch.object(benchmarks, "_get_json") as get:
            self.assertEqual(benchmarks.deposit_rates(dt.date(2026, 11, 1), dt.date(2026, 11, 30)), {})
            get.assert_not_called()


class VergiSerileri(unittest.TestCase):
    def test_yiufe_aylik_ve_tcmb_kuru_okunur(self):
        yiufe_reply = {"items": [{"Tarih": "2026-10", "TP_TUFE1YI_T1": "5123.45"}, {"Tarih": "2026-11", "TP_TUFE1YI_T1": "5170,1"}]}
        with mock.patch.dict(os.environ, {"EVDS_API_KEY": "test"}), \
                mock.patch.object(benchmarks, "_get_json", return_value=yiufe_reply):
            self.assertEqual(benchmarks.yiufe_monthly(dt.date(2026, 1, 1), dt.date(2026, 12, 1)),
                             {"2026-10": 5123.45, "2026-11": 5170.1})
        usd_reply = {"items": [{"Tarih": "09-12-2026", "TP_DK_USD_A_YTL": "42.5012"}]}
        with mock.patch.dict(os.environ, {"EVDS_API_KEY": "test"}), \
                mock.patch.object(benchmarks, "_get_json", return_value=usd_reply):
            self.assertEqual(benchmarks.tcmb_usd_rates(dt.date(2026, 12, 1), dt.date(2026, 12, 9)), {"2026-12-09": 42.5012})

    def test_anahtar_yoksa_istek_atilmaz(self):
        with mock.patch.dict(os.environ, {"EVDS_API_KEY": ""}), mock.patch.object(benchmarks, "_get_json") as get:
            self.assertEqual(benchmarks.yiufe_monthly(dt.date(2026, 1, 1), dt.date(2026, 12, 1)), {})
            self.assertEqual(benchmarks.tcmb_usd_rates(dt.date(2026, 1, 1), dt.date(2026, 12, 1)), {})
            get.assert_not_called()


if __name__ == "__main__":
    unittest.main()
