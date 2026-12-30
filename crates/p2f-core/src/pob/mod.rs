//! Lossless PoB2 code/XML codec, comment-preserving DOM, COW edits,
//! exact `Decimal` item values, item builder, tree write-back, and stateless editor.

pub mod codec;
pub mod fields;
pub mod item_values;
pub mod parser;
pub(crate) mod sha256;
pub mod tree_write;
pub mod xml_dom;

#[cfg(feature = "datapack")]
pub mod editor;
#[cfg(feature = "datapack")]
pub mod item_builder;

pub use codec::{
    decode_pob_code, encode_pob_code, encode_pob_xml, validate_xml_security, MAX_POB_XML_BYTES,
};
pub use fields::{
    apply, apply_gem_batch, apply_skill_group, displayed_gems, fields, main_group_number,
    re_equip, skill_groups, spares, BuildFields, FieldOp, GemEdit, GemField, ResolvedGemAttrs,
    SkillGroupField, SkillGroupOp, SlotField,
};
pub use item_values::{
    edit_item, project_item, ItemTranslator, LineEnding, ProjectedField, ProjectedItem,
    ProjectedMod, ValueChange,
};
pub use parser::{
    parse_pob_code, parse_pob_item_text, parse_pob_xml, resolve_pob_ranges, ParsedPobItem,
    PobBuildDetails,
};
pub use tree_write::{apply_tree, TreeWriteNode, TreeWriteRef, TreeWriteSummary};
pub use xml_dom::{XmlDocument, XmlElement, XmlNode};

#[cfg(feature = "datapack")]
pub use editor::{execute_edit, preview_edit, resolve_gem, EditOp, EditOutcome, BuildFieldsView, SlotView};
#[cfg(feature = "datapack")]
pub use item_builder::{
    list_modifiers, make_item, search_items, spare_fits, ItemCatalog, ItemSearchPage,
    ModSearchPage,
};
#[cfg(feature = "datapack")]
pub use item_values::{edit_item_with_pack, load_translator, project_item_with_pack};
#[cfg(feature = "datapack")]
pub use tree_write::{apply_tree_with_pack, load_tree_write_ref};

#[cfg(test)]
mod tests;
