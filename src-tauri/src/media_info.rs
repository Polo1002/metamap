//! Informations des photos et des vidéos lues hors de la page, plusieurs fichiers à la fois :
//! ImageIO (macOS) pour les photos, lecture directe de la structure MP4 / QuickTime pour les
//! vidéos. Bien plus rapide que la lecture par morceaux dans la page (exifr, MediaInfo en
//! WebAssembly), qui reste le secours pour les formats non reconnus ici (MKV, AVI, WebM…).

use crate::files::AllowedRoots;
use serde::Serialize;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::State;

/// Informations utiles à la galerie ; les dimensions tiennent compte de l'orientation.
#[derive(Debug, Default, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaInfo {
    pub width: u32,
    pub height: u32,
    /// Photo : date EXIF telle qu'écrite (« 2024:07:14 10:00:00 », heure locale de la prise de
    /// vue). Vidéo : « 2024-07-14T10:00:00+0200 », ou « 2024-07-14 08:00:00 UTC ».
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub make: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lens: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lat: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lon: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub f_number: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exposure_time: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub focal_length: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub iso: Option<f64>,
    /// Vidéo : durée en secondes, images par seconde, codec (« HEVC », « AVC »…).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub codec: Option<String>,
    /// Nombre de champs lus : peu de champs signale un fichier retouché ou exporté.
    pub metadata_count: u32,
}

/// Extensions lues ici comme des vidéos MP4 / QuickTime.
const VIDEO_EXTENSIONS: &[&str] = &["mp4", "m4v", "mov", "3gp", "3g2"];
/// Au-delà, la structure de la vidéo est ignorée (fichier anormal) et la page prend le relais.
const MAX_MOOV_BYTES: u64 = 64 * 1024 * 1024;

fn extension(path: &Path) -> String {
    path.extension()
        .map(|extension| extension.to_string_lossy().to_lowercase())
        .unwrap_or_default()
}

pub fn read(path: &Path) -> Option<MediaInfo> {
    let extension = extension(path);
    if VIDEO_EXTENSIONS.contains(&extension.as_str()) {
        read_video(path).ok().flatten()
    } else {
        image::read(path)
    }
}

/// Lit les fichiers sur plusieurs fils ; `None` pour un fichier refusé ou non reconnu.
fn read_all(paths: Vec<Option<PathBuf>>) -> Vec<Option<MediaInfo>> {
    let threads = std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(4)
        .clamp(2, 8)
        .min(paths.len().max(1));
    let next = AtomicUsize::new(0);
    let mut results: Vec<Option<MediaInfo>> = vec![None; paths.len()];
    let chunks: Vec<Vec<(usize, Option<MediaInfo>)>> = std::thread::scope(|scope| {
        let workers: Vec<_> = (0..threads)
            .map(|_| {
                scope.spawn(|| {
                    let mut done = Vec::new();
                    loop {
                        let index = next.fetch_add(1, Ordering::Relaxed);
                        let Some(path) = paths.get(index) else { break };
                        done.push((index, path.as_deref().and_then(read)));
                    }
                    done
                })
            })
            .collect();
        workers
            .into_iter()
            .map(|worker| worker.join().unwrap_or_default())
            .collect()
    });
    for (index, info) in chunks.into_iter().flatten() {
        results[index] = info;
    }
    results
}

#[tauri::command]
pub async fn read_media_info(
    roots: State<'_, AllowedRoots>,
    paths: Vec<String>,
) -> Result<Vec<Option<MediaInfo>>, String> {
    let checked: Vec<Option<PathBuf>> = paths.iter().map(|path| roots.check(path).ok()).collect();
    tauri::async_runtime::spawn_blocking(move || read_all(checked))
        .await
        .map_err(|error| error.to_string())
}

// ---------------------------------------------------------------------------
// Photos : ImageIO lit l'en-tête (JPEG, HEIC, PNG, TIFF, RAW…) sans décoder l'image.
// ---------------------------------------------------------------------------

#[cfg(target_os = "macos")]
mod image {
    use super::MediaInfo;
    use objc2_core_foundation::{
        CFArray, CFBoolean, CFData, CFDictionary, CFNumber, CFRetained, CFString, CFType, CFURL,
    };
    use objc2_image_io::{
        CGImageSource, kCGImagePropertyExifDateTimeDigitized, kCGImagePropertyExifDateTimeOriginal,
        kCGImagePropertyExifDictionary, kCGImagePropertyExifExposureTime,
        kCGImagePropertyExifFNumber, kCGImagePropertyExifFocalLength,
        kCGImagePropertyExifISOSpeedRatings, kCGImagePropertyExifLensModel,
        kCGImagePropertyGPSDictionary, kCGImagePropertyGPSLatitude, kCGImagePropertyGPSLatitudeRef,
        kCGImagePropertyGPSLongitude, kCGImagePropertyGPSLongitudeRef, kCGImagePropertyOrientation,
        kCGImagePropertyPixelHeight, kCGImagePropertyPixelWidth, kCGImagePropertyTIFFDictionary,
        kCGImagePropertyTIFFImageDescription, kCGImagePropertyTIFFMake, kCGImagePropertyTIFFModel,
        kCGImageSourceShouldCache,
    };
    use std::fs::File;
    use std::path::Path;

