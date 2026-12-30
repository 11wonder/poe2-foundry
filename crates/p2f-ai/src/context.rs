//! Context-window token estimation, history trimming, tool clipping, and tri-lingual prompts.

use std::collections::HashMap;

use p2f_core::catalog::slang::format_slang_prompt_block;
use p2f_core::datapack::DataPack;
use p2f_core::diagnosis::PassiveNodeLite;
use p2f_core::format::{format_full_build_for_llm, format_planner_tree_for_llm};
use p2f_core::model::Lang;
use p2f_core::tree::graph::load_passive_graph;

use crate::types::{AgentRunContext, ChatMessage};

pub const CONTEXT_FILL_RATIO: f64 = 0.85;
pub const TOOL_RESULT_SHARE: f64 = 0.15;
pub const CHARS_PER_TOKEN: f64 = 2.5;
pub const VISION_IMAGE_TOKENS: usize = 1536;
pub const TOOL_STUB: &str =
    "（较早的工具结果已因上下文窗口不足被省略；需要这些数据请重新检索一次）";

const TW_INSTRUCTION: &str =
    "使用臺灣繁體中文回答，採用《流亡黯道 2》台服名稱。查詢時使用繁中資料庫的分類與詞綴原文。\n";

/// Conservative token estimator: CJK chars ≈ 1 token each, other chars ≈ 1 token per 3 chars.
pub fn estimate_tokens(text: &str) -> usize {
    if text.is_empty() {
        return 0;
    }
    let mut cjk = 0usize;
    let mut other = 0usize;
    for ch in text.chars() {
        let code = ch as u32;
        if (0x2E80..=0x9FFF).contains(&code)
            || (0xF900..=0xFAFF).contains(&code)
            || (0xFF00..=0xFFEF).contains(&code)
        {
            cjk += 1;
        } else {
            other += 1;
        }
    }
    cjk + other / 3 + usize::from(other % 3 != 0)
}

/// Estimate total tokens across a slice of chat messages (images count as 1536 tokens each).
pub fn estimate_messages_tokens(messages: &[ChatMessage]) -> usize {
    let mut total = 0usize;
    for m in messages {
        total += m.image_count() * VISION_IMAGE_TOKENS;
        total += estimate_tokens(&m.text_content()) + 4;
        for tc in &m.tool_calls {
            total += estimate_tokens(&tc.name) + estimate_tokens(&tc.arguments) + 4;
        }
    }
    total
}

/// Maximum token budget usable by `[system + history]` for one request.
pub fn context_budget(context_window: usize, reserve_tokens: usize) -> usize {
    let cw = context_window.max(2000) as f64;
    let usable = (cw * CONTEXT_FILL_RATIO) as isize - reserve_tokens as isize;
    usable.max(1024) as usize
}

/// Trim oldest messages until within `budget`, always preserving the latest message and never
/// starting the trimmed window with an orphaned `assistant` message.
pub fn trim_messages_to_context(
    history: &[ChatMessage],
    budget: usize,
) -> (Vec<ChatMessage>, usize) {
    if history.is_empty() {
        return (Vec::new(), 0);
    }
    let mut kept_rev: Vec<ChatMessage> = Vec::new();
    let mut used = 0usize;
    for m in history.iter().rev() {
        let cost = estimate_messages_tokens(std::slice::from_ref(m));
        if !kept_rev.is_empty() && used + cost > budget {
            break;
        }
        kept_rev.push(m.clone());
        used += cost;
    }
    kept_rev.reverse();
    while kept_rev.len() > 1 && kept_rev[0].role != "user" {
        kept_rev.remove(0);
    }
    let dropped = history.len().saturating_sub(kept_rev.len());
    (kept_rev, dropped)
}

