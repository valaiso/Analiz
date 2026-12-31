"""Her işlem günü 18:00'de (TR) portföyün günlük değişimini telefona bildirir.

Supabase'deki her bildirim aboneliği için kullanıcının son Midas pozisyonları
(portfolio_state.state_json.midasPositionsCloud) okunur. Hisse/ETF/kripto için
Yahoo Finance'ın güncel fiyatı ve önceki kapanışı, fonlar için sitenin son
TEFAS fiyatı ve günlük değişimi kullanılır. Bildirim Web Push ile gönderilir.

Resmî tatillerde bildirim gitmez. Bir varlığın değişimi yalnızca fiyatı bugüne aitse sayılır: o gün
borsası kapalıysa (ör. ABD tatili) ya da TEFAS fiyatı gelmediyse önceki günün değişimi tekrarlanmaz.

Ortam değişkenleri: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, VAPID_PRIVATE_KEY (PEM).
"""
from __future__ import annotations

import datetime as dt
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from zoneinfo import ZoneInfo

import requests
from pywebpush import WebPushException, webpush

from held_symbols import CRYPTO
from market_holidays import holiday_name

SITE_URL = "https://valaiso.github.io/Analiz"
# VAPID iletişim adresi mailto: olmalı; kişisel e-posta yerine GitHub noreply adresi.
VAPID_SUBJECT = "mailto:valaiso@users.noreply.github.com"
FUND_KINDS = {"YAT", "EMK", "GYF", "GSYF"}
NO_DAILY_CHANGE = {"THF", "TP2"}
UA = {"User-Agent": "Mozilla/5.0 (Analiz daily push)"}
SEND_AT_UTC = dt.time(15, 0)  # 18:00 Türkiye (UTC+3, yaz saati yok)


def wait_until_send_time(max_wait_s: int = 6 * 60 * 60) -> None:
    """İş öğlen başlar ve hazır bekler; bildirim tam 18:00'de gönderilir.

    GitHub sırası yoğunken iş saatlerce gecikebildiği için erken başlatılır;
    18:00 geçtiyse (yedek çalışma) beklemeden hemen gönderilir.
    """
    now = dt.datetime.now(dt.timezone.utc)
    target = now.replace(hour=SEND_AT_UTC.hour, minute=SEND_AT_UTC.minute, second=0, microsecond=0)
    wait = (target - now).total_seconds()
    if 0 < wait <= max_wait_s:
        print(f"18:00'e {int(wait)} sn var, bekleniyor")
        time.sleep(wait)


def supabase_get(path: str, params: dict) -> list:
    base = os.environ["SUPABASE_URL"].rstrip("/")
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    res = requests.get(f"{base}/rest/v1/{path}", params=params, timeout=30,
                       headers={"apikey": key, "Authorization": f"Bearer {key}"})
    res.raise_for_status()
    return res.json()


def supabase_delete_subscription(endpoint: str) -> None:
    base = os.environ["SUPABASE_URL"].rstrip("/")
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    requests.delete(f"{base}/rest/v1/push_subscriptions", params={"endpoint": f"eq.{endpoint}"}, timeout=30,
                    headers={"apikey": key, "Authorization": f"Bearer {key}"})


_quote_cache: dict[str, tuple[float, float] | None] = {}


def quote_is_from_today(meta: dict, now: dt.datetime | None = None) -> bool:
    """Son işlem, borsanın kendi saatine göre bugün mü? Saat bilgisi yoksa bugün sayılır."""
    stamp = meta.get("regularMarketTime")
    if not stamp:
        return True
    now = now or dt.datetime.now(dt.timezone.utc)
    try:
        zone = ZoneInfo(str(meta.get("exchangeTimezoneName") or "UTC"))
    except (KeyError, ValueError):
        zone = dt.timezone.utc
    return dt.datetime.fromtimestamp(float(stamp), zone).date() >= now.astimezone(zone).date()


def yahoo_quote(ticker: str) -> tuple[float, float] | None:
    """(güncel fiyat, önceki kapanış) ya da None. Borsa bugün açılmadıysa ikisi aynıdır (değişim 0)."""
    if ticker in _quote_cache:
        return _quote_cache[ticker]
    result = None
    for attempt in range(3):
        try:
            res = requests.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{ticker}",
                               params={"range": "1d", "interval": "1d"}, headers=UA, timeout=20)
            if res.status_code == 404:
                break
            res.raise_for_status()
            meta = (res.json().get("chart", {}).get("result") or [{}])[0].get("meta", {})
            price = meta.get("regularMarketPrice")
            prev = meta.get("chartPreviousClose") or meta.get("previousClose")
            if price and prev and price > 0 and prev > 0:
                result = (float(price), float(prev) if quote_is_from_today(meta) else float(price))
            break
        except requests.RequestException:
            time.sleep(2 * (attempt + 1))
    _quote_cache[ticker] = result
    return result