    type Dict = CFDictionary<CFString, CFType>;

    fn value<'a>(dict: &'a Dict, key: &CFString) -> Option<&'a CFType> {
        // SAFETY : le dictionnaire, rendu par ImageIO, n'est plus modifié.
        unsafe { dict.get_unchecked(key) }
    }

    fn sub<'a>(dict: &'a Dict, key: &CFString) -> Option<&'a Dict> {
        let opaque = value(dict, key)?.downcast_ref::<CFDictionary>()?;
        // SAFETY : les dictionnaires de propriétés d'ImageIO ont des clés CFString.
        Some(unsafe { &*(opaque as *const CFDictionary).cast::<Dict>() })
    }

    fn number(dict: &Dict, key: &CFString) -> Option<f64> {
        let value = value(dict, key)?;
        if let Some(number) = value.downcast_ref::<CFNumber>() {
            return number.as_f64();
        }
        // ISO : tableau de valeurs, la première est la bonne.
        let array = value.downcast_ref::<CFArray>()?;
        // SAFETY : tableau rendu par ImageIO, de types Core Foundation.
        let array = unsafe { &*(array as *const CFArray).cast::<CFArray<CFType>>() };
        array.get(0)?.downcast_ref::<CFNumber>()?.as_f64()
    }

    fn text(dict: &Dict, key: &CFString) -> Option<String> {
        let text = value(dict, key)?.downcast_ref::<CFString>()?.to_string();
        let text = text.replace('\0', "").trim().to_string();
        (!text.is_empty()).then_some(text)
    }

    /// Début du fichier lu d'abord : il contient presque toujours toutes les informations. La suite n'est
    /// lue que s'il en manque.
    const HEAD_BYTES: [usize; 2] = [128 * 1024, 256 * 1024];

    /// Début d'un JPEG, s'il contient toutes ses informations : elles précèdent l'image elle-même,
    /// annoncée par un marqueur SOF. ImageIO, à qui l'on donne le fichier, le lit presque en entier :
    /// sur un disque dur, c'est trois à quatre fois plus long.
    ///
    /// Une seule grande lecture, sans lecture anticipée : beaucoup de petites, avec plusieurs fichiers à la
    /// fois, font sauter la tête d'un disque dur de l'un à l'autre (deux à trois fois plus lent, mesuré).
    pub(super) fn jpeg_head(path: &Path) -> Option<Vec<u8>> {
        use std::os::fd::AsRawFd;
        use std::os::unix::fs::FileExt;
        let file = File::open(path).ok()?;
        // SAFETY : descripteur ouvert. En cas de refus, la lecture est seulement moins rapide.
        unsafe { libc::fcntl(file.as_raw_fd(), libc::F_RDAHEAD, 0) };
        let mut head = Vec::new();
        for wanted in HEAD_BYTES {
            let mut filled = head.len();
            head.resize(wanted, 0);
            while filled < wanted {
                match file.read_at(&mut head[filled..], filled as u64).ok()? {
                    0 => break,
                    read => filled += read,
                }
            }
            head.truncate(filled);
            if header_is_complete(&head) {
                return Some(head);
            }
            if filled < wanted {
                return None;
            }
        }
        None
    }

    /// Suit les segments du JPEG jusqu'au marqueur SOF (dimensions), qui doit être entier.
    pub(super) fn header_is_complete(data: &[u8]) -> bool {
        if data.get(..2) != Some(&[0xff, 0xd8]) {
            return false;
        }
        let mut at = 2;
        loop {
            // Des octets 0xFF de remplissage peuvent précéder un marqueur.
            while data.get(at) == Some(&0xff) && data.get(at + 1) == Some(&0xff) {
                at += 1;
            }
            let Some(&[0xff, marker, high, low]) = data.get(at..at + 4) else {
                return false;
            };
            let end = at + 2 + usize::from(u16::from_be_bytes([high, low]));
            match marker {
                0xc4 | 0xc8 | 0xcc => {}
                0xc0..=0xcf => return end <= data.len(),
                // Début de l'image sans dimensions : fichier anormal, laissé à la lecture complète.
                0xd8..=0xda => return false,
                _ => {}
            }
            at = end;
        }
    }

    pub fn read(path: &Path) -> Option<MediaInfo> {
        if matches!(super::extension(path).as_str(), "jpg" | "jpeg")
            && let Some(head) = jpeg_head(path)
        {
            // SAFETY : options absentes.
            let source = unsafe { CGImageSource::with_data(&CFData::from_bytes(&head), None) };
            if let Some(info) = source.and_then(|source| describe(&source))
                && info.width > 0
            {
                return Some(info);
            }
        }
        read_whole(path)
    }

    /// Lecture par ImageIO à partir du fichier : HEIC, PNG, RAW… et JPEG à l'en-tête inhabituel.
    pub(super) fn read_whole(path: &Path) -> Option<MediaInfo> {
        let url = CFURL::from_file_path(path)?;
        // SAFETY : options absentes.
        let source = unsafe { CGImageSource::with_url(&url, None) }?;
        describe(&source)
    }

    fn describe(source: &CGImageSource) -> Option<MediaInfo> {
        let no: &CFType = CFBoolean::new(false);
        // SAFETY : constante d'ImageIO, valeur booléenne attendue.
        let options = unsafe {
            CFDictionary::<CFString, CFType>::from_slices(&[kCGImageSourceShouldCache], &[no])
        };
        // SAFETY : index 0 (image principale), dictionnaire d'options construit ci-dessus.
        let properties = unsafe { source.properties_at_index(0, Some(options.as_opaque())) }?;
        // SAFETY : les propriétés d'ImageIO ont des clés CFString.
        let properties: CFRetained<Dict> = unsafe { CFRetained::cast_unchecked(properties) };

        // SAFETY (constantes) : clés fournies par ImageIO.
        let (width, height, orientation) = unsafe {
            (
                number(&properties, kCGImagePropertyPixelWidth),
                number(&properties, kCGImagePropertyPixelHeight),
                number(&properties, kCGImagePropertyOrientation),
            )
        };
        let mut info = MediaInfo {
            width: width.unwrap_or(0.0) as u32,
            height: height.unwrap_or(0.0) as u32,
            ..MediaInfo::default()
        };
        // Orientations EXIF 5 à 8 : image tournée d'un quart de tour.
        if orientation.is_some_and(|value| (5.0..=8.0).contains(&value)) {
            std::mem::swap(&mut info.width, &mut info.height);
        }

        let mut count = 0;
        unsafe {
            if let Some(tiff) = sub(&properties, kCGImagePropertyTIFFDictionary) {
                count += tiff.len();
                info.make = text(tiff, kCGImagePropertyTIFFMake);
                info.model = text(tiff, kCGImagePropertyTIFFModel);
                info.description = text(tiff, kCGImagePropertyTIFFImageDescription);
            }
            if let Some(exif) = sub(&properties, kCGImagePropertyExifDictionary) {
                count += exif.len();
                info.date = text(exif, kCGImagePropertyExifDateTimeOriginal)
                    .or_else(|| text(exif, kCGImagePropertyExifDateTimeDigitized));
                info.lens = text(exif, kCGImagePropertyExifLensModel);
                info.f_number = number(exif, kCGImagePropertyExifFNumber);
                info.exposure_time = number(exif, kCGImagePropertyExifExposureTime);
                info.focal_length = number(exif, kCGImagePropertyExifFocalLength);
                info.iso = number(exif, kCGImagePropertyExifISOSpeedRatings);
            }
            if let Some(gps) = sub(&properties, kCGImagePropertyGPSDictionary) {
                count += gps.len();
                let lat = number(gps, kCGImagePropertyGPSLatitude);
                let lon = number(gps, kCGImagePropertyGPSLongitude);
                if let (Some(lat), Some(lon)) = (lat, lon) {
                    let south = text(gps, kCGImagePropertyGPSLatitudeRef).as_deref() == Some("S");
                    let west = text(gps, kCGImagePropertyGPSLongitudeRef).as_deref() == Some("W");
                    info.lat = Some(if south { -lat } else { lat });
                    info.lon = Some(if west { -lon } else { lon });
                }
            }
        }
        info.metadata_count = count as u32;
        Some(info)
    }
}

