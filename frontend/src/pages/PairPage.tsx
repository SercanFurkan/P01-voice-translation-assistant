import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { useAuth } from '../auth/auth-context';
import { Button } from '../components/Button';
import { GlassPanel } from '../components/GlassPanel';
import { Icon } from '../components/Icon';
import { TextField } from '../components/TextField';
import { copy } from '../copy/copy';
import { ButtonLink } from '../meeting/button-link';
import {
  hasOnlyCodeCharacters,
  normalizeCodeInput,
  PAIRING_CODE_LENGTH,
  PAIRING_MAX_FAILED_ATTEMPTS,
  type PairingApi,
} from '../net/pairing';
import './pair.css';

type Outcome = 'success' | 'expired' | 'locked' | 'used';

const TERMINAL = {
  success: { icon: 'circle-check', title: copy.pair.successTitle, body: copy.pair.successBody },
  expired: { icon: 'clock', title: copy.pair.expiredTitle, body: copy.pair.expiredBody },
  locked: { icon: 'triangle-alert', title: copy.pair.lockedTitle, body: copy.pair.lockedBody },
  used: { icon: 'info', title: copy.pair.usedTitle, body: copy.pair.usedBody },
} as const;

/** /app/pair?id=<pairingId>: the signed-in user types the code the extension shows. */
export default function PairPage({ api }: { api: PairingApi }) {
  const { mode } = useAuth();
  const [params] = useSearchParams();
  const pairingId = params.get('id')?.trim() ?? '';
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const wrongCount = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // Errors send focus back to the field; a final state moves it to its heading.
  useEffect(() => {
    if (outcome || !pairingId || mode !== 'api') headingRef.current?.focus();
  }, [outcome, pairingId, mode]);

  const fail = (message: string) => {
    setError(message);
    inputRef.current?.focus();
    inputRef.current?.select();
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    if (code.length < PAIRING_CODE_LENGTH) return fail(copy.pair.shortCode);
    if (!hasOnlyCodeCharacters(code)) return fail(copy.pair.badChars);
    setError(null);
    setSubmitting(true);
    try {
      const result = await api.claim(pairingId, code);
      if (result.ok) return setOutcome('success');
      switch (result.reason) {
        case 'wrong-code': {
          // Local hint only: the backend decides (its next answer is 404 once the pairing is gone).
          wrongCount.current += 1;
          if (wrongCount.current >= PAIRING_MAX_FAILED_ATTEMPTS) return setOutcome('locked');
          setCode('');
          return fail(copy.pair.wrongCode);
        }
        case 'not-found':
          return setOutcome('expired');
        case 'already-used':
          return setOutcome('used');
        case 'rate-limited':
          return fail(copy.authErrors.rateLimited(result.retryAfterSec));
        case 'unauthenticated':
          return fail(copy.authErrors.unauthenticated);
        case 'invalid':
          return fail(copy.pair.invalid);
        case 'network':
          return fail(copy.authErrors.network);
        default:
          return fail(copy.pair.failed);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const demo = mode !== 'api';
  const final = demo
    ? ({ icon: 'info', title: copy.pair.demoTitle, body: copy.pair.demoBody } as const)
    : outcome
      ? TERMINAL[outcome]
      : !pairingId
        ? ({ icon: 'info', title: copy.pair.missingTitle, body: copy.pair.missingBody } as const)
        : null;

  return (
    <div className="pair">
      <GlassPanel strength="strong" as="section" className="pair__card" aria-labelledby="pair-title">
        {final ? (
          <>
            <h1 id="pair-title" className="pair__title" tabIndex={-1} ref={headingRef}>
              {final.title}
            </h1>
            <p className="pair__status" role={outcome === 'success' ? 'status' : undefined}>
              <Icon name={final.icon} size={20} />
              <span>{final.body}</span>
            </p>
            <ButtonLink to="/app" variant={outcome === 'success' ? 'primary' : 'secondary'} size="lg">
              {copy.pair.toHome}
            </ButtonLink>
          </>
        ) : (
          <>
            <h1 id="pair-title" className="pair__title">
              {copy.pair.title}
            </h1>
            <p className="pair__intro">{copy.pair.intro}</p>
            <form className="pair__form" onSubmit={onSubmit} noValidate>
              <TextField
                ref={inputRef}
                className="pair__field"
                label={copy.pair.label}
                hint={copy.pair.hint}
                name="pairing-code"
                type="text"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                inputMode="text"
                value={code}
                onChange={(e) => setCode(normalizeCodeInput(e.target.value))}
                error={error ?? undefined}
              />
              <Button type="submit" variant="primary" size="lg" loading={submitting}>
                {copy.pair.submit}
              </Button>
            </form>
          </>
        )}
      </GlassPanel>
    </div>
  );
}
