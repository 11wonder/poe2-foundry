//! Lossless comment-, whitespace-, and attribute-order-preserving XML DOM
//! built on top of `quick-xml`.

use quick_xml::escape::{escape, unescape};
use quick_xml::events::Event;
use quick_xml::Reader;

use crate::{CoreError, Result};

/// A single node inside an XML element or document prolog/epilog.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XmlNode {
    Element(XmlElement),
    Text(String),
    Comment(String),
    CData(String),
    Pi(String),
}

/// An XML element preserving exact attribute order and child node sequence.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XmlElement {
    pub tag: String,
    pub attrs: Vec<(String, String)>,
    pub children: Vec<XmlNode>,
}

/// A full XML document preserving top-level comments, whitespace, and processing instructions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct XmlDocument {
    pub xml_decl: Option<String>,
    pub prolog: Vec<XmlNode>,
    pub root: XmlElement,
    pub epilog: Vec<XmlNode>,
}

impl XmlElement {
    pub fn new(tag: impl Into<String>) -> Self {
        Self {
            tag: tag.into(),
            attrs: Vec::new(),
            children: Vec::new(),
        }
    }

    pub fn with_attrs(tag: impl Into<String>, attrs: Vec<(String, String)>) -> Self {
        Self {
            tag: tag.into(),
            attrs,
            children: Vec::new(),
        }
    }

    pub fn get_attr(&self, name: &str) -> Option<&str> {
        self.attrs
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    }

    /// Set an attribute, updating in place to preserve order or appending if absent.
    pub fn set_attr(&mut self, name: impl Into<String>, value: impl Into<String>) {
        let name = name.into();
        let value = value.into();
        if let Some((_, existing)) = self.attrs.iter_mut().find(|(k, _)| *k == name) {
            *existing = value;
        } else {
            self.attrs.push((name, value));
        }
    }

    pub fn remove_attr(&mut self, name: &str) -> Option<String> {
        if let Some(pos) = self.attrs.iter().position(|(k, _)| k == name) {
            Some(self.attrs.remove(pos).1)
        } else {
            None
        }
    }

    /// Concatenated direct text/CDATA content (matching ElementTree's `.text` for leading text).
    pub fn text(&self) -> String {
        let mut out = String::new();
        for node in &self.children {
            match node {
                XmlNode::Text(t) | XmlNode::CData(t) => out.push_str(t),
                XmlNode::Element(_) => break,
                XmlNode::Comment(_) | XmlNode::Pi(_) => {}
            }
        }
        out
    }

    /// Full text content of all direct text/CDATA children (ignoring nested elements).
    pub fn direct_text(&self) -> String {
        let mut out = String::new();
        for node in &self.children {
            match node {
                XmlNode::Text(t) | XmlNode::CData(t) => out.push_str(t),
                _ => {}
            }
        }
        out
    }

    /// Replace leading text nodes with `text` while preserving any child elements/comments after them.
    pub fn set_text(&mut self, text: impl Into<String>) {
        let text = text.into();
        // Remove all existing direct Text/CData nodes before the first element.
        let mut i = 0;
        let mut inserted = false;
        while i < self.children.len() {
            match &self.children[i] {
                XmlNode::Text(_) | XmlNode::CData(_) => {
                    if !inserted {
                        self.children[i] = XmlNode::Text(text.clone());
                        inserted = true;
                        i += 1;
                    } else {
                        self.children.remove(i);
                    }
                }
                XmlNode::Element(_) => break,
                XmlNode::Comment(_) | XmlNode::Pi(_) => {
                    i += 1;
                }
            }
        }
        if !inserted {
            self.children.insert(0, XmlNode::Text(text));
        }
    }

    /// Replace all children with a single text node (empty text clears children).
    pub fn replace_with_text(&mut self, text: impl Into<String>) {
        let text = text.into();
        self.children.clear();
        if !text.is_empty() {
            self.children.push(XmlNode::Text(text));
        }
    }

