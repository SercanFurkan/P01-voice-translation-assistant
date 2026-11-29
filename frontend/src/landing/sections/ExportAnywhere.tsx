import { GlassPanel } from '../../components/GlassPanel';
import notebookLogo from '../assets/logos/notebook-lm.svg';
import notionLogo from '../assets/logos/notion-icon.svg';
import { PdfPreview } from './Features';

function MarkdownPreview() {
  return (
    <pre className="lp-md" aria-hidden="true">
      <span className="lp-md__h"># Budget review</span>
      {'\n'}
      <span className="lp-md__h">## Decisions</span>
      {'\n'}- Draft review moves to Friday{'\n'}
      <span className="lp-md__h">## Action items</span>
      {'\n'}- [ ] Selin: approve the budget
    </pre>
  );
}

function NotionPreview() {
  return (
    <div className="lp-np" aria-hidden="true">
      <img className="lp-np__logo" src={notionLogo} alt="" />
      <p className="lp-np__h1">Budget review</p>
      <p className="lp-np__h2">Action items</p>
      <p className="lp-np__todo">
        <i />
        Selin: approve the budget, Friday
      </p>
      <p className="lp-np__h2">Decisions</p>
      <div className="lp-np__table">
        <b>Topic</b>
        <b>Owner</b>
        <span>Draft</span>
        <span>Lukas</span>
        <span>Budget</span>
        <span>Selin</span>
      </div>
    </div>
  );
}

function NotebookPreview() {
  return (
    <div className="lp-nb" aria-hidden="true">
      <img className="lp-nb__logo" src={notebookLogo} alt="" />
      <p className="lp-nb__title">Sources</p>
      <p className="lp-nb__src">
        <i />
        <span className="lp-nb__bar" />
      </p>
      <p className="lp-nb__src lp-nb__src--new">
        <i />
        <span>minuvo-notes-2026-11-29.md</span>
      </p>
      <p className="lp-nb__src">
        <i />
        <span className="lp-nb__bar lp-nb__bar--short" />
      </p>
    </div>
  );
}

export const EXPORT_TARGETS = [
  { id: 'pdf', title: 'PDF', caption: 'A designed A4 page with the notes and the full transcript.', Preview: PdfPreview },
  { id: 'md', title: 'Markdown', caption: 'A plain .md file for any notes tool you already use.', Preview: MarkdownPreview },
  {
    id: 'notion',
    title: 'Notion',
    caption: 'Copy the notes, then paste them into a page. Headings, to-dos and tables come with them.',
    Preview: NotionPreview,
  },
  { id: 'notebooklm', title: 'NotebookLM', caption: 'Download the notes file and add it as a source.', Preview: NotebookPreview },
] as const;

/** A row of export targets, each with a small preview. Copy stays honest: no sync, no API connection. */
export default function ExportAnywhere() {
  return (
    <section className="lp-export-row" data-beat="export" data-testid="beat-export" aria-labelledby="export-title">
      <div className="lp-export-row__inner">
        <div className="lp-works__head" data-reveal>
          <h2 id="export-title">Send your notes anywhere.</h2>
          <p className="lp-works__lede">Four ways out when the meeting ends. You decide where the notes live.</p>
        </div>
        <ul className="lp-targets" aria-label="Export options">
          {EXPORT_TARGETS.map(({ id, title, caption, Preview }) => (
            <li key={id} data-reveal>
              <GlassPanel strength="strong" className="lp-target" data-target={id}>
                <div className="lp-target__preview">
                  <Preview />
                </div>
                <h3>{title}</h3>
                <p>{caption}</p>
              </GlassPanel>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