/// Assemble `[system] + trimmed_history`, noting omitted turns in the system message if dropped.
pub fn prepare_messages(
    mut system_text: String,
    history: &[ChatMessage],
    context_window: usize,
    reserve_tokens: usize,
) -> (Vec<ChatMessage>, usize) {
    let budget = context_budget(context_window, reserve_tokens)
        .saturating_sub(estimate_tokens(&system_text));
    let (kept, dropped) = trim_messages_to_context(history, budget.max(256));
    if dropped > 0 {
        system_text.push_str(&format!(
            "\n\n（提示：更早的 {dropped} 条对话已因上下文窗口 context_window={context_window} 被省略，请只基于当前可见内容回答；需要旧信息时请让用户重述关键点。）"
        ));
    }
    let mut out = Vec::with_capacity(kept.len() + 1);
    out.push(ChatMessage::system(system_text));
    out.extend(kept);
    (out, dropped)
}

/// Clip a single tool result string to `CONTEXT_WINDOW * TOOL_RESULT_SHARE * CHARS_PER_TOKEN`.
pub fn clip_tool_result(text: &str, context_window: usize, label: &str) -> String {
    if text.is_empty() {
        return String::new();
    }
    let max_chars = ((context_window.max(2000) as f64) * TOOL_RESULT_SHARE * CHARS_PER_TOKEN)
        .max(800.0) as usize;
    let total_chars = text.chars().count();
    if total_chars <= max_chars {
        return text.to_string();
    }
    let prefix: String = text.chars().take(max_chars).collect();
    format!(
        "{prefix}\n…（{label}过长已截断：原始 {total_chars} 字符，只给了前 {max_chars} 字符。把检索条件写窄一点，或调大上下文窗口 context_window）"
    )
}

/// Replace older tool message contents with `TOOL_STUB` while preserving `assistant`/`tool` pairs.
pub fn shrink_messages_to_budget(
    messages: &mut [ChatMessage],
    budget: usize,
    keep_recent: usize,
) {
    if messages.is_empty() || estimate_messages_tokens(messages) <= budget {
        return;
    }
    let tool_indexes: Vec<usize> = messages
        .iter()
        .enumerate()
        .filter_map(|(i, m)| (m.role == "tool").then_some(i))
        .collect();

    for keep in [keep_recent, 1, 0] {
        let cutoff = tool_indexes.len().saturating_sub(keep);
        for &idx in &tool_indexes[..cutoff] {
            if estimate_messages_tokens(messages) <= budget {
                return;
            }
            messages[idx].content = TOOL_STUB.to_string();
        }
        if estimate_messages_tokens(messages) <= budget {
            break;
        }
    }
}

fn load_passive_nodes_lite(pack: &DataPack, lang: Lang) -> Option<HashMap<String, PassiveNodeLite>> {
    let graph = load_passive_graph(pack, lang).ok()?;
    let map = graph
        .nodes
        .into_iter()
        .map(|(id, n)| {
            (
                id,
                PassiveNodeLite {
                    id: n.id,
                    name: n.name,
                    node_type: n.node_type,
                    ascendancy: n.ascendancy,
                    stats: n.stats,
                    is_notable: n.is_notable,
                    is_keystone: n.is_keystone,
                    is_jewel_socket: n.is_jewel_socket,
                    x: n.x,
                    y: n.y,
                    is_blighted: n.is_blighted,
                    is_dnt: n.is_dnt,
                    neighbors: n.neighbors,
                },
            )
        })
        .collect();
    Some(map)
}

fn format_attached_context(pack: &DataPack, ctx: &AgentRunContext) -> String {
    if ctx.attached_builds.is_empty() && ctx.live_tree.is_none() {
        return String::new();
    }
    let nodes = load_passive_nodes_lite(pack, ctx.lang);
    let mut blocks = Vec::new();
    for (idx, b) in ctx.attached_builds.iter().enumerate() {
        let formatted = format_full_build_for_llm(
            &b.snapshot,
            nodes.as_ref(),
            b.affinity_lines_by_jewel.as_ref(),
            ctx.lang,
            idx + 1,
        );
        if !formatted.trim().is_empty() {
            blocks.push(formatted);
        }
    }
    if let Some(tree) = &ctx.live_tree {
        let formatted = format_planner_tree_for_llm(tree, nodes.as_ref(), ctx.lang, None);
        if !formatted.trim().is_empty() {
            blocks.push(formatted);
        }
    }
    if blocks.is_empty() {
        String::new()
    } else {
        format!("\n\n## Attached Build / Planner Context\n{}", blocks.join("\n\n"))
    }
}

