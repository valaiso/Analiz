"""TEFAS Quant aylık rapor bildirimi: hangi gün ne gider, ertelenen rapor gittiği gün bir kez bildirilir mi?

Ağa çıkmaz; GitHub ve Supabase yanıtları örnektir. Çalıştırma: python -m unittest discover -s tests -p "test_*.py"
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
import tq_report_push as push  # noqa: E402

CHECK, SEND, MARK, ALREADY, CPI = ("Bu ayın e-postası gönderildi mi?", "E-postayı gönder", "Gönderildi işaretini kaydet",
                                   "Zaten gönderildi", "TÜFE hazır mı?")
SENT = {CHECK: "success", ALREADY: "skipped", CPI: "success", SEND: "success", MARK: "success"}
WAITING = {CHECK: "success", ALREADY: "skipped", CPI: "success", SEND: "skipped", MARK: "skipped"}
DONE_BEFORE = {CHECK: "success", ALREADY: "success", CPI: "skipped", SEND: "skipped", MARK: "skipped"}
MANUAL = {CHECK: "skipped", ALREADY: "skipped", CPI: "skipped", SEND: "success", MARK: "skipped"}


class Response:
    def __init__(self, data):
        self.data = data

    def json(self):
        return self.data


def run_push(now: str, slot: str, mail_runs: list[tuple[str, dict]], error: bool = False) -> tuple[int, list[str], bool]:
    """Betiği verilen İstanbul saatinde çalıştırır: (çıkış kodu, gönderilen başlıklar, işaret yazıldı mı)."""
    clock = dt.datetime.fromisoformat(now).replace(tzinfo=push.TR)

    class Clock(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return cls.fromtimestamp(clock.timestamp(), tz)

    def get(url, **_):
        if error:
            raise push.requests.RequestException("yanıt yok")
        if url == push.MAIL_RUNS:
            return Response({"workflow_runs": [{"status": "completed", "created_at": at, "jobs_url": str(i)}
                                               for i, (at, _) in enumerate(mail_runs)]})
        return Response({"jobs": [{"steps": [{"name": n, "conclusion": c} for n, c in mail_runs[int(url)][1].items()]}]})

    sent = []
    subs = [{"endpoint": "e", "subscription": {"app": push.APP, "endpoint": "e"}}, {"endpoint": "x", "subscription": {}}]
    here = os.getcwd()
    with tempfile.TemporaryDirectory() as tmp:
        os.chdir(tmp)
        try:
            with mock.patch.object(push.dt, "datetime", Clock), mock.patch.object(push.time, "sleep"), \
                    mock.patch.object(push.requests, "get", get), \
                    mock.patch.object(push, "supabase", lambda *_: Response(subs)), \
                    mock.patch.object(push, "webpush", lambda **k: sent.append(push.json.loads(k["data"])["title"])), \
                    mock.patch.dict(os.environ, {"VAPID_PRIVATE_KEY": "test"}), \
                    mock.patch.object(sys, "argv", ["tq_report_push.py", "--slot", slot]), \
                    contextlib.redirect_stdout(io.StringIO()):
                code = push.main()
            return code, sent, pathlib.Path("tq-push-sent.flag").exists()
        finally:
            os.chdir(here)


class ReportDay(unittest.TestCase):
    def test_reminder_report_and_postponed_messages(self):
        self.assertEqual(run_push("2027-01-02T18:05", "aksam", [])[1], ["Aylık raporlar yarın gönderilecek"])
        self.assertEqual(run_push("2027-01-03T09:05", "sabah", [])[1], ["Aylık raporlar bugün gönderilecek"])
        self.assertEqual(run_push("2027-02-03T18:05", "aksam", [("2027-02-03T10:05:00Z", SENT)])[1], ["Aylık raporlar gönderildi"])
        self.assertEqual(run_push("2027-01-03T18:05", "aksam", [("2027-01-03T10:05:00Z", WAITING)])[1],
                         ["Aylık raporların gönderimi ertelendi"])


class PostponedReport(unittest.TestCase):
    def test_announced_on_the_day_it_is_sent(self):
        for day in ("04", "05"):
            runs = [(f"2027-01-{day}T14:13:00Z", DONE_BEFORE), (f"2027-01-{day}T10:05:00Z", SENT), ("2027-01-03T10:05:00Z", WAITING)]
            self.assertEqual(run_push(f"2027-01-{day}T18:05", "aksam", runs), (0, ["Aylık raporlar gönderildi"], True))

    def test_silent_when_nothing_was_sent_that_day(self):
        cases = {
            "3'ünde zaten gitti": [("2027-02-04T10:05:00Z", DONE_BEFORE), ("2027-02-03T10:05:00Z", SENT)],
            "TÜFE hâlâ bekleniyor": [("2027-02-04T10:05:00Z", WAITING)],
            "yalnızca elle deneme": [("2027-02-04T12:34:00Z", MANUAL), ("2027-02-04T10:05:00Z", DONE_BEFORE)],
            "çalışma yok": [],
        }
        for name, runs in cases.items():
            with self.subTest(name):  # işaret yazılmaz: aynı akşamki yedek çalışma yeniden bakar
                self.assertEqual(run_push("2027-02-04T18:05", "aksam", runs), (0, [], False))

    def test_silent_when_github_cannot_be_read(self):
        self.assertEqual(run_push("2027-01-04T18:05", "aksam", [], error=True), (0, [], False))

    def test_no_morning_notice_and_nothing_after_the_5th(self):
        runs = [("2027-01-04T05:00:00Z", SENT), ("2027-01-06T05:00:00Z", SENT)]
        self.assertEqual(run_push("2027-01-04T09:05", "sabah", runs), (0, [], False))
        self.assertEqual(run_push("2027-01-06T18:05", "aksam", runs), (0, [], False))

    def test_delayed_run_after_midnight_does_not_take_the_evening_slot(self):
        self.assertEqual(run_push("2027-01-04T00:40", "aksam", [("2027-01-03T21:10:00Z", SENT)]), (0, [], False))


if __name__ == "__main__":
    unittest.main()
