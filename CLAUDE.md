# P01 | Voice Translation Meeting Assistant

Bu dosyayı projedeki HER ajan (lider ve tüm takım üyeleri) otomatik okur.
Buradaki kurallar herkes için bağlayıcıdır.

## Ürün
Toplantılar için gerçek zamanlı sesli çeviri asistanı. Toplantıdaki konuşmaları
dinler, yazıya döker, seçilen dile anlık çevirir ve toplantı sonunda özet çıkarır.

### MVP (ilk sürüm) — önce bunlar bitmeli
1. Oturum başlatma: kaynak dil ve hedef dil seçimi (varsayılan: Türkçe ⇄ İngilizce).
2. Ses girişi: mikrofon + (tarayıcıda) toplantı sekmesinin sesi (Google Meet / Teams web / Zoom web).
3. Canlı transkripsiyon: konuşulanın yazısı ekranda birkaç saniye gecikmeyle akar.
4. Canlı çeviri: her cümlenin çevirisi orijinalin yanında/altında altyazı gibi görünür.
5. Kayıt: toplantı bitince orijinal + çeviri transkript dosya olarak indirilebilir (Markdown/TXT).
6. Toplantı özeti: bitişte özet, alınan kararlar ve aksiyon maddeleri (kim, ne, ne zaman).

### MVP sonrası (MVP bitmeden başlama)
- Çevirinin sesli okunması (text-to-speech).
- Konuşmacı ayrımı (speaker diarization).
- Masaüstü uygulaması (Zoom/Teams masaüstü sesini yakalamak için).
- Geçmiş toplantılar listesi.

## Teknik varsayımlar (architect gerekçesiyle değiştirebilir)
- Web uygulaması, TypeScript.
- Ses → yazı (STT): akış (streaming) destekleyen bir servis. Architect seçenekleri
  karşılaştırıp gecikme, Türkçe kalitesi ve fiyata göre birini seçer.
- Çeviri ve özet: Claude API (çeviri için hızlı/ucuz model, özet için daha güçlü model).
- API anahtarları SADECE `.env` dosyasında durur. `.env` asla commit edilmez,
  koda yazılmaz, loglanmaz. `.env.example` örnek dosyası tutulur.
- Hedef gecikme: konuşma → çeviri ekranda ≤ 3 saniye.

## Kod kuralları
- Kod, değişken adları ve kod yorumları İngilizce. Kullanıcıya raporlar Türkçe.
- Her modülün testi olur. "Bitti" = kod + test + testler geçiyor.
- Küçük, anlamlı commit'ler. `git push` YAPMA (kullanıcı kendisi yapar).
- Yeni bir bağımlılık eklerken nedenini `docs/DECISIONS.md` dosyasına bir satırla yaz.

## Takım kuralları
- Dosya sahipliği: her görevin hangi dosya/klasörlere dokunacağı görevde yazar.
  Başkasının sahip olduğu dosyayı düzenleme; gerekiyorsa sahibine mesaj at.
- Arayüzler (API şemaları, mesaj formatları) `docs/ARCHITECTURE.md`'de tanımlanır.
  Arayüzü değiştirmen gerekirse önce architect'e ve lidere mesaj at.
- Takıldığında 2 denemeden sonra lidere mesaj at; sessizce bekleme.
- Görevi bitirince görev listesinde "completed" yap ve lidere kısa rapor gönder:
  değişen dosyalar, ne yapıldı, test sonucu, açık kalan sorunlar.

## Kullanıcıyı ne zaman durdurursun
Kullanıcı süreci otomatik istiyor. Sadece şu durumlarda kullanıcıya sor:
- API anahtarı gerektiğinde (hangi servis, nereden alınır, `.env`'de hangi isimle).
- Para harcatacak veya geri alınamaz bir karar gerektiğinde.
- Her faz sonunda tek paragraflık Türkçe durum özeti ver (onay bekleme, devam et).
