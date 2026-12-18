import { useEffect, useState } from 'react';
import { GlassPanel } from '../components/GlassPanel';
import { Icon } from '../components/Icon';
import { ButtonLink } from '../meeting/button-link';
import './extension-card.css';

export const EXTENSION_ZIP_URL = '/downloads/minuvo-extension.zip';
export const EXTENSIONS_PAGE = 'chrome://extensions';

type ZipState = 'checking' | 'ready' | 'missing';

/** HEAD-checks the zip so the button never leads to a broken download. */
function useZipAvailable(): ZipState {
  const [state, setState] = useState<ZipState>('checking');
  useEffect(() => {
    let alive = true;
    fetch(EXTENSION_ZIP_URL, { method: 'HEAD' })
      .then((res) => {
        const type = res.headers.get('content-type') ?? '';
        if (alive) setState(res.ok && !type.includes('text/html') ? 'ready' : 'missing');
      })
      .catch(() => {
        if (alive) setState('missing');
      });
    return () => {
      alive = false;
    };
  }, []);
  return state;
}

const INSTALL_STEPS = [
  'Unzip the download. You get a folder called minuvo-extension.',
  'Open the extensions page in your browser (copy the address below).',
  'Turn on Developer mode, then choose Load unpacked and pick the minuvo-extension folder.',
  'Pin Minuvo, then click its icon or press Alt+M inside a meeting.',
] as const;

export function ExtensionCard() {
  const zip = useZipAvailable();
  const [copied, setCopied] = useState(false);

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(EXTENSIONS_PAGE);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }

  return (
    <GlassPanel as="section" strength="strong" className="ext-card" aria-labelledby="ext-card-title">
      <div className="ext-card__main">
        <span className="ext-card__badge">
          <Icon name="panel-right" size={16} />
          Chrome extension
        </span>
        <h2 id="ext-card-title" className="ext-card__title">
          Use Minuvo inside your meeting
        </h2>
        <p className="ext-card__lead">
          The extension opens live captions and translation in a side panel right next to Google Meet, Teams web or Zoom web.
          It works in Chrome, Edge and Brave.
        </p>
        {zip === 'missing' ? (
          <p className="ext-card__missing" role="status">
            <Icon name="info" size={18} />
            <span>
              The extension is not built yet. Run <code>scripts\start.cmd</code> to build it, then reload this page.
            </span>
          </p>
        ) : (
          <ButtonLink
            href={EXTENSION_ZIP_URL}
            download="minuvo-extension.zip"
            variant="primary"
            size="lg"
            aria-disabled={zip === 'checking' || undefined}
          >
            <Icon name="download" size={20} />
            Download the extension (.zip)
          </ButtonLink>
        )}
      </div>

      <div className="ext-card__install">
        <h3 className="ext-card__install-title">Install in four steps</h3>
        <ol className="ext-card__steps">
          {INSTALL_STEPS.map((text) => (
            <li key={text}>{text}</li>
          ))}
        </ol>
        <div className="ext-card__address">
          <code aria-label="Extensions page address">{EXTENSIONS_PAGE}</code>
          <button type="button" className="ext-card__copy" onClick={copyAddress}>
            <Icon name={copied ? 'check' : 'arrow-left-right'} size={16} />
            <span aria-live="polite">{copied ? 'Copied' : 'Copy address'}</span>
          </button>
        </div>
        <p className="ext-card__note">Browsers do not let a web page open this address, so paste it into a new tab.</p>
      </div>
    </GlassPanel>
  );
}
