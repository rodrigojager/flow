//! Windows notifications through WinRT toasts under the app's own identity (AUMID). Action buttons carry
//! `action=<id>&tag=<tag>`; a click on the toast body carries `action=open-panel&tag=<tag>`.

use windows::core::{Interface, HSTRING};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{ToastActivatedEventArgs, ToastNotification, ToastNotificationManager};

pub struct Toast<'a> {
    pub title: &'a str,
    pub body: &'a str,
    pub image: Option<&'a str>,
    pub actions: &'a [(String, String)],
    pub tag: &'a str,
}

pub fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&apos;")
}

/// Arguments of a toast activation: `action=<id>&tag=<tag>`, values percent-encoded.
pub fn activation_arguments(action: &str, tag: &str) -> String {
    format!("action={}&tag={}", encode(action), encode(tag))
}

fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':') { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

fn decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// `(action, tag)` of activation arguments.
pub fn parse_arguments(arguments: &str) -> (String, String) {
    let mut action = String::new();
    let mut tag = String::new();
    for pair in arguments.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            match k {
                "action" => action = decode(v),
                "tag" => tag = decode(v),
                _ => {}
            }
        }
    }
    (action, tag)
}

/// The toast XML; `with_actions` false drops the buttons (portable apps).
pub fn toast_xml(toast: &Toast, with_actions: bool) -> String {
    let mut actions = String::new();
    if with_actions {
        for (id, label) in toast.actions {
            actions.push_str(&format!(
                r#"<action content="{}" arguments="{}" activationType="foreground"/>"#,
                xml_escape(label),
                xml_escape(&activation_arguments(id, toast.tag))
            ));
        }
    }
    let image = toast
        .image
        .filter(|p| !p.is_empty())
        .map(|p| format!(r#"<image placement="hero" src="{}"/>"#, xml_escape(&format!("file:///{}", p.replace('\\', "/")))))
        .unwrap_or_default();
    format!(
        r#"<toast launch="{}"><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text>{image}</binding></visual><actions>{actions}</actions></toast>"#,
        xml_escape(&activation_arguments("open-panel", toast.tag)),
        xml_escape(toast.title),
        xml_escape(toast.body),
    )
}

/// Shows the toast; `on_activate` receives the activation arguments when a person clicks it.
pub fn show(aumid: &str, xml: &str, tag: &str, on_activate: impl Fn(String) + Send + 'static) -> windows::core::Result<ToastNotification> {
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(xml))?;
    let toast = ToastNotification::CreateToastNotification(&doc)?;
    let short_tag: String = tag.chars().rev().take(60).collect::<Vec<_>>().into_iter().rev().collect();
    toast.SetTag(&HSTRING::from(short_tag))?;
    toast.Activated(&TypedEventHandler::<ToastNotification, windows::core::IInspectable>::new(move |_sender, args| {
        let arguments = args
            .as_ref()
            .and_then(|a| a.cast::<ToastActivatedEventArgs>().ok())
            .and_then(|a| a.Arguments().ok())
            .map(|h| h.to_string())
            .unwrap_or_default();
        on_activate(arguments);
        Ok(())
    }))?;
    let notifier = ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(aumid))?;
    notifier.Show(&toast)?;
    Ok(toast)
}

/// Makes toasts of this process appear under the app's identity.
pub fn set_process_identity(aumid: &str) {
    let _ = unsafe { windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(aumid)) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xml_has_escaped_text_and_actions_only_when_asked() {
        let actions = vec![("open-dialog".to_string(), "Open <now>".to_string())];
        let toast = Toast { title: "A & B", body: "x\"y", image: None, actions: &actions, tag: "run 1:node" };
        let with = toast_xml(&toast, true);
        assert!(with.contains("A &amp; B"));
        assert!(with.contains(r#"content="Open &lt;now&gt;""#));
        assert!(with.contains("action=open-dialog&amp;tag=run%201:node"));
        let without = toast_xml(&toast, false);
        assert!(!without.contains("<action "));
        assert!(without.contains("action=open-panel"));
    }

    #[test]
    fn arguments_round_trip() {
        let args = activation_arguments("open-dialog", "run-1:node a&b");
        assert_eq!(parse_arguments(&args), ("open-dialog".to_string(), "run-1:node a&b".to_string()));
    }
}
