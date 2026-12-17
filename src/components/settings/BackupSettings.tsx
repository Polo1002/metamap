import { useCallback, useEffect, useRef, useState } from 'react';
import { formatBytes } from '../../lib/format';
import { basename } from '../../lib/paths';
import { browserBackup, freezeStorage, parseBackup, replaceBrowserValues, setNoticeAfterReload, unfreezeStorage } from '../../lib/storage';
import { downloadBlob } from '../../lib/utils';
import {
  exportLibrary,
  importLibrary,
  isDesktopApp,
  libraryInfo,
  restoreLibraryBackup,
  revealInFinder,
  type LibraryBackup,
  type LibraryInfo,
} from '../../platform/desktop';
import { useDialogs } from '../ui/Dialog';
import { useToast } from '../ui/Toaster';
import { Button } from '../ui/Button';
import { SettingRow } from './parts';

/** Copies affichées avant « Afficher les autres ». */
const SHOWN_BACKUPS = 5;

const dateTimeFormatter = new Intl.DateTimeFormat('fr-FR', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/** « mercredi 17 décembre 2026 à 10:15 » */
const formatDateTime = (time: number) => dateTimeFormatter.format(time);
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const KIND_LABELS: Record<LibraryBackup['kind'], string> = {
  daily: 'Copie du jour',
  'before-restore': 'Copie faite avant une restauration',
  'before-import': 'Copie faite avant un import',
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Chemin abrégé : « ~/Library/… » plutôt que le dossier personnel en entier. */
const shortPath = (path: string) => path.replace(/^\/Users\/[^/]+/, '~');

const todayStamp = () => new Date().toLocaleDateString('sv-SE');

const WHAT = 'favoris, albums, corbeille, dossiers et réglages';

function DesktopBackups() {
  const notify = useToast();
  const { confirm } = useDialogs();
  const [info, setInfo] = useState<LibraryInfo | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setInfo(await libraryInfo());
    } catch {
      // Les sauvegardes ne s'affichent pas ; le reste des réglages fonctionne.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    libraryInfo()
      .then((next) => {
        if (!cancelled) setInfo(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  /** Remplace les données puis recharge la page ; en cas d'échec, l'application continue comme avant. */
  const replaceAndReload = async (run: () => Promise<string | null>, failure: string) => {
    setBusy(true);
    freezeStorage();
    try {
      const done = await run();
      if (done !== null) {
        window.location.reload();
        return;
      }
    } catch (error) {
      notify({ tone: 'error', title: failure, description: errorText(error) });
    }
    unfreezeStorage();
    setBusy(false);
    void refresh();
  };

  const restore = async (backup: LibraryBackup) => {
    const date = formatDateTime(backup.modified);
    const ok = await confirm({
      title: 'Restaurer cette sauvegarde ?',
      message: `Les ${WHAT} reviendront à leur état du ${date}. L’état actuel est d’abord copié dans les sauvegardes : vous pourrez y revenir.`,
      confirmLabel: 'Restaurer',
    });
    if (!ok) return;
    await replaceAndReload(async () => {
      await restoreLibraryBackup(backup.name);
      setNoticeAfterReload({ tone: 'success', title: 'Sauvegarde restaurée', description: `État du ${date}.` });
      return backup.name;
    }, 'Restauration impossible');
  };

  const importFile = async () => {
    const ok = await confirm({
      title: 'Importer une sauvegarde ?',
      message: `Elle remplacera les ${WHAT}. L’état actuel est d’abord copié dans les sauvegardes : vous pourrez y revenir.`,
      confirmLabel: 'Choisir le fichier…',
    });
    if (!ok) return;
    await replaceAndReload(async () => {
      const name = await importLibrary();
      if (name !== null) setNoticeAfterReload({ tone: 'success', title: 'Sauvegarde importée', description: `« ${name} »` });
      return name;
    }, 'Import impossible');
  };

  const exportFile = async () => {
    setBusy(true);
    try {
      const path = await exportLibrary();
      if (path) {
        notify({
          tone: 'success',
          title: 'Sauvegarde exportée',
          description: `« ${basename(path)} »`,
          action: { label: 'Afficher dans le Finder', onClick: () => void revealInFinder(path) },
        });
      }
    } catch (error) {
      notify({ tone: 'error', title: 'Export impossible', description: errorText(error) });
    } finally {
      setBusy(false);
    }
  };

  const backups = info?.backups ?? [];
  const shown = showAll ? backups : backups.slice(0, SHOWN_BACKUPS);

  return (
    <>
      <SettingRow
        label="Fichier de la bibliothèque"
        hint={
          <>
            <p className="break-all">{info ? (info.exists ? shortPath(info.path) : 'Créé au premier changement.') : 'Lecture…'}</p>
            {info?.lastError && <p className="mt-1 text-danger">{info.lastError}</p>}
          </>
        }
        control={
          <Button size="sm" disabled={!info?.exists} onClick={() => info && void revealInFinder(info.path)}>
            Afficher dans le Finder
          </Button>
        }
      />

      <div className="py-2.5">
        <p className="text-ink">Sauvegardes automatiques</p>
        <p className="text-sm leading-snug text-muted">
          Une copie par jour d’utilisation, gardée 14 jours. Restaurer ou importer copie d’abord l’état actuel.
        </p>
        {info && backups.length === 0 && (
          <p className="mt-3 text-sm text-faint">Aucune copie pour l’instant : la première sera faite le prochain jour où vous utiliserez MetaMap.</p>
        )}
        {backups.length > 0 && (
          <ul className="mt-3 divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
            {shown.map((backup) => (
              <li key={backup.name} className="flex items-center justify-between gap-4 py-2 pr-2 pl-3">
                <div className="min-w-0">
                  <p className="truncate text-[15px] text-ink">{capitalize(formatDateTime(backup.modified))}</p>
                  <p className="text-sm text-muted">
                    {KIND_LABELS[backup.kind]}, {formatBytes(backup.size)}
                  </p>
                </div>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void restore(backup)}>
                  Restaurer
                </Button>
              </li>
            ))}
          </ul>
        )}
        {backups.length > SHOWN_BACKUPS && (
          <Button size="sm" variant="ghost" className="mt-1 -ml-3" onClick={() => setShowAll((value) => !value)}>
            {showAll ? 'Afficher moins' : `Afficher les ${backups.length - SHOWN_BACKUPS} autres`}
          </Button>
        )}
      </div>

      <SettingRow
        label="Sauvegarde dans un fichier"
        hint="Tout dans un seul fichier, à garder ailleurs : disque externe, autre ordinateur."
        control={
          <div className="flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => void exportFile()}>
              Exporter…
            </Button>
            <Button size="sm" disabled={busy} onClick={() => void importFile()}>
              Importer…
            </Button>
          </div>
        }
      />
    </>
  );
}

function BrowserBackups() {
  const notify = useToast();
  const { confirm } = useDialogs();
  const inputRef = useRef<HTMLInputElement>(null);

  const exportFile = () => {
    downloadBlob(new Blob([browserBackup()], { type: 'application/json' }), `MetaMap-sauvegarde-${todayStamp()}.json`);
  };

  const importFile = async (file: File) => {
    let values: Record<string, string>;
    try {
      values = parseBackup(await file.text());
    } catch (error) {
      notify({ tone: 'error', title: 'Import impossible', description: `« ${file.name} » : ${errorText(error)}` });
      return;
    }
    const ok = await confirm({
      title: 'Importer cette sauvegarde ?',
      message: `Elle remplacera les favoris, albums, corbeille et réglages de ce navigateur. Exportez d’abord l’état actuel si vous voulez pouvoir y revenir.`,
      confirmLabel: 'Importer',
      danger: true,
    });
    if (!ok) return;
    try {
      replaceBrowserValues(values);
    } catch (error) {
      notify({ tone: 'error', title: 'Import impossible', description: errorText(error) });
      return;
    }
    setNoticeAfterReload({ tone: 'success', title: 'Sauvegarde importée', description: `« ${file.name} »` });
    window.location.reload();
  };

  return (
    <SettingRow
      label="Sauvegarde dans un fichier"
      hint="Favoris, albums, corbeille et réglages dans un seul fichier, à garder à l’abri ou à reprendre dans un autre navigateur."
      control={
        <div className="flex gap-2">
          <Button size="sm" onClick={exportFile}>
            Exporter
          </Button>
          <Button size="sm" onClick={() => inputRef.current?.click()}>
            Importer…
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void importFile(file);
            }}
          />
        </div>
      }
    />
  );
}

/** Réglages > Données : fichier de la bibliothèque, sauvegardes, export et import. */
export function BackupSettings() {
  return isDesktopApp ? <DesktopBackups /> : <BrowserBackups />;
}
