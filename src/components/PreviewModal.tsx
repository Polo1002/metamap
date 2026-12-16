import React, { useState, useEffect } from 'react';
import { MediaItem } from '../lib/media';
import { ArrowLeft, Share2, ZoomIn, ZoomOut, Info, Star, Trash2, X, MapPin, Calendar, Camera, File as FileIcon, Edit2, MapPinOff } from 'lucide-react';
import { formatBytes, cn } from '../lib/utils';
import LeafletMap from './LeafletMap';
import EditModal from './EditModal';
import exifr from 'exifr';
import heic2any from 'heic2any';

interface PreviewModalProps {
  media: MediaItem;
  onClose: () => void;
  onNext: () => void;
  onPrev: () => void;
  hasNext: boolean;
  hasPrev: boolean;
  onToggleFavorite: () => void;
  onDelete: () => void;
  onSaveCopy?: (file: File) => void;
}

export default function PreviewModal({
  media,
  onClose,
  onNext,
  onPrev,
  hasNext,
  hasPrev,
  onToggleFavorite,
  onDelete,
  onSaveCopy
}: PreviewModalProps) {
  const [showInfo, setShowInfo] = useState(false);
  const [isZoomed, setIsZoomed] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [zoomScale, setZoomScale] = useState(1);
  const [zoomOrigin, setZoomOrigin] = useState({ x: 50, y: 50 });
  const [isDragging, setIsDragging] = useState(false);
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [rawMeta, setRawMeta] = useState<any>(null);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [fullUrl, setFullUrl] = useState<string>('');

  useEffect(() => {
    let isActive = true;
    let url = '';
    
    if (media.type === 'image' && media.file.name.toLowerCase().match(/\.(heic|heif)$/)) {
       heic2any({ blob: media.file, toType: 'image/jpeg' }).then(blob => {
          url = URL.createObjectURL(blob as Blob);
          if (isActive) setFullUrl(url);
       }).catch(() => {
          if (isActive) setFullUrl('');
       });
    } else {
       url = URL.createObjectURL(media.file);
       setFullUrl(url);
    }
    
    return () => {
       isActive = false;
       if (url) URL.revokeObjectURL(url);
    };
  }, [media]);

  const handleLoadMetadata = async () => {
    if (rawMeta) {
      setRawMeta(null);
      return;
    }
    setLoadingMeta(true);
    try {
      const exif = await exifr.parse(media.file, { tiff: true, exif: true, gps: true });
      if (exif) {
        setRawMeta(exif);
      } else {
        setRawMeta({ message: "Aucune métadonnée détaillée trouvée pour ce fichier." });
      }
    } catch (e) {
      setRawMeta({ error: "Impossible de lire les métadonnées de ce fichier." });
    } finally {
      setLoadingMeta(false);
    }
  };

  const handleShare = async () => {
    if (navigator.share) {
      try {
        await navigator.share({
          title: media.name,
          text: media.description || 'Regardez ce média !',
          files: [media.file]
        });
      } catch (err) {
        console.error('Erreur de partage:', err);
      }
    } else {
      alert("La fonction de partage n'est pas supportée par ce navigateur.");
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLImageElement>) => {
    // Zoom in or out progressively
    const scaleFactor = Math.exp(-e.deltaY * 0.005);
    
    const rect = e.currentTarget.getBoundingClientRect();
    const clientX = e.clientX;
    const clientY = e.clientY;

    setZoomScale(prev => {
       const newScale = Math.min(Math.max(prev * scaleFactor, 1), 15);
       if (prev === 1 && newScale > 1) {
          const x = ((clientX - rect.left) / rect.width) * 100;
          const y = ((clientY - rect.top) / rect.height) * 100;
          setZoomOrigin({ x, y });
       }
       return newScale;
    });
  };

  // Keep isZoomed in sync with zoomScale
  useEffect(() => {
    setIsZoomed(zoomScale > 1);
  }, [zoomScale]);

  const handlePointerDown = (e: React.PointerEvent<HTMLImageElement>) => {
    if (zoomScale > 1) {
      setIsDragging(true);
      setDragStart({ x: e.clientX, y: e.clientY });
      e.currentTarget.setPointerCapture(e.pointerId);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLImageElement>) => {
    if (isDragging && zoomScale > 1) {
      const dx = e.clientX - dragStart.x;
      const dy = e.clientY - dragStart.y;
      
      const rect = e.currentTarget.getBoundingClientRect();
      const unscaledW = rect.width / zoomScale;
      const unscaledH = rect.height / zoomScale;
      
      const dOx = (-dx / (unscaledW * (zoomScale - 1))) * 100;
      const dOy = (-dy / (unscaledH * (zoomScale - 1))) * 100;
      
      setZoomOrigin(prev => ({
        x: Math.max(0, Math.min(100, prev.x + dOx)),
        y: Math.max(0, Math.min(100, prev.y + dOy))
      }));
      
      setDragStart({ x: e.clientX, y: e.clientY });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLImageElement>) => {
    if (isDragging) {
      setIsDragging(false);
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const getMinimapBox = () => {
    if (zoomScale <= 1.01) return null;
    const width = 100 / zoomScale;
    const height = 100 / zoomScale;
    const left = zoomOrigin.x - (zoomOrigin.x / zoomScale);
    const top = zoomOrigin.y - (zoomOrigin.y / zoomScale);
    return { left: `${left}%`, top: `${top}%`, width: `${width}%`, height: `${height}%` };
  };

  const getMinimapContainerStyle = () => {
    const aspect = (media.width || 1) / (media.height || 1);
    if (aspect > 1) {
      return { width: '128px', height: `${128 / aspect}px` };
    } else {
      return { height: '128px', width: `${128 * aspect}px` };
    }
  };

  // Keyboard navigation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (showEdit) return;
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight' && hasNext) onNext();
      if (e.key === 'ArrowLeft' && hasPrev) onPrev();
      if (e.key === 'i' || e.key === 'I') setShowInfo(prev => !prev);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, onNext, onPrev, hasNext, hasPrev, showEdit]);

  // Reset zoom on media change
  useEffect(() => {
    setIsZoomed(false);
    setZoomScale(1);
    setRawMeta(null);
  }, [media.id]);

  const dateMain = media.date.getDate() + ' ' + media.monthStr.split(' ')[0].substring(0, 4).toLowerCase() + '. ' + media.date.getFullYear();
  const dateSub = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'][media.date.getDay()] + ', ' + media.date.getHours().toString().padStart(2, '0') + ':' + media.date.getMinutes().toString().padStart(2, '0');

  const mpx = Math.round((media.width * media.height) / 1000000 * 10) / 10;
  const is8K = (media.width >= 7680 || media.height >= 7680);
  const is4K = !is8K && (media.width >= 3500 || media.height >= 3500);

  // We add url field back just for EditModal temporarily using our generated fullUrl
  const editableMedia = { ...media, url: fullUrl };

  return (
    <>
      <div className="fixed inset-0 bg-black z-50 flex overflow-hidden">
        <div className={cn("flex-1 h-full flex flex-col relative transition-all duration-300", showInfo ? "mr-[360px]" : "")}>
          
          {/* Top Bar */}
          <div className="h-16 w-full flex justify-between items-center px-4 text-white z-20 bg-gradient-to-b from-black/70 to-transparent absolute top-0 left-0">
            <button onClick={onClose} className="p-2 rounded-full hover:bg-white/15 transition-colors" title="Retour (Échap)">
              <ArrowLeft className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-2">
              {media.type === 'image' && (
                <button onClick={() => setShowEdit(true)} className="p-2 rounded-full hover:bg-white/15 transition-colors" title="Éditer">
                  <Edit2 className="w-5 h-5" />
                </button>
              )}
              <button 
                onClick={() => {
                  const a = document.createElement('a');
                  a.href = fullUrl;
                  a.download = media.name;
                  a.click();
                }} 
                className="p-2 rounded-full hover:bg-white/15 transition-colors" 
                title="Télécharger"
              >
                <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/></svg>
              </button>
              <button onClick={handleShare} className="p-2 rounded-full hover:bg-white/15 transition-colors" title="Partager">
                <Share2 className="w-5 h-5" />
              </button>
              
              <div className="flex flex-wrap items-center gap-1 mr-1">
                {is8K && (
                   <div className="bg-white/20 text-white px-2 py-0.5 rounded border border-white/20 text-xs font-bold">
                     8K
                   </div>
                )}
                {(!is8K && !is4K) && (
                   <div className="bg-white/20 text-white px-2 py-0.5 rounded border border-white/20 text-xs font-bold line-through">
                     4K
                   </div>
                )}
                {(media.metadataCount < 10) && (
                   <div className="bg-white/20 text-white px-2 py-0.5 rounded border border-white/20 text-xs font-bold line-through">
                     M
                   </div>
                )}
                {(media.lat === undefined || media.lon === undefined) && (
                   <div className="bg-white/20 text-white px-2 py-0.5 rounded border border-white/20 flex items-center justify-center">
                     <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide lucide-map-pin-off"><path d="M5.43 5.43A6 6 0 0 0 4 9.5c0 4.1 6 10.5 8 12.5a50.9 50.9 0 0 0 3.2-3.83"/><path d="M10.87 5.25a6 6 0 0 1 8.8 7.82"/><path d="m2 2 20 20"/></svg>
                   </div>
                )}
              </div>

            {media.type === 'image' && (
              <button onClick={() => { setIsZoomed(!isZoomed); setZoomScale(isZoomed ? 1 : 2); setZoomOrigin({ x: 50, y: 50 }); }} className="p-2 rounded-full hover:bg-white/15 transition-colors" title="Zoomer">
                {isZoomed || zoomScale > 1 ? <ZoomOut className="w-5 h-5" /> : <ZoomIn className="w-5 h-5" />}
              </button>
            )}
            <button onClick={() => setShowInfo(!showInfo)} className="p-2 rounded-full hover:bg-white/15 transition-colors" title="Infos (I)">
              <Info className={cn("w-5 h-5", showInfo ? "fill-white text-black" : "")} />
            </button>
            <button onClick={onToggleFavorite} className="p-2 rounded-full hover:bg-white/15 transition-colors ml-2" title="Favoris">
              <Star className={cn("w-5 h-5", media.isFavorite ? "fill-yellow-400 text-yellow-400" : "")} />
            </button>
            <button onClick={onDelete} className="p-2 rounded-full hover:bg-white/15 transition-colors" title="Supprimer">
              <Trash2 className="w-5 h-5" />
            </button>
            </div>
          </div>

          {/* Minimap (Google Photos style) */}
          {getMinimapBox() && (
            <div className="absolute top-20 left-4 z-30 pointer-events-none flex items-center justify-center w-32 h-32">
              <div 
                className="relative bg-black/50 border border-white/20 rounded overflow-hidden shadow-lg"
                style={getMinimapContainerStyle()}
              >
                <img src={fullUrl} className="w-full h-full object-cover opacity-50" />
                <div 
                  className="absolute border-2 border-blue-500 bg-blue-500/20"
                  style={getMinimapBox() as any}
                />
              </div>
            </div>
          )}

          {/* Main Media Display */}
          <div className="flex-1 flex items-center justify-center overflow-hidden min-h-0 min-w-0 absolute inset-0 pt-16">
            {media.type === 'video' ? (
              <video 
                src={fullUrl || undefined} 
                controls 
                autoPlay 
                className="max-w-full max-h-full h-full w-full outline-none object-contain"
              />
            ) : (
              <img 
                src={fullUrl || undefined} 
                alt={media.name}
                className={cn(
                  "ease-out cursor-zoom-in select-none w-full h-full object-contain",
                  (isZoomed || zoomScale > 1) ? "cursor-grab active:cursor-grabbing transition-none" : "transition-transform duration-250"
                )}
                style={{ 
                  transform: `scale(${zoomScale})`, 
                  transformOrigin: `${zoomOrigin.x}% ${zoomOrigin.y}%` 
                }}
                onClick={(e) => {
                  if (zoomScale > 1 && !isDragging) {
                    setIsZoomed(false);
                    setZoomScale(1);
                  } else if (zoomScale <= 1) {
                    setIsZoomed(true);
                    
                    const rect = e.currentTarget.getBoundingClientRect();
                    const x = ((e.clientX - rect.left) / rect.width) * 100;
                    const y = ((e.clientY - rect.top) / rect.height) * 100;
                    
                    setZoomOrigin({ x, y });
                    setZoomScale(2);
                  }
                }}
                onWheel={handleWheel}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerLeave={handlePointerUp}
                draggable={false}
              />
            )}
          </div>

          {/* Navigation Arrows */}
          {hasPrev && (
            <div className="absolute left-4 top-1/2 -translate-y-1/2 p-4 cursor-pointer hover:bg-white/10 rounded-full transition text-white" onClick={onPrev}>
              <ArrowLeft className="w-6 h-6" />
            </div>
          )}
          {hasNext && (
            <div className="absolute right-4 top-1/2 -translate-y-1/2 p-4 cursor-pointer hover:bg-white/10 rounded-full transition text-white rotate-180" onClick={onNext}>
              <ArrowLeft className="w-6 h-6" />
            </div>
          )}
        </div>

        {/* Info Sidebar */}
        <div className={cn(
          "w-[360px] bg-white h-full absolute right-0 top-0 transition-transform duration-300 ease-in-out z-40 flex flex-col shadow-2xl",
          showInfo ? "translate-x-0" : "translate-x-full"
        )}>
          <div className="h-16 flex items-center px-4 border-b border-gray-200 shrink-0">
            <button onClick={() => setShowInfo(false)} className="p-2 rounded-full hover:bg-gray-100 transition-colors">
              <X className="w-5 h-5 text-gray-600" />
            </button>
            <div className="text-lg text-gray-800 ml-2 font-medium">Infos</div>
          </div>

          <div className="flex-1 overflow-y-auto p-5 flex flex-col gap-6">
            <div className="text-sm text-gray-900 leading-relaxed font-medium">
              {media.description || <span className="text-[#0b57d0] hover:underline cursor-pointer font-normal">Ajouter une description</span>}
            </div>

            <div>
              <div className="text-sm font-medium text-gray-800 mb-3">Détails</div>
              
              <div className="flex gap-4 items-start mb-4">
                <Calendar className="w-5 h-5 text-gray-600 shrink-0 mt-0.5" />
                <div className="flex flex-col gap-0.5">
                  <div className="text-sm text-gray-900">{dateMain}</div>
                  <div className="text-xs text-gray-500">{dateSub}</div>
                </div>
              </div>

              <div className="flex gap-4 items-start mb-4">
                <Camera className="w-5 h-5 text-gray-600 shrink-0 mt-0.5" />
                <div className="flex flex-col gap-0.5 w-full">
                  <div className="text-sm text-gray-900">{media.make && media.model ? media.make + ' ' + media.model : 'Appareil inconnu'}</div>
                  <div className="text-xs text-gray-500">{media.exifDetails || '-'}</div>
                  <div className="text-[11px] text-gray-400 mt-0.5">{media.metadataCount} élément(s) de métadonnées</div>
                  {media.fps && <div className="text-[11px] text-gray-400 mt-0.5">{media.fps} FPS</div>}
                  <div className="text-[11px] text-gray-400 font-mono break-all mt-0.5">{media.path}</div>
                  
                  <button 
                    onClick={handleLoadMetadata}
                    disabled={loadingMeta}
                    className="mt-2 w-full py-1.5 px-3 bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-medium rounded-md transition-colors text-center disabled:opacity-50"
                  >
                    {loadingMeta ? "Chargement..." : rawMeta ? "Masquer les métadonnées" : "Afficher toutes les métadonnées"}
                  </button>
                  
                  {rawMeta && (
                    <div className="mt-2 p-3 bg-gray-50 rounded-md border border-gray-200 text-[10px] text-gray-600 font-mono max-h-[300px] overflow-y-auto whitespace-pre-wrap break-words">
                      {typeof rawMeta === 'object' && !rawMeta.error && !rawMeta.message ? (
                        Object.entries(rawMeta).map(([k, v]) => (
                          <div key={k} className="mb-1 border-b border-gray-100 pb-1">
                            <span className="font-bold text-gray-700">{k}:</span> {v !== null && v !== undefined ? String(v) : 'null'}
                          </div>
                        ))
                      ) : (
                        rawMeta.error || rawMeta.message
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex gap-4 items-start">
                <FileIcon className="w-5 h-5 text-gray-600 shrink-0 mt-0.5" />
                <div className="flex flex-col gap-0.5 w-full">
                  <div className="text-sm text-gray-900">{media.name}</div>
                  <div className="text-xs text-gray-500">{mpx > 0 ? mpx + ' Mpx  ' + media.width + ' × ' + media.height : media.width + ' × ' + media.height}</div>
                  <div className="text-xs text-gray-500">{formatBytes(media.size)}</div>
                </div>
              </div>
            </div>

            {media.lat !== undefined && media.lon !== undefined && (
              <div>
                <div className="text-sm font-medium text-gray-800 mb-3">Lieu</div>
                <div className="flex gap-4 items-start">
                  <MapPin className="w-5 h-5 text-gray-600 shrink-0 mt-0.5" />
                  <div className="flex-1 rounded-xl overflow-hidden h-[180px] bg-gray-100 border border-gray-200">
                    <LeafletMap 
                      lat={media.lat} 
                      lon={media.lon} 
                      className="w-full h-full"
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      
      {showEdit && (
        <EditModal 
          media={editableMedia as any} 
          onClose={() => setShowEdit(false)} 
          onSaveCopy={onSaveCopy}
        />
      )}
    </>
  );
}