def fund_price_stale(meta: dict, latest_date: str, days: int = 5) -> bool:
    date = str(meta.get("date") or "")
    if not date or not latest_date:
        return True
    return (dt.date.fromisoformat(latest_date) - dt.date.fromisoformat(date)).days > days


def fmt_tr(value: float, decimals: int = 2) -> str:
    text = f"{abs(value):,.{decimals}f}"
    return text.replace(",", "X").replace(".", ",").replace("X", ".")


def save_daily_value(user_id: str, day: str, value: float) -> bool:
    """Günün portföy değerini portfolio_value_history tablosuna yazar (aynı gün varsa günceller).

    Site açılmayan günlerde günlük değer kaydedilmiyordu; site açılınca eksik günleri buradan
    doldurur. Tablo yoksa (SQL henüz çalıştırılmadıysa) yalnızca uyarı yazılır.
    """
    base = os.environ["SUPABASE_URL"].rstrip("/")
    key = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
    try:
        res = requests.post(f"{base}/rest/v1/portfolio_value_history", timeout=30,
                            json={"user_id": user_id, "date": day, "value": round(value, 2)},
                            headers={"apikey": key, "Authorization": f"Bearer {key}",
                                     "Prefer": "resolution=merge-duplicates,return=minimal"})
        if res.status_code >= 300:
            print(f"  günlük değer kaydedilemedi (HTTP {res.status_code}); supabase/value_history.sql çalıştırıldı mı?")
            return False
        return True
    except requests.RequestException as error:
        print(f"  günlük değer kaydedilemedi: {type(error).__name__}")
        return False


def cash_is_current(state: dict, cloud: dict) -> bool:
    """Hesaptaki nakit, pozisyonlarla aynı Midas taramasından mı? Yatırım hesabı hiç taranmadıysa nakit de yoktur."""
    scan = str(cloud.get("stockCapturedAt") or "")
    keys = ((state.get("pushTotals") or {}).get("scanKey"), (state.get("midasScanCash") or {}).get("key"))
    return not scan or any(str(key or "").split("|")[0] == scan for key in keys)


def cash_now(state: dict, cloud: dict, usd_now: float) -> float:
    """Paneldeki nakit: TL nakit + dolar nakit (bugünün kuruyla).

    Site her açılışta pushTotals'a son taramanın TL nakdini ve dolar adedini yazar. Hesaptaki
    pozisyonlar o taramadan değilse (başka cihazda yeni tarama, site henüz açılmadı) eski yöntem:
    tarama anındaki nakit (midasScanCash, dolar tarama günü kuruyla).
    """
    extra = state.get("pushTotals") or {}
    scan_key = str(extra.get("scanKey") or "")
    if scan_key and scan_key.split("|")[0] == str(cloud.get("stockCapturedAt") or ""):
        return float(extra.get("cashTRY") or 0) + float(extra.get("cashUSD") or 0) * usd_now
    return float((state.get("midasScanCash") or {}).get("cash") or 0)


def bond_book_value(item: dict, day: str) -> float | None:
    """Sitedeki bondValueNative ile aynı: iki ödeme arasında sabit değer (tahvilin para biriminde)."""
    if day < str(item.get("buy") or "9999"):
        return None
    if day >= str(item.get("end") or ""):
        return 0.0
    first = item.get("firstCoupon")
    return float(item.get("afterFirst") if first and day >= first else item.get("paid") or 0)


def bonds_now(state: dict, day: str, rates: dict) -> tuple[float, list[str]]:
    """Bankadaki tahvillerin bugünkü TL değeri (pushTotals.bonds); kuru bulunamayan para birimleri ayrıca döner."""
    total, missing = 0.0, []
    for item in (state.get("pushTotals") or {}).get("bonds") or []:
        value = bond_book_value(item, day)
        if not value:
            continue
        currency = str(item.get("currency") or "TRY")
        rate = rates.get(currency)
        if callable(rate):
            rate = rates[currency] = rate()
        if not rate:
            missing.append(f"{currency}/TRY")
            continue
        total += value * rate
    return total, sorted(set(missing))