#[cfg(not(target_os = "macos"))]
mod image {
    use super::MediaInfo;
    use std::path::Path;

    pub fn read(_path: &Path) -> Option<MediaInfo> {
        None
    }
}

// ---------------------------------------------------------------------------
// Vidéos : boîtes MP4 / QuickTime. Seule la boîte « moov » (quelques centaines de Ko au plus)
// est lue ; les images de la vidéo ne le sont jamais.
// ---------------------------------------------------------------------------

/// Secondes entre le 1er janvier 1904 (origine des dates QuickTime) et le 1er janvier 1970.
const QUICKTIME_EPOCH_OFFSET: i64 = 2_082_844_800;

fn read_video(path: &Path) -> io::Result<Option<MediaInfo>> {
    let mut file = File::open(path)?;
    let length = file.metadata()?.len();
    let mut offset = 0;
    while offset + 8 <= length {
        file.seek(SeekFrom::Start(offset))?;
        let mut header = [0u8; 16];
        file.read_exact(&mut header[..8])?;
        let mut size = u64::from(u32::from_be_bytes([
            header[0], header[1], header[2], header[3],
        ]));
        let mut header_size = 8;
        if size == 1 {
            file.read_exact(&mut header[8..16])?;
            size = u64::from_be_bytes(header[8..16].try_into().unwrap_or_default());
            header_size = 16;
        } else if size == 0 {
            size = length - offset;
        }
        if size < header_size {
            return Ok(None);
        }
        if &header[4..8] == b"moov" {
            let body = size - header_size;
            if body > MAX_MOOV_BYTES {
                return Ok(None);
            }
            let mut moov = vec![0; body as usize];
            file.read_exact(&mut moov)?;
            return Ok(parse_moov(&moov));
        }
        offset += size;
    }
    Ok(None)
}

