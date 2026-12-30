//! Single-agent and 4-specialist parallel orchestrator with 0ms local routing.
//!
//! Direct port of upstream `multi_agent.py` + streaming `run_single`.
//! Honors cooperative `CancelToken` across all tool loops and spawned specialist tasks.

use std::sync::Arc;

use p2f_core::datapack::DataPack;
use p2f_core::model::{Lang, TreePlan};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio::task::JoinSet;

use crate::context::{
    build_expert_prompt, build_synthesizer_prompt, build_system_prompt, clip_tool_result,
    context_budget, prepare_messages, shrink_messages_to_budget,
};
use crate::protocols::call_llm_streaming;
use crate::ssrf::SsrfPolicy;
use crate::tools::{
    dispatch_tool_with_draft, summarize_tool_result, tool_definitions_for_lang,
};
use crate::types::{
    AgentRunContext, AiError, ChatMessage, ChatStreamEvent, RouteDecision, SkillRef,
};

pub const ALL_EXPERTS: &[&str] = &["mechanism", "gear", "skill", "passive"];

pub fn expert_label(expert_key: &str, lang: Lang) -> &'static str {
    if lang == Lang::En {
        match expert_key {
            "mechanism" => "Mechanics Specialist",
            "gear" => "Gear & Crafting Specialist",
            "skill" => "Skills & Supports Specialist",
            "passive" => "Passive Tree Specialist",
            _ => "Specialist",
        }
    } else {
        match expert_key {
            "mechanism" => "机制专家",
            "gear" => "装备 & 做装专家",
            "skill" => "技能 & 连线专家",
            "passive" => "天赋树专家",
            _ => "领域专家",
        }
    }
}

pub fn expert_tools(expert_key: &str) -> &'static [&'static str] {
    match expert_key {
        "mechanism" => &[
            "search_keywords",
            "search_mechanism",
            "search_monster_mods",
            "search_bosses",
            "get_monster_stats",
            "search_spectres",
            "search_atlas_passives",
            "search_quest_rewards",
            "search_waystones",
            "search_game_constants",
        ],
        "gear" => &[
            "search_mods",
            "search_uniques",
            "search_bases",
            "search_vaal_enchants",
            "search_crafting",
            "search_catalysts",
            "search_socketables",
            "search_bosses",
            "search_quest_rewards",
            "search_waystones",
            "calc_mod_probability",
            "list_metadata",
            "search_mechanism",
            "search_anoints",
        ],
        "skill" => &[
            "search_skills",
            "get_skill_detail",
            "rank_skills_by_level",
            "search_mechanism",
            "search_spectres",
        ],
        "passive" => &[
            "search_passives",
            "shortest_passive_path",
            "get_planner_tree",
            "edit_planner_tree",
            "get_ascendancy",
            "search_anoints",
            "search_atlas_passives",
        ],
        _ => &[],
    }
}

fn tools_schema_for(lang: Lang, allow: Option<&[&str]>) -> Vec<Value> {
    tool_definitions_for_lang(lang)
        .into_iter()
        .filter(|t| allow.is_none_or(|a| a.contains(&t.name.as_str())))
        .map(|t| {
            json!({
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.parameters
                }
            })
        })
        .collect()
}

