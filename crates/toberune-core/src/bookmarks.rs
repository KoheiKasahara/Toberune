//! Netscape bookmark files, as exported by Chrome, Edge and Firefox.
//!
//! The reader is a small tolerant tokenizer, not an HTML engine: it follows
//! `<DL>` nesting, `<H3>` folders, `<A HREF>` links and `<DD>` descriptions.
//! Only HTTP(S) links are planned. Other schemes (javascript:, data:, file:,
//! place: and so on) are counted as skipped. Nothing is fetched or executed.

use crate::transfer::{ImportPlan, PlannedFolder, PlannedItem, MAX_FOLDER_DEPTH, MAX_IMPORT_BYTES, MAX_IMPORT_FOLDERS, MAX_IMPORT_ITEMS};
use crate::{ItemInput, ItemKind, ValidationError};
use std::borrow::Cow;

const DOCTYPE: &str = "<!doctype netscape-bookmark-file-1>";
/// Names, tags and keywords longer than this are shortened.
const MAX_LABEL_CHARS: usize = 1024;
const MAX_MEMO_CHARS: usize = 10_000;
/// The Windows Shell's limit for a launch target, in UTF-16 units.
const MAX_URL_UNITS: usize = 32_767;
/// `<DL>` frames without a heading still nest; bound them as well.
const MAX_LIST_NESTING: usize = MAX_FOLDER_DEPTH * 2;

const UNNAMED_FOLDER: &str = "名前のないフォルダー";

fn invalid(message: &'static str) -> ValidationError {
    ValidationError(message)
}

/// Read a whole export. The input is rejected, and nothing is planned, when it
/// is too large, is not UTF-8, is not a Netscape bookmark file or exceeds the
/// folder, link or depth limits.
pub fn parse_bookmarks(bytes: &[u8]) -> Result<ImportPlan, ValidationError> {
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err(invalid("ファイルが大きすぎます（上限 32 MiB）。"));
    }
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    let text = std::str::from_utf8(bytes).map_err(|_| invalid("UTF-8 のテキストとして読み取れません。"))?;
    if text.contains('\0') {
        return Err(invalid("ファイルに NUL 文字が含まれています。"));
    }
    let start = text.trim_start();
    if !start.get(..DOCTYPE.len()).is_some_and(|head| head.eq_ignore_ascii_case(DOCTYPE)) {
        return Err(invalid("ブラウザーのブックマーク HTML（Netscape 形式）ではありません。"));
    }
    let mut reader = Reader::default();
    let tokens = Tokens { rest: &start[DOCTYPE.len()..] };
    for token in tokens {
        reader.accept(token?)?;
    }
    reader.finish()?;
    Ok(reader.plan)
}

#[derive(Debug, PartialEq, Eq)]
enum Token<'a> {
    Text(&'a str),
    Start(String, &'a str),
    End(String),
}

struct Tokens<'a> {
    rest: &'a str,
}

fn tag_name(text: &str) -> (String, &str) {
    let end = text.find(|c: char| !c.is_ascii_alphanumeric()).unwrap_or(text.len());
    (text[..end].to_ascii_lowercase(), &text[end..])
}

/// The index of the `>` that closes a tag, ignoring any inside a quoted value.
/// As in HTML, a quote opens a value only directly after `=`.
fn tag_end(text: &str) -> Option<usize> {
    let mut quote = None;
    let mut previous = 0u8;
    for (index, byte) in text.bytes().enumerate() {
        match quote {
            Some(open) => if byte == open {
                quote = None;
                previous = byte;
            },
            None => match byte {
                b'>' => return Some(index),
                b'"' | b'\'' if previous == b'=' => quote = Some(byte),
                _ if byte.is_ascii_whitespace() => {}
                _ => previous = byte,
            },
        }
    }
    None
}

impl<'a> Iterator for Tokens<'a> {
    type Item = Result<Token<'a>, ValidationError>;