/// Boîtes filles d'un contenu : (type, contenu).
fn boxes(data: &[u8]) -> impl Iterator<Item = (&[u8], &[u8])> {
    let mut offset = 0usize;
    std::iter::from_fn(move || {
        if offset + 8 > data.len() {
            return None;
        }
        let mut size = u32::from_be_bytes(data[offset..offset + 4].try_into().ok()?) as usize;
        let kind = &data[offset + 4..offset + 8];
        let mut header = 8;
        if size == 1 {
            size = u64::from_be_bytes(data.get(offset + 8..offset + 16)?.try_into().ok()?) as usize;
            header = 16;
        } else if size == 0 {
            size = data.len() - offset;
        }
        if size < header || offset + size > data.len() {
            return None;
        }
        let body = &data[offset + header..offset + size];
        offset += size;
        Some((kind, body))
    })
}

fn child<'a>(data: &'a [u8], kind: &[u8]) -> Option<&'a [u8]> {
    boxes(data)
        .find(|(found, _)| *found == kind)
        .map(|(_, body)| body)
}

fn be_u16(data: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_be_bytes(data.get(at..at + 2)?.try_into().ok()?))
}
fn be_u32(data: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?))
}
fn be_u64(data: &[u8], at: usize) -> Option<u64> {
    Some(u64::from_be_bytes(data.get(at..at + 8)?.try_into().ok()?))
}
fn be_i32(data: &[u8], at: usize) -> Option<i32> {
    Some(i32::from_be_bytes(data.get(at..at + 4)?.try_into().ok()?))
}

/// mvhd et mdhd : (date de création en secondes depuis 1904, échelle de temps, durée).
fn header_times(body: &[u8]) -> Option<(u64, u32, u64)> {
    if *body.first()? == 1 {
        Some((be_u64(body, 4)?, be_u32(body, 20)?, be_u64(body, 24)?))
    } else {
        Some((
            u64::from(be_u32(body, 4)?),
            be_u32(body, 12)?,
            u64::from(be_u32(body, 16)?),
        ))
    }
}

/// Date QuickTime (secondes depuis 1904, en UTC) au format de MediaInfo ; 0 = non renseignée.
fn quicktime_date(seconds: u64) -> Option<String> {
    if seconds == 0 {
        return None;
    }
    let unix = i64::try_from(seconds).ok()? - QUICKTIME_EPOCH_OFFSET;
    if unix <= 0 {
        return None;
    }
    let days = unix.div_euclid(86_400);
    let rest = unix.rem_euclid(86_400);
    // Jours depuis 1970 → date civile (algorithme de Howard Hinnant).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    Some(format!(
        "{year:04}-{month:02}-{day:02} {:02}:{:02}:{:02} UTC",
        rest / 3600,
        rest % 3600 / 60,
        rest % 60
    ))
}

/// Nom du codec à la façon de MediaInfo.
fn codec_name(fourcc: &[u8]) -> Option<String> {
    let name = match fourcc {
        b"avc1" | b"avc2" | b"avc3" | b"avc4" => "AVC",
        b"hvc1" | b"hev1" | b"dvh1" | b"dvhe" => "HEVC",
        b"av01" => "AV1",
        b"vp08" => "VP8",
        b"vp09" => "VP9",
        b"mp4v" => "MPEG-4 Visual",
        b"jpeg" | b"mjpa" | b"mjpb" => "JPEG",
        b"apch" | b"apcn" | b"apcs" | b"apco" | b"ap4h" | b"ap4x" => "ProRes",
        b"s263" | b"h263" => "H.263",
        _ => {
            return std::str::from_utf8(fourcc)
                .ok()
                .map(|text| text.trim().to_string());
        }
    };
    Some(name.to_string())
}

#[derive(Default)]
struct VideoTrack {
    width: u32,
    height: u32,
    rotation: i32,
    fps: Option<f64>,
    codec: Option<String>,
    created: Option<String>,
}