/// 0ms / 0-token deterministic keyword router ported from upstream `multi_agent.py::local_route_query`.
pub fn local_route_query(query: &str) -> RouteDecision {
    let q = query.trim().to_lowercase();

    let multi_all = [
        "bd",
        "构筑",
        "配装",
        "流派",
        "成型",
        "怎么玩",
        "完整方案",
        "一套",
        "build guide",
        "full build",
        "starter build",
        "endgame build",
    ];
    if multi_all.iter().any(|k| q.contains(k)) {
        return RouteDecision {
            route: "multi".into(),
            experts: ALL_EXPERTS.iter().map(|s| (*s).to_string()).collect(),
            reason: "检测到综合构筑/配装问题，并发派发 4 位专家".into(),
        };
    }

    let skill_kws = [
        "技能",
        "宝石",
        "辅助",
        "连线",
        "倍率",
        "点伤最高",
        "蓝耗",
        "精魂宝石",
        "supported",
        "大法师",
        "电球",
        "离子轰击",
        "狙击",
        "skill",
        "gem",
        "support",
        "spirit gem",
        "mana cost",
        "level 20",
        "dps skill",
        "archmage",
    ];
    let passive_kws = [
        "天赋",
        "基石",
        "核心天赋",
        "升华",
        "多少点",
        "最短路径",
        "连线点数",
        "涂油",
        "液化情感",
        "涂什么油",
        "加点",
        "受控蜕变",
        "从无到有",
        "珠宝圈",
        "规划器",
        "右侧",
        "右边",
        "改好",
        "帮我改",
        "改线",
        "退点",
        "省点",
        "洗点",
        "直接改",
        "passive",
        "keystone",
        "notable",
        "ascendancy",
        "anoint",
        "liquid emotion",
        "shortest path",
        "tree",
        "planner",
        "controlled metamorphosis",
        "from nothing",
        "jewel radius",
        "right-side",
        "right panel",
        "reroute",
        "respec",
    ];
    let gear_kws = [
        "装备",
        "暗金",
        "传奇",
        "词缀",
        "词条",
        "前缀",
        "后缀",
        "权重",
        "概率",
        "洗练",
        "做装",
        "亵渎",
        "渎灵",
        "精华",
        "腐化",
        "法杖",
        "长杖",
        "法器",
        "头盔",
        "胸甲",
        "手套",
        "鞋子",
        "项链",
        "戒指",
        "腰带",
        "盾牌",
        "箭袋",
        "弓",
        "战弩",
        "gear",
        "unique",
        "modifier",
        "mod",
        "prefix",
        "suffix",
        "weight",
        "probability",
        "craft",
        "desecrat",
        "essence",
        "vaal",
        "corrupt",
        "wand",
        "staff",
        "focus",
        "helmet",
        "armour",
        "glove",
        "boot",
        "amulet",
        "ring",
        "belt",
        "shield",
        "quiver",
        "bow",
        "crossbow",
        "base",
    ];
    let mech_kws = [
        "是什么",
        "机制",
        "公式",
        "多久",
        "上限",
        "怎么算",
        "原理",
        "什么意思",
        "定义",
        "区别",
        "近期",
        "偷取",
        "护甲",
        "曝露",
        "死亡凋零",
        "mechanic",
        "formula",
        "how does",
        "what is",
        "definition",
        "difference between",
        "leech",
        "exposure",
        "withered",
        "presence",
    ];

    let hit_mech = mech_kws.iter().any(|k| q.contains(k));
    let hit_skill = skill_kws.iter().any(|k| q.contains(k));
    let hit_gear = gear_kws.iter().any(|k| q.contains(k));
    let hit_passive = passive_kws.iter().any(|k| q.contains(k));

    let mut matched = Vec::new();
    if hit_mech {
        matched.push("mechanism");
    }
    if hit_skill {
        matched.push("skill");
    }
    if hit_gear {
        matched.push("gear");
    }
    if hit_passive {
        matched.push("passive");
    }

    if matched.len() == 1 {
        let ek = matched[0];
        return RouteDecision {
            route: "single".into(),
            experts: vec![ek.to_string()],
            reason: format!("本地规则路由 → 单域快查（{}）", expert_label(ek, Lang::Zh)),
        };
    }

    if q.contains("什么技能") && !hit_gear && !hit_passive {
        return RouteDecision {
            route: "single".into(),
            experts: vec!["skill".into()],
            reason: "本地规则路由 → 技能查询".into(),
        };
    }
    if (q.contains("什么装备") || q.contains("哪些装备")) && !hit_skill && !hit_passive {
        return RouteDecision {
            route: "single".into(),
            experts: vec!["gear".into()],
            reason: "本地规则路由 → 装备查询".into(),
        };
    }

    if matched.len() >= 2 {
        let labels = matched
            .iter()
            .map(|e| expert_label(e, Lang::Zh))
            .collect::<Vec<_>>()
            .join(" + ");
        return RouteDecision {
            route: "multi".into(),
            experts: matched.into_iter().map(str::to_string).collect(),
            reason: format!("本地规则路由 → 跨领域问题（{labels}）"),
        };
    }

    if q.chars().count() <= 12 {
        RouteDecision {
            route: "single".into(),
            experts: vec!["mechanism".into()],
            reason: "本地规则路由 → 简短机制/概念查询".into(),
        }
    } else {
        RouteDecision {
            route: "single".into(),
            experts: vec!["gear".into()],
            reason: "本地规则路由 → 默认装备/词缀查询".into(),
        }
    }
}

