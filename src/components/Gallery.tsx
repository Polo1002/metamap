import React, { useMemo, useState, useEffect, useRef } from 'react';
import { MediaItem, generateThumbnail } from '../lib/media';
import { Play, Star, CheckCircle2 } from 'lucide-react';
import { cn } from '../lib/utils';

interface GalleryItemProps {
  photo: MediaItem;
  globalIndex: number;
  isSelected: boolean;
  selectionMode: boolean;
  onSelect: (index: number) => void;
  onToggleSelect: (id: string) => void;
  showQualityBadges?: boolean;
  showLocationMissingBadge?: boolean;
  showMetaMissingBadge?: boolean;
}

const GalleryItem = ({ photo, globalIndex, isSelected, selectionMode, onSelect, onToggleSelect, showQualityBadges = true, showLocationMissingBadge = true, showMetaMissingBadge = true }: GalleryItemProps) => {
  const [inView, setInView] = useState(false);
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // We observe with a reasonable root margin (e.g. 800px is ~4 rows)
    const observer = new IntersectionObserver(([entry]) => {
      setInView(entry.isIntersecting);
    }, { rootMargin: '800px 0px' });
    
    if (containerRef.current) observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let isActive = true;

    if (inView) {
      generateThumbnail(photo).then(url => {
        if (isActive) {
          setThumbUrl(url);
        }
      });
    } else {
      setThumbUrl(null);
    }

    return () => {
      isActive = false;
    };
  }, [inView, photo]);

  const aspectRatio = (photo.width && photo.height) ? (photo.width / photo.height) : 1.33;
  const targetHeight = 190;
  const flexBasis = aspectRatio * targetHeight;
  const isLandscape = (photo.width || 1) > (photo.height || 1);
  
  const is8K = (photo.width >= 7680 || photo.height >= 7680);
  const is4K = !is8K && (photo.width >= 3500 || photo.height >= 3500); // Updated to 3500
  
  // Max width constraint: 50% for landscape, 25% for portrait
  const maxWidth = isLandscape ? 'calc(50% - 4px)' : 'calc(25% - 4px)';

  return (
    <div 
      ref={containerRef}
      className={cn(
        "group relative overflow-hidden bg-gray-200 cursor-pointer rounded-sm hover:brightness-90 hover:scale-[0.995] transition-all duration-150",
        isSelected ? "ring-4 ring-blue-500 ring-inset brightness-90 scale-[0.98]" : ""
      )}
      style={{ flexGrow: flexBasis, flexBasis: flexBasis + 'px', height: targetHeight + 'px', maxWidth: maxWidth }}
      onClick={() => {
        if (selectionMode) {
          onToggleSelect(photo.id);
        } else {
          onSelect(globalIndex);
        }
      }}
    >
      {thumbUrl && (
        <img 
          src={thumbUrl} 
          alt={photo.name}
          className="w-full h-full object-cover"
        />
      )}
      {photo.isFavorite && (
        <div className="absolute top-2 left-2 bg-black/60 text-yellow-400 w-6 h-6 rounded-full flex items-center justify-center backdrop-blur-sm z-10">
          <Star className="w-3.5 h-3.5 fill-current" />
        </div>
      )}
      
      {!selectionMode && (
        <button 
          onClick={(e) => {
            e.stopPropagation();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(photo.file);
            a.download = photo.name;
            a.click();
            URL.revokeObjectURL(a.href);
          }}
          className="absolute top-2 left-2 z-20 bg-black/60 text-white w-7 h-7 rounded-full flex items-center justify-center backdrop-blur-sm opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/80"
          style={{ display: photo.isFavorite ? 'none' : 'flex' }}
          title="Télécharger"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>
        </button>
      )}

      {/* When favorite is showing, move download button below it */}
      {!selectionMode && photo.isFavorite && (
        <button 
          onClick={(e) => {
            e.stopPropagation();
            const a = document.createElement('a');
            a.href = URL.createObjectURL(photo.file);
            a.download = photo.name;
            a.click();
            URL.revokeObjectURL(a.href);
          }}
          className="absolute top-9 left-2 z-20 bg-black/60 text-white w-6 h-6 rounded-full flex items-center justify-center backdrop-blur-sm opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/80"
          title="Télécharger"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>
        </button>
      )}

      <div className="absolute top-2 right-2 flex flex-wrap justify-end gap-1 z-10 max-w-[70%]">
        {showQualityBadges && is8K && (
           <div className="bg-black/50 text-white px-1.5 py-0.5 rounded border border-white/20 text-[10px] font-bold">
             8K
           </div>
        )}
        {showQualityBadges && (!is8K && !is4K) && (
           <div className="bg-black/50 text-white px-1.5 py-0.5 rounded border border-white/20 text-[10px] font-bold line-through">
             4K
           </div>
        )}
        {showMetaMissingBadge && (photo.metadataCount < 10) && (
           <div className="bg-black/50 text-white px-1.5 py-0.5 rounded border border-white/20 text-[10px] font-bold line-through">
             M
           </div>
        )}
        {showLocationMissingBadge && (photo.lat === undefined || photo.lon === undefined) && (
           <div className="bg-black/50 text-white px-1.5 py-0.5 rounded border border-white/20 flex items-center justify-center">
             <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide lucide-map-pin-off"><path d="M5.43 5.43A6 6 0 0 0 4 9.5c0 4.1 6 10.5 8 12.5a50.9 50.9 0 0 0 3.2-3.83"/><path d="M10.87 5.25a6 6 0 0 1 8.8 7.82"/><path d="m2 2 20 20"/></svg>
           </div>
        )}
      </div>

      {photo.type === 'video' && (
        <div className="absolute bottom-2 right-2 bg-black/65 text-white px-2 py-0.5 rounded-full text-[11px] font-bold flex items-center gap-1 backdrop-blur-sm z-10">
          <Play className="w-3 h-3 fill-current" /> Vidéo
        </div>
      )}
      
      {selectionMode && (
        <div className="absolute top-2 left-2 z-20">
          <CheckCircle2 className={cn("w-6 h-6 drop-shadow-md", isSelected ? "text-blue-500 fill-white" : "text-white/80")} />
        </div>
      )}
    </div>
  );
}