fn parse_video_track(trak: &[u8]) -> Option<VideoTrack> {
    let mdia = child(trak, b"mdia")?;
    let handler = child(mdia, b"hdlr")?;
    if handler.get(8..12)? != b"vide" {
        return None;
    }
    let mut track = VideoTrack::default();
    if let Some(tkhd) = child(trak, b"tkhd") {
        // Matrice d'affichage (9 valeurs, a et b en 16.16) après les champs de date et de durée.
        let matrix = if tkhd.first() == Some(&1) { 52 } else { 40 };
        if let (Some(a), Some(b)) = (be_i32(tkhd, matrix), be_i32(tkhd, matrix + 4)) {
            let degrees = f64::from(b).atan2(f64::from(a)).to_degrees().round() as i32;
            track.rotation = degrees.rem_euclid(360);
        }
        let size = matrix + 36;
        track.width = be_u32(tkhd, size).unwrap_or(0) >> 16;
        track.height = be_u32(tkhd, size + 4).unwrap_or(0) >> 16;
    }
    let mdhd = child(mdia, b"mdhd").and_then(header_times);
    if let Some((created, _, _)) = mdhd {
        track.created = quicktime_date(created);
    }
    let stbl = child(child(mdia, b"minf")?, b"stbl")?;
    if let Some(stsd) = child(stbl, b"stsd") {
        // Première description : taille (4), format (4), réservé (6), index (2), puis les
        // champs vidéo ; largeur et hauteur codées aux octets 32 et 34 de la description.
        let entry = stsd.get(8..)?;
        track.codec = entry.get(4..8).and_then(codec_name);
        let (width, height) = (be_u16(entry, 32), be_u16(entry, 34));
        if let (Some(width), Some(height)) = (width, height)
            && width > 0
            && height > 0
        {
            track.width = u32::from(width);
            track.height = u32::from(height);
        }
    }
    if let (Some(stts), Some((_, timescale, duration))) = (child(stbl, b"stts"), mdhd) {
        let entries = be_u32(stts, 4).unwrap_or(0) as usize;
        let frames: u64 = (0..entries)
            .filter_map(|index| be_u32(stts, 8 + index * 8))
            .map(u64::from)
            .sum();
        if frames > 0 && duration > 0 && timescale > 0 {
            let fps = frames as f64 * f64::from(timescale) / duration as f64;
            track.fps = Some((fps * 1000.0).round() / 1000.0);
        }
    }
    Some(track)
}

/// Texte d'une boîte QuickTime de « udta » : longueur (2), langue (2), texte.
fn user_data_text(body: &[u8]) -> Option<String> {
    let length = usize::from(be_u16(body, 0)?);
    let text = body.get(4..4 + length).or_else(|| body.get(4..))?;
    clean(String::from_utf8_lossy(text).into_owned())
}

/// Valeur d'une boîte « data » (métadonnées iTunes et QuickTime) : type (4), langue (4), valeur.
fn data_text(item: &[u8]) -> Option<String> {
    let data = child(item, b"data")?;
    let kind = be_u32(data, 0)? & 0x00ff_ffff;
    let value = data.get(8..)?;
    match kind {
        1 => clean(String::from_utf8_lossy(value).into_owned()),
        2 => {
            let units: Vec<u16> = value
                .as_chunks::<2>()
                .0
                .iter()
                .map(|pair| u16::from_be_bytes(*pair))
                .collect();
            clean(String::from_utf16_lossy(&units))
        }
        _ => None,
    }
}

