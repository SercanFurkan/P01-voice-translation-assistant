import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { CaptureError } from '../src/audio/capture';
import { MeetingProvider } from '../src/meeting/meeting-context';
import SetupPage from '../src/pages/SetupPage';
import { FakeWebSocket } from './fake-websocket';
import { startedMessage } from './fixtures';
import { chromium, harness, type Harness } from './meeting-harness';

function renderSetup(h: Harness) {
  const router = createMemoryRouter(
    [
      {
        path: '/app',
        element: (
          <MeetingProvider services={h.services}>
            <main />
          </MeetingProvider>
        ),
      },
      {
        path: '/app/new',
        element: (
          <MeetingProvider services={h.services}>
            <SetupPage />
          </MeetingProvider>
        ),
      },
      { path: '/app/meeting/:sessionId', element: <p>meeting route</p> },
    ],
    { initialEntries: ['/app/new'] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const source = () => screen.getByLabelText('Spoken language') as HTMLSelectElement;
const target = () => screen.getByLabelText('Translate into') as HTMLSelectElement;
const startButton = () => screen.getByRole('button', { name: /Start meeting/ });

beforeEach(() => {
  FakeWebSocket.reset();
  localStorage.clear();
});

describe('SetupPage', () => {
  it('defaults to Turkish and English, bidirectional, microphone on', async () => {
    renderSetup(harness());
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    expect(source().value).toBe('tr');
    expect(target().value).toBe('en');
    expect((screen.getByRole('checkbox', { name: /Two-way translation/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('checkbox', { name: /Microphone/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('checkbox', { name: /Meeting tab/ }) as HTMLInputElement).checked).toBe(false);
  });

  it('shows a loading state until the server settings arrive', async () => {
    renderSetup(harness());
    expect((startButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Loading meeting settings/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(/Loading meeting settings/)).toBeNull());
  });

  it('swaps the two languages', async () => {
    renderSetup(harness());
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Swap languages' }));
    expect(source().value).toBe('en');
    expect(target().value).toBe('tr');
  });

  it('blocks starting with the same language on both sides and says why', async () => {
    renderSetup(harness());
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(target(), { target: { value: 'tr' } });
    expect((startButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Pick two different languages.')).toBeTruthy();
  });

  it('offers the notes language choices for the pair', async () => {
    renderSetup(harness());
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    const group = screen.getByRole('radiogroup', { name: 'Notes language' });
    const turkish = within(group).getByRole('radio', { name: 'Turkish' }) as HTMLInputElement;
    expect(turkish.checked).toBe(true);
    fireEvent.click(within(group).getByRole('radio', { name: 'Both languages' }));
    expect((within(group).getByRole('radio', { name: 'Both languages' }) as HTMLInputElement).checked).toBe(true);
  });

  it('Start calls the engine once with the chosen values and keeps the URL until the session is live', async () => {
    const h = harness();
    const router = renderSetup(h);
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(target(), { target: { value: 'de' } });
    const button = startButton();
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(h.capture.start).toHaveBeenCalledTimes(1));
    expect(h.capture.start).toHaveBeenCalledWith({ mic: true, tab: false });
    await waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    expect(router.state.location.pathname).toBe('/app/new');
    // Busy while starting, with a way out.
    expect(screen.getByRole('button', { name: /Starting/ }).getAttribute('aria-busy')).toBe('true');
    expect(screen.getByRole('button', { name: 'Cancel start' })).toBeTruthy();

    act(() => FakeWebSocket.last.open());
    const start = FakeWebSocket.last.jsonSent.find((m) => m.type === 'session.start') as unknown as {
      config: { targetLanguage: string };
    };
    expect(start.config.targetLanguage).toBe('de');
    act(() => FakeWebSocket.last.receive(startedMessage));
    await waitFor(() => expect(router.state.location.pathname).toBe('/app/meeting/s1'));
  });

  it('remembers the last choices', async () => {
    const h = harness();
    renderSetup(h);
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.change(target(), { target: { value: 'fr' } });
    fireEvent.click(startButton());
    await waitFor(() => expect(h.capture.start).toHaveBeenCalled());
    expect(localStorage.getItem('p01.settings.v1')).toContain('"targetLanguage":"fr"');
  });

  it('microphone denied: stays on /app/new with a readable error and a way to try again', async () => {
    const h = harness({
      captureStart: async () => {
        throw new CaptureError({ code: 'AUDIO_PERMISSION_DENIED', message: 'denied', retryable: true });
      },
    });
    const router = renderSetup(h);
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(startButton());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Microphone access was blocked');
    expect(router.state.location.pathname).toBe('/app/new');
    // Form is usable again.
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(within(alert).getByRole('button', { name: 'Use tab audio only' })).toBeTruthy();
  });

  it('"Use tab audio only" restarts with the microphone off and the tab on', async () => {
    let calls = 0;
    const h = harness({
      captureStart: async () => {
        calls += 1;
        if (calls === 1) {
          throw new CaptureError({ code: 'AUDIO_PERMISSION_DENIED', message: 'denied', retryable: true });
        }
        return { active: { mic: false, tab: true }, issues: [] };
      },
    });
    renderSetup(h);
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(startButton());
    fireEvent.click(await screen.findByRole('button', { name: 'Use tab audio only' }));
    await waitFor(() => expect(h.capture.start).toHaveBeenCalledTimes(2));
    expect(h.capture.start).toHaveBeenLastCalledWith({ mic: false, tab: true });
  });

  it('shows a retry when the settings cannot be loaded and reloads them', async () => {
    const h = harness();
    h.api.getConfig.mockRejectedValueOnce(new Error('offline'));
    renderSetup(h);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Could not reach the server');
    fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(h.api.getConfig).toHaveBeenCalledTimes(2));
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('explains the browser prompts for the sources that are on', async () => {
    renderSetup(harness());
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByText(/Microphone access: choose/)).toBeTruthy();
    expect(screen.queryByText(/pick the meeting tab/i)).toBeNull();
    fireEvent.click(screen.getByRole('checkbox', { name: /Meeting tab/ }));
    expect(screen.getAllByText(/pick the meeting tab/i).length).toBeGreaterThan(0);
    expect(screen.getByText('Use headphones to avoid echo.')).toBeTruthy();
  });

  it('browser without tab audio: the tab option is disabled and explained', async () => {
    renderSetup(harness({ browser: { ...chromium, chromium: false, canCaptureTab: false } }));
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    expect((screen.getByRole('checkbox', { name: /Meeting tab/ }) as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText('Tab audio needs Chrome or Edge on a computer.')).toBeTruthy();
  });

  it('insecure context: warns and blocks starting', async () => {
    renderSetup(harness({ browser: { chromium: true, canCaptureMic: false, canCaptureTab: false, secureContext: false } }));
    await waitFor(() => expect(screen.queryByText(/Loading meeting settings/)).toBeNull());
    expect(screen.getByText('No audio source is available in this browser.')).toBeTruthy();
    expect(screen.getByText('Open the app on localhost or HTTPS to share audio.')).toBeTruthy();
    expect((startButton() as HTMLButtonElement).disabled).toBe(true);
  });

  it('needs at least one audio source', async () => {
    renderSetup(harness());
    await waitFor(() => expect((startButton() as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('checkbox', { name: /Microphone/ }));
    expect((startButton() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Turn on at least one audio source.')).toBeTruthy();
  });
});
