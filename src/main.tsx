import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { ErrorBoundary } from 'react-error-boundary';

function ErrorFallback({error, resetErrorBoundary}: {error: Error, resetErrorBoundary: () => void}) {
  return (
    <div role="alert" className="flex flex-col items-center justify-center min-h-screen bg-gray-50 text-gray-900 font-sans p-6">
      <h2 className="text-2xl font-bold mb-4">Something went wrong</h2>
      <pre className="text-sm bg-gray-100 p-4 rounded-md border text-red-600 mb-6 max-w-2xl overflow-auto whitespace-pre-wrap">{error.message}</pre>
      <button onClick={resetErrorBoundary} className="bg-blue-600 text-white px-6 py-2 rounded font-medium hover:bg-blue-700 transition">Try again</button>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary FallbackComponent={ErrorFallback}>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
