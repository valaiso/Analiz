"""TEFAS Quant aylık rapor bildirimleri (Web Push, TEFAS Quant ana ekran uygulamasına).

    python scripts/tq_report_push.py --slot sabah|aksam [--force rapor|hatirlatma]

Raporlar ayın 3'ünde gider: TÜİK biten ayın TÜFE'sini o gün 10:00'da açıklar, raporda biten ayın enflasyonu yer alır.
Ayın 3'ü 09:00   "Bugün raporlarınız gönderilecek"
Ayın 3'ü 18:00   "Raporlarınız gönderildi" (e-posta işi başarısızsa sorun; TÜFE henüz yayında olmadığı için
                 e-posta ertelendiyse "yarın gönderilecek" bildirilir)
Ayın 4'ü ve 5'i 18:00   ertelenen e-posta o gün gittiyse "Raporlarınız gönderildi"; gitmediyse ya da 3'ünde zaten
                 gitmişse bildirim yok
Ayın 2'si 09:00 ve 18:00   "Yarın raporlarınız gönderilecek" hatırlatması
Başka günlerde bir şey göndermez. İş saatler önce başlar ve hedef saate (İstanbul) kadar bekler;
hedef saat geçtiyse (yedek çalışma) hemen gönderir. Gönderilince tq-push-sent.flag yazılır,
iş akışı bunu önbelleğe kaydeder ve aynı gün/aynı saat için tekrar göndermez.

Abonelikler Supabase push_subscriptions tablosunda, subscription.app == "tefas-quant" olan satırlardır.
Ortam değişkenleri: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, VAPID_PRIVATE_KEY (PEM).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import tempfile
import time
from pathlib import Path

import requests
from pywebpush import WebPushException, webpush

TR = dt.timezone(dt.timedelta(hours=3))  # Türkiye, yaz saati yok
TARGET_HOUR = {"sabah": 9, "aksam": 18}
REPORT_DAY = 3  # TEFAS Quant monthly-report.yml ile aynı
LATE_DAYS = (4, 5)  # TÜFE 3'ünde yayında değilse e-posta bu günlerden birinde gider (monthly-report.yml)
VAPID_SUBJECT = "mailto:valaiso@users.noreply.github.com"
APP = "tefas-quant"
MAIL_RUNS = "https://api.github.com/repos/valaiso/tefas-quant/actions/workflows/monthly-report.yml/runs?per_page=20"
MONTHS = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"]


def wait_until(target: dt.datetime, max_wait_s: int = 6 * 60 * 60) -> None:
    wait = (target - dt.datetime.now(TR)).total_seconds()
    if 0 < wait <= max_wait_s:
        print(f"{target:%H:%M}'e {int(wait)} sn var, bekleniyor")
        time.sleep(wait)


def mail_ok(today: dt.date) -> bool | str | None:
    """TEFAS Quant'ın bugünkü aylık e-posta işinin sonucu: True gönderildi, False hata, "ertelendi" (biten ayın TÜFE'si
    henüz yayında değil, ertesi gün gidecek), None okunamadı ya da bitmedi. İşin adımlarına bakılır: bir çalışma
    başarılı bitse de e-posta adımı TÜFE beklendiği için atlanmış olabilir."""
    headers = {"Accept": "application/vnd.github+json"}
    try:
        runs = requests.get(MAIL_RUNS, timeout=20, headers=headers).json().get("workflow_runs", [])
        today_runs = [r for r in runs if r.get("status") == "completed"
                      and dt.datetime.fromisoformat(r["created_at"].replace("Z", "+00:00")).astimezone(TR).date() == today]
        steps = []
        for r in today_runs:
            for job in requests.get(r["jobs_url"], timeout=20, headers=headers).json().get("jobs", []):
                steps += [(st.get("name"), st.get("conclusion")) for st in job.get("steps", [])]
    except (requests.RequestException, ValueError, KeyError) as e:
        print(f"e-posta işi okunamadı: {e}")
        return None
    if ("E-postayı gönder", "success") in steps or ("Zaten gönderildi", "success") in steps:
        return True
    if ("TÜFE hazır mı?", "success") in steps and not any(c == "failure" for _, c in steps):
        return "ertelendi"
    if today_runs:
        return False
    return None


def late_mail_sent(today: dt.date) -> bool:
    """Ertelenen aylık e-posta bugün mü gitti? "Gönderildi işaretini kaydet" adımı ayda bir kez, e-postayı asıl gönderen
    otomatik çalışmada koşar: elle denemeler ve "zaten gönderildi" çalışmaları sayılmaz. Okunamazsa False (yedek yeniden bakar)."""
    headers = {"Accept": "application/vnd.github+json"}
    try:
        for r in requests.get(MAIL_RUNS, timeout=20, headers=headers).json().get("workflow_runs", []):
            if (r.get("status") != "completed"
                    or dt.datetime.fromisoformat(r["created_at"].replace("Z", "+00:00")).astimezone(TR).date() != today):
                continue
            for job in requests.get(r["jobs_url"], timeout=20, headers=headers).json().get("jobs", []):
                if any(st.get("name") == "Gönderildi işaretini kaydet" and st.get("conclusion") == "success"
                       for st in job.get("steps", [])):
                    return True
    except (requests.RequestException, ValueError, KeyError) as e:
        print(f"e-posta işi okunamadı: {e}")
    return False


def message(kind: str, slot: str, today: dt.date) -> dict:
    # Kalıp (TEFAS Quant rapor ailesi): başlık "{konu} {durum}" (≤ 45 karakter, uygulama adı yok), gövde dönemi ay ve
    # yılıyla adlandırır, resmî kip; saat "18.00".
    ended = today.replace(day=1) - dt.timedelta(days=1)  # biten ay (Ocak'ta önceki yılın Aralık'ı)
    period = f"{MONTHS[ended.month - 1]} {ended.year}"
    reports = f"{period} Model Performans ve Kişisel Portföy raporları"
    if kind == "hatirlatma":
        nxt = today + dt.timedelta(days=1)
        return {"title": "Aylık raporlar yarın gönderilecek",
                "body": f"{reports} {nxt.day} {MONTHS[nxt.month - 1]} günü saat 18.00'e kadar "
                        "e-posta adresinize gönderilecektir."}
    sent = {"title": "Aylık raporlar gönderildi", "body": f"{reports} e-posta adresinize gönderilmiştir."}
    if kind == "ertelenen":  # yalnızca e-posta bugün gittiyse çağrılır
        return sent
    if slot == "sabah":
        return {"title": "Aylık raporlar bugün gönderilecek",
                "body": f"{reports} bugün saat 18.00'e kadar e-posta adresinize gönderilecektir."}
    ok = mail_ok(today)
    if ok is False:
        return {"title": "Aylık raporlar gönderilemedi",
                "body": f"{period} raporları e-postayla gönderilemedi. Raporlar sitede görüntülenebilir; "
                        "gönderim kaydı GitHub Actions'ta kontrol edilmelidir."}
    if ok == "ertelendi":
        last = today.replace(day=5)  # TÜFE yine gelmezse 5'inde beklemeden gider (monthly-report.yml)
        return {"title": "Aylık raporların gönderimi ertelendi",
                "body": f"{period} TÜFE verisi henüz yayımlanmadığından gönderim ertelenmiştir. Raporlar, veri "
                        f"açıklanınca (en geç {last.day} {MONTHS[last.month - 1]}) gönderilecektir."}
    if ok is None:
        return {"title": "Aylık raporlar hazırlanıyor",
                "body": f"{reports} hazırlanmaktadır; kısa süre içinde e-posta adresinize ulaşacaktır."}
    return sent


def supabase(method: str, params: dict) -> requests.Response:
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    res = requests.request(method, f"{os.environ['SUPABASE_URL'].rstrip('/')}/rest/v1/push_subscriptions", params=params,
                           timeout=30, headers={"apikey": key, "Authorization": f"Bearer {key}"})
    res.raise_for_status()
    return res


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--slot", choices=TARGET_HOUR, required=True)
    ap.add_argument("--force", choices=["rapor", "hatirlatma"], help="elle deneme: tarih ve saat beklenmez")
    a = ap.parse_args()

    today = dt.datetime.now(TR).date()
    kind = a.force or ("rapor" if today.day == REPORT_DAY else "hatirlatma" if today.day == REPORT_DAY - 1
                       else "ertelenen" if today.day in LATE_DAYS and a.slot == "aksam" else None)
    if not kind:
        print(f"{today}: bildirim günü değil")
        return 0
    if not a.force:
        target = dt.datetime.combine(today, dt.time(TARGET_HOUR[a.slot]), TR)
        now = dt.datetime.now(TR)
        # Gönderim penceresi: hedeften 6 saat önce (hazırlık) ile 3 saat sonra (yedek) arası.
        # GitHub sırası bir yedeği gece yarısından sonra başlatırsa (Analiz'de 19-20.10'da oldu)
        # ertesi günün bildirimi gece gönderilip asıl saatteki bildirim engellenmesin.
        if not target - dt.timedelta(hours=6) <= now <= target + dt.timedelta(hours=3):
            print(f"Gönderim penceresi dışında ({now:%d.%m %H:%M} TR, hedef {target:%H:%M}); bildirim yok")
            return 0
        wait_until(target)
    if kind == "ertelenen" and not late_mail_sent(today):
        print(f"{today}: bugün giden ertelenmiş e-posta yok; bildirim yok")
        return 0

    subs = [r for r in supabase("GET", {"select": "endpoint,subscription"}).json()
            if (r.get("subscription") or {}).get("app") == APP]
    if not subs:
        print("TEFAS Quant aboneliği yok (uygulamada bildirim kurulumu yapılmamış)")
        return 1
    payload = {**message(kind, a.slot, today), "tag": f"tq-{today.isoformat()}-{a.slot}", "url": "/tefas-quant/#/modelrapor"}

    with tempfile.NamedTemporaryFile("w", suffix=".pem", delete=False) as key_file:
        key_file.write(os.environ["VAPID_PRIVATE_KEY"].replace("\\n", "\n"))
    sent = failed = 0
    for sub in subs:
        info = {k: v for k, v in sub["subscription"].items() if k != "app"}
        try:
            webpush(subscription_info=info, data=json.dumps(payload, ensure_ascii=False),
                    vapid_private_key=key_file.name, vapid_claims={"sub": VAPID_SUBJECT}, ttl=12 * 3600)
            sent += 1
        except WebPushException as error:
            status = getattr(error.response, "status_code", None)
            if status in (404, 410):
                supabase("DELETE", {"endpoint": f"eq.{sub['endpoint']}"})
                print("süresi dolmuş abonelik silindi")
            else:
                failed += 1
                print(f"gönderilemedi: {error}")
    print(f"{payload['title']} · {sent} cihaza gönderildi, {failed} hata")
    if sent and not a.force:
        Path("tq-push-sent.flag").write_text(f"{today} {a.slot}", encoding="utf-8")
    return 0 if sent else 1


if __name__ == "__main__":
    sys.exit(main())