def portfolio_change(cloud: dict, funds: dict, today: str) -> tuple[float, float, list[str], dict, float, float]:
    """(şimdiki değer, önceki değer, fiyatı bulunamayan kodlar, grup kırılımı, tasfiyedeki değer, USD/TRY) — ₺.

    Tasfiyedeki fonlar (THF, TP2) değere ve günlük değişime katılmaz; değerleri ayrıca döner.
    Fonun değişimi yalnızca TEFAS fiyatı bugüne (today, YYYY-AA-GG) aitse sayılır.
    """
    usd = yahoo_quote("USDTRY=X")
    if not usd:
        raise RuntimeError("USD/TRY kuru alınamadı")
    usd_now, usd_prev = usd
    now_total = prev_total = frozen_total = 0.0
    missing: list[str] = []
    latest_fund_date = max((str(f.get("date") or "") for f in funds.values()), default="")
    groups: dict[str, list] = {}  # grup -> [₺ değer, adet sayısı]

    def add(units: float, now_price: float, prev_price: float, currency: str, group: str) -> None:
        nonlocal now_total, prev_total
        fx_now, fx_prev = (usd_now, usd_prev) if currency == "USD" else (1.0, 1.0)
        now_total += units * now_price * fx_now
        prev_total += units * prev_price * fx_prev
        bucket = groups.setdefault(group, [0.0, 0])
        bucket[0] += units * now_price * fx_now
        bucket[1] += 1

    for row in cloud.get("positions") or []:
        code, units = str(row.get("code", "")).upper(), float(row.get("units") or 0)
        if not code or units <= 0:
            continue
        if code in NO_DAILY_CHANGE:
            frozen_total += units * float(row.get("price") or 0)
            continue
        meta = funds.get(code, {})
        kind = str(meta.get("kind", "")).upper()
        currency = row.get("currency") or meta.get("currency") or ("USD" if kind.startswith("US_") else "TRY")
        if kind in FUND_KINDS or (code in NO_DAILY_CHANGE):
            # TEFAS fiyatı donmuşsa (5 günden eski) Midas'ın okunan fiyatı kullanılır.
            # Temerrütteki fonlar (NO_DAILY_CHANGE) her zaman Midas fiyatında sabittir.
            stale = code in NO_DAILY_CHANGE or fund_price_stale(meta, latest_fund_date)
            price = float((row.get("price") if stale else meta.get("price")) or row.get("price") or 0)
            if price <= 0:
                missing.append(code)
                continue
            from_today = not stale and str(meta.get("date") or "") == today
            chg = float(meta.get("chg") or 0) if from_today else 0.0
            add(units, price, price / (1 + chg / 100), "TRY", "Fon")
            continue
        ticker = code if currency == "USD" or kind.startswith("US_") else f"{code}.IS"
        quote = yahoo_quote(ticker)
        if not quote:
            missing.append(code)
            continue
        add(units, quote[0], quote[1], currency, "Hisse/ETF ($)" if currency == "USD" else "Hisse/ETF (₺)")

    for row in cloud.get("cryptoPositions") or []:
        code, units = str(row.get("code", "")).upper(), float(row.get("units") or 0)
        if not code or units <= 0 or code in {"USDT", "USDC"}:
            continue
        quote = yahoo_quote(f"{code}-USD")
        if not quote:
            missing.append(code)
            continue
        add(units, quote[0], quote[1], "USD", "Kripto")
    return now_total, prev_total, missing, groups, frozen_total, usd_now


def previous_trading_day(day: str) -> str:
    """Verilen günden önceki son işlem günü (sitedeki previousTradingDay ile aynı)."""
    date = dt.date.fromisoformat(day)
    while True:
        date -= dt.timedelta(days=1)
        if date.weekday() < 5 and not holiday_name(date.isoformat()):
            return date.isoformat()


