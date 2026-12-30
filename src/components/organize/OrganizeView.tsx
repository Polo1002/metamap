import { ArrowLeft, Folder, FolderTree, ShieldAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { LinkedFolder } from '../../hooks/useLibrary';
import type { Organizer } from '../../hooks/library/useOrganizer';
import { useInView } from '../../hooks/useInView';
import { useThumbnailUrl } from '../../hooks/useThumbnailUrl';
import { formatCount, formatMonth } from '../../lib/format';
import { isAlreadySorted, isNamedByUser, MIN_DAY_SHOTS, planOrganize, sourcesOf, type OrganizeMode, type OrganizePlan, type PlannedFolder, type StayReason } from '../../lib/organize/plan';
import { pathOfDir } from '../../lib/linkedFolders';
import { checkFolders, reservedFolders, type Block, type FolderCheck, type FolderListing } from '../../lib/organize/reserved';
import { basename, dirname, isUnder } from '../../lib/paths';
import { useCityIndex } from '../../lib/places';
import { listFolderNames } from '../../platform/desktop';
import type { MediaItem } from '../../types';
import { Button } from '../ui/Button';
import { useDialogs } from '../ui/Dialog';
import { Segmented } from '../ui/Segmented';
import { Switch } from '../ui/Switch';
import { OrganizeProgress } from './OrganizeHistory';

/**
 * Préparer le rangement d'un dossier : ce qui va où, avant de déplacer quoi que ce soit. Un dossier
 * qui contient autre chose que des photos n'est pas rangé ; on propose ceux qu'il contient.
 */

interface OrganizeViewProps {
  /** Dossier de la bibliothèque à ranger, par exemple « Photos/DCIM ». */
  dir: string;
  items: MediaItem[];
  folders: LinkedFolder[];
  excluded: string[];
  organizer: Organizer;
  /** Une lecture est en cours : toutes les dates ne sont pas encore connues. */
  reading: boolean;
  onOpen: (dir: string) => void;
  onClose: () => void;
}

const MODES = [
  { value: 'day', label: 'Par mois et par jour' },
  { value: 'month', label: 'Par mois seulement' },
] as const satisfies ReadonlyArray<{ value: OrganizeMode; label: string }>;

/** Au-delà, la liste des dossiers mélangés n'aide plus. */
const MAX_BLOCKS = 6;
const PREVIEW_COUNT = 3;

const STAY_LABELS: Record<StayReason, { title: (count: number) => string; detail: string }> = {
  noDate: {
    title: (count) => `${formatCount(count, 'fichier')} sans date sûre`,
    detail: 'Ni l’appareil ni le nom du fichier ne disent quand la photo a été prise.',
  },
  clash: {
    title: (count) => `${formatCount(count, 'fichier')} dont le nom est déjà pris`,
    detail: 'Un autre fichier du même nom se trouve dans le dossier d’arrivée. Aucun n’est remplacé ni renommé.',
  },
  differ: {
    title: (count) => `${formatCount(count, 'fichier')} de même nom, à des dates différentes`,
    detail: 'MetaMap ne sait pas s’ils vont ensemble.',
  },
  hidden: {
    title: (count) => `${formatCount(count, 'fichier')} dont le dossier d’arrivée est masqué`,
    detail: 'Réaffichez ce dossier depuis la page Dossiers pour y ranger aussi ces photos.',
  },
  orphan: {
    title: (count) => `${formatCount(count, 'fichier')} d’informations sans leur photo`,
    detail: 'La photo ou la vidéo qu’ils décrivent n’est pas dans le même dossier.',
  },
  unread: {
    title: (count) => `${formatCount(count, 'fichier')} que MetaMap ne lit pas`,
    detail: 'Photos brutes sans JPEG à côté, vidéos d’anciens formats, ou fichiers illisibles.',
  },
};

function blockText(block: Block, dir: string): string {
  const name = `« ${basename(block.rel || dir)} »`;
  if (block.reason === 'card') return `${name} est une carte d’appareil photo, ou sa copie : l’appareil ne retrouverait plus ses vidéos.`;
  if (block.reason === 'closed') return `${name} contient « ${block.example} », que MetaMap n’ouvre pas.`;
  if (block.reason === 'unreadable') return `${name} n’a pas pu être lu en entier.`;
  return `${name} contient ${formatCount(block.count, 'autre fichier', 'autres fichiers')}, par exemple « ${block.example} ».`;
}

function Preview({ item }: { item: MediaItem }) {
  const url = useThumbnailUrl(item, 2);
  return <span className="block size-10 overflow-hidden rounded-md bg-surface-3">{url && <img src={url} alt="" className="size-full object-cover" />}</span>;
}

/** Nom après la date, modifiable ; enregistré en quittant le champ ou avec Entrée. */
function TitleInput({ folder, onChange }: { folder: PlannedFolder; onChange: (title: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft.trim() !== folder.title) onChange(draft);
    setDraft(null);
  };
  return (
    <input
      type="text"
      value={draft ?? folder.title}
      placeholder="Ajouter un nom"
      aria-label={`Nom du dossier ${folder.key}`}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape') {
          event.stopPropagation();
          setDraft(null);
        }
      }}
      className="h-8 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 font-medium placeholder:font-normal placeholder:text-faint hover:border-line focus:border-line-strong focus:bg-paper"
    />
  );
}

