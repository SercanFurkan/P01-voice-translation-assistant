import { useRef } from 'react';
import ReflectiveCard from '../../components/reflective-card/ReflectiveCard';
import { WARM_SILVER } from '../../components/reflective-card/presets';
import { useWorksMotion } from '../card-motion';
import meetLogo from '../assets/logos/google-meet.svg';
import teamsLogo from '../assets/logos/microsoft-teams.svg';
import zoomLogo from '../assets/logos/zoom.svg';

export const MEETING_APPS = [
  { name: 'Google Meet', logo: meetLogo, host: 'meet.google.com' },
  { name: 'Microsoft Teams', logo: teamsLogo, host: 'teams.microsoft.com' },
  { name: 'Zoom (web)', logo: zoomLogo, host: 'app.zoom.us' },
] as const;

/** Real brand marks in miniature browser tabs: Minuvo listens to the tab, no bot joins. */
export default function WorksWith() {
  const ref = useRef<HTMLElement>(null);
  useWorksMotion(ref);
  return (
    <section ref={ref} className="lp-works" data-beat="works" data-testid="beat-works" aria-labelledby="works-title">
      <div className="lp-works__inner">
        <div className="lp-works__head" data-reveal>
          <h2 id="works-title">Works where you already meet.</h2>
          <p className="lp-works__lede">
            Minuvo captures the audio of your meeting tab in Chrome or Edge. No bot joins the call. Use it as a Chrome extension or
            right in your browser.
          </p>
        </div>
        <ul className="lp-works__modes" aria-label="Two ways to use Minuvo">
          <li>
            <strong>As a Chrome extension</strong>
            <span>A side panel opens inside your meeting tab.</span>
          </li>
          <li>
            <strong>Right in your browser</strong>
            <span>Open the web app and pick the meeting tab as the audio source.</span>
          </li>
        </ul>
        <ul className="lp-works__tabs" aria-label="Supported meeting apps">
          {MEETING_APPS.map((app) => (
            <li key={app.name} className="lp-slot">
              <ReflectiveCard {...WARM_SILVER} className="lp-tab">
                <div className="lp-tab__bar" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                  <span>{app.host}</span>
                </div>
                <div className="lp-tab__body">
                  <img className="lp-tab__logo" src={app.logo} alt="" />
                  <p className="lp-tab__name">{app.name}</p>
                  <p className="lp-tab__wave" aria-hidden="true">
                    {Array.from({ length: 18 }, (_, i) => (
                      <i key={i} style={{ ['--h' as string]: `${30 + ((i * 37) % 60)}%`, ['--d' as string]: `${(i % 6) * 0.12}s` }} />
                    ))}
                  </p>
                </div>
              </ReflectiveCard>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