def traded_today(state: dict, cloud: dict, funds: dict, today: str) -> tuple[float, float, list[str]]:
    """Günün alım satımları: (kazanca eklenecek ₺, gün başı değerine eklenecek ₺, fiyatı bulunamayan kodlar).

    portfolio_change yalnızca eldeki adedi önceki kapanışla karşılaştırır: bugün satılanın kazancı eksik, bugün alınanın
    alıştan önceki hareketi fazla olurdu. Hesap sitedeki applyDailyMarketTransactions ile aynıdır: satış, fiyatı ile önceki
    kapanışın farkını; alış, önceki kapanış ile fiyatının farkını ekler. Hafta sonu verilen emir de bugünün sayılır.
    Kripto hariç: 7/24 işlem gördüğü için eldeki adetle kalır.
    """
    since = previous_trading_day(today)
    held = {str(row.get("code", "")).upper(): row for row in cloud.get("positions") or []}
    crypto = {str(row.get("code", "")).upper() for row in cloud.get("cryptoPositions") or []}
    trades: dict[str, list[dict]] = {}
    for trade in state.get("midasTxCloud") or []:
        code = str((trade or {}).get("code") or "").upper()
        if not code or not since < str(trade.get("date") or "")[:10] <= today or code in NO_DAILY_CHANGE | crypto:
            continue
        if trade.get("currency") == "USD" and code in CRYPTO:
            continue
        trades.setdefault(code, []).append(trade)
    gain = base = 0.0
    missing: list[str] = []
    for code, fills in trades.items():
        meta, row = funds.get(code, {}), held.get(code, {})
        kind = str(meta.get("kind", "")).upper()
        currency = (row.get("currency") or next((t["currency"] for t in fills if t.get("currency")), None)
                    or meta.get("currency") or ("USD" if kind.startswith("US_") else "TRY"))
        if kind in FUND_KINDS:
            price = float(meta.get("price") or 0)
            chg = float(meta.get("chg") or 0) if str(meta.get("date") or "") == today else 0.0
            previous = price / (1 + chg / 100)
        else:
            quote = yahoo_quote(code if currency == "USD" else f"{code}.IS")
            previous = quote[1] if quote else 0.0
        bought = sum(float(t.get("units") or 0) for t in fills if t.get("type") != "SAT")
        sold = sum(float(t.get("units") or 0) for t in fills if t.get("type") == "SAT")
        if previous <= 0 or float(row.get("units") or 0) - bought + sold < -1e-6:
            missing.append(code)
            continue
        fx_now, fx_prev = (yahoo_quote("USDTRY=X") or (0.0, 0.0)) if currency == "USD" else (1.0, 1.0)
        for trade in fills:
            difference = float(trade.get("price") or 0) * fx_now - previous * fx_prev
            gain += float(trade.get("units") or 0) * (difference if trade.get("type") == "SAT" else -difference)
            gain -= float(trade.get("fee") or 0) * fx_now
        base += (sold - bought) * previous * fx_prev
    return gain, base, missing


def today_tr() -> str:
    """Türkiye'de bugünün tarihi (YYYY-AA-GG)."""
    return dt.datetime.now(dt.timezone(dt.timedelta(hours=3))).date().isoformat()


