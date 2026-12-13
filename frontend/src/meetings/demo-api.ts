/**
 * Demo mode only (`vite build --mode demo`): an in-memory stand-in for the session routes a reopened past meeting
 * needs (session info, notes, speakers, segments), built from the demo meetings list. Any other id and every other
 * route fall through to the real client (`npm run dev` also uses the demo auth mode, with a real backend).
 */
import type {
  LanguageCode,
  MeetingNotes,
  NotesResponse,
  SegmentsResponse,
  SessionInfoResponse,
  Speaker,
  TranscriptSegment,
} from '@p01/shared';
import { ApiClient, type ApiClientOptions } from '../net/api';
import { demoMeetings, type MockMeeting } from './mock-meetings';

const FILLER: Record<string, Array<[string, string]>> = {
  tr: [
    ['Günaydın herkese, gündemle başlayalım.', 'Good morning everyone, let us start with the agenda.'],
    ['Geçen haftaki işlerin durumunu kısaca özetleyeyim.', 'Let me briefly summarise where last week left off.'],
    ['Bütçe konusunda henüz net bir rakamımız yok.', 'We do not have a firm figure for the budget yet.'],
  ],
  en: [
    ['Good morning everyone, let us start with the agenda.', 'Günaydın herkese, gündemle başlayalım.'],
    ['Let me briefly summarise where last week left off.', 'Geçen haftaki işlerin durumunu kısaca özetleyeyim.'],
    ['We do not have a firm figure for the budget yet.', 'Bütçe konusunda henüz net bir rakamımız yok.'],
  ],
};

const idFor = (index: number): string => `seg-${String(index + 1).padStart(6, '0')}`;

function speakersFor(meeting: MockMeeting): Speaker[] {
  return meeting.speakerNames.map((name, i) => ({
    id: `spk-${i + 1}`,
    ordinal: i + 1,
    label: `Speaker ${i + 1}`,
    displayName: name,
    origin: 'diarization',
    mergedInto: null,
  }));
}

function rowsFor(meeting: MockMeeting, speakers: Speaker[]): TranscriptSegment[] {
  const hits = new Map<number, { text: string; startMs: number; language: LanguageCode }>();
  for (const hit of meeting.segments ?? []) hits.set(Number(hit.id.replace(/\D/g, '')) - 1, hit);
  const last = Math.max(11, ...hits.keys()) + 2;
  const filler = FILLER[meeting.sourceLanguage] ?? FILLER.en!;
  const rows: TranscriptSegment[] = [];
  let cursor = 0;
  for (let i = 0; i <= last; i += 1) {
    const hit = hits.get(i);
    const [fallbackText, fallbackTranslation] = filler[i % filler.length]!;
    // Keep the timeline increasing: a hit keeps its own time, filler rows follow the previous row.
    const startMs = Math.max(hit?.startMs ?? 0, cursor);
    cursor = startMs + 8_000;
    const speaker = speakers.length > 0 ? speakers[i % speakers.length] : undefined;
    rows.push({
      id: idFor(i),
      index: i,
      text: hit?.text ?? fallbackText,
      language: hit?.language ?? meeting.sourceLanguage,
      startMs,
      endMs: startMs + 5_000,
      source: 'mixed',
      translation: {
        status: 'done',
        language: meeting.targetLanguage,
        text: hit ? `(demo translation) ${hit.text}` : fallbackTranslation,
      },
      finalizedAt: new Date(Date.parse(meeting.startedAt) + startMs + 5_000).toISOString(),
      ...(speaker ? { speakerId: speaker.id } : {}),
    });
  }
  return rows;
}

export class DemoApiClient extends ApiClient {
  private readonly meetings: Map<string, MockMeeting>;

  constructor(options: ApiClientOptions = {}, meetings: MockMeeting[] = demoMeetings()) {
    super(options);
    this.meetings = new Map(meetings.map((m) => [m.sessionId, m]));
  }

  override async json<T>(method: 'GET' | 'POST' | 'PATCH', path: string, outer?: AbortSignal, payload?: unknown): Promise<T> {
    const match = /^\/sessions\/([^/]+)(?:\/(notes|segments|speakers))?$/.exec(path);
    if (method !== 'GET' || !match) return super.json<T>(method, path, outer, payload);
    const meeting = this.meetings.get(decodeURIComponent(match[1]!));
    // Only the known demo ids live in memory; any other id (e.g. a real meeting in `npm run dev`) goes to the server.
    if (!meeting) return super.json<T>(method, path, outer, payload);
    const speakers = speakersFor(meeting);
    switch (match[2]) {
      case 'segments':
        return { segments: rowsFor(meeting, speakers) } satisfies SegmentsResponse as T;
      case 'speakers':
        return { speakers } as T;
      case 'notes':
        return this.notes(meeting) as T;
      default:
        return this.info(meeting) as T;
    }
  }

  private info(meeting: MockMeeting): SessionInfoResponse {
    const id = meeting.sessionId;
    return {
      sessionId: id,
      state: 'ended',
      config: {
        sourceLanguage: meeting.sourceLanguage,
        targetLanguage: meeting.targetLanguage,
        bidirectional: meeting.bidirectional,
        notesLanguages: meeting.notesLanguages,
        audioSources: ['mic'],
        translatePartials: false,
        liveNotes: false,
        limits: { maxSessionMinutes: 240, resumeGraceMs: 60_000, liveNotesIntervalMs: 180_000 },
        services: {
          stt: { provider: 'demo', mode: 'mock' },
          translator: { model: 'demo', mode: 'mock' },
          notes: { model: 'demo', mode: 'mock' },
          liveNotes: { model: 'demo', mode: 'mock', enabled: false },
        },
      } as SessionInfoResponse['config'],
      startedAt: meeting.startedAt,
      endedAt: meeting.endedAt,
      durationMs: meeting.durationMs,
      segmentCount: meeting.segmentCount,
      notes: {
        variants: meeting.notesLanguages.map((language) => ({
          language,
          origin: 'generated' as const,
          status: 'ready' as const,
          error: null,
        })),
      },
      downloads: {
        markdown: `/api/sessions/${id}/transcript?format=md`,
        text: `/api/sessions/${id}/transcript?format=txt`,
        notes: `/api/sessions/${id}/notes?format=md`,
      },
      title: meeting.title,
    };
  }

  private notes(meeting: MockMeeting): NotesResponse {
    const language = meeting.notesLanguages[0] ?? meeting.sourceLanguage;
    const notes: MeetingNotes = {
      sessionId: meeting.sessionId,
      kind: 'final',
      language,
      origin: 'generated',
      translatedFrom: null,
      title: meeting.title ?? 'Demo meeting',
      overview: 'A short demo summary of the meeting.',
      keyPoints: [{ text: 'First demo key point', sourceSegmentIds: [idFor(3)] }],
      decisions: [],
      actionItems: [],
      openQuestions: [],
      coveredSegmentCount: meeting.segmentCount,
      generatedAt: meeting.endedAt ?? meeting.startedAt,
      model: 'demo',
    };
    const info = this.info(meeting).notes;
    return { notes: info, finalNotes: meeting.notesLanguages.length > 0 ? [notes] : [], liveNotes: null };
  }
}
