import React, { useState, useCallback } from 'react';
import Cropper from 'react-easy-crop';
import { MediaItem } from '../lib/media';
import { getCroppedImg } from '../lib/imageEditor';
import { X, RotateCcw, RotateCw, Save, Download } from 'lucide-react';
import piexif from 'piexifjs';

interface EditModalProps {
  media: MediaItem;
  onClose: () => void;
  onSaveCopy?: (file: File) => void;
}

export default function EditModal({ media, onClose, onSaveCopy }: EditModalProps) {
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [rotation, setRotation] = useState(0);
  const [brightness, setBrightness] = useState(100);
  const [contrast, setContrast] = useState(100);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);

  const onCropComplete = useCallback((croppedArea: any, croppedAreaPixels: any) => {
    setCroppedAreaPixels(croppedAreaPixels);
  }, []);

  const handleSaveAsCopy = async () => {
    if (!croppedAreaPixels) return;
    setIsProcessing(true);
    try {
      let croppedImage = await getCroppedImg(
        media.url,
        croppedAreaPixels,
        rotation,
        brightness,
        contrast
      );
      
      if (croppedImage) {
        try {
          // Attempt to extract EXIF from original file and inject into new image
          const origReader = new FileReader();
          origReader.onload = (e) => {
            try {
              const origDataUrl = e.target?.result as string;
              if (origDataUrl && origDataUrl.startsWith('data:image/jpeg')) {
                const exifObj = piexif.load(origDataUrl);
                const exifStr = piexif.dump(exifObj);
                croppedImage = piexif.insert(exifStr, croppedImage!);
              }
            } catch (exifError) {
              console.warn("Could not copy EXIF data:", exifError);
            }
            proceedWithSave(croppedImage!);
          };
          
          if (media.file.type === 'image/jpeg') {
            origReader.readAsDataURL(media.file);
          } else {
            proceedWithSave(croppedImage);
          }
        } catch (e) {
          console.warn("Error with EXIF insertion", e);
          proceedWithSave(croppedImage);
        }
      }
    } catch (e) {
      console.error(e);
      setIsProcessing(false);
      onClose();
    }
  };

  const proceedWithSave = async (finalDataUrl: string) => {
    const ext = media.name.split('.').pop() || '';
    const baseName = media.name.substring(0, media.name.lastIndexOf('.'));
    const newFileName = `${baseName}_edited.${ext || 'jpg'}`;

    if (onSaveCopy) {
      try {
        const res = await fetch(finalDataUrl);
        const blob = await res.blob();
        const file = new File([blob], newFileName, { type: 'image/jpeg' });
        onSaveCopy(file);
      } catch (err) {
        console.error("Save local copy error:", err);
      }
    } else {
      // Trigger download if no onSaveCopy provided
      const a = document.createElement('a');
      a.href = finalDataUrl;
      a.download = newFileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
    
    setIsProcessing(false);
    onClose();
  };

  return (
    <div className="fixed inset-0 bg-black/95 z-[60] flex flex-col text-white">
      {/* Header */}
      <div className="h-14 flex items-center justify-between px-4 border-b border-gray-800">
        <button onClick={onClose} className="p-2 rounded-full hover:bg-gray-800 transition">
          <X className="w-5 h-5" />
        </button>
        <div className="font-medium text-sm">Édition : {media.name}</div>
        <button 
          onClick={handleSaveAsCopy} 
          disabled={isProcessing}
          className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-1.5 rounded-full text-sm font-medium flex items-center gap-2 disabled:opacity-50"
        >
          {isProcessing ? 'Génération...' : <><Download className="w-4 h-4" /> Sauvegarder une copie</>}
        </button>
      </div>

      <div className="flex-1 flex overflow-hidden">
        {/* Editor Area */}
        <div className="flex-1 relative bg-black/50">
          {media.type === 'video' ? (
             <div className="w-full h-full flex items-center justify-center">
               <video 
                  src={media.url}
                  controls
                  className="max-w-full max-h-full"
                  style={{ filter: `brightness(${brightness}%) contrast(${contrast}%) rotate(${rotation}deg)` }}
               />
               <div className="absolute top-4 left-4 bg-black/60 px-3 py-1 rounded text-sm text-yellow-400">
                 Note: L'export de vidéos n'est pas supporté (seule la modification visuelle).
               </div>
             </div>
          ) : (
            <Cropper
              image={media.url}
              crop={crop}
              zoom={zoom}
              rotation={rotation}
              aspect={undefined} // Free crop
              onCropChange={setCrop}
              onCropComplete={onCropComplete}
              onZoomChange={setZoom}
              onRotationChange={setRotation}
              style={{
                containerStyle: { filter: "brightness(" + brightness + "%) contrast(" + contrast + "%)" }
              }}
            />
          )}
        </div>

        {/* Sidebar Controls */}
        <div className="w-80 bg-gray-900 border-l border-gray-800 p-6 flex flex-col gap-6 overflow-y-auto">
          <div>
            <h3 className="text-sm font-semibold mb-3 uppercase tracking-wider text-gray-400">Recadrage & Zoom</h3>
            <div className="flex flex-col gap-2">
              <label className="text-xs flex justify-between">
                <span>Zoom</span>
                <span>{zoom.toFixed(1)}x</span>
              </label>
              <input
                type="range"
                min={1}
                max={3}
                step={0.1}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                className="w-full"
              />
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold mb-3 uppercase tracking-wider text-gray-400">Rotation</h3>
            <div className="flex gap-2">
              <button 
                onClick={() => setRotation(r => r - 90)}
                className="flex-1 bg-gray-800 hover:bg-gray-700 py-2 rounded flex flex-col items-center gap-1 text-xs"
              >
                <RotateCcw className="w-4 h-4" /> -90°
              </button>
              <button 
                onClick={() => setRotation(r => r + 90)}
                className="flex-1 bg-gray-800 hover:bg-gray-700 py-2 rounded flex flex-col items-center gap-1 text-xs"
              >
                <RotateCw className="w-4 h-4" /> +90°
              </button>
            </div>
          </div>

          <div>
            <h3 className="text-sm font-semibold mb-3 uppercase tracking-wider text-gray-400">Ajustements</h3>
            
            <div className="flex flex-col gap-4">
              <div className="flex flex-col gap-2">
                <label className="text-xs flex justify-between">
                  <span>Luminosité</span>
                  <span>{brightness}%</span>
                </label>
                <input
                  type="range"
                  min={0}
                  max={200}
                  step={1}
                  value={brightness}
                  onChange={(e) => setBrightness(Number(e.target.value))}
                  className="w-full"
                />
              </div>

              <div className="flex flex-col gap-2">
                <label className="text-xs flex justify-between">
                  <span>Contraste</span>
                  <span>{contrast}%</span>
                </label>
                <input
                  type="range"
                  min={0}
                  max={200}
                  step={1}
                  value={contrast}
                  onChange={(e) => setContrast(Number(e.target.value))}
                  className="w-full"
                />
              </div>
            </div>
          </div>
          
          <div className="mt-auto pt-4">
            <button 
              onClick={() => {
                setZoom(1); setRotation(0); setBrightness(100); setContrast(100); setCrop({x:0, y:0});
              }}
              className="w-full bg-gray-800 hover:bg-gray-700 py-2.5 rounded text-sm font-medium transition"
            >
              Réinitialiser
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
