import { useEffect, useState } from 'react';
import type { ConfigResponse } from '@p01/shared';
import { ApiClient } from './net/api';

/** F1 skeleton: proves the dev server, proxy and typed REST client work. Replaced in F3. */
export function App() {
  const [config, setConfig] = useState<ConfigResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    new ApiClient()
      .getConfig(controller.signal)
      .then(setConfig)
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      });
    return () => controller.abort();
  }, []);

  return (
    <main>
      <h1>Meeting Translator</h1>
      {error && <p role="alert">{error}</p>}
      {config && <p>Server ready. Languages: {config.languages.map((l) => l.nativeName).join(', ')}</p>}
    </main>
  );
}