    pub fn child(&self, tag: &str) -> Option<&XmlElement> {
        self.children.iter().find_map(|node| match node {
            XmlNode::Element(el) if el.tag == tag => Some(el),
            _ => None,
        })
    }

    pub fn child_mut(&mut self, tag: &str) -> Option<&mut XmlElement> {
        self.children.iter_mut().find_map(|node| match node {
            XmlNode::Element(el) if el.tag == tag => Some(el),
            _ => None,
        })
    }

    pub fn children_by_tag(&self, tag: &str) -> Vec<&XmlElement> {
        self.children
            .iter()
            .filter_map(|node| match node {
                XmlNode::Element(el) if el.tag == tag => Some(el),
                _ => None,
            })
            .collect()
    }

    pub fn child_elements(&self) -> Vec<&XmlElement> {
        self.children
            .iter()
            .filter_map(|node| match node {
                XmlNode::Element(el) => Some(el),
                _ => None,
            })
            .collect()
    }

    pub fn child_elements_mut(&mut self) -> Vec<&mut XmlElement> {
        self.children
            .iter_mut()
            .filter_map(|node| match node {
                XmlNode::Element(el) => Some(el),
                _ => None,
            })
            .collect()
    }

    pub fn append_element(&mut self, el: XmlElement) {
        self.children.push(XmlNode::Element(el));
    }

    pub fn insert_element(&mut self, index: usize, el: XmlElement) {
        let pos = index.min(self.children.len());
        self.children.insert(pos, XmlNode::Element(el));
    }

    /// Find the index in `self.children` of the `n`-th direct child element matching `tag`.
    pub fn find_child_node_index(&self, tag: &str, nth: usize) -> Option<usize> {
        let mut seen = 0;
        for (idx, node) in self.children.iter().enumerate() {
            if let XmlNode::Element(el) = node {
                if el.tag == tag {
                    if seen == nth {
                        return Some(idx);
                    }
                    seen += 1;
                }
            }
        }
        None
    }

    /// Remove all direct child elements matching `tag` and return how many were removed.
    pub fn remove_children_by_tag(&mut self, tag: &str) -> usize {
        let before = self.children.len();
        self.children.retain(|node| !matches!(node, XmlNode::Element(el) if el.tag == tag));
        before - self.children.len()
    }

    /// Remove the first direct child element matching `tag`.
    pub fn remove_first_child(&mut self, tag: &str) -> Option<XmlElement> {
        let pos = self.find_child_node_index(tag, 0)?;
        match self.children.remove(pos) {
            XmlNode::Element(el) => Some(el),
            _ => None,
        }
    }

    /// Visit every element in pre-order (including `self`).
    pub fn visit_elements(&self, f: &mut impl FnMut(&XmlElement)) {
        f(self);
        for node in &self.children {
            if let XmlNode::Element(el) = node {
                el.visit_elements(f);
            }
        }
    }

    /// Visit every element matching `tag` in pre-order (including `self`).
    pub fn find_all_descendants(&self, tag: &str) -> Vec<&XmlElement> {
        fn walk<'a>(el: &'a XmlElement, tag: &str, out: &mut Vec<&'a XmlElement>) {
            if el.tag == tag {
                out.push(el);
            }
            for node in &el.children {
                if let XmlNode::Element(child) = node {
                    walk(child, tag, out);
                }
            }
        }
        let mut out = Vec::new();
        walk(self, tag, &mut out);
        out
    }

    /// Serialize this element to lossless UTF-8 XML.
    pub fn to_xml(&self) -> String {
        let mut out = String::new();
        write_element(self, &mut out);
        out
    }

    /// Parse a single root element from XML text (discarding document prolog/epilog comments).
    pub fn parse(xml: &str) -> Result<Self> {
        Ok(XmlDocument::parse(xml)?.root)
    }
}

