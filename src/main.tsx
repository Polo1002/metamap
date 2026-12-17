import '@fontsource/barlow/400.css';
import '@fontsource/barlow/500.css';
import '@fontsource/barlow/600.css';
import '@fontsource/barlow-semi-condensed/500.css';
import '@fontsource/barlow-semi-condensed/600.css';
import './index.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { ErrorBoundary } from 'react-error-boundary';
import App from './App';
import { DialogProvider } from './components/ui/Dialog';
import { ToasterProvider } from './components/ui/Toaster';
import { afterNextPaint, perfRecord } from './lib/perf';
import { benchOutput, isDesktopApp } from './platform/desktop';

if (isDesktopApp) document.documentElement.classList.add('desktop-app');

function CrashScreen({ error }: { error: unknown }) {
  return (
    <div role="alert" className="flex min-h-screen items-center justify-center p-6">
      <div className="max-w-lg">
        <h1 className="font-display text-3xl font-semibold tracking-tight">MetaMap s’est arrêté de façon inattendue</h1>
        <p className="mt-3 leading-relaxed text-muted">
          {isDesktopApp
            ? 'Relancez MetaMap pour repartir. Vos dossiers, favoris, albums et réglages sont conservés.'
            : 'Rechargez la page pour repartir. Vos favoris, albums et réglages sont conservés ; il faudra seulement rouvrir vos dossiers.'}
        </p>
        <pre className="mt-5 max-h-48 overflow-auto rounded-lg border border-line bg-surface p-3 text-sm whitespace-pre-wrap text-danger">
          {error instanceof Error ? error.message : String(error)}
        </pre>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-5 h-10 rounded-lg bg-accent px-4 font-medium text-on-accent hover:bg-accent-strong"
        >
          {isDesktopApp ? 'Relancer' : 'Recharger la page'}
        </button>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary FallbackComponent={CrashScreen}>
      <ToasterProvider>
        <DialogProvider>
          <App />
        </DialogProvider>
      </ToasterProvider>
    </ErrorBoundary>
  </StrictMode>,
);

void afterNextPaint().then(() => perfRecord('app:painted'));

// Parcours de mesure (scripts/bench) : chargé seulement s'il est demandé.
const benchTarget = isDesktopApp
  ? benchOutput().catch(() => null)
  : Promise.resolve(new URLSearchParams(window.location.search).has('bench') ? 'console' : null);
void benchTarget.then((target) => {
  if (target) void import('./bench/scenario').then(({ runBenchmark }) => runBenchmark(target));
});
