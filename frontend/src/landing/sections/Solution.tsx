import { GlassPanel } from '../../components/GlassPanel';

const lines = [
  { tr: 'Taslağı cuma günü gözden geçirelim.', en: "Let's review the draft on Friday." },
  { tr: 'Bütçeyi Selin onaylayacak.', en: 'Selin will approve the budget.' },
];

export default function Solution() {
  return (
    <section className="lp-beat lp-solution" data-beat="solution" data-testid="beat-solution" aria-labelledby="solution-title">
      <h2 id="solution-title">Original first. Translation right under it.</h2>
      <GlassPanel strength="strong" className="lp-stack">
        {lines.map((l) => (
          <div className="lp-stack__item" key={l.tr}>
            <p lang="tr" className="lp-orig" data-story="sol-original">{l.tr}</p>
            <p lang="en" className="lp-trans" data-story="sol-translation">{l.en}</p>
          </div>
        ))}
        <span className="lp-latency" data-story="sol-label">≤ 3 s</span>
      </GlassPanel>
      <p className="lp-note">From speech to subtitle, while the person is still talking.</p>
    </section>
  );
}
