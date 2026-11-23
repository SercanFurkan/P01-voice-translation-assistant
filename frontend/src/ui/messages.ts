import type { ErrorInfo, LanguageCode, LanguageInfo } from '@p01/shared';
import { copy, languageNames } from './copy';

export type Severity = 'info' | 'warning' | 'error';
export type NoticeAction = Exclude<keyof typeof copy.actions, 'dismiss'>;

export interface NoticeText {
  severity: Severity;
  title: string;
  body: string;
  actions: NoticeAction[];
}

function notice(severity: Severity, title: string, body: string, actions: NoticeAction[] = []): NoticeText {
  return { severity, title, body, actions };
}

export function describeError(error: ErrorInfo, fatal = false): NoticeText {
  switch (error.code) {
    case 'AUDIO_PERMISSION_DENIED':
      return notice('error', 'Mikrofon izni engellendi', 'Adres çubuğundaki site ayarlarından mikrofona izin verip tekrar deneyin. macOS kullanıyorsanız Sistem Ayarları › Gizlilik ve Güvenlik › Mikrofon bölümündeki izni de kontrol edin.', ['retry', 'tab-only']);
    case 'AUDIO_DEVICE_NOT_FOUND':
      return notice('error', 'Mikrofon bulunamadı', 'Bir mikrofon bağlayıp tekrar deneyin veya sekme sesiyle devam edin.', ['retry', 'tab-only']);
    case 'AUDIO_CAPTURE_FAILED':
      return notice('error', 'Ses alınamadı', 'Ses kaynağınızı ve tarayıcı izinlerini kontrol edip tekrar deneyin.', ['retry']);
    case 'TAB_AUDIO_NOT_SHARED':
      return notice('warning', 'Toplantı sekmesinden ses alınmıyor', copy.setup.tabInstruction, ['reshare']);
    case 'TAB_AUDIO_ENDED':
      return notice('warning', 'Sekme paylaşımı durdu', 'Katılımcıları takip etmeye devam etmek için toplantı sekmesinin sesini tekrar paylaşın.', ['reshare']);
    case 'BROWSER_UNSUPPORTED':
      return notice('info', 'Sekme sesi bu tarayıcıda kullanılamıyor', copy.setup.browser);
    case 'CONNECTION_LOST':
      return fatal
        ? notice('error', 'Bağlantı kesildi', 'Bağlantı yeniden kurulamadı. Oturum dökümünü kaydetmek için indirme seçeneklerini kullanın.', ['new-session'])
        : notice('warning', 'Bağlantı kesildi', 'Yeniden bağlanılıyor. Ses kısa süreliğine tarayıcıda bekletiliyor.');
    case 'SESSION_NOT_FOUND':
    case 'RESUME_REJECTED':
      return notice('error', 'Sunucudaki oturuma ulaşılamadı', 'Ekranda kalan dökümü inceleyebilir ve indirme bağlantıları varsa dökümü kaydedebilirsiniz.', ['new-session']);
    case 'SESSION_ENDED':
      return notice('info', 'Bu oturum zaten sona erdi', 'Devam etmek için yeni bir toplantı başlatın.', ['new-session']);
    case 'SESSION_LIMIT_REACHED':
      return notice('error', 'Etkin toplantı sınırına ulaşıldı', 'Başka bir oturumu bitirip tekrar deneyin.', ['retry']);
    case 'UNSUPPORTED_LANGUAGE':
      return notice('error', 'Dil desteklenmiyor', 'Başka bir dil çifti seçip tekrar deneyin.', ['retry']);
    case 'UNSUPPORTED_PROTOCOL_VERSION':
    case 'INVALID_AUDIO_FORMAT':
      return notice('error', 'Uygulama sunucuyla uyumlu değil', 'Güncel sürümü yüklemek için sayfayı yenileyin.', ['reload']);
    case 'STT_AUTH_FAILED':
      return notice('error', 'Konuşma tanıma hizmetine erişilemedi', 'Sunucudaki konuşma tanıma hizmetinin erişim ayarlarını kontrol edin.');
    case 'STT_QUOTA_EXCEEDED':
      return notice('error', 'Konuşma tanıma kotası doldu', 'Konuşma tanıma sağlayıcısındaki hesabın kullanım durumunu kontrol edin.');
    case 'STT_UNAVAILABLE':
    case 'STT_STREAM_DROPPED':
    case 'STT_RATE_LIMITED':
      return notice('warning', 'Konuşma tanıma geçici olarak kesildi', 'Hizmete yeniden bağlanılırken döküm bir süre güncellenmeyebilir.');
    case 'STT_BAD_REQUEST':
      return notice('error', 'Konuşma tanıma başlatılamadı', 'Ses kaynaklarını kontrol edip yeni bir toplantı başlatın.', ['retry', 'new-session']);
    case 'TRANSLATION_FAILED':
    case 'TRANSLATION_TIMEOUT':
    case 'TRANSLATION_RATE_LIMITED':
      return notice('warning', 'Bazı çeviriler gecikebilir', 'Orijinal metin görünmeye devam eder. Başarısız çevirileri satırdan yeniden deneyebilirsiniz.');
    case 'LLM_AUTH_FAILED':
      return notice('error', 'Çeviri hizmetine erişilemedi', 'Dökümü takip edebilirsiniz. Çeviri hizmetinin erişim ayarlarını kontrol edin.');
    case 'AUDIO_BUFFER_OVERFLOW':
      return notice('warning', 'Sesin bir kısmı atlandı', 'Bağlantı yavaşladığı için dökümde birkaç saniye eksik olabilir.');
    case 'STORAGE_FAILED':
      return notice('warning', 'Döküm diske kaydedilemedi', 'Bir kopyasını saklamak için dökümü indirin.');
    case 'INVALID_STATE':
    case 'NOT_FOUND':
      return notice('warning', 'İşlem tamamlanamadı', 'Oturumun durumunu kontrol edip tekrar deneyin.');
    default:
      return notice(fatal ? 'error' : 'warning', 'İşlem tamamlanamadı', 'Bağlantınızı kontrol edip tekrar deneyin.', ['retry']);
  }
}

