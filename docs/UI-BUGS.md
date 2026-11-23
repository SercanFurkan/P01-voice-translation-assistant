# UI-BUGS — mock-modunda tıklama keşfi (Faz A)

- **Tarih:** 2026-11-23
- **Ortam:** macOS, sistem Chrome (`channel: 'chrome'`, headed), Playwright (Node kütüphanesi), yalnızca `MOCK_MODE=true` — ücretli API çağrısı yok.
- **Betik:** `tests/e2e/explore.e2e.ts` (vitest `tests/test/**/*.test.ts` dışında kalır, `npm test` bunu çalıştırmaz).
- **Çalıştırma:**
  ```bash
  npm run build -w frontend                     # frontend/dist gerekli
  npx tsx tests/e2e/explore.e2e.ts              # tüm senaryolar
  npx tsx tests/e2e/explore.e2e.ts main narrow  # seçili senaryolar
  ```
  Senaryolar: `main`, `narrow`, `translate-fail`, `summary-fail`, `stt-drop`, `keyboard`, `denied`. Betik her senaryo için kendi backend'ini (`MOCK_MODE=true`, `ALLOWED_ORIGINS` kendi portuna göre) başlatıp kapatır.
- **Mock hataları (`MOCK_FAULTS`):** `{"translateFailEvery":2}` (çeviri hatası + Tekrar dene), `{"summaryError":"SUMMARY_FAILED"}` (özet hatası), `{"sttDropAfterMs":5000}` (STT kopması/yeniden bağlanma).
- **Chrome bayrakları:** `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --auto-accept-this-tab-capture --auto-select-desktop-capture-source="Entire screen" --enable-features=GetDisplayMediaSetAutoSelectAllScreens`. Bu bayraklarla `getDisplayMedia` (sekme sesi) otomatik başarılı oluyor ("Sekme sesi açık" görünür).
- **Mikrofon reddi:** `denied` senaryosunda aynı bayraklar + `addInitScript` ile yalnızca-ses `getUserMedia` çağrısı `NotAllowedError` ile reddedilir (gerçek izin reddi ile sekme seçicisi birlikte otomatikleştirilemedi; bkz. Notlar).
- **Viewport / tema:** 1440, 390, 320 px; açık/koyu tema `colorScheme` emülasyonu ile.
- **Ekran görüntüleri:** `data/ui-bugs/UB-XX-*.png`, her ekran/durum için `data/ui-bugs/baseline/`.

## Özet

Toplam 4 kayıt: kritik 0, major 1 (doğrulama gerekli, büyük olasılıkla mock kaynaklı), minor 3.
Konsol hatası, 4xx/5xx istek, kırık indirme, isimsiz buton, 320/390 px yatay taşma **bulunmadı**. İndirmelerin (canlı + bitiş, md/txt/özet) hepsi 200, `Content-Disposition: attachment`, boş olmayan gövde.

## Hatalar

| ID | Önem | Ekran | Adımlar | Beklenen | Gerçekleşen | Ekran görüntüsü | Şüpheli dosya | Status |
|----|------|-------|---------|----------|-------------|-----------------|---------------|--------|
| UB-01 | major (mock kaynaklı olabilir — doğrulanmalı) | Canlı / Bitti, STT kopması | `MOCK_FAULTS={"sttDropAfterMs":5000}` ile başlat, ~11 sn bekle, bitir | ARCHITECTURE §8 / B6: kopma sonrası replay'de kayıp/çift final yok; döküm ve özette aynı cümle tekrar etmez | 00:00 "Herkese günaydın…" cümlesi 00:03'te ikinci kez final olarak geliyor; çeviri, özet maddeleri ve "Konuşma bölümü" sayısı da yinelenen cümleyi içeriyor. Not: `MockSttProvider` her yeni akışta `sentenceIndex`'i 0'dan başlatıyor, yani replay edilen sesi yeni akış "baştan" tanıyor → büyük olasılıkla mock artefaktı; gerçek Soniox ile doğrulanmadı | `data/ui-bugs/UB-01-stt-reconnect-duplicate-segment.png` | `speech/src/stt/mock/mock-stt-provider.ts` (veya `backend/src/session/stt-supervisor.ts` replay/dedupe) | fixed (speech 2dc1fcc), pending re-verification — regresyon testi `tests/test/stt-drop.test.ts` geçiyor; tarayıcıda yeniden doğrulanacak |
| UB-02 | minor | Bitti → Özet, takip işleri tablosu, 390 px | Oturumu bitir, 390 px'te "Takip işleri" tablosuna bak | "Belirtilmedi" kelimesi bütün kalır | `table-layout: fixed` + 3 eşit sütun yüzünden "Belirtilmed / i" ortadan bölünüyor (Sorumlu ve Son tarih sütunları) | `data/ui-bugs/UB-02-summary-table-midword-wrap-390.png` | `frontend/src/ui/styles.css` (`table { table-layout: fixed }`), `SummaryPanel.tsx` | open |
| UB-03 | minor | Bitti, döküm kutusu (390 ve 320 px) | Oturumu bitir, aşağı kaydır | Biten toplantıda döküm sayfa ile birlikte akar | Döküm `max-height: 59vh` (≈470 px) ile iç kaydırma alanı; sayfa kaydırması içinde ikinci bir kaydırma (iç içe scroll), son cümleler kesik görünüyor | `data/ui-bugs/UB-03-finished-transcript-nested-scroll.png` | `frontend/src/ui/styles.css` (`.transcript`, `.transcript-wrap--finished`) | open |
| UB-04 | minor | Tüm ekranlar | Üst çubuğa bak | Görev tanımındaki "tema değiştirme" kontrolü | Arayüzde tema düğmesi yok; tema yalnızca `prefers-color-scheme`'i izliyor (kullanıcı elle değiştiremez). Tasarım kararı olabilir | `data/ui-bugs/UB-04-no-theme-toggle.png` | `frontend/src/App.tsx` (header), `styles.css` | open |

