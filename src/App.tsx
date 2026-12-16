import React, { useState, useRef, useEffect, useMemo } from 'react';
import { processFile, MediaItem } from './lib/media';
import { formatBytes } from './lib/utils';
import Sidebar from './components/Sidebar';
import Gallery from './components/Gallery';
import PreviewModal from './components/PreviewModal';
import GlobalMap from './components/GlobalMap';
import ConfirmDialog, { ConfirmDialogProps } from './components/ConfirmDialog';
import { Search, CheckCircle2, Plus, ArrowDownUp, Trash2, RotateCcw, X as XIcon, Folder, ChevronUp, ChevronDown } from 'lucide-react';
import { Album, LoadedFolder, TabConfig, DEFAULT_TAB_CONFIG, TabSection } from './types';

export default function App() {
  const [photos, setPhotos] = useState<MediaItem[]>([]);
  const [currentTab, setCurrentTab] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState({ current: 0, total: 0 });
  const [selectedIndex, setSelectedIndex] = useState<number>(-1);
  // Initialization of state from localStorage
  const loadStored = <T,>(key: string, defaultVal: T, parser?: (v: any) => T): T => {
    try {
      const stored = localStorage.getItem('metamap_' + key);
      if (stored) {
        return parser ? parser(JSON.parse(stored)) : JSON.parse(stored);
      }
    } catch (e) {
      console.warn('Failed to load', key, e);
    }
    return defaultVal;
  };

  const [favorites, setFavorites] = useState<Set<string>>(() => loadStored('favorites', new Set(), v => new Set(v)));
  const [albums, setAlbums] = useState<Album[]>(() => loadStored('albums', [], v => v.map((a: any) => ({ ...a, mediaIds: new Set(a.mediaIds) }))));
  const [tabConfig, setTabConfig] = useState<TabConfig[]>(() => loadStored('tabConfig', DEFAULT_TAB_CONFIG));
  const [mapLanguage, setMapLanguage] = useState<'fr' | 'en'>(() => loadStored('mapLanguage', 'fr'));
  const [showQualityBadges, setShowQualityBadges] = useState(() => loadStored('showQualityBadges', true));
  const [showLocationMissingBadge, setShowLocationMissingBadge] = useState(() => loadStored('showLocationMissingBadge', true));
  const [showMetaMissingBadge, setShowMetaMissingBadge] = useState(() => loadStored('showMetaMissingBadge', true));
  const [theme, setTheme] = useState<'light' | 'dark' | 'auto'>(() => loadStored('theme', 'auto'));

  // Save to localStorage whenever they change
  useEffect(() => { localStorage.setItem('metamap_favorites', JSON.stringify(Array.from(favorites))); }, [favorites]);
  useEffect(() => { localStorage.setItem('metamap_albums', JSON.stringify(albums.map(a => ({ ...a, mediaIds: Array.from(a.mediaIds) })))); }, [albums]);
  useEffect(() => { localStorage.setItem('metamap_tabConfig', JSON.stringify(tabConfig)); }, [tabConfig]);
  useEffect(() => { localStorage.setItem('metamap_mapLanguage', JSON.stringify(mapLanguage)); }, [mapLanguage]);
  useEffect(() => { localStorage.setItem('metamap_showQualityBadges', JSON.stringify(showQualityBadges)); }, [showQualityBadges]);
  useEffect(() => { localStorage.setItem('metamap_showLocationMissingBadge', JSON.stringify(showLocationMissingBadge)); }, [showLocationMissingBadge]);
  useEffect(() => { localStorage.setItem('metamap_showMetaMissingBadge', JSON.stringify(showMetaMissingBadge)); }, [showMetaMissingBadge]);
  useEffect(() => { localStorage.setItem('metamap_theme', JSON.stringify(theme)); }, [theme]);

  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [sortOption, setSortOption] = useState('date-desc');
  const [showAddToAlbumMenu, setShowAddToAlbumMenu] = useState(false);
  const [trashIds, setTrashIds] = useState<Set<string>>(new Set());
  const [confirmDialog, setConfirmDialog] = useState<Omit<ConfirmDialogProps, 'onCancel'> | null>(null);
  const [mergeDialogFiles, setMergeDialogFiles] = useState<File[] | null>(null);

  const [loadedFolders, setLoadedFolders] = useState<LoadedFolder[]>([]);
  const [folderAlreadyExistsDialog, setFolderAlreadyExistsDialog] = useState<{ files: File[], oldDirPath: string, rootFolderId: string, folderName: string, isExcluded: boolean } | null>(null);
  
  const [excludedFolders, setExcludedFolders] = useState<{ id: string, name: string, fileCount: number, size: number, rootFolderId: string, oldDirPath: string }[]>([]);
  const [exclusionError, setExclusionError] = useState<string | null>(null);

  const [importQueue, setImportQueue] = useState<{ files: File[], eTargetValue: string }[]>([]);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const applyTheme = () => {
      if (theme === 'dark') {
        document.documentElement.classList.add('dark');
      } else if (theme === 'light') {
        document.documentElement.classList.remove('dark');
      } else if (theme === 'auto') {
        const isDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
        if (isDark) {
          document.documentElement.classList.add('dark');
        } else {
          document.documentElement.classList.remove('dark');
        }
      }
    };

    applyTheme();

    if (theme === 'auto') {
      const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      const listener = () => applyTheme();
      mediaQuery.addEventListener('change', listener);
      return () => mediaQuery.removeEventListener('change', listener);
    }
  }, [theme]);

  // Input for folder selection
  const fileInputRef = useRef<HTMLInputElement>(null);
  const exclusionInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isProcessing && importQueue.length > 0) {
      const nextImport = importQueue[0];
      setImportQueue(prev => prev.slice(1));
      processFolderSelection(nextImport.files, false);
    }
  }, [isProcessing, importQueue]);

  const handleFolderSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    
    if (isProcessing) {
      alert("Le dossier a été ajouté à la file d'attente d'importation.");
      setImportQueue(prev => [...prev, { files: Array.from(files) as File[], eTargetValue: e.target.value }]);
      e.target.value = '';
      return;
    }

    const isExclusion = e.target === exclusionInputRef.current;
    const fileArray = Array.from(files) as File[];
    
    await processFolderSelection(fileArray, isExclusion);
    
    if (e.target) e.target.value = '';
  };

  const processFolderSelection = async (fileArray: File[], isExclusion: boolean) => {
    const mediaFiles = fileArray.filter(f => f.type.startsWith('image/') || f.type.startsWith('video/') || f.name.toLowerCase().match(/\.(heic|heif)$/));
    
    if (mediaFiles.length === 0) {
      return;
    }

    const firstPath = mediaFiles[0].webkitRelativePath;
    const newRoot = firstPath ? firstPath.split('/')[0] : 'Dossier inconnu';

    let matchedPrefix: string | null = null;
    let matchedRootFolderId: string | null = null;

    if (firstPath) {
      for (const nf of mediaFiles) {
        if (!nf.webkitRelativePath) continue;
        const match = photos.find(p => p.file.name === nf.name && p.size === nf.size);
        if (match && match.path.endsWith(nf.webkitRelativePath)) {
          matchedPrefix = match.path.slice(0, match.path.length - nf.webkitRelativePath.length);
          matchedRootFolderId = match.folderName || null;
          break;
        }
      }
    }

    if (isExclusion) {
      if (matchedRootFolderId !== null && matchedPrefix !== null) {
        const oldDirPath = matchedPrefix + newRoot;
        
        const isAlreadyExcluded = excludedFolders.some(ex => oldDirPath === ex.oldDirPath || oldDirPath.startsWith(ex.oldDirPath + '/'));
        
        if (isAlreadyExcluded) {
          setExclusionError("Ce dossier (ou l'un de ses dossiers parents) est déjà exclu.");
          if (exclusionInputRef.current) exclusionInputRef.current.value = '';
          return;
        }

        const existingFilesInDir = photos.filter(p => p.folderName === matchedRootFolderId && (p.path === oldDirPath || p.path.startsWith(oldDirPath + '/')));
        
        if (existingFilesInDir.length === 0) {
           setExclusionError("Ce dossier ne fait pas partie des dossiers actuellement chargés.");
        } else {
           const removeCount = existingFilesInDir.length;
           const removeSize = existingFilesInDir.reduce((acc, p) => acc + p.size, 0);
           setExcludedFolders(prev => [...prev, {
             id: oldDirPath,
             name: newRoot,
             fileCount: removeCount,
             size: removeSize,
             rootFolderId: matchedRootFolderId,
             oldDirPath
           }]);
        }
      } else {
        setExclusionError("Ce dossier ne fait pas partie des dossiers actuellement chargés.");
      }
      if (exclusionInputRef.current) exclusionInputRef.current.value = '';
      return;
    }

    if (matchedRootFolderId !== null && matchedPrefix !== null) {
      const oldDirPath = matchedPrefix + newRoot;
      const existingFilesInDir = photos.filter(p => p.folderName === matchedRootFolderId && (p.path === oldDirPath || p.path.startsWith(oldDirPath + '/')));

      const existingKeys = new Set(existingFilesInDir.map(p => p.file.name + '|' + p.size));
      let changed = false;
      if (existingFilesInDir.length !== mediaFiles.length) {
        changed = true;
      } else {
        for (const nf of mediaFiles) {
          if (!existingKeys.has(nf.name + '|' + nf.size)) {
            changed = true;
            break;
          }
        }
      }

      const isExcluded = excludedFolders.some(ex => oldDirPath === ex.oldDirPath || oldDirPath.startsWith(ex.oldDirPath + '/'));

      if (!changed) {
        setFolderAlreadyExistsDialog({ files: mediaFiles, oldDirPath, rootFolderId: matchedRootFolderId, folderName: newRoot, isExcluded });
        return;
      } else {
        if (isExcluded) {
          setExcludedFolders(prev => prev.filter(ex => !(oldDirPath === ex.oldDirPath || oldDirPath.startsWith(ex.oldDirPath + '/'))));
        }
        // Changed! Remove old files from this directory and append new ones.
        const filesToRemove = new Set(existingFilesInDir.map(p => p.id));
        setPhotos(prev => prev.filter(p => !filesToRemove.has(p.id)));
        
        // Update the root folder stats to subtract the removed files
        const removeCount = existingFilesInDir.length;
        const removeSize = existingFilesInDir.reduce((acc, p) => acc + p.size, 0);
        setLoadedFolders(prev => prev.map(f => f.id === matchedRootFolderId ? { ...f, fileCount: f.fileCount - removeCount, size: f.size - removeSize } : f).filter(f => f.fileCount > 0));

        processFiles(mediaFiles, true, matchedRootFolderId);
        return;
      }
    }

    // Completely new folder or no overlap detected
    const existingFolder = loadedFolders.find(f => f.name === newRoot);

    if (existingFolder) {
      // It's the same root name, but didn't match the exact files. We assume it's changed.
      const isExcluded = excludedFolders.some(ex => newRoot === ex.oldDirPath || newRoot.startsWith(ex.oldDirPath + '/'));
      if (isExcluded) {
        setExcludedFolders(prev => prev.filter(ex => !(newRoot === ex.oldDirPath || newRoot.startsWith(ex.oldDirPath + '/'))));
      }
      setPhotos(prev => prev.filter(p => p.folderName !== newRoot));
      processFiles(mediaFiles, true, newRoot);
    } else {
      if (photos.length > 0) {
        setMergeDialogFiles(mediaFiles);
      } else {
        processFiles(mediaFiles, false, newRoot);
      }
    }
  };

  const processFiles = async (mediaFiles: File[], append: boolean, rootName: string = '') => {
    setIsProcessing(true);
    setMergeDialogFiles(null);
    setFolderAlreadyExistsDialog(null);
    setProgress({ current: 0, total: mediaFiles.length });

    const abortController = new AbortController();
    abortControllerRef.current = abortController;

    if (!rootName && mediaFiles.length > 0 && mediaFiles[0].webkitRelativePath) {
      rootName = mediaFiles[0].webkitRelativePath.split('/')[0];
    }
    if (!rootName) rootName = 'Dossier inconnu';

    const processed: MediaItem[] = [];
    let count = 0;

    for (const file of mediaFiles) {
      if (abortController.signal.aborted) {
        break;
      }

      if (append) {
         if (photos.some(p => p.name === file.name && p.size === file.size)) {
           count++;
           if (count % 50 === 0 || count === mediaFiles.length) {
             setProgress({ current: count, total: mediaFiles.length });
             await new Promise(r => setTimeout(r, 0));
           }
           continue; 
         }
      }

      const item = await processFile(file);
      if (item) {
        // @ts-ignore (we'll add folderName to MediaItem type if needed, or just append it here)
        item.folderName = rootName;
        processed.push(item);
      }
      count++;
      if (count % 50 === 0 || count === mediaFiles.length) {
        setProgress({ current: count, total: mediaFiles.length });
        await new Promise(r => setTimeout(r, 0));
      }
    }

    if (abortController.signal.aborted) {
      setIsProcessing(false);
      abortControllerRef.current = null;
      return; // Ne pas appliquer les changements
    }

    if (!append) {
      setExcludedFolders([]);
    }

    setLoadedFolders(prev => {
      const next = append ? prev.filter(f => f.name !== rootName) : [];
      return [...next, {
        id: rootName,
        name: rootName,
        fileCount: mediaFiles.length,
        size: mediaFiles.reduce((acc, f) => acc + f.size, 0),
        addedAt: new Date()
      }];
    });

    setPhotos(prev => {
      const basePhotos = append ? prev : [];
      const newPhotosWithFavs = processed.map(p => ({
        ...p,
        isFavorite: favorites.has(p.id)
      }));
      const combined = [...basePhotos, ...newPhotosWithFavs];
      return combined.sort((a, b) => b.date.getTime() - a.date.getTime());
    });
    
    setIsProcessing(false);
  };

  const toggleFavorite = (id: string) => {
    setFavorites(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

    setPhotos(prev => prev.map(p => 
      p.id === id ? { ...p, isFavorite: !p.isFavorite } : p
    ));
  };

  const deleteMedia = (id: string) => {
    if (currentTab === 'trash') {
      requestPermanentDelete([id]);
    } else {
      requestMoveToTrash([id]);
    }
  };

  const requestMoveToTrash = (ids: string[]) => {
    setConfirmDialog({
      isOpen: true,
      title: 'Mettre à la corbeille',
      message: `Voulez-vous vraiment placer ${ids.length} élément(s) dans la corbeille ?`,
      confirmText: 'Mettre à la corbeille',
      danger: true,
      onConfirm: () => {
        setTrashIds(prev => new Set([...prev, ...ids]));
        setSelectionMode(false);
        setSelectedIds(new Set());
        setConfirmDialog(null);
        if (selectedIndex !== -1 && ids.includes(photos[selectedIndex].id)) {
          setSelectedIndex(-1);
        }
      }
    });
  };

  const requestRestore = (ids: string[]) => {
    setConfirmDialog({
      isOpen: true,
      title: 'Restaurer',
      message: `Voulez-vous restaurer ${ids.length} élément(s) de la corbeille ?`,
      confirmText: 'Restaurer',
      danger: false,
      onConfirm: () => {
        setTrashIds(prev => {
          const next = new Set(prev);
          ids.forEach(id => next.delete(id));
          return next;
        });
        setSelectionMode(false);
        setSelectedIds(new Set());
        setConfirmDialog(null);
      }
    });
  };

  const requestPermanentDelete = (ids: string[]) => {
    setConfirmDialog({
      isOpen: true,
      title: 'Suppression définitive',
      message: `Voulez-vous DÉFINITIVEMENT supprimer ${ids.length} élément(s) ? Cette action est irréversible.`,
      confirmText: 'Supprimer définitivement',
      danger: true,
      onConfirm: () => {
        setPhotos(prev => prev.filter(p => !ids.includes(p.id)));
        setTrashIds(prev => {
          const next = new Set(prev);
          ids.forEach(id => next.delete(id));
          return next;
        });
        
        // Also remove from albums
        setAlbums(prev => prev.map(a => {
          const nextIds = new Set(a.mediaIds);
          ids.forEach(id => nextIds.delete(id));
          return { ...a, mediaIds: nextIds };
        }));

        setSelectionMode(false);
        setSelectedIds(new Set());
        setConfirmDialog(null);
        if (selectedIndex !== -1 && ids.includes(photos[selectedIndex].id)) {
          setSelectedIndex(-1);
        }
      }
    });
  };

  const handleCreateAlbum = (name: string) => {
    setAlbums(prev => [...prev, { id: Date.now().toString(), name, mediaIds: new Set() }]);
  };

  const handleAddToAlbum = (albumId: string) => {
    setAlbums(prev => prev.map(a => {
      if (a.id === albumId) {
        const nextIds = new Set(a.mediaIds);
        selectedIds.forEach(id => nextIds.add(id));
        return { ...a, mediaIds: nextIds };
      }
      return a;
    }));
    setSelectionMode(false);
    setSelectedIds(new Set());
    setShowAddToAlbumMenu(false);
  };

  const handleToggleSelect = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Filter and sort photos
  const filteredPhotos = useMemo(() => {
    let filtered = photos;

    if (excludedFolders.length > 0) {
      filtered = filtered.filter(p => !excludedFolders.some(ex => p.folderName === ex.rootFolderId && (p.path === ex.oldDirPath || p.path.startsWith(ex.oldDirPath + '/'))));
    }

    if (currentTab === 'folders') {
      return []; // The folders tab manages its own view, no photos to render directly
    }

    if (currentTab === 'trash') {
      filtered = filtered.filter(p => trashIds.has(p.id));
    } else {
      filtered = filtered.filter(p => !trashIds.has(p.id));
      
      if (currentTab === 'photos') {
        filtered = filtered.filter(p => p.type === 'image');
      } else if (currentTab === 'screenshots') {
        const regex = /Screenshot|Screen_Recording|ScreenRecording|Videocapture|Capture|Enregistrement d'écran|Enregistrement de l'écran/i;
        filtered = filtered.filter(p => regex.test(p.name));
      } else if (currentTab === 'favorites') {
        filtered = filtered.filter(p => p.isFavorite);
      } else if (currentTab === 'videos') {
        filtered = filtered.filter(p => p.type === 'video');
      } else if (currentTab === 'recent') {
        const thirtyDays = 30 * 24 * 3600 * 1000;
        const now = Date.now();
        filtered = filtered.filter(p => (now - p.date.getTime()) <= thirtyDays);
      } else if (currentTab === 'places') {
        filtered = filtered.filter(p => p.lat !== undefined && p.lon !== undefined);
      } else if (currentTab.startsWith('album_')) {
        const albumId = currentTab.replace('album_', '');
        const album = albums.find(a => a.id === albumId);
        if (album) {
          filtered = filtered.filter(p => album.mediaIds.has(p.id));
        } else {
          filtered = [];
        }
      }
    }

    if (searchQuery) {
      const q = searchQuery.toLowerCase().trim();
      filtered = filtered.filter(p => {
        if (p.name.toLowerCase().includes(q)) return true;
        if (p.monthStr.toLowerCase().includes(q)) return true;
        if (p.path.toLowerCase().includes(q)) return true;
        if (p.make?.toLowerCase().includes(q)) return true;
        if (p.model?.toLowerCase().includes(q)) return true;
        if (p.exifDetails?.toLowerCase().includes(q)) return true;
        
        const ext = p.name.split('.').pop()?.toLowerCase();
        if (ext && ext.includes(q)) return true;
        
        const mpx = p.width && p.height ? (p.width * p.height / 1000000).toFixed(1) : '0';
        if (q.includes('mpx') && `${mpx} mpx`.includes(q)) return true;
        if (q.includes('mpx') && `${mpx}mpx`.includes(q)) return true;
        
        if (p.width && p.height && `${p.width}x${p.height}`.includes(q)) return true;
        
        return false;
      });
    }

    filtered = [...filtered].sort((a, b) => {
      switch (sortOption) {
        case 'date-asc': return a.date.getTime() - b.date.getTime();
        case 'name-asc': return a.name.localeCompare(b.name);
        case 'name-desc': return b.name.localeCompare(a.name);
        case 'size-asc': return a.size - b.size;
        case 'size-desc': return b.size - a.size;
        case 'camera': return (a.make || '').localeCompare(b.make || '') || (a.model || '').localeCompare(b.model || '');
        case 'location': return (a.lat || 0) - (b.lat || 0) || (a.lon || 0) - (b.lon || 0);
        case 'type': return (a.name.split('.').pop() || '').localeCompare(b.name.split('.').pop() || '');
        case 'date-desc':
        default: return b.date.getTime() - a.date.getTime();
      }
    });

    return filtered;
  }, [photos, currentTab, searchQuery, albums, sortOption]);

  // Apply theme to document body
  useEffect(() => {
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [theme]);

  // Compute storage info
  const storageInfo = useMemo(() => {
    const sampleSize = photos.reduce((acc, p) => acc + p.size, 0);
    return {
      sampleSizeStr: formatBytes(sampleSize)
    };
  }, [photos]);

  const selectedMedia = selectedIndex >= 0 ? filteredPhotos[selectedIndex] : null;

  return (
    <div className="flex h-screen bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 overflow-hidden font-sans transition-colors duration-200">
      <Sidebar 
        currentTab={currentTab} 
        setCurrentTab={setCurrentTab} 
        storageInfo={storageInfo} 
        albums={albums}
        onCreateAlbum={handleCreateAlbum}
        tabConfig={tabConfig}
      />
      
      <div className="flex-1 flex flex-col h-screen overflow-hidden relative">
        {/* Top Bar */}
        <div className="h-16 flex items-center px-6 gap-4 border-b border-gray-100 dark:border-gray-800 bg-white dark:bg-gray-900 shrink-0 transition-colors duration-200">
          
          {selectionMode ? (
            <div className="flex-1 flex items-center gap-4">
              <button onClick={() => { setSelectionMode(false); setSelectedIds(new Set()); }} className="text-gray-500 hover:text-gray-700 p-2">
                Annuler
              </button>
              <button 
                onClick={() => {
                  if (selectedIds.size === filteredPhotos.length) {
                    setSelectedIds(new Set());
                  } else {
                    setSelectedIds(new Set(filteredPhotos.map(p => p.id)));
                  }
                }} 
                className="text-blue-600 hover:text-blue-800 font-medium text-sm"
              >
                {selectedIds.size === filteredPhotos.length ? 'Tout désélectionner' : 'Tout sélectionner'}
              </button>
              <div className="w-px h-6 bg-gray-200 mx-1"></div>
              <div className="font-medium text-blue-600">{selectedIds.size} sélectionné(s)</div>
              
              {selectedIds.size > 0 && (
                <div className="flex items-center gap-2 ml-auto">
                  {currentTab === 'trash' ? (
                    <>
                      <button 
                        onClick={() => requestRestore(Array.from(selectedIds))}
                        className="bg-blue-50 hover:bg-blue-100 text-blue-600 px-4 py-2 rounded-full text-sm font-medium flex items-center gap-2 transition"
                      >
                        <RotateCcw className="w-4 h-4" /> Restaurer
                      </button>
                      <button 
                        onClick={() => requestPermanentDelete(Array.from(selectedIds))}
                        className="bg-red-50 hover:bg-red-100 text-red-600 px-4 py-2 rounded-full text-sm font-medium flex items-center gap-2 transition"
                      >
                        <XIcon className="w-4 h-4" /> Supprimer
                      </button>
                    </>
                  ) : (
                    <>
                      {currentTab.startsWith('album_') && (
                        <button 
                          onClick={() => {
                            const albumId = currentTab.replace('album_', '');
                            setAlbums(prev => prev.map(a => {
                              if (a.id === albumId) {
                                const nextIds = new Set(a.mediaIds);
                                selectedIds.forEach(id => nextIds.delete(id));
                                return { ...a, mediaIds: nextIds };
                              }
                              return a;
                            }));
                            setSelectionMode(false);
                            setSelectedIds(new Set());
                          }}
                          className="bg-red-50 hover:bg-red-100 text-red-600 px-4 py-2 rounded-full text-sm font-medium flex items-center gap-2 transition"
                        >
                          Enlever de l'album
                        </button>
                      )}
                      
                      <div className="relative">
                        <button 
                          onClick={(e) => { e.stopPropagation(); setShowAddToAlbumMenu(!showAddToAlbumMenu); }}
                          className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-full text-sm font-medium flex items-center gap-2"
                        >
                          <Plus className="w-4 h-4" /> Ajouter à l'album
                        </button>
                        
                        {showAddToAlbumMenu && (
                          <div className="absolute right-0 top-full mt-2 w-48 bg-white border border-gray-200 shadow-xl rounded-xl overflow-hidden z-20">
                            <div className="px-3 py-2 text-xs font-semibold text-gray-500 uppercase border-b border-gray-100">Mes albums</div>
                            {albums.length === 0 ? (
                              <div className="px-3 py-3 text-sm text-gray-500">Aucun album</div>
                            ) : (
                              <div className="max-h-60 overflow-y-auto">
                                {albums.map(a => (
                                  <button 
                                    key={a.id} 
                                    onClick={() => handleAddToAlbum(a.id)}
                                    className="w-full text-left px-4 py-2 text-sm hover:bg-gray-100 transition truncate"
                                  >
                                    {a.name}
                                  </button>
                                ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                      
                      <button 
                        onClick={() => requestMoveToTrash(Array.from(selectedIds))}
                        className="bg-gray-100 hover:bg-gray-200 text-gray-700 p-2 rounded-full transition ml-1"
                        title="Mettre à la corbeille"
                      >
                        <Trash2 className="w-5 h-5" />
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          ) : (
            <>
              {currentTab !== 'folders' && currentTab !== 'settings' ? (
                <div className="flex-1 max-w-xl flex items-center bg-[#edf2fc] dark:bg-gray-800 rounded-full px-4 py-2 gap-2 transition-colors">
                  <Search className="w-4 h-4 text-gray-500 dark:text-gray-400" />
                  <input 
                    type="text" 
                    placeholder='Rechercher par nom, lieu, appareil, extension...' 
                    className="border-none bg-transparent outline-none w-full text-sm text-gray-900 dark:text-gray-100"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                </div>
              ) : currentTab === 'folders' ? (
                <div className="flex-1 font-medium text-lg text-gray-800 dark:text-gray-200">Dossiers chargés</div>
              ) : currentTab === 'settings' ? (
                <div className="flex-1 font-medium text-lg text-gray-800 dark:text-gray-200">Paramètres</div>
              ) : currentTab.startsWith('album_') ? (
                <div className="flex-1 font-medium text-lg text-gray-800 dark:text-gray-200 flex items-center gap-2">
                  <span>Album : {albums.find(a => a.id === currentTab.replace('album_', ''))?.name}</span>
                  <button 
                    onClick={() => {
                      const albumId = currentTab.replace('album_', '');
                      setAlbums(prev => prev.filter(a => a.id !== albumId));
                      setCurrentTab('photos');
                    }}
                    className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/30 rounded-full transition"
                    title="Supprimer l'album"
                  >
                    <Trash2 className="w-5 h-5" />
                  </button>
                </div>
              ) : (
                <div className="flex-1 font-medium text-lg text-gray-800 dark:text-gray-200"></div>
              )}

              <div className="flex items-center gap-2 ml-auto">
                {currentTab !== 'folders' && currentTab !== 'settings' && (
                  <select 
                    className="text-sm border border-gray-300 dark:border-gray-600 rounded-full px-3 py-1.5 outline-none focus:border-blue-500 bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 transition-colors"
                    value={sortOption}
                    onChange={(e) => setSortOption(e.target.value)}
                  >
                    <option value="date-desc">Plus récent</option>
                    <option value="date-asc">Plus ancien</option>
                    <option value="name-asc">Nom (A-Z)</option>
                    <option value="name-desc">Nom (Z-A)</option>
                    <option value="size-asc">Taille (croissante)</option>
                    <option value="size-desc">Taille (décroissante)</option>
                    <option value="camera">Appareil photo</option>
                    <option value="location">Lieu</option>
                    <option value="type">Type de fichier</option>
                  </select>
                )}

                {filteredPhotos.length > 0 && currentTab !== 'folders' && currentTab !== 'settings' && (
                  <button 
                    onClick={() => setSelectionMode(true)}
                    className="p-2 text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 rounded-full transition"
                    title="Sélectionner des éléments"
                  >
                    <CheckCircle2 className="w-5 h-5" />
                  </button>
                )}
                
                <button 
                  className="bg-[#0b57d0] hover:bg-[#0842a0] text-white px-5 py-2 rounded-full text-sm font-medium transition-colors ml-2"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Choisir un dossier
                </button>
              </div>
            </>
          )}
          
          {/* @ts-ignore - webkitdirectory is a non-standard attribute but works in most modern browsers */}
          <input 
            type="file" 
            ref={fileInputRef} 
            onChange={handleFolderSelect} 
            className="hidden" 
            webkitdirectory="true" 
            directory="" 
            multiple 
          />

          {isProcessing ? (
            <div className="flex items-center gap-3 ml-auto">
              <div className="w-48 h-2 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                <div 
                  className="h-full bg-[#0b57d0] transition-all duration-200" 
                  style={{ width: `${(progress.current / progress.total) * 100}%` }}
                />
              </div>
              <span className="text-sm text-gray-600 dark:text-gray-400 whitespace-nowrap">
                Indexation : {progress.current}/{progress.total}
              </span>
              <button 
                onClick={() => {
                  if (abortControllerRef.current) abortControllerRef.current.abort();
                }}
                className="text-red-500 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-900/30 p-1 rounded-full transition ml-2 flex items-center justify-center"
                title="Annuler l'importation"
              >
                <XIcon className="w-4 h-4" />
              </button>
            </div>
          ) : currentTab !== 'settings' && currentTab !== 'folders' ? (
            <span className="text-sm text-gray-600 dark:text-gray-400 ml-auto">
              Affichage de {filteredPhotos.length} média{filteredPhotos.length > 1 ? 's' : ''} ({formatBytes(filteredPhotos.reduce((acc, p) => acc + p.size, 0))})
            </span>
          ) : null}
        </div>

        {/* Main Content */}
        <div className="flex-1 overflow-y-auto px-6 pb-10" onClick={() => setShowAddToAlbumMenu(false)}>
          {currentTab === 'places' ? (
            filteredPhotos.length === 0 ? (
              <div className="flex flex-col items-center justify-center h-[60vh] text-gray-500 dark:text-gray-400 text-base transition-colors">
                Aucun média à afficher dans cette section
              </div>
            ) : (
              <GlobalMap 
                photos={filteredPhotos}
                selectionMode={selectionMode}
                selectedIds={selectedIds}
                onToggleSelect={handleToggleSelect}
                onToggleFavorite={toggleFavorite}
                onDeleteMedia={deleteMedia}
                mapLanguage={mapLanguage}
                showQualityBadges={showQualityBadges}
                showLocationMissingBadge={showLocationMissingBadge}
                showMetaMissingBadge={showMetaMissingBadge}
              />
            )
          ) : currentTab === 'folders' ? (
            <div className="pt-4 flex flex-col gap-8">
              <div>
                <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100 mb-4 transition-colors">Dossiers actifs</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {loadedFolders.filter(f => !excludedFolders.some(ex => ex.rootFolderId === f.id && ex.oldDirPath === f.name)).length === 0 ? (
                    <div className="col-span-full py-10 text-center text-gray-500 dark:text-gray-400">Aucun dossier sélectionné</div>
                  ) : (
                    loadedFolders.filter(f => !excludedFolders.some(ex => ex.rootFolderId === f.id && ex.oldDirPath === f.name)).map(folder => (
                      <div key={folder.id} className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl p-4 flex flex-col gap-2 transition-colors">
                        <div className="flex justify-between items-start">
                          <div className="flex items-center gap-2 text-blue-600 dark:text-blue-400 font-medium">
                            <Folder className="w-5 h-5" />
                            <span className="truncate">{folder.name}</span>
                          </div>
                          <div className="flex items-center gap-1">
                            <button 
                              onClick={() => {
                                const removeCount = photos.filter(p => p.folderName === folder.id).length;
                                const removeSize = photos.filter(p => p.folderName === folder.id).reduce((acc, p) => acc + p.size, 0);
                                setExcludedFolders(prev => [...prev, {
                                  id: folder.name,
                                  name: folder.name,
                                  fileCount: removeCount,
                                  size: removeSize,
                                  rootFolderId: folder.id,
                                  oldDirPath: folder.name
                                }]);
                              }}
                              className="p-1.5 text-gray-400 hover:text-orange-500 hover:bg-orange-50 dark:hover:bg-gray-700 rounded-full transition-colors"
                              title="Exclure ce dossier"
                            >
                              <XIcon className="w-4 h-4" />
                            </button>
                            <button 
                              onClick={() => {
                                setLoadedFolders(prev => prev.filter(f => f.id !== folder.id));
                                setPhotos(prev => prev.filter(p => p.folderName !== folder.id));
                              }}
                              className="p-1.5 text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-gray-700 rounded-full transition-colors"
                              title="Supprimer ce dossier"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                        <div className="text-sm text-gray-500 dark:text-gray-400 flex justify-between mt-2">
                          <span>{folder.fileCount} élément(s)</span>
                          <span>{formatBytes(folder.size)}</span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div>
                <div className="flex justify-between items-center mb-4">
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100 transition-colors">Dossiers exclus</h3>
                  <div>
                    <input 
                      type="file"
                      // @ts-ignore
                      webkitdirectory="true"
                      directory="true"
                      multiple
                      className="hidden"
                      ref={exclusionInputRef}
                      onChange={handleFolderSelect}
                    />
                    <button 
                      onClick={() => exclusionInputRef.current?.click()}
                      className="px-4 py-2 bg-gray-100 dark:bg-gray-800 hover:bg-gray-200 dark:hover:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-full text-sm font-medium transition"
                    >
                      Exclure un dossier
                    </button>
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {excludedFolders.length === 0 ? (
                    <div className="col-span-full py-10 text-center text-gray-500 dark:text-gray-400">Aucun dossier exclu</div>
                  ) : (
                    excludedFolders.map(folder => (
                      <div key={folder.id} className="bg-gray-50 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-xl p-4 flex flex-col gap-2 opacity-75 transition-colors">
                        <div className="flex justify-between items-start">
                          <div className="flex items-center gap-2 text-gray-500 dark:text-gray-400 font-medium line-through">
                            <Folder className="w-5 h-5" />
                            <span className="truncate">{folder.name}</span>
                          </div>
                          <button 
                            onClick={() => {
                              setExcludedFolders(prev => prev.filter(f => f.id !== folder.id));
                            }}
                            className="p-1.5 text-gray-400 hover:text-blue-500 hover:bg-blue-50 dark:hover:bg-gray-800 rounded-full transition-colors"
                            title="Réintégrer ce dossier"
                          >
                            <RotateCcw className="w-4 h-4" />
                          </button>
                        </div>
                        <div className="text-sm text-gray-400 dark:text-gray-500 flex justify-between mt-2">
                          <span>{folder.fileCount} élément(s)</span>
                          <span>{formatBytes(folder.size)}</span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          ) : currentTab === 'settings' ? (
            <div className="pt-4 max-w-2xl mx-auto flex flex-col gap-6">
              <h2 className="text-2xl font-bold text-gray-900 dark:text-gray-100 mb-2">Paramètres</h2>
              
              <div className="bg-white dark:bg-gray-800 rounded-xl border border-gray-200 dark:border-gray-700 overflow-hidden transition-colors">
                <div className="p-4 flex items-center justify-between border-b border-gray-100 dark:border-gray-700">
                  <div>
                    <h3 className="font-medium text-gray-900 dark:text-gray-100">Source de la carte</h3>
                    <p className="text-sm text-gray-500 dark:text-gray-400">Choisissez le fond de carte pour l'onglet Lieux</p>
                  </div>
                  <select 
                    value={mapLanguage}
                    onChange={e => setMapLanguage(e.target.value as 'fr' | 'en')}
                    className="border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 outline-none focus:border-blue-500"
                  >
                    <option value="fr">OpenStreetMap (Français)</option>
                    <option value="en">OpenStreetMap (Anglais/International)</option>
                  </select>
                </div>
                
                <div className="p-4 flex items-center justify-between border-b border-gray-100 dark:border-gray-700">
                  <div>
                    <h3 className="font-medium text-gray-900 dark:text-gray-100">Icônes de qualité</h3>
                    <p className="text-sm text-gray-500 dark:text-gray-400">Afficher les badges 8K et 4K barré</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input type="checkbox" checked={showQualityBadges} onChange={e => setShowQualityBadges(e.target.checked)} className="sr-only peer" />
                    <div className="w-11 h-6 bg-gray-200 dark:bg-gray-600 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600"></div>
                  </label>
                </div>
                
                <div className="p-4 flex items-center justify-between border-b border-gray-100 dark:border-gray-700">
                  <div>
                    <h3 className="font-medium text-gray-900 dark:text-gray-100">Icônes de lieu manquant</h3>
                    <p className="text-sm text-gray-500 dark:text-gray-400">Afficher l'icône lorsqu'il manque les coordonnées GPS</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input type="checkbox" checked={showLocationMissingBadge} onChange={e => setShowLocationMissingBadge(e.target.checked)} className="sr-only peer" />
                    <div className="w-11 h-6 bg-gray-200 dark:bg-gray-600 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600"></div>
                  </label>
                </div>
                
                <div className="p-4 flex items-center justify-between border-b border-gray-100 dark:border-gray-700">
                  <div>
                    <h3 className="font-medium text-gray-900 dark:text-gray-100">Icônes de métadonnées</h3>
                    <p className="text-sm text-gray-500 dark:text-gray-400">Afficher l'icône M barré si peu de métadonnées</p>
                  </div>
                  <label className="relative inline-flex items-center cursor-pointer">
                    <input type="checkbox" checked={showMetaMissingBadge} onChange={e => setShowMetaMissingBadge(e.target.checked)} className="sr-only peer" />
                    <div className="w-11 h-6 bg-gray-200 dark:bg-gray-600 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-blue-600"></div>
                  </label>
                </div>
                
                <div className="p-4 flex items-center justify-between">
                  <div>
                    <h3 className="font-medium text-gray-900 dark:text-gray-100">Thème de l'application</h3>
                    <p className="text-sm text-gray-500 dark:text-gray-400">Clair, sombre ou automatique</p>
                  </div>
                  <select 
                    value={theme}
                    onChange={e => setTheme(e.target.value as 'light' | 'dark' | 'auto')}
                    className="border border-gray-300 dark:border-gray-600 rounded-lg px-3 py-1.5 text-sm bg-white dark:bg-gray-700 text-gray-900 dark:text-gray-100 outline-none focus:border-blue-500"
                  >
                    <option value="auto">Automatique (Système)</option>
                    <option value="light">Clair</option>
                    <option value="dark">Sombre</option>
                  </select>
                </div>
                
                <div className="p-4 border-b border-gray-100 dark:border-gray-700">
                  <div className="flex justify-between items-center mb-4">
                    <div>
                      <h3 className="font-medium text-gray-900 dark:text-gray-100">Gestion des onglets</h3>
                      <p className="text-sm text-gray-500 dark:text-gray-400">Personnalisez l'affichage et l'ordre des onglets de gauche</p>
                    </div>
                    <button 
                      onClick={() => setTabConfig(DEFAULT_TAB_CONFIG)}
                      className="px-3 py-1.5 text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-700 rounded-lg transition"
                    >
                      Réinitialiser
                    </button>
                  </div>
                  
                  <div className="space-y-2">
                    {tabConfig.map((tab, idx) => (
                      <div key={tab.id} className="flex items-center gap-3 p-3 bg-gray-50 dark:bg-gray-800/50 rounded-lg border border-gray-100 dark:border-gray-700/50">
                        <div className="flex flex-col gap-1">
                          <button 
                            disabled={idx === 0}
                            onClick={() => {
                              const newConfig = [...tabConfig];
                              [newConfig[idx - 1], newConfig[idx]] = [newConfig[idx], newConfig[idx - 1]];
                              setTabConfig(newConfig);
                            }}
                            className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 disabled:opacity-30 disabled:hover:text-gray-400 rounded transition"
                          >
                            <ChevronUp className="w-4 h-4" />
                          </button>
                          <button 
                            disabled={idx === tabConfig.length - 1}
                            onClick={() => {
                              const newConfig = [...tabConfig];
                              [newConfig[idx + 1], newConfig[idx]] = [newConfig[idx], newConfig[idx + 1]];
                              setTabConfig(newConfig);
                            }}
                            className="p-1 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 disabled:opacity-30 disabled:hover:text-gray-400 rounded transition"
                          >
                            <ChevronDown className="w-4 h-4" />
                          </button>
                        </div>
                        
                        <div className="flex-1">
                          <div className="text-sm font-medium text-gray-900 dark:text-gray-100">{tab.label}</div>
                          {tab.locked ? (
                            <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">Toujours affiché (Principal)</div>
                          ) : (
                            <div className="flex items-center gap-4 mt-2">
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input 
                                  type="checkbox" 
                                  checked={tab.visible}
                                  onChange={(e) => {
                                    const newConfig = [...tabConfig];
                                    newConfig[idx].visible = e.target.checked;
                                    setTabConfig(newConfig);
                                  }}
                                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 bg-white dark:bg-gray-700 dark:border-gray-600 w-4 h-4"
                                />
                                <span className="text-sm text-gray-600 dark:text-gray-400">Afficher</span>
                              </label>
                              
                              <select 
                                value={tab.section}
                                onChange={(e) => {
                                  const newConfig = [...tabConfig];
                                  newConfig[idx].section = e.target.value as TabSection;
                                  setTabConfig(newConfig);
                                }}
                                className="text-sm bg-white dark:bg-gray-700 border border-gray-300 dark:border-gray-600 rounded px-2 py-1 outline-none text-gray-700 dark:text-gray-300"
                              >
                                <option value="main">Principal</option>
                                <option value="collections">Collections</option>
                                <option value="bottom">En-dessous</option>
                              </select>
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

              </div>
            </div>
          ) : (
            <Gallery 
              photos={filteredPhotos} 
              onSelect={(idx) => setSelectedIndex(idx)} 
              selectionMode={selectionMode}
              selectedIds={selectedIds}
              onToggleSelect={handleToggleSelect}
              showQualityBadges={showQualityBadges}
              showLocationMissingBadge={showLocationMissingBadge}
              showMetaMissingBadge={showMetaMissingBadge}
            />
          )}
        </div>
      </div>

      {selectedMedia && (
        <PreviewModal 
          media={selectedMedia}
          onClose={() => setSelectedIndex(-1)}
          onNext={() => setSelectedIndex(Math.min(filteredPhotos.length - 1, selectedIndex + 1))}
          onPrev={() => setSelectedIndex(Math.max(0, selectedIndex - 1))}
          hasNext={selectedIndex < filteredPhotos.length - 1}
          hasPrev={selectedIndex > 0}
          onToggleFavorite={() => toggleFavorite(selectedMedia.id)}
          onDelete={() => deleteMedia(selectedMedia.id)}
          onSaveCopy={(file) => {
            processFiles([file], true);
          }}
        />
      )}

      {confirmDialog && (
        <ConfirmDialog
          {...confirmDialog}
          onCancel={() => setConfirmDialog(null)}
        />
      )}

      {mergeDialogFiles && (
        <div className="fixed inset-0 bg-black/60 z-[200] flex items-center justify-center p-4 isolate">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 animate-in fade-in zoom-in-95 duration-200">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">Ajouter un dossier</h3>
            <p className="text-sm text-gray-600 mb-6">
              Voulez-vous ajouter ces {mergeDialogFiles.length} nouveaux médias à votre galerie actuelle, ou remplacer la galerie ?
            </p>
            <div className="flex justify-end gap-3">
              <button 
                onClick={() => setMergeDialogFiles(null)}
                className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200 bg-gray-100 rounded-full transition"
              >
                Annuler
              </button>
              <button 
                onClick={() => processFiles(mergeDialogFiles, false)}
                className="px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 bg-red-50 rounded-full transition"
              >
                Remplacer
              </button>
              <button 
                onClick={() => processFiles(mergeDialogFiles, true)}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-full transition shadow-sm"
              >
                Ajouter
              </button>
            </div>
          </div>
        </div>
      )}

      {folderAlreadyExistsDialog && (
        <div className="fixed inset-0 bg-black/60 z-[200] flex items-center justify-center p-4 isolate">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 animate-in fade-in zoom-in-95 duration-200">
            <h3 className="text-lg font-semibold text-gray-900 mb-2">Dossier déjà sélectionné</h3>
            
            {folderAlreadyExistsDialog.isExcluded ? (
              <>
                <p className="text-sm text-gray-600 mb-6">
                  Le dossier <strong>{folderAlreadyExistsDialog.folderName}</strong> est déjà présent mais exclu. Voulez-vous le réinclure ?
                </p>
                <div className="flex justify-end gap-3">
                  <button 
                    onClick={() => setFolderAlreadyExistsDialog(null)}
                    className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200 bg-gray-100 rounded-full transition"
                  >
                    Annuler
                  </button>
                  <button 
                    onClick={() => {
                      const { oldDirPath } = folderAlreadyExistsDialog;
                      setExcludedFolders(prev => prev.filter(ex => !(oldDirPath === ex.oldDirPath || oldDirPath.startsWith(ex.oldDirPath + '/'))));
                      setFolderAlreadyExistsDialog(null);
                    }}
                    className="px-4 py-2 text-sm font-medium text-blue-600 hover:bg-blue-50 bg-blue-50 rounded-full transition"
                  >
                    Réinclure le dossier
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="text-sm text-gray-600 mb-6">
                  Le dossier <strong>{folderAlreadyExistsDialog.folderName}</strong> est déjà présent dans la galerie. Voulez-vous l'exclure de l'affichage, ou remplacer tous les autres dossiers ?
                </p>
                <div className="flex justify-end gap-3 flex-wrap">
                  <button 
                    onClick={() => setFolderAlreadyExistsDialog(null)}
                    className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200 bg-gray-100 rounded-full transition"
                  >
                    Annuler
                  </button>
                  <button 
                    onClick={() => {
                      const { rootFolderId, oldDirPath } = folderAlreadyExistsDialog;
                      
                      const filesToRemove = photos.filter(p => p.folderName === rootFolderId && (p.path === oldDirPath || p.path.startsWith(oldDirPath + '/')));
                      const removeCount = filesToRemove.length;
                      const removeSize = filesToRemove.reduce((acc, p) => acc + p.size, 0);

                      setExcludedFolders(prev => [...prev, {
                        id: oldDirPath,
                        name: folderAlreadyExistsDialog.folderName,
                        fileCount: removeCount,
                        size: removeSize,
                        rootFolderId,
                        oldDirPath
                      }]);

                      setFolderAlreadyExistsDialog(null);
                    }}
                    className="px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 bg-red-50 rounded-full transition"
                  >
                    Exclure le dossier
                  </button>
                  <button 
                    onClick={() => {
                      processFiles(folderAlreadyExistsDialog.files, false, folderAlreadyExistsDialog.folderName);
                      setFolderAlreadyExistsDialog(null);
                    }}
                    className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-full transition shadow-sm"
                  >
                    Remplacer les autres dossiers
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {exclusionError && (
        <div className="fixed inset-0 bg-black/60 z-[200] flex items-center justify-center p-4 isolate">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6 animate-in fade-in zoom-in-95 duration-200">
            <h3 className="text-lg font-semibold text-red-600 mb-2 flex items-center gap-2">
              <XIcon className="w-5 h-5" />
              Erreur
            </h3>
            <p className="text-sm text-gray-600 mb-6">{exclusionError}</p>
            <div className="flex justify-end">
              <button 
                onClick={() => setExclusionError(null)}
                className="px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-200 bg-gray-100 rounded-full transition"
              >
                Fermer
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