    fn next(&mut self) -> Option<Self::Item> {
        loop {
            if self.rest.is_empty() {
                return None;
            }
            let Some(open) = self.rest.find('<') else {
                let text = std::mem::take(&mut self.rest);
                return Some(Ok(Token::Text(text)));
            };
            if open > 0 {
                let (text, rest) = self.rest.split_at(open);
                self.rest = rest;
                return Some(Ok(Token::Text(text)));
            }
            let markup = self.rest;
            if let Some(comment) = markup.strip_prefix("<!--") {
                // An unterminated comment hides the rest of the file, as in a browser.
                self.rest = comment.find("-->").map_or("", |end| &comment[end + 3..]);
                continue;
            }
            let second = markup[1..].chars().next();
            let closing = second == Some('/');
            let declaration = matches!(second, Some('!' | '?'));
            let name_start = if closing { 2 } else { 1 };
            let starts_name = markup[name_start..].chars().next().is_some_and(|c| c.is_ascii_alphabetic());
            if !declaration && !starts_name {
                // A literal '<' in text, as some exporters leave it unescaped.
                let (text, rest) = markup.split_at(1);
                self.rest = rest;
                return Some(Ok(Token::Text(text)));
            }
            let Some(end) = tag_end(markup) else {
                self.rest = "";
                return Some(Err(invalid("HTML のタグが閉じられていません。")));
            };
            self.rest = &markup[end + 1..];
            if declaration {
                continue;
            }
            let (name, attributes) = tag_name(&markup[name_start..end]);
            return Some(Ok(if closing { Token::End(name) } else { Token::Start(name, attributes) }));
        }
    }
}

/// The decoded value of one attribute, matched without regard to case.
fn attribute(attributes: &str, wanted: &str) -> Option<String> {
    let mut rest = attributes;
    loop {
        rest = rest.trim_start_matches(|c: char| c.is_ascii_whitespace() || c == '/');
        if rest.is_empty() {
            return None;
        }
        let name_end = rest.find(|c: char| c.is_ascii_whitespace() || c == '=' || c == '/').unwrap_or(rest.len());
        let name = &rest[..name_end];
        rest = rest[name_end..].trim_start_matches(|c: char| c.is_ascii_whitespace());
        let mut value = "";
        if let Some(after) = rest.strip_prefix('=') {
            let after = after.trim_start_matches(|c: char| c.is_ascii_whitespace());
            match after.chars().next() {
                Some(quote @ ('"' | '\'')) => {
                    let body = &after[1..];
                    let close = body.find(quote).unwrap_or(body.len());
                    value = &body[..close];
                    rest = body.get(close + 1..).unwrap_or("");
                }
                _ => {
                    let close = after.find(|c: char| c.is_ascii_whitespace()).unwrap_or(after.len());
                    value = &after[..close];
                    rest = &after[close..];
                }
            }
        }
        if name.eq_ignore_ascii_case(wanted) {
            return Some(decode_entities(value).into_owned());
        }
    }
}

fn named_entity(name: &str) -> Option<char> {
    Some(match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => '\u{a0}',
        _ => return None,
    })
}

/// HTML character references used by bookmark exporters. Unknown names stay literal.
pub(crate) fn decode_entities(text: &str) -> Cow<'_, str> {
    if !text.contains('&') {
        return Cow::Borrowed(text);
    }
    let mut decoded = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(amp) = rest.find('&') {
        decoded.push_str(&rest[..amp]);
        rest = &rest[amp..];
        let reference = rest[1..].find(';').filter(|&end| end <= 10).and_then(|end| {
            let name = &rest[1..end + 1];
            let letter = if let Some(number) = name.strip_prefix('#') {
                let value = match number.strip_prefix(['x', 'X']) {
                    Some(hex) => u32::from_str_radix(hex, 16).ok(),
                    None => number.parse::<u32>().ok(),
                }?;
                Some(char::from_u32(value).filter(|&c| c != '\0').unwrap_or('\u{fffd}'))
            } else {
                named_entity(name)
            }?;
            Some((letter, end + 2))
        });
        match reference {
            Some((letter, length)) => {
                decoded.push(letter);
                rest = &rest[length..];
            }
            None => {
                decoded.push('&');
                rest = &rest[1..];
            }
        }
    }
    decoded.push_str(rest);
    Cow::Owned(decoded)
}

