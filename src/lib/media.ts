import exifr from 'exifr';
import heic2any from 'heic2any';
import MediaInfoFactory from 'mediainfo.js';
import mediaInfoWasm from 'mediainfo.js/MediaInfoModule.wasm?url';

let mediaInfoInstance: any = null;

async function getMediaInfoInstance() {
  if (!mediaInfoInstance) {
    mediaInfoInstance = await MediaInfoFactory({
      locateFile: () => mediaInfoWasm,
      format: 'object'
    });
  }
  return mediaInfoInstance;
}

export interface MediaItem {
  id: string; // unique identifier, usually relative path
  file: File;
  name: string;
  type: 'image' | 'video';
  date: Date;
  monthStr: string;
  size: number;
  width: number;
  height: number;
  make?: string;
  model?: string;
  exifDetails?: string;
  lat?: number;
  lon?: number;
  isFavorite: boolean;
  metadataCount: number;
  path: string;
  folderName?: string;
  description?: string;
  fps?: number;
}

const MONTH_NAMES = [
  "Janvier", "Février", "Mars", "Avril", "Mai", "Juin",
  "Juillet", "Août", "Septembre", "Octobre", "Novembre", "Décembre"
];

export async function processFile(file: File): Promise<MediaItem | null> {
  if (file.type.startsWith('image/')) {
    return processImage(file);
  } else if (file.type.startsWith('video/')) {
    return processVideo(file);
  }
  return null;
}

const getVideoDimensions = (file: File): Promise<{width: number, height: number}> => {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    const url = URL.createObjectURL(file);
    video.onloadedmetadata = () => {
      resolve({ width: video.videoWidth, height: video.videoHeight });
      URL.revokeObjectURL(url);
    };
    video.onerror = () => {
      resolve({ width: 0, height: 0 });
      URL.revokeObjectURL(url);
    };
    video.src = url;
  });
};

const getImageDimensions = async (file: File): Promise<{width: number, height: number}> => {
  try {
    // createImageBitmap is much faster and doesn't pollute the DOM/GC as much as Image objects
    const bitmap = await createImageBitmap(file);
    const { width, height } = bitmap;
    bitmap.close();
    return { width, height };
  } catch (e) {
    // Fallback for unsupported formats
    return new Promise((resolve) => {
      const img = new Image();
      const url = URL.createObjectURL(file);
      img.onload = () => {
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
        URL.revokeObjectURL(url);
      };
      img.onerror = () => {
        resolve({ width: 0, height: 0 });
        URL.revokeObjectURL(url);
      };
      img.src = url;
    });
  }
};

async function processImage(file: File): Promise<MediaItem> {
  let date = new Date(file.lastModified);
  let make, model, exifDetails, lat, lon, description;
  let width = 0, height = 0;
  let metadataCount = 0;

  try {
    const exif = await exifr.parse(file, {
      tiff: true,
      exif: true,
      gps: true,
    });
    if (exif) {
      metadataCount = Object.keys(exif).length;
      if (exif.DateTimeOriginal) date = exif.DateTimeOriginal;
      make = exif.Make;
      model = exif.Model;
      lat = exif.latitude;
      lon = exif.longitude;
      description = exif.ImageDescription || exif.UserComment;
      width = exif.ExifImageWidth || exif.ImageWidth || 0;
      height = exif.ExifImageHeight || exif.ImageHeight || 0;

      const parts = [];
      if (exif.FNumber) parts.push(`f/${exif.FNumber}`);
      if (exif.ExposureTime) parts.push(exif.ExposureTime < 1 ? `1/${Math.round(1 / exif.ExposureTime)}` : `${exif.ExposureTime}s`);
      if (exif.FocalLength) parts.push(`${exif.FocalLength} mm`);
      if (exif.ISO) parts.push(`ISO ${exif.ISO}`);
      exifDetails = parts.join(' ');
    }
  } catch (e) {
    // Ignore exif parsing error
  }

  let displayFile = file;

  if (file.name.toLowerCase().match(/\.(heic|heif)$/)) {
    try {
      const converted = await heic2any({ blob: file, toType: 'image/jpeg', quality: 0.5 });
      const convertedBlob = Array.isArray(converted) ? converted[0] : converted;
      displayFile = new File([convertedBlob], file.name.replace(/\.(heic|heif)$/i, '.jpg'), { type: 'image/jpeg' });
    } catch (e) {
      console.warn('heic2any conversion failed', e);
    }
  }

  if (!width || !height) {
    const dim = await getImageDimensions(displayFile);
    width = dim.width;
    height = dim.height;
  }

  return {
    id: file.webkitRelativePath || file.name,
    file: displayFile, // Use the converted file for display
    name: file.name,
    type: 'image',
    date,
    monthStr: `${MONTH_NAMES[date.getMonth()]} ${date.getFullYear()}`,
    size: file.size,
    width: width || 4000,
    height: height || 3000,
    make,
    model,
    exifDetails,
    lat,
    lon,
    isFavorite: false,
    metadataCount,
    path: file.webkitRelativePath || file.name,
    description
  };
}

