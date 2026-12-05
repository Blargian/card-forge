use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine as _,
};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Write;
use std::process::{Command, Stdio};
use std::time::Duration;
use tauri::{AppHandle, Manager};

const MODEL_NAME: &str = "Card Forge Russian v4";

fn http_client() -> Client {
    Client::builder()
        .connect_timeout(Duration::from_secs(2))
        .timeout(Duration::from_secs(4))
        .build()
        .expect("Card Forge HTTP client configuration is valid")
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExtraExample {
    example: String,
    example_translation: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct VerbConjugation {
    present: Vec<String>,
    future: Vec<String>,
    imperatives: Vec<String>,
    pasts: Vec<String>,
}

#[derive(Default)]
struct VerbDetails {
    example: Option<(String, String)>,
    conjugation: Option<VerbConjugation>,
    translation: String,
    case_prompt: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Card {
    id: String,
    term: String,
    translation: String,
    part_of_speech: String,
    #[serde(default)]
    case_prompt: String,
    aspect: String,
    aspect_type: String,
    #[serde(default)]
    aspect_translation: String,
    #[serde(default)]
    aspect_case_prompt: String,
    audio_url: Option<String>,
    aspect_audio_url: Option<String>,
    image_url: Option<String>,
    example: String,
    example_translation: String,
    #[serde(default)]
    aspect_example: String,
    #[serde(default)]
    aspect_example_translation: String,
    #[serde(default)]
    conjugation: Option<VerbConjugation>,
    #[serde(default)]
    aspect_conjugation: Option<VerbConjugation>,
    #[serde(default)]
    additional_examples: Vec<ExtraExample>,
    #[serde(default)]
    aspect_additional_examples: Vec<ExtraExample>,
    #[serde(default)]
    approved: bool,
    #[serde(default)]
    primary_approved: Option<bool>,
    #[serde(default)]
    aspect_approved: Option<bool>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LocalMedia {
    media_url: String,
    preview_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ImageChoice {
    title: String,
    thumb_url: String,
    image_url: String,
    attribution: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CommonsSearchResults {
    images: Vec<ImageChoice>,
    continuation: Option<u64>,
}

fn is_commons_image_url(url: &str) -> bool {
    url.starts_with("https://upload.wikimedia.org/") || url.starts_with("https://thumb.wikimedia.org/")
}

fn is_allowed_image_url(url: &str) -> bool {
    url.starts_with("https://")
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Enrichment {
    term: String,
    translation: String,
    part_of_speech: String,
    case_prompt: String,
    aspect: String,
    aspect_type: String,
    #[serde(default)]
    aspect_translation: String,
    #[serde(default)]
    aspect_case_prompt: String,
    audio_url: Option<String>,
    aspect_audio_url: Option<String>,
    example: String,
    example_translation: String,
    #[serde(default)]
    aspect_example: String,
    #[serde(default)]
    aspect_example_translation: String,
    #[serde(default)]
    conjugation: Option<VerbConjugation>,
    #[serde(default)]
    aspect_conjugation: Option<VerbConjugation>,
    confidence: u8,
    status: String,
}

fn enrichment_cache_path(app: &AppHandle, lookup: &str) -> Result<std::path::PathBuf, String> {
    let cache_key = URL_SAFE_NO_PAD.encode(lookup.as_bytes());
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|_| "Could not find Card Forge’s local dictionary cache.".to_string())?
        .join("dictionary-v6");
    std::fs::create_dir_all(&directory)
        .map_err(|_| "Could not create Card Forge’s local dictionary cache.".to_string())?;
    Ok(directory.join(format!("{}.json", cache_key)))
}

fn read_cached_enrichment(app: &AppHandle, lookup: &str) -> Option<Enrichment> {
    let path = enrichment_cache_path(app, lookup).ok()?;
    let contents = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&contents).ok()
}

fn cache_enrichment(app: &AppHandle, lookup: &str, enrichment: &Enrichment) {
    let Ok(path) = enrichment_cache_path(app, lookup) else {
        return;
    };
    let Ok(serialized) = serde_json::to_string(enrichment) else {
        return;
    };
    let _ = std::fs::write(path, serialized);
}

#[tauri::command]
fn export_draft(app: AppHandle, draft_json: String) -> Result<String, String> {
    let downloads = app
        .path()
        .download_dir()
        .map_err(|_| "Could not find your Downloads folder.".to_string())?;
    std::fs::create_dir_all(&downloads)
        .map_err(|_| "Could not prepare your Downloads folder.".to_string())?;
    let timestamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "Could not name the draft file.".to_string())?
        .as_millis();
    let path = downloads.join(format!("card-forge-draft-{timestamp}.json"));
    std::fs::write(&path, draft_json)
        .map_err(|_| "Could not save the draft file.".to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

#[tauri::command]
fn reveal_draft_file(path: String) -> Result<(), String> {
    let path = std::path::PathBuf::from(path);
    if !path.is_file() {
        return Err("The downloaded draft file could no longer be found.".to_string());
    }
    let status = Command::new("open")
        .arg("-R")
        .arg(path)
        .status()
        .map_err(|_| "Could not open Finder.".to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err("Finder could not reveal the downloaded draft.".to_string())
    }
}

#[derive(Serialize)]
struct AnkiRequest {
    action: String,
    version: u8,
    params: Value,
}

async fn anki(action: &str, params: Value) -> Result<Value, String> {
    let response = Client::new()
        .post("http://127.0.0.1:8765")
        .json(&AnkiRequest {
            action: action.to_owned(),
            version: 6,
            params,
        })
        .send()
        .await
        .map_err(|_| {
            "Open Anki Desktop and enable the AnkiConnect add-on, then try again.".to_string()
        })?;
    let body: Value = response
        .json()
        .await
        .map_err(|_| "Anki returned an unreadable response.".to_string())?;
    if let Some(error) = body.get("error").and_then(Value::as_str) {
        return Err(error.to_owned());
    }
    Ok(body.get("result").cloned().unwrap_or(Value::Null))
}

fn strip_stress(term: &str) -> String {
    term.chars()
        .filter(|character| *character != '\u{301}' && *character != '\'')
        .collect()
}

fn local_python() -> Result<String, String> {
    let candidates = [
        "python3",
        "/Library/Frameworks/Python.framework/Versions/3.12/bin/python3",
        "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
        "/usr/bin/python3",
    ];
    for candidate in candidates {
        if Command::new(candidate)
            .args(["-c", "import pymorphy3"])
            .output()
            .is_ok_and(|output| output.status.success())
        {
            return Ok(candidate.to_string());
        }
    }
    Err("Local Russian morphology is unavailable. Reinstall pymorphy3 and try again.".to_string())
}

#[tauri::command]
fn lemmatize_russian_terms(terms: Vec<String>) -> Result<Vec<String>, String> {
    if terms.is_empty() {
        return Ok(Vec::new());
    }
    let normalized: Vec<String> = terms.iter().map(|term| strip_stress(term)).collect();
    let payload = serde_json::to_string(&normalized)
        .map_err(|_| "Could not prepare words for local morphology analysis.".to_string())?;
    let script = r#"
import json
import sys
import pymorphy3

morph = pymorphy3.MorphAnalyzer()
terms = json.load(sys.stdin)
result = []
for term in terms:
    if not term or any(character.isspace() for character in term):
        result.append(term)
        continue
    parses = morph.parse(term)
    result.append(parses[0].normal_form if parses else term)
print(json.dumps(result, ensure_ascii=False))
"#;
    let python = local_python()?;
    let mut child = Command::new(python)
        .args(["-c", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "Could not start the local Russian morphology service.".to_string())?;
    child
        .stdin
        .as_mut()
        .ok_or("Could not send words to the local morphology service.")?
        .write_all(payload.as_bytes())
        .map_err(|_| "Could not send words to the local morphology service.".to_string())?;
    let output = child
        .wait_with_output()
        .map_err(|_| "Could not read the local morphology service.".to_string())?;
    if !output.status.success() {
        return Err("Local Russian morphology is unavailable. Reinstall pymorphy3 and try again.".to_string());
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|_| "Local Russian morphology returned an unreadable result.".to_string())
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PhraseWordAnalysis {
    surface: String,
    lemma: String,
    part_of_speech: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PhraseAnalysis {
    original: String,
    suggested: Option<String>,
    words: Vec<PhraseWordAnalysis>,
}

#[tauri::command]
fn analyze_russian_phrases(terms: Vec<String>) -> Result<Vec<PhraseAnalysis>, String> {
    let normalized: Vec<String> = terms.iter().map(|term| strip_stress(term)).collect();
    let payload = serde_json::to_string(&normalized)
        .map_err(|_| "Could not prepare phrases for local morphology analysis.".to_string())?;
    let script = r#"
import json
import re
import sys
import pymorphy3

morph = pymorphy3.MorphAnalyzer()
terms = json.load(sys.stdin)
word_re = re.compile(r"[А-Яа-яЁё]+")

def label(parse):
    return {
        "NOUN": "noun",
        "ADJF": "adjective",
        "ADJS": "adjective",
        "VERB": "verb",
        "INFN": "verb",
        "PRTF": "participle",
        "PRTS": "participle",
        "ADVB": "adverb",
        "NPRO": "pronoun",
        "NUMR": "numeral",
        "PREP": "preposition",
    }.get(parse.tag.POS, "word")

def preserve_case(source, replacement):
    if source.isupper():
        return replacement.upper()
    if source[:1].isupper():
        return replacement[:1].upper() + replacement[1:]
    return replacement

def dictionary_phrase(term):
    matches = list(word_re.finditer(term))
    if len(matches) < 2:
        return None
    tokens = [match.group(0) for match in matches]
    parses = [morph.parse(token)[0] for token in tokens]
    replacements = list(tokens)
    changed = False
    # A fixed adjective-noun phrase is best learned in its dictionary form,
    # rather than the inflected form copied from a sentence. Normalize the noun
    # first, then make the preceding adjective agree with that normalized noun.
    # Other kinds of phrases stay exactly as pasted.
    for index in range(len(tokens) - 1):
        adjective, noun = parses[index], parses[index + 1]
        if adjective.tag.POS not in {"ADJF", "PRTF"} or noun.tag.POS != "NOUN":
            continue
        dictionary_noun = morph.parse(noun.normal_form)[0]
        target = set(dictionary_noun.tag.grammemes) & {
            "sing", "plur", "nomn", "gent", "datv", "accs", "ablt", "loct",
            "masc", "femn", "neut"
        }
        inflected = adjective.inflect(target)
        normalized_noun = preserve_case(tokens[index + 1], dictionary_noun.word)
        normalized_adjective = preserve_case(tokens[index], inflected.word) if inflected else tokens[index]
        if normalized_adjective != tokens[index] or normalized_noun != tokens[index + 1]:
            replacements[index] = normalized_adjective
            replacements[index + 1] = normalized_noun
            changed = True
    if not changed:
        return None
    pieces = []
    cursor = 0
    for match, replacement in zip(matches, replacements):
        pieces.append(term[cursor:match.start()])
        pieces.append(replacement)
        cursor = match.end()
    pieces.append(term[cursor:])
    return "".join(pieces)

result = []
for term in terms:
    words = []
    for match in word_re.finditer(term):
        parsed = morph.parse(match.group(0))[0]
        words.append({
            "surface": match.group(0),
            "lemma": parsed.normal_form,
            "partOfSpeech": label(parsed),
        })
    result.append({
        "original": term,
        "suggested": dictionary_phrase(term),
        "words": words,
    })
print(json.dumps(result, ensure_ascii=False))
"#;
    let python = local_python()?;
    let mut child = Command::new(python)
        .args(["-c", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "Could not start the local Russian morphology service.".to_string())?;
    child
        .stdin
        .as_mut()
        .ok_or("Could not send phrases to the local morphology service.")?
        .write_all(payload.as_bytes())
        .map_err(|_| "Could not send phrases to the local morphology service.".to_string())?;
    let output = child
        .wait_with_output()
        .map_err(|_| "Could not read the local morphology service.".to_string())?;
    if !output.status.success() {
        return Err("Local Russian morphology is unavailable. Reinstall pymorphy3 and try again.".to_string());
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|_| "Local Russian morphology returned an unreadable phrase analysis.".to_string())
}

fn openrussian_stress_to_unicode(term: &str) -> String {
    let vowels = "аеёиоуыэюяАЕЁИОУЫЭЮЯ";
    let mut output = String::new();
    let mut previous = None;
    for character in term.chars() {
        if character == '\'' && previous.is_some_and(|last| vowels.contains(last)) {
            output.push('\u{301}');
        } else {
            output.push(character);
        }
        previous = Some(character);
    }
    output
}

fn stressed_vowel_index(term: &str) -> Option<usize> {
    let vowels = "аеёиоуыэюяАЕЁИОУЫЭЮЯ";
    let mut vowel_index = 0;
    let mut previous_was_vowel = false;
    for character in term.chars() {
        if character == '\u{301}' && previous_was_vowel {
            return Some(vowel_index);
        }
        if vowels.contains(character) {
            vowel_index += 1;
            if character == 'ё' || character == 'Ё' {
                return Some(vowel_index);
            }
            previous_was_vowel = true;
        } else {
            previous_was_vowel = false;
        }
    }
    None
}

fn apply_dictionary_stress(surface: &str, dictionary_form: &str) -> String {
    let clean_surface = strip_stress(surface);
    let clean_dictionary = strip_stress(dictionary_form);
    if clean_surface == clean_dictionary {
        return openrussian_stress_to_unicode(dictionary_form);
    }
    let Some(target_vowel) = stressed_vowel_index(dictionary_form) else {
        return clean_surface;
    };
    let vowels = "аеёиоуыэюяАЕЁИОУЫЭЮЯ";
    let mut vowel_index = 0;
    let mut output = String::new();
    for character in clean_surface.chars() {
        output.push(character);
        if vowels.contains(character) {
            vowel_index += 1;
            if vowel_index == target_vowel && character != 'ё' && character != 'Ё' {
                output.push('\u{301}');
            }
        }
    }
    output
}

fn pronunciation_url(accented: &str, id: Option<i64>) -> Option<String> {
    let id = id?;
    let mut url = reqwest::Url::parse("https://api.openrussian.org/read/ru/").ok()?;
    {
        let mut segments = url.path_segments_mut().ok()?;
        segments.pop_if_empty();
        segments.push(accented);
    }
    url.query_pairs_mut()
        .append_pair("for_word", &id.to_string());
    Some(url.into())
}

fn normalize_openrussian_audio_url(url: &mut Option<String>) -> bool {
    let Some(value) = url else { return false; };
    let corrected = value.replace("https://api.openrussian.org/read/ru//", "https://api.openrussian.org/read/ru/");
    if corrected == *value {
        return false;
    }
    *value = corrected;
    true
}

fn translation_list(word: &Value) -> String {
    word.get("translations")
        .and_then(Value::as_array)
        .and_then(|translations| translations.first())
        .and_then(|translation| translation.get("tls"))
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(Value::as_str)
                .take(3)
                .collect::<Vec<_>>()
                .join("; ")
        })
        .unwrap_or_default()
}

fn part_of_speech(word: &Value) -> String {
    let word_type = word.get("type").and_then(Value::as_str).unwrap_or("word");
    if word_type != "noun" {
        return word_type.to_owned();
    }
    let gender = match word.pointer("/noun/gender").and_then(Value::as_str) {
        Some("m") => "masculine",
        Some("f") => "feminine",
        Some("n") => "neuter",
        _ => return "noun".to_owned(),
    };
    format!("noun · {}", gender)
}

fn case_prompt(info: &str) -> String {
    // OpenRussian uses both prose ("with the dative case") and concise
    // dictionary notation ("+ dat."). Treat the latter as first-class data:
    // it is how verbs such as вредить record their government.
    let normalized = info
        .to_lowercase()
        .replace(['.', ',', ';', ':', '(', ')', '[', ']'], " ");
    let cases = [
        ("accusative", &["accusative", "acc"] as &[&str], "кого? что?"),
        ("dative", &["dative", "dat"], "кому? чему?"),
        ("genitive", &["genitive", "gen"], "кого? чего?"),
        ("instrumental", &["instrumental", "instr"], "кем? чем?"),
        ("prepositional", &["prepositional", "prep"], "о ком? о чём?"),
    ];
    for (case_name, aliases, questions) in cases {
        if aliases.iter().any(|alias| {
            normalized
                .split_whitespace()
                .any(|token| token.trim_matches('+') == *alias)
        }) {
            return format!("{} · {}", questions, case_name);
        }
    }
    if normalized.contains("direct object") {
        return "кого? что? · accusative".to_owned();
    }
    String::new()
}

fn wiktionary_case_prompt(source: &str) -> String {
    // Russian Wiktionary documents government in `упр` templates and, for
    // some entries, at the start of the definition (e.g. `чему.; ...`).
    // Limit parsing to the Russian section so another language cannot leak a
    // coincidental case word into the card.
    let russian = source
        .split("{{-ru-}}")
        .nth(1)
        .unwrap_or(source)
        // Only a new top-level language section ends the Russian entry. A
        // `===` morphology or meaning subsection remains part of it.
        .split("\n= {{")
        .next()
        .unwrap_or(source);
    let mut cues = String::new();
    for fragment in russian.split("{{упр|").skip(1) {
        if let Some((template, _)) = fragment.split_once("}}") {
            cues.push_str(template);
            cues.push(' ');
        }
    }
    for fragment in russian.split("{{помета|").skip(1) {
        if let Some((label, _)) = fragment.split_once("}}") {
            cues.push_str(label);
            cues.push(' ');
        }
    }
    for fragment in russian.split("|значение=").skip(1) {
        let definition = fragment.split(['|', '}']).next().unwrap_or_default();
        cues.push_str(definition);
        cues.push(' ');
    }
    let normalized = cues.to_lowercase();
    let tokens = normalized
        .split(|character: char| !character.is_alphabetic())
        .filter(|token| !token.is_empty())
        .collect::<Vec<_>>();
    let has = |token: &str| tokens.iter().any(|value| *value == token);
    let mut cases = Vec::new();
    let add_case = |cases: &mut Vec<(&str, &str)>, name, questions, matches: bool| {
        if matches && !cases.iter().any(|(existing, _)| *existing == name) {
            cases.push((name, questions));
        }
    };
    add_case(&mut cases, "genitive", "кого? чего?", has("чего") || has("род"));
    add_case(&mut cases, "dative", "кому? чему?", has("кому") || has("чему") || has("дат"));
    add_case(&mut cases, "accusative", "кого? что?", has("что") || has("вин"));
    add_case(&mut cases, "instrumental", "кем? чем?", has("кем") || has("чем") || has("твор"));
    add_case(&mut cases, "prepositional", "о ком? о чём?", (has("о") && (has("ком") || has("чём"))) || has("предл"));
    let prompt = cases
        .into_iter()
        .map(|(name, questions)| format!("{} · {}", questions, name))
        .collect::<Vec<_>>()
        .join("; ");
    if prompt.is_empty()
        && (russian.contains("непереход")
            || russian.contains("неперех")
            || russian.contains("|НП=1"))
    {
        "— · intransitive".to_owned()
    } else {
        prompt
    }
}

async fn wiktionary_government(lookup: &str) -> String {
    let mut url = match reqwest::Url::parse("https://ru.wiktionary.org/w/index.php") {
        Ok(url) => url,
        Err(_) => return String::new(),
    };
    url.query_pairs_mut()
        .append_pair("title", lookup)
        .append_pair("action", "raw");
    // Wikimedia rejects the default headless-client request with HTTP 403.
    // Identify this as the desktop browser the learner is using so the raw
    // entry (including `НП=1` for intransitive verbs) can be read.
    let response = match http_client()
        .get(url)
        .header(
            reqwest::header::USER_AGENT,
            "Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
        )
        .send()
        .await
    {
        Ok(response) if response.status().is_success() => response,
        _ => return String::new(),
    };
    response
        .text()
        .await
        .map(|source| wiktionary_case_prompt(&source))
        .unwrap_or_default()
}

fn text_between<'a>(value: &'a str, start: &str, end: &str) -> Option<&'a str> {
    value.split_once(start)?.1.split_once(end).map(|(text, _)| text)
}

fn strip_html(value: &str) -> String {
    let mut output = String::new();
    let mut in_tag = false;
    for character in value.chars() {
        match character {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => output.push(character),
            _ => {}
        }
    }
    output
        .replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .trim()
        .to_owned()
}

async fn kaikki_enrichment(lookup: &str) -> Option<Enrichment> {
    let characters: Vec<char> = lookup.chars().collect();
    let first = characters.first()?.to_string();
    let first_two: String = characters.iter().take(2).collect();
    let mut url = reqwest::Url::parse("https://kaikki.org/dictionary/Russian/meaning").ok()?;
    {
        let mut segments = url.path_segments_mut().ok()?;
        segments.push(&first);
        segments.push(&first_two);
        segments.push(&format!("{}.html", lookup));
    }
    let response = http_client().get(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let page = response.text().await.ok()?;
    let part_of_speech = text_between(&page, "<h2>", "</h2>")?.to_lowercase();
    let translation = strip_html(text_between(
        &page,
        "<span class=\"glosses\"><span class=\"gloss\">",
        "</span>",
    )?);
    if translation.is_empty() {
        return None;
    }
    Some(Enrichment {
        term: lookup.to_owned(),
        translation,
        part_of_speech,
        case_prompt: String::new(),
        aspect: String::new(),
        aspect_type: String::new(),
        aspect_translation: String::new(),
        aspect_case_prompt: String::new(),
        audio_url: None,
        aspect_audio_url: None,
        example: String::new(),
        example_translation: String::new(),
        aspect_example: String::new(),
        aspect_example_translation: String::new(),
        conjugation: None,
        aspect_conjugation: None,
        confidence: 68,
        status: "needs-review".to_owned(),
    })
}

async fn cached_kaikki_enrichment(app: &AppHandle, lookup: &str) -> Option<Enrichment> {
    let enrichment = kaikki_enrichment(lookup).await?;
    cache_enrichment(app, lookup, &enrichment);
    Some(enrichment)
}

async fn kaikki_lemma(lookup: &str) -> Option<String> {
    let characters: Vec<char> = lookup.chars().collect();
    let first = characters.first()?.to_string();
    let first_two: String = characters.iter().take(2).collect();
    let mut url = reqwest::Url::parse("https://kaikki.org/dictionary/Russian/meaning").ok()?;
    {
        let mut segments = url.path_segments_mut().ok()?;
        segments.push(&first);
        segments.push(&first_two);
        segments.push(&format!("{}.html", lookup));
    }
    let response = http_client().get(url).send().await.ok()?;
    if !response.status().is_success() { return None; }
    let page = response.text().await.ok()?;
    let lemma = strip_html(text_between(
        &page,
        "<span class=\"infolabel\">Form of</span>: ",
        " (",
    )?);
    (!lemma.is_empty() && strip_stress(&lemma) != lookup).then_some(lemma)
}

async fn cached_fallback_enrichment(app: &AppHandle, lookup: &str) -> Option<Enrichment> {
    if let Some(lemma) = kaikki_lemma(lookup).await {
        if let Ok(Some(enrichment)) = Box::pin(enrich_openrussian(app.clone(), lemma)).await {
            cache_enrichment(app, lookup, &enrichment);
            return Some(enrichment);
        }
    }
    cached_kaikki_enrichment(app, lookup).await
}

async fn cached_or_fallback(
    app: &AppHandle,
    lookup: &str,
    cached: Option<Enrichment>,
) -> Option<Enrichment> {
    match cached {
        Some(cached) => Some(cached),
        None => cached_fallback_enrichment(app, lookup).await,
    }
}

async fn tatoeba_example(lookup: &str) -> Option<(String, String)> {
    let mut url = reqwest::Url::parse("https://api.tatoeba.org/v1/sentences").ok()?;
    url.query_pairs_mut()
        .append_pair("lang", "rus")
        .append_pair("q", lookup)
        .append_pair("word_count", "-12")
        .append_pair("trans:lang", "eng")
        .append_pair("trans:is_direct", "yes")
        .append_pair("is_unapproved", "no")
        .append_pair("trans:is_unapproved", "no")
        .append_pair("sort", "relevance")
        .append_pair("limit", "5");
    let response = http_client().get(url).send().await.ok()?;
    if !response.status().is_success() {
        return None;
    }
    let data: Value = response.json().await.ok()?;
    data.get("data")
        .and_then(Value::as_array)?
        .iter()
        .find_map(|sentence| {
            let russian = sentence.get("text").and_then(Value::as_str)?.trim();
            if russian.chars().count() < 6 || russian.chars().count() > 180 {
                return None;
            }
            let english = sentence
                .get("translations")
                .and_then(Value::as_array)?
                .iter()
                .find(|translation| {
                    translation.get("lang").and_then(Value::as_str) == Some("eng")
                        && translation
                            .get("is_direct")
                            .and_then(Value::as_bool)
                            .unwrap_or(false)
                })?
                .get("text")
                .and_then(Value::as_str)?
                .trim();
            if english.is_empty() {
                return None;
            }
            Some((russian.to_owned(), english.to_owned()))
        })
}

fn direct_openrussian_example(word: &Value) -> Option<(String, String)> {
    word.get("translations")
        .and_then(Value::as_array)?
        .iter()
        .find_map(|translation| {
            let russian = translation.get("exampleRu").and_then(Value::as_str)?.trim();
            let english = translation.get("exampleTl").and_then(Value::as_str)?.trim();
            (!russian.is_empty() && !english.is_empty()).then(|| {
                (openrussian_stress_to_unicode(russian), english.to_owned())
            })
        })
}

fn openrussian_conjugation(word: &Value) -> Option<VerbConjugation> {
    let verb = word.get("verb")?;
    let forms = |name: &str| {
        verb.get(name)
            .and_then(Value::as_array)
            .map(|forms| {
                forms
                    .iter()
                    .filter_map(Value::as_str)
                    .map(openrussian_stress_to_unicode)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default()
    };
    let conjugation = VerbConjugation {
        present: forms("present"),
        future: forms("future"),
        imperatives: forms("imperatives"),
        pasts: forms("pasts"),
    };
    (!conjugation.present.is_empty()
        || !conjugation.future.is_empty()
        || !conjugation.imperatives.is_empty()
        || !conjugation.pasts.is_empty())
        .then_some(conjugation)
}

async fn openrussian_verb_details_for(lookup: &str) -> VerbDetails {
    let fallback = || async { VerbDetails { example: tatoeba_example(lookup).await, ..Default::default() } };
    let mut url = match reqwest::Url::parse("https://en.openrussian.org/ru/") {
        Ok(url) => url,
        Err(_) => return fallback().await,
    };
    if let Ok(mut segments) = url.path_segments_mut() {
        segments.push(lookup);
    } else {
        return fallback().await;
    }
    let response = match http_client().get(url).send().await {
        Ok(response) if response.status().is_success() => response,
        _ => return fallback().await,
    };
    let page = match response.text().await {
        Ok(page) => page,
        Err(_) => return fallback().await,
    };
    let Some(raw_data) = page
        .split_once("<script id=\"__NEXT_DATA__\" type=\"application/json\">")
        .and_then(|(_, tail)| tail.split_once("</script>").map(|(data, _)| data))
    else {
        return fallback().await;
    };
    let Ok(data) = serde_json::from_str::<Value>(raw_data) else {
        return fallback().await;
    };
    let Some(words) = data
        .pointer("/props/pageProps/info/words")
        .and_then(Value::as_array)
    else {
        return fallback().await;
    };
    let Some(word) = words
        .iter()
        .find(|word| word.get("bare").and_then(Value::as_str) == Some(lookup))
        .or_else(|| words.first())
    else {
        return fallback().await;
    };
    let translation = translation_list(word);
    let source_info = word
        .get("translations")
        .and_then(Value::as_array)
        .and_then(|translations| translations.first())
        .and_then(|translation| translation.get("info"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    VerbDetails {
        example: match direct_openrussian_example(word) {
            Some(example) => Some(example),
            None => tatoeba_example(lookup).await,
        },
        conjugation: openrussian_conjugation(word),
        translation,
        case_prompt: case_prompt(source_info),
    }
}

#[tauri::command]
async fn enrich_openrussian(app: AppHandle, term: String) -> Result<Option<Enrichment>, String> {
    let lookup = strip_stress(&term);
    if lookup.is_empty() {
        return Ok(None);
    }
    let mut cached = read_cached_enrichment(&app, &lookup);
    if let Some(entry) = cached.as_mut() {
        let changed = normalize_openrussian_audio_url(&mut entry.audio_url)
            | normalize_openrussian_audio_url(&mut entry.aspect_audio_url);
        if changed {
            cache_enrichment(&app, &lookup, entry);
        }
    }
    if cached
        .as_ref()
        .is_some_and(|entry| {
            !entry.example.is_empty()
                && !entry.example_translation.is_empty()
                && (entry.aspect.is_empty()
                    || (!entry.aspect_example.is_empty()
                        && !entry.aspect_example_translation.is_empty()
                        && entry.aspect_conjugation.is_some()))
                && (!entry.part_of_speech.contains("verb") || entry.conjugation.is_some())
        })
    {
        return Ok(cached);
    }
    let mut url = reqwest::Url::parse("https://en.openrussian.org/ru/")
        .map_err(|_| "Could not prepare the OpenRussian lookup.".to_string())?;
    url.path_segments_mut()
        .map_err(|_| "Could not prepare the OpenRussian lookup.".to_string())?
        .push(&lookup);
    let response = match http_client().get(url).send().await {
        Ok(response) if response.status().is_success() => response,
        _ => return Ok(cached_or_fallback(&app, &lookup, cached.clone()).await),
    };
    let page = match response.text().await {
        Ok(page) => page,
        Err(_) => return Ok(cached_or_fallback(&app, &lookup, cached.clone()).await),
    };
    let marker = "<script id=\"__NEXT_DATA__\" type=\"application/json\">";
    let Some(after_marker) = page.split_once(marker).map(|(_, tail)| tail) else {
        return Ok(cached_or_fallback(&app, &lookup, cached.clone()).await);
    };
    let Some(raw_data) = after_marker.split_once("</script>").map(|(data, _)| data) else {
        return Ok(cached_or_fallback(&app, &lookup, cached.clone()).await);
    };
    let data: Value = match serde_json::from_str(raw_data) {
        Ok(data) => data,
        Err(_) => return Ok(cached_or_fallback(&app, &lookup, cached.clone()).await),
    };
    let Some(words) = data
        .pointer("/props/pageProps/info/words")
        .and_then(Value::as_array)
    else {
        return Ok(cached_or_fallback(&app, &lookup, cached.clone()).await);
    };
    let word = words
        .iter()
        .find(|word| word.get("bare").and_then(Value::as_str) == Some(lookup.as_str()))
        .or_else(|| words.first());
    let Some(word) = word else {
        return Ok(cached_or_fallback(&app, &lookup, cached.clone()).await);
    };
    let accented = word
        .get("accented")
        .and_then(Value::as_str)
        .unwrap_or(&lookup);
    let translation = translation_list(word);
    if translation.is_empty() {
        return Ok(cached_or_fallback(&app, &lookup, cached.clone()).await);
    }
    let primary_translation = word
        .get("translations")
        .and_then(Value::as_array)
        .and_then(|translations| translations.first());
    let (mut example, mut example_translation) = direct_openrussian_example(word).unwrap_or_default();
    if example.is_empty() || example_translation.is_empty() {
        if let Some((fallback_example, fallback_translation)) = tatoeba_example(&lookup).await {
            example = fallback_example;
            example_translation = fallback_translation;
        }
    }
    let word_type = word.get("type").and_then(Value::as_str).unwrap_or_default();
    let conjugation = (word_type == "verb").then(|| openrussian_conjugation(word)).flatten();
    let aspect_type = word
        .pointer("/verb/aspect")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let partner = word.pointer("/verb/aspectPartner");
    let aspect = partner
        .and_then(|partner| partner.get("accented"))
        .and_then(Value::as_str)
        .map(openrussian_stress_to_unicode)
        .unwrap_or_default();
    let partner_lookup = partner
        .and_then(|partner| partner.get("bare").or_else(|| partner.get("accented")))
        .and_then(Value::as_str)
        .map(strip_stress)
        .unwrap_or_default();
    let partner_details = if partner_lookup.is_empty() {
        VerbDetails::default()
    } else {
        openrussian_verb_details_for(&partner_lookup).await
    };
    let primary_wiktionary_case = wiktionary_government(&lookup).await;
    let partner_wiktionary_case = wiktionary_government(&partner_lookup).await;
    let (mut aspect_example, mut aspect_example_translation) = partner_details.example.unwrap_or_default();
    if aspect_example == example {
        aspect_example.clear();
        aspect_example_translation.clear();
    }
    let source_info = primary_translation
        .and_then(|translation| translation.get("info"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    let enrichment = Enrichment {
        term: openrussian_stress_to_unicode(accented),
        translation,
        part_of_speech: part_of_speech(word),
        case_prompt: if word_type == "verb" {
            let from_wiktionary = primary_wiktionary_case;
            if from_wiktionary.is_empty() { case_prompt(source_info) } else { from_wiktionary }
        } else {
            String::new()
        },
        aspect,
        aspect_type: aspect_type.to_owned(),
        aspect_translation: partner_details.translation.clone(),
        aspect_case_prompt: if partner_wiktionary_case.is_empty() { partner_details.case_prompt.clone() } else { partner_wiktionary_case },
        audio_url: pronunciation_url(accented, word.get("id").and_then(Value::as_i64)),
        aspect_audio_url: partner.and_then(|partner| {
            pronunciation_url(
                partner.get("accented").and_then(Value::as_str)?,
                partner.get("id").and_then(Value::as_i64),
            )
        }),
        example,
        example_translation,
        aspect_example,
        aspect_example_translation,
        conjugation,
        aspect_conjugation: partner_details.conjugation,
        confidence: if word_type == "verb" && aspect_type.is_empty() {
            80
        } else {
            96
        },
        status: if word_type == "verb" && aspect_type.is_empty() {
            "needs-review".to_owned()
        } else {
            "ready".to_owned()
        },
    };
    cache_enrichment(&app, &lookup, &enrichment);
    Ok(Some(enrichment))
}

#[tauri::command]
async fn resolve_openrussian_stress(term: String) -> Result<Option<String>, String> {
    let lookup = strip_stress(&term);
    if lookup.is_empty() {
        return Ok(None);
    }
    let mut url = reqwest::Url::parse("https://en.openrussian.org/ru/")
        .map_err(|_| "Could not prepare the OpenRussian lookup.".to_string())?;
    url.path_segments_mut()
        .map_err(|_| "Could not prepare the OpenRussian lookup.".to_string())?
        .push(&lookup);
    let response = http_client()
        .get(url)
        .send()
        .await
        .map_err(|_| "Could not reach OpenRussian to look up stress.".to_string())?;
    if !response.status().is_success() {
        return Ok(None);
    }
    let page = response
        .text()
        .await
        .map_err(|_| "Could not read the OpenRussian entry.".to_string())?;
    // OpenRussian's heading is sometimes plain text even though the embedded
    // dictionary record carries the accented spelling. Prefer that record.
    if let Some(raw_data) = page
        .split_once("<script id=\"__NEXT_DATA__\" type=\"application/json\">")
        .and_then(|(_, tail)| tail.split_once("</script>").map(|(data, _)| data))
    {
        if let Ok(data) = serde_json::from_str::<Value>(raw_data) {
            if let Some(words) = data
                .pointer("/props/pageProps/info/words")
                .and_then(Value::as_array)
            {
                if let Some(accented) = words
                    .iter()
                    .find(|word| word.get("bare").and_then(Value::as_str) == Some(lookup.as_str()))
                    .or_else(|| words.first())
                    .and_then(|word| word.get("accented").and_then(Value::as_str))
                {
                    return Ok(Some(apply_dictionary_stress(&term, accented)));
                }
            }
        }
    }
    let Some(after_h1_tag) = page.split_once("<h1").map(|(_, tail)| tail) else {
        return Ok(None);
    };
    let Some(after_opening_tag) = after_h1_tag.split_once('>').map(|(_, tail)| tail) else {
        return Ok(None);
    };
    let Some(raw_term) = after_opening_tag
        .split_once("</h1>")
        .map(|(value, _)| value)
    else {
        return Ok(None);
    };
    if !raw_term.chars().any(|character| character.is_alphabetic()) {
        return Ok(None);
    }
    Ok(Some(apply_dictionary_stress(&term, &strip_html(raw_term))))
}

fn examples_for_anki(
    example: &str,
    example_translation: &str,
    additional_examples: &[ExtraExample],
) -> (String, String) {
    let mut examples = vec![example.to_owned()];
    let mut translations = vec![example_translation.to_owned()];
    for extra in additional_examples {
        if extra.example.trim().is_empty() && extra.example_translation.trim().is_empty() {
            continue;
        }
        examples.push(extra.example.clone());
        translations.push(extra.example_translation.clone());
    }
    (examples.join("<br><br>"), translations.join("<br><br>"))
}

fn html_escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn conjugation_html(conjugation: Option<&VerbConjugation>) -> String {
    let Some(conjugation) = conjugation else {
        return String::new();
    };
    let form = |forms: &[String], index: usize| {
        html_escape(forms.get(index).map(String::as_str).unwrap_or("—"))
    };
    let persons = ["я", "ты", "он / она / оно", "мы", "вы", "они"];
    let persons = persons
        .iter()
        .enumerate()
        .map(|(index, person)| {
            format!(
                "<tr><th>{}</th><td>{}</td><td>{}</td></tr>",
                person,
                form(&conjugation.present, index),
                form(&conjugation.future, index)
            )
        })
        .collect::<String>();
    let imperatives = ["ты", "вы"]
        .iter()
        .enumerate()
        .map(|(index, person)| {
            format!("<tr><th>{}</th><td>{}</td></tr>", person, form(&conjugation.imperatives, index))
        })
        .collect::<String>();
    let pasts = ["masculine", "feminine", "neuter", "plural"]
        .iter()
        .enumerate()
        .map(|(index, label)| {
            format!("<tr><th>{}</th><td>{}</td></tr>", label, form(&conjugation.pasts, index))
        })
        .collect::<String>();
    format!(
        "<style>.conjugation{{border-top:1px solid #e3e8e1;color:#536158;font-size:12px;margin-top:20px;padding-top:13px;text-align:left}}.conjugation summary{{color:#587265;cursor:pointer;font:11px ui-monospace,monospace;letter-spacing:.06em;text-transform:uppercase}}.conjugation-grid{{display:grid;gap:10px;grid-template-columns:minmax(0,1fr);margin-top:10px}}.conjugation table{{border-collapse:collapse;table-layout:fixed;width:100%}}.conjugation caption{{color:#758078;font:10px ui-monospace,monospace;margin-bottom:4px;text-align:left}}.conjugation th,.conjugation td{{border-top:1px solid #edf0eb;overflow-wrap:anywhere;padding:4px 5px;text-align:left}}.conjugation th{{color:#758078;font-weight:500}}.conjugation table:first-child th:first-child{{width:26%}}</style><details class=conjugation><summary>Conjugation</summary><div class=conjugation-grid><table><caption>Present / future</caption><thead><tr><th></th><th>Present</th><th>Future</th></tr></thead><tbody>{persons}</tbody></table><table><caption>Imperative</caption><tbody>{imperatives}</tbody></table><table><caption>Past</caption><tbody>{pasts}</tbody></table></div></details>"
    )
}

fn anki_note(
    card: &Card,
    deck_name: &str,
    term: &str,
    translation: &str,
    case_prompt: &str,
    aspect_label: &str,
    aspect_class: &str,
    aspect_pair: &str,
    audio: &str,
    image: &str,
    example: &str,
    example_translation: &str,
    conjugation: Option<&VerbConjugation>,
    additional_examples: &[ExtraExample],
    id_suffix: &str,
) -> Value {
    let (examples, example_translations) = examples_for_anki(
        example,
        example_translation,
        additional_examples,
    );
    json!({
        "deckName": deck_name,
        "modelName": MODEL_NAME,
        "fields": {
            "Term": term,
            "Translation": translation,
            "PartOfSpeech": card.part_of_speech,
            "CasePrompt": case_prompt,
            "Aspect": aspect_label,
            "AspectClass": aspect_class,
            "AspectPair": aspect_pair,
            "Example": examples,
            "ExampleTranslation": example_translations,
            "Conjugation": conjugation_html(conjugation),
            "Audio": audio,
            "Image": image,
            "Source": "",
            "CardId": format!("{}{}", card.id, id_suffix)
        },
        "tags": ["card-forge", format!("card-forge::{}{}", card.id, id_suffix)],
        "options": { "allowDuplicate": false }
    })
}

#[tauri::command]
async fn search_commons_images(term: String, continuation: Option<u64>) -> Result<CommonsSearchResults, String> {
    let query = strip_stress(&term);
    if query.is_empty() { return Ok(CommonsSearchResults { images: Vec::new(), continuation: None }); }
    let mut url = reqwest::Url::parse("https://commons.wikimedia.org/w/api.php")
        .map_err(|_| "Could not prepare the Commons image search.".to_string())?;
    url.query_pairs_mut()
        .append_pair("action", "query")
        .append_pair("format", "json")
        .append_pair("generator", "search")
        .append_pair("gsrsearch", &query)
        .append_pair("gsrnamespace", "6")
        .append_pair("gsrlimit", "10")
        .append_pair("prop", "imageinfo")
        .append_pair("iiprop", "url")
        .append_pair("iiurlwidth", "480");
    if let Some(continuation) = continuation {
        url.query_pairs_mut().append_pair("gsroffset", &continuation.to_string());
    }
    let response = Client::new()
        .get(url)
        .header(reqwest::header::USER_AGENT, "Card Forge/0.1 (personal Anki companion)")
        .send()
        .await
        .map_err(|_| "Could not reach Wikimedia Commons.".to_string())?;
    if !response.status().is_success() {
        return Err(format!("Commons image search returned {}.", response.status()));
    }
    let data: Value = response.json().await
        .map_err(|_| "Commons returned an unreadable image result.".to_string())?;
    let images = data.pointer("/query/pages").and_then(Value::as_object)
        .map(|pages| pages.values().filter_map(|page| {
            let title = page.get("title")?.as_str()?.to_owned();
            let image_info = page.get("imageinfo")?.as_array()?.first()?;
            let thumb_url = image_info.get("thumburl").or_else(|| image_info.get("url"))?.as_str()?.to_owned();
            if is_commons_image_url(&thumb_url) { Some(ImageChoice { image_url: thumb_url.clone(), title, thumb_url, attribution: "Wikimedia Commons".to_owned() }) } else { None }
        }).collect()).unwrap_or_default();
    let continuation = data.pointer("/continue/gsroffset").and_then(Value::as_u64);
    Ok(CommonsSearchResults { images, continuation })
}

#[tauri::command]
async fn search_openverse_images(term: String, page: u64) -> Result<CommonsSearchResults, String> {
    let query = strip_stress(&term);
    if query.is_empty() { return Ok(CommonsSearchResults { images: Vec::new(), continuation: None }); }
    let mut url = reqwest::Url::parse("https://api.openverse.org/v1/images/")
        .map_err(|_| "Could not prepare the Openverse image search.".to_string())?;
    url.query_pairs_mut()
        .append_pair("q", &query)
        .append_pair("page_size", "10")
        .append_pair("page", &page.max(1).to_string())
        .append_pair("license", "cc0,by,by-sa");
    let response = Client::new().get(url).header(reqwest::header::USER_AGENT, "Card Forge/0.1 (personal Anki companion)").send().await
        .map_err(|_| "Could not reach Openverse.".to_string())?;
    if !response.status().is_success() { return Err(format!("Openverse image search returned {}.", response.status())); }
    let data: Value = response.json().await.map_err(|_| "Openverse returned an unreadable image result.".to_string())?;
    let images = data.get("results").and_then(Value::as_array).map(|results| results.iter().filter_map(|image| {
        let title = image.get("title").and_then(Value::as_str)?.to_owned();
        let image_url = image.get("url").and_then(Value::as_str)?.to_owned();
        if !is_allowed_image_url(&image_url) { return None; }
        let creator = image.get("creator").and_then(Value::as_str).unwrap_or("Unknown creator");
        let license = image.get("license").and_then(Value::as_str).unwrap_or("open licence");
        let version = image.get("license_version").and_then(Value::as_str).unwrap_or("");
        Some(ImageChoice { title, thumb_url: image_url.clone(), image_url, attribution: format!("{} · CC {} {}", creator, license.to_uppercase(), version).trim().to_owned() })
    }).collect()).unwrap_or_default();
    let current_page = data.get("page").and_then(Value::as_u64).unwrap_or(page.max(1));
    let page_count = data.get("page_count").and_then(Value::as_u64).unwrap_or(current_page);
    Ok(CommonsSearchResults { images, continuation: (current_page < page_count).then_some(current_page + 1) })
}

fn image_extension(url: &str) -> &'static str {
    let lower = url.to_lowercase();
    if lower.contains(".png") { "png" } else if lower.contains(".webp") { "webp" } else { "jpg" }
}

fn image_cache_path(app: &AppHandle, card_id: &str, image_url: &str) -> Result<std::path::PathBuf, String> {
    let safe_id: String = card_id.chars().filter(|character| character.is_ascii_alphanumeric() || *character == '-').collect();
    let directory = app.path().app_cache_dir().map_err(|_| "Could not find Card Forge’s image cache.".to_string())?.join("images");
    std::fs::create_dir_all(&directory).map_err(|_| "Could not create Card Forge’s image cache.".to_string())?;
    Ok(directory.join(format!("card-forge-{}.{}", safe_id, image_extension(image_url))))
}

async fn cache_commons_image(app: &AppHandle, card_id: &str, image_url: &str) -> Result<(Vec<u8>, String), String> {
    if !is_allowed_image_url(image_url) { return Err("Images must use a secure source URL.".to_string()); }
    let path = image_cache_path(app, card_id, image_url)?;
    if path.exists() {
        let bytes = std::fs::read(path).map_err(|_| "Could not read cached image.".to_string())?;
        return Ok((bytes, if image_extension(image_url) == "png" { "image/png" } else if image_extension(image_url) == "webp" { "image/webp" } else { "image/jpeg" }.to_string()));
    }
    let response = Client::new().get(image_url).send().await.map_err(|_| "Could not download the selected image.".to_string())?;
    if !response.status().is_success() { return Err("Commons did not return that image.".to_string()); }
    let content_type = response.headers().get(reqwest::header::CONTENT_TYPE).and_then(|value| value.to_str().ok()).unwrap_or("image/jpeg").split(';').next().unwrap_or("image/jpeg").to_owned();
    let bytes = response.bytes().await.map_err(|_| "Could not read the selected image.".to_string())?.to_vec();
    if bytes.len() > 3_000_000 { return Err("The selected image is too large.".to_string()); }
    std::fs::write(path, &bytes).map_err(|_| "Could not cache the selected image.".to_string())?;
    Ok((bytes, content_type))
}

#[tauri::command]
async fn prefetch_image(app: AppHandle, card_id: String, image_url: String) -> Result<String, String> {
    let (bytes, content_type) = cache_commons_image(&app, &card_id, &image_url).await?;
    Ok(format!("data:{};base64,{}", content_type, STANDARD.encode(bytes)))
}

fn local_audio_extension(url: &str) -> &'static str {
    let lower = url.to_lowercase();
    if lower.ends_with(".wav") { "wav" }
    else if lower.ends_with(".m4a") { "m4a" }
    else if lower.ends_with(".ogg") { "ogg" }
    else if lower.ends_with(".aiff") || lower.ends_with(".aif") { "aiff" }
    else { "mp3" }
}

fn local_audio_cache_path(app: &AppHandle, card_id: &str, media_url: &str) -> Result<std::path::PathBuf, String> {
    let safe_id: String = card_id.chars().filter(|character| character.is_ascii_alphanumeric() || *character == '-').collect();
    let directory = app.path().app_cache_dir().map_err(|_| "Could not find Card Forge’s local audio cache.".to_string())?.join("pronunciation");
    std::fs::create_dir_all(&directory).map_err(|_| "Could not create Card Forge’s local audio cache.".to_string())?;
    Ok(directory.join(format!("card-forge-{}-attachment.{}", safe_id, local_audio_extension(media_url))))
}

#[tauri::command]
async fn cache_local_media(
    app: AppHandle,
    card_id: String,
    media_kind: String,
    filename: String,
    data_url: String,
) -> Result<LocalMedia, String> {
    let (header, encoded) = data_url.split_once(',').ok_or("The selected file could not be read.")?;
    if !header.starts_with("data:") || !header.contains(";base64") { return Err("The selected file is not a supported media file.".to_string()); }
    let content_type = header.trim_start_matches("data:").split(';').next().unwrap_or_default();
    let is_image = media_kind == "image" && content_type.starts_with("image/");
    let is_audio = media_kind == "audio" && content_type.starts_with("audio/");
    if !is_image && !is_audio { return Err("Choose an image or audio file.".to_string()); }
    let bytes = STANDARD.decode(encoded).map_err(|_| "The selected file could not be decoded.")?;
    if bytes.len() > 15_000_000 { return Err("The selected file is too large (15 MB maximum).".to_string()); }
    let extension_source = if filename.is_empty() { content_type } else { filename.as_str() };
    let media_url = format!("local-file://{}", extension_source);
    let path = if is_image { image_cache_path(&app, &card_id, &media_url)? } else { local_audio_cache_path(&app, &card_id, &media_url)? };
    std::fs::write(path, &bytes).map_err(|_| "Could not save the selected file locally.".to_string())?;
    Ok(LocalMedia { media_url, preview_url: format!("data:{};base64,{}", content_type, STANDARD.encode(bytes)) })
}

async fn copy_cached_image_to_anki(app: &AppHandle, card_id: &str, image_url: Option<&str>) -> Result<String, String> {
    let Some(url) = image_url else { return Ok(String::new()); };
    let path = image_cache_path(app, card_id, url)?;
    if !path.exists() { return Err("The selected image has not been cached yet.".to_string()); }
    let filename = path.file_name().and_then(|name| name.to_str()).ok_or("Could not name cached image.")?.to_owned();
    let existing = anki("retrieveMediaFile", json!({ "filename": filename })).await?;
    if existing == Value::Bool(false) {
        let bytes = std::fs::read(path).map_err(|_| "Could not read cached image.".to_string())?;
        anki("storeMediaFile", json!({ "filename": filename, "data": STANDARD.encode(bytes) })).await?;
    }
    Ok(format!("<img src=\"{}\">", filename))
}

fn audio_cache_path(
    app: &AppHandle,
    card_id: &str,
    suffix: &str,
) -> Result<std::path::PathBuf, String> {
    let safe_id: String = card_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || *character == '-')
        .collect();
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|_| "Could not find Card Forge’s local audio cache.".to_string())?
        .join("pronunciation");
    std::fs::create_dir_all(&directory)
        .map_err(|_| "Could not create Card Forge’s local audio cache.".to_string())?;
    Ok(directory.join(format!("card-forge-{}{}.mp3", safe_id, suffix)))
}

fn macos_tts_cache_path(
    app: &AppHandle,
    card_id: &str,
    suffix: &str,
) -> Result<std::path::PathBuf, String> {
    let safe_id: String = card_id
        .chars()
        .filter(|character| character.is_ascii_alphanumeric() || *character == '-')
        .collect();
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|_| "Could not find Card Forge’s local audio cache.".to_string())?
        .join("pronunciation");
    std::fs::create_dir_all(&directory)
        .map_err(|_| "Could not create Card Forge’s local audio cache.".to_string())?;
    Ok(directory.join(format!("card-forge-{}{}-milena.aiff", safe_id, suffix)))
}

async fn prefetch_openrussian_audio(
    app: &AppHandle,
    card_id: &str,
    audio_url: &str,
    suffix: &str,
) -> Result<Vec<u8>, String> {
    if !audio_url.starts_with("https://api.openrussian.org/read/") {
        return Err(
            "Audio must come from the configured OpenRussian pronunciation service.".to_string(),
        );
    }
    let path = audio_cache_path(app, card_id, suffix)?;
    if path.exists() {
        return std::fs::read(path)
            .map_err(|_| "Could not read cached pronunciation audio.".to_string());
    }
    let client = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("Card Forge/0.1 (personal Anki companion)")
        .build()
        .map_err(|_| "Could not prepare the OpenRussian pronunciation request.".to_string())?;
    let initial_response = client
        .get(audio_url)
        .header(reqwest::header::ACCEPT, "audio/mpeg,audio/*;q=0.9,*/*;q=0.8")
        .send()
        .await
        .map_err(|_| "Could not download the OpenRussian pronunciation audio.".to_string())?;
    let response = if initial_response.status().is_redirection() {
        let location = initial_response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .ok_or("OpenRussian did not provide a pronunciation download location.")?;
        client
            .get(location)
            .header(reqwest::header::ACCEPT, "audio/mpeg,audio/*;q=0.9,*/*;q=0.8")
            .send()
            .await
            .map_err(|_| "Could not download the OpenRussian pronunciation file.".to_string())?
    } else {
        initial_response
    };
    if !response.status().is_success() {
        return Err(format!(
            "OpenRussian returned {} while fetching this pronunciation.",
            response.status()
        ));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|_| "Could not read the pronunciation audio.".to_string())?
        .to_vec();
    if bytes.len() > 2_000_000 {
        return Err("The pronunciation audio file is unexpectedly large.".to_string());
    }
    std::fs::write(&path, &bytes)
        .map_err(|_| "Could not cache the pronunciation audio locally.".to_string())?;
    Ok(bytes)
}

#[tauri::command]
async fn prefetch_audio(
    app: AppHandle,
    card_id: String,
    audio_url: String,
    suffix: String,
) -> Result<String, String> {
    let bytes = prefetch_openrussian_audio(&app, &card_id, &audio_url, &suffix).await?;
    Ok(format!("data:audio/mpeg;base64,{}", STANDARD.encode(bytes)))
}

#[tauri::command]
async fn synthesize_macos_audio(
    app: AppHandle,
    card_id: String,
    text: String,
    suffix: String,
) -> Result<String, String> {
    let path = macos_tts_cache_path(&app, &card_id, &suffix)?;
    let path_for_speech = path.clone();
    let text_for_speech = text.trim().to_owned();
    if text_for_speech.is_empty() {
        return Err("There is no text to synthesize.".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        if path_for_speech.exists() {
            return Ok(());
        }
        let output = Command::new("/usr/bin/say")
            .args(["-v", "Milena", "-o"])
            .arg(&path_for_speech)
            .arg(&text_for_speech)
            .output()
            .map_err(|_| "macOS speech could not be started. Install the Russian Milena voice and try again.".to_string())?;
        if output.status.success() {
            Ok(())
        } else {
            Err("macOS could not generate the Russian pronunciation. Install the Russian Milena voice and try again.".to_string())
        }
    })
    .await
    .map_err(|_| "macOS speech did not finish.".to_string())??;
    let bytes = std::fs::read(&path)
        .map_err(|_| "Could not read the generated macOS pronunciation.".to_string())?;
    Ok(format!("data:audio/aiff;base64,{}", STANDARD.encode(bytes)))
}

async fn copy_cached_audio_to_anki(
    app: &AppHandle,
    card_id: &str,
    audio_url: Option<&str>,
    suffix: &str,
) -> Result<String, String> {
    let Some(url) = audio_url else {
        return Ok(String::new());
    };
    let path = if url == "macos-tts://milena" {
        macos_tts_cache_path(app, card_id, suffix)?
    } else if url.starts_with("https://api.openrussian.org/read/") {
        audio_cache_path(app, card_id, suffix)?
    } else if url.starts_with("local-file://") {
        local_audio_cache_path(app, card_id, url)?
    } else {
        return Err(
            "Audio must come from OpenRussian, the local macOS speech voice, or an attached file.".to_string(),
        );
    };
    let filename = path
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Could not name cached pronunciation audio.")?
        .to_owned();
    let existing = anki("retrieveMediaFile", json!({ "filename": filename })).await?;
    if existing != Value::Bool(false) {
        return Ok(format!("[sound:{}]", filename));
    }
    if !path.exists() {
        return Err(
            "Pronunciation has not been cached yet. Generate the batch again before exporting."
                .to_string(),
        );
    }
    let bytes = std::fs::read(path)
        .map_err(|_| "Could not read cached pronunciation audio.".to_string())?;
    anki(
        "storeMediaFile",
        json!({ "filename": filename, "data": STANDARD.encode(bytes) }),
    )
    .await?;
    Ok(format!("[sound:{}]", filename))
}

async fn ensure_card_forge_model() -> Result<(), String> {
    let models = anki("modelNames", json!({})).await?;
    let already_exists = models
        .as_array()
        .map(|names| names.iter().any(|name| name.as_str() == Some(MODEL_NAME)))
        .unwrap_or(false);
    if already_exists {
        let _ = anki(
            "modelFieldAdd",
            json!({ "modelName": MODEL_NAME, "fieldName": "Conjugation" }),
        )
        .await;
        let _ = anki("updateModelStyling", json!({
            "model": {
                "name": MODEL_NAME,
                "css": "body { background: #e8ece6 !important; color: #20352a !important; margin: 0; } .card { box-sizing: border-box; max-width: 640px; min-height: 280px; margin: 32px auto; padding: 40px 34px; border-radius: 16px; background: #fff; box-shadow: 0 8px 28px rgba(36, 48, 42, .13); color: #20352a; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 20px; line-height: 1.45; text-align: center; } .term { font-size: 34px; font-weight: 700; margin: 14px 0 4px; } .own-aspect { font-family: ui-monospace, monospace; font-size: 11px; margin-bottom: 10px; } .own-aspect.imperfective, .partner.perfective { color: #b43c43; } .own-aspect.perfective, .partner.imperfective { color: #2669b5; } .own-aspect.both { color: #79538f; } .meta, .source { color: #718078; font-size: 13px; } .translation { font-size: 25px; font-weight: 600; margin: 16px 0; } .case { color: #62736a; font-size: 14px; margin-bottom: 12px; } .partner { border-top: 1px solid #edf0ed; font-size: 16px; margin: 16px auto 0; padding-top: 13px; width: fit-content; } .partner span { font-weight: 600; } .example { margin-top: 20px; } .example-translation { color: #6e7771; font-size: 16px; margin-top: 6px; } .image { align-items: center; display: flex; height: 200px; justify-content: center; margin: 0 auto 12px; width: 260px; } .image img { border-radius: 10px; height: 200px; object-fit: contain; width: 260px; } #answer { border: 0; border-top: 1px solid #dce3dd; margin-top: 22px; }"
            }
        })).await;
        let _ = anki("updateModelTemplates", json!({
            "model": {
                "name": MODEL_NAME,
                "templates": {
                    "Vocabulary": {
                        "Front": "<main class=card>{{#Image}}<div class=image>{{Image}}</div>{{/Image}}<div class=term>{{Term}}</div>{{#Aspect}}<div class=\"own-aspect {{AspectClass}}\">{{Aspect}} verb</div>{{/Aspect}}{{#Audio}}<div class=audio>{{Audio}}</div>{{/Audio}}<div class=meta>{{PartOfSpeech}}</div></main>",
                        "Back": "<main class=card>{{#Image}}<div class=image>{{Image}}</div>{{/Image}}<div class=term>{{Term}}</div>{{#Aspect}}<div class=\"own-aspect {{AspectClass}}\">{{Aspect}} verb</div>{{/Aspect}}{{#Audio}}<div class=audio>{{Audio}}</div>{{/Audio}}<div class=meta>{{PartOfSpeech}}</div><hr id=answer><div class=translation>{{Translation}}</div>{{#CasePrompt}}<div class=case>{{CasePrompt}}</div>{{/CasePrompt}}{{#AspectPair}}<div class=\"partner {{AspectClass}}\"><span>{{AspectPair}}</span> partner verb</div>{{/AspectPair}}<div class=example>{{Example}}</div><div class=example-translation>{{ExampleTranslation}}</div>{{#Conjugation}}{{Conjugation}}{{/Conjugation}}</main>"
                    }
                }
            }
        })).await;
        return Ok(());
    }

    anki("createModel", json!({
        "modelName": MODEL_NAME,
        "inOrderFields": [
            "Term", "Translation", "PartOfSpeech", "CasePrompt", "Aspect", "AspectClass", "AspectPair",
            "Example", "ExampleTranslation", "Conjugation", "Audio", "Image", "Source", "CardId"
        ],
        "cardTemplates": [{
            "Name": "Vocabulary",
            "Front": "<main class=card>{{#Image}}<div class=image>{{Image}}</div>{{/Image}}<div class=term>{{Term}}</div>{{#Aspect}}<div class=\"own-aspect {{AspectClass}}\">{{Aspect}} verb</div>{{/Aspect}}{{#Audio}}<div class=audio>{{Audio}}</div>{{/Audio}}<div class=meta>{{PartOfSpeech}}</div></main>",
            "Back": "<main class=card>{{#Image}}<div class=image>{{Image}}</div>{{/Image}}<div class=term>{{Term}}</div>{{#Aspect}}<div class=\"own-aspect {{AspectClass}}\">{{Aspect}} verb</div>{{/Aspect}}{{#Audio}}<div class=audio>{{Audio}}</div>{{/Audio}}<div class=meta>{{PartOfSpeech}}</div><hr id=answer><div class=translation>{{Translation}}</div>{{#CasePrompt}}<div class=case>{{CasePrompt}}</div>{{/CasePrompt}}{{#AspectPair}}<div class=\"partner {{AspectClass}}\"><span>{{AspectPair}}</span> partner verb</div>{{/AspectPair}}<div class=example>{{Example}}</div><div class=example-translation>{{ExampleTranslation}}</div>{{#Conjugation}}{{Conjugation}}{{/Conjugation}}</main>"
        }],
        "css": "body { background: #e8ece6 !important; color: #20352a !important; margin: 0; } .card { box-sizing: border-box; max-width: 640px; min-height: 280px; margin: 32px auto; padding: 40px 34px; border-radius: 16px; background: #fff; box-shadow: 0 8px 28px rgba(36, 48, 42, .13); color: #20352a; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; font-size: 20px; line-height: 1.45; text-align: center; } .term { font-size: 34px; font-weight: 700; margin: 14px 0 4px; } .own-aspect { font-family: ui-monospace, monospace; font-size: 11px; margin-bottom: 10px; } .own-aspect.imperfective, .partner.perfective { color: #b43c43; } .own-aspect.perfective, .partner.imperfective { color: #2669b5; } .own-aspect.both { color: #79538f; } .meta, .source { color: #718078; font-size: 13px; } .translation { font-size: 25px; font-weight: 600; margin: 16px 0; } .case { color: #62736a; font-size: 14px; margin-bottom: 12px; } .partner { border-top: 1px solid #edf0ed; font-size: 16px; margin: 16px auto 0; padding-top: 13px; width: fit-content; } .partner span { font-weight: 600; } .example { margin-top: 20px; } .example-translation { color: #6e7771; font-size: 16px; margin-top: 6px; } .image { align-items: center; display: flex; height: 200px; justify-content: center; margin: 0 auto 12px; width: 260px; } .image img { border-radius: 10px; height: 200px; object-fit: contain; width: 260px; } #answer { border: 0; border-top: 1px solid #dce3dd; margin-top: 22px; }"
    })).await?;
    Ok(())
}

#[tauri::command]
async fn send_to_anki(
    app: AppHandle,
    cards: Vec<Card>,
    deck_name: String,
) -> Result<usize, String> {
    ensure_card_forge_model().await?;
    let mut notes: Vec<Value> = Vec::new();
    for card in &cards {
        let image = copy_cached_image_to_anki(&app, &card.id, card.image_url.as_deref()).await?;
        let is_verb_pair = card.part_of_speech.to_lowercase().contains("verb")
            && !card.aspect.trim().is_empty()
            && card.aspect != "—";
        let primary_selected = card.primary_approved.unwrap_or(card.approved);
        let partner_selected = card.aspect_approved.unwrap_or(card.approved);
        if is_verb_pair {
            let partner_type = if card.aspect_type == "imperfective" {
                "perfective"
            } else {
                "imperfective"
            };
            if primary_selected {
                let primary_audio = copy_cached_audio_to_anki(&app, &card.id, card.audio_url.as_deref(), "-primary").await?;
                notes.push(anki_note(card, &deck_name, &card.term, &card.translation, &card.case_prompt, &card.aspect_type, &card.aspect_type, &card.aspect, &primary_audio, &image, &card.example, &card.example_translation, card.conjugation.as_ref(), &card.additional_examples, "::primary"));
            }
            if partner_selected {
                let partner_audio = copy_cached_audio_to_anki(&app, &card.id, card.aspect_audio_url.as_deref(), "-partner").await?;
                let partner_translation = if card.aspect_translation.trim().is_empty() { &card.translation } else { &card.aspect_translation };
                notes.push(anki_note(card, &deck_name, &card.aspect, partner_translation, &card.aspect_case_prompt, partner_type, partner_type, &card.term, &partner_audio, &image, &card.aspect_example, &card.aspect_example_translation, card.aspect_conjugation.as_ref(), &card.aspect_additional_examples, "::partner"));
            }
        } else if primary_selected {
            // Frontend caching consistently treats every main-word recording as
            // the primary pronunciation. Reuse that filename for single-form
            // cards as well, instead of looking for a second, empty-suffix file.
            let audio = copy_cached_audio_to_anki(
                &app,
                &card.id,
                card.audio_url.as_deref(),
                "-primary",
            )
            .await?;
            let (aspect_label, aspect_class) = if card.aspect_type == "both" {
                ("imperfective & perfective", "both")
            } else {
                ("", "")
            };
            notes.push(anki_note(
                card,
                &deck_name,
                &card.term,
                &card.translation,
                &card.case_prompt,
                aspect_label,
                aspect_class,
                "",
                &audio,
                &image,
                &card.example,
                &card.example_translation,
                card.conjugation.as_ref(),
                &card.additional_examples,
                "",
            ));
        }
    }
    let result = anki("addNotes", json!({ "notes": notes })).await?;
    let added = result
        .as_array()
        .map(|ids| ids.iter().filter(|id| !id.is_null()).count())
        .unwrap_or_default();
    Ok(added)
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            lemmatize_russian_terms,
            analyze_russian_phrases,
            enrich_openrussian,
            prefetch_audio,
            synthesize_macos_audio,
            search_commons_images,
            search_openverse_images,
            prefetch_image,
            cache_local_media,
            export_draft,
            reveal_draft_file,
            resolve_openrussian_stress,
            send_to_anki
        ])
        .run(tauri::generate_context!())
        .expect("error while running Card Forge");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn analyzes_and_corrects_a_collocation() {
        let result = analyze_russian_phrases(vec!["медицинские приспособление".to_string()]).unwrap();
        assert_eq!(result[0].suggested.as_deref(), Some("медицинское приспособление"));
        assert_eq!(result[0].words[1].lemma, "приспособление");
    }

    #[test]
    fn normalizes_an_inflected_adjective_noun_phrase() {
        let result = analyze_russian_phrases(vec!["процентную ставку".to_string()]).unwrap();
        assert_eq!(result[0].suggested.as_deref(), Some("процентная ставка"));
    }

    #[test]
    fn prefers_a_direct_openrussian_example() {
        let word = json!({
            "translations": [
                { "exampleRu": "", "exampleTl": "" },
                { "exampleRu": "Он подорва́л мост.", "exampleTl": "He blew up the bridge." }
            ]
        });
        assert_eq!(
            direct_openrussian_example(&word),
            Some((
                "Он подорва́л мост.".to_string(),
                "He blew up the bridge.".to_string()
            ))
        );
    }

    #[test]
    fn reads_openrussian_verb_conjugation_with_stress() {
        let word = json!({
            "verb": {
                "present": ["-", "-", "-", "-", "-", "-"],
                "future": ["пога'шу", "пога'сишь", "пога'сят"],
                "imperatives": ["погаси'", "погаси'те"],
                "pasts": ["погаси'л", "погаси'ла", "погаси'ло", "погаси'ли"]
            }
        });
        let conjugation = openrussian_conjugation(&word).expect("verb forms");
        assert_eq!(conjugation.future[0], "пога́шу");
        assert_eq!(conjugation.imperatives[1], "погаси́те");
        assert_eq!(conjugation.pasts[3], "погаси́ли");
    }

    #[test]
    fn reads_compact_openrussian_case_notation() {
        assert_eq!(case_prompt("+ dat."), "кому? чему? · dative");
        assert_eq!(case_prompt("+ acc."), "кого? что? · accusative");
        assert_eq!(
            case_prompt("with the instrumental case"),
            "кем? чем? · instrumental"
        );
    }

    #[test]
    fn reads_wiktionary_government_per_entry() {
        let source = "== {{-ru-}} ==\n# {{помета|чему.}}; причинять ущерб\n";
        assert_eq!(wiktionary_case_prompt(source), "кому? чему? · dative");
        let source = "== {{-ru-}} ==\n{{упр|на|кого (что)|против|кого (чего)}}";
        assert_eq!(
            wiktionary_case_prompt(source),
            "кого? чего? · genitive; кого? что? · accusative"
        );
        assert_eq!(
            wiktionary_case_prompt("= {{-ru-}} =\n\n=== Морфология ===\n{{гл ru 1a\n|НП=1\n}}"),
            "— · intransitive"
        );
    }

    #[test]
    fn keeps_the_entered_form_when_transferring_dictionary_stress() {
        assert_eq!(
            apply_dictionary_stress("медицинское", "медици́нский"),
            "медици́нское"
        );
        assert_eq!(
            apply_dictionary_stress("приспособление", "приспособле́ние"),
            "приспособле́ние"
        );
    }
}
