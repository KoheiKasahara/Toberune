//! Template placeholder extraction and expansion for dynamic links and snippets.

use std::collections::HashSet;

/// Extract unique placeholder names (e.g. `{1}`, `{query}`) in order of appearance.
/// Doubled braces `{{` and `}}` are treated as literal braces.
pub fn extract_placeholders(template: &str) -> Vec<String> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    let bytes = template.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'{' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'{' {
                i += 2;
                continue;
            }
            if let Some(rel_end) = template[i + 1..].find('}') {
                let raw = &template[i + 1..i + 1 + rel_end];
                if is_valid_placeholder(raw) && seen.insert(raw.to_owned()) {
                    result.push(raw.to_owned());
                }
                i = i + 1 + rel_end + 1;
                continue;
            }
        } else if bytes[i] == b'}' && i + 1 < bytes.len() && bytes[i + 1] == b'}' {
            i += 2;
            continue;
        }
        i += 1;
    }
    result
}

pub fn has_placeholders(template: &str) -> bool {
    !extract_placeholders(template).is_empty()
}

fn is_valid_placeholder(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 32
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Percent-encode a value for safe insertion into HTTP(S) URLs.
pub fn encode_uri_component(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for byte in value.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(*byte as char);
        } else {
            out.push('%');
            const HEX: &[u8; 16] = b"0123456789ABCDEF";
            out.push(HEX[(byte >> 4) as usize] as char);
            out.push(HEX[(byte & 0x0F) as usize] as char);
        }
    }
    out
}

/// Expand placeholders in `template` using `values`.
/// If there is only a single unique placeholder, all values are joined with a space.
pub fn expand_template(template: &str, values: &[String], encode_url: bool) -> String {
    let placeholders = extract_placeholders(template);
    if placeholders.is_empty() {
        return template.replace("{{", "{").replace("}}", "}");
    }
    let single_joined = if placeholders.len() == 1 {
        Some(values.join(" "))
    } else {
        None
    };

    let mut out = String::with_capacity(template.len() + 32);
    let bytes = template.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'{' {
            if i + 1 < bytes.len() && bytes[i + 1] == b'{' {
                out.push('{');
                i += 2;
                continue;
            }
            if let Some(rel_end) = template[i + 1..].find('}') {
                let raw = &template[i + 1..i + 1 + rel_end];
                if let Some(pos) = placeholders.iter().position(|p| p == raw) {
                    let val = if let Some(ref joined) = single_joined {
                        joined.as_str()
                    } else {
                        values.get(pos).map(String::as_str).unwrap_or("")
                    };
                    if encode_url {
                        out.push_str(&encode_uri_component(val));
                    } else {
                        out.push_str(val);
                    }
                    i = i + 1 + rel_end + 1;
                    continue;
                }
            }
        } else if bytes[i] == b'}' && i + 1 < bytes.len() && bytes[i + 1] == b'}' {
            out.push('}');
            i += 2;
            continue;
        }
        let ch = template[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_and_expands_url_templates() {
        let tpl = "https://github.com/org/repo/issues/{id}";
        assert_eq!(extract_placeholders(tpl), vec!["id"]);
        assert_eq!(
            expand_template(tpl, &["123".into()], true),
            "https://github.com/org/repo/issues/123"
        );
        let search = "https://translate.google.com/?text={q}";
        assert_eq!(
            expand_template(search, &["こんにちは".into(), "世界".into()], true),
            "https://translate.google.com/?text=%E3%81%93%E3%82%93%E3%81%AB%E3%81%A1%E3%81%AF%20%E4%B8%96%E7%95%8C"
        );
    }

    #[test]
    fn handles_multiple_placeholders_and_escaped_braces() {
        let tpl = "git commit -m \"[{1}] {msg}\" {{keep}}";
        assert_eq!(extract_placeholders(tpl), vec!["1", "msg"]);
        assert_eq!(
            expand_template(tpl, &["FIX".into(), "typo".into()], false),
            "git commit -m \"[FIX] typo\" {keep}"
        );
    }
}
