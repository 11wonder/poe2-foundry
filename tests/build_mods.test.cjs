'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const file = path.join(__dirname, '..', 'assets', 'build-mods.js');
const source = fs.readFileSync(file, 'utf8');
const context = { window: {} };
vm.runInNewContext(source, context, { filename: file });
const BuildMods = context.window.BuildMods;
const catalog = {
  mods: [
    { en: '+(5—8) to Dexterity', text: '+(5—8) 敏捷' },
    { en: '25% increased Fire Resistance', text: '25% 提高火焰抗性' },
    { en: 'Adds 8 to 14 Fire Damage to Attacks', text: '增加 8 到 14 火焰伤害 到 攻击' },
    { en: '12.5% increased Attack Speed', text: '12.5% 提高攻击速度' },
    // Duplicate tier rows share the same template and are safe.
    { en: '+(5—8) to Dexterity', text: '+(5—8) 敏捷' },
    // Different readings are ambiguous, not a first-row-wins guess.
    { en: '+7 to Level of Arcane Buffs', text: '+7 法术等级' },
    { en: '+7 to Level of Arcane Buffs', text: '+7 奥术增益等级' },
    // Numeric positions differ: English omitted the level in the source.
    { en: 'Summon Lightning Golem', text: '1 召唤闪电魔灵' },
  ],
};

function translator() { return BuildMods.create(catalog); }

test('exposes create and translates paired affix templates with actual rolls', () => {
  const { translate } = translator();
  assert.equal(translate('+(17—20) to Dexterity'), '+(17—20) 敏捷');
  assert.equal(translate('+87 to Dexterity'), '+87 敏捷');
  assert.equal(translate('42% increased Fire Resistance'), '42% 提高火焰抗性');
  assert.equal(translate('Adds 103 to 207 Fire Damage to Attacks'),
    '增加 103 到 207 火焰伤害 到 攻击');
  assert.equal(translate('3.75% increased Attack Speed'), '3.75% 提高攻击速度');
});

test('normalizes only typography and whitespace, not the actual numbers', () => {
  const { translate } = translator();
  assert.equal(translate('  +(9 - 12) TO DEXTERITY  '), '+(9 - 12) 敏捷');
  assert.equal(translate('42％ increased Fire Resistance'), '42% 提高火焰抗性');
  assert.equal(translate('+(9－12) to Dexterity'), '+(9－12) 敏捷');
});

test('returns empty for unknown, ambiguous, or unalignable lines', () => {
  const { translate } = translator();
  for (const line of [
    'Mysterious Orb grants an unknown effect',
    '+7 to Level of Arcane Buffs',
    'Summon Lightning Golem',
    '25% increased Missing Resistance',
    '+1 to maximum Life',
    '', null, undefined, 123,
  ]) assert.equal(translate(line), '', String(line));
  assert.equal(translate('＋25 to Dexterity'), '+25 敏捷');
});

test('accepts malformed catalog data without throwing', () => {
  assert.equal(typeof BuildMods.create(null).translate, 'function');
  assert.equal(typeof BuildMods.create({ mods: [null, {}, { en: 4, text: 'x' }] }).translate, 'function');
});

test('translation is a bounded skeleton lookup even for large catalogs', () => {
  const family = (i) => {
    let name = '';
    for (let n = i + 1; n; n = Math.floor((n - 1) / 26)) {
      name = String.fromCharCode(65 + (n - 1) % 26) + name;
    }
    return name;
  };
  const mods = Array.from({ length: 10000 }, (_, i) => ({
    en: `${i}% increased Stat ${family(i)}`, text: `${i}% 提高属性 ${family(i)}`,
  }));
  const { translate } = BuildMods.create({ mods });
  const start = performance.now();
  for (let i = 0; i < 10000; i++) {
    assert.equal(translate(`${i + 20000}% increased Stat ${family(i)}`),
      `${i + 20000}% 提高属性 ${family(i)}`);
  }
  assert.ok(performance.now() - start < 2000, 'unexpectedly slow translation');
});

test('loads in CommonJS without a DOM or network', () => {
  assert.equal(typeof require(file).create, 'function');
});