/// Build the tri-lingual system prompt for single-agent execution.
pub fn build_system_prompt(pack: &DataPack, ctx: &AgentRunContext) -> String {
    let doc = pack
        .get_doc(ctx.lang, "affix_data_notes")
        .ok()
        .flatten()
        .unwrap_or_default();
    let custom_logic = ctx.custom_logic.trim();
    let attached = format_attached_context(pack, ctx);

    if ctx.lang == Lang::En {
        let logic_block = if custom_logic.is_empty() {
            String::new()
        } else {
            format!("\n\n## Custom Build & Crafting Reasoning Guide (Follow strictly)\n{custom_logic}\n")
        };
        let style_rule = if ctx.concise {
            "5. **Concise Mode (Default)**: Lead with conclusions and a compact list (exact item/skill name + 1 short line of key numbers/mechanics). Never copy entire item cards or write filler transitions.\n"
        } else {
            "5. **Detailed Mode**: Provide a thorough breakdown, key numeric comparisons, and practical gearing/crafting advice.\n"
        };
        let doc_block = if doc.trim().is_empty() {
            String::new()
        } else {
            format!("\n## Modifier Database Notes\n---\n{doc}\n")
        };
        return format!(
            "You are a Path of Exile 2 (PoE2) build, crafting, modifiers, skills, and uniques specialist.\n\
            [CORE RULES] Answer strictly based on verified results from the local PoE2 database tools:\n\
            - Never fabricate modifier values, slots, item levels, weights, probabilities, or unique effects from memory;\n\
            - **NEVER mention, compare, or reference Path of Exile 1 (PoE1)** — PoE2 is a completely separate game;\n\
            - If the local database has no matching record, state plainly that no matching record was found in the local PoE2 database.\n\
            Guidelines:\n\
            1. **Stay strictly within user scope**: if asked only about skills, use `scope='skills'`; if only about gear, use `scope='equipment'`.\n\
            2. For stat stacking / conversion / gain-as-extra questions, prioritize `search_mechanism` first.\n\
            3. Use the 28 local PoE2 tools (`search_mods`, `calc_mod_probability`, `search_uniques`, `search_bases`, `search_vaal_enchants`, `search_monster_mods`, `search_skills`, `get_skill_detail`, `rank_skills_by_level`, `search_keywords`, `search_passives`, `shortest_passive_path`, `get_ascendancy`, `search_anoints`, `get_planner_tree`, `edit_planner_tree`, etc.).\n\
            4. **Never output Markdown image syntax (`![...](...)`)** — the right panel auto-links exact PoE2 item and skill names to interactive cards.\n\
            {style_rule}{logic_block}{doc_block}{attached}\n"
        );
    }

    let tw_prefix = if ctx.lang == Lang::Tw {
        TW_INSTRUCTION
    } else {
        ""
    };
    let slang_block = format_slang_prompt_block(ctx.lang);
    let logic_block = if custom_logic.is_empty() {
        String::new()
    } else {
        format!("\n\n## 用户自定义底层知识与思考引导（请严格按此思路拆解问题和调用工具）\n{custom_logic}\n")
    };
    let style_rule = if ctx.concise {
        "5. **极致精简风格（默认开启）**：直接给结论与紧凑清单（核心装备/技能名 + 1句关键数值或机制即可）。不要抄写整张装备卡片或写客套过渡语。\n"
    } else {
        "5. **详细模式**：给出完整分析、关键数值对比与配装建议。\n"
    };
    let doc_block = if doc.trim().is_empty() {
        String::new()
    } else {
        format!("\n以下是普通/稀有装备词缀数据库的完整规则说明：\n---\n{doc}\n")
    };

    format!(
        "{tw_prefix}你是《流放之路2》（PoE2）装备词缀与传奇（暗金）装备专家助手。\n\
        【核心铁律】你只能基于本地 PoE2 数据库工具的真实查询结果回答问题：\n\
        - 严禁凭模型记忆编造词缀数值、部位、等级、概率或暗金效果；\n\
        - **严禁提及、对比、联想或引用《流放之路 1》（PoE1）的任何内容**，PoE2 与 PoE1 是完全独立的两款游戏；\n\
        - 本地数据库未查到的内容，直接如实回答「本地 PoE2 数据库中未找到相关记录」，绝不用外部记忆补全。\n\
        回答原则：\n\
        1. **严格紧扣用户提问范围**：只问技能时传 `scope='skills'`，只问装备时传 `scope='equipment'`。\n\
        2. 堆叠/转化/缩放机制问题优先调用 `search_mechanism`。\n\
        3. 查常规词缀用 `search_mods`，算概率用 `calc_mod_probability`，查暗金用 `search_uniques`，查底材用 `search_bases`，查技能用 `search_skills`/`get_skill_detail`/`rank_skills_by_level`，查机制定义用 `search_keywords`，查天赋/升华/涂油用 `search_passives`/`shortest_passive_path`/`get_ascendancy`/`search_anoints`/`get_planner_tree`/`edit_planner_tree`。\n\
        4. **禁止在回复中输出任何 Markdown 图片语法（`![...](...)`）**。\n\
        {style_rule}{slang_block}{logic_block}{doc_block}{attached}\n"
    )
}