## Ölçümler

- Mock uçtan uca gecikme (WS `translation.final.pipelineMs`): 7–84 ms (320/390 px oturumlarında örnekler 19, 7, 15 / 84, 79, 84 / 75, 68, 71 ms). Durum çubuğunda ipucu: "Son satırda konuşmadan çeviriye 0,1 sn". Mock çeviri gecikmesizdir; gerçek 3 sn hedefi bu testle doğrulanamaz.
- Oturum başlatma → canlı: ~0,2–0,6 sn.

## Notlar / gözlemler (hata değil)

- Çeviri hatası: "Tekrar dene" bağlantısı tıklanıyor; `translateFailEvery=2` her ikinci çağrıyı başarısız kıldığı için denemeden sonra da başarısız satır kaldı (beklenen mock davranışı). Oturum bitince başarısız çeviri satırlarında Tekrar dene gösterilmiyor (tasarım gereği, yalnız canlıda).
- Özet hatası (`summaryError`, kalıcı): "Özeti tekrar oluştur" tıklanıyor, hata kalıcı olduğundan buton yeniden görünüyor; döküm indirmeleri hata sırasında çalışıyor.
- STT kopması: durum hapı "Konuşma tanıma: Yeniden bağlanıyor…" → "Dinliyor" doğru; ayrı banner çıkmadı (ARCH §8 ile uyumlu, <30 sn).
- Mikrofon reddi: kırmızı banner + "Tekrar dene" ve "Yalnızca sekme sesini kullan" çalışıyor; tab-only mikrofonsuz canlı oturum başlatıyor (mikrofon düğmesi yok, doğru).
- Gerçek izin reddi (fake-ui bayrağı olmadan) + tab-only akışında Chrome ekran paylaşım seçicisi otomasyonla geçilemedi ("Ses erişimi bekleniyor…" + "Başlatmayı iptal et" görünür kaldı) — ortam/otomasyon sınırı, uygulama hatası sayılmadı; yerine `getUserMedia` enjeksiyonu kullanıldı.
- Küçük hedef boyutu (<24 px) uyarısı üretilmedi; kontrast görsel olarak incelendi (açık/koyu, 1440/390/320), okunmaz metin görülmedi.

## Coverage

| Kontrol | Durum / sonuç |
|---------|---------------|
| Konuşulan dil select (10 dil) @1440/390 | OK |
| Çeviri dili select | OK |
| Dilleri değiştir (swap) | OK |
| Aynı dil seçimi → Başlat devre dışı + mesaj | OK |
| İki yönlü çeviri anahtarı | OK |
| Mikrofon / Toplantı sekmesi anahtarları (input + etikete tıklama) | OK |
| Hiç kaynak seçili değil → doğrulama | OK |
| Tema anahtarı | not reachable: UI'da yok (UB-04); açık/koyu `colorScheme` emülasyonuyla test edildi |
| Yazı boyutu A / A+ / A++ / A+++ (aria-pressed, data-font) @1440/390 | OK |
| Çeviriyi başlat (fare, Enter) | OK |
| Başlatmayı iptal et (başlatma sırasında görünüyor) | görüntülendi; tıklanmadı (not tested) |
| Mikrofon sessize al / aç | OK |
| Sekme sesini paylaş (yeniden paylaş) | not reachable: sekme sesi açık olduğu için düğme görünmüyor |
| Canlı indir .md / .txt | OK (200, attachment, gövde dolu, indirme olayı) |
| "En yeni satıra git" | OK |
| Çeviri "Tekrar dene" | OK (tıklanıyor; bkz. Notlar) |
| Bitir ve özetle / "Bitiriliyor…" durumu | OK |
| Bitti: Dökümü indir .md / .txt | OK |
| Bitti: Özeti indir (.md) | OK |
| Özeti tekrar oluştur | OK |
| Yeni toplantı | OK |
| Banner kapat (✕) | OK (mic reddi bannerı; STT kopmada banner yok) |
| Banner "Tekrar dene" / "Yalnızca sekme sesini kullan" | OK |
| Mikrofon izni reddi yolu | OK (enjekte `NotAllowedError`) |
| Klavye: Tab sırası, görünür odak, Space ile anahtar, Enter ile başlat, Escape, bitişte odak başlığa | OK |
| 1440 / 390 / 320 px yatay taşma (kurulum, canlı, bitti) | OK (taşma yok); UB-02, UB-03 düzen kusurları |
| Konsol hataları / 4xx-5xx / isimsiz kontrol | Yok |
| STT kopma/yeniden bağlanma | UB-01 |
