import type { LanguageCode } from '@p01/shared';

/** Static UI labels of the notes exports (ARCHITECTURE §12.8). `tr` and `en` are required; others fall back to `en`. */
export interface NotesLabels {
  /** Word in the meta line of notes.md, e.g. "Toplantı notları". */
  notesWord: string;
  overview: string;
  keyPoints: string;
  /** Heading of the timeline of turning points (§22.3). */
  keyMoments: string;
  /** Plain marker in front of a moment the user bookmarked: text, never an emoji (§22.4). */
  bookmarkMarker: string;
  decisions: string;
  actionItems: string;
  openQuestions: string;
  owner: string;
  task: string;
  due: string;
  saidAt: string;
  notStated: string;
  /** Empty section marker in Markdown. */
  noneMd: string;
  /** Empty section marker in plain text. */
  noneTxt: string;
  duration: string;
  /** Lower-case labels used in the plain-text action item line. */
  ownerInline: string;
  dueInline: string;
  translatedFrom: (languageName: string) => string;
  draftNote: string;
}

const EN: NotesLabels = {
  notesWord: 'Meeting notes',
  overview: 'Overview',
  keyPoints: 'Key points',
  keyMoments: 'Key moments',
  bookmarkMarker: '[bookmark]',
  decisions: 'Decisions',
  actionItems: 'Action items',
  openQuestions: 'Open questions',
  owner: 'Owner',
  task: 'Task',
  due: 'Due',
  saidAt: 'Said at',
  notStated: 'Not stated',
  noneMd: '_None._',
  noneTxt: '(none)',
  duration: 'Duration',
  ownerInline: 'owner',
  dueInline: 'due',
  translatedFrom: (name) => `translated from ${name}`,
  draftNote: 'Draft (live notes), final notes not available',
};

const TR: NotesLabels = {
  notesWord: 'Toplantı notları',
  overview: 'Özet',
  keyPoints: 'Öne çıkanlar',
  keyMoments: 'Önemli anlar',
  bookmarkMarker: '[bookmark]',
  decisions: 'Kararlar',
  actionItems: 'Takip işleri',
  openQuestions: 'Açık sorular',
  owner: 'Sorumlu',
  task: 'İş',
  due: 'Son tarih',
  saidAt: 'Konuşma anı',
  notStated: 'Belirtilmedi',
  noneMd: '_Yok._',
  noneTxt: '(yok)',
  duration: 'Süre',
  ownerInline: 'sorumlu',
  dueInline: 'son tarih',
  translatedFrom: (name) => `${name} dilinden çevrildi`,
  draftNote: 'Taslak (canlı notlar), son notlar hazır değil',
};

const TABLE: Partial<Record<LanguageCode, NotesLabels>> = { tr: TR, en: EN };

export function notesLabels(language: LanguageCode): NotesLabels {
  return TABLE[language] ?? EN;
}
