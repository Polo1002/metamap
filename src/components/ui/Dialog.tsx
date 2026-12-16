import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { cn } from '../../lib/utils';
import { Button } from './Button';

interface DialogProps {
  open: boolean;
  title: string;
  description?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  className?: string;
}

/** Fenêtre modale : Échap et clic à l'extérieur ferment, le focus revient ensuite à l'élément d'origine. */
export function Dialog({ open, title, description, children, footer, onClose, className }: DialogProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusTarget = panel?.querySelector<HTMLElement>('[data-autofocus], input, textarea, select') ?? panel?.querySelector<HTMLElement>('button');
    focusTarget?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onCloseRef.current();
      }
      if (event.key === 'Tab' && panel) {
        const focusable = Array.from(panel.querySelectorAll<HTMLElement>('button, input, select, textarea, [href], [tabindex]:not([tabindex="-1"])')).filter(
          (element) => !element.hasAttribute('disabled'),
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      previousFocus?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[300] flex animate-fade-in items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cn('w-full max-w-md animate-scale-in rounded-2xl border border-line bg-surface shadow-2xl', className)}
      >
        <div className="px-6 pt-5 pb-4">
          <h2 id={titleId} className="font-display text-xl font-semibold tracking-tight text-ink">
            {title}
          </h2>
          {description && <div className="mt-2 text-[15px] leading-relaxed text-muted">{description}</div>}
          {children && <div className="mt-4">{children}</div>}
        </div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-6 py-3.5">{footer}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Confirmation et saisie, sous forme de promesses : `await confirm({...})`.
// ---------------------------------------------------------------------------

interface ConfirmOptions {
  title: string;
  message?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
}

interface PromptOptions {
  title: string;
  label: string;
  initialValue?: string;
  confirmLabel: string;
  placeholder?: string;
  validate?: (value: string) => string | null;
}

interface DialogApi {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  prompt: (options: PromptOptions) => Promise<string | null>;
}

const DialogContext = createContext<DialogApi | null>(null);

export function useDialogs() {
  const api = useContext(DialogContext);
  if (!api) throw new Error('useDialogs doit être utilisé dans <DialogProvider>.');
  return api;
}

type Pending =
  | { kind: 'confirm'; options: ConfirmOptions; resolve: (value: boolean) => void }
  | { kind: 'prompt'; options: PromptOptions; resolve: (value: string | null) => void };

function PromptForm({ options, onDone }: { options: PromptOptions; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState(options.initialValue ?? '');
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();

  const submit = () => {
    const trimmed = value.trim();
    const problem = trimmed ? (options.validate?.(trimmed) ?? null) : 'Saisissez un nom.';
    if (problem) {
      setError(problem);
      return;
    }
    onDone(trimmed);
  };

  return (
    <Dialog
      open
      title={options.title}
      onClose={() => onDone(null)}
      footer={
        <>
          <Button onClick={() => onDone(null)}>Annuler</Button>
          <Button variant="primary" onClick={submit}>
            {options.confirmLabel}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <label htmlFor={inputId} className="mb-1.5 block text-sm font-medium text-muted">
          {options.label}
        </label>
        <input
          id={inputId}
          value={value}
          maxLength={80}
          placeholder={options.placeholder}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
          aria-invalid={Boolean(error)}
          className="h-10 w-full rounded-lg border border-line bg-paper px-3 text-ink outline-none placeholder:text-faint focus:border-accent"
        />
        {error && <p className="mt-1.5 text-sm text-danger">{error}</p>}
      </form>
    </Dialog>
  );
}

export function DialogProvider({ children }: { children: ReactNode }) {
  const [pending, setPending] = useState<Pending | null>(null);

  const confirm = useCallback(
    (options: ConfirmOptions) => new Promise<boolean>((resolve) => setPending({ kind: 'confirm', options, resolve })),
    [],
  );
  const prompt = useCallback(
    (options: PromptOptions) => new Promise<string | null>((resolve) => setPending({ kind: 'prompt', options, resolve })),
    [],
  );
  const [api] = useState<DialogApi>(() => ({ confirm, prompt }));

  const close = <T,>(resolve: (value: T) => void, value: T) => {
    setPending(null);
    resolve(value);
  };

  return (
    <DialogContext.Provider value={api}>
      {children}
      {pending?.kind === 'confirm' && (
        <Dialog
          open
          title={pending.options.title}
          description={pending.options.message}
          onClose={() => close(pending.resolve, false)}
          footer={
            <>
              <Button onClick={() => close(pending.resolve, false)}>{pending.options.cancelLabel ?? 'Annuler'}</Button>
              <Button data-autofocus variant={pending.options.danger ? 'danger' : 'primary'} onClick={() => close(pending.resolve, true)}>
                {pending.options.confirmLabel}
              </Button>
            </>
          }
        />
      )}
      {pending?.kind === 'prompt' && <PromptForm options={pending.options} onDone={(value) => close(pending.resolve, value)} />}
    </DialogContext.Provider>
  );
}