fn merge_skill_refs(target: &mut Vec<SkillRef>, incoming: Vec<SkillRef>) {
    for sr in incoming {
        if !target.iter().any(|existing| existing.slug == sr.slug) {
            target.push(sr);
        }
    }
}

/// Run the single-agent tool loop, streaming events through `tx`.
pub async fn run_single(
    messages: Vec<ChatMessage>,
    pack: Arc<DataPack>,
    ctx: AgentRunContext,
    ssrf: SsrfPolicy,
    tx: mpsc::Sender<ChatStreamEvent>,
) {
    if ctx.cancel_token.is_cancelled() {
        let _ = tx.send(ChatStreamEvent::Cancelled).await;
        return;
    }

    let system_text = build_system_prompt(&pack, &ctx);
    let max_steps = ctx.settings.single_max_steps.max(1);
    let cw = ctx.settings.context_window;
    let reserve = ctx.settings.max_output_tokens as usize;
    let budget = context_budget(cw, reserve);
    let tools = tools_schema_for(ctx.lang, None);

    let (mut working, _dropped) = prepare_messages(system_text, &messages, cw, reserve);
    let mut tool_count = 0usize;
    let mut skill_refs = Vec::new();
    let mut last_passive_path: Option<Value> = None;
    let mut draft_tree: Option<TreePlan> = None;

    for step in 0..max_steps {
        if ctx.cancel_token.is_cancelled() {
            let _ = tx.send(ChatStreamEvent::Cancelled).await;
            return;
        }
        shrink_messages_to_budget(&mut working, budget, 2);
        let tc_mode = if step == 0 && ctx.settings.require_tool_first {
            "required"
        } else {
            "auto"
        };

        let tx_tok = tx.clone();
        let mut emit_token = |delta: &str| {
            let _ = tx_tok.try_send(ChatStreamEvent::Token {
                delta: delta.to_string(),
            });
        };

        let resp = match call_llm_streaming(
            &ctx.provider,
            None,
            &working,
            Some(&tools),
            tc_mode,
            &ctx.settings,
            &ssrf,
            &ctx.cancel_token,
            &mut emit_token,
        )
        .await
        {
            Ok(r) => r,
            Err(AiError::Cancelled) => {
                let _ = tx.send(ChatStreamEvent::Cancelled).await;
                return;
            }
            Err(e) => {
                let _ = tx
                    .send(ChatStreamEvent::Error {
                        message: e.to_string(),
                    })
                    .await;
                return;
            }
        };

        if resp.tool_calls.is_empty() {
            let _ = tx
                .send(ChatStreamEvent::Done {
                    reply: resp.content,
                    tool_count,
                    skill_refs,
                    passive_path: last_passive_path,
                })
                .await;
            return;
        }

        working.push(ChatMessage::assistant(
            resp.content.clone(),
            resp.tool_calls.clone(),
        ));

        for tc in resp.tool_calls {
            if ctx.cancel_token.is_cancelled() {
                let _ = tx.send(ChatStreamEvent::Cancelled).await;
                return;
            }
            let args: Value = serde_json::from_str(&tc.arguments).unwrap_or_else(|_| json!({}));
            let _ = tx
                .send(ChatStreamEvent::ToolCall {
                    specialist: None,
                    call_id: tc.id.clone(),
                    name: tc.name.clone(),
                    args: args.clone(),
                })
                .await;

            match dispatch_tool_with_draft(&tc.name, &args, &pack, &ctx, draft_tree.as_ref()) {
                Ok(outcome) => {
                    tool_count += 1;
                    merge_skill_refs(&mut skill_refs, outcome.skill_refs);
                    if outcome.passive_path.is_some() {
                        last_passive_path = outcome.passive_path;
                    }
                    if let Some(prop) = outcome.tree_proposal {
                        draft_tree = Some(prop.updated_tree.clone());
                        if let Ok(val) = serde_json::to_value(&prop) {
                            let _ = tx
                                .send(ChatStreamEvent::TreeProposal { proposal: val })
                                .await;
                        }
                    }
                    let summary = summarize_tool_result(&tc.name, &outcome.result);
                    let _ = tx
                        .send(ChatStreamEvent::ToolResult {
                            specialist: None,
                            call_id: tc.id.clone(),
                            name: tc.name.clone(),
                            summary,
                        })
                        .await;
                    let content = clip_tool_result(
                        &serde_json::to_string(&outcome.result).unwrap_or_default(),
                        cw,
                        &tc.name,
                    );
                    working.push(ChatMessage::tool(tc.id, tc.name, content));
                }
                Err(e) => {
                    let err_json = json!({"error": e.to_string()});
                    let _ = tx
                        .send(ChatStreamEvent::ToolResult {
                            specialist: None,
                            call_id: tc.id.clone(),
                            name: tc.name.clone(),
                            summary: err_json.clone(),
                        })
                        .await;
                    working.push(ChatMessage::tool(tc.id, tc.name, err_json.to_string()));
                }
            }
        }
    }

    let limit_msg = if ctx.lang == Lang::En {
        format!(
            "(Reached the single-agent step limit of {max_steps}. Increase single_max_steps in settings if needed.)"
        )
    } else {
        format!(
            "（已达单 Agent 最大轮次 {max_steps}，可在设置中调大 single_max_steps 或拆分问题再试。）"
        )
    };
    let _ = tx
        .send(ChatStreamEvent::Done {
            reply: limit_msg,
            tool_count,
            skill_refs,
            passive_path: last_passive_path,
        })
        .await;
}