fn clean(text: String) -> Option<String> {
    let text = text.replace('\0', "").trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// Boîte « meta » : boîte pleine (version et drapeaux) en MP4, simple en QuickTime.
fn meta_children(meta: &[u8]) -> &[u8] {
    if meta.get(4..8) == Some(b"hdlr".as_slice()) {
        meta
    } else {
        meta.get(4..).unwrap_or_default()
    }
}

/// Boîte « meta » : liste de clés (keys) et valeurs numérotées (ilst) en QuickTime, ou liste
/// iTunes (ilst) dont chaque élément porte son nom (« ©day »…).
fn read_meta(meta: &[u8], entries: &mut Vec<(String, String)>) {
    let meta = meta_children(meta);
    let keys: Vec<String> = child(meta, b"keys")
        .map(|keys| {
            let count = be_u32(keys, 4).unwrap_or(0) as usize;
            let mut names = Vec::with_capacity(count.min(256));
            let mut at = 8;
            for _ in 0..count {
                let Some(size) = be_u32(keys, at).map(|size| size as usize) else {
                    break;
                };
                if size < 8 {
                    break;
                }
                let name = keys.get(at + 8..at + size).unwrap_or_default();
                names.push(String::from_utf8_lossy(name).into_owned());
                at += size;
            }
            names
        })
        .unwrap_or_default();
    let Some(list) = child(meta, b"ilst") else {
        return;
    };
    for (kind, item) in boxes(list) {
        let index = u32::from_be_bytes(kind.try_into().unwrap_or_default()) as usize;
        let name = match index.checked_sub(1).and_then(|index| keys.get(index)) {
            Some(name) if !keys.is_empty() => name.clone(),
            _ => String::from_utf8_lossy(kind).into_owned(),
        };
        if let Some(value) = data_text(item) {
            entries.push((name, value));
        }
    }
}

/// Métadonnées par clé : « com.apple.quicktime.creationdate », « ©xyz »…
fn metadata_entries(moov: &[u8]) -> Vec<(String, String)> {
    let mut entries = Vec::new();
    if let Some(meta) = child(moov, b"meta") {
        read_meta(meta, &mut entries);
    }
    // Données utilisateur : textes QuickTime « ©xyz », « ©day »…, et boîte « meta ».
    if let Some(udta) = child(moov, b"udta") {
        for (kind, body) in boxes(udta) {
            if kind == b"meta" {
                read_meta(body, &mut entries);
            } else if kind == b"loci" {
                if let Some(location) = parse_loci(body) {
                    entries.push(("loci".to_string(), location));
                }
            } else if kind.first() == Some(&0xa9)
                && let Some(value) = user_data_text(body)
            {
                entries.push((format!("©{}", String::from_utf8_lossy(&kind[1..])), value));
            }
        }
    }
    entries
}

fn parse_moov(moov: &[u8]) -> Option<MediaInfo> {
    let mvhd = child(moov, b"mvhd").and_then(header_times);
    let track = boxes(moov)
        .filter(|(kind, _)| *kind == b"trak")
        .find_map(|(_, trak)| parse_video_track(trak));
    if mvhd.is_none() && track.is_none() {
        return None;
    }
    let entries = metadata_entries(moov);
    let find = |names: &[&str]| {
        names.iter().find_map(|name| {
            entries
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.clone())
        })
    };

    let mut info = MediaInfo::default();
    // Comme MediaInfo, on compte aussi les champs de structure (format, taille, débit, durée,
    // nombre d'images…), toujours présents : une vidéo n'est jugée pauvre en métadonnées que si
    // sa structure même est incomplète.
    let mut count = 0u32;
    if let Some((created, timescale, duration)) = mvhd {
        count += 4;
        if timescale > 0 && duration > 0 {
            info.duration =
                Some((duration as f64 / f64::from(timescale) * 1000.0).round() / 1000.0);
        }
        info.date = quicktime_date(created);
    }
    if let Some(track) = &track {
        count += 6;
        info.width = track.width;
        info.height = track.height;
        if track.rotation == 90 || track.rotation == 270 {
            std::mem::swap(&mut info.width, &mut info.height);
        }
        info.fps = track.fps;
        info.codec = track.codec.clone();
        if info.date.is_none() {
            info.date = track.created.clone();
        }
    }
    // Date de prise de vue écrite par le téléphone, plus juste que celle de l'encodage.
    if let Some(date) = find(&["com.apple.quicktime.creationdate", "©day"]) {
        info.date = Some(date);
    }
    if let Some(location) = find(&["com.apple.quicktime.location.ISO6709", "©xyz", "loci"])
        && let Some((lat, lon)) = parse_iso6709(&location)
    {
        info.lat = Some(lat);
        info.lon = Some(lon);
    }
    info.make = find(&[
        "com.apple.quicktime.make",
        "com.android.manufacturer",
        "©mak",
    ]);
    info.model = find(&["com.apple.quicktime.model", "com.android.model", "©mod"]);
    info.description = find(&["com.apple.quicktime.description", "©des", "©cmt", "desc"]);
    info.metadata_count = count + entries.len() as u32;
    Some(info)
}

/// Lieu au format 3GPP (« loci », téléphones Android) : version et drapeaux (4), langue (2),
/// nom terminé par un zéro, rôle (1), puis longitude, latitude et altitude en 16.16. Rendu en
/// ISO 6709 comme les autres lieux.
fn parse_loci(body: &[u8]) -> Option<String> {
    let name_end = 6 + body.get(6..)?.iter().position(|byte| *byte == 0)?;
    let at = name_end + 2;
    let lon = f64::from(be_i32(body, at)?) / 65536.0;
    let lat = f64::from(be_i32(body, at + 4)?) / 65536.0;
    Some(format!("{lat:+.4}{lon:+.4}/"))
}