impl XmlDocument {
    /// Parse an XML document while preserving comments, whitespace, CDATA, PIs,
    /// and exact attribute order.
    pub fn parse(xml: &str) -> Result<Self> {
        let xml = xml.strip_prefix('\u{feff}').unwrap_or(xml);
        let mut reader = Reader::from_str(xml);
        // CRITICAL: keep all whitespace & comments lossless!
        let cfg = reader.config_mut();
        cfg.trim_text(false);
        cfg.expand_empty_elements = false;

        let mut buf = Vec::new();
        let mut xml_decl: Option<String> = None;
        let mut prolog: Vec<XmlNode> = Vec::new();
        let mut epilog: Vec<XmlNode> = Vec::new();
        let mut stack: Vec<XmlElement> = Vec::new();
        let mut root: Option<XmlElement> = None;

        let push_node = |node: XmlNode,
                         stack: &mut Vec<XmlElement>,
                         root: &mut Option<XmlElement>,
                         prolog: &mut Vec<XmlNode>,
                         epilog: &mut Vec<XmlNode>| {
            if let Some(parent) = stack.last_mut() {
                parent.children.push(node);
            } else if root.is_none() {
                prolog.push(node);
            } else {
                epilog.push(node);
            }
        };

        loop {
            match reader.read_event_into(&mut buf) {
                Ok(Event::Decl(e)) => {
                    let raw = String::from_utf8_lossy(e.as_ref()).into_owned();
                    xml_decl = Some(format!("<?{raw}?>"));
                }
                Ok(Event::DocType(_)) => {
                    return Err(CoreError::Codec(
                        "DTD and entity declarations are not allowed / 不支持 DTD 和实体声明"
                            .to_string(),
                    ));
                }
                Ok(Event::Start(e)) => {
                    let el = build_element(&e)?;
                    stack.push(el);
                }
                Ok(Event::Empty(e)) => {
                    let el = build_element(&e)?;
                    if let Some(parent) = stack.last_mut() {
                        parent.children.push(XmlNode::Element(el));
                    } else if root.is_none() {
                        root = Some(el);
                    } else {
                        return Err(CoreError::Codec(
                            "Invalid PoB2 XML: multiple root elements / 无效的 PoB2 XML"
                                .to_string(),
                        ));
                    }
                }
                Ok(Event::End(e)) => {
                    let end_name = String::from_utf8(e.name().as_ref().to_vec())
                        .map_err(|err| CoreError::Codec(format!("invalid UTF-8 tag: {err}")))?;
                    let finished = stack.pop().ok_or_else(|| {
                        CoreError::Codec(format!("unexpected closing tag </{end_name}>"))
                    })?;
                    if finished.tag != end_name {
                        return Err(CoreError::Codec(format!(
                            "mismatched closing tag: expected </{}>, got </{end_name}>",
                            finished.tag
                        )));
                    }
                    if let Some(parent) = stack.last_mut() {
                        parent.children.push(XmlNode::Element(finished));
                    } else if root.is_none() {
                        root = Some(finished);
                    } else {
                        return Err(CoreError::Codec(
                            "Invalid PoB2 XML: multiple root elements / 无效的 PoB2 XML"
                                .to_string(),
                        ));
                    }
                }
                Ok(Event::Text(e)) => {
                    let raw = String::from_utf8_lossy(e.as_ref());
                    let text = unescape(&raw)
                        .map_err(|err| CoreError::Codec(format!("invalid XML entity: {err}")))?
                        .into_owned();
                    push_node(
                        XmlNode::Text(text),
                        &mut stack,
                        &mut root,
                        &mut prolog,
                        &mut epilog,
                    );
                }
                Ok(Event::CData(e)) => {
                    let text = String::from_utf8_lossy(e.as_ref()).into_owned();
                    push_node(
                        XmlNode::CData(text),
                        &mut stack,
                        &mut root,
                        &mut prolog,
                        &mut epilog,
                    );
                }
                Ok(Event::Comment(e)) => {
                    let text = String::from_utf8_lossy(e.as_ref()).into_owned();
                    push_node(
                        XmlNode::Comment(text),
                        &mut stack,
                        &mut root,
                        &mut prolog,
                        &mut epilog,
                    );
                }
                Ok(Event::PI(e)) => {
                    let text = String::from_utf8_lossy(e.as_ref()).into_owned();
                    push_node(
                        XmlNode::Pi(text),
                        &mut stack,
                        &mut root,
                        &mut prolog,
                        &mut epilog,
                    );
                }
                Ok(Event::Eof) => break,
                Err(err) => {
                    return Err(CoreError::Codec(format!(
                        "Invalid PoB2 XML / 无效的 PoB2 XML: {err}"
                    )));
                }
            }
            buf.clear();
        }

        if !stack.is_empty() {
            return Err(CoreError::Codec(format!(
                "Invalid PoB2 XML: unclosed tag <{}> / 无效的 PoB2 XML",
                stack.last().unwrap().tag
            )));
        }
        let root = root.ok_or_else(|| {
            CoreError::Codec("Invalid PoB2 XML: empty document / 无效的 PoB2 XML".to_string())
        })?;
        Ok(Self {
            xml_decl,
            prolog,
            root,
            epilog,
        })
    }

