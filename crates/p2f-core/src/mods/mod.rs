//! Modifier probability calculations, affix template matching, equipment panel, and vision matching.

pub mod affix_match;
pub mod equipment_panel;
pub mod probability;
pub mod vision_match;

pub use affix_match::{
    affinity_zh_name, attribute_variants, compute_roll_pct, mod_category_for_base, pattern,
    AffixDetail, AffixRoll, AffixSourceCandidate, GrantedSkillDetail,
};
#[cfg(feature = "datapack")]
pub use affix_match::{
    decorate_build_record, expand_pale_sovereign_affinities, lookup_locale_template,
    match_item_affixes, resolve_granted_skill, translate_mod_en_to_zh,
};

pub use equipment_panel::{
    build_panel_from_base, estimate_local_defence, pob_stats, wegame_stats, BasePanelInfo,
    EquipmentPanel, PanelStat,
};
#[cfg(feature = "datapack")]
pub use equipment_panel::equipment_panel;

#[cfg(feature = "datapack")]
pub use probability::calc_mod_probability;
pub use probability::{
    calc_mod_probability_from_rows, normalize_keywords, normalize_query_text, ModProbabilityInput,
    ModProbabilityResult, ModProbabilityRow, ModProbabilityTarget,
};

#[cfg(feature = "datapack")]
pub use vision_match::match_vision_affixes;
pub use vision_match::{
    extract_affix_keywords, normalize_vision_result, VisionAffixRow, VisionImage,
    VisionModCandidate, VisionStructuredResult,
};