/// Single-line text: controls and runs of white space become one space.
fn label(text: &str) -> String {
    let decoded = decode_entities(text);
    let mut words = String::with_capacity(decoded.len());
    for word in decoded.split(|c: char| c.is_whitespace() || c.is_control()).filter(|w| !w.is_empty()) {
        if !words.is_empty() {
            words.push(' ');
        }
        words.push_str(word);
    }
    match words.char_indices().nth(MAX_LABEL_CHARS) {
        Some((cut, _)) => words[..cut].trim_end().to_owned(),
        None => words,
    }
}

fn memo(text: &str) -> String {
    let decoded = decode_entities(text);
    let lines: Vec<String> = decoded.lines().map(|line| line.chars().filter(|c| !c.is_control()).collect::<String>())
        .map(|line| line.trim().to_owned()).collect();
    let joined = lines.join("\n");
    let trimmed = joined.trim();
    match trimmed.char_indices().nth(MAX_MEMO_CHARS) {
        Some((cut, _)) => trimmed[..cut].to_owned(),
        None => trimmed.to_owned(),
    }
}

/// An HTTP(S) address with a host, in the form stored for a Web item. The
/// text is already decoded: an attribute value has had its references replaced.
pub fn web_url(text: &str) -> Option<String> {
    let url = text.trim().to_owned();
    if url.is_empty() || url.encode_utf16().nth(MAX_URL_UNITS).is_some()
        || url.chars().any(|c| c.is_control() || c.is_whitespace()) || url.contains('\\') {
        return None;
    }
    let (scheme, rest) = url.split_once("://")?;
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return None;
    }
    let authority = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
    let host = authority.rsplit('@').next().unwrap_or_default();
    let host = if host.starts_with('[') { host } else { host.split(':').next().unwrap_or_default() };
    (!host.is_empty()).then_some(url)
}

enum Capture {
    Folder(String),
    Link { href: Option<String>, tags: Option<String>, keyword: Option<String>, text: String },
}

#[derive(Default)]
struct Reader {
    plan: ImportPlan,
    /// One frame per open `<DL>`: the folder it lists, or None for a list without a heading.
    lists: Vec<Option<usize>>,
    /// A folder heading waiting for its `<DL>`.
    heading: Option<usize>,
    capture: Option<Capture>,
    /// The link a following `<DD>` describes.
    last_link: Option<usize>,
    description: Option<String>,
}

impl Reader {
    fn folder(&self) -> Option<usize> {
        self.lists.iter().rev().find_map(|frame| *frame)
    }

    fn depth(&self) -> usize {
        self.lists.iter().filter(|frame| frame.is_some()).count()
    }

    fn accept(&mut self, token: Token<'_>) -> Result<(), ValidationError> {
        match token {
            Token::Text(text) => {
                match &mut self.capture {
                    Some(Capture::Folder(name)) => name.push_str(text),
                    Some(Capture::Link { text: name, .. }) => name.push_str(text),
                    None => if let Some(description) = &mut self.description { description.push_str(text) },
                }
            }
            Token::Start(name, attributes) => match name.as_str() {
                "dt" => {
                    self.close_entry()?;
                    self.heading = None;
                    self.last_link = None;
                }
                "h3" => {
                    self.close_entry()?;
                    self.heading = None;
                    self.capture = Some(Capture::Folder(String::new()));
                }
                "a" => {
                    self.close_entry()?;
                    self.heading = None;
                    self.capture = Some(Capture::Link {
                        href: attribute(attributes, "href"),
                        tags: attribute(attributes, "tags"),
                        keyword: attribute(attributes, "shortcuturl"),
                        text: String::new(),
                    });
                }
                "dd" => {
                    self.close_entry()?;
                    if self.last_link.is_some() {
                        self.description = Some(String::new());
                    }
                }
                "dl" => {
                    self.close_entry()?;
                    if self.lists.len() >= MAX_LIST_NESTING {
                        return Err(invalid("フォルダーの階層が深すぎます（上限 32 階層）。"));
                    }
                    self.lists.push(self.heading.take());
                }
                _ => {}
            },
            Token::End(name) => match name.as_str() {
                "h3" | "a" => self.close_capture()?,
                "dl" => {
                    self.close_entry()?;
                    self.heading = None;
                    self.lists.pop();
                }
                _ => {}
            },
        }
        Ok(())
    }

