import { Check, Copy, QrCode, ScanText, Shapes } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { copyText } from '../../lib/clipboard';
import { describeLabels, loadDictionary } from '../../lib/contentDictionary';
import type { MediaItem } from '../../types';
import { photoAnalysis } from '../../platform/desktop';
import { Button } from '../ui/Button';
import { Row } from './Row';

interface Content {
  path: string;
  names: string[];
  text: string;
  codes: string[];
}

/** Ce que l'analyse a vu et lu sur la photo ; null si rien, ou pas encore analysée. */
function usePhotoContent(item: MediaItem): Content | null {
  const { path } = item.file;
  const [content, setContent] = useState<Content | null>(null);
  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    Promise.all([photoAnalysis(path), loadDictionary()]).then(
      ([found, dictionary]) => {
        if (!cancelled) setContent(found && { path, names: describeLabels(found.labels, dictionary), text: found.text.trim(), codes: found.codes });
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [path]);
  return content?.path === path ? content : null;
}

function CopyableText({ icon, title, text }: { icon: ReactNode; title: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () =>
    copyText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      },
      () => undefined,
    );
  return (
    <Row icon={icon}>
      <div className="flex items-center justify-between gap-2">
        <p>{title}</p>
        <Button variant="ghost" size="sm" className="-my-1.5 -mr-3" icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />} onClick={() => void copy()} aria-label={`Copier : ${title.toLowerCase()}`}>
          {copied ? 'Copié' : 'Copier'}
        </Button>
      </div>
      <p className="scrollbar-thin mt-1 max-h-40 overflow-y-auto text-sm break-words whitespace-pre-line text-muted select-text">{text}</p>
    </Row>
  );
}

/** Application Mac : contenu, texte et codes trouvés sur la photo. Toucher un contenu le recherche. */
export function PhotoContent({ item, onSearch }: { item: MediaItem; onSearch: (query: string) => void }) {
  const content = usePhotoContent(item);
  if (!content) return null;
  return (
    <>
      {content.names.length > 0 && (
        <Row icon={<Shapes />}>
          <p>Sur la photo</p>
          <ul aria-label="Contenu de la photo" className="mt-2 flex flex-wrap gap-1.5 text-[13px]">
            {content.names.map((name) => (
              <li key={name}>
                <button type="button" title={`Rechercher « ${name} »`} onClick={() => onSearch(name)} className="rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-ink hover:border-line-strong hover:text-accent">
                  {name}
                </button>
              </li>
            ))}
          </ul>
        </Row>
      )}
      {content.text && <CopyableText key={`${content.path}:texte`} icon={<ScanText />} title="Texte lu" text={content.text} />}
      {content.codes.length > 0 && <CopyableText key={`${content.path}:codes`} icon={<QrCode />} title={content.codes.length > 1 ? 'Codes' : 'Code'} text={content.codes.join('\n')} />}
    </>
  );
}