export function describeTranslationFailure(error: ErrorInfo | undefined): { text: string; retryable: boolean } {
  if (error?.code === 'TRANSLATION_REFUSED') return { text: copy.transcript.refused, retryable: false };
  return { text: copy.transcript.unavailable, retryable: error?.retryable !== false };
}

export interface NotesErrorText {
  title: string;
  body: string;
  retryable: boolean;
}

export function describeNotesError(error: ErrorInfo | null, languageName?: string): NotesErrorText {
  switch (error?.code) {
    case 'TRANSCRIPT_EMPTY':
      return { title: 'Not çıkarılacak konuşma yok', body: 'Bu oturumda yazıya dökülen konuşma bulunamadı.', retryable: false };
    case 'NOTES_TIMEOUT':
      return { title: 'Notlar zamanında tamamlanamadı', body: 'Dökümü indirebilir veya notları yeniden oluşturabilirsiniz.', retryable: true };
    case 'NOTES_REFUSED':
      return { title: 'Bu döküm için not oluşturulamadı', body: 'Toplantı dökümünü inceleyebilir veya indirebilirsiniz.', retryable: false };
    case 'NOTES_TRANSLATION_FAILED':
      return {
        title: languageName ? `${languageName} notlar hazırlanamadı` : 'Notlar çevrilemedi',
        body: 'Diğer dildeki notlar etkilenmedi. Tekrar deneyebilirsiniz.',
        retryable: true,
      };
    case 'LLM_AUTH_FAILED':
      return { title: 'Not hizmetine erişilemedi', body: 'Hizmetin erişim ayarlarını kontrol edip tekrar deneyin.', retryable: true };
    default:
      return { title: 'Notlar oluşturulamadı', body: 'Toplantı dökümünü inceleyebilir veya indirebilirsiniz.', retryable: error?.retryable ?? false };
  }
}

export function endReasonText(
  reason: 'user' | 'resume_timeout' | 'max_duration' | 'server_shutdown' | 'error' | null,
): string | null {
  switch (reason) {
    case 'resume_timeout':
      return 'Bağlantı uzun süre kurulamadığı için toplantı otomatik olarak sona erdi.';
    case 'max_duration':
      return 'Azami süreye ulaşıldığı için toplantı otomatik olarak sona erdi.';
    case 'server_shutdown':
      return 'Sunucu durdurulduğu için toplantı sona erdi.';
    case 'error':
      return 'Toplantı bir hata nedeniyle sona erdi.';
    default:
      return null;
  }
}

export function languageLabel(code: LanguageCode | null, languages?: readonly LanguageInfo[]): string {
  if (!code) return copy.transcript.unknownLanguage;
  return languageNames[code] ?? languages?.find((item) => item.code === code)?.nativeName ?? code.toUpperCase();
}
