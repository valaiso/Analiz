# Analiz

TEFAS fonu, BIST hissesi, ABD ETF'i, kripto, nakit ve tahvilden oluşan kişisel portföyü izleyen site: kazanç, dağılım, kıyas, risk, aylık rapor,
vergi, hedef. Vanilla JS (ES modülleri, derleme aracı yok), Supabase (giriş ve eşitleme), Python veri hattı.
Yayın: https://valaiso.github.io/Analiz/ (GitHub Pages). Depo herkese açık.

## Yapı

| Yol | Ne |
|---|---|
| `index.html` | Kabuk, sekmeler, ilk tema, eski sürümde kalan sayfayı yenileyen `__openFresh` |
| `assets/js/` | Hesap, durum ve eşitleme (haritası aşağıda); `views/` ekranlar |
| `assets/css/`, `assets/fonts/` | `style.css`, `goal.css`, `rapor.css` (aylık rapor), `themes.css`, `atlas.css` (yalnızca Atlas temaları); Inter ve Noto Sans yazı tipleri (OFL) |
| `scripts/update.py` | TEFAS ve kıyas verisi → `data/tefas.sqlite` → `dist/` |
| `scripts/` | `tefas` (API), `benchmarks`, `fund_lists` (hafif liste), `buckets`, `categorize`, `check_fresh` (derleme gerekli mi), `check_imports`, `held_symbols` (hesaptaki kodlar; satılanın fiyatı 62 gün daha yayımlanır), `market_holidays`, `daily_push` (18:00 bildirimi), `tq_report_push` (TEFAS Quant bildirimi) |
| `.github/workflows/` | `update-data.yml` (veri + yayın), `daily-push.yml` (günlük bildirim), `tq-report-push.yml` (TEFAS Quant aylık rapor bildirimi) |
| `supabase/` | `portfolio_state.sql`, `push_subscriptions.sql`, `value_history.sql`, `daily-backup.sql` (gece yedeği), `github-cron.sql` (dış zamanlayıcı), `functions/live-quotes` (canlı fiyat) |
| `tests/` | `*.test.js` (Node) ve `test_*.py`; çok cihazlı eşitleme denemeleri `cihazlar.js` ile |
| `data/`, `dist/`, `_*-test.html`, `.claude/` | **Git dışı.** Yayımlanan veri depoda durmaz, yalnızca Pages çıktısındadır |

## Nereye bakmalı

