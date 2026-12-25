'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const file = path.join(__dirname, '..', 'assets', 'build-labels.js');
const source = fs.readFileSync(file, 'utf8');
function browserLabels() {
  const context = { window: {} };
  vm.runInNewContext(source, context, { filename: file });
  return context.window.BuildLabels;
}
const L = browserLabels();

test('exposes all six plain-text formatters as functions', () => {
  for (const name of ['human', 'stat', 'quest', 'config', 'slot', 'mod']) {
    assert.equal(typeof L[name], 'function', name);
    assert.equal(typeof L[name]('Life'), 'string', name);
  }
});

test('translates common PoB stats and normalizes identifiers', () => {
  assert.equal(L.stat('Life'), '生命');
  assert.equal(L.stat('EnergyShield'), '能量护盾');
  assert.equal(L.stat('life_unreserved'), '可用生命');
  assert.equal(L.stat('FireResist'), '火焰抗性');
  assert.equal(L.stat('TotalDPS'), '主技能 DPS');
  assert.equal(L.stat('Life = 4231'), '生命 = 4231');
  assert.equal(L.human('CritChance'), '暴击率');
});

test('keeps the legacy socketable name fallback readable', () => {
  assert.equal(L.human('Idol of the Martyr'), '殉道者之雕像');
  assert.equal(L.human('idol of the martyr'), '殉道者之雕像');
  assert.equal(L.human('Unknown Socketable'), 'Unknown Socketable');
});

test('formats slots including numbered slots', () => {
  assert.equal(L.slot('Weapon 1'), '主手');
  assert.equal(L.slot('Weapon 2'), '副手');
  assert.equal(L.slot('Body Armour'), '胸甲');
  assert.equal(L.slot('Ring 1'), '戒指 Ⅰ');
  assert.equal(L.slot('Ring 2'), '戒指 Ⅱ');
  assert.equal(L.slot('Flask #3'), '药剂 Ⅲ');
  assert.equal(L.slot('Helmet'), '头盔');
});

test('expands PoB stats and gives complete Spec keys priority over colons', () => {
  const cases = {
    AverageBurstDamage: '平均爆发伤害', PreEffectiveCritChance: '有效暴击率（修正前）', TotalDot: '总持续伤害', WithBleedDPS: '含流血 DPS', WithIgniteDPS: '含点燃 DPS', WithPoisonDPS: '含中毒 DPS', CullingDPS: '处决 DPS', ReservationDPS: '保留 DPS', AreaOfEffectRadiusMetres: '范围效果半径（米）',
    ManaPercentCost: '魔力消耗 %', ManaPerSecondCost: '每秒魔力消耗', ManaPercentPerSecondCost: '每秒魔力消耗 %', LifePercentCost: '生命消耗 %', LifePerSecondCost: '每秒生命消耗', LifePercentPerSecondCost: '每秒生命消耗 %', ESCost: '能量护盾消耗', ESPercentCost: '能量护盾消耗 %', ESPerSecondCost: '每秒能量护盾消耗', ESPercentPerSecondCost: '每秒能量护盾消耗 %',
    WardCost: '结界消耗', WardPercentCost: '结界消耗 %', WardPerSecondCost: '每秒结界消耗', WardPercentPerSecondCost: '每秒结界消耗 %', RageCost: '怒气消耗', SoulCost: '灵魂消耗', ReqStr: '力量需求', ReqDex: '敏捷需求', ReqInt: '智慧需求', Devotion: '奉献', Tribute: '供奉', Nightguard: '夜巡', ReservedNightguard: '已保留夜巡', SpiritUnreservedPercent: '可用精魂 %',
    LifeRecoverable: '可回复生命', LifeUnreservedPercent: '可用生命 %', LifeLeechGainRate: '生命窃取速率', LifeLeechAmountTotal: '总生命窃取', LifeLeechDuration: '生命窃取持续时间', ManaUnreservedPercent: '可用魔力 %', ManaLeechGainRate: '魔力窃取速率', ManaLeechAmountTotal: '总魔力窃取', ManaLeechDuration: '魔力窃取持续时间',
    EnergyShieldRecoveryCap: '能量护盾回复上限', EnergyShieldLeechGainRate: '能量护盾窃取速率', EnergyShieldLeechAmountTotal: '总能量护盾窃取', EnergyShieldLeechDuration: '能量护盾窃取持续时间', Ward: '结界', WardRegenRecovery: '结界回复 / 秒', RageRegenRecovery: '怒气回复 / 秒',
    MeleeEvadeChance: '近战闪避率', ProjectileEvadeChance: '投射物闪避率', SpellEvadeChance: '法术闪避率', SpellProjectileEvadeChance: '法术及投射物闪避率', DeflectionRating: '偏转值', DeflectChance: '偏转率', EffectiveSpellBlockChance: '有效法术格挡率', AttackDodgeChance: '攻击闪避率', SpellDodgeChance: '法术闪避率', EffectiveSpellSuppressionChance: '有效法术压制率',
    'Spec:LifeInc': '生命提高', 'Spec:ManaInc': '魔力提高', 'Spec:EnergyShieldInc': '能量护盾提高', 'Spec:EvasionInc': '闪避值提高', 'Spec:ArmourInc': '护甲提高'
  };
  for (const [id, label] of Object.entries(cases)) {
    assert.equal(L.stat(id), label, id);
    assert.equal(L.human(id), label, id);
  }
  assert.equal(L.stat('Spec:LifeInc = 32'), '生命提高 = 32');
});

