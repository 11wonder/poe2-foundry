// Compatibility boundary for locally saved cards predating explicit gem roles.
function cardSkillGroups(snapshot) {
  return (snapshot.skills || []).filter(g=>!pobEffect(g)).map(group => ({
    ...group,
    socketedGems: (group.socketed_gems || group.supports || []).map(gem => ({
      ...gem,
      role: gem.role || (gem.is_support === false ? "active" : gem.is_support === true ? "support" : "unknown"),
    })),
  }));
}

function cardSkillOrigin(group, english) {
  const labels = {
    item: ["装备自带", "Item skill"], passive: ["天赋赋予", "Passive skill"],
    companion: ["侍从", "Squire"],
  };
  const slots = {Weapon:["主手","Main hand"],Offhand:["副手","Off hand"]};
  const parts=/^(Weapon|Offhand)([23]?)$/.exec(group.source_slot||"");
  if (parts) {
    const set=["","I","II","III"][Number(parts[2]||1)];
    const source=group.source_type==="Default Attack"?(english?"Default attack":"默认技能"):labels[group.skill_source]?.[english ? 1 : 0];
    return [source,slots[parts[1]][english?1:0]+" "+set].filter(Boolean).join(" · ");
  }
  return labels[group.skill_source]?.[english ? 1 : 0] || "";
}

function cardGemCount(group, english) {
  const gems = group.socketedGems;
  const active = gems.filter(g => g.role === "active").length;
  const support = gems.filter(g => g.role === "support").length;
  const unknown = gems.length - active - support;
  if (!gems.length) return english ? "No socketed gems" : "未镶嵌";
  return [active && (english ? `${active} Active` : `${active} 主动`),
          support && (english ? `${support} Support` : `${support} 辅助`),
          unknown && (english ? `${unknown} Unclassified` : `${unknown} 未分类`)].filter(Boolean).join(" · ");
}

// PoB adds damage calculations to the same XML list as socketed skills.
// Keep all real links and original group indices for the editor.
function pobEffect(g, english=false) {
  if (g.skill_source!=="generated" || g.source_slot || g.primary || g.db_slug ||
      g.socketed_gems?.length || g.supports?.length || g.unnamed===false || g.source_type==="Default Attack") return "";
  const id=g.skill_id || g.name;
  if (id==="EnemyExplode") return english?"Enemy explosion":"敌人爆炸";
  if (id==="ThornsPlayer") return english?"Thorns":"荆棘";
  return "";
}
