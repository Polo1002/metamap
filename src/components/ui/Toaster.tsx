import { CheckCircle2, CircleAlert, Info, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cn } from '../../lib/utils';

export interface ToastInput {
  title: string;
  description?: string;
  tone?: 'info' | 'success' | 'error';
  action?: { label: string; onClick: () => void };
  /** Reste affichée jusqu'à ce qu'on la ferme (événement important à ne pas manquer). */
  persistent?: boolean;
}

interface Toast extends ToastInput {
  id: number;
}

const DURATION_MS = 5000;
const MAX_VISIBLE = 4;

const ToastContext = createContext<((toast: ToastInput) => void) | null>(null);

export function useToast() {
  const notify = useContext(ToastContext);
  if (!notify) throw new Error('useToast doit être utilisé dans <ToasterProvider>.');
  return notify;
}

const ICONS = {
  info: Info,
  success: CheckCircle2,
  error: CircleAlert,
};

function ToastView({ toast, onDismiss }: { toast: Toast; onDismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false);
  const Icon = ICONS[toast.tone ?? 'info'];

  useEffect(() => {
    if (paused || toast.persistent) return;
    const timer = setTimeout(() => onDismiss(toast.id), toast.action ? DURATION_MS + 2000 : DURATION_MS);
    return () => clearTimeout(timer);
  }, [paused, toast.id, toast.action, toast.persistent, onDismiss]);

  const action = toast.action && (
    <button
      type="button"
      onClick={() => {
        toast.action?.onClick();
        onDismiss(toast.id);
      }}
      className="shrink-0 rounded-md px-2 py-1 text-sm font-semibold text-accent hover:bg-accent-soft"
    >
      {toast.action.label}
    </button>
  );
  // À côté du texte, un long bouton le réduirait à une colonne étroite.
  const below = toast.description !== undefined && (toast.action?.label.length ?? 0) > 12;

  return (
    <div
      role={toast.tone === 'error' ? 'alert' : 'status'}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="pointer-events-auto flex w-full max-w-sm animate-slide-up items-start gap-3 select-none rounded-xl border border-line bg-surface p-3.5 pr-2 shadow-[0_10px_30px_-12px_rgb(0_0_0/0.35)]"
    >
      <Icon
        aria-hidden
        className={cn(
          'mt-0.5 size-[18px] shrink-0',
          toast.tone === 'success' && 'text-success',
          toast.tone === 'error' && 'text-danger',
          (!toast.tone || toast.tone === 'info') && 'text-muted',
        )}
      />
      <div className="min-w-0 flex-1">
        <p className="font-medium leading-snug text-ink">{toast.title}</p>
        {toast.description && <p className="mt-0.5 text-sm leading-snug text-muted">{toast.description}</p>}
        {below && <div className="mt-1.5 -ml-2">{action}</div>}
      </div>
      {!below && action}
      <button
        type="button"
        aria-label="Fermer la notification"
        onClick={() => onDismiss(toast.id)}
        className="shrink-0 rounded-md p-1 text-faint hover:bg-surface-2 hover:text-ink"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}

export function ToasterProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((toast) => toast.id !== id)), []);

  const notify = useCallback((toast: ToastInput) => {
    const id = nextId.current++;
    setToasts((list) => [...list, { ...toast, id }].slice(-MAX_VISIBLE));
  }, []);

  const value = useMemo(() => notify, [notify]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div aria-live="polite" data-toaster className="pointer-events-none fixed inset-x-0 bottom-0 z-[400] flex flex-col items-center gap-2 p-4 sm:items-end">
        {toasts.map((toast) => (
          <ToastView key={toast.id} toast={toast} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}