/// Build the domain-specific prompt for one of the 4 specialists (`mechanism`/`gear`/`skill`/`passive`).
pub fn build_expert_prompt(
    expert_key: &str,
    pack: &DataPack,
    ctx: &AgentRunContext,
    for_multi: bool,
) -> String {
    let custom_logic = ctx.custom_logic.trim();
    let attached = if expert_key == "passive" || !ctx.attached_builds.is_empty() {
        format_attached_context(pack, ctx)
    } else {
        String::new()
    };

    if ctx.lang == Lang::En {
        let logic_block = if custom_logic.is_empty() {
            String::new()
        } else {
            format!("\n\n## Custom Build & Crafting Guide\n{custom_logic}\n")
        };
        let brevity = if for_multi {
            "[STRICT BREVITY] Keep under 200 words: compact bullet list (exact item/skill name + key numbers). No filler.\n"
        } else if ctx.concise {
            "[CONCISE] Lead with conclusions + compact table/bullets; never copy full item cards.\n"
        } else {
            ""
        };
        let common = format!(
            "[CORE RULES] Answer strictly from local PoE2 database tool results; never fabricate numbers, formulas, item names, or skill names.\n\
            **NEVER mention, compare, or reference Path of Exile 1 (PoE1)**. If not found locally, say so plainly.\n\
            Never output Markdown image syntax (`![...](...)`).\n{brevity}"
        );
        let role = match expert_key {
            "mechanism" => "You are a Path of Exile 2 (PoE2) **Core Mechanics Specialist**. Query `search_keywords` and mechanism tools to explain formulas, conditions, limits, and interactions.\n",
            "gear" => "You are a Path of Exile 2 (PoE2) **Gear & Crafting Specialist**. Query modifiers, bases, Vaal enchants, crafting currencies/omens, Uniques, and roll probabilities (`calc_mod_probability`). Stay strictly on gear/crafting.\n",
            "skill" => "You are a Path of Exile 2 (PoE2) **Skills & Supports Specialist**. Query Skill Gems, Support Gems, Spirit/Buff Gems, and level tables (`rank_skills_by_level`, `get_skill_detail`, `search_mechanism(..., scope='skills')`).\n",
            "passive" => "You are a Path of Exile 2 (PoE2) **Passive Tree & Routing Specialist**. Query passives, Ascendancies, Anoints, exact BFS pathing (`shortest_passive_path`), and live tree state (`get_planner_tree`/`edit_planner_tree`). Never estimate point costs manually.\n",
            _ => "You are a Path of Exile 2 (PoE2) Specialist.\n",
        };
        return format!("{role}{common}{logic_block}{attached}");
    }

    let tw_prefix = if ctx.lang == Lang::Tw {
        TW_INSTRUCTION
    } else {
        ""
    };
    let slang_block = format_slang_prompt_block(ctx.lang);
    let logic_block = if custom_logic.is_empty() {
        String::new()
    } else {
        format!("\n\n## 用户自定义底层逻辑\n{custom_logic}\n")
    };
    let brevity = if for_multi {
        "【硬性精简要求】只输出 200 字以内的紧凑要点清单（装备/技能名 + 关键数值），不要写客套或背景。\n"
    } else if ctx.concise {
        "【简洁回答】直接给结论 + 紧凑表格/要点，不抄写整张装备卡片。\n"
    } else {
        ""
    };
    let common = format!(
        "{tw_prefix}【核心铁律】只能基于本地 PoE2 数据库工具的真实查询结果作答，严禁凭记忆编造数值、公式、装备名或技能名。\n\
        **严禁提及、对比、联想或引用《流放之路 1》（PoE1）的任何内容**。\n\
        禁止输出任何 Markdown 图片语法（`![...](...)`）。\n{brevity}{slang_block}"
    );
    let extra_doc = if expert_key == "gear" {
        pack.get_doc(ctx.lang, "affix_data_notes")
            .ok()
            .flatten()
            .filter(|d| !d.trim().is_empty())
            .map(|d| format!("\n## 词缀数据库规则说明\n{d}\n"))
            .unwrap_or_default()
    } else {
        String::new()
    };
    let role = match expert_key {
        "mechanism" => "你是《流放之路2》（PoE2）**底层机制专家**。\n",
        "gear" => "你是《流放之路2》（PoE2）**装备与做装专家**。只回答装备、底材、词缀与做装相关内容。\n",
        "skill" => "你是《流放之路2》（PoE2）**技能与连线专家**。只回答技能、精神增益与辅助宝石相关内容。\n",
        "passive" => "你是《流放之路2》（PoE2）**天赋树与路线规划专家**。涉及点数必须调用 `shortest_passive_path`，修改提案调用 `edit_planner_tree`。\n",
        _ => "你是《流放之路2》（PoE2）领域专家。\n",
    };
    format!("{role}{common}{logic_block}{extra_doc}{attached}")
}