struct SpecialistReport {
    expert: String,
    label: String,
    reply: String,
    tool_count: usize,
    skill_refs: Vec<SkillRef>,
    passive_path: Option<Value>,
}

async fn run_one_specialist(
    expert_key: String,
    task_messages: Vec<ChatMessage>,
    pack: Arc<DataPack>,
    ctx: AgentRunContext,
    ssrf: SsrfPolicy,
    tx: mpsc::Sender<ChatStreamEvent>,
    model_override: Option<String>,
    for_multi: bool,
) -> Result<SpecialistReport, AiError> {
    let label = expert_label(&expert_key, ctx.lang).to_string();
    let _ = tx
        .send(ChatStreamEvent::SpecialistStart {
            expert: expert_key.clone(),
            label: label.clone(),
        })
        .await;

    let system_text = build_expert_prompt(&expert_key, &pack, &ctx, for_multi);
    let max_steps = ctx.settings.expert_max_steps.max(1);
    let cw = ctx.settings.context_window;
    let reserve = ctx.settings.max_output_tokens as usize;
    let budget = context_budget(cw, reserve);
    let tools = tools_schema_for(ctx.lang, Some(expert_tools(&expert_key)));

    let (mut working, _) = prepare_messages(system_text, &task_messages, cw, reserve);
    let mut tool_count = 0usize;
    let mut skill_refs = Vec::new();
    let mut last_passive_path = None;
    let mut draft_tree: Option<TreePlan> = None;

    for step in 0..max_steps {
        if ctx.cancel_token.is_cancelled() {
            return Err(AiError::Cancelled);
        }
        shrink_messages_to_budget(&mut working, budget, 2);
        let tc_mode = if step == 0 && ctx.settings.require_tool_first {
            "required"
        } else {
            "auto"
        };

        let mut noop = |_: &str| {};
        let resp = call_llm_streaming(
            &ctx.provider,
            model_override.as_deref(),
            &working,
            Some(&tools),
            tc_mode,
            &ctx.settings,
            &ssrf,
            &ctx.cancel_token,
            &mut noop,
        )
        .await?;

        if resp.tool_calls.is_empty() {
            let summary: String = resp.content.chars().take(240).collect();
            let _ = tx
                .send(ChatStreamEvent::SpecialistDone {
                    expert: expert_key.clone(),
                    label: label.clone(),
                    tool_count,
                    summary,
                })
                .await;
            return Ok(SpecialistReport {
                expert: expert_key,
                label,
                reply: resp.content,
                tool_count,
                skill_refs,
                passive_path: last_passive_path,
            });
        }

        working.push(ChatMessage::assistant(
            resp.content.clone(),
            resp.tool_calls.clone(),
        ));

        for tc in resp.tool_calls {
            if ctx.cancel_token.is_cancelled() {
                return Err(AiError::Cancelled);
            }
            let mut args: Value = serde_json::from_str(&tc.arguments).unwrap_or_else(|_| json!({}));
            // Lock search_mechanism scope per specialist to prevent cross-domain noise.
            if tc.name == "search_mechanism" {
                if let Some(m) = args.as_object_mut() {
                    if expert_key == "skill" {
                        m.insert("scope".into(), json!("skills"));
                    } else if expert_key == "gear" {
                        m.insert("scope".into(), json!("equipment"));
                    }
                }
            }

            let _ = tx
                .send(ChatStreamEvent::ToolCall {
                    specialist: Some(expert_key.clone()),
                    call_id: tc.id.clone(),
                    name: tc.name.clone(),
                    args: args.clone(),
                })
                .await;

            match dispatch_tool_with_draft(&tc.name, &args, &pack, &ctx, draft_tree.as_ref()) {
                Ok(outcome) => {
                    tool_count += 1;
                    merge_skill_refs(&mut skill_refs, outcome.skill_refs);
                    if outcome.passive_path.is_some() {
                        last_passive_path = outcome.passive_path;
                    }
                    if let Some(prop) = outcome.tree_proposal {
                        draft_tree = Some(prop.updated_tree.clone());
                        if let Ok(val) = serde_json::to_value(&prop) {
                            let _ = tx
                                .send(ChatStreamEvent::TreeProposal { proposal: val })
                                .await;
                        }
                    }
                    let summary = summarize_tool_result(&tc.name, &outcome.result);
                    let _ = tx
                        .send(ChatStreamEvent::ToolResult {
                            specialist: Some(expert_key.clone()),
                            call_id: tc.id.clone(),
                            name: tc.name.clone(),
                            summary,
                        })
                        .await;
                    let content = clip_tool_result(
                        &serde_json::to_string(&outcome.result).unwrap_or_default(),
                        cw,
                        &tc.name,
                    );
                    working.push(ChatMessage::tool(tc.id, tc.name, content));
                }
                Err(e) => {
                    let err_json = json!({"error": e.to_string()});
                    working.push(ChatMessage::tool(tc.id, tc.name, err_json.to_string()));
                }
            }
        }
    }

    let reply = format!(
        "({label} reached the local step limit of {max_steps}.)"
    );
    let _ = tx
        .send(ChatStreamEvent::SpecialistDone {
            expert: expert_key.clone(),
            label: label.clone(),
            tool_count,
            summary: reply.clone(),
        })
        .await;
    Ok(SpecialistReport {
        expert: expert_key,
        label,
        reply,
        tool_count,
        skill_refs,
        passive_path: last_passive_path,
    })
}