function PlannedRow({ folder, quietDays, items, onRename }: { folder: PlannedFolder; /** Dossier d'un mois, pour ses jours de peu de photos. */ quietDays: boolean; items: ReadonlyMap<string, MediaItem>; onRename: (title: string) => void }) {
  const ref = useRef<HTMLLIElement>(null);
  const visible = useInView(ref);
  const sources = useMemo(() => sourcesOf(folder), [folder]);
  // Début, milieu et fin : trois photos qui se suivent se ressemblent trop.
  const previews = useMemo(() => {
    const shown = folder.groups.map((group) => group.map((file) => items.get(file.from)).find((item) => item !== undefined)).filter((item) => item !== undefined);
    const step = Math.max(1, Math.floor(shown.length / PREVIEW_COUNT));
    return shown.filter((_, index) => index % step === 0).slice(0, PREVIEW_COUNT);
  }, [folder, items]);
  const from = sources.slice(0, 2).map((source) => source || 'ce dossier');

  return (
    <li ref={ref} className="flex min-h-16 items-center gap-4 px-5 py-2.5">
      <div className="flex w-[8.5rem] shrink-0 gap-1">{visible && previews.map((item) => <Preview key={item.id} item={item} />)}</div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center">
          {quietDays ? (
            <span className="min-w-0 truncate py-1 font-medium">Autres jours, directement dans {folder.key}</span>
          ) : (
            <>
              <span className="shrink-0 font-medium tabular-nums">{folder.key}</span>
              {folder.existing ? <span className="min-w-0 truncate px-2 font-medium">{folder.title}</span> : <TitleInput folder={folder} onChange={onRename} />}
            </>
          )}
        </div>
        <p className="truncate text-sm text-faint" title={sources.join('\n')}>
          depuis {from.join(', ')}
          {sources.length > from.length && ` et ${formatCount(sources.length - from.length, 'autre dossier', 'autres dossiers')}`}
          {folder.existing && `, vers votre dossier de ce jour, dans ${dirname(folder.rel)}`}
        </p>
      </div>
      <span className="shrink-0 text-sm text-muted tabular-nums">{formatCount(folder.files, 'fichier')}</span>
    </li>
  );
}

function Panel({ title, children, note }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-surface">
      <header className="border-b border-line px-5 py-3.5">
        <h3 className="font-display text-lg font-semibold tracking-tight">{title}</h3>
        {note && <p className="mt-0.5 max-w-[64ch] text-sm leading-relaxed text-muted">{note}</p>}
      </header>
      {children}
    </section>
  );
}