def main() -> int:
    force = os.environ.get("FORCE_SEND") == "true"  # elle deneme: hafta sonu ve saat beklenmez
    if not force and dt.datetime.now(dt.timezone(dt.timedelta(hours=3))).weekday() >= 5:
        print("Hafta sonu; bildirim yok")
        return 0
    today = today_tr()
    holiday = holiday_name(today)
    if not force and holiday:
        print(f"Resmî tatil ({holiday}); bildirim yok")
        return 0
    # Gönderim penceresi 12:00–21:00 (TR). GitHub sırası saatlerce gecikip bir yedek
    # çalışmayı gece yarısından sonra başlatırsa (19.10'da 00:15'te oldu) o iş bir önceki
    # günün verisini "bugün" diye göndermesin ve bugünün işaretini almasın.
    now_tr = dt.datetime.now(dt.timezone(dt.timedelta(hours=3)))
    if not force and not 12 <= now_tr.hour < 21:
        print(f"Gönderim penceresi dışında ({now_tr:%H:%M} TR); bildirim yok")
        return 0
    if not force:
        wait_until_send_time()
    subs = supabase_get("push_subscriptions", {"select": "user_id,endpoint,subscription"})
    # TEFAS Quant uygulamasının aylık rapor abonelikleri aynı tabloda; günlük portföy bildirimi onlara gitmez
    subs = [row for row in subs if (row.get("subscription") or {}).get("app") != "tefas-quant"]
    if not subs:
        print("Abonelik yok")
        return 0
    user_ids = sorted({row["user_id"] for row in subs})
    states = supabase_get("portfolio_state", {
        "select": "user_id,state_json", "user_id": f"in.({','.join(user_ids)})"})
    state_by_user = {row["user_id"]: row.get("state_json") or {} for row in states}
    funds = {f["code"]: f for f in requests.get(f"{SITE_URL}/data/funds.json", timeout=60).json()}

    with tempfile.NamedTemporaryFile("w", suffix=".pem", delete=False) as key_file:
        key_file.write(os.environ["VAPID_PRIVATE_KEY"].replace("\\n", "\n"))
    sent = failed = 0
    for user_id in user_ids:
        user_subs = sum(1 for row in subs if row["user_id"] == user_id)
        cloud = state_by_user.get(user_id, {}).get("midasPositionsCloud")
        if not cloud:
            print(f"{user_id[:8]}: {user_subs} cihaz aboneliği var ama hesapta Midas pozisyonu yok; "
                  "siteyi Midas verisinin olduğu bilgisayarda bir kez açın")
            continue
        now_total, prev_total, missing, groups, frozen_total, usd_now = portfolio_change(cloud, funds, today)
        user_state = state_by_user.get(user_id) or {}
        trade_gain, trade_base, trade_missing = traded_today(user_state, cloud, funds, today)
        opening = prev_total + trade_base  # gün başındaki adetlerin değeri; hepsi bugün alındıysa 0
        opening = opening if opening > 0.005 else prev_total
        if opening <= 0:
            continue
        # Günün değeri sunucuda da kaydedilir (site açılmasa bile grafikte gün eksik kalmasın).
        # Sitedeki toplamla aynı olsun diye son Midas taramasındaki nakit/takas eklenir.
        # Tüm pozisyonların fiyatı bulunduysa kaydedilir; eksik fiyatla yanlış değer yazılmaz. Nakit başka bir
        # taramadansa da yazılmaz: arada alım yapıldıysa harcanan para hem nakitte hem varlıkta sayılırdı.
        cash = cash_now(user_state, cloud, usd_now)
        if not force and not missing:
            if not cash_is_current(user_state, cloud):
                print(f"{user_id[:8]}: nakit son taramadan değil, günlük değer kaydedilmedi; "
                      "taramadan sonra Panel bir kez açılmalı")
            elif save_daily_value(user_id, today, now_total + cash):
                print(f"{user_id[:8]}: günlük değer kaydedildi ({today})")
        change = now_total - prev_total + trade_gain
        pct = change / opening * 100
        up = change >= 0
        sign = "+" if up else "−"
        # Toplam paneldeki gibi: pozisyonlar (tasfiyedekiler hariç) + nakit (TL + dolar) + bankadaki tahviller.
        bonds_total, fx_missing = bonds_now(user_state, today, {
            "TRY": 1.0, "USD": usd_now, "EUR": lambda: (yahoo_quote("EURTRY=X") or (None,))[0]})
        total = now_total + cash + bonds_total
        not_found = missing + [code for code in trade_missing if code not in missing] + fx_missing
        payload = {
            "title": f"{'🟢' if up else '🔴'} Portföy bugün {sign}%{fmt_tr(pct)} {'arttı' if up else 'düştü'}",
            "body": f"{sign}₺{fmt_tr(change, 0)} · toplam ₺{fmt_tr(total, 0)}"
                    + (f" · fiyatı alınamayan: {', '.join(not_found)}" if not_found else ""),
            "tag": f"gunluk-{dt.date.today().isoformat()}",
            "url": "/Analiz/#panel",
        }
        # Depo herkese açık: Actions çıktısına tutar yazılmaz.
        print(f"{user_id[:8]}: {user_subs} cihaz · {len(cloud.get('positions') or [])} hisse/fon/ETF, "
              f"{len(cloud.get('cryptoPositions') or [])} kripto pozisyonu · eksik fiyat: {', '.join(missing) or 'yok'}")
        for sub in (row for row in subs if row["user_id"] == user_id):
            try:
                webpush(subscription_info=sub["subscription"], data=json.dumps(payload, ensure_ascii=False),
                        vapid_private_key=key_file.name, vapid_claims={"sub": VAPID_SUBJECT}, ttl=6 * 3600)
                sent += 1
            except WebPushException as error:
                status = getattr(error.response, "status_code", None)
                if status in (404, 410):
                    supabase_delete_subscription(sub["endpoint"])
                    print("  süresi dolmuş abonelik silindi")
                else:
                    failed += 1
                    print(f"  gönderilemedi: {error}")
    print(f"{sent} bildirim gönderildi, {failed} hata")
    if sent and not force:
        # Yedek çalışmalar (iş akışındaki ek zamanlar) bugünün bildiriminin gönderildiğini bu işaretten anlar.
        Path("push-sent.flag").write_text(dt.date.today().isoformat(), encoding="utf-8")
    return 1 if failed and not sent else 0


if __name__ == "__main__":
    sys.exit(main())
