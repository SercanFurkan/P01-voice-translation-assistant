import { useEffect, useId, useRef, useState } from 'react';
import { Link, Outlet } from 'react-router';
import { useAuth } from '../auth/auth-context';
import { Icon } from '../components/Icon';
import { Logo } from '../components/Logo';
import { StatusChip } from '../components/StatusChip';
import { copy } from '../copy/copy';
import { LeaveDialog } from '../meeting/leave-dialog';
import { useMeetingContext } from '../meeting/meeting-context';
import './app.css';

function UserMenu({ name, email, canPair, onLogout }: { name: string; email: string; canPair: boolean; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  useEffect(() => {
    if (open) root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [open]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <div className="app-menu" ref={root}>
      <button
        ref={trigger}
        type="button"
        className="app-menu__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="app-menu__avatar" aria-hidden="true">
          {name.trim().charAt(0).toUpperCase() || '?'}
        </span>
        <span className="app-menu__name">{name}</span>
        <Icon name="chevron-down" size={16} />
      </button>
      {open ? (
        <div
          id={menuId}
          role="menu"
          aria-label="Account"
          className="app-menu__panel"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              close();
            }
          }}
        >
          <p className="app-menu__email">{email}</p>
          <Link to="/app/meetings" role="menuitem" className="app-menu__item" onClick={() => setOpen(false)}>
            <Icon name="clock" size={18} />
            {copy.meetings.menuItem}
          </Link>
          <Link to="/app/account" role="menuitem" className="app-menu__item" onClick={() => setOpen(false)}>
            <Icon name="user" size={18} />
            {copy.account.menuItem}
          </Link>
          {canPair ? (
            <Link to="/app/pair" role="menuitem" className="app-menu__item" onClick={() => setOpen(false)}>
              <Icon name="panel-right" size={18} />
              {copy.pair.menuItem}
            </Link>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="app-menu__item"
            onClick={() => {
              setOpen(false);
              onLogout();
            }}
          >
            <Icon name="log-out" size={18} />
            Log out
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** Shell for /app/*: top bar (logo, account menu) and the page. */
export default function AppLayout() {
  const { user, mode, logout } = useAuth();
  const meeting = useMeetingContext();
  const { phase } = meeting.state;
  const running = phase === 'live' || phase === 'starting' || phase === 'ending';
  const [confirmLogout, setConfirmLogout] = useState(false);

  const requestLogout = () => {
    if (running) setConfirmLogout(true);
    else void logout();
  };

  const confirm = () => {
    setConfirmLogout(false);
    if (phase !== 'ending') meeting.stop();
    void logout();
  };

  return (
    <div className="app-shell">
      <a className="app-skip" href="#main">
        {copy.app.skip}
      </a>
      <header className="app-bar">
        <Link to="/app" className="app-bar__logo" aria-label="Minuvo, home">
          <Logo />
        </Link>
        <div className="app-bar__end">
          {mode === 'mock' ? <StatusChip>Demo accounts</StatusChip> : null}
          {user ? <UserMenu name={user.name} email={user.email} canPair={mode === 'api'} onLogout={requestLogout} /> : null}
        </div>
      </header>
      <main id="main" className="app-main" tabIndex={-1}>
        <Outlet />
      </main>
      {confirmLogout ? <LeaveDialog onConfirm={confirm} onCancel={() => setConfirmLogout(false)} /> : null}
    </div>
  );
}