    /// Serialize the full XML document losslessly.
    pub fn to_xml(&self) -> String {
        let mut out = String::new();
        if let Some(decl) = &self.xml_decl {
            out.push_str(decl);
        }
        for node in &self.prolog {
            write_node(node, &mut out);
        }
        write_element(&self.root, &mut out);
        for node in &self.epilog {
            write_node(node, &mut out);
        }
        out
    }
}

fn build_element(e: &quick_xml::events::BytesStart<'_>) -> Result<XmlElement> {
    let tag = String::from_utf8(e.name().as_ref().to_vec())
        .map_err(|err| CoreError::Codec(format!("invalid UTF-8 tag: {err}")))?;
    let mut attrs = Vec::new();
    for attr_res in e.attributes() {
        let attr = attr_res
            .map_err(|err| CoreError::Codec(format!("invalid XML attribute: {err}")))?;
        let key = String::from_utf8(attr.key.as_ref().to_vec())
            .map_err(|err| CoreError::Codec(format!("invalid UTF-8 attr name: {err}")))?;
        let raw_val = String::from_utf8(attr.value.into_owned())
            .map_err(|err| CoreError::Codec(format!("invalid UTF-8 attr value: {err}")))?;
        let val = unescape(&raw_val)
            .map_err(|err| CoreError::Codec(format!("invalid XML attr entity: {err}")))?
            .into_owned();
        attrs.push((key, val));
    }
    Ok(XmlElement {
        tag,
        attrs,
        children: Vec::new(),
    })
}

fn write_node(node: &XmlNode, out: &mut String) {
    match node {
        XmlNode::Element(el) => write_element(el, out),
        XmlNode::Text(t) => out.push_str(&escape_text(t)),
        XmlNode::Comment(c) => {
            out.push_str("<!--");
            out.push_str(c);
            out.push_str("-->");
        }
        XmlNode::CData(d) => {
            out.push_str("<![CDATA[");
            out.push_str(d);
            out.push_str("]]>");
        }
        XmlNode::Pi(pi) => {
            out.push_str("<?");
            out.push_str(pi);
            out.push_str("?>");
        }
    }
}

fn write_element(el: &XmlElement, out: &mut String) {
    out.push('<');
    out.push_str(&el.tag);
    for (k, v) in &el.attrs {
        out.push(' ');
        out.push_str(k);
        out.push_str("=\"");
        out.push_str(&escape_attr(v));
        out.push('"');
    }
    if el.children.is_empty() {
        out.push_str("/>");
    } else {
        out.push('>');
        for child in &el.children {
            write_node(child, out);
        }
        out.push_str("</");
        out.push_str(&el.tag);
        out.push('>');
    }
}

fn escape_text(s: &str) -> String {
    // Only escape &, <, > in text nodes (matches ElementTree and keeps quotes readable).
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            other => out.push(other),
        }
    }
    out
}

fn escape_attr(s: &str) -> String {
    escape(s).into_owned()
}
