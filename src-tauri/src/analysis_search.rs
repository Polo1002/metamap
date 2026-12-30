//! Recherche dans les résultats de l'analyse : ce que montrent les photos, le texte qu'on y lit,
//! les codes et les visages.
//!
//! La base est lue une fois, au premier besoin ; l'index en mémoire suit ensuite chaque photo
//! analysée, déplacée ou oubliée (analysis_store.rs). Il ne garde que ce qui sert à chercher.

use crate::vision::{Face, Findings, Label};
use serde::Deserialize;
use std::collections::HashMap;

/// Étiquette assez sûre pour répondre à une recherche…
const LIKELY: u8 = 1;
/// … ou pour ranger une photo dans une collection sans qu'on ait rien demandé.
const SURE: u8 = 2;
/// Mot de moins de trois lettres : cherché seul, pas comme début d'un autre.
const MIN_PREFIX: usize = 3;

/// Confiance à accorder à une étiquette : 0 (simple piste), `LIKELY` ou `SURE`. Seuils choisis sur
/// les photos fournies avec macOS : un animal sûr à 0,2 est juste, une montagne probable à 0,3 aussi.
pub fn level(label: &Label) -> u8 {
    match (label.trust, label.confidence) {
        (2, confidence) if confidence >= 0.2 => SURE,
        (1, confidence) if confidence >= 0.4 => SURE,
        (2, confidence) if confidence >= 0.1 => LIKELY,
        (1, confidence) if confidence >= 0.2 => LIKELY,
        _ => 0,
    }
}

/// Ce qu'on cherche ; une photo répond si l'un des critères est vrai.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    /// Étiquettes d'Apple (en anglais) : une seule suffit.
    pub labels: Vec<String>,
    /// Seulement les étiquettes les plus sûres (collections).
    pub sure: bool,
    /// Texte lu dans la photo ou contenu d'un code.
    pub text: String,
    /// Le mot entier, au singulier ou au pluriel : « chat » ne trouve pas « château ».
    pub whole: bool,
    /// Photos avec un code QR ou un code-barres.
    pub codes: bool,
    pub faces: Option<Faces>,
}

/// Nombre de visages, et place que prend le plus grand (part de la photo, 0 à 1).
#[derive(Debug, Deserialize)]
pub struct Faces {
    pub min: usize,
    pub max: usize,
    pub area: f32,
}

struct Photo {
    /// Numéro du mot dans `Index::names`, et sa confiance.
    labels: Vec<(u16, u8)>,
    /// Mots lus, simplifiés, séparés et précédés d'une espace.
    words: String,
    codes: bool,
    faces: usize,
    largest_face: f32,
    beauty: f32,
}

#[derive(Default)]
pub struct Index {
    names: HashMap<String, u16>,
    photos: HashMap<String, Photo>,
}

/// Sans accents ni majuscules, un mot par espace, précédé d'une espace : « L’Été, 2026 » devient
/// « l ete 2026 ». Même règle que `foldWords` dans l'interface (lib/words.ts).
fn fold(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 1);
    let mut apart = true;
    for letter in text.chars().flat_map(char::to_lowercase) {
        let plain = match letter {
            // Accent séparé de sa lettre.
            '\u{300}'..='\u{36f}' => continue,
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' => "a",
            'ç' | 'ć' | 'č' => "c",
            'ď' | 'đ' => "d",
            'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ė' | 'ę' | 'ě' => "e",
            'ğ' => "g",
            'ì' | 'í' | 'î' | 'ï' | 'ī' | 'į' | 'ı' => "i",
            'ł' => "l",
            'ñ' | 'ń' | 'ň' => "n",
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ő' => "o",
            'ř' => "r",
            'š' | 'ś' | 'ş' | 'ș' => "s",
            'ß' => "ss",
            'ť' | 'ţ' | 'ț' => "t",
            'ù' | 'ú' | 'û' | 'ü' | 'ū' | 'ů' | 'ű' => "u",
            'ý' | 'ÿ' => "y",
            'ž' | 'ź' | 'ż' => "z",
            'œ' => "oe",
            'æ' => "ae",
            letter if letter.is_alphanumeric() => {
                if std::mem::take(&mut apart) {
                    out.push(' ');
                }
                out.push(letter);
                continue;
            }
            _ => {
                apart = true;
                continue;
            }
        };
        if std::mem::take(&mut apart) {
            out.push(' ');
        }
        out.push_str(plain);
    }
    out
}

