import React, { useState } from 'react';
import { cn } from '../lib/utils';
import { Image, Monitor, Map as MapIcon, Star, Film, Clock, FolderPlus, Folder, Trash2, Settings } from 'lucide-react';
import { Album, TabConfig } from '../types';

interface SidebarProps {
  currentTab: string;
  setCurrentTab: (tab: string) => void;
  storageInfo: { sampleSizeStr: string };
  albums: Album[];
  onCreateAlbum: (name: string) => void;
  tabConfig: TabConfig[];
}

export default function Sidebar({ currentTab, setCurrentTab, storageInfo, albums, onCreateAlbum, tabConfig }: SidebarProps) {
  const [isCreatingAlbum, setIsCreatingAlbum] = useState(false);
  const [newAlbumName, setNewAlbumName] = useState('');

  const getIcon = (name: string) => {
    switch (name) {
      case 'image': return <Image className="w-4 h-4" />;
      case 'folder': return <Folder className="w-4 h-4" />;
      case 'map': return <MapIcon className="w-4 h-4" />;
      case 'monitor': return <Monitor className="w-4 h-4" />;
      case 'star': return <Star className="w-4 h-4" />;
      case 'film': return <Film className="w-4 h-4" />;
      case 'clock': return <Clock className="w-4 h-4" />;
      case 'trash2': return <Trash2 className="w-4 h-4" />;
      default: return <Image className="w-4 h-4" />;
    }
  };

  const handleCreateAlbum = () => {
    if (newAlbumName.trim()) {
      const name = newAlbumName.trim();
      if (albums.some(a => a.name.toLowerCase() === name.toLowerCase())) {
        alert("Un album avec ce nom existe déjà.");
        return;
      }
      onCreateAlbum(name);
      setNewAlbumName('');
      setIsCreatingAlbum(false);
    }
  };

  const getNavItemClass = (id: string) => cn(
    "flex items-center gap-3 px-4 py-2.5 rounded-full text-sm font-medium transition-colors w-full text-left shrink-0",
    currentTab === id 
      ? "bg-[#c2e7ff] text-[#001d35] dark:bg-blue-900/60 dark:text-blue-100 font-semibold" 
      : "text-[#444746] dark:text-gray-300 hover:bg-[#e3e8f0] dark:hover:bg-gray-800"
  );

  return (
    <div className="w-[250px] bg-[#f3f6fc] dark:bg-gray-900 flex flex-col p-3 border-r border-gray-200 dark:border-gray-800 shrink-0 transition-colors duration-200">
      <div className="flex items-center gap-2 py-3 px-2 pb-5 text-xl font-medium text-[#444746] dark:text-gray-100 shrink-0">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="url(#instagram-gradient)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
          <defs>
            <linearGradient id="instagram-gradient" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#f09433" />
              <stop offset="25%" stopColor="#e6683c" />
              <stop offset="50%" stopColor="#dc2743" />
              <stop offset="75%" stopColor="#cc2366" />
              <stop offset="100%" stopColor="#bc1888" />
            </linearGradient>
          </defs>
          <path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"/>
          <path d="M15 5.764v15"/>
          <path d="M9 3.236v15"/>
        </svg>
        <span>MetaMap</span>
      </div>

      <div className="flex-1 overflow-y-auto flex flex-col gap-1 pr-1 custom-scrollbar">
        <div className="flex flex-col gap-1 mb-5">
          {tabConfig.filter(t => t.section === 'main' && t.visible).map(item => (
            <button
              key={item.id}
              onClick={() => setCurrentTab(item.id)}
              className={getNavItemClass(item.id)}
            >
              {getIcon(item.iconName)}
              {item.label}
            </button>
          ))}
        </div>

        {tabConfig.some(t => t.section === 'collections' && t.visible) && (
          <div className="text-xs font-semibold text-[#747775] dark:text-gray-500 uppercase px-4 py-1.5 tracking-wide shrink-0">
            Collections
          </div>
        )}
        
        <div className="flex flex-col gap-1 mb-5">
          {tabConfig.filter(t => t.section === 'collections' && t.visible).map(item => (
            <button
              key={item.id}
              onClick={() => setCurrentTab(item.id)}
              className={getNavItemClass(item.id)}
            >
              {getIcon(item.iconName)}
              {item.label}
            </button>
          ))}
        </div>

        {tabConfig.some(t => t.section === 'bottom' && t.visible) && (
          <div className="text-xs font-semibold text-[#747775] dark:text-gray-500 uppercase px-4 py-1.5 tracking-wide shrink-0">
            Autres
          </div>
        )}
        
        <div className="flex flex-col gap-1 mb-5">
          {tabConfig.filter(t => t.section === 'bottom' && t.visible).map(item => (
            <button
              key={item.id}
              onClick={() => setCurrentTab(item.id)}
              className={getNavItemClass(item.id)}
            >
              {getIcon(item.iconName)}
              {item.label}
            </button>
          ))}
        </div>

        <div className="flex items-center justify-between px-4 py-1.5 mt-2 shrink-0">
          <div className="text-xs font-semibold text-[#747775] dark:text-gray-500 uppercase tracking-wide">Albums</div>
          <button onClick={() => setIsCreatingAlbum(!isCreatingAlbum)} className="text-[#0b57d0] dark:text-blue-400 hover:bg-[#e3e8f0] dark:hover:bg-gray-800 p-1 rounded-full transition">
            <FolderPlus className="w-4 h-4" />
          </button>
        </div>
        
        {isCreatingAlbum && (
          <div className="px-3 py-2 flex flex-col gap-2 shrink-0">
            <input
              type="text"
              value={newAlbumName}
              onChange={(e) => setNewAlbumName(e.target.value)}
              placeholder="Nom de l'album"
              className="text-sm px-3 py-1.5 rounded border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white outline-none focus:border-blue-500 w-full"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCreateAlbum();
                if (e.key === 'Escape') setIsCreatingAlbum(false);
              }}
            />
            <div className="flex gap-2">
              <button onClick={handleCreateAlbum} className="flex-1 bg-blue-600 hover:bg-blue-700 text-white text-xs py-1.5 rounded font-medium">Créer</button>
              <button onClick={() => setIsCreatingAlbum(false)} className="flex-1 bg-gray-200 dark:bg-gray-700 hover:bg-gray-300 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 text-xs py-1.5 rounded font-medium">Annuler</button>
            </div>
          </div>
        )}

        <div className="flex flex-col gap-1">
          {albums.map(album => (
            <button
              key={album.id}
              onClick={() => setCurrentTab('album_' + album.id)}
              className={getNavItemClass('album_' + album.id)}
            >
              <Folder className="w-4 h-4" />
              <span className="truncate">{album.name}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="mt-auto pt-4 shrink-0 flex flex-col gap-3">
        <button
          onClick={() => setCurrentTab('settings')}
          className={getNavItemClass('settings')}
        >
          <Settings className="w-4 h-4" />
          Paramètres
        </button>

        <div className="p-4 bg-white dark:bg-gray-800 rounded-2xl border border-gray-200 dark:border-gray-700 text-xs text-[#444746] dark:text-gray-300 transition-colors">
          <div className="font-semibold text-[13px] text-gray-900 dark:text-gray-100 mb-0.5">Taille de l'échantillon</div>
          <div className="text-[12px] text-[#747775] dark:text-gray-400 font-medium mt-1">
            {storageInfo.sampleSizeStr}
          </div>
        </div>
      </div>
    </div>
  );
}
