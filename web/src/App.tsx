import type { HealthResponse } from '@eye-clinic/shared';
import { useEffect, useState } from 'react';
import { fetchHealth } from './api/client.js';

type HealthState =
  | { kind: 'loading' }
  | { kind: 'ok'; data: HealthResponse }
  | { kind: 'error'; message: string };

export function App() {
  const [health, setHealth] = useState<HealthState>({ kind: 'loading' });

  useEffect(() => {
    const controller = new AbortController();

    fetchHealth({ signal: controller.signal })
      .then((data) => {
        setHealth({ kind: 'ok', data });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : 'Unable to reach API';
        setHealth({ kind: 'error', message });
      });

    return () => controller.abort();
  }, []);

  return (
    <main className="foundation-shell">
      <h1>Eye Clinic ERP</h1>
      <p>Phase 1 foundation shell. Authentication and HR modules will be added next.</p>
      <div role="status" aria-live="polite">
        {health.kind === 'loading' && (
          <span className="status-badge" data-state="loading">
            Checking API status...
          </span>
        )}
        {health.kind === 'ok' && (
          <span className="status-badge" data-state="ok">
            API {health.data.status.toUpperCase()} · Database {health.data.database.toUpperCase()}
          </span>
        )}
        {health.kind === 'error' && (
          <span className="status-badge" data-state="error">
            API unavailable: {health.message}
          </span>
        )}
      </div>
    </main>
  );
}