/// `needle` : résultat de `fold`. Le début d'un mot suffit, sauf si `whole` ou s'il est très court.
fn has_words(words: &str, needle: &str, whole: bool) -> bool {
    if needle.is_empty() {
        return false;
    }
    let last = needle.rsplit(' ').next().unwrap_or(needle);
    let whole = whole || last.chars().count() < MIN_PREFIX;
    words.match_indices(needle).any(|(at, _)| {
        let rest = &words[at + needle.len()..];
        let end = rest.find(' ').unwrap_or(rest.len());
        !whole || matches!(&rest[..end], "" | "s" | "x")
    })
}

impl Index {
    pub fn put(
        &mut self,
        path: &str,
        labels: &[Label],
        text: &str,
        codes: &[String],
        faces: &[Face],
        beauty: Option<f32>,
    ) {
        let labels = labels
            .iter()
            .filter_map(|label| {
                let level = level(label);
                if level == 0 {
                    return None;
                }
                let next = self.names.len() as u16;
                let name = match self.names.get(&label.name) {
                    Some(name) => *name,
                    None => *self.names.entry(label.name.clone()).or_insert(next),
                };
                Some((name, level))
            })
            .collect();
        let mut words = fold(text);
        for code in codes {
            words.push_str(&fold(code));
        }
        words.shrink_to_fit();
        self.photos.insert(
            path.to_owned(),
            Photo {
                labels,
                words,
                codes: !codes.is_empty(),
                faces: faces.len(),
                largest_face: faces
                    .iter()
                    .map(|face| face.width * face.height)
                    .fold(0.0, f32::max),
                beauty: beauty.unwrap_or(0.0),
            },
        );
    }

    pub fn put_findings(&mut self, path: &str, found: &Findings) {
        self.put(
            path,
            &found.labels,
            found.text.as_deref().unwrap_or_default(),
            &found.codes,
            &found.faces,
            found.beauty,
        );
    }

    pub fn remove(&mut self, path: &str) {
        self.photos.remove(path);
    }

    /// Le même contenu est maintenant à `path` ; `moved` : il n'est plus à `from`.
    pub fn follow(&mut self, from: &str, path: &str, moved: bool) {
        if from == path {
            return;
        }
        let photo = if moved {
            self.photos.remove(from)
        } else {
            self.photos.get(from).map(|photo| Photo {
                labels: photo.labels.clone(),
                words: photo.words.clone(),
                ..*photo
            })
        };
        match photo {
            Some(photo) => self.photos.insert(path.to_owned(), photo),
            None => self.photos.remove(path),
        };
    }

