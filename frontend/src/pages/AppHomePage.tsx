import { useAuth } from '../auth/auth-context';
import { GlassPanel } from '../components/GlassPanel';
import { Icon } from '../components/Icon';
import { ExtensionCard } from '../extension-card/ExtensionCard';
import { ButtonLink } from '../meeting/button-link';
import { useMeetingContext } from '../meeting/meeting-context';
import { meetingPath } from '../meeting/use-session-route';
import './app.css';

const STEPS = [
  { icon: 'languages', text: 'Pick the two languages of your meeting.' },
  { icon: 'app-window', text: 'Share the meeting tab or use your microphone.' },
  { icon: 'file-text', text: 'Read along live, then keep the notes.' },
] as const;

export default function AppHomePage() {
  const { user } = useAuth();
  const { state } = useMeetingContext();
  const firstName = user?.name.trim().split(/\s+/)[0] ?? '';
  const running = state.phase === 'live' || state.phase === 'starting' || state.phase === 'ending';
  const finished = (state.phase === 'ended' || state.phase === 'failed') && state.sessionId !== null;

  return (
    <div className="home">
      <section className="home__intro" aria-labelledby="home-title">
        <h1 id="home-title" className="home__title">
          {firstName ? `Hi, ${firstName}` : 'Hi there'}
        </h1>
        <p className="home__lead">Follow a meeting in two languages, then leave with the decisions and who does what.</p>
        <div className="home__actions">
          {running && state.sessionId ? (
            <ButtonLink to={meetingPath(state.sessionId)} variant="primary" size="lg">
              <Icon name="arrow-right" size={20} />
              Return to meeting
            </ButtonLink>
          ) : (
            <ButtonLink to="/app/new" variant="primary" size="lg">
              <Icon name="plus" size={20} />
              New meeting
            </ButtonLink>
          )}
          {finished && state.sessionId ? (
            <ButtonLink to={meetingPath(state.sessionId)} variant="secondary" size="lg">
              <Icon name="file-text" size={20} />
              Last meeting notes
            </ButtonLink>
          ) : null}
        </div>
        <ol className="home__steps" aria-label="How a meeting goes">
          {STEPS.map((step, index) => (
            <li key={step.text}>
              <span className="home__step-icon" aria-hidden="true">
                <Icon name={step.icon} size={18} />
              </span>
              <span>
                <span className="visually-hidden">Step {index + 1}: </span>
                {step.text}
              </span>
            </li>
          ))}
        </ol>
      </section>

      <GlassPanel as="section" strength="strong" className="home__past" aria-labelledby="past-title">
        <h2 id="past-title" className="home__past-title">
          Past meetings
        </h2>
        <div className="home__empty">
          <span className="home__empty-icon" aria-hidden="true">
            <Icon name="clock" size={22} />
          </span>
          <p className="home__empty-title">Your past meetings will show up here</p>
          <p className="home__empty-hint">When a meeting ends, it is saved here with its transcript and notes.</p>
        </div>
        <ButtonLink to="/app/meetings" variant="secondary" className="home__past-link">
          Open past meetings
        </ButtonLink>
      </GlassPanel>

      <ExtensionCard />
    </div>
  );
}