    /// End any open heading, link or description before the next structure.
    fn close_entry(&mut self) -> Result<(), ValidationError> {
        self.close_capture()?;
        if let (Some(text), Some(index)) = (self.description.take(), self.last_link) {
            let memo = memo(&text);
            if !memo.is_empty() {
                self.plan.items[index].input.memo = memo;
            }
        }
        Ok(())
    }

    fn close_capture(&mut self) -> Result<(), ValidationError> {
        match self.capture.take() {
            None => {}
            Some(Capture::Folder(text)) => {
                if self.plan.folders.len() >= MAX_IMPORT_FOLDERS {
                    return Err(invalid("フォルダーが多すぎます（上限 10,000）。"));
                }
                if self.depth() >= MAX_FOLDER_DEPTH {
                    return Err(invalid("フォルダーの階層が深すぎます（上限 32 階層）。"));
                }
                let name = label(&text);
                self.plan.folders.push(PlannedFolder {
                    parent: self.folder(),
                    name: if name.is_empty() { UNNAMED_FOLDER.into() } else { name },
                });
                self.heading = Some(self.plan.folders.len() - 1);
            }
            Some(Capture::Link { href, tags, keyword, text }) => {
                let Some(target) = href.as_deref().and_then(web_url) else {
                    self.plan.skipped += 1;
                    self.last_link = None;
                    return Ok(());
                };
                if self.plan.items.len() >= MAX_IMPORT_ITEMS {
                    return Err(invalid("リンクが多すぎます（上限 100,000）。"));
                }
                let name = label(&text);
                let tags = tags.map(|tags| tags.split(',').map(label).filter(|tag| !tag.is_empty()).collect())
                    .unwrap_or_default();
                let aliases = keyword.map(|keyword| label(&keyword)).filter(|k| !k.is_empty()).into_iter().collect();
                let input = ItemInput {
                    name: if name.is_empty() { target.chars().take(MAX_LABEL_CHARS).collect() } else { name },
                    target,
                    kind: ItemKind::Web,
                    folder_id: None,
                    memo: String::new(),
                    tags,
                    aliases,
                    favorite: false,
                    pinned: false,
                    args: Vec::new(),
                };
                match input.cleaned() {
                    Ok(input) => {
                        self.plan.items.push(PlannedItem { folder: self.folder(), input });
                        self.last_link = Some(self.plan.items.len() - 1);
                    }
                    Err(_) => {
                        self.plan.skipped += 1;
                        self.last_link = None;
                    }
                }
            }
        }
        Ok(())
    }