interface GalleryProps {
  photos: MediaItem[];
  onSelect: (index: number) => void;
  selectionMode: boolean;
  selectedIds: Set<string>;
  onToggleSelect: (id: string) => void;
  showQualityBadges?: boolean;
  showLocationMissingBadge?: boolean;
  showMetaMissingBadge?: boolean;
}

export default function Gallery({ photos, onSelect, selectionMode, selectedIds, onToggleSelect, showQualityBadges = true, showLocationMissingBadge = true, showMetaMissingBadge = true }: GalleryProps) {
  if (!photos || photos.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-[60vh] text-gray-500 dark:text-gray-400 text-base transition-colors">
        Aucun média à afficher dans cette section
      </div>
    );
  }

  // Group photos by monthStr
  const groups = useMemo(() => {
    const map = new Map<string, MediaItem[]>();
    photos.forEach(photo => {
      if (!map.has(photo.monthStr)) {
        map.set(photo.monthStr, []);
      }
      map.get(photo.monthStr)!.push(photo);
    });
    return Array.from(map.entries());
  }, [photos]);

  return (
    <div className="flex flex-col gap-8 pb-10">
      {groups.map(([monthStr, items]) => (
        <div key={monthStr}>
          <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mt-6 mb-3 first:mt-0 transition-colors">
            {monthStr}
          </h2>
          <div className="flex flex-wrap gap-1">
            {items.map((photo) => {
              const globalIndex = photos.findIndex(p => p.id === photo.id);
              const isSelected = selectedIds.has(photo.id);
              return (
                <GalleryItem 
                  key={photo.id}
                  photo={photo}
                  globalIndex={globalIndex}
                  isSelected={isSelected}
                  selectionMode={selectionMode}
                  onSelect={onSelect}
                  onToggleSelect={onToggleSelect}
                  showQualityBadges={showQualityBadges}
                  showLocationMissingBadge={showLocationMissingBadge}
                  showMetaMissingBadge={showMetaMissingBadge}
                />
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
