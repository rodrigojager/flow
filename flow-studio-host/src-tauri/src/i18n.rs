//! The host's message catalogs (`locales/en.json`, `locales/pt-BR.json`): English source, pt-BR translation,
//! `{name}` placeholders, English fallback.

use std::sync::OnceLock;

use serde_json::{Map, Value};

const EN: &str = include_str!("../../locales/en.json");
const PT_BR: &str = include_str!("../../locales/pt-BR.json");

struct Catalogs {
    locale: &'static str,
    en: Map<String, Value>,
    active: Map<String, Value>,
}

static CATALOGS: OnceLock<Catalogs> = OnceLock::new();

fn parse(text: &str) -> Map<String, Value> {
    serde_json::from_str::<Value>(text).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

fn catalogs() -> &'static Catalogs {
    CATALOGS.get_or_init(|| {
        let locale = detect_locale();
        let en = parse(EN);
        let active = if locale == "pt-BR" { parse(PT_BR) } else { en.clone() };
        Catalogs { locale, en, active }
    })
}

fn is_portuguese(tag: &str) -> bool {
    tag.trim().to_lowercase().replace('_', "-").starts_with("pt")
}

/// `FLOW_LOCALE`, then `LC_ALL` and `LANG`, then the Windows user locale.
fn detect_locale() -> &'static str {
    for name in ["FLOW_LOCALE", "LC_ALL", "LANG"] {
        if let Ok(value) = std::env::var(name) {
            if !value.trim().is_empty() {
                return if is_portuguese(&value) { "pt-BR" } else { "en" };
            }
        }
    }
    let mut buf = [0u16; 85];
    let len = unsafe { windows::Win32::Globalization::GetUserDefaultLocaleName(&mut buf) };
    if len > 1 && is_portuguese(&String::from_utf16_lossy(&buf[..(len as usize - 1)])) {
        return "pt-BR";
    }
    "en"
}

pub fn locale() -> &'static str {
    catalogs().locale
}

/// The message of `key` with `{name}` placeholders filled.
pub fn t(key: &str, params: &[(&str, &str)]) -> String {
    let c = catalogs();
    let template = c.active.get(key).or_else(|| c.en.get(key)).and_then(|v| v.as_str()).unwrap_or(key);
    let mut text = template.to_string();
    for (name, value) in params {
        text = text.replace(&format!("{{{name}}}"), value);
    }
    text
}

/// The active catalog for a web page of the host (English keys filled where the locale lacks one).
pub fn catalog() -> Value {
    let c = catalogs();
    let mut merged = c.en.clone();
    for (k, v) in &c.active {
        merged.insert(k.clone(), v.clone());
    }
    Value::Object(merged)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogs_have_the_same_keys() {
        let en = parse(EN);
        let pt = parse(PT_BR);
        assert!(!en.is_empty());
        let missing_pt: Vec<_> = en.keys().filter(|k| !pt.contains_key(*k)).collect();
        let missing_en: Vec<_> = pt.keys().filter(|k| !en.contains_key(*k)).collect();
        assert!(missing_pt.is_empty(), "missing in pt-BR: {missing_pt:?}");
        assert!(missing_en.is_empty(), "missing in en: {missing_en:?}");
    }

    #[test]
    fn placeholders_are_filled() {
        assert_eq!(t("contextMenu.label", &[("app", "News")]).contains("News"), true);
    }
}