/// Run the 4-specialist parallel orchestrator (`mechanism` / `gear` / `skill` / `passive`)
/// followed by the Lead Architect synthesizer streaming final tokens through `tx`.
pub async fn run_multi(
    messages: Vec<ChatMessage>,
    pack: Arc<DataPack>,
    ctx: AgentRunContext,
    ssrf: SsrfPolicy,
    tx: mpsc::Sender<ChatStreamEvent>,
) {
    if ctx.cancel_token.is_cancelled() {
        let _ = tx.send(ChatStreamEvent::Cancelled).await;
        return;
    }

    let latest_q = messages
        .last()
        .map(ChatMessage::text_content)
        .unwrap_or_default();
    let route = RouteDecision {
        route: "multi".into(),
        experts: ALL_EXPERTS.iter().map(|s| (*s).to_string()).collect(),
        reason: if ctx.lang == Lang::En {
            "Multi-specialist mode (4 specialists in parallel)".into()
        } else {
            "多专家深度构筑模式（4 专家并发协作）".into()
        },
    };
    let _ = tx
        .send(ChatStreamEvent::Route {
            decision: route.clone(),
        })
        .await;
    let _ = tx
        .send(ChatStreamEvent::Status {
            message: route.reason.clone(),
        })
        .await;

    let expert_model = if ctx.provider.fast_model.trim().is_empty() {
        None
    } else {
        Some(ctx.provider.fast_model.clone())
    };

    let mut set = JoinSet::new();
    for ek in ALL_EXPERTS {
        let prompt_suffix = if ctx.lang == Lang::En {
            format!("Original question: {latest_q}\nAnswer only within your assigned domain with concise, verified database facts.")
        } else {
            format!("原问题：{latest_q}\n只回答你负责的领域，精简列出查库事实。")
        };
        let mut sub_msgs = if messages.len() > 1 {
            messages[..messages.len() - 1].to_vec()
        } else {
            Vec::new()
        };
        let last_images = messages
            .last()
            .map(|m| m.image_urls().into_iter().map(str::to_string).collect::<Vec<_>>())
            .unwrap_or_default();
        if last_images.is_empty() {
            sub_msgs.push(ChatMessage::user(prompt_suffix));
        } else {
            sub_msgs.push(ChatMessage::user_with_images(prompt_suffix, last_images));
        }

        let ek_owned = (*ek).to_string();
        let pack_c = Arc::clone(&pack);
        let ctx_c = ctx.clone();
        let ssrf_c = ssrf.clone();
        let tx_c = tx.clone();
        let model_c = expert_model.clone();
        set.spawn(async move {
            run_one_specialist(ek_owned, sub_msgs, pack_c, ctx_c, ssrf_c, tx_c, model_c, true).await
        });
    }

    let mut reports = Vec::new();
    while let Some(joined) = set.join_next().await {
        if ctx.cancel_token.is_cancelled() {
            set.abort_all();
            let _ = tx.send(ChatStreamEvent::Cancelled).await;
            return;
        }
        match joined {
            Ok(Ok(rep)) => reports.push(rep),
            Ok(Err(AiError::Cancelled)) => {
                set.abort_all();
                let _ = tx.send(ChatStreamEvent::Cancelled).await;
                return;
            }
            Ok(Err(e)) => {
                set.abort_all();
                let _ = tx
                    .send(ChatStreamEvent::Error {
                        message: e.to_string(),
                    })
                    .await;
                return;
            }
            Err(e) => {
                set.abort_all();
                let _ = tx
                    .send(ChatStreamEvent::Error {
                        message: format!("specialist task join error: {e}"),
                    })
                    .await;
                return;
            }
        }
    }

    // Preserve deterministic specialist ordering in the synthesis input.
    reports.sort_by_key(|r| {
        ALL_EXPERTS
            .iter()
            .position(|k| *k == r.expert.as_str())
            .unwrap_or(99)
    });

    let mut total_tools = 0usize;
    let mut merged_skills = Vec::new();
    let mut last_passive_path = None;
    let mut report_sections = Vec::new();
    for r in &reports {
        total_tools += r.tool_count;
        merge_skill_refs(&mut merged_skills, r.skill_refs.clone());
        if r.passive_path.is_some() {
            last_passive_path = r.passive_path.clone();
        }
        if !r.reply.trim().is_empty() {
            report_sections.push(format!(
                "### [{}] ({} tool calls)\n{}",
                r.label, r.tool_count, r.reply
            ));
        }
    }

    let _ = tx
        .send(ChatStreamEvent::Status {
            message: if ctx.lang == Lang::En {
                "Lead Architect synthesizing final answer...".into()
            } else {
                "主控构筑师正在汇总最终方案…".into()
            },
        })
        .await;

    let synth_prompt = build_synthesizer_prompt(&ctx);
    let reports_text = clip_tool_result(
        &report_sections.join("\n\n"),
        ctx.settings.context_window,
        "Specialist Reports",
    );
    let user_synth = if ctx.lang == Lang::En {
        format!("User question: {latest_q}\n\nSpecialist reports:\n\n{reports_text}")
    } else {
        format!("用户问题：{latest_q}\n\n以下是各专家查库报告：\n\n{reports_text}")
    };
    let synth_msgs = vec![
        ChatMessage::system(synth_prompt),
        ChatMessage::user(user_synth),
    ];

    let tx_tok = tx.clone();
    let mut emit_token = |delta: &str| {
        let _ = tx_tok.try_send(ChatStreamEvent::Token {
            delta: delta.to_string(),
        });
    };

    match call_llm_streaming(
        &ctx.provider,
        None,
        &synth_msgs,
        None,
        "auto",
        &ctx.settings,
        &ssrf,
        &ctx.cancel_token,
        &mut emit_token,
    )
    .await
    {
        Ok(resp) => {
            let reply = if resp.content.trim().is_empty() {
                resp.reasoning
            } else {
                resp.content
            };
            let _ = tx
                .send(ChatStreamEvent::Done {
                    reply,
                    tool_count: total_tools,
                    skill_refs: merged_skills,
                    passive_path: last_passive_path,
                })
                .await;
        }
        Err(AiError::Cancelled) => {
            let _ = tx.send(ChatStreamEvent::Cancelled).await;
        }
        Err(e) => {
            let _ = tx
                .send(ChatStreamEvent::Error {
                    message: e.to_string(),
                })
                .await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn router_classifies_single_and_multi_queries() {
        let r_bd = local_route_query("给我一套闪电球大法师完整 BD 构筑方案");
        assert_eq!(r_bd.route, "multi");
        assert_eq!(r_bd.experts.len(), 4);

        let r_skill = local_route_query("什么技能20级攻击倍率最高？");
        assert_eq!(r_skill.route, "single");
        assert_eq!(r_skill.experts, vec!["skill"]);

        let r_gear = local_route_query("法器渎灵前缀出暴击概率");
        assert_eq!(r_gear.route, "single");
        assert_eq!(r_gear.experts, vec!["gear"]);

        let r_gear_mech = local_route_query("法器渎灵前缀出暴击概率怎么算？");
        assert_eq!(r_gear_mech.route, "multi");
        assert!(r_gear_mech.experts.contains(&"gear".to_string()));
        assert!(r_gear_mech.experts.contains(&"mechanism".to_string()));

        let r_passive = local_route_query("从女巫起点到异能魔力需要多少点？");
        assert_eq!(r_passive.route, "single");
        assert_eq!(r_passive.experts, vec!["passive"]);

        let r_mech = local_route_query("死亡凋零机制是什么");
        assert_eq!(r_mech.route, "single");
        assert_eq!(r_mech.experts, vec!["mechanism"]);

        let r_cross = local_route_query("What skill and unique gear scale mana?");
        assert_eq!(r_cross.route, "multi");
        assert!(r_cross.experts.contains(&"skill".to_string()));
        assert!(r_cross.experts.contains(&"gear".to_string()));
    }
}