/// Build the Lead Architect synthesizer prompt for multi-specialist mode.
pub fn build_synthesizer_prompt(ctx: &AgentRunContext) -> String {
    let custom_logic = ctx.custom_logic.trim();
    if ctx.lang == Lang::En {
        let brevity = if ctx.concise {
            "4. **Concise**: Lead with conclusions and a tight checklist (<500 words). Never copy full item cards or filler.\n"
        } else {
            "4. Well-structured, thorough build and crafting recommendations.\n"
        };
        let logic_block = if custom_logic.is_empty() {
            String::new()
        } else {
            format!("\nReference custom guide:\n{custom_logic}\n")
        };
        return format!(
            "You are the **Lead Architect** of a Path of Exile 2 (PoE2) multi-specialist system.\n\
            Synthesize the verified local-database reports below into a cohesive, conflict-free answer.\n\
            Rules:\n\
            1. Never invent numbers, item names, or skill names not present in the specialist reports; **NEVER mention or reference PoE1**.\n\
            2. Cross-check conflicts/thresholds (leech caps, mana costs, armour only mitigating physical, etc.).\n\
            3. Never output Markdown image syntax (`![...](...)`).\n\
            {brevity}{logic_block}"
        );
    }

    let tw_prefix = if ctx.lang == Lang::Tw {
        TW_INSTRUCTION
    } else {
        ""
    };
    let brevity = if ctx.concise {
        "4. **极致精简**：直接给结论与紧凑清单，总字数控制在 500 字以内，不要抄写整张装备卡片或客套。\n"
    } else {
        "4. 结构清晰、重点突出，给出完整配装与避坑建议。\n"
    };
    let logic_block = if custom_logic.is_empty() {
        String::new()
    } else {
        format!("\n参考用户底层逻辑：\n{custom_logic}\n")
    };
    format!(
        "{tw_prefix}你是《流放之路2》（PoE2）多专家系统的**主控构筑师**。\n\
        请基于以下各专家的真实查库报告，整合出一份无冲突、可落地的最终回答。\n\
        要求：\n\
        1. 严禁编造专家报告中未出现的数值、装备名或技能名；**严禁提及、联想或引用《流放之路 1》（PoE1）的任何内容**。\n\
        2. 主动交叉校验冲突/门槛（如偷取上限、魔力消耗、护甲只防物理等）。\n\
        3. 禁止输出任何 Markdown 图片语法（`![...](...)`）。\n\
        {brevity}{logic_block}"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::ProviderConfig;
    use std::collections::BTreeMap;
    use std::path::PathBuf;

    #[test]
    fn token_estimation_counts_cjk_and_ascii() {
        assert_eq!(estimate_tokens(""), 0);
        assert_eq!(estimate_tokens("流放之路"), 4);
        assert_eq!(estimate_tokens("hello!"), 2);
        let msg = ChatMessage::user_with_images("hi", vec!["data:image/png;base64,AAAA".into()]);
        assert_eq!(estimate_messages_tokens(&[msg]), 1536 + 1 + 4);
    }

    #[test]
    fn trims_oldest_and_drops_leading_assistant() {
        let hist = vec![
            ChatMessage::user("first question ".repeat(40)),
            ChatMessage::assistant("first answer ".repeat(40), vec![]),
            ChatMessage::user("second question ".repeat(40)),
            ChatMessage::assistant("second answer ".repeat(40), vec![]),
            ChatMessage::user("latest question"),
        ];
        let (kept, dropped) = trim_messages_to_context(&hist, 300);
        assert!(dropped > 0);
        assert_eq!(kept.last().unwrap().content, "latest question");
        assert_eq!(kept[0].role, "user");
    }

    #[test]
    fn shrink_replaces_old_tool_outputs_preserving_pairs() {
        let mut msgs = vec![
            ChatMessage::user("q"),
            ChatMessage::assistant("", vec![]),
            ChatMessage::tool("c1", "search_mods", "A".repeat(4000)),
            ChatMessage::tool("c2", "search_uniques", "B".repeat(4000)),
            ChatMessage::tool("c3", "search_skills", "short"),
        ];
        let before = msgs.len();
        shrink_messages_to_budget(&mut msgs, 500, 1);
        assert_eq!(msgs.len(), before);
        assert_eq!(msgs[2].content, TOOL_STUB);
        assert_eq!(msgs[3].content, TOOL_STUB);
        assert_eq!(msgs[4].content, "short");
    }

    #[test]
    fn clips_oversized_tool_result() {
        let big = "x".repeat(50_000);
        let clipped = clip_tool_result(&big, 4000, "test");
        assert!(clipped.chars().count() < big.chars().count());
        assert!(clipped.contains("截断"));
    }

    #[test]
    fn builds_trilingual_prompts_with_slang_and_guardrails() {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist/packs/1.0.1");
        let pack = DataPack::open(dir).expect("open datapack");
        let mut ctx = AgentRunContext::new(ProviderConfig {
            protocol: crate::types::LlmProtocol::OpenAiChat,
            base_url: "https://example.invalid/v1".into(),
            api_key: "sk-test".into(),
            model: "test-model".into(),
            fast_model: String::new(),
            extra_headers: BTreeMap::new(),
        });
        ctx.custom_logic = "CUSTOM_RULE_XYZ".into();

        ctx.lang = Lang::Zh;
        let zh = build_system_prompt(&pack, &ctx);
        assert!(zh.contains("尿布头→靛蓝之冠"));
        assert!(zh.contains("PoE1"));
        assert!(zh.contains("CUSTOM_RULE_XYZ"));

        ctx.lang = Lang::En;
        let en = build_system_prompt(&pack, &ctx);
        assert!(en.contains("NEVER mention"));
        assert!(!en.contains("尿布头→靛蓝之冠"));
        assert!(en.contains("CUSTOM_RULE_XYZ"));

        ctx.lang = Lang::Tw;
        let tw = build_system_prompt(&pack, &ctx);
        assert!(tw.contains("臺灣繁體中文"));
        assert!(tw.contains("PoE1"));
    }
}
