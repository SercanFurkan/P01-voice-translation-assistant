import { createContext, useContext, type ReactNode } from 'react';
import { SpeakersContext } from '../speakers/speakers-context';
import { useMeeting, type Meeting } from '../state/use-meeting';
import type { MeetingServices } from '../state/services';
import { LeaveDialog } from './leave-dialog';
import { useLeaveGuard } from './use-leave-guard';
import { useSessionRoute } from './use-session-route';

const MeetingContext = createContext<Meeting | null>(null);
const ServicesContext = createContext<MeetingServices | null>(null);

export interface MeetingProviderProps {
  services: MeetingServices;
  children: ReactNode;
}

/**
 * Owns the one `useMeeting` instance. Mounted in the /app layout route, so moving between
 * routes never tears down capture or the WebSocket. It also keeps the URL in step with the
 * meeting (setup to meeting route) and asks before an in-app navigation ends a live meeting.
 */
export function MeetingProvider({ services, children }: MeetingProviderProps) {
  const meeting = useMeeting(services);
  return (
    <ServicesContext.Provider value={services}>
      <MeetingContext.Provider value={meeting}>
        <SpeakersContext.Provider value={meeting.speakers}>
          <RouteLifecycle />
          {children}
        </SpeakersContext.Provider>
      </MeetingContext.Provider>
    </ServicesContext.Provider>
  );
}

function RouteLifecycle() {
  useSessionRoute();
  const guard = useLeaveGuard();
  return guard.blocked ? <LeaveDialog onConfirm={guard.confirm} onCancel={guard.cancel} /> : null;
}

export function useMeetingContext(): Meeting {
  const meeting = useContext(MeetingContext);
  if (!meeting) throw new Error('useMeetingContext must be used inside MeetingProvider');
  return meeting;
}

/** The injected services (browser capability checks for the setup screen). */
export function useMeetingServices(): MeetingServices {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('useMeetingServices must be used inside MeetingProvider');
  return services;
}