test('formats Ninja quest IDs without inventing unknown rewards', () => {
  assert.equal(L.quest('QuestFlagRewardPassiveMedallion'), '徽章');
  assert.equal(L.quest('Medallion'), '徽章');
  assert.equal(L.quest('QuestFlagRewardPassiveTattoo2'), '刺青 2');
  assert.equal(L.quest('QuestFlagRewardPassiveNavaliCorpseActivated'), '娜瓦莉遗体');
  assert.equal(L.quest('QuestFlagRewardPassiveNotARealReward'), '任务奖励：Not A Real Reward');
  assert.equal(L.quest(''), '任务奖励：');
});

test('translates questAct tags while retaining their act context', () => {
  const cases = {
    'questAct 2Valley of the TitansMedallion': '第二章 · 泰坦之谷 · 徽章',
    'questAct 4Abandoned PrisonGoddess of Justice': '第四章 · 废弃监狱 · 正义女神',
    'questAct 4Eye of HinekoraTribal Medicine': '第四章 · 希内科拉之眼 · 部落药剂',
    "questAct 4Halls Of The DeadNgamahu's Test": '第四章 · 亡者大厅 · 恩卡胡的试炼',
    "questAct 4Halls Of The DeadTasalio's Test": '第四章 · 亡者大厅 · 塔萨里奥的试炼',
    "questAct 4Halls Of The DeadTawhoa's Test": '第四章 · 亡者大厅 · 塔霍阿的试炼'
  };
  for (const [id, label] of Object.entries(cases)) assert.equal(L.quest(id), label, id);
});

test('formats config names and boolean values', () => {
  assert.equal(L.config('enemyLevel'), '敌人等级');
  assert.equal(L.config('conditionShocked=true'), '处于感电：是');
  assert.equal(L.config('usePowerCharges: false'), '使用力量充能：否');
  assert.equal(L.config('enemyLevel: 80'), '敌人等级：80');
});

test('expands combat conditions and nearby-enemy multipliers', () => {
  const cases = {
    DisableEHPGainOnBlock: '禁用格挡时有效生命增长', buffLifetap: '生命汲取加成', conditionBeenHitRecently: '近期被击中', conditionCritRecently: '近期暴击', conditionEnemyBleeding: '敌人处于流血', conditionEnemyChilled: '敌人处于冰冻', conditionEnemyIgnited: '敌人处于点燃', multiplierNearbyEnemies: '附近敌人数量倍率', multiplierNearbyRareOrUniqueEnemies: '附近稀有或传奇敌人数量倍率'
  };
  for (const [id, label] of Object.entries(cases)) assert.equal(L.config(id), label, id);
});

test('translates common mod phrases and preserves all numbers', () => {
  assert.equal(L.mod('+120 to maximum Life'), '+120 最大生命');
  assert.equal(L.mod('25% increased Fire Resistance'), '25% 提高火焰抗性');
  assert.equal(L.mod('Adds 8 to 14 Fire Damage to Attacks'), '附加 8 到 14 火焰伤害到攻击');
  assert.equal(L.mod('15% chance to Poison'), '15% 中毒概率');
  assert.equal(L.mod('+40% to Critical Strike Chance'), '+40% 到暴击率');
});

test('translates complete aura, spirit, quality and corruption lines', () => {
  const cases = [
    ['Aura Skills have 25% increased Magnitudes', '光环技能的强度提高 25%'],
    ['Aura Skills have (15-20)% increased Magnitudes', '光环技能的强度提高 (15-20)%'],
    ['(45-50)% increased Spirit', '精魂提高 (45-50)%'],
    ['+20% to Maximum Quality', '品质上限 +20%'],
    ['20% to Maximum Quality', '品质上限 +20%'],
    ['Corrupted', '已腐化'],
    ['40% reduced Presence Area of Effect', '在场范围降低 40%']
  ];
  for (const [input, expected] of cases) assert.equal(L.mod(input), expected, input);
});

test('handles common casing, singular and abbreviation variants of complete lines', () => {
  assert.equal(L.mod('aura skill has 10% increased magnitude'), '光环技能的强度提高 10%');
  assert.equal(L.mod('30% INCREASED SPIRIT'), '精魂提高 30%');
  assert.equal(L.mod('(10-15)% to max quality'), '品质上限 +(10-15)%');
  assert.equal(L.mod('25% reduced Presence AoE'), '在场范围降低 25%');
});

test('prefers complete mod translations over incomplete mixed-language phrases', () => {
  assert.equal(L.mod('Trigger Elemental Discharge when you Consume Ignite'), '消耗点燃时触发元素解放');
  assert.equal(L.mod('EnemyExplode'), '敌人爆炸');
  assert.equal(L.mod('Trigger an entirely unknown effect when you Consume Ignite'), 'Trigger an entirely unknown effect when you Consume Ignite');
  assert.equal(L.mod('25% increased Magnitudes when you Consume Ignite'), '25% increased Magnitudes when you Consume Ignite');
  assert.equal(L.mod('25% increased DPS'), '25% 提高 DPS');
});

test('leaves unknown natural-language mods intact and never returns HTML', () => {
  const unknown = 'Mysterious Orb grants an unknown effect';
  assert.equal(L.mod(unknown), unknown);
  assert.equal(L.mod(''), '');
  for (const name of ['human', 'stat', 'quest', 'config', 'slot', 'mod']) {
    assert.doesNotMatch(L[name]('<Life>&'), /<[^>]+>/);
    assert.equal(typeof L[name](null), 'string');
  }
});

test('loads in CommonJS without requiring a DOM or network', () => {
  const labels = require(file);
  assert.equal(labels.stat('Armour'), '护甲');
});