    /// Photos qui répondent, de la plus belle à la moins belle selon macOS.
    pub fn find(&self, query: &Query) -> Vec<String> {
        let wanted: Vec<u16> = query
            .labels
            .iter()
            .filter_map(|name| self.names.get(name).copied())
            .collect();
        let least = if query.sure { SURE } else { LIKELY };
        let needle = fold(&query.text);
        let mut found: Vec<(&String, f32)> = self
            .photos
            .iter()
            .filter(|(_, photo)| {
                photo
                    .labels
                    .iter()
                    .any(|(name, level)| *level >= least && wanted.contains(name))
                    || has_words(&photo.words, &needle, query.whole)
                    || (query.codes && photo.codes)
                    || query.faces.as_ref().is_some_and(|faces| {
                        (faces.min..=faces.max).contains(&photo.faces)
                            && photo.largest_face >= faces.area
                    })
            })
            .map(|(path, photo)| (path, photo.beauty))
            .collect();
        found.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(b.0)));
        found.into_iter().map(|(path, _)| path.clone()).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn label(name: &str, confidence: f32, trust: u8) -> Label {
        Label {
            name: name.into(),
            confidence,
            trust,
        }
    }

    fn face(size: f32) -> Face {
        Face {
            x: 0.1,
            y: 0.1,
            width: size,
            height: size,
            quality: 0.5,
        }
    }

    fn index() -> Index {
        let mut index = Index::default();
        let empty: &[String] = &[];
        index.put(
            "chat.jpg",
            &[label("cat", 0.9, 2), label("animal", 0.9, 2)],
            "",
            empty,
            &[],
            Some(0.2),
        );
        index.put(
            "flou.jpg",
            &[label("cat", 0.25, 1), label("dog", 0.12, 0)],
            "",
            empty,
            &[],
            Some(0.6),
        );
        index.put(
            "panneau.jpg",
            &[],
            "Château d’Œdenbourg\nENTRÉE 12 €",
            empty,
            &[],
            None,
        );
        index.put(
            "code.jpg",
            &[],
            "",
            &["https://exemple.fr/menu".into()],
            &[],
            None,
        );
        index.put("portrait.jpg", &[], "", empty, &[face(0.4)], None);
        index.put(
            "groupe.jpg",
            &[],
            "",
            empty,
            &[face(0.05), face(0.04), face(0.05), face(0.06)],
            None,
        );
        index
    }

    fn text(value: &str, whole: bool) -> Query {
        Query {
            text: value.into(),
            whole,
            ..Query::default()
        }
    }

    #[test]
    fn les_mots_sont_simplifies_comme_dans_l_interface() {
        assert_eq!(
            fold("L’Été, à Nœux-les-Mines 2026"),
            " l ete a noeux les mines 2026"
        );
        assert_eq!(fold("E\u{301}cole"), " ecole");
        assert_eq!(fold(" … "), "");
        assert_eq!(fold("Straße 東京"), " strasse 東京");
    }

    #[test]
    fn le_contenu_repond_selon_la_confiance() {
        let index = index();
        let cat = |sure| Query {
            labels: vec!["cat".into(), "inconnu".into()],
            sure,
            ..Query::default()
        };
        // La plus belle d'abord.
        assert_eq!(index.find(&cat(false)), ["flou.jpg", "chat.jpg"]);
        assert_eq!(index.find(&cat(true)), ["chat.jpg"]);
        let dog = Query {
            labels: vec!["dog".into()],
            ..Query::default()
        };
        assert!(index.find(&dog).is_empty(), "simple piste");
        assert!(index.find(&Query::default()).is_empty());
    }

    #[test]
    fn le_texte_se_cherche_par_debut_de_mot_ou_par_mot_entier() {
        let index = index();
        assert_eq!(index.find(&text("chateau", false)), ["panneau.jpg"]);
        assert_eq!(index.find(&text("Oeden", false)), ["panneau.jpg"]);
        assert_eq!(index.find(&text("entree 12", false)), ["panneau.jpg"]);
        assert!(index.find(&text("teau", false)).is_empty(), "milieu de mot");
        assert!(index.find(&text("chat", true)).is_empty(), "mot entier");
        assert_eq!(index.find(&text("château", true)), ["panneau.jpg"]);
        assert!(index.find(&text("en", false)).is_empty(), "trop court");
        assert_eq!(index.find(&text("exemple menu", false)).len(), 0);
        assert_eq!(index.find(&text("exemple.fr", false)), ["code.jpg"]);
        assert!(has_words(" deux chats noirs", " chat", true));
        assert!(has_words(" chateau chat", " chat", true));
    }

    #[test]
    fn codes_et_visages() {
        let index = index();
        let codes = Query {
            codes: true,
            ..Query::default()
        };
        assert_eq!(index.find(&codes), ["code.jpg"]);
        let faces = |min, max, area| Query {
            faces: Some(Faces { min, max, area }),
            ..Query::default()
        };
        assert_eq!(index.find(&faces(1, 2, 0.05)), ["portrait.jpg"]);
        assert_eq!(index.find(&faces(4, 99, 0.0)), ["groupe.jpg"]);
    }

    #[test]
    fn l_index_suit_les_fichiers() {
        let mut index = index();
        let cat = Query {
            labels: vec!["cat".into()],
            sure: true,
            ..Query::default()
        };
        index.follow("chat.jpg", "copie.jpg", false);
        assert_eq!(index.find(&cat), ["chat.jpg", "copie.jpg"]);
        index.follow("chat.jpg", "ailleurs/chat.jpg", true);
        assert_eq!(index.find(&cat), ["ailleurs/chat.jpg", "copie.jpg"]);
        index.remove("copie.jpg");
        index.follow("chat.jpg", "ailleurs/chat.jpg", true);
        assert!(index.find(&cat).is_empty(), "contenu d'origine inconnu");
    }
}