| İş | Dosya |
|---|---|
| Açılış, giriş, yönlendirme, canlı fiyat döngüsü | `app.js`: `render`, `enqueueCloudSave`, `writeCloudState`, `pullCloudChanges`, `refreshIntradayQuotes`, `checkSiteVersion` |
| Kalıcı durum | `store.js` (`persist`, `migrate`, `adoptCloudState`, `importJSON`); parçaları `store-midas`, `store-values`, `store-flows`, `store-tracking` |
| Cihazlar arası birleştirme | `sync-merge.js` (`COLLECTIONS`, `mergeStates`) |
| Getiri hesabı | `portfolio.js` (`analyze`, XIRR, TWR), `market-metrics.js` (günlük/toplam K/Z), `asset-groups.js` (gruplar, para giriş/çıkışı, stopaj oranı) |
| Tahvil, eurobond | `bonds.js` |
| Vergi | `tax.js` (FIFO stopaj), `tax-report.js` (beyan sınırları) |
| Aylık rapor | `report.js` (hesap), `month-movers.js` (varlıkların aya katkısı, ay içi getiri), `views/rapor.js` (A4 sayfalar), `views/bulten.js` (antet, tablo, grafik parçaları), `css/rapor.css` |
| Midas aktarımı | `midas-import.js`, `midas-merge.js` (`planMidasMerge`: okunan emri kayıtla eşleştirme, `judgeRead`: bozuk okumayı, `judgePositions`: yanlış ya da eksik varlık listesini reddetme), `store.js` (`addMidasTransactions`), `store-midas.js`, `views/islemler-midas.js`, `scan-rebuild.js` |
| Veri kontrolü | `verify.js` (`runDataChecks`), `trade-checks.js` (işlem kayıtları, `summarizeRead`: okumanın eksikleri); sonuç Ayarlar'da |
| Yedek | `store.js` (`exportJSON`, `importJSON`; birleştirmede eksikleri `midas-merge.js` → `absentTrades` bulur), `cloud-backup.js` (sunucunun gece yedeğini okur) |
| Panel | `views/panel.js` ve `panel-hero`, `panel-sections`, `panel-cashflow`, `panel-stopaj` |
| Kıyaslama grafiği | `views/kiyaslama.js` (`pressBench`: dokunulan kıyas renklenir, `rankRates`: liste sırası), `charts.js` → `endLabels` (adlar çizginin ucunda). Çizginin ucundaki getiri listedekiyle aynı çıkmalı. "Aynı Parayı Başka Yere Koysaydım" `insights.js` → `sameMoney`: işlemlerden değil, günlük değer ve para giriş/çıkışından |
| Alan haritası, sınıf çubuğu, ay ay dağılım | `views/allocation-charts.js` (`treemapLayout`: kutuların yeri, `fitCell`: yazı sığmıyorsa çıkar) |
| Öbür ekranlar | `views/`: `dagilim`, `kiyaslama`, `risk`, `islemler`, `fonlar`, `rapor`, `ayarlar`, `goal` |
| Sayfa yeniden çizilince kalan seçimler | `screen-memory.js` (`remember`, `rememberOpen`) |
| Grafik, tema, tatil | `charts.js` (kendi SVG kodu), `theme.js` (`THEMES`: Grafit, Atlas, Atlas Gece, Atlas Grafit), `holidays.js` |
| Atlas teması | `views/atlas.js` (`arrangeAtlas`: çizilmiş sayfayı yeniden dizer, bölümleri `TITLES`'taki başlıklardan bulur), `views/atlas-icons.js`, `account-summary.js` (sınıf toplamları), `css/atlas.css` |

En büyük dosyalar `style.css` (~55 KB), `asset-groups.js`, `bonds.js`, `panel.js`, `app.js`, `fonlar.js`, `update.py` (30–46 KB): baştan sona okuma,
fonksiyon adıyla ara. Hiçbir dosya 1000 satırı geçmesin; geçecekse böl.

## Veri akışı

- **Yayımlanan veri:** `update.py` (`build_site`) → `dist/data/{funds,funds-lite,calendar,benchmarks,meta}.json` ve `history/<KOD>.json`. Site açılışta
  `funds-lite.json`'u, tam listeyi gerektiğinde (`ensureFullFunds`) alır. Veritabanı Actions önbelleğindedir.
- **Kaynaklar:** TEFAS, yfinance, Borsa İstanbul, Yahoo, TCMB EVDS; fon ücreti ve stopaj TEFAS Quant'ın `funds.json`'undan.
- **Midas:** tarayıcı eklentisi `window.postMessage` ile (`ANALIZ_MIDAS_EXTENSION` kanalı) gönderir. Eklentinin kodu bu dalda değil,
  `origin/midas-reader` dalındadır. Site, `midas-import.js` → `REQUIRED_READER_VERSION`'dan eski eklentiyle okumaz; okuma biçimi değişirse ikisi birlikte yükseltilir.
- **Canlı fiyat:** bilgisayarda eklenti, yoksa `live-quotes` fonksiyonu. İkisi de Yahoo'dan gelir ve BIST'te ~15 dakika gecikmelidir: aynı günün
  Midas okuması ile kotasyonundan hangisi yeniyse o kullanılır (`market-metrics.js`, `tests/fiyat-secimi.test.js`).
- **Bulut:** `portfolio_state` tablosunda kullanıcı başına tek satır (`state_json`). `persist()` → damgalama → `enqueueCloudSave`; bulut bu arada
  değiştiyse yazmadan önce birleştirilir. Geri yükleme ve sıfırlama yeni bir dönem (`syncEpoch`) başlatır.

## Komutlar

```
npm test                                               # JS testleri
python -m unittest discover -s tests -p "test_*.py"    # Python testleri
python scripts/check_imports.py .                      # JS içe aktarma denetimi (yayından önce CI da çalıştırır)
python .claude/yerel-sunucu.py . 8767                  # yerel site, fiyatlar canlıdan (.claude/launch.json: analiz-yerel-veri)
python scripts/update.py --skip-fetch                  # veri çekmeden dist/ üret (data/tefas.sqlite gerekir)
```

- Düz `http.server` fiyatsız bir site gösterir, çünkü depoda `data/` yoktur; `analiz-yerel-veri`'yi kullan.
- 8765 kapısı Kedi Gözü'nün canlı sunucusudur; Analiz için açma.

## Yayın

- **`main`'e push = canlı yayın** (`index.html`, `assets/`, `scripts/`, `sw.js`, `public/`, `update-data.yml` değişince). Yalnızca `tests/` ya da
  `supabase/` değişirse yayın çıkmaz. Sözdizimi, içe aktarma ya da bir test düşerse site yayınlanmaz.
- Sürüm numarası elle artırılmaz: `_version_assets` dosyaları `v/<sha1>/assets/` altına kopyalar. Bunun için `index.html`'deki
  `href="assets/css/…"` ve `src="assets/js/app.js"` yazımı aynen kalmalı; **yeni CSS dosyası `update.py`'deki listeye de eklenmeli.**
- `supabase/` altındaki SQL ve `live-quotes` push ile yayınlanmaz, elle uygulanır.

## Kritik kurallar

- **Her durum değişikliği `persist()`'ten geçmeli.** Geçmezse damgalanmaz ve başka bir cihaz üstüne yazar. Yeni bir kayıt listesi
  `sync-merge.js` → `COLLECTIONS`'a eklenmeli ve her kaydın `id`'si olmalı; aksi hâlde eski bir cihaz kayıtları silebilir.
- **Gerçek hesapla deneme yapma.** `portfolio_state` geçmiş tutmaz; gece yedeği (`daily-backup.sql`) en fazla bir önceki geceye döndürür. Denemeyi testlerde uydurma veriyle yap.
- **Midas aktarımı kayıtlı işlemi silmez.** Satılan ya da fiyatı bulunamayan varlığın işlemleri de durur; silinirse satışın kârı/zararı
  kaybolur. Kayıt yalnızca kullanıcı isterse silinir. Midas satırlarında emir kimliği yoktur; eşleştirme gün, kod, adet, fiyat ve saatledir.
- **Okuyucu hiçbir emri sessizce atlamaz.** Görülen emir sayısı Midas'ın sayfa göstergesiyle karşılaştırılır; eksik, tanınmayan ya da okunamayan
  satır `readReport` ile bildirilir. Kısmi emirde Durum'daki gerçekleşen adet alınır. Fiyat, kuruşa yuvarlı sütundan değil Toplam ÷ adetten bulunur;
  Toplam ancak adet × gösterilen fiyatla uyuşuyorsa kullanılır.
- **Bozuk okuma kaydı değiştiremez.** Fiyatı kayıttakinden %10'dan çok ayrılan satır atlanır; üç ya da daha çoksa (`judgeRead`) okumanın
  tamamı, tarama kaydı ve hesap özeti dahil, yazılmaz. Eklenti değişince Midas'ın satırı iç içe kutulardan oluşan hâliyle de denenir.
- **Varlık listesi de denetlenir.** Emir geçmişi tablosundan okunan (`readFromOrders`) ya da bir varlığın satışı görünmeden düştüğü liste
  (`judgePositions`) kaydedilmez: temerrütteki fon (THF, TP2) listede yoksa değeri nakit sanılır ve bütün rakamlar bozulur. Midas toplamı ile
  varlık listesi hep aynı okumadan olmalı; liste okunamazsa toplam da eski kalır.
- `store-*.js` dosyaları `createX(store)` biçimindedir; modül düzeyinde durum tutma, testler her cihaza ayrı durum kurar.
- **Midas işlemleri cihaz deposunda yalnızca bilgisayardadır.** Telefonda da doğru çıkması gereken hesap `transactions()` değil,
  hesaptaki kopyayı okuyan `accountTrades()` / `tradeRecords()` ile yapılır; yoksa satılan varlığın günlük kazancı telefonda düşer
  (`tests/satilan-varlik.test.js`). Satışı henüz aktarılmamış varlık günlük kazancın yanında bildirilir (`unrecordedSales`).
- Aynı gün alım satımda saat yoksa alış satıştan önce sayılır. Hafta sonu değeri cumaya yazılır. Takip başlangıcından önceki veri gösterilmez.
- Tahvil değeri iki ödeme arasında sabittir; alış para girişi, kupon para çıkışı sayılır (`bonds.js` başındaki açıklama).
- Genel maliyet ağırlıklı ortalamadır, stopaj hesabı FIFO'dur; ikisini karıştırma.
- Actions çıktısı herkese açıktır: tutar, varlık kodu ya da kullanıcı bilgisi yazdırma. Servis anahtarını yalnızca gereken adıma ver.
- `vapid-private-key.pem` gizlidir ve gitignore'dadır: açma, commit etme.
- **Tema rengi değişkenden gelir.** Atlas Grafit, Atlas Gece'nin üstüne yalnızca renk yazar (`data-tone="grafit"`): Atlas'a eklenen her yeşil
  `var(--band-…, #renk)` gibi yazılmazsa Atlas Grafit'te yeşil kalır. Yeni tema `theme.js`, `index.html`'deki ilk çizim ve önizleme rengiyle eklenir.
- **Atlas ayrı bir sayfa kodu değildir.** Görünümler her temada aynı çizilir, Atlas yalnızca yerlerini değiştirir. Bir bölümün başlığı değişirse
  `views/atlas.js` → `TITLES` da değişmeli (`tests/atlas.test.js` uyarır). `atlas.css` kuralları `html[data-palette="atlas"]` ya da `.at-` ile başlar;
  telefon menüsü `position: fixed` yapılmaz (iPhone ana ekran uygulamasında ekranın ortasında kalıyordu). Rapor PDF'i bütün temalarda aynıdır.
- **Rapor tasarımı TEFAS Quant'ın Kişisel Portföy Raporu ile aynıdır** (lacivert-altın, Noto Sans). Renkleri sabittir, site teması içine girmez.
  Her sayfa tam bir A4'tür ve baskıda taşanı gizler: içerik değişince altbilgiye kalan boşluğu `pageGap` ile ölç, varlığı çok bir hesapla da dene.
- **Ay sonu fotoğrafı ayın son günü değildir**, son Midas okumasının günüdür. Ay içi getiri ve katkı ondan değil, değer köprüsünün günlerinden
  hesaplanır (`month-movers.js`): katkıların toplamı raporun "Piyasa etkisi"ne eşit çıkmalı. Rapor emirleri hesaptaki kopyadan (`tradeRecords`) okur.
- **Yeri hesapla verilen kutuya (alan haritası) CSS'te iç boşluk, kenarlık ya da en küçük genişlik verilmez**; verilirse ince kutu şişip komşusunun
  üstüne biner. Yazının sığıp sığmadığı tahmin edilmez, ölçülür (iPhone'un yazı tipi başkadır). Görünüm değişince 360 ve 390 piksel genişlikte,
  çok küçük varlığı olan bir hesapla da dene (`tests/yerlesim.test.js`).
- Form doluyken arka plan çizimi ertelenir (`form-guard.js`); bunu atlayan yeni bir yenileme yazma.
- Fiyat yenilenince sayfa baştan çizilir. Yeni bir seçim (kutu, sıralama, sayfa numarası, açılır bölüm) görünümün içinde `let` ile tutulursa
  her dakika silinir; `screen-memory.js` ile saklanır, kullanıcı sayfa değiştirince unutulur.
- **"Tüm Verileri Sil" Midas kayıtlarını da siler.** Midas işlemleri ve hesap fotoğrafı ayrı anahtarlardadır; `resetEpoch` sayesinde öbür
  cihazlar da kendi kopyalarını siler, yoksa eski veriyi hesaba geri yazarlar.
- Onay pencerelerinde Vazgeç, ✕, Esc ve dışına basmak aynıdır ve hiçbir şey yapmaz (`util.js` → `choiceDialog`).
- **Elle güncellenen sabitler:** `BOND_TAX_DECISION_UNTIL` (2026-12-31), `TAX_LIMITS` (her yıl), `holidays.js` (dini bayramlar),
  günlük değişimi olmayan fonlar (`NO_DAILY_CHANGE`, `daily_push.py` ve `market-metrics.js`).

## Kopya mantık: birini değiştirince öbürünü de değiştir

| Burada | Kopyası |
|---|---|
| Panel toplamı (`market-metrics.js`) ve günün alım satımları (`applyDailyMarketTransactions`) | `scripts/daily_push.py` (`traded_today`) |
| `report.js`, `month-movers.js` | TEFAS Quant `assets/js/portfolio-report.js` |
| `views/bulten.js` ve `css/rapor.css` (rapor tasarımı) | TEFAS Quant `assets/js/views/bulten.js` ve `style.css` → `.rp-bulten` |
| `bonds.js` değer hesabı | TEFAS Quant `assets/js/portfolio-bonds.js` |
| `bonds.js` kupon tarihleri | Temettü `app.js` ve `scripts/temettu_push.py` |
| `functions/live-quotes` | `midas-reader` dalındaki eklenti |

## Kardeş projeler bu projeye bağlı

- **TEFAS Quant** `portfolio_state`'i (günlük değerler, para giriş/çıkışı, temettü, tahvil, ay sonu fotoğrafları), yayımlanan JSON'ları (TÜFE yedeği dahil)
  ve `push_subscriptions` tablosunu okur (`subscription.app == "tefas-quant"`).
- **Temettü Takvimi** `portfolio_state`'ten `midasTxCloud`, `midasSnapshotCloud` ve `bonds` alanlarını okur.
- `github-cron.sql`, Analiz'in yanında TEFAS Quant'ın iş akışlarını da tetikler; Temettü onun `ops.github_dispatch` fonksiyonunu kullanır.
- Bu yüzden alan adları ve JSON biçimleri dış sözleşmedir: değiştirmeden önce iki projede de ara.

## Secret adları

GitHub: `SUPABASE_SERVICE_ROLE_KEY`, `VAPID_PRIVATE_KEY`, `EVDS_API_KEY`. Supabase kasası: `github_dispatch_token`. Koddaki Supabase
"publishable" anahtarı ve VAPID açık anahtarı herkese açık türdendir; veriyi RLS korur.

## Üslup

- Arayüz, yorumlar ve test adları Türkçe; tanımlayıcılar çoğunlukla İngilizce. DOM `h()` yardımcısıyla kurulur, 2 boşluk, tek tırnak.
- Commit mesajları İngilizce, kullanıcıya görünen değişikliği anlatan tek cümle. Kullanıcıyla Türkçe konuş.

## Bu notu güncel tut

Dosya yapısı, bir kural ya da komut değişince aynı işte bu dosyayı da düzelt. Not ile kod uyuşmazsa koda güven ve notu düzelt.
Buraya portföy bilgisi ya da günlük rakam yazma.