/// « +48.8566+002.3522+035.000/ » → (48.8566, 2.3522).
fn parse_iso6709(text: &str) -> Option<(f64, f64)> {
    let bytes = text.as_bytes();
    let mut starts = bytes
        .iter()
        .enumerate()
        .filter(|(_, byte)| **byte == b'+' || **byte == b'-')
        .map(|(index, _)| index);
    let (first, second) = (starts.next()?, starts.next()?);
    let third = starts.next().unwrap_or_else(|| {
        text[second..]
            .find('/')
            .map_or(text.len(), |slash| second + slash)
    });
    let lat: f64 = text[first..second].parse().ok()?;
    let lon: f64 = text[second..third].trim_end_matches('/').parse().ok()?;
    let valid = lat.abs() <= 90.0 && lon.abs() <= 180.0 && !(lat == 0.0 && lon == 0.0);
    valid.then_some((lat, lon))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn boxed(kind: &[u8], body: &[u8]) -> Vec<u8> {
        let mut out = ((body.len() + 8) as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(body);
        out
    }

    fn full(version: u8, rest: &[u8]) -> Vec<u8> {
        let mut out = vec![version, 0, 0, 0];
        out.extend_from_slice(rest);
        out
    }

    /// Une vidéo HEVC 1920×1080 tournée d'un quart de tour, 6 s à 30 i/s, avec les métadonnées
    /// d'un iPhone et une date d'encodage.
    fn sample_moov() -> Vec<u8> {
        let created = (QUICKTIME_EPOCH_OFFSET + 1_720_944_000) as u32; // 2024-07-14 08:00:00 UTC
        let mut mvhd = Vec::new();
        mvhd.extend(created.to_be_bytes());
        mvhd.extend(created.to_be_bytes());
        mvhd.extend(600u32.to_be_bytes());
        mvhd.extend(3600u32.to_be_bytes());
        mvhd.extend([0; 80]);

        let mut tkhd = Vec::new();
        tkhd.extend([0; 20]); // dates, piste, réservé, durée
        tkhd.extend([0; 16]); // réservé, couche, groupe, volume, réservé
        for value in [0i32, 0x1_0000, 0, -0x1_0000, 0, 0, 0, 0, 0x4000_0000] {
            tkhd.extend(value.to_be_bytes());
        }
        tkhd.extend((1920u32 << 16).to_be_bytes());
        tkhd.extend((1080u32 << 16).to_be_bytes());

        let mut mdhd = Vec::new();
        mdhd.extend(created.to_be_bytes());
        mdhd.extend(created.to_be_bytes());
        mdhd.extend(30_000u32.to_be_bytes());
        mdhd.extend(180_000u32.to_be_bytes());
        mdhd.extend([0; 4]);

        let mut entry = Vec::new();
        entry.extend(b"hvc1");
        entry.extend([0; 6]);
        entry.extend(1u16.to_be_bytes());
        entry.extend([0; 16]);
        entry.extend(1920u16.to_be_bytes());
        entry.extend(1080u16.to_be_bytes());
        entry.extend([0; 50]);
        let mut entry = {
            let mut sized = ((entry.len() + 4) as u32).to_be_bytes().to_vec();
            sized.extend(entry);
            sized
        };
        let mut stsd = 1u32.to_be_bytes().to_vec();
        stsd.append(&mut entry);
        let mut stts = 1u32.to_be_bytes().to_vec();
        stts.extend(180u32.to_be_bytes());
        stts.extend(1000u32.to_be_bytes());

        let stbl = [
            boxed(b"stsd", &full(0, &stsd)),
            boxed(b"stts", &full(0, &stts)),
        ]
        .concat();
        let mut hdlr = vec![0; 4];
        hdlr.extend(b"vide");
        hdlr.extend([0; 12]);
        let mdia = [
            boxed(b"mdhd", &full(0, &mdhd)),
            boxed(b"hdlr", &full(0, &hdlr)),
            boxed(b"minf", &boxed(b"stbl", &stbl)),
        ]
        .concat();
        let trak = [boxed(b"tkhd", &full(0, &tkhd)), boxed(b"mdia", &mdia)].concat();

        let names = [
            "com.apple.quicktime.creationdate",
            "com.apple.quicktime.make",
            "com.apple.quicktime.model",
            "com.apple.quicktime.location.ISO6709",
        ];
        let values = [
            "2024-07-14T10:00:00+0200",
            "Apple",
            "iPhone 15 Pro",
            "+45.7640+004.8357+170.000/",
        ];
        let mut keys = (names.len() as u32).to_be_bytes().to_vec();
        for name in names {
            keys.extend(((name.len() + 8) as u32).to_be_bytes());
            keys.extend(b"mdta");
            keys.extend(name.as_bytes());
        }
        let ilst: Vec<u8> = values
            .iter()
            .enumerate()
            .flat_map(|(index, value)| {
                let mut data = 1u32.to_be_bytes().to_vec();
                data.extend([0; 4]);
                data.extend(value.as_bytes());
                boxed(&((index + 1) as u32).to_be_bytes(), &boxed(b"data", &data))
            })
            .collect();
        let mut meta_hdlr = vec![0; 4];
        meta_hdlr.extend(b"mdta");
        meta_hdlr.extend([0; 12]);
        let meta = [
            boxed(b"hdlr", &full(0, &meta_hdlr)),
            boxed(b"keys", &full(0, &keys)),
            boxed(b"ilst", &ilst),
        ]
        .concat();

        [
            boxed(b"mvhd", &full(0, &mvhd)),
            boxed(b"trak", &trak),
            boxed(b"meta", &meta),
        ]
        .concat()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn jpeg_header_must_reach_the_dimensions() {
        // SOI, puis APP1 (4 octets de contenu), puis SOF0 (dimensions).
        let start = [0xff, 0xd8, 0xff, 0xe1, 0, 6, 1, 2, 3, 4];
        let dimensions = [0xff, 0xc0, 0, 11, 8, 0, 10, 0, 20, 1, 1, 0x11, 0];
        let whole = [&start[..], &dimensions[..]].concat();
        assert!(image::header_is_complete(&whole));
        // Début coupé au milieu d'un segment ou des dimensions : lecture complète.
        assert!(!image::header_is_complete(&whole[..whole.len() - 1]));
        assert!(!image::header_is_complete(&start));
        assert!(!image::header_is_complete(&whole[..7]));
        // Une table (DHT) n'est pas prise pour les dimensions, et le remplissage est sauté.
        let table = [0xff, 0xff, 0xc4, 0, 3, 0];
        assert!(!image::header_is_complete(
            &[&start[..], &table[..]].concat()
        ));
        assert!(image::header_is_complete(
            &[&start[..], &table[..], &dimensions[..]].concat()
        ));
        // Image sans dimensions annoncées, et fichier qui n'est pas un JPEG.
        assert!(!image::header_is_complete(&[0xff, 0xd8, 0xff, 0xda, 0, 2]));
        assert!(!image::header_is_complete(b"\x89PNG\r\n\x1a\n"));
        assert!(!image::header_is_complete(&[]));
    }

    #[test]
    fn reads_quicktime_structure() {
        let info = parse_moov(&sample_moov()).expect("vidéo reconnue");
        assert_eq!(
            (info.width, info.height),
            (1080, 1920),
            "quart de tour appliqué"
        );
        assert_eq!(info.duration, Some(6.0));
        assert_eq!(info.fps, Some(30.0));
        assert_eq!(info.codec.as_deref(), Some("HEVC"));
        assert_eq!(info.date.as_deref(), Some("2024-07-14T10:00:00+0200"));
        assert_eq!(info.make.as_deref(), Some("Apple"));
        assert_eq!(info.model.as_deref(), Some("iPhone 15 Pro"));
        assert_eq!((info.lat, info.lon), (Some(45.764), Some(4.8357)));
        assert!(info.metadata_count >= 10);
    }

    #[test]
    fn reads_moov_after_media_data() {
        let dir = std::env::temp_dir().join(format!("metamap-video-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("clip.mov");
        let file = [
            boxed(b"ftyp", b"qt  \0\0\0\0qt  "),
            boxed(b"mdat", &[7; 4096]),
            boxed(b"moov", &sample_moov()),
        ]
        .concat();
        std::fs::write(&path, file).unwrap();
        let info = read(&path).expect("vidéo lue");
        assert_eq!(info.codec.as_deref(), Some("HEVC"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn converts_quicktime_dates() {
        let seconds = (QUICKTIME_EPOCH_OFFSET + 1_720_944_000) as u64;
        assert_eq!(
            quicktime_date(seconds).as_deref(),
            Some("2024-07-14 08:00:00 UTC")
        );
        assert_eq!(quicktime_date(0), None);
    }

    #[test]
    fn parses_3gpp_locations() {
        let mut loci = vec![0, 0, 0, 0, 0x15, 0xc7, 0, 0];
        loci.extend(((2.3522 * 65536.0) as i32).to_be_bytes());
        loci.extend(((48.8566 * 65536.0) as i32).to_be_bytes());
        loci.extend([0; 4]);
        loci.extend(b"earth\0\0");
        let text = parse_loci(&loci).expect("lieu lu");
        let (lat, lon) = parse_iso6709(&text).expect("ISO 6709");
        assert!(
            (lat - 48.8566).abs() < 1e-3 && (lon - 2.3522).abs() < 1e-3,
            "{text}"
        );
    }

    #[test]
    fn parses_iso6709_locations() {
        assert_eq!(
            parse_iso6709("+48.8566+002.3522+035.000/"),
            Some((48.8566, 2.3522))
        );
        assert_eq!(
            parse_iso6709("-33.8688+151.2093/"),
            Some((-33.8688, 151.2093))
        );
        assert_eq!(parse_iso6709("+00.0000+000.0000/"), None);
    }
}

/// Relevé pour comparer avec la lecture dans la page :
/// `METAMAP_MEDIA_LIST=liste.txt cargo test --lib media_info::releve -- --ignored --nocapture`.
#[cfg(test)]
mod releve {
    #[test]
    #[ignore]
    fn releve() {
        let list = std::env::var("METAMAP_MEDIA_LIST").expect("METAMAP_MEDIA_LIST");
        for line in std::fs::read_to_string(list).unwrap().lines() {
            let info = super::read(std::path::Path::new(line));
            println!(
                "RELEVE {}",
                serde_json::json!({ "path": line, "info": info })
            );
        }
    }
}

#[cfg(test)]
mod chrono {
    /// `METAMAP_MEDIA_LIST=liste.txt cargo test --release --lib media_info::chrono -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn chrono() {
        let list = std::env::var("METAMAP_MEDIA_LIST").expect("METAMAP_MEDIA_LIST");
        let paths: Vec<_> = std::fs::read_to_string(list)
            .unwrap()
            .lines()
            .map(|line| Some(std::path::PathBuf::from(line)))
            .collect();
        let total = paths.len();
        let start = std::time::Instant::now();
        let mut read = 0;
        for chunk in paths.chunks(96) {
            read += super::read_all(chunk.to_vec())
                .iter()
                .filter(|info| info.is_some())
                .count();
        }
        println!(
            "CHRONO {read}/{total} fichiers lus en {:?}",
            start.elapsed()
        );
    }
}
