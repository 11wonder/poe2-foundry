/* PoE2 build labels: plain-text only. Unknown IDs are kept, never guessed. */
(function (root) {
  'use strict';
  var legacySocketNames = {
    'Idol of the Martyr': '殉道者之雕像'
  };
  var statNames = {
    Life: '生命', LifeUnreserved: '可用生命', LifeReserved: '已保留生命', LifeRegen: '生命回复', LifeRegenRecovery: '生命回复 / 秒', LifeRegenPercent: '生命回复 %',
    Mana: '魔力', ManaUnreserved: '可用魔力', ManaReserved: '已保留魔力', ManaRegen: '魔力回复', ManaRegenRecovery: '魔力回复 / 秒', ManaRegenPercent: '魔力回复 %',
    Spirit: '精魂', SpiritUnreserved: '可用精魂', SpiritReserved: '已保留精魂',
    EnergyShield: '能量护盾', EnergyShieldRegen: '能量护盾回复', EnergyShieldRecovery: '能量护盾回复 / 秒', EnergyShieldRegenRecovery: '能量护盾回复 / 秒',
    Armour: '护甲', ArmourRecovery: '护甲回复 / 秒', Evasion: '闪避值', EvasionRecovery: '闪避回复 / 秒', EvadeChance: '闪避率', EffectiveEvadeChance: '有效闪避率',
    BlockChance: '格挡率', EffectiveBlockChance: '格挡率', SpellBlockChance: '法术格挡率', AttackBlockChance: '攻击格挡率', PhysicalDamageReduction: '物理减伤',
    Str: '力量', Strength: '力量', Dex: '敏捷', Dexterity: '敏捷', Int: '智慧', Intelligence: '智慧',
    FireResist: '火焰抗性', ColdResist: '冰霜抗性', LightningResist: '闪电抗性', ChaosResist: '混沌抗性', FireResistCap: '火焰抗性上限', ColdResistCap: '冰霜抗性上限', LightningResistCap: '闪电抗性上限', ChaosResistCap: '混沌抗性上限',
    FireResistTotal: '火焰总抗性', ColdResistTotal: '冰霜总抗性', LightningResistTotal: '闪电总抗性', ChaosResistTotal: '混沌总抗性',
    TotalDPS: '主技能 DPS', CombinedDPS: '综合 DPS', FullDPS: '全技能 DPS', TotalEHP: '有效生命池', TotalEH: '有效生命池', TotalED: '有效闪避值',
    Speed: '施放 / 攻击速度', CastSpeed: '施放速度', AttackSpeed: '攻击速度', HitSpeed: '击中速率', MovementSpeed: '移动速度',
    CritChance: '暴击率', CritMultiplier: '暴击倍率', CritDamageMultiplier: '暴击伤害倍率', CritDamageBonus: '暴击伤害加成',
    AverageHit: '平均击中伤害', AverageDamage: '平均伤害', AveragePhysicalHit: '平均物理击中伤害', AverageFireHit: '平均火焰击中伤害', AverageColdHit: '平均冰霜击中伤害', AverageLightningHit: '平均闪电击中伤害', AverageChaosHit: '平均混沌击中伤害',
    IgniteDPS: '点燃 DPS', BurningDPS: '燃烧 DPS', BleedDPS: '流血 DPS', PoisonDPS: '中毒 DPS', TotalDotDPS: '持续伤害 DPS', DotDPS: '持续伤害 DPS', DotMultiplier: '持续伤害加成',
    PhysicalDPS: '物理 DPS', FireDPS: '火焰 DPS', ColdDPS: '冰霜 DPS', LightningDPS: '闪电 DPS', ChaosDPS: '混沌 DPS',
    Accuracy: '命中值', AccuracyRating: '命中值', HitChance: '命中率', CriticalHitChance: '暴击率',
    PhysicalMaximumHitTaken: '物理最大承伤', FireMaximumHitTaken: '火焰最大承伤', ColdMaximumHitTaken: '冰霜最大承伤', LightningMaximumHitTaken: '闪电最大承伤', ChaosMaximumHitTaken: '混沌最大承伤', MaximumHitTaken: '最大承伤',
    PhysicalDamageTaken: '承受物理伤害', FireDamageTaken: '承受火焰伤害', ColdDamageTaken: '承受冰霜伤害', LightningDamageTaken: '承受闪电伤害', ChaosDamageTaken: '承受混沌伤害',
    DamageTaken: '承受伤害', SpellDamageTaken: '承受法术伤害', ProjectileDamageTaken: '承受投射物伤害', AreaDamageTaken: '承受范围伤害',
    ChanceToBlock: '格挡概率', ChanceToEvade: '闪避概率', ChanceToSuppressSpellDamage: '压制法术伤害概率', SpellSuppressionChance: '法术压制率',
    StunChance: '眩晕率', StunThreshold: '眩晕阈值', StunRecovery: '眩晕恢复', AvoidStun: '避免眩晕', ChanceToAvoidStun: '避免眩晕概率',
    PhysicalDamage: '物理伤害', FireDamage: '火焰伤害', ColdDamage: '冰霜伤害', LightningDamage: '闪电伤害', ChaosDamage: '混沌伤害', Damage: '伤害',
    PhysicalDamagePercent: '物理伤害 %', FireDamagePercent: '火焰伤害 %', ColdDamagePercent: '冰霜伤害 %', LightningDamagePercent: '闪电伤害 %', ChaosDamagePercent: '混沌伤害 %',
    AddedPhysicalDamage: '附加物理伤害', AddedFireDamage: '附加火焰伤害', AddedColdDamage: '附加冰霜伤害', AddedLightningDamage: '附加闪电伤害', AddedChaosDamage: '附加混沌伤害',
    IncreasedPhysicalDamage: '提高物理伤害', IncreasedFireDamage: '提高火焰伤害', IncreasedColdDamage: '提高冰霜伤害', IncreasedLightningDamage: '提高闪电伤害', IncreasedChaosDamage: '提高混沌伤害', IncreasedDamage: '提高伤害',
    AttackDamage: '攻击伤害', SpellDamage: '法术伤害', AttackDamagePercent: '攻击伤害 %', SpellDamagePercent: '法术伤害 %', MinionDamage: '召唤生物伤害',
    LifeLeech: '生命窃取', ManaLeech: '魔力窃取', LifeOnHit: '击中时回复生命', ManaOnHit: '击中时回复魔力', LifeOnKill: '击杀时回复生命', ManaOnKill: '击杀时回复魔力',
    ChanceToPoison: '中毒概率', PoisonChance: '中毒概率', ChanceToIgnite: '点燃概率', IgniteChance: '点燃概率', ChanceToBleed: '流血概率', BleedChance: '流血概率',
    BleedDuration: '流血持续时间', IgniteDuration: '点燃持续时间', PoisonDuration: '中毒持续时间', ChillDuration: '冰霜持续时间', ShockDuration: '感电持续时间',
    ProjectileSpeed: '投射物速度', ProjectileSpeedIncrease: '投射物速度提高', AreaOfEffect: '范围效果', AreaOfEffectIncrease: '范围效果提高', AreaDamage: '范围伤害',
    ItemRarity: '物品稀有度', ItemQuantity: '物品数量', MagicFind: '魔法物品寻找率', GoldFind: '金币寻找率', ExperienceGain: '经验获取',
    LightRadius: '光照半径', AuraEffect: '光环效果', ReservationEfficiency: '保留效率', ManaCostEfficiency: '魔力消耗效率', ManaCost: '魔力消耗', LifeCost: '生命消耗',
    ChargesMax: '最大充能数', PowerCharges: '力量充能', FrenzyCharges: '狂怒充能', EnduranceCharges: '耐力充能', ChaosCharges: '混沌充能'
  };
  var configNames = {
    enemyLevel: '敌人等级', enemyIsBoss: '首领敌人', enemyPhysicalReduction: '敌人物理减伤', enemyFireResist: '敌人火焰抗性', enemyColdResist: '敌人冰霜抗性', enemyLightningResist: '敌人闪电抗性', enemyChaosResist: '敌人混沌抗性',
    enemyEvasion: '敌人闪避值', enemyAccuracy: '敌人命中值', enemyArmour: '敌人护甲', enemyBlock: '敌人格挡', enemySuppression: '敌人法术压制', conditionShocked: '处于感电', conditionChilled: '处于冰冻', conditionIgnited: '处于燃烧', conditionBurning: '处于燃烧', conditionPoisoned: '处于中毒', conditionBleeding: '处于流血',
    conditionLowLife: '低生命状态', conditionFullLife: '满生命状态', conditionLowMana: '低魔力状态', conditionFullMana: '满魔力状态', conditionMoving: '移动中', conditionOnslaught: '处于猛攻', conditionFortify: '处于 fortify', conditionFortified: '处于壁垒状态', conditionBastion: '处于壁垒状态',
    useFrenzyCharges: '使用狂怒充能', usePowerCharges: '使用力量充能', useEnduranceCharges: '使用耐力充能', cachedPowerCharges: '缓存力量充能', cachedFrenzyCharges: '缓存狂怒充能', cachedEnduranceCharges: '缓存耐力充能',
    meleeWeaponData: '近战武器数据', weaponType: '武器类型', attacksPerSecond: '每秒攻击次数', critChance: '暴击率', critMultiplier: '暴击倍率',
    buffOnslaught: '猛攻加成', buffUnholyMight: '不洁之力加成', buffTailwind: '顺风加成', buffAdrenaline: '肾上腺素加成', useBoneOffering: '使用骨灵奉献', useAtziriPromise: '使用阿兹里誓言',
    enemyLevelIsBoss: '敌人是否为首领', playerLevel: '角色等级', characterLevel: '角色等级', conditionStationary: '处于静止状态', conditionSniper: '狙击手增益', conditionDeadlyInfusion: '致命灌注',
    socketCount: '插槽数量', showCombat: '显示战斗信息', calculationMode: '计算模式', optimizationMode: '优化模式', effectiveMode: '有效模式', mode: '模式', value: '数值'
  };
  // Full keys are checked before splitting values; Spec: prefixes are significant.
  Object.assign(statNames, {
    AverageBurstDamage: '平均爆发伤害', PreEffectiveCritChance: '有效暴击率（修正前）', TotalDot: '总持续伤害', WithBleedDPS: '含流血 DPS', WithIgniteDPS: '含点燃 DPS', WithPoisonDPS: '含中毒 DPS', CullingDPS: '处决 DPS', ReservationDPS: '保留 DPS', AreaOfEffectRadiusMetres: '范围效果半径（米）',
    ManaPercentCost: '魔力消耗 %', ManaPerSecondCost: '每秒魔力消耗', ManaPercentPerSecondCost: '每秒魔力消耗 %', LifePercentCost: '生命消耗 %', LifePerSecondCost: '每秒生命消耗', LifePercentPerSecondCost: '每秒生命消耗 %',
    ESCost: '能量护盾消耗', ESPercentCost: '能量护盾消耗 %', ESPerSecondCost: '每秒能量护盾消耗', ESPercentPerSecondCost: '每秒能量护盾消耗 %', WardCost: '结界消耗', WardPercentCost: '结界消耗 %', WardPerSecondCost: '每秒结界消耗', WardPercentPerSecondCost: '每秒结界消耗 %',
    RageCost: '怒气消耗', SoulCost: '灵魂消耗', ReqStr: '力量需求', ReqDex: '敏捷需求', ReqInt: '智慧需求', Devotion: '奉献', Tribute: '供奉', Nightguard: '夜巡', ReservedNightguard: '已保留夜巡', SpiritUnreservedPercent: '可用精魂 %',
    LifeRecoverable: '可回复生命', LifeUnreservedPercent: '可用生命 %', LifeLeechGainRate: '生命窃取速率', LifeLeechAmountTotal: '总生命窃取', LifeLeechDuration: '生命窃取持续时间', ManaUnreservedPercent: '可用魔力 %', ManaLeechGainRate: '魔力窃取速率', ManaLeechAmountTotal: '总魔力窃取', ManaLeechDuration: '魔力窃取持续时间',
    EnergyShieldRecoveryCap: '能量护盾回复上限', EnergyShieldLeechGainRate: '能量护盾窃取速率', EnergyShieldLeechAmountTotal: '总能量护盾窃取', EnergyShieldLeechDuration: '能量护盾窃取持续时间', Ward: '结界', WardRegenRecovery: '结界回复 / 秒', RageRegenRecovery: '怒气回复 / 秒',
    MeleeEvadeChance: '近战闪避率', ProjectileEvadeChance: '投射物闪避率', SpellEvadeChance: '法术闪避率', SpellProjectileEvadeChance: '法术及投射物闪避率', DeflectionRating: '偏转值', DeflectChance: '偏转率', EffectiveSpellBlockChance: '有效法术格挡率', AttackDodgeChance: '攻击闪避率', SpellDodgeChance: '法术闪避率', EffectiveSpellSuppressionChance: '有效法术压制率',
    'Spec:LifeInc': '生命提高', 'Spec:ManaInc': '魔力提高', 'Spec:EnergyShieldInc': '能量护盾提高', 'Spec:EvasionInc': '闪避值提高', 'Spec:ArmourInc': '护甲提高'
  });
  Object.assign(configNames, {
    DisableEHPGainOnBlock: '禁用格挡时有效生命增长', buffLifetap: '生命汲取加成', conditionBeenHitRecently: '近期被击中', conditionCritRecently: '近期暴击', conditionEnemyBleeding: '敌人处于流血', conditionEnemyChilled: '敌人处于冰冻', conditionEnemyIgnited: '敌人处于点燃', multiplierNearbyEnemies: '附近敌人数量倍率', multiplierNearbyRareOrUniqueEnemies: '附近稀有或传奇敌人数量倍率'
  });
  var slotNames = {
    Weapon: '武器', 'Weapon 1': '主手', 'Weapon 2': '副手', 'Weapon 1 Swap': '主手切换武器', 'Weapon 2 Swap': '副手切换武器', Offhand: '副手',
    Helmet: '头盔', BodyArmour: '胸甲', 'Body Armour': '胸甲', Gloves: '手套', Boots: '靴子', Belt: '腰带', Amulet: '项链', Ring: '戒指', 'Ring 1': '戒指 Ⅰ', 'Ring 2': '戒指 Ⅱ', 'Ring 3': '戒指 Ⅲ',
    Flask: '药剂', 'Flask 1': '药剂 Ⅰ', 'Flask 2': '药剂 Ⅱ', 'Flask 3': '药剂 Ⅲ', 'Flask 4': '药剂 Ⅳ', 'Flask 5': '药剂 Ⅴ',
    Charm: '护符', 'Charm 1': '护符 Ⅰ', 'Charm 2': '护符 Ⅱ', 'Charm 3': '护符 Ⅲ', 'Charm 4': '护符 Ⅳ', 'Charm 5': '护符 Ⅴ',
    Jewel: '珠宝', 'Jewel 1': '珠宝 Ⅰ', 'Jewel 2': '珠宝 Ⅱ', Sockets: '插槽', Skill: '技能', 'Active Skill': '主动技能', 'Support Skill': '辅助技能'
  };
  var questNames = {
    Tattoo1_: '刺青 1', Tattoo1: '刺青 1', Tattoo2: '刺青 2', Tattoo3: '刺青 3',
    SpiritDraught1Used: '精魂药剂 1', SpiritDraught2Used: '精魂药剂 2', NavaliCorpseActivated: '娜瓦莉遗体', ManorGargoyleUsed: '庄园石像鬼', Medallion: '徽章', CroneDropUsed: '老妪的掉落物', GemcrustSkullUsed: '宝石头骨', Act4Totem: '第四章图腾', JusticeScaleActive: '正义天平', SoulCoreConsumableUsed: '灵魂核心', KinarhaShrineActivated: '基纳拉神龛',
    'WaterWheelVial-TitansHeadUsed': '水车药瓶 · 泰坦之首', WaterWheelVialTitansHeadUsed: '水车药瓶 · 泰坦之首',
    'questAct 2Valley of the TitansMedallion': '第二章 · 泰坦之谷 · 徽章',
    'questAct 4Abandoned PrisonGoddess of Justice': '第四章 · 废弃监狱 · 正义女神',
    'questAct 4Eye of HinekoraTribal Medicine': '第四章 · 希内科拉之眼 · 部落药剂',
    "questAct 4Halls Of The DeadNgamahu's Test": '第四章 · 亡者大厅 · 恩卡胡的试炼',
    "questAct 4Halls Of The DeadTasalio's Test": '第四章 · 亡者大厅 · 塔萨里奥的试炼',
    "questAct 4Halls Of The DeadTawhoa's Test": '第四章 · 亡者大厅 · 塔霍阿的试炼',
    AshenFang: '灰烬之牙', VenomGland: '毒液腺体', TrialOfTheChaos: '混沌试炼', TrialOfTheCrimson: '猩红试炼', TrialOfTheAzure: '苍蓝试炼', Labyrinth: '迷宫', LordOfTheAshen: '灰烬之主'
  };
  function text(v) { return v == null ? '' : String(v).replace(/<[^>]*>/g, '').replace(/^\s+|\s+$/g, ''); }
  function key(s) { return text(s).replace(/[^a-zA-Z0-9]/g, '').toLowerCase(); }
  function find(map, value, normalize) {
    if (Object.prototype.hasOwnProperty.call(map, value)) return map[value];
    if (!normalize) return '';
    var wanted = key(value), names = Object.keys(map);
    for (var i = 0; i < names.length; i++) if (key(names[i]) === wanted) return map[names[i]];
    return '';
  }
  function unknownPath(s) {
    // Identifiers may expose a path; only split camelCase, never infer a translation.
    return text(s).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  }
  function stat(value) {
    var s = text(value), exact = find(statNames, s, true);
    if (exact) return exact;
    // A colon can be part of a stat ID (Spec:LifeInc); only split '=' first.
    var split = s.match(/^([^=]+?)\s*=\s*(.+)$/) || s.match(/^([^:=]+?)\s*:\s*(.+)$/);
    var id = split ? split[1] : s, val = split ? ' = ' + split[2] : '';
    return (find(statNames, id, true) || unknownPath(id)) + val || s;
  }
  function config(value) {
    var s = text(value), m = s.match(/^([^=:]+?)\s*[=:]\s*(.+)$/);
    if (!m) return find(configNames, s, true) || find(slotNames, s, true) || unknownPath(s);
    var label = find(configNames, m[1], true) || unknownPath(m[1]), raw = text(m[2]), val = raw;
    if (/^(true|1)$/i.test(raw)) val = '是';
    else if (/^(false|0)$/i.test(raw)) val = '否';
    return label + '：' + val;
  }
  function slot(value) {
    var s = text(value), exact = find(slotNames, s, true);
    if (exact) return exact;
    var m = s.match(/^(.*?)(?:\s*#\s*|\s+)(\d+)$/);
    if (m) {
      var base = find(slotNames, m[1], true), digits = ['Ⅰ', 'Ⅱ', 'Ⅲ', 'Ⅳ', 'Ⅴ', 'Ⅵ'];
      var n = Number(m[2]);
      if (base) return base + (n >= 1 && n <= digits.length ? ' ' + digits[n - 1] : ' ' + n);
    }
    return find(slotNames, s, true) || unknownPath(s);
  }
  function quest(value) {
    var s = text(value), tag = s.replace(/^QuestFlagRewardPassive/i, '').replace(/^\/+|\/+$/g, '').split('/').pop();
    var actTag = s.replace(/^questAct\s*/i, '').replace(/^\d+/, '').replace(/^\/+|\/+$/g, '').split('/').pop();
    if (find(questNames, s, true)) return find(questNames, s, true);
    if (find(questNames, actTag, true)) return find(questNames, actTag, true);
    return find(questNames, tag, true) || '任务奖励：' + (unknownPath(tag) || s);
  }
  // Longest-first phrase replacement keeps all original numbers and punctuation.
  var modPhrases = [
    ['trigger elemental discharge when you consume ignite', '消耗点燃时触发元素解放'], ['enemyexplode', '敌人爆炸'],
    ['increased maximum life', '提高最大生命'], ['increased maximum mana', '提高最大魔力'], ['increased maximum energy shield', '提高最大能量护盾'], ['increased armour', '提高护甲'], ['increased evasion', '提高闪避值'],
    ['increased fire resistance', '提高火焰抗性'], ['increased cold resistance', '提高冰霜抗性'], ['increased lightning resistance', '提高闪电抗性'], ['increased chaos resistance', '提高混沌抗性'],
    ['to fire resistance', '火焰抗性'], ['to cold resistance', '冰霜抗性'], ['to lightning resistance', '闪电抗性'], ['to chaos resistance', '混沌抗性'], ['to maximum life', '最大生命'], ['to maximum mana', '最大魔力'], ['to strength', '力量'], ['to dexterity', '敏捷'], ['to intelligence', '智慧'],
    ['to armour', '护甲'], ['to evasion', '闪避值'], ['to energy shield', '能量护盾'], ['fire damage', '火焰伤害'], ['cold damage', '冰霜伤害'], ['lightning damage', '闪电伤害'], ['chaos damage', '混沌伤害'], ['physical damage', '物理伤害'], ['spell damage', '法术伤害'], ['attack damage', '攻击伤害'], ['damage over time', '持续伤害'],
    ['critical strike chance', '暴击率'], ['critical strike multiplier', '暴击倍率'], ['attack speed', '攻击速度'], ['cast speed', '施放速度'], ['movement speed', '移动速度'], ['projectile speed', '投射物速度'], ['area of effect', '范围效果'],
    ['life regeneration', '生命回复'], ['mana regeneration', '魔力回复'], ['energy shield regeneration', '能量护盾回复'], ['life gained on killing', '击杀时回复生命'], ['mana gained on killing', '击杀时回复魔力'], ['life gained on hit', '击中时回复生命'], ['mana gained on hit', '击中时回复魔力'],
    ['chance to block', '格挡概率'], ['chance to evade', '闪避概率'], ['chance to suppress spell damage', '压制法术伤害概率'], ['chance to avoid', '避免概率'], ['chance to poison', '中毒概率'], ['chance to ignite', '点燃概率'], ['chance to bleed', '流血概率'], ['chance to shock', '感电概率'], ['chance to freeze', '冰冻概率'],
    ['additional physical damage', '附加物理伤害'], ['additional fire damage', '附加火焰伤害'], ['additional cold damage', '附加冰霜伤害'], ['additional lightning damage', '附加闪电伤害'], ['additional chaos damage', '附加混沌伤害'],
    ['all elemental resistances', '所有元素抗性'], ['all resistances', '所有抗性'], ['elemental resistances', '元素抗性'], ['elemental damage', '元素伤害'], ['physical damage reduction', '物理减伤'], ['fire resistance', '火焰抗性'], ['cold resistance', '冰霜抗性'], ['lightning resistance', '闪电抗性'], ['chaos resistance', '混沌抗性'], ['maximum life', '最大生命'], ['maximum mana', '最大魔力'], ['energy shield', '能量护盾'], ['armour', '护甲'], ['evasion rating', '闪避值'],
    ['attributes', '属性'], ['strength', '力量'], ['dexterity', '敏捷'], ['intelligence', '智慧'], ['reservation efficiency', '保留效率'], ['mana cost efficiency', '魔力消耗效率'], ['item rarity', '物品稀有度'], ['item quantity', '物品数量'], ['light radius', '光照半径'], ['skill effect duration', '技能效果持续时间'], ['minion damage', '召唤生物伤害'], ['minion life', '召唤生物生命'], ['minion speed', '召唤生物速度'], ['aura effect', '光环效果'], ['jewellery effect', '珠宝效果'], ['flask effect', '药剂效果'], ['charm effect', '护符效果'],
    ['bleeding', '流血'], ['poisoned', '中毒'], ['ignited', '点燃'], ['burning', '燃烧'], ['frozen', '冰冻'], ['chilled', '冰霜'], ['shocked', '感电'], ['fortified', '壁垒状态'], ['onslaught', '猛攻'], ['recouped as life', '转化为生命'],
    ['nearby enemies', '附近敌人'], ['nearby allies', '附近盟友'], ['enemies', '敌人'], ['allies', '盟友'], ['you and nearby allies', '你和附近盟友'], ['adds', '附加'], ['to', '到'], ['against', '对'], ['if you have', '如果你有'], ['more and faster', '更多且更快'], ['faster', '更快'], ['increased', '提高'], ['reduced', '降低'], ['additional', '附加'], ['maximum', '最大'], ['minimum', '最小'], ['damage', '伤害'], ['resistance', '抗性'], ['hits', '击中'], ['hit', '击中'], ['attacks', '攻击'], ['spells', '法术'], ['skills', '技能'], ['level', '等级'], ['per second', '每秒'], ['for seconds', '持续秒数']
  ].sort(function (a, b) { return b[0].length - a[0].length; });
  var exactMods = {};
  modPhrases.forEach(function (p) { exactMods[p[0]] = p[1]; });
  // Match complete lines before word replacement so their grammar stays intact.
  var modLineRules = [
    [/^aura skills? (?:have|has) (\(?\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?\)?)% increased magnitudes?$/i, function (m) { return '光环技能的强度提高 ' + m[1] + '%'; }],
    [/^(\(?\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?\)?)% increased spirit$/i, function (m) { return '精魂提高 ' + m[1] + '%'; }],
    [/^\+?(\(?\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?\)?)% to max(?:imum)? quality$/i, function (m) { return '品质上限 +' + m[1] + '%'; }],
    [/^corrupted$/i, function () { return '已腐化'; }],
    [/^(\(?\d+(?:\.\d+)?(?:-\d+(?:\.\d+)?)?\)?)% reduced presence (?:area of effect|aoe)$/i, function (m) { return '在场范围降低 ' + m[1] + '%'; }]
  ];
  function mod(value) {
    var s = text(value);
    if (!s) return '';
    if (Object.prototype.hasOwnProperty.call(exactMods, s.toLowerCase())) return exactMods[s.toLowerCase()];
    for (var r = 0; r < modLineRules.length; r++) {
      var lineMatch = modLineRules[r][0].exec(s);
      if (lineMatch) return modLineRules[r][1](lineMatch);
    }
    // Do not partially translate unknown identifiers or sentences with no known phrase.
    var source = modPhrases.map(function (p) { return p[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }).join('|');
    var hits = 0;
    var out = s.replace(new RegExp('\\b(?:' + source + ')\\b', 'gi'), function (phrase) {
      hits++;
      for (var i = 0; i < modPhrases.length; i++) if (modPhrases[i][0] === phrase.toLowerCase()) return modPhrases[i][1];
      return phrase;
    });
    // Chinese prose needs no inter-word spaces; keep numbers and punctuation intact.
    out = out.replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1');
    // Never return a half-translated sentence; familiar abbreviations may remain.
    return hits && !/[A-Za-z]/.test(out.replace(/\b(?:DPS|EHP)\b/gi, '')) ? out : s;
  }
  function human(value) {
    var s = text(value);
    var tag = s.replace(/^QuestFlagRewardPassive/i, '');
    if (/^QuestFlagRewardPassive/i.test(s) || Object.prototype.hasOwnProperty.call(questNames, tag)) return quest(s);
    // Server-provided 1.0.1 socket data takes precedence in item hints. This
    // exact-name fallback keeps legacy PoB2 Augment/socketable exports readable.
    var legacySocket = find(legacySocketNames, s, true);
    if (legacySocket) return legacySocket;
    return stat(s) !== s ? stat(s) : slot(s);
  }
  var api = { human: human, stat: stat, quest: quest, config: config, slot: slot, mod: mod };
  root.BuildLabels = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