    fn finish(&mut self) -> Result<(), ValidationError> {
        self.close_entry()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CHROME: &str = r#"<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- This is an automatically generated file.
     It will be read and overwritten.
     DO NOT EDIT! -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000" LAST_MODIFIED="1700000001" PERSONAL_TOOLBAR_FOLDER="true">ブックマーク バー</H3>
    <DL><p>
        <DT><A HREF="https://example.com/?a=1&amp;b=2" ADD_DATE="1700000000" ICON="data:image/png;base64,AAAA">例 &amp; 資料</A>
        <DT><H3 ADD_DATE="1700000000">開発</H3>
        <DL><p>
            <DT><A HREF="http://localhost:1420/">ローカル</A>
            <DT><A HREF="javascript:alert(1)">ブックマークレット</A>
        </DL><p>
        <DT><H3>空</H3>
        <DL><p>
        </DL><p>
    </DL><p>
    <DT><A HREF="https://top.example/">   </A>
    <DT><A HREF="file:///C:/secret.txt">ファイル</A>
</DL><p>
"#;

    fn names(plan: &ImportPlan) -> Vec<(&str, Option<usize>)> {
        plan.items.iter().map(|item| (item.input.name.as_str(), item.folder)).collect()
    }

    #[test]
    fn chrome_export_maps_folders_and_keeps_only_web_links() {
        let plan = parse_bookmarks(CHROME.as_bytes()).unwrap();
        let folders: Vec<_> = plan.folders.iter().map(|f| (f.name.as_str(), f.parent)).collect();
        assert_eq!(folders, [("ブックマーク バー", None), ("開発", Some(0)), ("空", Some(0))]);
        assert_eq!(names(&plan), [("例 & 資料", Some(0)), ("ローカル", Some(1)), ("https://top.example/", None)]);
        assert_eq!(plan.items[0].input.target, "https://example.com/?a=1&b=2");
        assert!(plan.items.iter().all(|item| item.input.kind == ItemKind::Web));
        assert_eq!(plan.skipped, 2);
    }

    #[test]
    fn firefox_descriptions_tags_and_keywords_become_item_fields() {
        let html = "\u{feff}<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<H1>Bookmarks Menu</H1>\n<DL><p>\n\
            <DT><A HREF=\"https://www.mozilla.org/\" SHORTCUTURL=\"moz\" TAGS=\"web, 資料,web\">Mozilla</A>\n\
            <DD>説明の&lt;1行目&gt;\n2行目\n<HR>\
            <DT><A HREF=\"place:sort=8&amp;maxResults=10\">最近のタグ</A>\n\
            <DT><H3 PERSONAL_TOOLBAR_FOLDER=\"true\">Bookmarks Toolbar</H3>\n<DD>フォルダーの説明\n\
            <DL><p><DT><a href='HTTPS://Example.org'>大文字</a></DL>\n</DL>";
        let plan = parse_bookmarks(html.as_bytes()).unwrap();
        let first = &plan.items[0].input;
        assert_eq!(first.aliases, ["moz"]);
        assert_eq!(first.tags, ["web", "資料"]);
        assert_eq!(first.memo, "説明の<1行目>\n2行目");
        assert_eq!(plan.items[1].input.target, "HTTPS://Example.org");
        assert_eq!(plan.items[1].folder, Some(0));
        assert!(plan.items[1].input.memo.is_empty());
        assert_eq!(plan.skipped, 1);
    }

    #[test]
    fn malformed_but_recoverable_markup_is_read_and_invalid_input_is_refused() {
        // Missing </A>, an unescaped '<', and more </DL> than <DL> are tolerated.
        let html = "<!doctype netscape-bookmark-file-1><DL><DT><A HREF=https://a.example/>A < B<DT><A HREF=\"https://b.example\">B</A></DL></DL></DL>";
        let plan = parse_bookmarks(html.as_bytes()).unwrap();
        assert_eq!(names(&plan), [("A < B", None), ("B", None)]);
        for bad in [
            &b"<html><body>not bookmarks</body></html>"[..],
            b"<!DOCTYPE NETSCAPE-Bookmark-file-1><DL><DT><A HREF=\"https://a.example/",
            b"<!DOCTYPE NETSCAPE-Bookmark-file-1>\xff\xfe",
            b"<!DOCTYPE NETSCAPE-Bookmark-file-1>\0",
        ] {
            assert!(parse_bookmarks(bad).is_err());
        }
        let oversized = vec![b' '; MAX_IMPORT_BYTES + 1];
        assert!(parse_bookmarks(&oversized).is_err());
    }

    #[test]
    fn depth_folder_and_link_limits_reject_the_whole_file() {
        let nested = |levels: usize| {
            let mut html = String::from("<!DOCTYPE NETSCAPE-Bookmark-file-1><DL>");
            for level in 0..levels {
                html.push_str(&format!("<DT><H3>{level}</H3><DL>"));
            }
            html.push_str("<DT><A HREF=\"https://deep.example/\">deep</A>");
            html
        };
        let plan = parse_bookmarks(nested(MAX_FOLDER_DEPTH).as_bytes()).unwrap();
        assert_eq!(plan.folders.len(), MAX_FOLDER_DEPTH);
        assert_eq!(plan.items[0].folder, Some(MAX_FOLDER_DEPTH - 1));
        assert!(parse_bookmarks(nested(MAX_FOLDER_DEPTH + 1).as_bytes()).is_err());
        let bare = format!("<!DOCTYPE NETSCAPE-Bookmark-file-1>{}", "<DL>".repeat(MAX_LIST_NESTING + 1));
        assert!(parse_bookmarks(bare.as_bytes()).is_err());
        let folders = format!("<!DOCTYPE NETSCAPE-Bookmark-file-1><DL>{}", "<DT><H3>f</H3>".repeat(MAX_IMPORT_FOLDERS + 1));
        assert!(parse_bookmarks(folders.as_bytes()).is_err());
        let links = format!("<!DOCTYPE NETSCAPE-Bookmark-file-1><DL>{}", "<DT><A HREF=\"https://a.example/\">a</A>".repeat(MAX_IMPORT_ITEMS + 1));
        assert!(parse_bookmarks(links.as_bytes()).is_err());
        // Rejected links do not count toward the link limit.
        let rejected = format!("<!DOCTYPE NETSCAPE-Bookmark-file-1><DL>{}", "<DT><A HREF=\"javascript:x\">a</A>".repeat(MAX_IMPORT_ITEMS + 1));
        assert_eq!(parse_bookmarks(rejected.as_bytes()).unwrap().skipped, MAX_IMPORT_ITEMS + 1);
    }

    #[test]
    fn only_http_links_with_a_host_are_web_targets() {
        for good in ["https://example.com", "http://user@host:8080/p?q#f", "https://[::1]:8080/", "HTTP://例え.jp/パス"] {
            assert!(web_url(good).is_some(), "{good}");
        }
        for bad in [
            "javascript:alert(1)", "JAVASCRIPT://x", "data:text/html,x", "file:///C:/a", "ftp://example.com/",
            "https:///path", "https://:80/", "https://user@/", "https://a b.example/", "https://a.example/\\x",
            "chrome://settings", "place:sort=8", "", "https://a.example/\u{7}",
        ] {
            assert!(web_url(bad).is_none(), "{bad}");
        }
        assert!(web_url(&format!("https://a.example/{}", "x".repeat(MAX_URL_UNITS))).is_none());
    }

    #[test]
    fn entities_attributes_and_labels() {
        assert_eq!(decode_entities("a &amp; b &#x41;&#66; &unknown; &#0; &"), "a & b AB &unknown; \u{fffd} &");
        assert_eq!(attribute(r#" ADD_DATE="1" href='https://x.example/?a=1&amp;b' ICON="data:,>""#, "HREF").as_deref(),
                   Some("https://x.example/?a=1&b"));
        assert_eq!(attribute("checked href=https://y.example/ x", "href").as_deref(), Some("https://y.example/"));
        assert_eq!(attribute("data-href=\"x\"", "href"), None);
        assert_eq!(label("  一\t二\n\n三&nbsp;四 "), "一 二 三 四");
        assert_eq!(label(&"字".repeat(MAX_LABEL_CHARS + 5)).chars().count(), MAX_LABEL_CHARS);
    }
}