/** Dossiers réservés aux photos trouvés dans un dossier mélangé, à ranger chacun à part. */
function Proposals({ title, note, folders, onOpen }: { title: string; note: string; folders: FolderCheck[]; onOpen: (rel: string) => void }) {
  if (folders.length === 0) return null;
  return (
    <Panel title={title} note={note}>
      <ul className="divide-y divide-line">
        {folders.map((folder) => (
          <li key={folder.rel} className="flex items-center gap-3 px-5 py-2.5">
            <Folder className="size-[18px] shrink-0 text-muted" aria-hidden />
            <span className="min-w-0 flex-1 truncate" title={folder.rel}>
              {folder.rel}
            </span>
            <span className="text-sm text-muted tabular-nums">{formatCount(folder.media, 'élément')}</span>
            <Button size="sm" onClick={() => onOpen(folder.rel)}>
              Ranger…
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Staying({ staying }: { staying: OrganizePlan['staying'] }) {
  const reasons = (Object.keys(STAY_LABELS) as StayReason[]).filter((reason) => staying[reason].length > 0);
  if (reasons.length === 0) return null;
  return (
    <Panel title="Restent où ils sont">
      <ul className="divide-y divide-line">
        {reasons.map((reason) => (
          <li key={reason} className="px-5 py-3">
            <p className="font-medium tabular-nums">{STAY_LABELS[reason].title(staying[reason].length)}</p>
            <p className="text-sm text-muted">{STAY_LABELS[reason].detail}</p>
            <p className="truncate text-sm text-faint" title={staying[reason].slice(0, 40).join('\n')}>
              {staying[reason].slice(0, 3).join(', ')}
              {staying[reason].length > 3 && '…'}
            </p>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export default function OrganizeView({ dir, items, folders, excluded, organizer, reading, onOpen, onClose }: OrganizeViewProps) {
  const dialogs = useDialogs();
  const path = pathOfDir(dir, folders);
  const [listing, setListing] = useState<FolderListing | 'error' | null>(null);
  /** Le contenu du dossier a changé entre l'aperçu et l'accord : l'aperçu a été refait. */
  const [changed, setChanged] = useState(false);
  const [mode, setMode] = useState<OrganizeMode>('day');
  const [included, setIncluded] = useState<ReadonlySet<string>>(() => new Set());
  const [titles, setTitles] = useState<ReadonlyMap<string, string>>(() => new Map());
  const cities = useCityIndex();

  useEffect(() => {
    if (!path) return;
    let active = true;
    listFolderNames(path).then(
      (result) => active && setListing(result),
      (error: unknown) => {
        console.warn(error);
        if (active) setListing('error');
      },
    );
    return () => {
      active = false;
    };
  }, [path]);

  const known = useMemo(() => new Map(items.filter((item) => isUnder(item.id, dir)).map((item) => [item.id.slice(dir.length + 1), item])), [items, dir]);
  const checks = useMemo(() => (listing && listing !== 'error' ? checkFolders(listing.folders, listing.beside) : null), [listing]);
  const check = checks?.get('');
  const allowed = check !== undefined && check.media > 0 && check.blocks.length === 0;
  const plan = useMemo(() => {
    if (!listing || listing === 'error' || !allowed || !cities) return null;
    const hidden = excluded.filter((entry) => entry !== dir && isUnder(entry, dir)).map((entry) => entry.slice(dir.length + 1));
    return planOrganize({ listing: listing.folders, items: known, mode, cities, included, excluded: hidden, titles });
  }, [listing, allowed, cities, excluded, dir, known, mode, included, titles]);
  const years = useMemo(() => [...new Set(plan?.folders.map((folder) => folder.year))].reverse(), [plan]);

  const nothingToMove = plan?.kept.length ? 'Rien à déplacer. Pour ranger aussi un de vos dossiers nommés, activez-le ci-dessus.' : 'Tout est déjà rangé.';
  const name = basename(dir);
  const busy = organizer.status !== null;

  const start = async () => {
    if (!plan || !path) return;
    setChanged(false);
    const sure = await dialogs.confirm({
      title: `Ranger ${formatCount(plan.files, 'fichier')} ?`,
      message: `Ils seront déplacés sur le disque, dans ${formatCount(plan.folders.length, 'dossier')} de « ${name} ». Aucun fichier n’est renommé, remplacé ni supprimé ; les dossiers laissés vides sont retirés. Vous pourrez tout remettre en place depuis la page Dossiers, même après avoir quitté MetaMap.`,
      confirmLabel: 'Ranger',
    });
    if (!sure) return;
    // Une copie ou une synchronisation a pu ajouter des fichiers depuis l'aperçu : une vidéo arrivée
    // après sa photo resterait seule. On ne range que ce qui a été montré.
    const fresh = await listFolderNames(path).catch(() => 'error' as const);
    if (JSON.stringify(fresh) !== JSON.stringify(listing)) {
      setListing(fresh);
      setChanged(fresh !== 'error');
      return;
    }
    if (await organizer.organize(dir, plan)) onClose();
  };

  const body = () => {
    if (organizer.status) return <OrganizeProgress status={organizer.status} onCancel={organizer.cancel} />;
    if (!path || listing === 'error') return <p className="text-muted">Ce dossier n’a pas pu être lu. Vérifiez que son disque est branché, puis revenez ici.</p>;
    if (!checks || !check) return <p className="text-muted">Lecture des noms de fichiers…</p>;
    if (!allowed) {
      const inside = reservedFolders(checks);
      const sorted = inside.filter((folder) => isAlreadySorted(folder.rel));
      const others = inside.filter((folder) => !isAlreadySorted(folder.rel));
      const named = others.filter((folder) => isNamedByUser(basename(folder.rel)));
      const generic = others.filter((folder) => !isNamedByUser(basename(folder.rel)));
      const openInside = (rel: string) => onOpen(`${dir}/${rel}`);
      return (
        <>
          <Panel
            title={check.media === 0 ? 'Aucune photo à ranger ici' : 'Ce dossier n’est pas réservé aux photos'}
            note={check.media > 0 && 'MetaMap ne range que les dossiers qui contiennent seulement des photos, des vidéos et leurs informations, pour ne rien déranger d’autre.'}
          >
            {check.blocks.length > 0 && (
              <ul className="flex flex-col gap-2 px-5 py-4">
                {check.blocks.slice(0, MAX_BLOCKS).map((block) => (
                  <li key={`${block.rel}:${block.reason}`} className="flex gap-2.5 text-sm">
                    <ShieldAlert className="mt-0.5 size-4 shrink-0 text-faint" aria-hidden />
                    <span title={block.rel}>{blockText(block, dir)}</span>
                  </li>
                ))}
                {check.blocks.length > MAX_BLOCKS && <li className="pl-6.5 text-sm text-muted">et {formatCount(check.blocks.length - MAX_BLOCKS, 'autre raison', 'autres raisons')} du même genre.</li>}
              </ul>
            )}
          </Panel>
          <Proposals
            title={`${formatCount(generic.length, 'dossier')} à ranger à l’intérieur`}
            note="Dossiers d’appareil ou de sauvegarde, réservés aux photos. Chacun est rangé à part."
            folders={generic}
            onOpen={openInside}
          />
          <Proposals
            title={formatCount(named.length, 'dossier que vous avez nommé', 'dossiers que vous avez nommés')}
            note="Vous pouvez ranger celui d’un téléphone ou d’un appareil. Laissez un album tel quel : ses photos seraient réparties par jour."
            folders={named}
            onOpen={openInside}
          />
          {sorted.length > 0 && (
            <p className="px-1 text-[15px] leading-relaxed text-muted">
              {formatCount(sorted.length, 'dossier porte', 'dossiers portent')} déjà une date et un nom, par exemple « {basename(sorted[0].rel)} » : rien à y ranger.
            </p>
          )}
        </>
      );
    }
    if (!plan) return <p className="text-muted">Préparation du rangement…</p>;
    return (
      <>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          <Segmented label="Façon de ranger" value={mode} options={MODES} onChange={setMode} />
          <p className="min-w-0 flex-1 basis-72 text-sm leading-relaxed text-muted">
            {mode === 'day'
              ? `Un dossier par mois, et dedans un dossier pour chaque jour d’au moins ${MIN_DAY_SHOTS} photos, avec son lieu. Les autres jours restent dans celui du mois.`
              : 'Un dossier par mois, rangé dans son année, sans séparer les jours.'}
          </p>
        </div>

        {years.map((year) => {
          const list = plan.folders.filter((folder) => folder.year === year).reverse();
          const rows = (shown: PlannedFolder[]) => (
            <ul className="divide-y divide-line">
              {shown.map((folder) => (
                <PlannedRow
                  key={folder.key}
                  folder={folder}
                  quietDays={mode === 'day' && folder.key === folder.month}
                  items={known}
                  onRename={(title) => setTitles((current) => new Map([...current, [folder.key, title]]))}
                />
              ))}
            </ul>
          );
          return (
            <Panel key={year} title={year}>
              {mode === 'month'
                ? rows(list)
                : [...new Set(list.map((folder) => folder.month))].map((month) => {
                    const inMonth = list.filter((folder) => folder.month === month);
                    return (
                      <section key={month} aria-label={month} className="border-line [&+section]:border-t">
                        <h4 className="flex items-center gap-2 border-b border-line bg-surface-2 px-5 py-2 text-sm font-semibold tabular-nums">
                          <Folder className="size-4 text-muted" aria-hidden />
                          {month}
                          <span className="font-normal text-muted">{formatMonth(new Date(Number(month.slice(0, 4)), Number(month.slice(5)) - 1))}</span>
                          <span className="ml-auto font-normal text-muted">{formatCount(inMonth.reduce((sum, folder) => sum + folder.files, 0), 'fichier')}</span>
                        </h4>
                        {rows(inMonth)}
                      </section>
                    );
                  })}
            </Panel>
          );
        })}
        {plan.kept.length > 0 && (
          <Panel title="Vos dossiers nommés" note="Ils restent tels quels. Activez ceux dont vous voulez aussi répartir les photos.">
            <ul className="divide-y divide-line">
              {plan.kept.map((folder) => (
                <li key={folder.rel} className="flex items-center gap-3 px-5 py-2.5">
                  <span className="min-w-0 flex-1 truncate">{folder.rel}</span>
                  <span className="text-sm text-muted tabular-nums">{formatCount(folder.media, 'élément')}</span>
                  <Switch checked={false} label={`Ranger aussi ${folder.rel}`} onChange={() => setIncluded((current) => new Set([...current, folder.rel]))} />
                </li>
              ))}
            </ul>
          </Panel>
        )}
        {included.size > 0 && (
          <Panel title="Dossiers nommés rangés aussi">
            <ul className="divide-y divide-line">
              {[...included].map((rel) => (
                <li key={rel} className="flex items-center gap-3 px-5 py-2.5">
                  <span className="min-w-0 flex-1 truncate">{rel}</span>
                  <Switch checked label={`Ranger aussi ${rel}`} onChange={() => setIncluded((current) => new Set([...current].filter((entry) => entry !== rel && !isUnder(entry, rel))))} />
                </li>
              ))}
            </ul>
          </Panel>
        )}
        <Staying staying={plan.staying} />
      </>
    );
  };

  return (
    <div className="mx-auto max-w-4xl px-4 pt-2 pb-28 sm:px-6">
      <Button size="sm" variant="ghost" className="-ml-3" icon={<ArrowLeft className="size-4" />} onClick={onClose}>
        Dossiers
      </Button>
      <h2 className="mt-2 font-display text-2xl font-semibold tracking-tight">Ranger « {name} »</h2>
      <p className="mt-1.5 mb-6 max-w-[64ch] leading-relaxed text-muted">
        MetaMap répartit les photos et les vidéos dans de vrais dossiers, lisibles sur Mac, Windows ou un NAS.
        {plan && ' Voici ce qui changerait ; rien ne bouge avant votre accord.'}
      </p>
      {changed && (
        <p role="status" className="mb-5 rounded-xl border border-line bg-surface px-5 py-3 text-[15px]">
          Des fichiers ont été ajoutés ou retirés dans ce dossier entre-temps : rien n’a été déplacé, et l’aperçu est à jour. Vérifiez-le, puis recommencez.
        </p>
      )}
      <div className="flex flex-col gap-5">{body()}</div>

      {plan && !busy && (
        <div className="sticky bottom-4 z-10 mt-5 flex flex-wrap items-center gap-4 rounded-2xl border border-line bg-surface px-5 py-3.5 shadow-lg">
          <Button variant="primary" icon={<FolderTree className="size-[18px]" />} disabled={plan.files === 0 || reading} onClick={() => void start()}>
            Ranger…
          </Button>
          <p className="min-w-0 flex-1 basis-60 text-[15px]">
            {plan.files > 0 ? (
              <>
                <strong className="font-semibold tabular-nums">{formatCount(plan.files, 'fichier')}</strong> dans {formatCount(plan.folders.length, 'dossier')}
                {reading && <span className="block text-sm text-muted">Attendez la fin de la lecture en cours : toutes les dates ne sont pas encore connues.</span>}
              </>
            ) : (
              nothingToMove
            )}
          </p>
        </div>
      )}
    </div>
  );
}