async function processVideo(file: File): Promise<MediaItem> {
  let date = new Date(file.lastModified);
  
  // Fast dimension extraction
  const { width, height } = await getVideoDimensions(file);

  let make, model, exifDetails, lat, lon, description;
  let metadataCount = 5;

  try {
    const mediainfo = await getMediaInfoInstance();
    const getSize = () => file.size;
    const readChunk = async (chunkSize: number, offset: number) => {
      const chunk = file.slice(offset, offset + chunkSize);
      return new Uint8Array(await chunk.arrayBuffer());
    };
    
    const result = await mediainfo.analyzeData(getSize, readChunk);
    
    if (result && result.media && result.media.track) {
      const generalTrack = result.media.track.find((t: any) => t['@type'] === 'General');
      if (generalTrack) {
        if (generalTrack.Encoded_Date) {
           date = new Date(generalTrack.Encoded_Date.replace(' UTC', 'Z'));
        } else if (generalTrack.Tagged_Date) {
           date = new Date(generalTrack.Tagged_Date.replace(' UTC', 'Z'));
        }
        
        make = generalTrack.com_apple_quicktime_make || generalTrack.Encoded_Application;
        model = generalTrack.com_apple_quicktime_model;
        
        const loc = generalTrack.Recorded_Location;
        if (loc) {
            // "48.856598°N 2.352188°E"
            const match = loc.match(/([\d\.]+)[^\d]*([NS])\s*([\d\.]+)[^\d]*([EW])/i);
            if (match) {
                lat = parseFloat(match[1]);
                if (match[2].toUpperCase() === 'S') lat = -lat;
                lon = parseFloat(match[3]);
                if (match[4].toUpperCase() === 'W') lon = -lon;
            } else {
                const isoMatch = loc.match(/([+-][\d\.]+)([+-][\d\.]+)/);
                if (isoMatch) {
                   lat = parseFloat(isoMatch[1]);
                   lon = parseFloat(isoMatch[2]);
                }
            }
        }
        
        const parts = [];
        if (generalTrack.Format) parts.push(generalTrack.Format);
        if (generalTrack.FrameRate) parts.push(`${generalTrack.FrameRate} fps`);
        if (generalTrack.Duration) parts.push(`${Math.round(parseFloat(generalTrack.Duration))}s`);
        exifDetails = parts.join(' ');
      }
    }
  } catch (e) {
    console.warn("Video metadata extraction failed", e);
  }

  return {
    id: file.webkitRelativePath || file.name,
    file,
    name: file.name,
    type: 'video',
    date,
    monthStr: `${MONTH_NAMES[date.getMonth()]} ${date.getFullYear()}`,
    size: file.size,
    width,
    height,
    make,
    model,
    exifDetails,
    lat,
    lon,
    description,
    isFavorite: false,
    metadataCount,
    path: file.webkitRelativePath || file.name
  };
}

const thumbnailCache = new Map<string, string>();

export async function generateThumbnail(item: MediaItem): Promise<string> {
  if (thumbnailCache.has(item.id)) {
    return thumbnailCache.get(item.id)!;
  }

  let finalUrl = '';
  
  if (item.type === 'video') {
     finalUrl = await new Promise<string>((resolve) => {
        const video = document.createElement('video');
        video.preload = 'metadata';
        const url = URL.createObjectURL(item.file);
        video.onloadeddata = () => {
           video.currentTime = Math.min(1, video.duration / 2 || 1);
        };
        video.onseeked = () => {
           const canvas = document.createElement('canvas');
           const MAX = 350;
           let w = video.videoWidth;
           let h = video.videoHeight;
           if (w > h) {
             if (w > MAX) { h *= MAX / w; w = MAX; }
           } else {
             if (h > MAX) { w *= MAX / h; h = MAX; }
           }
           canvas.width = w || 350;
           canvas.height = h || 350;
           const ctx = canvas.getContext('2d');
           if (ctx) ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
           resolve(canvas.toDataURL('image/jpeg', 0.8));
           URL.revokeObjectURL(url);
        };
        video.onerror = () => {
           resolve('');
           URL.revokeObjectURL(url);
        };
        video.src = url;
     });
  } else {
     if (item.file.name.toLowerCase().match(/\.(heic|heif)$/)) {
        try {
          const blob = await heic2any({ blob: item.file, toType: 'image/jpeg' }) as Blob;
          finalUrl = URL.createObjectURL(blob);
        } catch (e) {
          finalUrl = '';
        }
     } else {
       // Smart Thumbnail Generation using HTML5 Canvas & CPU/GPU optimization
       try {
         let w = item.width || 800;
         let h = item.height || 600;
         const MAX = 400; // Low-res for gallery
         
         if (w > h && w > MAX) {
           h = Math.round(h * (MAX / w));
           w = MAX;
         } else if (h > MAX) {
           w = Math.round(w * (MAX / h));
           h = MAX;
         }

         // createImageBitmap runs decoding off the main thread where supported!
         const options: ImageBitmapOptions = { resizeWidth: w, resizeHeight: h, resizeQuality: 'low' };
         const bitmap = await createImageBitmap(item.file, options);
         
         const canvas = document.createElement('canvas');
         canvas.width = w;
         canvas.height = h;
         const ctx = canvas.getContext('2d', { alpha: false }); // Opaque for better performance
         if (ctx) {
           ctx.drawImage(bitmap, 0, 0);
         }
         bitmap.close(); // Free memory immediately
         
         finalUrl = await new Promise<string>((resolve) => {
           canvas.toBlob((blob) => {
             if (blob) {
               resolve(URL.createObjectURL(blob));
             } else {
               resolve(URL.createObjectURL(item.file)); // Fallback
             }
           }, 'image/jpeg', 0.7); // 70% quality is fine for thumbnails
         });
       } catch (e) {
         console.warn("Thumbnail generation failed, falling back to full image", e);
         finalUrl = URL.createObjectURL(item.file);
       }
     }
  }

  if (finalUrl) {
    thumbnailCache.set(item.id, finalUrl);
  }
  return finalUrl;
}
