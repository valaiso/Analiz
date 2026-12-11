"""Hafif fon listesi: açılışta gereken alanlar ve stopaj kuralı için BIST hisse payı."""
import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "scripts"))
from fund_lists import lite_funds  # noqa: E402


class HafifListe(unittest.TestCase):
    def test_agir_alanlar_cikar_hisse_payi_ve_ucret_kalir(self):
        full = [{"code": "AAA", "name": "A Fonu", "kind": "YAT", "cat": "Hisse", "catSrc": "tefas", "price": 1.5,
                 "date": "2026-12-10", "chg": 0.4, "i0": 3, "n": 10, "ret": {"1y": 50}, "vol": 20, "mdd": -10,
                 "size": 1e9, "inv": 1000, "alloc": {"Hisse Senedi": 85.2, "Mevduat": 14.8}, "fee": 2.1, "st": 0,
                 "feeCat": 2.5, "catN": 40, "pct": 12, "catRank": 3, "catRanked": 38},
                {"code": "BBB", "name": "B", "kind": "YAT", "cat": "Para Piyasası", "price": 2, "date": "2026-12-10",
                 "chg": None, "i0": 0, "n": 5, "alloc": {}}]
        lite = lite_funds(full)
        self.assertEqual(lite[0], {"code": "AAA", "name": "A Fonu", "kind": "YAT", "cat": "Hisse", "catSrc": "tefas",
                                   "price": 1.5, "date": "2026-12-10", "chg": 0.4, "i0": 3, "n": 10,
                                   "fee": 2.1, "feeCat": 2.5, "st": 0, "eq": 85.2})
        self.assertNotIn("chg", lite[1])
        self.assertNotIn("eq", lite[1])


if __name__ == "__main__":
    unittest.main()
