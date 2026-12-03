import type { LanguageCode } from '@p01/shared';
import type { ExportDocument, ExportNoteItem, ExportNotesBlock } from '../../export/doc-model';
import { escapeHtml as esc } from '../../export/html/escape';

/** Strings of the email around the notes (the notes sections reuse the §12.8 notes labels). `tr` and `en`; others use `en`. */
interface EmailStrings {
  subject: (title: string) => string;
  attachments: string;
  sentBy: (owner: string) => string;
  consent: (version: string | null) => string;
  misuse: string;
  transcriptOnly: string;
}

const STRINGS: Partial<Record<LanguageCode, EmailStrings>> = {
  tr: {
    subject: (t) => `Toplantı notları: ${t}`,
    attachments: 'Ekler',
    sentBy: (o) => `${o} tarafından Minuvo ile gönderildi`,
    consent: (v) => `Kayıt bildirimi sürümü: ${v ?? 'kaydedilmedi'}`,
    misuse: 'Kötüye kullanımı bildir',
    transcriptOnly: 'Toplantı dökümü ektedir.',
  },
  en: {
    subject: (t) => `Meeting notes: ${t}`,
    attachments: 'Attachments',
    sentBy: (o) => `Sent by ${o} using Minuvo`,
    consent: (v) => `Recording notice version: ${v ?? 'none recorded'}`,
    misuse: 'Report misuse',
    transcriptOnly: 'The meeting transcript is attached.',
  },
};

export const emailStrings = (lang: LanguageCode): EmailStrings => STRINGS[lang] ?? STRINGS.en!;

export interface EmailContentInput {
  /** Document of the chosen language with the notes only: the transcript is never part of the body. */
  doc: ExportDocument;
  lang: LanguageCode;
  /** The owner's own words, one paragraph. */
  message?: string;
  /** Overrides the localised default subject. */
  subject?: string;
  ownerName: string;
  /** Consent notice version of the session, or null. */
  noticeVersion: string | null;
  /** `<public base>/report-misuse` */
  reportUrl: string;
  attachmentNames: readonly string[];
}

export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

const itemText = (i: ExportNoteItem): string => (i.time ? `${i.text} [${i.time}]` : i.text);
const none = (b: ExportNotesBlock): string => b.labels.noneMd.replace(/_/g, '');

function notesHtml(b: ExportNotesBlock): string {
  const l = b.labels;
  const list = (items: readonly ExportNoteItem[]): string =>
    items.length === 0 ? `<p style="color:#666">${esc(none(b))}</p>` : `<ul>${items.map((i) => `<li>${esc(itemText(i))}</li>`).join('')}</ul>`;
  const actions =
    b.actionItems.length === 0
      ? `<p style="color:#666">${esc(none(b))}</p>`
      : `<ul>${b.actionItems.map((a) => `<li><strong>${esc(a.owner)}</strong> — ${esc(a.task)} — ${esc(a.due)}</li>`).join('')}</ul>`;
  return [
    `<div lang="${esc(b.language)}" dir="${esc(b.dir)}">`,
    `<p style="color:#666;font-size:13px">${b.metaParts.map(esc).join(' · ')}</p>`,
    `<h2 style="font-size:16px">${esc(l.overview)}</h2>`,
    b.overview === '' ? `<p style="color:#666">${esc(none(b))}</p>` : `<p>${esc(b.overview).replace(/\n/g, '<br>')}</p>`,
    `<h2 style="font-size:16px">${esc(l.keyPoints)}</h2>${list(b.keyPoints)}`,
    `<h2 style="font-size:16px">${esc(l.decisions)}</h2>${list(b.decisions)}`,
    `<h2 style="font-size:16px">${esc(l.actionItems)}</h2>${actions}`,
    `<h2 style="font-size:16px">${esc(l.openQuestions)}</h2>${list(b.openQuestions)}`,
    '</div>',
  ].join('\n');
}

function notesText(b: ExportNotesBlock): string[] {
  const l = b.labels;
  const lines = (items: readonly ExportNoteItem[]): string[] => (items.length === 0 ? [`(${none(b)})`] : items.map((i) => `- ${itemText(i)}`));
  return [
    b.metaParts.join(' · '),
    '',
    l.overview.toUpperCase(),
    b.overview === '' ? `(${none(b)})` : b.overview,
    '',
    l.keyPoints.toUpperCase(),
    ...lines(b.keyPoints),
    '',
    l.decisions.toUpperCase(),
    ...lines(b.decisions),
    '',
    l.actionItems.toUpperCase(),
    ...(b.actionItems.length === 0 ? [`(${none(b)})`] : b.actionItems.map((a) => `- ${a.owner} — ${a.task} — ${a.due}`)),
    '',
    l.openQuestions.toUpperCase(),
    ...lines(b.openQuestions),
  ];
}

/** HTML and plain-text alternative of the share email (ARCHITECTURE §19.3). No remote images, no tracking pixels, no scripts. */
export function renderEmail(input: EmailContentInput): EmailContent {
  const s = emailStrings(input.lang);
  const { doc } = input;
  // The title comes from the notes generator: never let it break the header (CR/LF, control characters, line separators).
  const cleanTitle = doc.title.replace(new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]+', 'g'), ' ').replace(/\s+/g, ' ').trim();
  const subject = input.subject ?? s.subject(cleanTitle.slice(0, 150));
  const footerLines = [s.sentBy(input.ownerName), s.consent(input.noticeVersion)];

  const html = [
    '<!DOCTYPE html>',
    `<html lang="${esc(doc.language)}" dir="${esc(doc.dir)}">`,
    '<head><meta charset="utf-8">',
    `<title>${esc(subject)}</title></head>`,
    '<body style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1a1a1a;max-width:640px;margin:0 auto;padding:16px">',
    `<h1 style="font-size:20px">${esc(doc.title)}</h1>`,
    ...(input.message ? [`<p>${esc(input.message)}</p>`] : []),
    ...(doc.notes.length === 0 ? [`<p>${esc(s.transcriptOnly)}</p>`] : doc.notes.map(notesHtml)),
    ...(input.attachmentNames.length > 0 ? [`<p><strong>${esc(s.attachments)}:</strong> ${input.attachmentNames.map(esc).join(', ')}</p>`] : []),
    '<hr style="border:none;border-top:1px solid #ddd;margin:24px 0 12px">',
    `<p style="color:#666;font-size:12px">${footerLines.map(esc).join('<br>')}<br><a href="${esc(input.reportUrl)}">${esc(s.misuse)}</a></p>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');

  const text = [
    doc.title,
    '='.repeat(Math.min(doc.title.length, 72)),
    '',
    ...(input.message ? [input.message, ''] : []),
    ...(doc.notes.length === 0 ? [s.transcriptOnly] : doc.notes.flatMap((b) => [...notesText(b), ''])),
    ...(input.attachmentNames.length > 0 ? [`${s.attachments}: ${input.attachmentNames.join(', ')}`, ''] : []),
    '--',
    ...footerLines,
    `${s.misuse}: ${input.reportUrl}`,
    '',
  ].join('\n');

  return { subject, html, text };
}
