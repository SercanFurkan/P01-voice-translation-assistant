import { GlassPanel } from '../../components/GlassPanel';

export default function HowItWorks() {
  return (
    <section className="lp-beat lp-how" data-beat="how" data-testid="beat-how" aria-labelledby="how-title">
      <h2 id="how-title">Three steps, then just talk.</h2>
      <ol className="lp-steps">
        <li className="lp-step" data-story="step">
          <GlassPanel strength="strong" className="lp-visual" aria-hidden="true">
            <span className="lp-chip">Türkçe</span>
            <span className="lp-swap">⇄</span>
            <span className="lp-chip lp-chip--jade">English</span>
          </GlassPanel>
          <h3>Choose languages</h3>
          <p>Turkish and English by default, with a swap button.</p>
        </li>
        <li className="lp-step" data-story="step">
          <GlassPanel strength="strong" className="lp-visual lp-visual--tab" aria-hidden="true">
            <span className="lp-tab-bar"><i /><i /><i /></span>
            <span className="lp-tab-body">Meeting tab</span>
            <span className="lp-tab-audio">Audio shared</span>
          </GlassPanel>
          <h3>Share the meeting tab</h3>
          <p>Add your microphone too. Works with Meet, Teams and Zoom on the web.</p>
        </li>
        <li className="lp-step" data-story="step">
          <GlassPanel strength="strong" className="lp-visual lp-visual--live" aria-hidden="true">
            <span className="lp-orig">Bütçeyi Selin onaylayacak.</span>
            <span className="lp-trans">Selin will approve the budget.</span>
          </GlassPanel>
          <h3>Read live</h3>
          <p>Subtitles follow the conversation, newest line in view.</p>
        </li>
      </ol>
    </section>
  );
}
